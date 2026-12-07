package httpapi_test

// Testes do requisito "Fila administrativa B02" (spec gestao-de-cadastros) e
// das decisões D5/D7 do design: a fila real de cadastros pendentes servida pelo
// roteador com sessão, sobre o PostgreSQL descartável do teste.
//
// O contrato mínimo usado aqui e esperado de 11.2 é:
//
//   - GET /api/admin/cadastros, protegido por httpapi.ExigirAdmin (3.2),
//     responde 200 com
//     {"filter":"pending_approval","total":N,"registrations":[...]} para um
//     admin ativo e sem cache compartilhado;
//   - cada item traz os dados da análise (user_id, name, birth_date,
//     primary_position, secondary_position, jersey_number), a categoria
//     declarada (category_id, category_name), o status, a revisão exibida ao
//     admin (revision) e o instante do envio (submitted_at, RFC 3339);
//   - a fila lista somente contas athlete/pending_approval, da solicitação
//     mais antiga para a mais recente: contas ativas, recusadas e o próprio
//     admin ficam fora;
//   - ?status=pending_approval é o filtro explícito de B02 e devolve o mesmo
//     conjunto; um valor que não é o da fila responde 422 com "invalid_filter",
//     e a área de gestão de contas recusadas (13.x) estende o filtro depois;
//   - sem sessão a resposta é 401 e coach ou admin inativo recebem 403 sem
//     alterar a solicitação (status, revisão e fila permanecem intactos);
//   - a resposta nunca repete hash de senha.
//
// A pendência recém-criada nasce do fluxo real de A03–A05 pelas rotas do
// roteador com sessão; as contas ativa e recusada são fixtures diretas no banco
// descartável, e o admin e o coach entram pela rota real de login. Todos os
// dados são sintéticos.
//
// TestFilaB02RotaDeLeituraNoRoteadorReal não depende do banco: ele confere que
// /api/admin/cadastros existe no roteador real e é de leitura (POST responde
// 405), o que hoje falha com 404 e comprova a fila ainda ausente.

import (
	"bytes"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const caminhoDaFilaB02 = "/api/admin/cadastros"

// cadastroDaFila é um item de B02 como o Next o apresenta ao admin.
type cadastroDaFila struct {
	UsuarioID         string  `json:"user_id"`
	Nome              string  `json:"name"`
	Nascimento        string  `json:"birth_date"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
	NumeroDaCamisa    *int    `json:"jersey_number"`
	CategoriaID       string  `json:"category_id"`
	CategoriaNome     string  `json:"category_name"`
	Status            string  `json:"status"`
	Revisao           int     `json:"revision"`
	EnviadoEm         string  `json:"submitted_at"`
}

// filaB02 é o corpo de GET /api/admin/cadastros.
type filaB02 struct {
	Filtro    string           `json:"filter"`
	Total     int              `json:"total"`
	Cadastros []cadastroDaFila `json:"registrations"`
}

// ambienteDaFila reúne o roteador com sessão, o banco descartável e as contas
// sintéticas da fila.
type ambienteDaFila struct {
	servidor     http.Handler
	pool         *pgxpool.Pool
	admin        contaSintetica
	adminInativo contaSintetica
	coach        contaSintetica
	antigo       contaSintetica
	ativo        contaSintetica
	recusado     contaSintetica
	recente      confirmacaoDeCadastro
}

// cadastroSintetico descreve uma conta de atleta com ficha completa, gravada
// direto no banco para os estados que a fila precisa excluir.
type cadastroSintetico struct {
	email      string
	nome       string
	nascimento string
	posicao    string
	categoria  string
	status     string
}

func novaFilaB02(t *testing.T) *ambienteDaFila {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas administrativas: %v", err)
	}

	a := &ambienteDaFila{
		pool:         pool,
		admin:        criarContaDeLogin(t, pool, "fila.admin@siena.invalid", "", "admin", "active", hash),
		adminInativo: criarContaDeLogin(t, pool, "fila.admin.inativo@siena.invalid", "", "admin", "pending_approval", hash),
		coach:        criarContaDeLogin(t, pool, "fila.coach@siena.invalid", "", "coach", "active", hash),
		antigo: criarCadastroSintetico(t, pool, cadastroSintetico{
			email:      "fila.antigo@siena.invalid",
			nome:       "Atleta Pendente Antigo",
			nascimento: "2003-02-11",
			posicao:    "Oposta",
			categoria:  "fem_base",
			status:     "pending_approval",
		}),
		ativo: criarCadastroSintetico(t, pool, cadastroSintetico{
			email:      "fila.ativo@siena.invalid",
			nome:       "Atleta Já Aprovado",
			nascimento: "1997-06-01",
			posicao:    "Central",
			categoria:  "masc_comp",
			status:     "active",
		}),
		recusado: criarCadastroSintetico(t, pool, cadastroSintetico{
			email:      "fila.recusado@siena.invalid",
			nome:       "Atleta Recusado",
			nascimento: "2000-11-30",
			posicao:    "Líbero",
			categoria:  "masc_base",
			status:     "rejected",
		}),
	}

	// A solicitação antiga é de duas horas atrás para a fila ter uma ordem
	// estável e a mais urgente primeiro.
	if _, err := pool.Exec(t.Context(), `
UPDATE users
SET created_at = now() - interval '2 hours', updated_at = now() - interval '2 hours'
WHERE id = $1::uuid`, a.antigo.ID); err != nil {
		t.Fatalf("envelhecer a solicitação pendente: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET created_at = now() - interval '2 hours', updated_at = now() - interval '2 hours'
WHERE user_id = $1::uuid`, a.antigo.ID); err != nil {
		t.Fatalf("envelhecer a ficha da solicitação pendente: %v", err)
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	a.servidor = httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	// O cadastro recém-enviado percorre A03, A04 e A05 pelas rotas reais.
	a.recente = a.enviarCadastroLocal(t, "fila.recente@siena.invalid")

	return a
}

// criarCadastroSintetico grava a conta do atleta e a ficha completa na mesma
// transação, como a confirmação de A05 faria.
func criarCadastroSintetico(t *testing.T, pool *pgxpool.Pool, c cadastroSintetico) contaSintetica {
	t.Helper()

	var conta contaSintetica
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status, rejection_reason)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', $2,
        CASE WHEN $2 = 'rejected' THEN 'documento ilegível' ELSE NULL END)
