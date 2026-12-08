package httpapi_test

// Testes de autorização e cadastro do par 10.1: A06 (spec onboarding-atleta →
// "Acesso durante a análise e saída de A06"), D2 e a tela A06.
//
// O contrato mínimo usado aqui e esperado de 10.2 é:
//
//   - GET /api/cadastro/em-analise responde 200 com o resumo da própria conta
//     autenticada: {"user_id","name","status","category_id","category_name",
//     "revision"}. A sessão precisa ser válida; papel diferente de athlete
//     recebe 403 e cookie ausente, expirado ou de versão obsoleta recebe 401.
//     Todas as respostas usam Cache-Control: no-store.
//   - PUT /api/cadastro/categoria recebe {"category_id"} e altera somente a
//     categoria da ficha da própria sessão. A correção válida conserva o
//     user_id, a identidade e o status pending_approval, incrementa revision e
//     atualiza athlete_profiles.category_id na mesma transação. Categoria fora
//     do catálogo responde 422 "invalid_category"; Origin ausente ou estranho
//     responde 403 "forbidden"; sessão revogada responde 401 "unauthorized";
//     uma decisão administrativa que já encerrou a análise, mas ainda não
//     revogou a sessão, responde 409 "review_closed" sem sobrescrever a ficha.
//     O POST de A05 continua sendo o único caminho que cria a pendência.
//   - httpapi.ExigirAtletaAtivo(sessoes *autenticacao.Sessoes, proximo
//     http.Handler) http.Handler é o middleware reutilizável das operações
//     futuras reservadas a atleta ativo. Sem sessão válida responde 401; papel
//     diferente de athlete ou status diferente de active responde 403; a
//     sessão válida de atleta ativo alcança o handler. As respostas são
//     privadas (no-store). A rota /teste/atleta/operacao existe só neste
//     harness e não é registrada no roteador de produção.
//
// A conta, a sessão e o catálogo são os reais do app sobre o PostgreSQL
// descartável do teste. Todo dado é sintético.
//
// A suíte só compila depois que 10.2 acrescentar o middleware e as duas rotas.
// O vermelho do gate foi comprovado com um harness temporário (stub do
// middleware, do proxy do Next e da página de A06) que não permanece na
// worktree; aqui ficam apenas os testes permanentes.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	// caminhoDaEmAnalise é o resumo de A06.
	caminhoDaEmAnalise = "/api/cadastro/em-analise"
	// caminhoDaOperacaoDeAtleta é a fixture das operações reservadas a ativo.
	caminhoDaOperacaoDeAtleta = "/teste/atleta/operacao"
)

// resumoDaAnalise é o corpo de GET /api/cadastro/em-analise e o retorno da
// correção de categoria. A posição não entra no contrato de A06.
type resumoDaAnalise struct {
	UsuarioID     string `json:"user_id"`
	Nome          string `json:"name"`
	Status        string `json:"status"`
	CategoriaID   string `json:"category_id"`
	CategoriaNome string `json:"category_name"`
	Revisao       int    `json:"revision"`
}

// pedidoDeEdicaoCategoria é o corpo de PUT /api/cadastro/categoria.
type pedidoDeEdicaoCategoria struct {
	CategoriaID string `json:"category_id"`
}

// ambienteDeAnalise reúne o roteador real, as sessões e o banco descartável.
// A rota de promoção é a única montada pelo harness, como nos testes de sessão.
type ambienteDeAnalise struct {
	servidor http.Handler
	pool     *pgxpool.Pool
	sessoes  *autenticacao.Sessoes
}

func novoAmbienteDeAnalise(t *testing.T) *ambienteDeAnalise {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	mux.Handle("/", roteador)

	return &ambienteDeAnalise{servidor: mux, pool: pool, sessoes: sessoes}
}

