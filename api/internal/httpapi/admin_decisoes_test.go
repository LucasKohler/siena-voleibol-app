package httpapi_test

// Testes do requisito "Aprovação e reclassificação de cadastro pendente" (spec
// gestao-de-cadastros) e das decisões D2/D5 do design: aprovar, reclassificar,
// revogar sessões e recusar decisão desatualizada, inclusive com duas decisões
// concorrentes, sobre o PostgreSQL descartável do teste.
//
// O contrato mínimo usado aqui e esperado de 12.2 é:
//
//   - POST /api/admin/cadastros/{user_id}/aprovar recebe {"revision"} e
//     responde 200 com {"user_id","status","category_id","category_name",
//     "revision"}. A aprovação aplica a categoria vigente da ficha na revisão
//     recebida (inclusive a corrigida pelo atleta em A05), muda a conta para
//     "active", incrementa revision, mantém session_version e retira o cadastro
//     da fila de pendências.
//   - PUT /api/admin/cadastros/{user_id}/categoria recebe
//     {"category_id","revision"} e responde 200 no mesmo formato. A
//     reclassificação mantém a conta em "pending_approval", troca a categoria
//     da ficha por uma do catálogo, incrementa revision e incrementa
//     session_version na mesma transação, revogando as sessões anteriores.
//   - As duas rotas ficam em httpapi.NovoRoteadorComSessao, reutilizam
//     httpapi.ExigirAdmin, exigem Origin igual ao da web nas mutações e usam
//     Cache-Control: no-store em todas as respostas. Sem sessão a resposta é
//     401 e coach ou admin inativo recebem 403, sem alterar a solicitação.
//   - A decisão confere status e revisão dentro da transação que grava: uma
//     revisão diferente da atual responde 409 "revision_conflict" e um cadastro
//     que já saiu de pending_approval responde 409 "review_closed", nos dois
//     casos sem sobrescrever a decisão existente.
//   - Categoria fora do catálogo e revisão ausente ou não positiva respondem
//     422, respectivamente "invalid_category" e "invalid_data".
//   - Cada decisão aplicada grava uma linha em cadastro_decisions na mesma
//     transação: id, user_id, admin_id (quem decidiu), action ("approve" ou
//     "reclassify"), previous_category_id, category_id, revision (a nova) e
//     created_at. A trilha é o registro mínimo de auditoria pedido por D5; a
//     recusa e a liberação do par 13 acrescentam suas ações à mesma tabela.
//
// A pendência recente nasce do fluxo real de A03–A05; o admin e o atleta
// entram pela rota real de login. Todo dado é sintético e isolado no banco
// descartável do teste.
//
// A suíte compila contra a base atual porque usa apenas as rotas e os símbolos
// já existentes; antes de 12.2 os dois caminhos respondem 404, que é a falha
// funcional esperada do gate.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

// pedidoDeDecisao é o corpo da aprovação.
type pedidoDeDecisao struct {
	Revisao int `json:"revision"`
}

// pedidoDeReclassificacao é o corpo da troca de categoria: a categoria
// escolhida no catálogo e a revisão exibida ao admin.
type pedidoDeReclassificacao struct {
	CategoriaID string `json:"category_id"`
	Revisao     int    `json:"revision"`
}

// decisaoDoCadastro é o retorno de aprovar e de reclassificar.
type decisaoDoCadastro struct {
	UsuarioID     string `json:"user_id"`
	Status        string `json:"status"`
	CategoriaID   string `json:"category_id"`
	CategoriaNome string `json:"category_name"`
	Revisao       int    `json:"revision"`
}

// caminhoDaAprovacao monta a rota de aprovação da solicitação.
func caminhoDaAprovacao(usuarioID string) string {
	return fmt.Sprintf("%s/%s/aprovar", caminhoDaFilaB02, usuarioID)
}

// caminhoDaReclassificacao monta a rota de troca de categoria da solicitação.
func caminhoDaReclassificacao(usuarioID string) string {
	return fmt.Sprintf("%s/%s/categoria", caminhoDaFilaB02, usuarioID)
}

// aprovar envia a decisão de aprovação com Origin e o cookie do admin.
func (a *ambienteDaFila) aprovar(t *testing.T, usuarioID string, revisao int, cookie *http.Cookie) *http.Response {
	t.Helper()
	return postJSONComSessao(t, a.servidor, caminhoDaAprovacao(usuarioID), pedidoDeDecisao{
		Revisao: revisao,
	}, origemDaWeb, cookie)
}

