package httpapi_test

// Testes do requisito "Recuperação de senha assistida em A20" (spec
// autenticacao) e de D4: emissão exclusiva do admin, prazo curto, reemissão,
// uso concorrente, política da nova senha, revogação das sessões anteriores e
// preservação do status administrativo, sobre o PostgreSQL descartável do
// teste.
//
// O contrato mínimo usado aqui e esperado de 14.2 é:
//
//   - POST /api/admin/cadastros/{user_id}/recuperacao, protegido por
//     httpapi.ExigirAdmin e pela origem do app, emite um acesso temporário de
//     uso único e responde 201 com {"user_id","expires_at","url"}. O
//     expires_at é RFC 3339 e vale exatamente 30 minutos a partir do relógio de
//     autenticacao.Sessoes (o mesmo ComRelogio dos testes de limite), para o
//     prazo ser determinístico. A url é absoluta, aponta para
//     /recuperar-senha na origem web e leva o segredo só no fragmento
//     "#acesso=<segredo>", nunca no caminho nem na query; a resposta não repete
//     hash nem senha. Emitir de novo para a mesma conta invalida o acesso
//     anterior. Sem sessão a
//     resposta é 401; atleta, coach e admin inativo recebem 403 sem emitir
//     acesso nem alterar a conta; cadastro inexistente responde 404
//     not_found; Origin ausente ou diferente da web responde 403.
//   - POST /api/auth/recuperacao, sem sessão, recebe {"token","password"},
//     exige a mesma origem e aplica a política de A03/A20 (nove caracteres,
//     uma letra maiúscula, um número e um símbolo). Senha fora da política
//     responde 422 invalid_password sem consumir o acesso. Token desconhecido,
//     vencido, já consumido ou substituído responde 410 recovery_invalid sem
//     alterar credenciais. No sucesso responde 200 {"status":"ok"}, sem emitir
//     cookie: grava o novo hash Argon2id, incrementa session_version (revogando
//     as sessões anteriores), consome o acesso e limpa o limite por senha na
//     mesma transação. O status administrativo (active, pending_approval ou
//     rejected) e a revision são preservados; um reset nunca libera uma conta
//     recusada.
//   - GET /api/auth/recuperacao não existe (405): o segredo não passa por URL
//     registrada em log; o cliente lê o fragmento e envia só no corpo do POST.
//
// As contas abaixo são sintéticas e isoladas no banco descartável do teste.
// TestRecuperacaoExisteNoRoteadorReal não depende do PostgreSQL: ele
// confere as rotas no roteador real e é a falha funcional mínima antes de 14.2
// (hoje os caminhos respondem 404).

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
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

const (
	// caminhoDoConsumoDeRecuperacao é a rota anônima que o formulário de A20
	// usa depois de ler o segredo do fragmento.
	caminhoDoConsumoDeRecuperacao = "/api/auth/recuperacao"

	// caminhoDaRecuperacaoA20 é a tela aberta pelo link manual do admin.
	caminhoDaRecuperacaoA20 = "/recuperar-senha"

	// parametroDoAcessoNoFragmento mantém o segredo fora da query e dos logs.
	parametroDoAcessoNoFragmento = "acesso"

	// validadeDoAcessoDeRecuperacao é o prazo curto de D4.
	validadeDoAcessoDeRecuperacao = 30 * time.Minute

	// senhaNovaDeTeste atende à política de A20.
	senhaNovaDeTeste = "Nova@Senha2027"
)

// pedidoDeRecuperacao é o corpo de A20: o segredo lido do fragmento e a nova
// senha. O segredo não aparece em caminho, query ou cabeçalho.
type pedidoDeRecuperacao struct {
	Token string `json:"token"`
	Senha string `json:"password"`
}

// acessoDeRecuperacao é a resposta da emissão. A URL carrega o segredo no
// fragmento; expires_at é RFC 3339.
type acessoDeRecuperacao struct {
	UsuarioID string `json:"user_id"`
	ExpiraEm  string `json:"expires_at"`
	URL       string `json:"url"`
}