// promover grava a conta sintética na sessão atual pela mesma operação do
// login e do cadastro.
func (a *ambienteDeAnalise) promover(t *testing.T, conta contaSintetica) *http.Cookie {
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

// criarAtleta grava a conta sintética e a ficha do atleta com a categoria
// indicada, como o clube verá na fila de B02.
func (a *ambienteDeAnalise) criarAtleta(t *testing.T, email, nome, status, categoriaID string) contaSintetica {
	t.Helper()

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}
	conta := criarContaDeLogin(t, a.pool, email, "", "athlete", status, hash)

	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id
)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantador', $3)`,
		conta.ID, nome, categoriaID); err != nil {
		t.Fatalf("criar o perfil sintético da conta %q: %v", conta.ID, err)
	}
	return conta
}

// registrarPendente percorre A03, A04 e A05 pelas rotas reais e devolve a
// pendência criada e a sessão promovida.
func (a *ambienteDeAnalise) registrarPendente(t *testing.T, email, segundoIdentificador string) (confirmacaoDeCadastro, *http.Cookie) {
	t.Helper()

	respAcesso := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador:        email,
		SegundoIdentificador: segundoIdentificador,
		Senha:                senhaDeTeste,
	}, origemDaWeb, nil)
	exigirEtapaDoCadastro(t, respAcesso, "dados")
	sessao := cookieDaResposta(t, respAcesso, nomeDoCookie)
	if sessao == nil {
		t.Fatalf("A03 não emitiu o cookie %q", nomeDoCookie)
	}

	respDados := postJSONComSessao(t, a.servidor, caminhoApiDados, pedidoDeDados{
		Nome:             "Atleta Em Análise Sintético",
		Nascimento:       "1999-04-02",
		PosicaoPrincipal: "Ponteiro",
	}, origemDaWeb, sessao)
	exigirEtapaDoCadastro(t, respDados, "categoria")
	sessao = cookieDeContinuacao(t, respDados, sessao)

	respConfirmacao := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{
		CategoriaID: "masc_comp",
	}, origemDaWeb, sessao)
	confirmacao, _, _ := exigirConfirmacaoDoCadastro(t, respConfirmacao, http.StatusCreated)
	return confirmacao, cookieDeContinuacao(t, respConfirmacao, sessao)
}

// exigirResumoDaAnalise confere status, cache privado e decodifica o resumo.
func exigirResumoDaAnalise(t *testing.T, resp *http.Response, status int) (resumoDaAnalise, []byte) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	var resumo resumoDaAnalise
	if err := json.Unmarshal(corpo, &resumo); err != nil {
		t.Fatalf("o resumo de A06 não é JSON válido: %v (corpo: %s)", err, corpo)
	}
	return resumo, corpo
}

// putJSONComSessao envia a correção de categoria com Origin e cookie, como o
// navegador faz pela origem do app.
func putJSONComSessao(t *testing.T, servidor http.Handler, caminho string, corpo any, origem string, cookie *http.Cookie) *http.Response {
	t.Helper()

	dados, err := json.Marshal(corpo)
	if err != nil {
		t.Fatalf("montar o corpo de %s: %v", caminho, err)
	}

	req := httptest.NewRequest(http.MethodPut, caminho, bytes.NewReader(dados))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, cookie)
}

