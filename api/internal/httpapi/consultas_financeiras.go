package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// Caminhos das consultas financeiras de leitura (B07/A11/A12): a seleção
// de destinatários fica no namespace administrativo das cobranças e as
// consultas do atleta espelham a lista e o detalhe das suas cobranças.
// São GETs privados sem Origin, como as demais leituras: a sessão e a
// guarda de papel são aplicadas na montagem e a conta, a versão e o
// escopo/posse são revalidados a cada pedido no serviço.
const (
	caminhoDasCobrancasFinanceirasDoAdmin      = "/api/admin/financeiro/cobrancas"
	caminhoDosDestinatariosDasCobrancasDoAdmin = "/api/admin/cobrancas/destinatarios"
	caminhoDasCobrancasConsultadasDoAtleta     = "/api/atleta/cobrancas"
	caminhoDaCobrancaConsultadaDoAtleta        = caminhoDasCobrancasConsultadasDoAtleta + "/{id}"
)

// listarDestinatariosDasCobrancas devolve somente os atletas ativos da
// categoria pedida, para o seletor de B07. A categoria é obrigatória:
// ausente, vazia ou só com espaços é 400 antes de qualquer SQL; fora do
// catálogo é 422 pelo validador do escopo, que confere o catálogo antes
// do escopo financeiro, como na fila de B06.
func listarDestinatariosDasCobrancas(servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoAdminDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		categoria := r.URL.Query().Get("categoria")
		if strings.TrimSpace(categoria) == "" {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "categoria é obrigatória")
			return
		}

		envelope, err := servico.ListarDestinatarios(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao, categoria)
		if err != nil {
			falhaDasConsultasFinanceiras(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, envelope)
	})
}

// listarCobrancasFinanceirasDoAdmin espelha a listagem administrativa
// por categoria com o resumo mensal opcional. É um GET privado sem
// Origin, montado em /api/admin/financeiro/cobrancas para o B06
// consumir o resumo_mensal e as cobranças da categoria selecionada.
func listarCobrancasFinanceirasDoAdmin(servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoAdminDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		categoria := r.URL.Query().Get("categoria")
		if strings.TrimSpace(categoria) == "" {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "categoria é obrigatória")
			return
		}

		envelope, err := servico.ListarCobrancasDoAdmin(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao, categoria)
		if err != nil {
			falhaDasConsultasFinanceiras(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, envelope)
	})
}

// listarCobrancasDoAtleta lista somente as cobranças do titular da
// sessão, em qualquer estado persistido. A rota usa ExigirAtletaAtivo; o
// serviço revalida conta ativa e versão da sessão a cada pedido e o
// recorte sai sempre do athlete_id da sessão, nunca do pedido.
func listarCobrancasDoAtleta(sessoes *autenticacao.Sessoes, servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		envelope, err := servico.ListarCobrancasDoAtleta(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao)
		if err != nil {
			falhaDasConsultasFinanceiras(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, envelope)
	})
}

// consultarCobrancaDoAtleta devolve a própria cobrança com o histórico
// de envios somente em metadados de leitura. Id inexistente, malformado
// ou de outro titular recebe o mesmo 404 uniforme — a posse alheia nunca
// vaza nem se distingue da inexistência. O arquivo em si continua na
// rota de acesso assinado, separada desta leitura.
func consultarCobrancaDoAtleta(sessoes *autenticacao.Sessoes, servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		detalhe, err := servico.ConsultarCobrancaDoAtleta(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDasConsultasFinanceiras(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, detalhe)
	})
}

// falhaDasConsultasFinanceiras traduz os erros das consultas para o
// formato único da API. O 404 de A12 sai sempre pela mesma chamada, com
// o mesmo código e a mesma mensagem, para inexistente, malformado e
// cobrança de outro titular. Nenhum erro carrega chave de objeto, URL
// assinada ou revisor: o envelope é sempre o mesmo, sem vazamento.
func falhaDasConsultasFinanceiras(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, financeiro.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, financeiro.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, financeiro.ErrCategoriaInvalida):
		EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
	case errors.Is(err, financeiro.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "pedido de consulta inválido")
	case errors.Is(err, financeiro.ErrCobrancaNaoEncontrada):
		EscreverErro(w, http.StatusNotFound, "not_found", "cobrança não encontrada")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "processar a consulta financeira")
	}
}
