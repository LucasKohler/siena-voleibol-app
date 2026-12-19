package httpapi

import (
	"errors"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/agenda"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

// Caminhos da leitura da agenda do atleta: o calendário mensal unificado,
// os próximos itens do card da Home, o detalhe de um evento do clube e os
// aniversários do mês. A projeção anterior de etapas segue em
// caminhoDaAgendaDoAtleta, com o mesmo recorte de sessão.
const (
	caminhoDosItensDaAgendaDoAtleta        = "/api/atleta/agenda/itens"
	caminhoDosProximosDaAgendaDoAtleta     = "/api/atleta/agenda/proximos"
	caminhoDoEventoDaAgendaDoAtleta        = "/api/atleta/agenda/eventos/{id}"
	caminhoDosAniversariosDaAgendaDoAtleta = "/api/atleta/agenda/aniversarios"
)

// itensDoMesResposta é o envelope {"mes","itens"} de GET .../agenda/itens.
type itensDoMesResposta struct {
	Mes   string              `json:"mes"`
	Itens []agenda.ItemDaAgenda `json:"itens"`
}

// proximosDaAgendaResposta é o envelope {"itens"} de GET .../agenda/proximos.
type proximosDaAgendaResposta struct {
	Itens []agenda.ItemProximoDaAgenda `json:"itens"`
}

// listarItensDaAgendaDoAtleta devolve o calendário mensal unificado na
// categoria da própria sessão. Sem o parâmetro mes, o serviço usa o mês
// corrente do relógio da API em America/Sao_Paulo; mês malformado responde
// 400. Categoria enviada pelo cliente é ignorada: o recorte sai da ficha.
func listarItensDaAgendaDoAtleta(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		resultado, err := servico.ItensDoMes(r.Context(), usuarioID, versaoDaSessao,
			r.URL.Query().Get("mes"))
		if err != nil {
			falhaDeAgendaDoAtleta(w, err)
			return
		}
		itens := resultado.Itens
		if itens == nil {
			itens = make([]agenda.ItemDaAgenda, 0)
		}
		escreverJSON(w, http.StatusOK, itensDoMesResposta{Mes: resultado.Mes, Itens: itens})
	})
}

// listarProximosDaAgendaDoAtleta devolve até três atividades futuras no
// contrato do card Agenda da Home, no mesmo recorte da sessão.
func listarProximosDaAgendaDoAtleta(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		itens, err := servico.ProximosItens(r.Context(), usuarioID, versaoDaSessao)
		if err != nil {
			falhaDeAgendaDoAtleta(w, err)
			return
		}
		if itens == nil {
			itens = make([]agenda.ItemProximoDaAgenda, 0)
		}
		escreverJSON(w, http.StatusOK, proximosDaAgendaResposta{Itens: itens})
	})
}

// consultarEventoDaAgendaDoAtleta devolve o detalhe do evento vigente
// visível à sessão. Fora do recorte, cancelado, inexistente ou malformado
// responde o mesmo 404, sem revelar o evento alheio.
func consultarEventoDaAgendaDoAtleta(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		detalhe, err := servico.DetalheDoAtleta(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDeAgendaDoAtleta(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, detalhe)
	})
}

// listarAniversariosDaAgendaDoAtleta devolve o mês e o dia correntes em
// America/Sao_Paulo, os aniversariantes ativos do mês e do mês seguinte em
// todo o clube, com nome, dia, mês, categoria e posição principal, sem ano
// de nascimento nem contato.
func listarAniversariosDaAgendaDoAtleta(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		aniversarios, err := servico.Aniversarios(r.Context(), usuarioID, versaoDaSessao)
		if err != nil {
			falhaDeAgendaDoAtleta(w, err)
			return
		}
		if aniversarios.Aniversariantes == nil {
			aniversarios.Aniversariantes = make([]agenda.Aniversariante, 0)
		}
		if aniversarios.MesSeguinte == nil {
			aniversarios.MesSeguinte = make([]agenda.Aniversariante, 0)
		}
		escreverJSON(w, http.StatusOK, aniversarios)
	})
}

// falhaDeAgendaDoAtleta traduz os erros do domínio para o formato único
// da API. A falha de qualquer fonte necessária responde 500 sem lista
// parcial: o erro chega aqui antes de qualquer escrita da resposta.
func falhaDeAgendaDoAtleta(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, agenda.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, agenda.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação reservada a atleta ativo")
	case errors.Is(err, agenda.ErrNaoEncontrado):
		EscreverErro(w, http.StatusNotFound, "not_found", "evento não encontrado")
	case errors.Is(err, agenda.ErrCategoriaInvalida):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "categoria fora do catálogo")
	case errors.Is(err, agenda.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "pedido inválido")
	case errors.Is(err, agenda.ErrFichaAusente):
		EscreverErro(w, http.StatusInternalServerError, "internal", "ficha do atleta ausente")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "processar a agenda")
	}
}
