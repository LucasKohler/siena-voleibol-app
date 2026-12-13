package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// caminhoDasCobrancasDoAdmin é a publicação de B07: o admin ativo, dentro do
// escopo financeiro da categoria do corpo, cria um lote atômico de cobranças.
const caminhoDasCobrancasDoAdmin = "/api/admin/cobrancas"

// atletaIDsHTTP distingue os três estados do campo atleta_ids no JSON: o
// campo ausente (presente=false: categoria inteira), o null explícito
// (nulo=true: inválido, nunca categoria inteira) e a lista presente, vazia
// inclusive. Um *[]string não faria essa distinção, porque o null do JSON
// zera o ponteiro igual à ausência.
type atletaIDsHTTP struct {
	presente bool
	nulo     bool
	ids      []string
}

func (t *atletaIDsHTTP) UnmarshalJSON(data []byte) error {
	*t = atletaIDsHTTP{}
	if string(data) == "null" {
		t.presente = true
		t.nulo = true
		return nil
	}
	var lista []string
	if err := json.Unmarshal(data, &lista); err != nil {
		return err
	}
	t.presente = true
	t.ids = lista
	return nil
}

// escritaDeCobrancaHTTP é o corpo fechado de B07. O valor viaja sempre em
// centavos (valor_centavos inteiro).
type escritaDeCobrancaHTTP struct {
	Categoria     string        `json:"categoria"`
	Titulo        string        `json:"titulo"`
	ValorCentavos int64         `json:"valor_centavos"`
	Vencimento    string        `json:"vencimento"`
	AtletaIDs     atletaIDsHTTP `json:"atleta_ids,omitempty"`
}

func (p escritaDeCobrancaHTTP) paraEscrita() financeiro.Escrita {
	escrita := financeiro.Escrita{
		Categoria:     p.Categoria,
		Titulo:        p.Titulo,
		ValorCentavos: p.ValorCentavos,
		Vencimento:    p.Vencimento,
		AtletaIDsNulo: p.AtletaIDs.nulo,
	}
	if p.AtletaIDs.presente && !p.AtletaIDs.nulo {
		ids := p.AtletaIDs.ids
		escrita.AtletaIDs = &ids
	}
	return escrita
}

// criarCobranca publica o lote de B07. A rota é uma mutação administrativa:
// exige a origem do app, a sessão e o admin ativo (ExigirAdmin), e o serviço
// revalida conta, versão e escopo financeiro da categoria na transação. O
// Web Push de nova cobrança sai depois do commit, dentro do serviço; a
// resposta 201 só afirma a persistência, nunca a entrega do push.
func criarCobranca(sessoes *autenticacao.Sessoes, servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerEscritaDeCobranca(w, r)
		if !ok {
			return
		}

		cobrancas, err := servico.Criar(r.Context(), usuarioID, versaoDaSessao, pedido.paraEscrita())
		if err != nil {
			falhaDeCobranca(w, err)
			return
		}
		escreverJSON(w, http.StatusCreated, financeiro.ListaDeCobrancas{Cobrancas: cobrancas})
	})
}

// lerEscritaDeCobranca decodifica o corpo fechado de B07. Campo fora do
// contrato, corpo malformado, tipo errado (inclusive valor fracionário em
// reais) ou excesso de tamanho respondem 400 antes de qualquer gravação.
func lerEscritaDeCobranca(w http.ResponseWriter, r *http.Request) (escritaDeCobrancaHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 256<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido escritaDeCobrancaHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDeCobrancaHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDeCobrancaHTTP{}, false
	}
	return pedido, true
}

// falhaDeCobranca traduz os erros do lote para o formato único da API.
func falhaDeCobranca(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, financeiro.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, financeiro.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, financeiro.ErrCategoriaInvalida):
		EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
	case errors.Is(err, financeiro.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "dados da cobrança inválidos")
	case errors.Is(err, financeiro.ErrDadosInvalidos):
		EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "seleção de atletas inválida")
	case errors.Is(err, financeiro.ErrSemDestinatarios):
		EscreverErro(w, http.StatusUnprocessableEntity, "no_eligible_recipients", "nenhum atleta ativo elegível na categoria")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "processar a cobrança")
	}
}