// confirmacaoDeRecuperacao é o retorno mínimo do consumo.
type confirmacaoDeRecuperacao struct {
	Status string `json:"status"`
}

// ambienteDeRecuperacao reúne o roteador real com sessão, o banco descartável,
// o relógio controlável e as contas sintéticas da recuperação.
type ambienteDeRecuperacao struct {
	servidor     http.Handler
	pool         *pgxpool.Pool
	agora        time.Time
	admin        contaSintetica
	adminInativo contaSintetica
	coach        contaSintetica
	ativo        contaSintetica
	pendente     contaSintetica
	recusado     contaSintetica
}

func novaRecuperacao(t *testing.T) *ambienteDeRecuperacao {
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
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	a := &ambienteDeRecuperacao{
		pool:         pool,
		agora:        time.Now().UTC().Truncate(time.Second),
		admin:        criarContaDeLogin(t, pool, "recuperacao.admin@siena.invalid", "", "admin", "active", hash),
		adminInativo: criarContaDeLogin(t, pool, "recuperacao.admin.inativo@siena.invalid", "", "admin", "pending_approval", hash),
		coach:        criarContaDeLogin(t, pool, "recuperacao.coach@siena.invalid", "", "coach", "active", hash),
		ativo:        criarContaDeLogin(t, pool, "recuperacao.ativo@siena.invalid", "", "athlete", "active", hash),
		pendente:     criarContaDeLogin(t, pool, "recuperacao.pendente@siena.invalid", "", "athlete", "pending_approval", hash),
		recusado:     criarContaDeLogin(t, pool, "recuperacao.recusado@siena.invalid", "", "athlete", "rejected", hash),
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false, autenticacao.ComRelogio(func() time.Time {
		return a.agora
	}))
	a.servidor = httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	return a
}

// caminhoDaEmissaoDeRecuperacao monta a rota administrativa da conta.
func caminhoDaEmissaoDeRecuperacao(usuarioID string) string {
	return fmt.Sprintf("%s/%s/recuperacao", caminhoDaFilaB02, usuarioID)
}

