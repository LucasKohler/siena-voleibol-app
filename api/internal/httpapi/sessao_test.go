package httpapi_test

// Testes do requisito "Sessão revogável e proteção de origem" (spec
// autenticacao) e das decisões D2/D4 do design: cookie opaco com os atributos
// definidos, rotação do token, logout, versão de sessão obsoleta, cache
// privado e checagem de Origin em mutações.
//
// O contrato mínimo usado aqui e esperado de 2.2 é:
//
//   - autenticacao.NovasSessoes(pool *pgxpool.Pool, origemWeb string, seguro bool) *Sessoes
//   - (*Sessoes).Carregar(proximo http.Handler) http.Handler, que carrega e
//     salva a sessão (inclusive emitindo o Set-Cookie) como o SCS LoadAndSave
//   - (*Sessoes).Promover(ctx context.Context, usuarioID string, versao int) error,
//     que grava a identidade e a versão na sessão atual e renova o token
//   - httpapi.NovoRoteadorComSessao(log *slog.Logger, pronto func(context.Context) error, sessoes *autenticacao.Sessoes) http.Handler
//
// As rotas reais são GET /api/auth/session e POST /api/auth/logout. A primeira
// responde 200 com {"user_id","role","status"} para uma sessão válida e 401 sem
// sessão, cookie forjado ou versão obsoleta; a segunda responde 204 e encerra
// só a sessão do pedido, 401 sem sessão e 403 para Origin ausente ou diferente
// de origemWeb. As duas usam Cache-Control: no-store em qualquer resposta.
//
// A rota de promoção (POST /teste/promover) existe só no harness: ela grava a
// conta sintética na sessão atual e renova o token pela mesma operação que o
// login e o cadastro usarão. Todos os dados são sintéticos e isolados por banco.

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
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
	nomeDoCookie      = "siena_sessao"
	origemDaWeb       = "http://localhost:3000"
	caminhoDaSessao   = "/api/auth/session"
	caminhoDoLogout   = "/api/auth/logout"
	caminhoDaPromocao = "/teste/promover"
	// caminhoDoRascunhoDeTeste abre um rascunho de A03 na sessão do pedido.
	caminhoDoRascunhoDeTeste = "/teste/rascunho"
)

// estadoDaSessao é o corpo mínimo que o Next usa para decidir a etapa do
// usuário: identidade, papel e status administrativo.
type estadoDaSessao struct {
	UsuarioID string `json:"user_id"`
	Papel     string `json:"role"`
	Status    string `json:"status"`
}

// contaSintetica identifica uma conta criada no banco descartável do teste.
type contaSintetica struct {
	ID     string
	Versao int
}

// ambienteDeSessao reúne o roteador real com sessão e o banco que lastreia as
// contas sintéticas.
type ambienteDeSessao struct {
	servidor http.Handler
	sessoes  *autenticacao.Sessoes
	pool     *pgxpool.Pool
	atleta   contaSintetica
	pendente contaSintetica
}

func prontoOK(context.Context) error { return nil }

func registradorDeTeste() *slog.Logger {
	return slog.New(slog.NewJSONHandler(io.Discard, nil))
}

func novoAmbienteDeSessao(t *testing.T, seguro bool) *ambienteDeSessao {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	atleta := criarConta(t, pool, "atleta.teste@siena.invalid", "athlete", "active")
	pendente := criarConta(t, pool, "pendente.teste@siena.invalid", "athlete", "pending_approval")

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, seguro)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	// Só a rota de promoção é montada pelo harness; as demais são as rotas
	// reais do roteador com sessão.
	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	mux.Handle("POST "+caminhoDoRascunhoDeTeste, sessoes.Carregar(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := sessoes.AbrirRascunhoLocal(r.Context(), "{}"); err != nil {
			httpapi.EscreverErro(w, http.StatusInternalServerError, "internal", "abrir o rascunho")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})))
	mux.Handle("/", roteador)

	return &ambienteDeSessao{
		servidor: mux,
		sessoes:  sessoes,
		pool:     pool,
		atleta:   atleta,
		pendente: pendente,
	}
}