// reclassificar envia a troca de categoria com Origin e o cookie do admin.
func (a *ambienteDaFila) reclassificar(t *testing.T, usuarioID, categoriaID string, revisao int, cookie *http.Cookie) *http.Response {
	t.Helper()
	return putJSONComSessao(t, a.servidor, caminhoDaReclassificacao(usuarioID), pedidoDeReclassificacao{
		CategoriaID: categoriaID,
		Revisao:     revisao,
	}, origemDaWeb, cookie)
}

// exigirDecisao confere status, cache privado e decodifica a decisão, devolvendo
// também o corpo bruto para as checagens de vazamento.
func exigirDecisao(t *testing.T, resp *http.Response, status int) (decisaoDoCadastro, []byte) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[decisaoDoCadastro](t, corpo), corpo
}

// itemDaFila devolve o cadastro indicado da fila de B02.
func itemDaFila(t *testing.T, fila filaB02, usuarioID string) cadastroDaFila {
	t.Helper()

	for _, cadastro := range fila.Cadastros {
		if cadastro.UsuarioID == usuarioID {
			return cadastro
		}
	}
	t.Fatalf("o cadastro %q não está na fila: %+v", usuarioID, fila.Cadastros)
	return cadastroDaFila{}
}

// trilhaDeAuditoria é uma linha de cadastro_decisions, o registro mínimo de
// quem decidiu o quê sobre qual cadastro.
type trilhaDeAuditoria struct {
	UsuarioID         string
	AdminID           string
	Acao              string
	CategoriaAnterior string
	CategoriaID       string
	Revisao           int
}

// auditoria lê a trilha da solicitação na ordem em que foi gravada. A tabela é
// criada por 12.2; sem ela o teste falha no ponto de auditoria do gate.
func (a *ambienteDaFila) auditoria(t *testing.T, usuarioID string) []trilhaDeAuditoria {
	t.Helper()

	linhas, err := a.pool.Query(t.Context(), `
SELECT user_id::text,
       admin_id::text,
       action,
       COALESCE(previous_category_id, ''),
       COALESCE(category_id, ''),
       revision
FROM cadastro_decisions
WHERE user_id = $1::uuid
ORDER BY created_at, id`, usuarioID)
	if err != nil {
		t.Fatalf("consultar a trilha de auditoria da decisão: %v", err)
	}
	defer linhas.Close()

	var trilha []trilhaDeAuditoria
	for linhas.Next() {
		var linha trilhaDeAuditoria
		if err := linhas.Scan(
			&linha.UsuarioID,
			&linha.AdminID,
			&linha.Acao,
			&linha.CategoriaAnterior,
			&linha.CategoriaID,
			&linha.Revisao,
		); err != nil {
			t.Fatalf("ler a trilha de auditoria da decisão: %v", err)
		}
		trilha = append(trilha, linha)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler a trilha de auditoria da decisão: %v", err)
	}
	return trilha
}

// exigirUmaDecisaoAuditada confere a única linha esperada na trilha.
func exigirUmaDecisaoAuditada(t *testing.T, trilha []trilhaDeAuditoria, adminID, acao, de, para string, revisao int) {
	t.Helper()

	if len(trilha) != 1 {
		t.Fatalf("trilha de auditoria = %d linhas, quer 1: %+v", len(trilha), trilha)
	}
	linha := trilha[0]
	if linha.AdminID != adminID {
		t.Errorf("admin_id da auditoria = %q, quer %q", linha.AdminID, adminID)
	}
	if linha.Acao != acao {
		t.Errorf("action da auditoria = %q, quer %q", linha.Acao, acao)
	}
	if linha.CategoriaAnterior != de {
		t.Errorf("previous_category_id da auditoria = %q, quer %q", linha.CategoriaAnterior, de)
	}
	if linha.CategoriaID != para {
		t.Errorf("category_id da auditoria = %q, quer %q", linha.CategoriaID, para)
	}
	if linha.Revisao != revisao {
		t.Errorf("revision da auditoria = %d, quer %d", linha.Revisao, revisao)
	}
}