// entrar abre a sessão de uma conta sintética pela rota real de login.
func (a *ambienteDeRecuperacao) entrar(t *testing.T, email string) *http.Cookie {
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

// emitir pede ao admin o acesso temporário da conta.
func (a *ambienteDeRecuperacao) emitir(t *testing.T, usuarioID string, cookie *http.Cookie) *http.Response {
	t.Helper()
	return postJSONComSessao(t, a.servidor, caminhoDaEmissaoDeRecuperacao(usuarioID), struct{}{}, origemDaWeb, cookie)
}

// definirSenha envia o segredo e a nova senha como o formulário de A20.
func (a *ambienteDeRecuperacao) definirSenha(t *testing.T, token, senha, origem string) *http.Response {
	t.Helper()
	return postJSONComSessao(t, a.servidor, caminhoDoConsumoDeRecuperacao, pedidoDeRecuperacao{
		Token: token,
		Senha: senha,
	}, origem, nil)
}

// conta lê a linha de users com os campos que a recuperação precisa preservar.
func (a *ambienteDeRecuperacao) conta(t *testing.T, usuarioID string) contaDoCadastro {
	t.Helper()
	return (&ambienteDeCadastro{pool: a.pool}).conta(t, usuarioID)
}

// exigirAcesso confere a emissão e devolve o acesso decodificado com o corpo
// bruto para as checagens de vazamento.
func exigirAcesso(t *testing.T, resp *http.Response, usuarioID string, agora time.Time) (acessoDeRecuperacao, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	acesso := decodificarCorpo[acessoDeRecuperacao](t, corpo)

	if acesso.UsuarioID != usuarioID {
		t.Errorf("user_id da emissão = %q, quer %q", acesso.UsuarioID, usuarioID)
	}
	expiraEm, err := time.Parse(time.RFC3339, acesso.ExpiraEm)
	if err != nil {
		t.Fatalf("expires_at = %q não é RFC 3339: %v", acesso.ExpiraEm, err)
	}
	if !expiraEm.Equal(agora.Add(validadeDoAcessoDeRecuperacao)) {
		t.Errorf("expires_at = %q, quer %q (30 minutos depois do relógio do pedido)",
			expiraEm.Format(time.RFC3339), agora.Add(validadeDoAcessoDeRecuperacao).Format(time.RFC3339))
	}
	if acesso.URL == "" {
		t.Fatal("a emissão veio sem url de recuperação")
	}
	return acesso, corpo
}

// tokenDoAcesso valida o link manual de A20 e devolve o segredo do fragmento.
func tokenDoAcesso(t *testing.T, acesso acessoDeRecuperacao) string {
	t.Helper()

	link, err := url.Parse(acesso.URL)
	if err != nil {
		t.Fatalf("url da recuperação = %q não é uma URL: %v", acesso.URL, err)
	}
	if link.Scheme != "http" || link.Host != "localhost:3000" {
		t.Errorf("origem da url de recuperação = %q, quer %q", link.Scheme+"://"+link.Host, origemDaWeb)
	}
	if link.Path != caminhoDaRecuperacaoA20 {
		t.Errorf("caminho da url de recuperação = %q, quer %q", link.Path, caminhoDaRecuperacaoA20)
	}
	if link.RawQuery != "" {
		t.Errorf("a url de recuperação levou dados na query: %q", link.RawQuery)
	}

	valores, err := url.ParseQuery(link.Fragment)
	if err != nil {
		t.Fatalf("fragmento da url de recuperação = %q não é válido: %v", link.Fragment, err)
	}
	token := valores.Get(parametroDoAcessoNoFragmento)
	if token == "" {
		t.Fatalf("a url de recuperação não leva o segredo em #%s=…: %q", parametroDoAcessoNoFragmento, acesso.URL)
	}
	if strings.Contains(link.Path, token) || strings.Contains(link.RawQuery, token) {
		t.Errorf("o segredo de recuperação apareceu fora do fragmento: %q", acesso.URL)
	}
	return token
}

func TestRecuperacaoAssistidaRedefineSenhaERevogaSessoes(t *testing.T) {
	a := novaRecuperacao(t)
	antes := a.conta(t, a.ativo.ID)

	// Duas sessões anteriores, de dispositivos diferentes, precisam cair.
	primeira := a.entrar(t, "recuperacao.ativo@siena.invalid")
	segunda := a.entrar(t, "recuperacao.ativo@siena.invalid")
	admin := a.entrar(t, "recuperacao.admin@siena.invalid")

	acesso, corpoDaEmissao := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	token := tokenDoAcesso(t, acesso)

	if bytes.Contains(corpoDaEmissao, []byte("password")) {
		t.Errorf("a emissão expôs campo de senha: %s", corpoDaEmissao)
	}
	if antes.Hash != nil && bytes.Contains(corpoDaEmissao, []byte(*antes.Hash)) {
		t.Errorf("a emissão expôs o hash armazenado: %s", corpoDaEmissao)
	}

	// Emitir o acesso não revoga sessões nem troca a senha: a troca só acontece
	// quando o titular conclui A20.
	for _, cookie := range []*http.Cookie{primeira, segunda} {
		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusOK)
	}
	if durante := a.conta(t, a.ativo.ID); antes.Hash == nil || durante.Hash == nil || *durante.Hash != *antes.Hash || durante.Versao != antes.Versao {
		t.Errorf("a emissão alterou credenciais ou sessões sem o titular: %+v", durante)
	}

	resp := a.definirSenha(t, token, senhaNovaDeTeste, origemDaWeb)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	confirmacao := decodificarCorpo[confirmacaoDeRecuperacao](t, corpoDaResposta(t, resp))
	if confirmacao.Status != "ok" {
		t.Errorf("status da troca = %q, quer ok", confirmacao.Status)
	}
	if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
		t.Errorf("a troca de senha emitiu a sessão %q; o titular volta a A02", nomeDoCookie)
	}

	depois := a.conta(t, a.ativo.ID)
	if depois.Hash == nil || !autenticacao.ConferirSenha(senhaNovaDeTeste, *depois.Hash) {
		t.Error("a troca não gravou o hash da nova senha")
	}
	if depois.Hash != nil && autenticacao.ConferirSenha(senhaDeTeste, *depois.Hash) {
		t.Error("a senha anterior continua conferindo com o hash gravado")
	}
	if depois.Status != "active" {
		t.Errorf("status depois da troca = %q, quer active preservado", depois.Status)
	}
	if depois.Revisao != antes.Revisao {
		t.Errorf("revision depois da troca = %d, quer %d preservada", depois.Revisao, antes.Revisao)
	}
	if depois.Versao != antes.Versao+1 {
		t.Errorf("session_version depois da troca = %d, quer %d", depois.Versao, antes.Versao+1)
	}

	// As sessões anteriores deixam de autorizar na hora; a do admin segue.
	for _, cookie := range []*http.Cookie{primeira, segunda} {
		exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusUnauthorized)
	}
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, admin), http.StatusOK)

	// A senha anterior deixa de entrar; a nova entra e enxerga a conta ativa.
	exigirErroDoCadastro(t, postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "recuperacao.ativo@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil), http.StatusUnauthorized, "invalid_credentials")

	respLogin := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "recuperacao.ativo@siena.invalid",
		Senha:         senhaNovaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, respLogin, http.StatusOK)
	estado := decodificarEstado(t, respLogin)
	if estado.UsuarioID != a.ativo.ID || estado.Status != "active" {
		t.Errorf("estado do login com a nova senha = %+v, quer a conta ativa", estado)
	}
}

