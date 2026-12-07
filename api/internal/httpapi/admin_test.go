package httpapi_test

// Testes do requisito "Acesso administrativo por papel" (spec autenticacao) e
// das decisões D2/D5 do design: a matriz sem sessão, atleta, coach, admin
// inativo e admin ativo em uma rota administrativa de teste, e a revalidação da
// conta a cada requisição.
//
// O contrato mínimo usado aqui e esperado de 3.2 é:
//
//   - httpapi.ExigirAdmin(sessoes *autenticacao.Sessoes, proximo http.Handler) http.Handler
//
// A rota administrativa de teste (GET /teste/admin) existe só neste harness e
// fica fora do app de produção. Ela é montada com sessoes.Carregar e responde
// 401 sem sessão válida e 403 para sessão válida cujo papel não é admin ou cujo
// status não é active. O admin ativo chega ao handler. Uma sessão cuja conta
// mudou de versão deixa de valer imediatamente. Todos os dados são sintéticos e
// isolados no banco descartável do teste.

import (
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	caminhoAdminDeTeste = "/teste/admin"
	marcadorDoAdmin     = "painel administrativo de teste"
)

// ambienteAdministrativo reúne o roteador com a rota administrativa de teste e
// as contas sintéticas da matriz de papéis.
type ambienteAdministrativo struct {
	pool         *pgxpool.Pool
	servidor     http.Handler
	atleta       contaSintetica
	coach        contaSintetica
	adminInativo contaSintetica
	admin        contaSintetica
}

func novoAmbienteAdministrativo(t *testing.T) *ambienteAdministrativo {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	a := &ambienteAdministrativo{
		pool:         pool,
		atleta:       criarConta(t, pool, "matriz.atleta@siena.invalid", "athlete", "active"),
		coach:        criarConta(t, pool, "matriz.coach@siena.invalid", "coach", "active"),
		adminInativo: criarConta(t, pool, "matriz.admin.inativo@siena.invalid", "admin", "pending_approval"),
		admin:        criarConta(t, pool, "matriz.admin@siena.invalid", "admin", "active"),
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)

	mux := http.NewServeMux()
	// Só a rota administrativa de teste é montada pelo harness; a proteção é a
	// mesma que 3.2 aplica às rotas reais de /api/admin/.
	mux.Handle("GET "+caminhoAdminDeTeste, sessoes.Carregar(httpapi.ExigirAdmin(sessoes, rotaAdministrativaDeTeste())))
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	a.servidor = mux

	return a
}

// abrirSessao promove a conta sintética pela mesma operação que o login e a
// conclusão do cadastro usarão.
func (a *ambienteAdministrativo) abrirSessao(t *testing.T, conta contaSintetica) *http.Cookie {
	t.Helper()

	form := url.Values{
		"usuario": {conta.ID},
		"versao":  {strconv.Itoa(conta.Versao)},
	}
	resp := enviar(t, a.servidor, caminhoDaPromocao, form, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusNoContent)

	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("a promoção da conta %q não emitiu o cookie %q", conta.ID, nomeDoCookie)
	}
	return cookie
}

// avancarVersao simula a decisão administrativa ou a troca de senha que
// incrementa users.session_version na mesma transação da mudança.
func (a *ambienteAdministrativo) avancarVersao(t *testing.T, conta *contaSintetica) {
	t.Helper()

	err := a.pool.QueryRow(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1
RETURNING session_version`, conta.ID).Scan(&conta.Versao)
	if err != nil {
		t.Fatalf("avançar a versão da sessão da conta %q: %v", conta.ID, err)
	}
}

// rotaAdministrativaDeTeste representa uma operação de B02: só é alcançada
// quando a proteção deixa passar o admin ativo.
func rotaAdministrativaDeTeste() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte(marcadorDoAdmin))
	})
}

func (a *ambienteAdministrativo) requisitarAdmin(t *testing.T, cookie *http.Cookie) *http.Response {
	t.Helper()
	return buscar(t, a.servidor, caminhoAdminDeTeste, cookie)
}

func TestAcessoAdministrativoPorPapel(t *testing.T) {
	a := novoAmbienteAdministrativo(t)

	casos := []struct {
		nome   string
		conta  *contaSintetica
		status int
	}{
		{"Sem sessão", nil, http.StatusUnauthorized},
		{"Atleta ativo", &a.atleta, http.StatusForbidden},
		{"Coach ativo", &a.coach, http.StatusForbidden},
		{"Admin inativo", &a.adminInativo, http.StatusForbidden},
		{"Admin ativo", &a.admin, http.StatusOK},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			var cookie *http.Cookie
			if caso.conta != nil {
				cookie = a.abrirSessao(t, *caso.conta)
			}

			resp := a.requisitarAdmin(t, cookie)
			exigirStatus(t, resp, caso.status)

			corpo, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatalf("ler o corpo da rota administrativa: %v", err)
			}
			alcancou := strings.Contains(string(corpo), marcadorDoAdmin)

			if caso.status == http.StatusOK {
				if !alcancou {
					t.Errorf("admin ativo não chegou ao handler administrativo (corpo: %s)", corpo)
				}
				return
			}
			if alcancou {
				t.Errorf("%s executou o handler administrativo, quer recusa", caso.nome)
			}
		})
	}
}

func TestAcessoAdministrativoRevalidaContaAtiva(t *testing.T) {
	a := novoAmbienteAdministrativo(t)

	cookie := a.abrirSessao(t, a.admin)
	exigirStatus(t, a.requisitarAdmin(t, cookie), http.StatusOK)

	a.avancarVersao(t, &a.admin)

	exigirStatus(t, a.requisitarAdmin(t, cookie), http.StatusUnauthorized)
}
