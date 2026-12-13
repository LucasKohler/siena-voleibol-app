package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// Caminhos da revisão manual de comprovantes em B06 (D4/D5): a fila fica no
// namespace do PIX de B06 (/api/admin/financeiro/pix) e as decisões estendem
// o caminho da leitura de 2.8, identificando a cobrança e um envio dela.
const (
	caminhoDaFilaDeRevisao        = "/api/admin/financeiro/comprovantes"
	caminhoDaConfirmacaoDaRevisao = "/api/admin/cobrancas/{id}/comprovantes/{envio}/confirmar"
	caminhoDaRecusaDaRevisao      = "/api/admin/cobrancas/{id}/comprovantes/{envio}/recusar"
)

// listarFilaDaRevisao lista os envios pendentes da categoria pedida. É um
// GET privado sem Origin, como as demais leituras: a rota usa ExigirAdmin e
// o serviço revalida a cada pedido conta, versão da sessão e escopo
// financeiro da categoria. A categoria é obrigatória: ausente, vazia ou só
// com espaços é 400; fora do catálogo é 422 pelo validador do escopo.
func listarFilaDaRevisao(servico *financeiro.Servico) http.Handler {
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

		fila, err := servico.ListarFilaDaRevisao(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao, categoria)
		if err != nil {
			falhaDaRevisao(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, fila)
	})
}

// confirmarComprovante confirma o envio em análise: a cobrança passa a
// paid. A rota é uma mutação administrativa: exige a origem do app, a
// sessão e o admin ativo (ExigirAdmin), e o serviço revalida tudo dentro
// da transação que trava a cobrança e grava auditoria e transição juntas.
func confirmarComprovante(servico *financeiro.Servico) http.Handler {
	return decidirComprovante(servico, true)
}

// recusarComprovante recusa o envio em análise: a cobrança volta a open,
// apta a novo envio, com a auditoria da recusa preservada naquele envio.
func recusarComprovante(servico *financeiro.Servico) http.Handler {
	return decidirComprovante(servico, false)
}

// decidirComprovante é o handler comum das duas decisões. O corpo é o JSON
// fechado vazio {}: autoria jamais vem do cliente, então campo como
// revisado_por no corpo é 400 antes de qualquer gravação.
func decidirComprovante(servico *financeiro.Servico, confirmar bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoAdminDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		if !lerCorpoDaDecisao(w, r) {
			return
		}

		var (
			decisao financeiro.DecisaoDaRevisao
			err     error
		)
		if confirmar {
			decisao, err = servico.ConfirmarComprovante(r.Context(),
				estado.UsuarioID, estado.VersaoDaSessao, r.PathValue("id"), r.PathValue("envio"))
		} else {
			decisao, err = servico.RecusarComprovante(r.Context(),
				estado.UsuarioID, estado.VersaoDaSessao, r.PathValue("id"), r.PathValue("envio"))
		}
		if err != nil {
			falhaDaRevisao(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, decisao)
	})
}

// lerCorpoDaDecisao decodifica o corpo fechado vazio {} das decisões.
// Corpo vazio, malformado, que não é um objeto, com campo desconhecido ou
// com JSON extra depois do objeto responde 400 antes de qualquer
// gravação — em especial a tentativa de forjar revisado_por.
func lerCorpoDaDecisao(w http.ResponseWriter, r *http.Request) bool {
	corpo, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil || !bytes.HasPrefix(bytes.TrimSpace(corpo), []byte("{")) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return false
	}

	decodificador := json.NewDecoder(bytes.NewReader(corpo))
	decodificador.DisallowUnknownFields()

	if err := decodificador.Decode(&struct{}{}); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return false
	}
	return true
}

// falhaDaRevisao traduz os erros da fila e das decisões para o formato
// único da API. Nenhum erro carrega ids alheios, chave de objeto ou
// assinatura: o envelope é sempre o mesmo, sem vazamento.
func falhaDaRevisao(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, financeiro.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, financeiro.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, financeiro.ErrCategoriaInvalida):
		EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
	case errors.Is(err, financeiro.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "pedido de revisão inválido")
	case errors.Is(err, financeiro.ErrComprovanteNaoEncontrado):
		EscreverErro(w, http.StatusNotFound, "not_found", "comprovante não encontrado")
	case errors.Is(err, financeiro.ErrRevisaoConflito),
		errors.Is(err, financeiro.ErrComprovanteConflito):
		EscreverErro(w, http.StatusConflict, "conflict", "estado incompatível com a revisão")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "processar a revisão do comprovante")
	}
}