func TestAprovacaoMantemCategoriaRevisadaESaiDaFila(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	// A ficha revisada é a corrigida em A05, não a declarada no envio.
	atleta := a.entrar(t, "fila.recente@siena.invalid")
	respCorrecao := putJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeEdicaoCategoria{
		CategoriaID: "fem_base",
	}, origemDaWeb, atleta)
	resumo, _ := exigirResumoDaAnalise(t, respCorrecao, http.StatusOK)
	if resumo.Revisao != 2 {
		t.Fatalf("revision depois da correção de A05 = %d, quer 2", resumo.Revisao)
	}

	admin := a.entrar(t, "fila.admin@siena.invalid")
	fila, corpoDaFila := a.lerFila(t, caminhoDaFilaB02, admin)
	item := itemDaFila(t, fila, a.recente.UsuarioID)
	if item.CategoriaID != "fem_base" || item.Revisao != resumo.Revisao {
		t.Fatalf("item da fila = %+v, quer fem_base na revisão %d (corpo: %s)", item, resumo.Revisao, corpoDaFila)
	}

	resp := a.aprovar(t, item.UsuarioID, item.Revisao, admin)
	decisao, corpo := exigirDecisao(t, resp, http.StatusOK)

	if decisao.UsuarioID != a.recente.UsuarioID {
		t.Errorf("user_id da aprovação = %q, quer %q", decisao.UsuarioID, a.recente.UsuarioID)
	}
	if decisao.Status != "active" {
		t.Errorf("status da aprovação = %q, quer active", decisao.Status)
	}
	if decisao.CategoriaID != "fem_base" || decisao.CategoriaNome != "Feminino Base" {
		t.Errorf("categoria da aprovação = %q/%q, quer fem_base/Feminino Base",
			decisao.CategoriaID, decisao.CategoriaNome)
	}
	if decisao.Revisao != item.Revisao+1 {
		t.Errorf("revision da aprovação = %d, quer %d", decisao.Revisao, item.Revisao+1)
	}
	if bytes.Contains(corpo, []byte("password")) || bytes.Contains(corpo, []byte("hash-sintetico-de-teste")) {
		t.Errorf("a aprovação expôs campo de senha: %s", corpo)
	}

	// A conta fica ativa na categoria revisada, sem revogar a sessão existente:
	// a aprovação libera o acesso, não encerra o nível pendente.
	depois := cadastro.conta(t, a.recente.UsuarioID)
	if depois.Status != "active" {
		t.Errorf("status da conta = %q, quer active", depois.Status)
	}
	if depois.Revisao != item.Revisao+1 {
		t.Errorf("revision da conta = %d, quer %d", depois.Revisao, item.Revisao+1)
	}
	if depois.Versao != 1 {
		t.Errorf("session_version depois da aprovação = %d, quer 1; só a reclassificação revoga a sessão", depois.Versao)
	}
	if depois.Hash == nil {
		t.Error("a aprovação apagou o hash da senha da conta")
	}

	perfil := cadastro.perfil(t, a.recente.UsuarioID)
	if perfil.CategoriaID != "fem_base" {
		t.Errorf("category_id da ficha = %q, quer a categoria revisada fem_base", perfil.CategoriaID)
	}
	if perfil.Nome != "Atleta Recém-Enviado" || perfil.Nascimento != "1999-08-22" {
		t.Errorf("a aprovação alterou dados de A04: %+v", perfil)
	}

	// O cadastro aprovado sai da fila e os demais continuam pendentes.
	filaDepois, corpoDepois := a.lerFila(t, caminhoDaFilaB02, admin)
	if filaDepois.Total != 1 || len(filaDepois.Cadastros) != 1 {
		t.Fatalf("fila depois da aprovação = %d itens, quer 1 (corpo: %s)", len(filaDepois.Cadastros), corpoDepois)
	}
	if filaDepois.Cadastros[0].UsuarioID != a.antigo.ID {
		t.Errorf("item restante da fila = %q, quer a outra pendência %q",
			filaDepois.Cadastros[0].UsuarioID, a.antigo.ID)
	}

	// A sessão emitida durante a análise continua válida e já enxerga a conta
	// ativa, que é o que A06 usa para encaminhar a /inicio.
	estado := decodificarEstado(t, buscar(t, a.servidor, caminhoDaSessao, atleta))
	if estado.UsuarioID != a.recente.UsuarioID || estado.Papel != "athlete" || estado.Status != "active" {
		t.Errorf("estado depois da aprovação = %+v, quer a mesma conta ativa", estado)
	}
	resumoAtual, _ := exigirResumoDaAnalise(t, buscar(t, a.servidor, caminhoDaEmAnalise, atleta), http.StatusOK)
	if resumoAtual.Status != "active" || resumoAtual.CategoriaID != "fem_base" {
		t.Errorf("resumo de A06 depois da aprovação = %+v, quer active em fem_base", resumoAtual)
	}

	exigirUmaDecisaoAuditada(t, a.auditoria(t, a.recente.UsuarioID), a.admin.ID, "approve", "fem_base", "fem_base", item.Revisao+1)
}