func TestEmAnaliseResumoDaPropriaConta(t *testing.T) {
	a := novoAmbienteDeAnalise(t)

	// Sem sessão, o resumo de A06 não expõe dado de ninguém.
	exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDaEmAnalise, nil), http.StatusUnauthorized, "unauthorized")

	conta := a.criarAtleta(t, "atleta.em.analise@siena.invalid", "Atleta Em Análise Sintético", "pending_approval", "masc_comp")
	sessao := a.promover(t, conta)

	resp := buscar(t, a.servidor, caminhoDaEmAnalise, sessao)
	resumo, corpo := exigirResumoDaAnalise(t, resp, http.StatusOK)

	if resumo.UsuarioID != conta.ID {
		t.Errorf("user_id do resumo = %q, quer %q", resumo.UsuarioID, conta.ID)
	}
	if resumo.Nome != "Atleta Em Análise Sintético" {
		t.Errorf("name do resumo = %q, quer o nome da ficha", resumo.Nome)
	}
	if resumo.Status != "pending_approval" {
		t.Errorf("status do resumo = %q, quer %q", resumo.Status, "pending_approval")
	}
	if resumo.CategoriaID != "masc_comp" {
		t.Errorf("category_id do resumo = %q, quer %q", resumo.CategoriaID, "masc_comp")
	}
	if resumo.CategoriaNome != "Masculino Competição" {
		t.Errorf("category_name do resumo = %q, quer %q", resumo.CategoriaNome, "Masculino Competição")
	}
	if resumo.Revisao != 1 {
		t.Errorf("revision do resumo = %d, quer 1 na criação", resumo.Revisao)
	}
	if bytes.Contains(corpo, []byte("password")) || bytes.Contains(corpo, []byte("hash")) {
		t.Errorf("o resumo de A06 expôs campo de senha: %s", corpo)
	}
}

func TestEmAnaliseDistinguePapelESessao(t *testing.T) {
	a := novoAmbienteDeAnalise(t)

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	casos := []struct {
		nome  string
		papel string
	}{
		{"coach ativo", "coach"},
		{"admin ativo", "admin"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			conta := criarContaDeLogin(t, a.pool, fmt.Sprintf("em.analise.%s@siena.invalid", caso.papel), "", caso.papel, "active", hash)
			sessao := a.promover(t, conta)

			exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDaEmAnalise, sessao), http.StatusForbidden, "forbidden")
		})
	}

	t.Run("sessão revogada pela decisão do admin", func(t *testing.T) {
		conta := a.criarAtleta(t, "atleta.revogado.em.analise@siena.invalid", "Atleta Revogado", "pending_approval", "fem_base")
		sessao := a.promover(t, conta)

		if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, conta.ID); err != nil {
			t.Fatalf("revogar a sessão sintética: %v", err)
		}

		exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDaEmAnalise, sessao), http.StatusUnauthorized, "unauthorized")
	})
}