func TestRecuperacaoAcessoVencidoNaoAlteraCredenciais(t *testing.T) {
	a := novaRecuperacao(t)
	antes := a.conta(t, a.ativo.ID)
	admin := a.entrar(t, "recuperacao.admin@siena.invalid")

	acesso, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	token := tokenDoAcesso(t, acesso)

	// O prazo é curto: um minuto depois dos 30, o link já não vale.
	a.agora = a.agora.Add(validadeDoAcessoDeRecuperacao + time.Minute)
	exigirErroDoCadastro(t, a.definirSenha(t, token, senhaNovaDeTeste, origemDaWeb), http.StatusGone, "recovery_invalid")

	depois := a.conta(t, a.ativo.ID)
	if depois.Hash == nil || antes.Hash == nil || *depois.Hash != *antes.Hash {
		t.Error("o acesso vencido reescreveu a senha")
	}
	if depois.Versao != antes.Versao || depois.Status != antes.Status || depois.Revisao != antes.Revisao {
		t.Errorf("conta depois do acesso vencido = %s/revisão %d/versão %d, quer %s/%d/%d",
			depois.Status, depois.Revisao, depois.Versao, antes.Status, antes.Revisao, antes.Versao)
	}

	// A senha anterior continua entrando e um acesso novo volta a funcionar.
	respLogin := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "recuperacao.ativo@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, respLogin, http.StatusOK)

	acessoNovo, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	exigirStatus(t, a.definirSenha(t, tokenDoAcesso(t, acessoNovo), senhaNovaDeTeste, origemDaWeb), http.StatusOK)
}

func TestRecuperacaoReemissaoInvalidaOAcessoAnterior(t *testing.T) {
	a := novaRecuperacao(t)
	antes := a.conta(t, a.ativo.ID)
	admin := a.entrar(t, "recuperacao.admin@siena.invalid")

	primeiro, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	tokenAnterior := tokenDoAcesso(t, primeiro)

	// A reemissão só é distinguível com instantes distintos na mesma conta.
	a.agora = a.agora.Add(time.Minute)
	segundo, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	tokenNovo := tokenDoAcesso(t, segundo)
	if tokenAnterior == tokenNovo {
		t.Fatal("a reemissão devolveu o mesmo segredo do acesso anterior")
	}

	exigirErroDoCadastro(t, a.definirSenha(t, tokenAnterior, senhaNovaDeTeste, origemDaWeb), http.StatusGone, "recovery_invalid")
	if depois := a.conta(t, a.ativo.ID); depois.Hash == nil || antes.Hash == nil || *depois.Hash != *antes.Hash {
		t.Error("o acesso substituído reescreveu a senha")
	}

	exigirStatus(t, a.definirSenha(t, tokenNovo, senhaNovaDeTeste, origemDaWeb), http.StatusOK)
	if depois := a.conta(t, a.ativo.ID); depois.Hash == nil || !autenticacao.ConferirSenha(senhaNovaDeTeste, *depois.Hash) {
		t.Error("o acesso vigente não gravou a nova senha")
	}
}