func TestReclassificacaoMantemPendenciaERevogaSessao(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	atleta := a.entrar(t, "fila.recente@siena.invalid")
	antes := cadastro.conta(t, a.recente.UsuarioID)
	perfilAntes := cadastro.perfil(t, a.recente.UsuarioID)
	exigirResumoDaAnalise(t, buscar(t, a.servidor, caminhoDaEmAnalise, atleta), http.StatusOK)

	admin := a.entrar(t, "fila.admin@siena.invalid")
	resp := a.reclassificar(t, a.recente.UsuarioID, "fem_base", antes.Revisao, admin)
	decisao, corpo := exigirDecisao(t, resp, http.StatusOK)

	if decisao.UsuarioID != a.recente.UsuarioID {
		t.Errorf("user_id da reclassificação = %q, quer %q", decisao.UsuarioID, a.recente.UsuarioID)
	}
	if decisao.Status != "pending_approval" {
		t.Errorf("status da reclassificação = %q, quer pending_approval", decisao.Status)
	}
	if decisao.CategoriaID != "fem_base" || decisao.CategoriaNome != "Feminino Base" {
		t.Errorf("categoria da reclassificação = %q/%q, quer fem_base/Feminino Base",
			decisao.CategoriaID, decisao.CategoriaNome)
	}
	if decisao.Revisao != antes.Revisao+1 {
		t.Errorf("revision da reclassificação = %d, quer %d", decisao.Revisao, antes.Revisao+1)
	}
	if bytes.Contains(corpo, []byte("password")) {
		t.Errorf("a reclassificação expôs campo de senha: %s", corpo)
	}

	depois := cadastro.conta(t, a.recente.UsuarioID)
	if depois.Status != "pending_approval" {
		t.Errorf("status da conta = %q, quer pending_approval", depois.Status)
	}
	if depois.Revisao != antes.Revisao+1 {
		t.Errorf("revision da conta = %d, quer %d", depois.Revisao, antes.Revisao+1)
	}
	if depois.Versao != antes.Versao+1 {
		t.Errorf("session_version depois da reclassificação = %d, quer %d", depois.Versao, antes.Versao+1)
	}
	if depois.Hash == nil || antes.Hash == nil || *depois.Hash != *antes.Hash {
		t.Error("a reclassificação reescreveu a senha da conta")
	}

	perfil := cadastro.perfil(t, a.recente.UsuarioID)
	if perfil.CategoriaID != "fem_base" {
		t.Errorf("category_id da ficha = %q, quer fem_base", perfil.CategoriaID)
	}
	if perfil.Nome != perfilAntes.Nome || perfil.Nascimento != perfilAntes.Nascimento ||
		perfil.PosicaoPrincipal != perfilAntes.PosicaoPrincipal {
		t.Errorf("a reclassificação alterou dados de A04: %+v -> %+v", perfilAntes, perfil)
	}

	// A sessão emitida antes da decisão deixa de autorizar chamadas protegidas;
	// a sessão nova, emitida depois, enxerga a ficha na categoria nova.
	exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDaEmAnalise, atleta), http.StatusUnauthorized, "unauthorized")
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, atleta), http.StatusUnauthorized)

	novaSessao := a.entrar(t, "fila.recente@siena.invalid")
	resumo, _ := exigirResumoDaAnalise(t, buscar(t, a.servidor, caminhoDaEmAnalise, novaSessao), http.StatusOK)
	if resumo.Status != "pending_approval" || resumo.CategoriaID != "fem_base" || resumo.Revisao != antes.Revisao+1 {
		t.Errorf("resumo com a sessão nova = %+v, quer pending_approval, fem_base e revision %d",
			resumo, antes.Revisao+1)
	}

	// A reclassificação mantém o cadastro na fila, com a revisão e a categoria
	// novas para a próxima decisão.
	fila, corpoDaFila := a.lerFila(t, caminhoDaFilaB02, admin)
	if fila.Total != 2 {
		t.Errorf("total da fila depois da reclassificação = %d, quer 2 (corpo: %s)", fila.Total, corpoDaFila)
	}
	item := itemDaFila(t, fila, a.recente.UsuarioID)
	if item.CategoriaID != "fem_base" || item.Revisao != antes.Revisao+1 {
		t.Errorf("item reclassificado na fila = %+v, quer fem_base na revisão %d", item, antes.Revisao+1)
	}

	if total := cadastro.contarUsuarios(t); total != 7 {
		t.Errorf("total de contas = %d, quer 7; a reclassificação não cria outra conta", total)
	}
	if total := cadastro.contarPerfis(t); total != 4 {
		t.Errorf("total de perfis = %d, quer 4; a reclassificação não cria outra ficha", total)
	}

	exigirUmaDecisaoAuditada(t, a.auditoria(t, a.recente.UsuarioID), a.admin.ID, "reclassify", "fem_comp", "fem_base", antes.Revisao+1)
}

