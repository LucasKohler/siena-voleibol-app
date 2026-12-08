package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/treinos"
)

// Caminhos dos treinos expostos ao Next: a Home lê o próximo treino, A13 lista
// e detalha a categoria do atleta e B03 cria, edita e acompanha a categoria
// selecionada.
const (
	caminhoDoProximoTreino    = "/api/atleta/treinos/proximo"
	caminhoDosTreinosDoAtleta = "/api/atleta/treinos"
	caminhoDosTreinosDoAdmin  = "/api/admin/treinos"
)

// escritaDeTreinoHTTP é o corpo civil de B03. Data e horários são convertidos
// em America/Sao_Paulo pelo serviço; o campo revisao só é lido no PATCH.
type escritaDeTreinoHTTP struct {
	Categoria   string `json:"categoria"`
	Titulo      string `json:"titulo"`
	Data        string `json:"data"`
	HoraInicio  string `json:"hora_inicio"`
	HoraFim     string `json:"hora_fim,omitempty"`
	Local       string `json:"local"`
	Observacoes string `json:"observacoes,omitempty"`
	RepetirAte  string `json:"repetir_ate,omitempty"`
	Revisao     *int   `json:"revisao,omitempty"`
}

func (p escritaDeTreinoHTTP) paraEscrita() treinos.Escrita {
	return treinos.Escrita{
		Categoria:   p.Categoria,
		Titulo:      p.Titulo,
		Data:        p.Data,
		HoraInicio:  p.HoraInicio,
		HoraFim:     p.HoraFim,
		Local:       p.Local,
		Observacoes: p.Observacoes,
		RepetirAte:  p.RepetirAte,
		Revisao:     p.Revisao,
	}
}

// consultarProximoTreino devolve o objeto direto da Home ou null. A rota usa
// ExigirAtletaAtivo e a categoria sai da ficha da sessão.
func consultarProximoTreino(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		proximo, err := servico.Proximo(r.Context(), usuarioID, versaoDaSessao)
		if err != nil {
			falhaDeTreino(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, proximo)
	})
}

// listarTreinosDoAtleta devolve {treinos:[]} no recorte civil de/ate da semana
// exibida em A13.
func listarTreinosDoAtleta(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		consulta := r.URL.Query()
		lista, err := servico.ListarDoAtleta(r.Context(), usuarioID, versaoDaSessao,
			consulta.Get("de"), consulta.Get("ate"))
		if err != nil {
			falhaDeTreino(w, err)
			return
		}
		escreverListaDeTreinos(w, http.StatusOK, lista)
	})
}

// respostaDeTreinoHTTP é o corpo de PUT /api/atleta/treinos/{id}/resposta: o
// mesmo objeto da resposta no detalhe. O titular nunca vem do corpo.
type respostaDeTreinoHTTP struct {
	Estado     string `json:"estado"`
	Revisao    *int   `json:"revisao"`
	Motivo     string `json:"motivo,omitempty"`
	Observacao string `json:"observacao,omitempty"`
}

func (p respostaDeTreinoHTTP) paraPedido() treinos.PedidoDeResposta {
	return treinos.PedidoDeResposta{
		Estado:     p.Estado,
		Revisao:    p.Revisao,
		Motivo:     p.Motivo,
		Observacao: p.Observacao,
	}
}

// consultarTreinoDoAtleta devolve a sessão, o prazo, a distribuição e os
// confirmados, sempre recortados pela categoria da própria ficha.
func consultarTreinoDoAtleta(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		detalhe, err := servico.DetalheDoAtleta(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDeTreino(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, detalhe)
	})
}

// responderTreino grava a resposta do titular com a revisão esperada. A rota
// é uma mutação do atleta ativo: exige a origem do app, a categoria vigente da
// ficha e o prazo aberto, conferidos novamente na transação do serviço.
func responderTreino(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerRespostaDeTreino(w, r)
		if !ok {
			return
		}

		resposta, err := servico.Responder(r.Context(), usuarioID, versaoDaSessao,
			r.PathValue("id"), pedido.paraPedido())
		if err != nil {
			falhaDeTreino(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, resposta)
	})
}

// listarTreinosDoAdmin devolve as sessões da categoria selecionada em B03. A
// query categoria é obrigatória e validada contra o catálogo.
func listarTreinosDoAdmin(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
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
			falhaDeTreino(w, err)
			return
		}
		escreverListaDeTreinos(w, http.StatusOK, lista)
	})
}

// consultarTreinoDoAdmin devolve o acompanhamento completo da sessão pelo ID,
// sem depender da categoria selecionada no formulário.
func consultarTreinoDoAdmin(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		detalhe, err := servico.DetalheDoAdmin(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDeTreino(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, detalhe)
	})
}

// criarTreino grava a sessão avulsa ou a série semanal. A rota exige origem do
// app, admin ativo e a chave no cabeçalho Idempotency-Key.
func criarTreino(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerEscritaDeTreino(w, r)
		if !ok {
			return
		}

		lista, err := servico.Criar(r.Context(), usuarioID, versaoDaSessao,
			r.Header.Get("Idempotency-Key"), pedido.paraEscrita())
		if err != nil {
			falhaDeTreino(w, err)
			return
		}
		escreverListaDeTreinos(w, http.StatusCreated, lista.Treinos)
	})
}

// editarTreino substitui somente a sessão do ID do caminho. A categoria
// selecionada acompanha o corpo e a revisão esperada protege a concorrência.
func editarTreino(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerEscritaDeTreino(w, r)
		if !ok {
			return
		}

		sessao, err := servico.Editar(r.Context(), usuarioID, versaoDaSessao,
			r.PathValue("id"), pedido.paraEscrita())
		if err != nil {
			falhaDeTreino(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, sessao)
	})
}