func TestEdicaoCategoriaPendenteMantemAMesmaSolicitacao(t *testing.T) {
	a := novoAmbienteDeAnalise(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	confirmacao, sessao := a.registrarPendente(t, "atleta.edicao@siena.invalid", identificadorTelefone)
	antes := cadastro.conta(t, confirmacao.UsuarioID)
	perfilAntes := cadastro.perfil(t, confirmacao.UsuarioID)
	if perfilAntes.CategoriaID != "masc_comp" {
		t.Fatalf("categoria inicial = %q, quer masc_comp", perfilAntes.CategoriaID)
	}

	resp := putJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeEdicaoCategoria{
		CategoriaID: "fem_comp",
	}, origemDaWeb, sessao)
	resumo, corpo := exigirResumoDaAnalise(t, resp, http.StatusOK)

	if resumo.UsuarioID != confirmacao.UsuarioID {
		t.Errorf("user_id da correção = %q, quer o mesmo %q", resumo.UsuarioID, confirmacao.UsuarioID)
	}
	if resumo.Status != "pending_approval" {
		t.Errorf("status da correção = %q, quer pending_approval sem encerrar a análise", resumo.Status)
	}
	if resumo.CategoriaID != "fem_comp" || resumo.CategoriaNome != "Feminino Competição" {
		t.Errorf("categoria da correção = %q/%q, quer fem_comp/Feminino Competição", resumo.CategoriaID, resumo.CategoriaNome)
	}
	if resumo.Revisao != antes.Revisao+1 {
		t.Errorf("revision da correção = %d, quer %d", resumo.Revisao, antes.Revisao+1)
	}
	if antes.Hash != nil && bytes.Contains(corpo, []byte(*antes.Hash)) {
		t.Error("a correção de categoria expôs o hash da senha")
	}

	depois := cadastro.conta(t, confirmacao.UsuarioID)
	if depois.Email == nil || antes.Email == nil || *depois.Email != *antes.Email {
		t.Errorf("a correção trocou o e-mail da conta: %v -> %v", antes.Email, depois.Email)
	}
	if depois.Telefone == nil || antes.Telefone == nil || *depois.Telefone != *antes.Telefone {
		t.Errorf("a correção trocou o telefone da conta: %v -> %v", antes.Telefone, depois.Telefone)
	}
	if depois.Hash == nil || antes.Hash == nil || *depois.Hash != *antes.Hash {
		t.Error("a correção reescreveu a senha da conta")
	}
	if depois.Status != "pending_approval" {
		t.Errorf("status da conta = %q, quer pending_approval", depois.Status)
	}
	if depois.Versao != antes.Versao {
		t.Errorf("session_version = %d, quer %d; a correção não revoga a própria sessão", depois.Versao, antes.Versao)
	}

	perfilDepois := cadastro.perfil(t, confirmacao.UsuarioID)
	if perfilDepois.CategoriaID != "fem_comp" {
		t.Errorf("category_id da ficha = %q, quer fem_comp", perfilDepois.CategoriaID)
	}
	if perfilDepois.Nome != perfilAntes.Nome || perfilDepois.Nascimento != perfilAntes.Nascimento {
		t.Errorf("a correção alterou dados de A04: %+v -> %+v", perfilAntes, perfilDepois)
	}

	if total := cadastro.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas = %d, quer 1; a edição conserva a mesma solicitação", total)
	}
	if total := cadastro.contarPerfis(t); total != 1 {
		t.Errorf("total de perfis = %d, quer 1; a edição não cria outra ficha", total)
	}

	// A06 relê a categoria corrigida pela mesma sessão pendente.
	respResumo := buscar(t, a.servidor, caminhoDaEmAnalise, sessao)
	resumoAtualizado, _ := exigirResumoDaAnalise(t, respResumo, http.StatusOK)
	if resumoAtualizado.CategoriaID != "fem_comp" || resumoAtualizado.Revisao != antes.Revisao+1 {
		t.Errorf("resumo depois da correção = %+v, quer fem_comp e revision %d", resumoAtualizado, antes.Revisao+1)
	}

	// Categoria fora do catálogo não altera a ficha nem a revisão.
	respInvalida := putJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeEdicaoCategoria{
		CategoriaID: "juvenil",
	}, origemDaWeb, sessao)
	exigirErroDoCadastro(t, respInvalida, http.StatusUnprocessableEntity, "invalid_category")

	// Mutação sem Origin é recusada antes do handler.
	respSemOrigem := putJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeEdicaoCategoria{
		CategoriaID: "fem_base",
	}, "", sessao)
	exigirErroDoCadastro(t, respSemOrigem, http.StatusForbidden, "forbidden")

	preservada := cadastro.perfil(t, confirmacao.UsuarioID)
	if preservada.CategoriaID != "fem_comp" {
		t.Errorf("category_id depois das tentativas recusadas = %q, quer fem_comp", preservada.CategoriaID)
	}
	if revisao := cadastro.conta(t, confirmacao.UsuarioID).Revisao; revisao != antes.Revisao+1 {
		t.Errorf("revision depois das tentativas recusadas = %d, quer %d", revisao, antes.Revisao+1)
	}

	// A sessão do atleta pendente continua autorizando só as ações permitidas.
	estado := decodificarEstado(t, buscar(t, a.servidor, caminhoDaSessao, sessao))
	if estado.UsuarioID != confirmacao.UsuarioID || estado.Status != "pending_approval" {
		t.Errorf("estado depois da correção = %+v, quer a mesma conta pendente", estado)
	}
}