RETURNING id::text, session_version`, c.email, c.status).Scan(&conta.ID, &conta.Versao)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", c.email, err)
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, $3::date, $4, $5)`,
		conta.ID, c.nome, c.nascimento, c.posicao, c.categoria); err != nil {
		t.Fatalf("criar a ficha sintética %q: %v", c.email, err)
	}
	return conta
}

// enviarCadastroLocal conclui A03–A05 pela API real e devolve a confirmação
// pendente criada.
func (a *ambienteDaFila) enviarCadastroLocal(t *testing.T, email string) confirmacaoDeCadastro {
	t.Helper()

	respAcesso := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador: email,
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirEtapaDoCadastro(t, respAcesso, "dados")
	sessao := cookieDaResposta(t, respAcesso, nomeDoCookie)
	if sessao == nil {
		t.Fatalf("A03 não emitiu o cookie %q", nomeDoCookie)
	}

	respDados := postJSONComSessao(t, a.servidor, caminhoApiDados, pedidoDeDados{
		Nome:              "Atleta Recém-Enviado",
		Nascimento:        "1999-08-22",
		PosicaoPrincipal:  "Levantador",
		PosicaoSecundaria: "Central",
		NumeroDaCamisa:    inteiro(7),
	}, origemDaWeb, sessao)
	exigirEtapaDoCadastro(t, respDados, "categoria")
	sessao = cookieDeContinuacao(t, respDados, sessao)

	respCategoria := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{
		CategoriaID: "fem_comp",
	}, origemDaWeb, sessao)
	confirmacao, _, _ := exigirConfirmacaoDoCadastro(t, respCategoria, http.StatusCreated)
	return confirmacao
}

// entrar abre a sessão de uma conta sintética pela rota real de login.
func (a *ambienteDaFila) entrar(t *testing.T, email string) *http.Cookie {
	t.Helper()

	resp := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: email,
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusOK)
	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("o login de %q não emitiu o cookie %q", email, nomeDoCookie)
	}
	return cookie
}

// lerFila consulta a fila e devolve a lista decodificada com o corpo bruto,
// que as checagens de vazamento usam.
func (a *ambienteDaFila) lerFila(t *testing.T, caminho string, cookie *http.Cookie) (filaB02, []byte) {
	t.Helper()

	resp := buscar(t, a.servidor, caminho, cookie)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[filaB02](t, corpo), corpo
}

