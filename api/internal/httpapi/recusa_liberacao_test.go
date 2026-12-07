package httpapi_test

// Testes do requisito "Recusa e liberação de conta" (spec gestao-de-cadastros)
// e das decisões D2/D5 do design: recusar uma pendência com motivo opcional,
// bloquear a entrada por senha e por Google, revogar a sessão anterior, impedir
// o recadastro da mesma identidade e liberar a conta recusada com a categoria
// confirmada pelo admin, sobre o PostgreSQL descartável do teste.
//
// O contrato mínimo usado aqui e esperado de 13.2 é:
//
//   - GET /api/admin/cadastros?status=rejected é a área de gestão da B02 para
//     localizar contas recusadas: responde 200 com
//     {"filter":"rejected","total":N,"registrations":[...]} somente com contas
//     athlete/rejected, da mais antiga para a mais recente, e cada item traz
//     user_id, name, category_id, category_name, status, revision,
//     rejection_reason (null quando o motivo foi omitido) e submitted_at. A
//     fila padrão (?status=pending_approval) continua sem estados finais.
//   - POST /api/admin/cadastros/{user_id}/recusar recebe
//     {"revision":N,"reason":"..."} e responde 200 com
//     {"user_id","status":"rejected","revision"}. O motivo é opcional; texto
//     vazio ou só de espaços é gravado como NULL e um motivo informado é
//     gravado em users.rejection_reason. A recusa muda a conta para "rejected",
//     incrementa revision e session_version na mesma transação (revogando as
//     sessões anteriores), retira o cadastro da fila de pendências e grava a
//     linha "reject" em cadastro_decisions, sem alterar a categoria da ficha.
//   - POST /api/admin/cadastros/{user_id}/liberar recebe
//     {"category_id","revision"} e responde 200 com
//     {"user_id","status":"active","category_id","category_name","revision"}. A
//     liberação exige uma conta "rejected", confirma a categoria escolhida no
//     catálogo, muda a conta para "active", incrementa revision e
//     session_version, atualiza a categoria da ficha e grava a linha "release"
//     em cadastro_decisions. A conta liberada entra em uma sessão nova.
//   - As duas rotas ficam em httpapi.NovoRoteadorComSessao, reutilizam
//     httpapi.ExigirAdmin (3.2), exigem Origin igual ao da web nas mutações e
//     usam Cache-Control: no-store em todas as respostas. Sem sessão a resposta
//     é 401; coach ou admin inativo recebem 403 sem alterar a solicitação.
//   - A decisão confere status e revisão dentro da transação que grava: revisão
//     divergente responde 409 "revision_conflict", recusar fora de
//     pending_approval ou liberar fora de rejected responde 409
//     "review_closed", e nenhum dos dois sobrescreve a decisão existente.
//     Revisão ausente ou não positiva responde 422 "invalid_data"; categoria
//     fora do catálogo responde 422 "invalid_category"; identificador de
//     cadastro inexistente responde 404 "not_found".
//   - A entrada por senha de uma conta recusada, com credenciais válidas,
//     responde 403 "account_rejected" (distinto do 401 genérico de
//     identificador desconhecido ou senha incorreta), sem Set-Cookie, e a
//     mensagem orienta procurar a administração. O retorno do Google de uma
//     conta recusada redireciona para /login?erro=recusado, sem sessão e sem
//     alterar o vínculo. O recadastro da mesma identidade em A03 continua
//     respondendo 409 "identifier_in_use"; um e-mail já registrado também não
//     vincula uma identidade Google nova.
//   - Depois da liberação, o login por senha (ou Google, para a conta
//     vinculada) volta a emitir sessão e GET /api/auth/session mostra a conta
//     "active".
//
// A pendência nasce das rotas reais de A03–A05 e as contas recusadas são
// fixtures diretas no banco descartável; o admin e o atleta entram pela rota
// real de login. O Google usa o provedor OIDC simulado do par 6 (RS256 e JWKS
// local). Todo dado é sintético.
//
// A suíte compila contra a base atual porque usa apenas rotas e símbolos já
// existentes. Antes de 13.2 as duas rotas de decisão respondem 404, o login
// recusado responde o 401 genérico e o retorno Google usa ?erro=google, que são
// as falhas funcionais esperadas do gate. A migração que permite as ações
// "reject" e "release" em cadastro_decisions também entra em 13.2.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	// caminhoDosRecusados é a área de gestão de contas recusadas de B02.
	caminhoDosRecusados = caminhoDaFilaB02 + "?status=rejected"

	// parametroErroGoogleRecusado diferencia, no retorno do login, a conta
	// recusada da falha genérica do provedor.
	parametroErroGoogleRecusado = "recusado"

	subGoogleRecusado   = "google-sub-recusado-sintetico"
	emailGoogleRecusada = "google.recusado@siena.invalid"
)