func TestDecisaoRecusaRevisaoDesatualizadaSemSobrescrever(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}

	atleta := a.entrar(t, "fila.recente@siena.invalid")
	admin := a.entrar(t, "fila.admin@siena.invalid")

	// O admin abre a ficha na revisão 1 e o atleta corrige a categoria em A05
	// antes da decisão.
	filaAberta, _ := a.lerFila(t, caminhoDaFilaB02, admin)
	itemAberto := itemDaFila(t, filaAberta, a.recente.UsuarioID)
	if itemAberto.Revisao != 1 {
		t.Fatalf("revisão da ficha aberta = %d, quer 1", itemAberto.Revisao)
	}

	respCorrecao := putJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeEdicaoCategoria{
		CategoriaID: "fem_base",
	}, origemDaWeb, atleta)
	corrigido, _ := exigirResumoDaAnalise(t, respCorrecao, http.StatusOK)

	exigirErroDoCadastro(t, a.aprovar(t, a.recente.UsuarioID, itemAberto.Revisao, admin),
		http.StatusConflict, "revision_conflict")
	exigirErroDoCadastro(t, a.reclassificar(t, a.recente.UsuarioID, "masc_comp", itemAberto.Revisao, admin),
		http.StatusConflict, "revision_conflict")

	// Nenhuma das decisões desatualizadas sobrescreve a ficha corrigida.
	depois := cadastro.conta(t, a.recente.UsuarioID)
	if depois.Status != "pending_approval" || depois.Revisao != corrigido.Revisao || depois.Versao != 1 {
		t.Errorf("conta depois dos conflitos = %s/revisão %d/versão %d, quer pending_approval/%d/1",
			depois.Status, depois.Revisao, depois.Versao, corrigido.Revisao)
	}
	perfil := cadastro.perfil(t, a.recente.UsuarioID)
	if perfil.CategoriaID != "fem_base" {
		t.Errorf("categoria depois dos conflitos = %q, quer a correção fem_base preservada", perfil.CategoriaID)
	}
	if trilha := a.auditoria(t, a.recente.UsuarioID); len(trilha) != 0 {
		t.Errorf("decisões recusadas deixaram trilha: %+v", trilha)
	}

	filaAtual, _ := a.lerFila(t, caminhoDaFilaB02, admin)
	itemAtual := itemDaFila(t, filaAtual, a.recente.UsuarioID)
	if itemAtual.CategoriaID != "fem_base" || itemAtual.Revisao != corrigido.Revisao {
		t.Errorf("ficha relida depois do conflito = %+v, quer fem_base na revisão %d", itemAtual, corrigido.Revisao)
	}

	// Com a revisão atual, a mesma decisão é aceita e nada foi perdido.
	decisao, _ := exigirDecisao(t, a.aprovar(t, itemAtual.UsuarioID, itemAtual.Revisao, admin), http.StatusOK)
	if decisao.Status != "active" || decisao.CategoriaID != "fem_base" || decisao.Revisao != corrigido.Revisao+1 {
		t.Errorf("decisão com a revisão atual = %+v, quer active em fem_base na revisão %d",
			decisao, corrigido.Revisao+1)
	}
}

func TestDecisaoEmEstadoFinalRespondeConflito(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}
	admin := a.entrar(t, "fila.admin@siena.invalid")

	casos := []struct {
		nome  string
		conta contaSintetica
	}{
		{"Conta já aprovada", a.ativo},
		{"Conta recusada", a.recusado},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			antes := cadastro.conta(t, caso.conta.ID)
			perfilAntes := cadastro.perfil(t, caso.conta.ID)

			exigirErroDoCadastro(t, a.aprovar(t, caso.conta.ID, antes.Revisao, admin),
				http.StatusConflict, "review_closed")
			exigirErroDoCadastro(t, a.reclassificar(t, caso.conta.ID, "fem_comp", antes.Revisao, admin),
				http.StatusConflict, "review_closed")

			depois := cadastro.conta(t, caso.conta.ID)
			if depois.Status != antes.Status || depois.Revisao != antes.Revisao || depois.Versao != antes.Versao {
				t.Errorf("conta depois das decisões em estado final = %s/revisão %d/versão %d, quer %s/%d/%d",
					depois.Status, depois.Revisao, depois.Versao, antes.Status, antes.Revisao, antes.Versao)
			}
			perfil := cadastro.perfil(t, caso.conta.ID)
			if perfil.CategoriaID != perfilAntes.CategoriaID {
				t.Errorf("categoria depois das decisões em estado final = %q, quer %q preservada",
					perfil.CategoriaID, perfilAntes.CategoriaID)
			}
			if trilha := a.auditoria(t, caso.conta.ID); len(trilha) != 0 {
				t.Errorf("decisões recusadas deixaram trilha: %+v", trilha)
			}
		})
	}
}

