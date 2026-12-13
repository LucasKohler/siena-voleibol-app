package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// caminhoDoCancelamentoAdmin é o cancelamento auditável de B07: estende
// o namespace do admin das cobranças identificando a cobrança pelo id.
// É mutação: origem do app, sessão e admin ativo na montagem, com o
// serviço revalidando tudo na transação que trava a cobrança.
const caminhoDoCancelamentoAdmin = "/api/admin/cobrancas/{id}/cancelar"

// cancelarCobranca cancela a cobrança do caminho com o {"motivo"} do
// corpo fechado. A autoria jamais vem do cliente: campo estranho ao
// corpo (inclusive forjar cancelado_por ou tentar editar valor ou
// vencimento) é 400 antes de qualquer gravação, e o motivo ausente ou
// null é 400 no mesmo corte; o motivo em branco chega ao serviço, que o
// responde também 400 como ErrValidacao antes da transação.
func cancelarCobranca(servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoAdminDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		motivo, ok := lerMotivoDoCancelamento(w, r)
		if !ok {
			return
		}

		cancelamento, err := servico.CancelarCobranca(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao, r.PathValue("id"), motivo)
		if err != nil {
			falhaDoCancelamento(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, cancelamento)
	})
}

// escritaDoCancelamentoHTTP é o corpo fechado do cancelamento: só o
// motivo. O ponteiro distingue o campo ausente ou null (inválidos) da
// string presente, inclusive a vazia, que o serviço aparada e recusa
// como ErrValidacao.
type escritaDoCancelamentoHTTP struct {
	Motivo *string `json:"motivo"`
}

// lerMotivoDoCancelamento decodifica o corpo fechado: um objeto só, sem
// campo desconhecido e sem JSON extra depois dele. Corpo vazio,
// malformado, que não é um objeto com o motivo como string, ou campo
// estranho respondem 400 antes de qualquer gravação.
func lerMotivoDoCancelamento(w http.ResponseWriter, r *http.Request) (string, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido escritaDoCancelamentoHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return "", false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return "", false
	}
	if pedido.Motivo == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "motivo é obrigatório")
		return "", false
	}
	return *pedido.Motivo, true
}

// falhaDoCancelamento traduz os erros do cancelamento para o formato
// único da API, no mesmo mapeamento da revisão: 401 sessão revogada,
// 403 papel ou escopo financeiro, 400 motivo inválido, 404 cobrança
// inexistente ou malformada e 409 estado incompatível. Nenhum erro
// carrega ids alheios, motivo ou autoria da tentativa negada.
func falhaDoCancelamento(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, financeiro.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, financeiro.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, financeiro.ErrCategoriaInvalida):
		EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
	case errors.Is(err, financeiro.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "motivo do cancelamento inválido")
	case errors.Is(err, financeiro.ErrCobrancaNaoEncontrada):
		EscreverErro(w, http.StatusNotFound, "not_found", "cobrança não encontrada")
	case errors.Is(err, financeiro.ErrCancelamentoConflito):
		EscreverErro(w, http.StatusConflict, "conflict", "estado incompatível com o cancelamento")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "cancelar a cobrança")
	}
}