func TestEdicaoCategoriaConflitaComDecisaoAdministrativa(t *testing.T) {
	a := novoAmbienteDeAnalise(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	t.Run("análise encerrada com sessão ainda válida", func(t *testing.T) {
		conta := a.criarAtleta(t, "atleta.decidido@siena.invalid", "Atleta Decidido", "pending_approval", "masc_comp")
		sessao := a.promover(t, conta)

		// A decisão do admin encerra a análise e corrige a ficha; a sessão
		// do atleta ainda não foi revogada neste cenário.
		if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET status = 'active', revision = revision + 1, updated_at = now()
WHERE id = $1::uuid`, conta.ID); err != nil {
			t.Fatalf("simular a aprovação sintética: %v", err)
		}
		if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET category_id = 'fem_base', updated_at = now()
WHERE user_id = $1::uuid`, conta.ID); err != nil {
			t.Fatalf("simular a categoria decidida pelo admin: %v", err)
		}

		resp := putJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeEdicaoCategoria{
			CategoriaID: "masc_base",
		}, origemDaWeb, sessao)
		exigirErroDoCadastro(t, resp, http.StatusConflict, "review_closed")

		depois := cadastro.conta(t, conta.ID)
		if depois.Status != "active" {
			t.Errorf("status depois do conflito = %q, quer active; a decisão deve ser preservada", depois.Status)
		}
		if perfil := cadastro.perfil(t, conta.ID); perfil.CategoriaID != "fem_base" {
			t.Errorf("categoria depois do conflito = %q, quer a decisão fem_base preservada", perfil.CategoriaID)
		}
	})

	t.Run("sessão revogada pela decisão", func(t *testing.T) {
		conta := a.criarAtleta(t, "atleta.recusado.edicao@siena.invalid", "Atleta Recusado", "pending_approval", "fem_comp")
		sessao := a.promover(t, conta)

		if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET status = 'rejected', revision = revision + 1,
    session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, conta.ID); err != nil {
			t.Fatalf("simular a recusa sintética: %v", err)
		}

		resp := putJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeEdicaoCategoria{
			CategoriaID: "masc_base",
		}, origemDaWeb, sessao)
		exigirErroDoCadastro(t, resp, http.StatusUnauthorized, "unauthorized")

		if perfil := cadastro.perfil(t, conta.ID); perfil.CategoriaID != "fem_comp" {
			t.Errorf("categoria depois da recusa = %q, quer fem_comp preservada", perfil.CategoriaID)
		}
		if depois := cadastro.conta(t, conta.ID); depois.Status != "rejected" {
			t.Errorf("status depois da recusa = %q, quer rejected", depois.Status)
		}

		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, sessao), http.StatusUnauthorized)
	})
}