func TestDecisoesExigemAdminAtivoEOrigemDoApp(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}
	antes := cadastro.conta(t, a.antigo.ID)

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

			t.Run("Aprovar", func(t *testing.T) {
				exigirErroDoCadastro(t, a.aprovar(t, a.antigo.ID, antes.Revisao, cookie), caso.status, caso.codigo)
			})
			t.Run("Reclassificar", func(t *testing.T) {
				exigirErroDoCadastro(t, a.reclassificar(t, a.antigo.ID, "fem_comp", antes.Revisao, cookie), caso.status, caso.codigo)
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
		t.Run("Aprovar "+origem.nome, func(t *testing.T) {
			resp := postJSONComSessao(t, a.servidor, caminhoDaAprovacao(a.antigo.ID), pedidoDeDecisao{
				Revisao: antes.Revisao,
			}, origem.valor, admin)
			exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
		})
		t.Run("Reclassificar "+origem.nome, func(t *testing.T) {
			resp := putJSONComSessao(t, a.servidor, caminhoDaReclassificacao(a.antigo.ID), pedidoDeReclassificacao{
				CategoriaID: "fem_comp",
				Revisao:     antes.Revisao,
			}, origem.valor, admin)
			exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
		})
	}

	depois := cadastro.conta(t, a.antigo.ID)
	if depois.Status != antes.Status || depois.Revisao != antes.Revisao || depois.Versao != antes.Versao {
		t.Errorf("conta depois das tentativas negadas = %s/revisão %d/versão %d, quer %s/%d/%d",
			depois.Status, depois.Revisao, depois.Versao, antes.Status, antes.Revisao, antes.Versao)
	}
	if trilha := a.auditoria(t, a.antigo.ID); len(trilha) != 0 {
		t.Errorf("tentativas negadas deixaram trilha: %+v", trilha)
	}
}

// resultadoDaCorrida é o que cada decisão concorrente produziu.
type resultadoDaCorrida struct {
	status int
	corpo  []byte
}

// correrDecisoes dispara as requisições ao mesmo tempo, depois de todas
// estarem prontas, e devolve as respostas na ordem de conclusão.
func correrDecisoes(servidor http.Handler, requisicoes []*http.Request) []resultadoDaCorrida {
	inicio := make(chan struct{})
	canal := make(chan resultadoDaCorrida, len(requisicoes))

	for _, req := range requisicoes {
		go func(req *http.Request) {
			<-inicio
			rec := httptest.NewRecorder()
			servidor.ServeHTTP(rec, req)
			resp := rec.Result()
			corpo, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			canal <- resultadoDaCorrida{status: resp.StatusCode, corpo: corpo}
		}(req)
	}

	close(inicio)

	resultados := make([]resultadoDaCorrida, 0, len(requisicoes))
	for range requisicoes {
		resultados = append(resultados, <-canal)
	}
	return resultados
}