func TestFilaB02IncluiCadastroRecemEnviado(t *testing.T) {
	a := novaFilaB02(t)
	cookie := a.entrar(t, "fila.admin@siena.invalid")

	fila, corpo := a.lerFila(t, caminhoDaFilaB02, cookie)

	if fila.Filtro != "pending_approval" {
		t.Errorf("filter = %q, quer %q", fila.Filtro, "pending_approval")
	}
	if fila.Total != 2 {
		t.Errorf("total = %d, quer 2 (as duas pendências)", fila.Total)
	}
	if len(fila.Cadastros) != 2 {
		t.Fatalf("registrations = %d itens, quer 2 (corpo: %s)", len(fila.Cadastros), corpo)
	}

	// A ordem é a da análise: a solicitação mais antiga primeiro.
	ids := make([]string, 0, len(fila.Cadastros))
	for _, cadastro := range fila.Cadastros {
		ids = append(ids, cadastro.UsuarioID)
	}
	if !slices.Equal(ids, []string{a.antigo.ID, a.recente.UsuarioID}) {
		t.Fatalf("ordem da fila = %v, quer [%s %s]", ids, a.antigo.ID, a.recente.UsuarioID)
	}

	antigo := fila.Cadastros[0]
	if antigo.Nome != "Atleta Pendente Antigo" || antigo.CategoriaID != "fem_base" {
		t.Errorf("primeiro item = %+v, quer a solicitação antiga em fem_base", antigo)
	}

	// O cadastro recém-enviado traz a ficha de A04, a categoria declarada em
	// A05 e a revisão que B02 usará para decidir.
	recente := fila.Cadastros[1]
	if recente.UsuarioID != a.recente.UsuarioID {
		t.Errorf("user_id do cadastro recém-enviado = %q, quer %q", recente.UsuarioID, a.recente.UsuarioID)
	}
	if recente.Nome != "Atleta Recém-Enviado" {
		t.Errorf("name = %q, quer %q", recente.Nome, "Atleta Recém-Enviado")
	}
	if !strings.HasPrefix(recente.Nascimento, "1999-08-22") {
		t.Errorf("birth_date = %q, quer a data 1999-08-22", recente.Nascimento)
	}
	if recente.PosicaoPrincipal != "Levantador" {
		t.Errorf("primary_position = %q, quer Levantador", recente.PosicaoPrincipal)
	}
	if recente.PosicaoSecundaria == nil || *recente.PosicaoSecundaria != "Central" {
		t.Errorf("secondary_position = %v, quer Central", recente.PosicaoSecundaria)
	}
	if recente.NumeroDaCamisa == nil || *recente.NumeroDaCamisa != 7 {
		t.Errorf("jersey_number = %v, quer 7", recente.NumeroDaCamisa)
	}
	if recente.CategoriaID != "fem_comp" || recente.CategoriaNome != "Feminino Competição" {
		t.Errorf("categoria do cadastro = %q/%q, quer fem_comp/Feminino Competição",
			recente.CategoriaID, recente.CategoriaNome)
	}
	if recente.Status != "pending_approval" {
		t.Errorf("status = %q, quer %q", recente.Status, "pending_approval")
	}
	if recente.Revisao != a.recente.Revisao {
		t.Errorf("revision = %d, quer %d (a revisão exibida ao admin)", recente.Revisao, a.recente.Revisao)
	}
	enviadoEm, err := time.Parse(time.RFC3339, recente.EnviadoEm)
	if err != nil {
		t.Errorf("submitted_at = %q não é RFC 3339: %v", recente.EnviadoEm, err)
	} else if time.Since(enviadoEm) > 5*time.Minute {
		t.Errorf("submitted_at = %q, quer o instante do envio recém-confirmado", recente.EnviadoEm)
	}

	// Estados finais e o próprio admin ficam fora da fila de pendências.
	if slices.Contains(ids, a.ativo.ID) {
		t.Error("a fila incluiu a conta já aprovada")
	}
	if slices.Contains(ids, a.recusado.ID) {
		t.Error("a fila incluiu a conta recusada")
	}
	if slices.Contains(ids, a.admin.ID) || slices.Contains(ids, a.coach.ID) {
		t.Error("a fila incluiu uma conta administrativa")
	}
	for _, cadastro := range fila.Cadastros {
		if cadastro.Status != "pending_approval" {
			t.Errorf("item da fila com status %q: %s", cadastro.Status, cadastro.UsuarioID)
		}
	}

	// A fila é privada e não repete o hash armazenado.
	if bytes.Contains(corpo, []byte("password")) {
		t.Errorf("a fila expôs campo de senha: %s", corpo)
	}
	if bytes.Contains(corpo, []byte("hash-sintetico-de-teste")) {
		t.Errorf("a fila expôs o hash armazenado: %s", corpo)
	}
}

