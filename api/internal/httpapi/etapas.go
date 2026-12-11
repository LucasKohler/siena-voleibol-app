package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

// Caminhos das etapas expostos ao Next: B04 cria, lista, edita e cancela na
// categoria selecionada; A15/A17 leem e respondem na categoria da sessão.
const (
	caminhoDasEtapasDoAtleta = "/api/atleta/etapas"
	caminhoDasEtapasDoAdmin  = "/api/admin/etapas"
)

// escritaDeEtapaHTTP é o corpo fechado de POST/PATCH. Os instantes são
// RFC3339 convertidos pelo handler; a revisão só acompanha o PATCH.
type escritaDeEtapaHTTP struct {
	Categoria            string         `json:"categoria"`
	Liga                 string         `json:"liga"`
	Titulo               string         `json:"titulo"`
	Inicio               string         `json:"inicio"`
	Local                string         `json:"local"`
	PrazoDisponibilidade string         `json:"prazo_disponibilidade"`
	PrevisaoPublicacao   string         `json:"previsao_publicacao"`
	Vagas                map[string]int `json:"vagas"`
	Revisao              *int           `json:"revisao,omitempty"`
}

func (p escritaDeEtapaHTTP) paraEscrita() (ligas.Escrita, error) {
	inicio, err := time.Parse(time.RFC3339Nano, p.Inicio)
	if err != nil {
		return ligas.Escrita{}, ligas.ErrValidacao
	}
	prazo, err := time.Parse(time.RFC3339Nano, p.PrazoDisponibilidade)
	if err != nil {
		return ligas.Escrita{}, ligas.ErrValidacao
	}
	previsao, err := time.Parse(time.RFC3339Nano, p.PrevisaoPublicacao)
	if err != nil {
		return ligas.Escrita{}, ligas.ErrValidacao
	}
	return ligas.Escrita{
		Categoria:            p.Categoria,
		Liga:                 p.Liga,
		Titulo:               p.Titulo,
		Local:                p.Local,
		Inicio:               inicio.UTC(),
		PrazoDisponibilidade: prazo.UTC(),
		PrevisaoPublicacao:   previsao.UTC(),
		Vagas:                p.Vagas,
		Revisao:              p.Revisao,
	}, nil
}

// listarEtapasDoAdmin devolve {etapas:[]} da categoria selecionada, incluídas
// as canceladas. A query categoria é obrigatória e validada no catálogo.
func listarEtapasDoAdmin(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		categoria := strings.TrimSpace(r.URL.Query().Get("categoria"))
		if categoria == "" {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "categoria é obrigatória")
			return
		}

		lista, err := servico.ListarDoAdmin(r.Context(), usuarioID, versaoDaSessao, categoria)
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		escreverListaDeEtapas(w, http.StatusOK, lista)
	})
}

// criarEtapa grava a etapa aberta e as seis vagas atomicamente. A rota exige
// a origem do app e o admin ativo, revalidados no serviço.
func criarEtapa(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerEscritaDeEtapa(w, r, false)
		if !ok {
			return
		}

		etapa, err := servico.Criar(r.Context(), usuarioID, versaoDaSessao, pedido)
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		escreverJSON(w, http.StatusCreated, etapa)
	})
}

// consultarEtapaDoAdmin devolve a etapa pelo ID, sem depender da categoria
// selecionada no formulário.
func consultarEtapaDoAdmin(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		etapa, err := servico.DetalheDoAdmin(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, etapa)
	})
}

// editarEtapa substitui a etapa do ID do caminho com a revisão esperada. A
// categoria do corpo precisa ser a da etapa, sob pena de 404.
func editarEtapa(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerEscritaDeEtapa(w, r, true)
		if !ok {
			return
		}

		etapa, err := servico.Editar(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"), pedido)
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, etapa)
	})
}

// pedidoDeCancelamentoHTTP é o corpo fechado do cancelamento: a revisão
// vigente é obrigatória.
type pedidoDeCancelamentoHTTP struct {
	Revisao *int `json:"revisao"`
}

// cancelarEtapa preserva o histórico e devolve a etapa cancelada. A rota
// exige a origem do app e serializa no lock da mesma etapa.
func cancelarEtapa(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerCancelamentoDeEtapa(w, r)
		if !ok {
			return
		}

		etapa, err := servico.Cancelar(r.Context(), usuarioID, versaoDaSessao,
			r.PathValue("id"), *pedido.Revisao)
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, etapa)
	})
}

// listarEtapasDoAtleta devolve {etapas:[]} da categoria da ficha da sessão.
func listarEtapasDoAtleta(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		lista, err := servico.ListarDoAtleta(r.Context(), usuarioID, versaoDaSessao)
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		escreverListaDeEtapas(w, http.StatusOK, lista)
	})
}

// consultarEtapaDoAtleta devolve os campos da etapa no nível superior, a
// disponibilidade efetiva e a resposta somente do titular.
func consultarEtapaDoAtleta(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		detalhe, err := servico.DetalheDoAtleta(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, detalhe)
	})
}