// requisicaoDeAprovacao monta a requisição concorrente de aprovação.
func requisicaoDeAprovacao(t *testing.T, usuarioID string, revisao int, cookie *http.Cookie) *http.Request {
	t.Helper()

	dados, err := json.Marshal(pedidoDeDecisao{Revisao: revisao})
	if err != nil {
		t.Fatalf("montar o corpo da aprovação concorrente: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, caminhoDaAprovacao(usuarioID), bytes.NewReader(dados))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	req.AddCookie(cookie)
	return req
}

// requisicaoDeReclassificacao monta a requisição concorrente de reclassificação.
func requisicaoDeReclassificacao(t *testing.T, usuarioID, categoriaID string, revisao int, cookie *http.Cookie) *http.Request {
	t.Helper()

	dados, err := json.Marshal(pedidoDeReclassificacao{CategoriaID: categoriaID, Revisao: revisao})
	if err != nil {
		t.Fatalf("montar o corpo da reclassificação concorrente: %v", err)
	}
	req := httptest.NewRequest(http.MethodPut, caminhoDaReclassificacao(usuarioID), bytes.NewReader(dados))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	req.AddCookie(cookie)
	return req
}

// exigirCorridaDeDecisoes confere que exatamente uma decisão venceu e a outra
// recebeu 409, devolvendo a decisão vencedora.
func exigirCorridaDeDecisoes(t *testing.T, resultados []resultadoDaCorrida) decisaoDoCadastro {
	t.Helper()

	status := make([]int, 0, len(resultados))
	for _, resultado := range resultados {
		status = append(status, resultado.status)
	}
	slices.Sort(status)
	if !slices.Equal(status, []int{http.StatusOK, http.StatusConflict}) {
		t.Fatalf("status das decisões concorrentes = %v, quer [200 409]: %+v", status, resultados)
	}

	var vencedora decisaoDoCadastro
	for _, resultado := range resultados {
		if resultado.status != http.StatusOK {
			// Depois que a primeira decisão confirma, a segunda está ao mesmo
			// tempo com a revisão antiga e fora do estado pendente. O spec pede
			// 409 pelas duas condições; o código pode ser o de revisão ou o de
			// análise encerrada, sempre sem sobrescrever a vencedora.
			erro := decodificarCorpo[erroDaApi](t, resultado.corpo)
			if erro.Erro.Codigo != "revision_conflict" && erro.Erro.Codigo != "review_closed" {
				t.Errorf("código do conflito concorrente = %q, quer revision_conflict ou review_closed (corpo: %s)",
					erro.Erro.Codigo, resultado.corpo)
			}
			continue
		}
		vencedora = decodificarCorpo[decisaoDoCadastro](t, resultado.corpo)
	}
	return vencedora
}

func TestDecisoesConcorrentesComAMesmaRevisao(t *testing.T) {
	t.Run("duas aprovações", func(t *testing.T) {
		a := novaFilaB02(t)
		cadastro := &ambienteDeCadastro{pool: a.pool}
		admin := a.entrar(t, "fila.admin@siena.invalid")

		resultados := correrDecisoes(a.servidor, []*http.Request{
			requisicaoDeAprovacao(t, a.recente.UsuarioID, 1, admin),
			requisicaoDeAprovacao(t, a.recente.UsuarioID, 1, admin),
		})
		vencedora := exigirCorridaDeDecisoes(t, resultados)

		depois := cadastro.conta(t, a.recente.UsuarioID)
		if depois.Status != "active" || depois.Revisao != 2 || depois.Versao != 1 {
			t.Errorf("conta depois das aprovações concorrentes = %s/revisão %d/versão %d, quer active/2/1",
				depois.Status, depois.Revisao, depois.Versao)
		}
		if vencedora.UsuarioID != a.recente.UsuarioID || vencedora.Status != "active" ||
			vencedora.CategoriaID != "fem_comp" || vencedora.Revisao != 2 {
			t.Errorf("decisão vencedora = %+v, quer a aprovação ativa em fem_comp na revisão 2", vencedora)
		}
		exigirUmaDecisaoAuditada(t, a.auditoria(t, a.recente.UsuarioID), a.admin.ID, "approve", "fem_comp", "fem_comp", 2)

		fila, _ := a.lerFila(t, caminhoDaFilaB02, admin)
		if fila.Total != 1 || fila.Cadastros[0].UsuarioID != a.antigo.ID {
			t.Errorf("fila depois da corrida de aprovações = %+v, quer só a outra pendência", fila.Cadastros)
		}
	})

	t.Run("aprovação e reclassificação", func(t *testing.T) {
		a := novaFilaB02(t)
		cadastro := &ambienteDeCadastro{pool: a.pool}
		admin := a.entrar(t, "fila.admin@siena.invalid")

		resultados := correrDecisoes(a.servidor, []*http.Request{
			requisicaoDeAprovacao(t, a.recente.UsuarioID, 1, admin),
			requisicaoDeReclassificacao(t, a.recente.UsuarioID, "fem_base", 1, admin),
		})
		vencedora := exigirCorridaDeDecisoes(t, resultados)

		depois := cadastro.conta(t, a.recente.UsuarioID)
		perfil := cadastro.perfil(t, a.recente.UsuarioID)
		trilha := a.auditoria(t, a.recente.UsuarioID)

		if depois.Revisao != 2 {
			t.Errorf("revision depois da corrida mista = %d, quer 2", depois.Revisao)
		}
		if len(trilha) != 1 {
			t.Fatalf("trilha depois da corrida mista = %d linhas, quer 1: %+v", len(trilha), trilha)
		}

		// O resultado é exatamente uma das duas decisões, com a ficha, a versão
		// de sessão e a auditoria coerentes com ela.
		switch depois.Status {
		case "active":
			if perfil.CategoriaID != "fem_comp" {
				t.Errorf("categoria da aprovação vencedora = %q, quer fem_comp preservada", perfil.CategoriaID)
			}
			if depois.Versao != 1 {
				t.Errorf("session_version da aprovação vencedora = %d, quer 1", depois.Versao)
			}
			exigirUmaDecisaoAuditada(t, trilha, a.admin.ID, "approve", "fem_comp", "fem_comp", 2)
		case "pending_approval":
			if perfil.CategoriaID != "fem_base" {
				t.Errorf("categoria da reclassificação vencedora = %q, quer fem_base", perfil.CategoriaID)
			}
			if depois.Versao != 2 {
				t.Errorf("session_version da reclassificação vencedora = %d, quer 2", depois.Versao)
			}
			exigirUmaDecisaoAuditada(t, trilha, a.admin.ID, "reclassify", "fem_comp", "fem_base", 2)
		default:
			t.Fatalf("status inesperado depois da corrida mista: %q", depois.Status)
		}

		if vencedora.UsuarioID != a.recente.UsuarioID ||
			vencedora.Status != depois.Status ||
			vencedora.CategoriaID != perfil.CategoriaID ||
			vencedora.Revisao != depois.Revisao {
			t.Errorf("decisão vencedora = %+v, quer coerente com a conta %s em %s na revisão %d",
				vencedora, depois.Status, perfil.CategoriaID, depois.Revisao)
		}

		fila, _ := a.lerFila(t, caminhoDaFilaB02, admin)
		naFila := false
		for _, item := range fila.Cadastros {
			if item.UsuarioID == a.recente.UsuarioID {
				naFila = true
			}
		}
		if naFila != (depois.Status == "pending_approval") {
			t.Errorf("cadastro na fila = %v para status %q, quer %v", naFila, depois.Status, depois.Status == "pending_approval")
		}
	})
}

func TestReclassificacaoValidaCategoriaERevisao(t *testing.T) {
	a := novaFilaB02(t)
	cadastro := &ambienteDeCadastro{pool: a.pool}
	admin := a.entrar(t, "fila.admin@siena.invalid")
	antes := cadastro.conta(t, a.recente.UsuarioID)

	exigirErroDoCadastro(t, a.reclassificar(t, a.recente.UsuarioID, "juvenil", antes.Revisao, admin),
		http.StatusUnprocessableEntity, "invalid_category")
	exigirErroDoCadastro(t, a.reclassificar(t, a.recente.UsuarioID, "fem_base", 0, admin),
		http.StatusUnprocessableEntity, "invalid_data")
	exigirErroDoCadastro(t, a.aprovar(t, a.recente.UsuarioID, 0, admin),
		http.StatusUnprocessableEntity, "invalid_data")

	depois := cadastro.conta(t, a.recente.UsuarioID)
	if depois.Status != "pending_approval" || depois.Revisao != antes.Revisao || depois.Versao != antes.Versao {
		t.Errorf("conta depois dos valores inválidos = %s/revisão %d/versão %d, quer pending_approval/%d/%d",
			depois.Status, depois.Revisao, depois.Versao, antes.Revisao, antes.Versao)
	}
	if perfil := cadastro.perfil(t, a.recente.UsuarioID); perfil.CategoriaID != "fem_comp" {
		t.Errorf("categoria depois dos valores inválidos = %q, quer fem_comp preservada", perfil.CategoriaID)
	}
	if trilha := a.auditoria(t, a.recente.UsuarioID); len(trilha) != 0 {
		t.Errorf("valores inválidos deixaram trilha: %+v", trilha)
	}
}

func TestDecisoesExistemNoRoteadorReal(t *testing.T) {
	// A construção do roteador não consulta o banco; o 405 é decidido pelo mux
	// antes de qualquer middleware de sessão. Antes de 12.2 os caminhos são
	// desconhecidos e respondem 404, que é a falha esperada das decisões
	// ainda ausentes.
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	const usuarioID = "5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11"
	for _, caminho := range []string{
		caminhoDaAprovacao(usuarioID),
		caminhoDaReclassificacao(usuarioID),
	} {
		resp := buscar(t, servidor, caminho, nil)
		exigirStatus(t, resp, http.StatusMethodNotAllowed)
	}
}