// pedidoDeRecusa é o corpo da recusa: a revisão exibida ao admin e o motivo
// opcional.
type pedidoDeRecusa struct {
	Revisao int    `json:"revision"`
	Motivo  string `json:"reason"`
}

// decisaoDeRecusa é o retorno mínimo de POST .../recusar. Campos adicionais da
// decisão são ignorados.
type decisaoDeRecusa struct {
	UsuarioID string `json:"user_id"`
	Status    string `json:"status"`
	Revisao   int    `json:"revision"`
}

// cadastroRecusado é um item da área de gestão de contas recusadas.
type cadastroRecusado struct {
	UsuarioID     string  `json:"user_id"`
	Nome          string  `json:"name"`
	CategoriaID   string  `json:"category_id"`
	CategoriaNome string  `json:"category_name"`
	Status        string  `json:"status"`
	Revisao       int     `json:"revision"`
	Motivo        *string `json:"rejection_reason"`
	EnviadoEm     string  `json:"submitted_at"`
}

// filaDeRecusados é o corpo de GET /api/admin/cadastros?status=rejected.
type filaDeRecusados struct {
	Filtro    string             `json:"filter"`
	Total     int                `json:"total"`
	Cadastros []cadastroRecusado `json:"registrations"`
}

// caminhoDaRecusa monta a rota de recusa da solicitação.
func caminhoDaRecusa(usuarioID string) string {
	return fmt.Sprintf("%s/%s/recusar", caminhoDaFilaB02, usuarioID)
}

// caminhoDaLiberacao monta a rota de liberação da conta recusada.
func caminhoDaLiberacao(usuarioID string) string {
	return fmt.Sprintf("%s/%s/liberar", caminhoDaFilaB02, usuarioID)
}

// recusar envia a recusa com Origin e o cookie do admin.
func (a *ambienteDaFila) recusar(t *testing.T, usuarioID string, revisao int, motivo string, cookie *http.Cookie) *http.Response {
	t.Helper()
	return postJSONComSessao(t, a.servidor, caminhoDaRecusa(usuarioID), pedidoDeRecusa{
		Revisao: revisao,
		Motivo:  motivo,
	}, origemDaWeb, cookie)
}

// liberar envia a liberação com a categoria confirmada e o cookie do admin.
func (a *ambienteDaFila) liberar(t *testing.T, usuarioID, categoriaID string, revisao int, cookie *http.Cookie) *http.Response {
	t.Helper()
	return liberarConta(t, a.servidor, usuarioID, categoriaID, revisao, cookie)
}

// liberarConta é o envio comum da liberação nos ambientes com e sem Google.
func liberarConta(t *testing.T, servidor http.Handler, usuarioID, categoriaID string, revisao int, cookie *http.Cookie) *http.Response {
	t.Helper()
	return postJSONComSessao(t, servidor, caminhoDaLiberacao(usuarioID), pedidoDeReclassificacao{
		CategoriaID: categoriaID,
		Revisao:     revisao,
	}, origemDaWeb, cookie)
}

// liberar envia a liberação no ambiente com o provedor Google simulado.
func (a *ambienteGoogle) liberar(t *testing.T, usuarioID, categoriaID string, revisao int, cookie *http.Cookie) *http.Response {
	t.Helper()
	return liberarConta(t, a.servidor, usuarioID, categoriaID, revisao, cookie)
}

// exigirRecusa confere status, cache privado e decodifica a recusa.
func exigirRecusa(t *testing.T, resp *http.Response, status int) (decisaoDeRecusa, []byte) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[decisaoDeRecusa](t, corpo), corpo
}

// lerRecusados consulta a área de gestão e devolve a lista decodificada com o
// corpo bruto para as checagens de vazamento.
func (a *ambienteDaFila) lerRecusados(t *testing.T, cookie *http.Cookie) (filaDeRecusados, []byte) {
	t.Helper()

	resp := buscar(t, a.servidor, caminhoDosRecusados, cookie)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[filaDeRecusados](t, corpo), corpo
}

// itemRecusado devolve a conta recusada indicada na área de gestão.
func itemRecusado(t *testing.T, fila filaDeRecusados, usuarioID string) cadastroRecusado {
	t.Helper()

	for _, cadastro := range fila.Cadastros {
		if cadastro.UsuarioID == usuarioID {
			return cadastro
		}
	}
	t.Fatalf("a conta %q não está na lista de recusados: %+v", usuarioID, fila.Cadastros)
	return cadastroRecusado{}
}