// requisicaoDeRecuperacao monta o POST concorrente de A20.
func requisicaoDeRecuperacao(t *testing.T, token, senha string) *http.Request {
	t.Helper()

	dados, err := json.Marshal(pedidoDeRecuperacao{Token: token, Senha: senha})
	if err != nil {
		t.Fatalf("montar o corpo da recuperação concorrente: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, caminhoDoConsumoDeRecuperacao, bytes.NewReader(dados))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	return req
}

func TestRecuperacaoUsoConcorrenteConsomeUmaVez(t *testing.T) {
	a := novaRecuperacao(t)
	antes := a.conta(t, a.ativo.ID)
	admin := a.entrar(t, "recuperacao.admin@siena.invalid")

	acesso, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	token := tokenDoAcesso(t, acesso)

	senhas := []string{"Concorrente@2027", "Disputa@2027"}
	requisicoes := make([]*http.Request, 0, len(senhas))
	for _, senha := range senhas {
		requisicoes = append(requisicoes, requisicaoDeRecuperacao(t, token, senha))
	}

	resultados := correrDecisoes(a.servidor, requisicoes)
	status := make([]int, 0, len(resultados))
	for _, resultado := range resultados {
		status = append(status, resultado.status)
		if resultado.status == http.StatusGone {
			erro := decodificarCorpo[erroDaApi](t, resultado.corpo)
			if erro.Erro.Codigo != "recovery_invalid" {
				t.Errorf("código do perdedor da corrida = %q, quer recovery_invalid (corpo: %s)",
					erro.Erro.Codigo, resultado.corpo)
			}
		}
	}
	slices.Sort(status)
	if !slices.Equal(status, []int{http.StatusOK, http.StatusGone}) {
		t.Fatalf("status do consumo concorrente = %v, quer [200 410]: %+v", status, resultados)
	}

	depois := a.conta(t, a.ativo.ID)
	if depois.Versao != antes.Versao+1 {
		t.Errorf("session_version depois da corrida = %d, quer %d (uma troca só)",
			depois.Versao, antes.Versao+1)
	}
	if depois.Hash == nil || autenticacao.ConferirSenha(senhaDeTeste, *depois.Hash) {
		t.Error("a corrida manteve a senha anterior")
	}

	// Exatamente uma das duas senhas novas entra; a outra nunca foi gravada.
	entraram := 0
	for _, senha := range senhas {
		resp := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
			Identificador: "recuperacao.ativo@siena.invalid",
			Senha:         senha,
		}, origemDaWeb, nil)
		if resp.StatusCode == http.StatusOK {
			entraram++
			corpoDaResposta(t, resp)
			continue
		}
		exigirErroDoCadastro(t, resp, http.StatusUnauthorized, "invalid_credentials")
	}
	if entraram != 1 {
		t.Errorf("senhas novas aceitas depois da corrida = %d, quer exatamente 1", entraram)
	}

	// O acesso consumido não pode ser reaproveitado.
	exigirErroDoCadastro(t, a.definirSenha(t, token, senhaNovaDeTeste, origemDaWeb), http.StatusGone, "recovery_invalid")
}