// lerEscritaDeTreino decodifica a lista fechada de B03. Campo fora do contrato,
// corpo malformado, tipo errado ou excesso de tamanho respondem 400.
func lerEscritaDeTreino(w http.ResponseWriter, r *http.Request) (escritaDeTreinoHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido escritaDeTreinoHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDeTreinoHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDeTreinoHTTP{}, false
	}
	return pedido, true
}

// lerRespostaDeTreino decodifica o corpo fechado da resposta do atleta. A
// revisão esperada é obrigatória, inclusive zero; ausente, null, campo fora do
// contrato, corpo malformado, tipo errado ou excesso de tamanho respondem 400
// antes de qualquer acesso ao banco.
func lerRespostaDeTreino(w http.ResponseWriter, r *http.Request) (respostaDeTreinoHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido respostaDeTreinoHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return respostaDeTreinoHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return respostaDeTreinoHTTP{}, false
	}
	if pedido.Revisao == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "revisão obrigatória")
		return respostaDeTreinoHTTP{}, false
	}
	return pedido, true
}

// escreverListaDeTreinos garante o envelope {treinos:[]} com lista não nula.
func escreverListaDeTreinos(w http.ResponseWriter, status int, sessoes []treinos.Sessao) {
	if sessoes == nil {
		sessoes = make([]treinos.Sessao, 0)
	}
	escreverJSON(w, status, treinos.ListaDeTreinos{Treinos: sessoes})
}

// caminhoDoLembreteManual é o disparo único de push de B03. O ID do treino vem
// do caminho e a categoria selecionada do corpo.
const caminhoDoLembreteManual = caminhoDosTreinosDoAdmin + "/{id}/lembrete"

// pedidoDeLembreteManual é o corpo fechado do disparo. O recorte do treino é
// reconferido no servidor; nenhum destinatário vem do cliente.
type pedidoDeLembreteManual struct {
	Categoria string `json:"categoria"`
}

// respostaDoLembreteManual informa quantos atletas tiveram envio programado,
// não quantos aparelhos. A aceitação do provedor acontece depois, no dreno.
type respostaDoLembreteManual struct {
	Agendados int `json:"agendados"`
}

// enviarLembreteManual consome a vaga manual do treino e agenda o push dos
// pendentes elegíveis. A rota é uma mutação administrativa: exige a origem do
// app, a sessão e o admin ativo, e o serviço revalida tudo na transação.
func enviarLembreteManual(sessoes *autenticacao.Sessoes, servico *treinos.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerLembreteManual(w, r)
		if !ok {
			return
		}

		agendados, err := servico.AgendarLembreteManual(r.Context(), usuarioID, versaoDaSessao,
			r.PathValue("id"), pedido.Categoria)
		if err != nil {
			falhaDoLembreteManual(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, respostaDoLembreteManual{Agendados: agendados})
	})
}

// lerLembreteManual decodifica a lista fechada do disparo. Corpo malformado,
// campo fora do contrato, ausência de categoria ou excesso de tamanho respondem
// 400 antes de qualquer acesso ao banco.
func lerLembreteManual(w http.ResponseWriter, r *http.Request) (pedidoDeLembreteManual, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido pedidoDeLembreteManual
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDeLembreteManual{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDeLembreteManual{}, false
	}
	pedido.Categoria = strings.TrimSpace(pedido.Categoria)
	if pedido.Categoria == "" {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "categoria é obrigatória")
		return pedidoDeLembreteManual{}, false
	}
	return pedido, true
}

// falhaDoLembreteManual traduz os erros exclusivos da vaga manual antes de
// reutilizar o envelope dos demais treinos. O prazo encerrado aqui é conflito
// do disparo, não a resposta do atleta em A13.
func falhaDoLembreteManual(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, treinos.ErrLembreteJaUsado):
		EscreverErro(w, http.StatusConflict, "reminder_already_used", "o lembrete manual deste treino já foi usado")
	case errors.Is(err, treinos.ErrSemDestinatarios):
		EscreverErro(w, http.StatusUnprocessableEntity, "no_eligible_recipients", "nenhum atleta pendente tem push elegível")
	case errors.Is(err, treinos.ErrPrazoEncerrado):
		EscreverErro(w, http.StatusConflict, "response_deadline_closed", "o prazo de resposta deste treino encerrou")
	default:
		falhaDeTreino(w, err)
	}
}

// falhaDeTreino traduz os erros do domínio para o formato único da API.
func falhaDeTreino(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, treinos.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, treinos.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, treinos.ErrNaoEncontrado):
		EscreverErro(w, http.StatusNotFound, "not_found", "treino não encontrado")
	case errors.Is(err, treinos.ErrCategoriaInvalida):
		EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
	case errors.Is(err, treinos.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "dados do treino inválidos")
	case errors.Is(err, treinos.ErrConflitoRevisao):
		EscreverErro(w, http.StatusConflict, "conflict", "o treino foi alterado por outra operação")
	case errors.Is(err, treinos.ErrConflitoIdempotencia):
		EscreverErro(w, http.StatusConflict, "conflict", "chave de idempotência reutilizada com outro conteúdo")
	case errors.Is(err, treinos.ErrPrazoEncerrado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "o prazo para responder a este treino encerrou")
	case errors.Is(err, treinos.ErrFichaAusente):
		EscreverErro(w, http.StatusInternalServerError, "internal", "ficha do atleta ausente")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "processar o treino")
	}
}