func TestSaidaDeA06ELoginSeguemPendentes(t *testing.T) {
	a := novoAmbienteDeAnalise(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	conta := a.criarAtleta(t, "atleta.saida@siena.invalid", "Atleta Saída", "pending_approval", "masc_base")

	respLogin := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "atleta.saida@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, respLogin, http.StatusOK)
	estado := decodificarEstado(t, respLogin)
	if estado.UsuarioID != conta.ID || estado.Status != "pending_approval" {
		t.Fatalf("login inicial = %+v, quer a conta pendente %q", estado, conta.ID)
	}
	sessao := cookieDaResposta(t, respLogin, nomeDoCookie)
	if sessao == nil {
		t.Fatalf("o login inicial não emitiu o cookie %q", nomeDoCookie)
	}

	// A saída de A06 exige a origem do app; sem ela a sessão permanece.
	exigirErroDoCadastro(t, enviar(t, a.servidor, caminhoDoLogout, nil, "", sessao), http.StatusForbidden, "forbidden")
	exigirStatus(t, buscar(t, a.servidor, caminhoDaEmAnalise, sessao), http.StatusOK)

	respLogout := enviar(t, a.servidor, caminhoDoLogout, nil, origemDaWeb, sessao)
	exigirStatus(t, respLogout, http.StatusNoContent)
	exigirSemCache(t, respLogout)

	// A sessão encerrada deixa de autorizar A06 e a consulta de identidade.
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, sessao), http.StatusUnauthorized)
	exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDaEmAnalise, sessao), http.StatusUnauthorized, "unauthorized")

	// O próximo login da mesma conta pendente continua levando a A06.
	respNovoLogin := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "atleta.saida@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, respNovoLogin, http.StatusOK)
	novoEstado := decodificarEstado(t, respNovoLogin)
	if novoEstado.UsuarioID != conta.ID || novoEstado.Status != "pending_approval" {
		t.Errorf("novo login = %+v, quer a mesma conta ainda pendente", novoEstado)
	}
	novaSessao := cookieDaResposta(t, respNovoLogin, nomeDoCookie)
	if novaSessao == nil {
		t.Fatalf("o novo login não emitiu o cookie %q", nomeDoCookie)
	}
	if novaSessao.Value == sessao.Value {
		t.Error("o novo login reaproveitou o token da sessão encerrada")
	}

	respResumo := buscar(t, a.servidor, caminhoDaEmAnalise, novaSessao)
	resumo, _ := exigirResumoDaAnalise(t, respResumo, http.StatusOK)
	if resumo.UsuarioID != conta.ID || resumo.Status != "pending_approval" {
		t.Errorf("resumo do novo login = %+v, quer a mesma conta pendente", resumo)
	}
	if depois := cadastro.conta(t, conta.ID); depois.Status != "pending_approval" {
		t.Errorf("status no banco depois da saída = %q, quer pending_approval", depois.Status)
	}
}

func TestExigirAtletaAtivoProtegeOperacoesFuturas(t *testing.T) {
	a := novoAmbienteDeAnalise(t)

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}
	ativo := criarContaDeLogin(t, a.pool, "operacao.ativo@siena.invalid", "", "athlete", "active", hash)
	pendente := criarContaDeLogin(t, a.pool, "operacao.pendente@siena.invalid", "", "athlete", "pending_approval", hash)
	coach := criarContaDeLogin(t, a.pool, "operacao.coach@siena.invalid", "", "coach", "active", hash)
	admin := criarContaDeLogin(t, a.pool, "operacao.admin@siena.invalid", "", "admin", "active", hash)
	revogado := criarContaDeLogin(t, a.pool, "operacao.revogado@siena.invalid", "", "athlete", "active", hash)

	// A fixture monta o middleware real sobre as sessões reais. A rota não
	// existe no roteador de produção: o contrato é atender as operações
	// futuras reservadas a atleta ativo.
	mux := http.NewServeMux()
	mux.Handle("GET "+caminhoDaOperacaoDeAtleta, a.sessoes.Carregar(
		httpapi.ExigirAtletaAtivo(a.sessoes, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
		})),
	))

	cookieRevogado := a.promover(t, revogado)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, revogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética: %v", err)
	}

	casos := []struct {
		nome   string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta pendente", a.promover(t, pendente), http.StatusForbidden, "forbidden"},
		{"coach ativo", a.promover(t, coach), http.StatusForbidden, "forbidden"},
		{"admin ativo", a.promover(t, admin), http.StatusForbidden, "forbidden"},
		{"atleta ativo", a.promover(t, ativo), http.StatusNoContent, ""},
		{"sessão revogada", cookieRevogado, http.StatusUnauthorized, "unauthorized"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := buscar(t, mux, caminhoDaOperacaoDeAtleta, caso.cookie)
			exigirSemCache(t, resp)
			if caso.status == http.StatusNoContent {
				exigirStatus(t, resp, http.StatusNoContent)
				return
			}
			exigirErroDoCadastro(t, resp, caso.status, caso.codigo)
		})
	}
}