func TestRecuperacaoPoliticaDeSenhaNaApi(t *testing.T) {
	a := novaRecuperacao(t)
	antes := a.conta(t, a.ativo.ID)
	admin := a.entrar(t, "recuperacao.admin@siena.invalid")
	sessao := a.entrar(t, "recuperacao.ativo@siena.invalid")

	acesso, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	token := tokenDoAcesso(t, acesso)

	casos := []struct {
		nome  string
		senha string
	}{
		{"menos de nove caracteres", "Siena@20"},
		{"sem letra maiúscula", "siena@2027"},
		{"sem número", "Siena@abcde"},
		{"sem símbolo", "Siena2027ab"},
		{"vazia", ""},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := a.definirSenha(t, token, caso.senha, origemDaWeb)
			exigirErroDoCadastro(t, resp, http.StatusUnprocessableEntity, "invalid_password")
			if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
				t.Errorf("a senha inválida emitiu a sessão %q", nomeDoCookie)
			}

			// O acesso não é consumido e a conta continua como estava.
			depois := a.conta(t, a.ativo.ID)
			if depois.Hash == nil || antes.Hash == nil || *depois.Hash != *antes.Hash {
				t.Error("a senha inválida reescreveu o hash")
			}
			if depois.Versao != antes.Versao || depois.Revisao != antes.Revisao || depois.Status != antes.Status {
				t.Errorf("conta depois da senha inválida = %s/revisão %d/versão %d, quer preservada",
					depois.Status, depois.Revisao, depois.Versao)
			}
			exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, sessao), http.StatusOK)
		})
	}

	// A fronteira de nove caracteres passa pela submissão direta à API.
	resp := a.definirSenha(t, token, "Siena@202", origemDaWeb)
	exigirStatus(t, resp, http.StatusOK)
	if depois := a.conta(t, a.ativo.ID); depois.Hash == nil || !autenticacao.ConferirSenha("Siena@202", *depois.Hash) {
		t.Error("a senha na fronteira da política não foi gravada")
	}
}

func TestRecuperacaoEmissaoExclusivaDoAdminEEstadoDaConta(t *testing.T) {
	a := novaRecuperacao(t)
	antes := a.conta(t, a.ativo.ID)

	casos := []struct {
		nome   string
		email  string
		status int
		codigo string
	}{
		{"Sem sessão", "", http.StatusUnauthorized, "unauthorized"},
		{"Atleta ativo", "recuperacao.ativo@siena.invalid", http.StatusForbidden, "forbidden"},
		{"Coach ativo", "recuperacao.coach@siena.invalid", http.StatusForbidden, "forbidden"},
		{"Admin inativo", "recuperacao.admin.inativo@siena.invalid", http.StatusForbidden, "forbidden"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			var cookie *http.Cookie
			if caso.email != "" {
				cookie = a.entrar(t, caso.email)
			}
			exigirErroDoCadastro(t, a.emitir(t, a.ativo.ID, cookie), caso.status, caso.codigo)
		})
	}

	depoisDasTentativas := a.conta(t, a.ativo.ID)
	if depoisDasTentativas.Hash == nil || antes.Hash == nil || *depoisDasTentativas.Hash != *antes.Hash {
		t.Error("uma emissão negada reescreveu a senha")
	}
	if depoisDasTentativas.Versao != antes.Versao || depoisDasTentativas.Status != antes.Status || depoisDasTentativas.Revisao != antes.Revisao {
		t.Errorf("conta depois das emissões negadas = %s/revisão %d/versão %d, quer preservada",
			depoisDasTentativas.Status, depoisDasTentativas.Revisao, depoisDasTentativas.Versao)
	}

	admin := a.entrar(t, "recuperacao.admin@siena.invalid")

	// A origem do app é exigida também na emissão administrativa.
	for _, origem := range []struct {
		nome  string
		valor string
	}{
		{"sem Origin", ""},
		{"origem estranha", "http://malicioso.invalid"},
	} {
		t.Run("Emissão "+origem.nome, func(t *testing.T) {
			resp := postJSONComSessao(t, a.servidor, caminhoDaEmissaoDeRecuperacao(a.ativo.ID), struct{}{}, origem.valor, admin)
			exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
		})
	}

	// Cadastro inexistente não vira 500 nem emite nada.
	const inexistente = "00000000-0000-4000-8000-000000000000"
	exigirErroDoCadastro(t, a.emitir(t, inexistente, admin), http.StatusNotFound, "not_found")

	// O consumo anônimo também exige a origem; a tentativa recusada não gasta o
	// acesso, que ainda funciona pela origem do app.
	acesso, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	token := tokenDoAcesso(t, acesso)
	for _, origem := range []string{"", "http://malicioso.invalid"} {
		exigirErroDoCadastro(t, a.definirSenha(t, token, senhaNovaDeTeste, origem), http.StatusForbidden, "forbidden")
	}
	exigirStatus(t, a.definirSenha(t, token, senhaNovaDeTeste, origemDaWeb), http.StatusOK)
}