func TestFilaB02FiltraPorPendencia(t *testing.T) {
	a := novaFilaB02(t)
	cookie := a.entrar(t, "fila.admin@siena.invalid")

	// O banco tem quatro atletas e o admin; só as duas pendências entram.
	var atletas int
	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM users WHERE role = 'athlete'`).Scan(&atletas); err != nil {
		t.Fatalf("contar os atletas sintéticos: %v", err)
	}
	if atletas != 4 {
		t.Fatalf("atletas no banco = %d, quer 4 (antigo, ativo, recusado e recente)", atletas)
	}

	esperado := []string{a.antigo.ID, a.recente.UsuarioID}
	for _, caminho := range []string{
		caminhoDaFilaB02,
		caminhoDaFilaB02 + "?status=pending_approval",
	} {
		t.Run(caminho, func(t *testing.T) {
			fila, corpo := a.lerFila(t, caminho, cookie)

			if fila.Filtro != "pending_approval" {
				t.Errorf("filter = %q, quer %q", fila.Filtro, "pending_approval")
			}
			ids := make([]string, 0, len(fila.Cadastros))
			for _, cadastro := range fila.Cadastros {
				ids = append(ids, cadastro.UsuarioID)
			}
			if !slices.Equal(ids, esperado) {
				t.Errorf("ids da fila = %v, quer %v (corpo: %s)", ids, esperado, corpo)
			}
			if fila.Total != len(esperado) {
				t.Errorf("total = %d, quer %d", fila.Total, len(esperado))
			}
		})
	}

	// Um filtro que não é o da fila é recusado em vez de devolver outra lista.
	resp := buscar(t, a.servidor, caminhoDaFilaB02+"?status=invalido", cookie)
	exigirErroDoCadastro(t, resp, http.StatusUnprocessableEntity, "invalid_filter")
}

// TestFilaB02RotaDeLeituraNoRoteadorReal confere que a rota da fila existe no
// roteador com sessão e é de leitura: um POST responde 405 no mux, sem alcançar
// a sessão nem o banco. Antes de 11.2 o caminho é desconhecido e responde 404,
// que é a falha esperada da fila ainda ausente. Este caso não depende do
// PostgreSQL de teste.
func TestFilaB02RotaDeLeituraNoRoteadorReal(t *testing.T) {
	// A construção do roteador não consulta o banco; o 405 é decidido pelo
	// mux antes de qualquer middleware de sessão.
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	resp := enviar(t, servidor, caminhoDaFilaB02, nil, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusMethodNotAllowed)
}

func TestFilaB02NegadaSemSessaoECoach(t *testing.T) {
	a := novaFilaB02(t)

	casos := []struct {
		nome   string
		email  string
		status int
		codigo string
	}{
		{"Sem sessão", "", http.StatusUnauthorized, "unauthorized"},
		{"Coach ativo", "fila.coach@siena.invalid", http.StatusForbidden, "forbidden"},
		{"Admin inativo", "fila.admin.inativo@siena.invalid", http.StatusForbidden, "forbidden"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			var cookie *http.Cookie
			if caso.email != "" {
				cookie = a.entrar(t, caso.email)
			}
			resp := buscar(t, a.servidor, caminhoDaFilaB02, cookie)
			exigirErroDoCadastro(t, resp, caso.status, caso.codigo)
		})
	}

	// A tentativa do coach não altera a solicitação: status, revisão e versão
	// de sessão continuam os do envio.
	for _, id := range []string{a.antigo.ID, a.recente.UsuarioID} {
		var (
			status  string
			revisao int
			versao  int
		)
		if err := a.pool.QueryRow(t.Context(), `
SELECT status, revision, session_version
FROM users
WHERE id = $1::uuid`, id).Scan(&status, &revisao, &versao); err != nil {
			t.Fatalf("consultar a solicitação %q: %v", id, err)
		}
		if status != "pending_approval" || revisao != 1 || versao != 1 {
			t.Errorf("solicitação %q = %s/revisão %d/versão %d depois das tentativas, quer pending_approval/1/1",
				id, status, revisao, versao)
		}
	}

	// O admin ativo continua vendo a mesma fila.
	cookie := a.entrar(t, "fila.admin@siena.invalid")
	fila, corpo := a.lerFila(t, caminhoDaFilaB02, cookie)
	if fila.Total != 2 || len(fila.Cadastros) != 2 {
		t.Fatalf("fila depois das tentativas = %d itens, quer 2 (corpo: %s)", len(fila.Cadastros), corpo)
	}
}