// pedidoDeDisponibilidadeHTTP é o corpo fechado do PUT do atleta. Os ponteiros
// distinguem ausência de valor: disponivel false e revisão 0 são válidos e
// obrigatórios; o titular nunca vem do corpo.
type pedidoDeDisponibilidadeHTTP struct {
	Disponivel *bool `json:"disponivel"`
	Revisao    *int  `json:"revisao"`
}

// responderDisponibilidadeDaEtapa grava a resposta do titular com a revisão
// esperada. A rota é uma mutação do atleta ativo: exige a origem do app, a
// categoria vigente da ficha e a janela aberta, conferidos na transação.
func responderDisponibilidadeDaEtapa(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerPedidoDeDisponibilidade(w, r)
		if !ok {
			return
		}

		resposta, err := servico.ResponderDisponibilidade(r.Context(), usuarioID, versaoDaSessao,
			r.PathValue("id"), ligas.PedidoDeDisponibilidade{
				Disponivel: *pedido.Disponivel,
				Revisao:    pedido.Revisao,
			})
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, resposta)
	})
}

// lerEscritaDeEtapa decodifica o corpo fechado da criação ou da edição.
// Campo fora do contrato, corpo malformado, tipo errado, instante que não é
// RFC3339 ou excesso de tamanho respondem 400. O POST não leva revisão; o
// PATCH a exige.
func lerEscritaDeEtapa(w http.ResponseWriter, r *http.Request, edicao bool) (ligas.Escrita, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido escritaDeEtapaHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return ligas.Escrita{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return ligas.Escrita{}, false
	}
	if edicao && pedido.Revisao == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "revisão obrigatória")
		return ligas.Escrita{}, false
	}
	if !edicao && pedido.Revisao != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return ligas.Escrita{}, false
	}

	escrita, err := pedido.paraEscrita()
	if err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return ligas.Escrita{}, false
	}
	return escrita, true
}

// lerCancelamentoDeEtapa decodifica o corpo fechado do cancelamento. A
// revisão é obrigatória; ausência, campo fora do contrato, corpo malformado,
// tipo errado ou excesso de tamanho respondem 400.
func lerCancelamentoDeEtapa(w http.ResponseWriter, r *http.Request) (pedidoDeCancelamentoHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido pedidoDeCancelamentoHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDeCancelamentoHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDeCancelamentoHTTP{}, false
	}
	if pedido.Revisao == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "revisão obrigatória")
		return pedidoDeCancelamentoHTTP{}, false
	}
	return pedido, true
}

// lerPedidoDeDisponibilidade decodifica o corpo fechado da resposta do
// atleta. Disponivel e revisão são obrigatórios, inclusive false e zero;
// ausência, campo fora do contrato, corpo malformado, tipo errado ou excesso
// de tamanho respondem 400 antes de qualquer acesso ao banco.
func lerPedidoDeDisponibilidade(w http.ResponseWriter, r *http.Request) (pedidoDeDisponibilidadeHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido pedidoDeDisponibilidadeHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDeDisponibilidadeHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDeDisponibilidadeHTTP{}, false
	}
	if pedido.Disponivel == nil || pedido.Revisao == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "resposta inválida")
		return pedidoDeDisponibilidadeHTTP{}, false
	}
	return pedido, true
}

// listaDeEtapasResposta é o envelope {"etapas":[...]} das duas listas.
type listaDeEtapasResposta struct {
	Etapas []ligas.Etapa `json:"etapas"`
}

// escreverListaDeEtapas garante o envelope com lista não nula.
func escreverListaDeEtapas(w http.ResponseWriter, status int, etapas []ligas.Etapa) {
	if etapas == nil {
		etapas = make([]ligas.Etapa, 0)
	}
	escreverJSON(w, status, listaDeEtapasResposta{Etapas: etapas})
}

// falhaDeEtapa traduz os erros do domínio para o formato único da API.
func falhaDeEtapa(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ligas.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, ligas.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, ligas.ErrNaoEncontrado):
		EscreverErro(w, http.StatusNotFound, "not_found", "etapa não encontrada")
	case errors.Is(err, ligas.ErrCategoriaInvalida):
		EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
	case errors.Is(err, ligas.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "dados da etapa inválidos")
	case errors.Is(err, ligas.ErrConflitoRevisao):
		EscreverErro(w, http.StatusConflict, "conflict", "a etapa foi alterada por outra operação")
	case errors.Is(err, ligas.ErrPrazoEncerrado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "o prazo de disponibilidade encerrou")
	case errors.Is(err, ligas.ErrAlteracaoNaoPermitida):
		EscreverErro(w, http.StatusForbidden, "forbidden", "alteração não permitida neste estado")
	case errors.Is(err, ligas.ErrFichaAusente):
		EscreverErro(w, http.StatusInternalServerError, "internal", "ficha do atleta ausente")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "processar a etapa")
	}
}