func TestRecuperacaoPreservaStatusAdministrativo(t *testing.T) {
	a := novaRecuperacao(t)
	admin := a.entrar(t, "recuperacao.admin@siena.invalid")

	t.Run("Pendente continua pendente", func(t *testing.T) {
		antes := a.conta(t, a.pendente.ID)
		acesso, _ := exigirAcesso(t, a.emitir(t, a.pendente.ID, admin), a.pendente.ID, a.agora)
		exigirStatus(t, a.definirSenha(t, tokenDoAcesso(t, acesso), senhaNovaDeTeste, origemDaWeb), http.StatusOK)

		depois := a.conta(t, a.pendente.ID)
		if depois.Status != "pending_approval" || depois.Revisao != antes.Revisao {
			t.Errorf("conta pendente depois da troca = %s/revisão %d, quer pending_approval/%d",
				depois.Status, depois.Revisao, antes.Revisao)
		}
		if depois.Hash == nil || !autenticacao.ConferirSenha(senhaNovaDeTeste, *depois.Hash) {
			t.Error("a conta pendente ficou sem o hash da nova senha")
		}

		resp := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
			Identificador: "recuperacao.pendente@siena.invalid",
			Senha:         senhaNovaDeTeste,
		}, origemDaWeb, nil)
		exigirStatus(t, resp, http.StatusOK)
		estado := decodificarEstado(t, resp)
		if estado.UsuarioID != a.pendente.ID || estado.Status != "pending_approval" {
			t.Errorf("estado da conta pendente = %+v, quer pending_approval", estado)
		}
	})

	t.Run("Recusada continua recusada", func(t *testing.T) {
		antes := a.conta(t, a.recusado.ID)
		acesso, _ := exigirAcesso(t, a.emitir(t, a.recusado.ID, admin), a.recusado.ID, a.agora)
		exigirStatus(t, a.definirSenha(t, tokenDoAcesso(t, acesso), senhaNovaDeTeste, origemDaWeb), http.StatusOK)

		depois := a.conta(t, a.recusado.ID)
		if depois.Status != "rejected" || depois.Revisao != antes.Revisao {
			t.Errorf("conta recusada depois da troca = %s/revisão %d, quer rejected/%d",
				depois.Status, depois.Revisao, antes.Revisao)
		}
		if depois.Hash == nil || !autenticacao.ConferirSenha(senhaNovaDeTeste, *depois.Hash) {
			t.Error("a conta recusada ficou sem o hash da nova senha")
		}

		// O reset não substitui a liberação explícita do admin.
		exigirErroDoCadastro(t, postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
			Identificador: "recuperacao.recusado@siena.invalid",
			Senha:         senhaNovaDeTeste,
		}, origemDaWeb, nil), http.StatusForbidden, "account_rejected")
	})
}

// TestRecuperacaoExisteNoRoteadorReal confere as duas rotas no roteador real e
// não depende do PostgreSQL de teste. Antes de 14.2 os caminhos são
// desconhecidos e respondem 404, que é a falha funcional esperada do gate.
func TestRecuperacaoExisteNoRoteadorReal(t *testing.T) {
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	const usuarioID = "5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11"

	// A rota administrativa existe e está atrás do ExigirAdmin: sem sessão a
	// resposta é 401, não o 404 de um caminho ausente.
	resp := postJSONComSessao(t, servidor, caminhoDaEmissaoDeRecuperacao(usuarioID), struct{}{}, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusUnauthorized)

	// O consumo do segredo é exclusivamente POST; um GET no caminho é 405 no
	// mux e nunca leva o token para uma URL registrada.
	resp = buscar(t, servidor, caminhoDoConsumoDeRecuperacao, nil)
	exigirStatus(t, resp, http.StatusMethodNotAllowed)
}