// motivoDeRecusa é o valor gravado em users.rejection_reason.
func (a *ambienteDaFila) motivoDeRecusa(t *testing.T, usuarioID string) *string {
	t.Helper()

	var motivo *string
	if err := a.pool.QueryRow(t.Context(), `
SELECT rejection_reason
FROM users
WHERE id = $1::uuid`, usuarioID).Scan(&motivo); err != nil {
		t.Fatalf("consultar o motivo da recusa de %q: %v", usuarioID, err)
	}
	return motivo
}

// definirSenha troca o hash sintético da fixture pelo hash real do login.
func (a *ambienteDaFila) definirSenha(t *testing.T, usuarioID, hash string) {
	t.Helper()

	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET password_hash = $2, updated_at = now()
WHERE id = $1::uuid`, usuarioID, hash); err != nil {
		t.Fatalf("definir a senha sintética de %q: %v", usuarioID, err)
	}
}

// exigirErroGoogleRecusado confere que o retorno do Google da conta recusada
// volta ao login com a orientação específica, sem confundir com o erro genérico.
func exigirErroGoogleRecusado(t *testing.T, resp *http.Response) {
	t.Helper()

	destino := exigirDestino(t, resp, caminhoLoginComErro)
	if motivo := destino.Query().Get("erro"); motivo != parametroErroGoogleRecusado {
		t.Fatalf("retorno Google recusado foi para %q, quer erro=%q", destino, parametroErroGoogleRecusado)
	}
}

func TestRecusaRevogaSessaoEMantemContaBloqueada(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta pendente: %v", err)
	}
	a.definirSenha(t, a.antigo.ID, hash)

	// A sessão emitida durante a análise é a que a recusa precisa revogar.
	atleta := a.entrar(t, "fila.antigo@siena.invalid")
	exigirResumoDaAnalise(t, buscar(t, a.servidor, caminhoDaEmAnalise, atleta), http.StatusOK)

	admin := a.entrar(t, "fila.admin@siena.invalid")
	antes := cadastro.conta(t, a.antigo.ID)
	decisao, corpo := exigirRecusa(t, a.recusar(t, a.antigo.ID, antes.Revisao, "documento ilegível", admin), http.StatusOK)

	if decisao.UsuarioID != a.antigo.ID {
		t.Errorf("user_id da recusa = %q, quer %q", decisao.UsuarioID, a.antigo.ID)
	}
	if decisao.Status != "rejected" {
		t.Errorf("status da recusa = %q, quer rejected", decisao.Status)
	}
	if decisao.Revisao != antes.Revisao+1 {
		t.Errorf("revision da recusa = %d, quer %d", decisao.Revisao, antes.Revisao+1)
	}
	if bytes.Contains(corpo, []byte("password")) || bytes.Contains(corpo, []byte(hash)) {
		t.Errorf("a recusa expôs campo de senha ou o hash armazenado: %s", corpo)
	}

	depois := cadastro.conta(t, a.antigo.ID)
	if depois.Status != "rejected" || depois.Revisao != antes.Revisao+1 || depois.Versao != antes.Versao+1 {
		t.Errorf("conta depois da recusa = %s/revisão %d/versão %d, quer rejected/%d/%d",
			depois.Status, depois.Revisao, depois.Versao, antes.Revisao+1, antes.Versao+1)
	}
	if depois.Hash == nil || antes.Hash == nil || *depois.Hash != *antes.Hash {
		t.Error("a recusa reescreveu a senha da conta")
	}
	if motivo := a.motivoDeRecusa(t, a.antigo.ID); motivo == nil || *motivo != "documento ilegível" {
		t.Errorf("rejection_reason = %v, quer %q", motivo, "documento ilegível")
	}
	if perfil := cadastro.perfil(t, a.antigo.ID); perfil.CategoriaID != "fem_base" {
		t.Errorf("categoria da ficha depois da recusa = %q, quer fem_base preservada", perfil.CategoriaID)
	}

	// O cadastro sai da fila de pendências e entra na área de recusados com a
	// revisão nova e o motivo para o admin.
	fila, corpoDaFila := a.lerFila(t, caminhoDaFilaB02, admin)
	if fila.Total != 1 || len(fila.Cadastros) != 1 || fila.Cadastros[0].UsuarioID != a.recente.UsuarioID {
		t.Errorf("fila depois da recusa = %+v, quer só a outra pendência (corpo: %s)", fila.Cadastros, corpoDaFila)
	}
	recusados, corpoDosRecusados := a.lerRecusados(t, admin)
	if recusados.Filtro != "rejected" {
		t.Errorf("filter da área de recusados = %q, quer rejected", recusados.Filtro)
	}
	if recusados.Total != 2 || len(recusados.Cadastros) != 2 {
		t.Fatalf("contas recusadas = %d, quer 2 (a recém-recusada e a fixture) (corpo: %s)", len(recusados.Cadastros), corpoDosRecusados)
	}
	item := itemRecusado(t, recusados, a.antigo.ID)
	if item.Status != "rejected" || item.Revisao != antes.Revisao+1 {
		t.Errorf("item recusado = %+v, quer rejected na revisão %d", item, antes.Revisao+1)
	}
	if item.Motivo == nil || *item.Motivo != "documento ilegível" {
		t.Errorf("motivo do item recusado = %v, quer %q", item.Motivo, "documento ilegível")
	}
	if item.EnviadoEm == "" {
		t.Error("o item recusado veio sem submitted_at")
	}
	if bytes.Contains(corpoDosRecusados, []byte("hash-sintetico-de-teste")) {
		t.Errorf("a área de recusados expôs o hash armazenado: %s", corpoDosRecusados)
	}

	// A sessão anterior deixa de autorizar chamadas protegidas imediatamente.
	exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDaEmAnalise, atleta), http.StatusUnauthorized, "unauthorized")
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, atleta), http.StatusUnauthorized)

	// Credenciais corretas na conta recusada não emitem sessão e recebem a
	// orientação específica; a senha errada continua na falha genérica.
	respRecusado := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "fila.antigo@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirErroDoCadastro(t, respRecusado, http.StatusForbidden, "account_rejected")
	if cookie := cookieDaResposta(t, respRecusado, nomeDoCookie); cookie != nil {
		t.Errorf("o login recusado emitiu o cookie %q", nomeDoCookie)
	}
	exigirErroDoCadastro(t, postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "fila.antigo@siena.invalid",
		Senha:         "Siena@2027",
	}, origemDaWeb, nil), http.StatusUnauthorized, "invalid_credentials")

	// A mesma identidade não abre um novo cadastro nem cria outra conta.
	exigirErroDoCadastro(t, postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador: "Fila.Antigo@SIENA.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil), http.StatusConflict, "identifier_in_use")
	if total := cadastro.contarUsuarios(t); total != 7 {
		t.Errorf("total de contas depois do recadastro = %d, quer 7", total)
	}
	if total := cadastro.contarPerfis(t); total != 4 {
		t.Errorf("total de perfis depois do recadastro = %d, quer 4", total)
	}

	exigirUmaDecisaoAuditada(t, a.auditoria(t, a.antigo.ID), a.admin.ID, "reject", "fem_base", "fem_base", antes.Revisao+1)
}

func TestRecusaSemMotivoMantemAFilaEListaOsRecusados(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}
	admin := a.entrar(t, "fila.admin@siena.invalid")

	antes := cadastro.conta(t, a.recente.UsuarioID)
	// Motivo só com espaços equivale ao motivo omitido.
	decisao, _ := exigirRecusa(t, a.recusar(t, a.recente.UsuarioID, antes.Revisao, "   ", admin), http.StatusOK)
	if decisao.Status != "rejected" || decisao.Revisao != antes.Revisao+1 {
		t.Errorf("recusa sem motivo = %+v, quer rejected na revisão %d", decisao, antes.Revisao+1)
	}
	if motivo := a.motivoDeRecusa(t, a.recente.UsuarioID); motivo != nil {
		t.Errorf("rejection_reason = %q, quer NULL quando o motivo é omitido", *motivo)
	}

	fila, corpoDaFila := a.lerFila(t, caminhoDaFilaB02, admin)
	if fila.Total != 1 || len(fila.Cadastros) != 1 || fila.Cadastros[0].UsuarioID != a.antigo.ID {
		t.Errorf("fila depois da recusa sem motivo = %+v, quer só a pendência antiga (corpo: %s)", fila.Cadastros, corpoDaFila)
	}

	recusados, corpoDosRecusados := a.lerRecusados(t, admin)
	if recusados.Filtro != "rejected" || recusados.Total != 2 {
		t.Fatalf("área de recusados = %+v, quer as duas contas recusadas (corpo: %s)", recusados, corpoDosRecusados)
	}
	if item := itemRecusado(t, recusados, a.recente.UsuarioID); item.Motivo != nil {
		t.Errorf("motivo da recusa sem texto = %q, quer null", *item.Motivo)
	}
	if item := itemRecusado(t, recusados, a.recusado.ID); item.Motivo == nil || *item.Motivo == "" {
		t.Errorf("a fixture recusada perdeu o motivo: %+v", item)
	}
}

func TestLiberacaoConfirmaCategoriaERestauraLogin(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta recusada: %v", err)
	}
	a.definirSenha(t, a.recusado.ID, hash)

	// Antes da liberação, credenciais válidas continuam bloqueadas.
	exigirErroDoCadastro(t, postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "fila.recusado@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil), http.StatusForbidden, "account_rejected")

	admin := a.entrar(t, "fila.admin@siena.invalid")
	antes := cadastro.conta(t, a.recusado.ID)
	resp := a.liberar(t, a.recusado.ID, "fem_comp", antes.Revisao, admin)
	decisao, corpo := exigirDecisao(t, resp, http.StatusOK)

	if decisao.UsuarioID != a.recusado.ID {
		t.Errorf("user_id da liberação = %q, quer %q", decisao.UsuarioID, a.recusado.ID)
	}
	if decisao.Status != "active" {
		t.Errorf("status da liberação = %q, quer active", decisao.Status)
	}
	if decisao.CategoriaID != "fem_comp" || decisao.CategoriaNome != "Feminino Competição" {
		t.Errorf("categoria da liberação = %q/%q, quer fem_comp/Feminino Competição",
			decisao.CategoriaID, decisao.CategoriaNome)
	}
	if decisao.Revisao != antes.Revisao+1 {
		t.Errorf("revision da liberação = %d, quer %d", decisao.Revisao, antes.Revisao+1)
	}
	if bytes.Contains(corpo, []byte("password")) {
		t.Errorf("a liberação expôs campo de senha: %s", corpo)
	}

	depois := cadastro.conta(t, a.recusado.ID)
	if depois.Status != "active" || depois.Revisao != antes.Revisao+1 || depois.Versao != antes.Versao+1 {
		t.Errorf("conta depois da liberação = %s/revisão %d/versão %d, quer active/%d/%d",
			depois.Status, depois.Revisao, depois.Versao, antes.Revisao+1, antes.Versao+1)
	}
	if depois.Hash == nil || antes.Hash == nil || *depois.Hash != *antes.Hash {
		t.Error("a liberação reescreveu a senha da conta")
	}
	if perfil := cadastro.perfil(t, a.recusado.ID); perfil.CategoriaID != "fem_comp" {
		t.Errorf("categoria da ficha depois da liberação = %q, quer fem_comp confirmada", perfil.CategoriaID)
	}

	// A conta liberada sai da área de recusados e não volta à fila de pendências.
	recusados, corpoDosRecusados := a.lerRecusados(t, admin)
	if recusados.Total != 0 || len(recusados.Cadastros) != 0 {
		t.Errorf("área de recusados depois da liberação = %+v, quer vazia (corpo: %s)", recusados.Cadastros, corpoDosRecusados)
	}
	fila, _ := a.lerFila(t, caminhoDaFilaB02, admin)
	if fila.Total != 2 {
		t.Errorf("fila de pendências depois da liberação = %d, quer 2", fila.Total)
	}

	exigirUmaDecisaoAuditada(t, a.auditoria(t, a.recusado.ID), a.admin.ID, "release", "masc_base", "fem_comp", antes.Revisao+1)

	// A conta liberada entra em uma sessão nova e enxerga o estado ativo.
	liberado := a.entrar(t, "fila.recusado@siena.invalid")
	estado := decodificarEstado(t, buscar(t, a.servidor, caminhoDaSessao, liberado))
	if estado.UsuarioID != a.recusado.ID || estado.Papel != "athlete" || estado.Status != "active" {
		t.Errorf("estado depois da liberação = %+v, quer a conta ativa", estado)
	}
	resumo, _ := exigirResumoDaAnalise(t, buscar(t, a.servidor, caminhoDaEmAnalise, liberado), http.StatusOK)
	if resumo.Status != "active" || resumo.CategoriaID != "fem_comp" {
		t.Errorf("resumo depois da liberação = %+v, quer active em fem_comp", resumo)
	}

	// O cadastro da identidade liberada continua sendo o único daquele valor.
	exigirErroDoCadastro(t, postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador: "fila.recusado@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil), http.StatusConflict, "identifier_in_use")
	if total := cadastro.contarUsuarios(t); total != 7 {
		t.Errorf("total de contas depois da liberação = %d, quer 7", total)
	}
	if total := cadastro.contarPerfis(t); total != 4 {
		t.Errorf("total de perfis depois da liberação = %d, quer 4", total)
	}
}

func TestRecusaELiberacaoExigemAdminAtivoOrigemEEstado(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}
	antesAntigo := cadastro.conta(t, a.antigo.ID)
	antesRecusado := cadastro.conta(t, a.recusado.ID)
	categoriaAntiga := cadastro.perfil(t, a.antigo.ID).CategoriaID
	categoriaRecusada := cadastro.perfil(t, a.recusado.ID).CategoriaID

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

			t.Run("Recusar", func(t *testing.T) {
				exigirErroDoCadastro(t, a.recusar(t, a.antigo.ID, antesAntigo.Revisao, "motivo", cookie), caso.status, caso.codigo)
			})
			t.Run("Liberar", func(t *testing.T) {
				exigirErroDoCadastro(t, a.liberar(t, a.recusado.ID, "fem_comp", antesRecusado.Revisao, cookie), caso.status, caso.codigo)
			})
			t.Run("Área de recusados", func(t *testing.T) {
				exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDosRecusados, cookie), caso.status, caso.codigo)
			})
		})
	}

	admin := a.entrar(t, "fila.admin@siena.invalid")
	for _, origem := range []struct {
		nome  string
		valor string
	}{
		{"sem Origin", ""},
		{"origem estranha", "http://malicioso.invalid"},
	} {
		t.Run("Recusar "+origem.nome, func(t *testing.T) {
			resp := postJSONComSessao(t, a.servidor, caminhoDaRecusa(a.antigo.ID), pedidoDeRecusa{
				Revisao: antesAntigo.Revisao,
				Motivo:  "motivo",
			}, origem.valor, admin)
			exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
		})
		t.Run("Liberar "+origem.nome, func(t *testing.T) {
			resp := postJSONComSessao(t, a.servidor, caminhoDaLiberacao(a.recusado.ID), pedidoDeReclassificacao{
				CategoriaID: "fem_comp",
				Revisao:     antesRecusado.Revisao,
			}, origem.valor, admin)
			exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
		})
	}

	// Valores inválidos não alteram nada.
	exigirErroDoCadastro(t, a.recusar(t, a.antigo.ID, 0, "", admin), http.StatusUnprocessableEntity, "invalid_data")
	exigirErroDoCadastro(t, a.liberar(t, a.recusado.ID, "fem_comp", 0, admin), http.StatusUnprocessableEntity, "invalid_data")
	exigirErroDoCadastro(t, a.liberar(t, a.recusado.ID, "juvenil", antesRecusado.Revisao, admin), http.StatusUnprocessableEntity, "invalid_category")

	// Estados finais não aceitam a decisão oposta nem repetida.
	exigirErroDoCadastro(t, a.liberar(t, a.antigo.ID, "fem_comp", antesAntigo.Revisao, admin), http.StatusConflict, "review_closed")
	exigirErroDoCadastro(t, a.recusar(t, a.ativo.ID, 1, "", admin), http.StatusConflict, "review_closed")
	exigirErroDoCadastro(t, a.recusar(t, a.recusado.ID, antesRecusado.Revisao, "", admin), http.StatusConflict, "review_closed")

	// Revisão desatualizada responde conflito sem sobrescrever.
	exigirErroDoCadastro(t, a.recusar(t, a.antigo.ID, antesAntigo.Revisao+5, "", admin), http.StatusConflict, "revision_conflict")
	exigirErroDoCadastro(t, a.liberar(t, a.recusado.ID, "fem_comp", antesRecusado.Revisao+5, admin), http.StatusConflict, "revision_conflict")

	// Cadastro inexistente não vira 500 nem alcança a transação.
	const inexistente = "00000000-0000-4000-8000-000000000000"
	exigirErroDoCadastro(t, a.recusar(t, inexistente, 1, "", admin), http.StatusNotFound, "not_found")
	exigirErroDoCadastro(t, a.liberar(t, inexistente, "fem_comp", 1, admin), http.StatusNotFound, "not_found")

	for _, conta := range []struct {
		nome      string
		id        string
		antes     contaDoCadastro
		categoria string
	}{
		{"pendente", a.antigo.ID, antesAntigo, categoriaAntiga},
		{"recusada", a.recusado.ID, antesRecusado, categoriaRecusada},
	} {
		depois := cadastro.conta(t, conta.id)
		if depois.Status != conta.antes.Status || depois.Revisao != conta.antes.Revisao || depois.Versao != conta.antes.Versao {
			t.Errorf("conta %s depois das tentativas = %s/revisão %d/versão %d, quer %s/%d/%d",
				conta.nome, depois.Status, depois.Revisao, depois.Versao,
				conta.antes.Status, conta.antes.Revisao, conta.antes.Versao)
		}
		if perfil := cadastro.perfil(t, conta.id); perfil.CategoriaID != conta.categoria {
			t.Errorf("categoria da ficha %s depois das tentativas = %q, quer %q",
				conta.nome, perfil.CategoriaID, conta.categoria)
		}
		if trilha := a.auditoria(t, conta.id); len(trilha) != 0 {
			t.Errorf("tentativas negadas deixaram trilha para %s: %+v", conta.nome, trilha)
		}
	}

	fila, corpoDaFila := a.lerFila(t, caminhoDaFilaB02, admin)
	if fila.Total != 2 {
		t.Errorf("fila depois das tentativas = %d, quer 2 (corpo: %s)", fila.Total, corpoDaFila)
	}
	recusados, corpoDosRecusados := a.lerRecusados(t, admin)
	if recusados.Total != 1 || recusados.Cadastros[0].UsuarioID != a.recusado.ID {
		t.Errorf("área de recusados depois das tentativas = %+v, quer só a recusa existente (corpo: %s)",
			recusados.Cadastros, corpoDosRecusados)
	}
}

// requisicaoDeRecusa monta a requisição concorrente de recusa.
func requisicaoDeRecusa(t *testing.T, usuarioID string, revisao int, motivo string, cookie *http.Cookie) *http.Request {
	t.Helper()

	dados, err := json.Marshal(pedidoDeRecusa{Revisao: revisao, Motivo: motivo})
	if err != nil {
		t.Fatalf("montar o corpo da recusa concorrente: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, caminhoDaRecusa(usuarioID), bytes.NewReader(dados))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	req.AddCookie(cookie)
	return req
}

func TestRecusasConcorrentesAplicamUmaDecisao(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}
	admin := a.entrar(t, "fila.admin@siena.invalid")

	resultados := correrDecisoes(a.servidor, []*http.Request{
		requisicaoDeRecusa(t, a.antigo.ID, 1, "primeira análise", admin),
		requisicaoDeRecusa(t, a.antigo.ID, 1, "segunda análise", admin),
	})

	status := make([]int, 0, len(resultados))
	for _, resultado := range resultados {
		status = append(status, resultado.status)
		if resultado.status == http.StatusConflict {
			// A segunda decisão chega com a revisão antiga e a conta já fora de
			// pending_approval; o spec aceita os dois conflitos sem sobrescrever.
			erro := decodificarCorpo[erroDaApi](t, resultado.corpo)
			if erro.Erro.Codigo != "revision_conflict" && erro.Erro.Codigo != "review_closed" {
				t.Errorf("código do conflito concorrente = %q, quer revision_conflict ou review_closed (corpo: %s)",
					erro.Erro.Codigo, resultado.corpo)
			}
		}
	}
	slices.Sort(status)
	if !slices.Equal(status, []int{http.StatusOK, http.StatusConflict}) {
		t.Fatalf("status das recusas concorrentes = %v, quer [200 409]: %+v", status, resultados)
	}

	depois := cadastro.conta(t, a.antigo.ID)
	if depois.Status != "rejected" || depois.Revisao != 2 || depois.Versao != 2 {
		t.Errorf("conta depois da corrida = %s/revisão %d/versão %d, quer rejected/2/2",
			depois.Status, depois.Revisao, depois.Versao)
	}
	motivo := a.motivoDeRecusa(t, a.antigo.ID)
	if motivo == nil || (*motivo != "primeira análise" && *motivo != "segunda análise") {
		t.Errorf("motivo depois da corrida = %v, quer o da recusa vencedora", motivo)
	}
	if trilha := a.auditoria(t, a.antigo.ID); len(trilha) != 1 {
		t.Fatalf("trilha depois da corrida = %d linhas, quer 1: %+v", len(trilha), trilha)
	}
	exigirUmaDecisaoAuditada(t, a.auditoria(t, a.antigo.ID), a.admin.ID, "reject", "fem_base", "fem_base", 2)

	fila, _ := a.lerFila(t, caminhoDaFilaB02, admin)
	if fila.Total != 1 || fila.Cadastros[0].UsuarioID != a.recente.UsuarioID {
		t.Errorf("fila depois da corrida = %+v, quer só a outra pendência", fila.Cadastros)
	}
	recusados, _ := a.lerRecusados(t, admin)
	if recusados.Total != 2 {
		t.Errorf("contas recusadas depois da corrida = %d, quer 2", recusados.Total)
	}
}

func TestGoogleRecusadoNaoEntraELiberacaoRestauraAcesso(t *testing.T) {
	a := novoAmbienteGoogle(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	// A conta recusada é de atleta e tem ficha e vínculo com o provedor.
	conta := criarCadastroSintetico(t, a.pool, cadastroSintetico{
		email:      emailGoogleRecusada,
		nome:       "Atleta Google Recusado",
		nascimento: "2001-03-09",
		posicao:    "Ponteiro",
		categoria:  "fem_comp",
		status:     "rejected",
	})
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET google_sub = $2, password_hash = NULL, updated_at = now()
WHERE id = $1::uuid`, conta.ID, subGoogleRecusado); err != nil {
		t.Fatalf("vincular a conta recusada ao Google: %v", err)
	}

	antes := cadastro.conta(t, conta.ID)
	if antes.GoogleSub == nil || *antes.GoogleSub != subGoogleRecusado {
		t.Fatalf("vínculo Google da fixture = %v, quer %q", antes.GoogleSub, subGoogleRecusado)
	}
	totalAntes := a.contarUsuarios(t)

	// O `sub` recusado não recebe sessão e volta ao login com a orientação.
	inicio, fluxo := a.abrirFluxoGoogle(t)
	codigo := a.provedor.emitirCodigo(t, inicio, identidadeGoogle{
		Sub:             subGoogleRecusado,
		Email:           emailGoogleRecusada,
		Nome:            "Atleta Google Recusado",
		EmailVerificado: true,
	})
	resp := a.retornarGoogle(t, codigo, inicio.Query().Get("state"), fluxo)
	exigirErroGoogleRecusado(t, resp)
	exigirSemCache(t, resp)
	a.exigirNaoAutenticado(t, cookieDeContinuacao(t, resp, fluxo))

	if depois := cadastro.conta(t, conta.ID); depois.Status != "rejected" || depois.GoogleSub == nil || *depois.GoogleSub != subGoogleRecusado {
		t.Errorf("conta depois do retorno recusado = %+v, quer rejected com o mesmo vínculo", depois)
	}
	if total := a.contarUsuarios(t); total != totalAntes {
		t.Errorf("total de contas depois do retorno recusado = %d, quer %d", total, totalAntes)
	}

	// Uma identidade Google nova com o mesmo e-mail também não abre cadastro.
	inicioConflito, fluxoConflito := a.abrirFluxoGoogle(t)
	codigoConflito := a.provedor.emitirCodigo(t, inicioConflito, identidadeGoogle{
		Sub:             "google-sub-novo-sobre-recusado",
		Email:           emailGoogleRecusada,
		Nome:            "Outra Identidade",
		EmailVerificado: true,
	})
	respConflito := a.retornarGoogle(t, codigoConflito, inicioConflito.Query().Get("state"), fluxoConflito)
	exigirErroGoogle(t, respConflito)
	a.exigirNaoAutenticado(t, cookieDeContinuacao(t, respConflito, fluxoConflito))
	if total := a.contarUsuarios(t); total != totalAntes {
		t.Errorf("a colisão de e-mail criou conta: total = %d, quer %d", total, totalAntes)
	}

	// O admin libera a conta na categoria confirmada.
	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash do admin sintético: %v", err)
	}
	criarContaDeLogin(t, a.pool, "google.admin@siena.invalid", "", "admin", "active", hash)
	respAdmin := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "google.admin@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, respAdmin, http.StatusOK)
	admin := cookieDaResposta(t, respAdmin, nomeDoCookie)
	if admin == nil {
		t.Fatalf("o login do admin não emitiu o cookie %q", nomeDoCookie)
	}

	decisao, _ := exigirDecisao(t, a.liberar(t, conta.ID, "fem_base", antes.Revisao, admin), http.StatusOK)
	if decisao.Status != "active" || decisao.CategoriaID != "fem_base" || decisao.Revisao != antes.Revisao+1 {
		t.Errorf("liberação do Google = %+v, quer active em fem_base na revisão %d", decisao, antes.Revisao+1)
	}

	// O mesmo `sub` agora entra e enxerga a conta ativa.
	inicioLiberado, fluxoLiberado := a.abrirFluxoGoogle(t)
	codigoLiberado := a.provedor.emitirCodigo(t, inicioLiberado, identidadeGoogle{
		Sub:             subGoogleRecusado,
		Email:           emailGoogleRecusada,
		Nome:            "Atleta Google Recusado",
		EmailVerificado: true,
	})
	respLiberado := a.retornarGoogle(t, codigoLiberado, inicioLiberado.Query().Get("state"), fluxoLiberado)
	exigirDestino(t, respLiberado, caminhoHome)
	sessao := cookieDeContinuacao(t, respLiberado, fluxoLiberado)
	estado := decodificarEstado(t, buscar(t, a.servidor, caminhoDaSessao, sessao))
	if estado.UsuarioID != conta.ID || estado.Papel != "athlete" || estado.Status != "active" {
		t.Errorf("estado depois da liberação Google = %+v, quer a conta ativa %q", estado, conta.ID)
	}
	if total := a.contarUsuarios(t); total != totalAntes+1 {
		t.Errorf("total de contas depois da liberação = %d, quer %d (só o admin novo)", total, totalAntes+1)
	}
}

func TestRecusaELiberacaoExistemNoRoteadorReal(t *testing.T) {
	// A construção do roteador não consulta o banco; o 405 é decidido pelo mux
	// antes de qualquer middleware de sessão. Antes de 13.2 os caminhos são
	// desconhecidos e respondem 404, que é a falha esperada das decisões ainda
	// ausentes.
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	const usuarioID = "5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11"
	for _, caminho := range []string{
		caminhoDaRecusa(usuarioID),
		caminhoDaLiberacao(usuarioID),
	} {
		resp := buscar(t, servidor, caminho, nil)
		exigirStatus(t, resp, http.StatusMethodNotAllowed)
	}
}