func criarConta(t *testing.T, pool *pgxpool.Pool, email, papel, status string) contaSintetica {
	t.Helper()

	var conta contaSintetica
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', $2, $3)
RETURNING id::text, session_version`, email, papel, status).Scan(&conta.ID, &conta.Versao)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", email, err)
	}
	return conta
}

// avancarVersao simula a mudança administrativa ou a troca de senha que
// incrementa users.session_version na mesma transação da decisão.
func (a *ambienteDeSessao) avancarVersao(t *testing.T, conta *contaSintetica) {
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

// rotaDePromocao é o harness de emissão de sessão: executa a mesma operação de
// promoção que o login e a conclusão do cadastro usarão, com a conta sintética
// indicada no formulário.
func rotaDePromocao(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			httpapi.EscreverErro(w, http.StatusBadRequest, "invalid_request", "formulário inválido")
			return
		}
		versao, err := strconv.Atoi(r.PostForm.Get("versao"))
		usuario := r.PostForm.Get("usuario")
		if err != nil || usuario == "" {
			httpapi.EscreverErro(w, http.StatusBadRequest, "invalid_request", "conta sintética inválida")
			return
		}
		if err := sessoes.Promover(r.Context(), usuario, versao); err != nil {
			httpapi.EscreverErro(w, http.StatusInternalServerError, "internal", "promover a sessão")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

func requisicao(t *testing.T, servidor http.Handler, req *http.Request, cookie *http.Cookie) *http.Response {
	t.Helper()

	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	servidor.ServeHTTP(rec, req)
	return rec.Result()
}

func buscar(t *testing.T, servidor http.Handler, caminho string, cookie *http.Cookie) *http.Response {
	t.Helper()
	return requisicao(t, servidor, httptest.NewRequest(http.MethodGet, caminho, nil), cookie)
}

func enviar(t *testing.T, servidor http.Handler, caminho string, form url.Values, origem string, cookie *http.Cookie) *http.Response {
	t.Helper()

	var corpo io.Reader
	if form != nil {
		corpo = strings.NewReader(form.Encode())
	}
	req := httptest.NewRequest(http.MethodPost, caminho, corpo)
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, cookie)
}

func promover(t *testing.T, a *ambienteDeSessao, origem string, cookie *http.Cookie, conta contaSintetica) (*http.Response, *http.Cookie) {
	t.Helper()

	form := url.Values{
		"usuario": {conta.ID},
		"versao":  {strconv.Itoa(conta.Versao)},
	}
	resp := enviar(t, a.servidor, caminhoDaPromocao, form, origem, cookie)
	return resp, cookieDaResposta(t, resp, nomeDoCookie)
}

func abrirSessao(t *testing.T, a *ambienteDeSessao, conta contaSintetica) *http.Cookie {
	t.Helper()

	resp, cookie := promover(t, a, origemDaWeb, nil, conta)
	exigirStatus(t, resp, http.StatusNoContent)
	if cookie == nil {
		t.Fatalf("a promoção da conta %q não emitiu o cookie %q", conta.ID, nomeDoCookie)
	}
	return cookie
}

func cookieDaResposta(t *testing.T, resp *http.Response, nome string) *http.Cookie {
	t.Helper()

	for _, cookie := range resp.Cookies() {
		if cookie.Name == nome {
			return cookie
		}
	}
	return nil
}

func exigirStatus(t *testing.T, resp *http.Response, quer int) {
	t.Helper()

	if resp.StatusCode == quer {
		return
	}
	corpo, _ := io.ReadAll(resp.Body)
	resp.Body = io.NopCloser(strings.NewReader(string(corpo)))
	t.Fatalf("status = %d, quer %d (corpo: %s)", resp.StatusCode, quer, corpo)
}

func exigirSemCache(t *testing.T, resp *http.Response) {
	t.Helper()

	controle := resp.Header.Get("Cache-Control")
	if !strings.Contains(controle, "no-store") {
		t.Errorf("Cache-Control = %q, quer conter %q", controle, "no-store")
	}
	if strings.Contains(controle, "public") {
		t.Errorf("Cache-Control = %q; resposta privada não pode ser pública", controle)
	}
}

func exigirAtributosDoCookie(t *testing.T, cookie *http.Cookie, seguro bool) {
	t.Helper()

	if cookie.Name != nomeDoCookie {
		t.Errorf("nome do cookie = %q, quer %q", cookie.Name, nomeDoCookie)
	}
	if cookie.Value == "" {
		t.Error("cookie da sessão veio vazio")
	}
	if !cookie.HttpOnly {
		t.Error("cookie da sessão sem HttpOnly")
	}
	if cookie.Path != "/" {
		t.Errorf("Path do cookie = %q, quer %q", cookie.Path, "/")
	}
	if cookie.SameSite != http.SameSiteLaxMode {
		t.Errorf("SameSite do cookie = %v, quer %v", cookie.SameSite, http.SameSiteLaxMode)
	}
	if cookie.Secure != seguro {
		t.Errorf("Secure do cookie = %v, quer %v", cookie.Secure, seguro)
	}
}

func exigirCookieOpaco(t *testing.T, cookie *http.Cookie, conta contaSintetica, email string) {
	t.Helper()

	valor := strings.ToLower(cookie.Value)
	for _, proibido := range []string{strings.ToLower(conta.ID), strings.ToLower(email), "athlete", "active"} {
		if proibido != "" && strings.Contains(valor, proibido) {
			t.Errorf("cookie %q contém %q; a sessão deve ser opaca", cookie.Value, proibido)
		}
	}
}

func decodificarEstado(t *testing.T, resp *http.Response) estadoDaSessao {
	t.Helper()
	defer resp.Body.Close()

	corpo, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler o corpo do estado da sessão: %v", err)
	}
	var estado estadoDaSessao
	if err := json.Unmarshal(corpo, &estado); err != nil {
		t.Fatalf("corpo do estado da sessão não é JSON válido: %v (corpo: %s)", err, corpo)
	}
	return estado
}

// verificarStatusSemSessao cobre o contrato de status do servidor de
// autenticação sem qualquer sessão. A verificação roda só com um http.Handler,
// para poder ser apontada para o roteador atual antes de 2.2 e comprovar o 404
// da base.
func verificarStatusSemSessao(t *testing.T, servidor http.Handler) {
	t.Helper()

	casos := []struct {
		nome   string
		resp   *http.Response
		status int
	}{
		{"Sessão sem autenticação", buscar(t, servidor, caminhoDaSessao, nil), http.StatusUnauthorized},
		{"Sessão com token forjado", buscar(t, servidor, caminhoDaSessao, &http.Cookie{Name: nomeDoCookie, Value: "token-forjado"}), http.StatusUnauthorized},
		{"Logout sem origem", enviar(t, servidor, caminhoDoLogout, nil, "", nil), http.StatusForbidden},
		{"Logout de origem estranha", enviar(t, servidor, caminhoDoLogout, nil, "http://malicioso.invalid", nil), http.StatusForbidden},
		{"Logout sem sessão", enviar(t, servidor, caminhoDoLogout, nil, origemDaWeb, nil), http.StatusUnauthorized},
	}
	for _, caso := range casos {
		if caso.resp.StatusCode != caso.status {
			t.Errorf("%s: status = %d, quer %d", caso.nome, caso.resp.StatusCode, caso.status)
		}
	}
}

// verificarRespostaPrivada cobre o Cache-Control das respostas de identidade e
// também depende só de um http.Handler, pelo mesmo motivo.
func verificarRespostaPrivada(t *testing.T, servidor http.Handler) {
	t.Helper()

	exigirSemCache(t, buscar(t, servidor, caminhoDaSessao, nil))
	exigirSemCache(t, buscar(t, servidor, caminhoDaSessao, &http.Cookie{Name: nomeDoCookie, Value: "token-forjado"}))
	exigirSemCache(t, enviar(t, servidor, caminhoDoLogout, nil, "", nil))
	exigirSemCache(t, enviar(t, servidor, caminhoDoLogout, nil, origemDaWeb, nil))
}

func TestSessaoStatusSemAutenticacao(t *testing.T) {
	a := novoAmbienteDeSessao(t, false)
	verificarStatusSemSessao(t, a.servidor)
}

func TestSessaoRespostasPrivadas(t *testing.T) {
	a := novoAmbienteDeSessao(t, false)
	verificarRespostaPrivada(t, a.servidor)
}

func TestSessaoRevogavelEProtecaoDeOrigem(t *testing.T) {
	a := novoAmbienteDeSessao(t, false)

	t.Run("Sessão emitida tem cookie opaco com os atributos definidos", func(t *testing.T) {
		resp, cookie := promover(t, a, origemDaWeb, nil, a.atleta)
		exigirStatus(t, resp, http.StatusNoContent)
		if cookie == nil {
			t.Fatalf("a promoção não emitiu o cookie %q", nomeDoCookie)
		}
		exigirAtributosDoCookie(t, cookie, false)
		exigirCookieOpaco(t, cookie, a.atleta, "atleta.teste@siena.invalid")
	})

	t.Run("Sessão autenticada consulta o próprio estado", func(t *testing.T) {
		cookie := abrirSessao(t, a, a.atleta)

		resp := buscar(t, a.servidor, caminhoDaSessao, cookie)
		exigirStatus(t, resp, http.StatusOK)
		exigirSemCache(t, resp)

		estado := decodificarEstado(t, resp)
		if estado.UsuarioID != a.atleta.ID {
			t.Errorf("user_id = %q, quer %q", estado.UsuarioID, a.atleta.ID)
		}
		if estado.Papel != "athlete" {
			t.Errorf("role = %q, quer %q", estado.Papel, "athlete")
		}
		if estado.Status != "active" {
			t.Errorf("status = %q, quer %q", estado.Status, "active")
		}
	})

	t.Run("Atleta pendente consulta o próprio estado", func(t *testing.T) {
		cookie := abrirSessao(t, a, a.pendente)

		resp := buscar(t, a.servidor, caminhoDaSessao, cookie)
		exigirStatus(t, resp, http.StatusOK)
		estado := decodificarEstado(t, resp)
		if estado.Papel != "athlete" {
			t.Errorf("role = %q, quer %q", estado.Papel, "athlete")
		}
		if estado.Status != "pending_approval" {
			t.Errorf("status = %q, quer %q", estado.Status, "pending_approval")
		}
	})

	t.Run("Promoção renova o token e invalida o anterior", func(t *testing.T) {
		primeira := abrirSessao(t, a, a.atleta)

		resp, segunda := promover(t, a, origemDaWeb, primeira, a.atleta)
		exigirStatus(t, resp, http.StatusNoContent)
		if segunda == nil {
			t.Fatalf("a promoção não emitiu um novo cookie %q", nomeDoCookie)
		}
		if segunda.Value == primeira.Value {
			t.Fatal("o token da sessão não mudou na promoção")
		}
		exigirAtributosDoCookie(t, segunda, false)

		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, primeira), http.StatusUnauthorized)
		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, segunda), http.StatusOK)
	})

	t.Run("Logout encerra a sessão atual", func(t *testing.T) {
		cookie := abrirSessao(t, a, a.atleta)
		outra := abrirSessao(t, a, a.atleta)

		resp := enviar(t, a.servidor, caminhoDoLogout, nil, origemDaWeb, cookie)
		exigirStatus(t, resp, http.StatusNoContent)
		exigirSemCache(t, resp)

		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusUnauthorized)
		// Só a sessão do pedido é encerrada; outra sessão da mesma conta segue.
		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, outra), http.StatusOK)
	})

	t.Run("Origem ausente ou estranha não altera a sessão", func(t *testing.T) {
		cookie := abrirSessao(t, a, a.atleta)

		for _, origem := range []string{"", "http://malicioso.invalid", "http://localhost:3001"} {
			resp := enviar(t, a.servidor, caminhoDoLogout, nil, origem, cookie)
			if resp.StatusCode != http.StatusForbidden {
				t.Errorf("logout com Origin %q: status = %d, quer %d", origem, resp.StatusCode, http.StatusForbidden)
			}
			exigirSemCache(t, resp)
		}

		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusOK)
	})

	t.Run("Versão de sessão obsoleta deixa de autorizar", func(t *testing.T) {
		primeira := abrirSessao(t, a, a.atleta)
		segunda := abrirSessao(t, a, a.atleta)
		if primeira.Value == segunda.Value {
			t.Fatal("duas emissões independentes devolveram o mesmo token")
		}
		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, primeira), http.StatusOK)
		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, segunda), http.StatusOK)

		a.avancarVersao(t, &a.atleta)

		for _, cookie := range []*http.Cookie{primeira, segunda} {
			exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusUnauthorized)
		}

		renovada := abrirSessao(t, a, a.atleta)
		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, renovada), http.StatusOK)
	})
}

func TestSessaoCookieSeguroForaDoLocalhost(t *testing.T) {
	a := novoAmbienteDeSessao(t, true)

	resp, cookie := promover(t, a, origemDaWeb, nil, a.atleta)
	exigirStatus(t, resp, http.StatusNoContent)
	if cookie == nil {
		t.Fatalf("a promoção não emitiu o cookie %q", nomeDoCookie)
	}
	exigirAtributosDoCookie(t, cookie, true)
}

func TestRoteadorComSessaoPreservaSaude(t *testing.T) {
	a := novoAmbienteDeSessao(t, false)

	exigirStatus(t, buscar(t, a.servidor, "/api/healthz", nil), http.StatusOK)
	exigirStatus(t, buscar(t, a.servidor, "/api/readyz", nil), http.StatusOK)
}
