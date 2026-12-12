package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// Caminhos do PIX global do clube (D2): a edição e o pré-preenchimento são do
// admin no B06; a consulta de A12 é do titular ativo. O código é o mesmo nos
// dois lados — um só para todas as cobranças aptas.
const (
	caminhoDoPixDoAdmin  = "/api/admin/financeiro/pix"
	caminhoDoPixDoAtleta = "/api/atleta/financeiro/pix"
)

// escritaDePixHTTP é o corpo fechado do PUT do B06. O ponteiro distingue o
// código ausente/null (inválido) da string presente, que o serviço apara e
// valida (vazia, só com espaços ou com espaço de controle interno é inválida;
// espaços simples internos dos campos 59/60 são preservados).
type escritaDePixHTTP struct {
	CodigoPix *string `json:"codigo_pix"`
}

// consultarPixDoClube responde a configuração global atual: o admin lê no
// B06 para pré-preencher a edição e o atleta lê em A12 para o QR Code e a
// cópia. As guardas são das rotas (ExigirAdmin e ExigirAtletaAtivo); antes da
// primeira edição os três campos vêm null.
func consultarPixDoClube(servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pix, err := servico.ConsultarPix(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o PIX do clube")
			return
		}
		escreverJSON(w, http.StatusOK, pix)
	})
}

// editarPixDoClube salva o código global do clube. A rota é uma mutação
// administrativa: exige a origem do app, a sessão e o admin ativo
// (ExigirAdmin), e o serviço revalida conta, versão de sessão e escopo
// global na própria transação antes de gravar código, autor e horário.
func editarPixDoClube(servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoAdminDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerEscritaDePix(w, r)
		if !ok {
			return
		}

		pix, err := servico.SalvarPix(r.Context(), estado.UsuarioID, estado.VersaoDaSessao, *pedido.CodigoPix)
		if err != nil {
			falhaDoPix(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, pix)
	})
}

// lerEscritaDePix decodifica o corpo fechado do B06. Campo fora do contrato,
// corpo malformado, tipo errado, codigo_pix ausente/null ou excesso de
// tamanho respondem 400 antes de qualquer gravação; a validação do conteúdo
// (espaços nas pontas aparados, espaços simples internos preservados e
// espaços de controle internos rejeitados) é do serviço.
func lerEscritaDePix(w http.ResponseWriter, r *http.Request) (escritaDePixHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 256<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido escritaDePixHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDePixHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDePixHTTP{}, false
	}
	if pedido.CodigoPix == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDePixHTTP{}, false
	}
	return pedido, true
}

// falhaDoPix traduz os erros da edição para o formato único da API.
func falhaDoPix(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, financeiro.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, financeiro.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, financeiro.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "código PIX inválido")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "processar o código PIX")
	}
}
