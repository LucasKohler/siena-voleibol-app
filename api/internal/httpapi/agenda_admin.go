package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/agenda"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

// Caminhos da gestão de eventos de B08 expostos ao admin: listar, publicar,
// detalhar, editar e cancelar ocorrências do clube.
const (
	caminhoDosEventosDoAdminAgenda     = "/api/admin/agenda/eventos"
	caminhoDoEventoDoAdminAgenda       = caminhoDosEventosDoAdminAgenda + "/{id}"
	caminhoDoCancelamentoDoAdminAgenda = caminhoDoEventoDoAdminAgenda + "/cancelamento"
)

// escritaDeEventoDoAdminHTTP é o corpo fechado do POST de B08. Data e hora
// são civis em America/Sao_Paulo, convertidas pelo serviço; descricao e
// repetir_ate são opcionais.
type escritaDeEventoDoAdminHTTP struct {
	CategoriaID string `json:"category_id"`
	Tipo        string `json:"tipo"`
	Titulo      string `json:"titulo"`
	Data        string `json:"data"`
	Hora        string `json:"hora"`
	Local       string `json:"local"`
	Descricao   string `json:"descricao,omitempty"`
	RepetirAte  string `json:"repetir_ate,omitempty"`
}

func (p escritaDeEventoDoAdminHTTP) paraEscrita() agenda.Escrita {
	return agenda.Escrita{
		CategoriaID: p.CategoriaID,
		Tipo:        p.Tipo,
		Titulo:      p.Titulo,
		Data:        p.Data,
		Hora:        p.Hora,
		Local:       p.Local,
		Descricao:   p.Descricao,
		RepetirAte:  p.RepetirAte,
	}
}

// edicaoDeEventoDoAdminHTTP é o corpo fechado do PATCH de uma ocorrência:
// os campos editáveis e a revisão exibida no formulário, sem category_id e
// sem repetir_ate. Descricao vazia limpa o campo.
type edicaoDeEventoDoAdminHTTP struct {
	Tipo      string `json:"tipo"`
	Titulo    string `json:"titulo"`
	Data      string `json:"data"`
	Hora      string `json:"hora"`
	Local     string `json:"local"`
	Descricao string `json:"descricao"`
	Revisao   *int   `json:"revisao"`
}

func (p edicaoDeEventoDoAdminHTTP) paraEdicao() agenda.Edicao {
	return agenda.Edicao{
		Tipo:      p.Tipo,
		Titulo:    p.Titulo,
		Data:      p.Data,
		Hora:      p.Hora,
		Local:     p.Local,
		Descricao: p.Descricao,
		Revisao:   p.Revisao,
	}
}

// cancelamentoDeEventoDoAdminHTTP é o corpo fechado do cancelamento: a
// revisão vigente da ocorrência é obrigatória.
type cancelamentoDeEventoDoAdminHTTP struct {
	Revisao *int `json:"revisao"`
}

// listaDeEventosDoAdminResposta é o envelope {"eventos":[...]} da leitura e
// da publicação seriada.
type listaDeEventosDoAdminResposta struct {
	Eventos []agenda.Evento `json:"eventos"`
}

// listarEventosDoAdminAgenda devolve os eventos do recorte selecionado em
// B08. A query category_id é obrigatória (slug do catálogo ou "all",
// explícita) e validada no serviço contra o catálogo.
func listarEventosDoAdminAgenda(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		eventos, err := servico.ListarDoAdmin(r.Context(), usuarioID, versaoDaSessao,
			r.URL.Query().Get("category_id"))
		if err != nil {
			falhaDeAgendaDoAdmin(w, err)
			return
		}
		escreverListaDeEventosDoAdmin(w, http.StatusOK, eventos)
	})
}

// criarEventoDoAdminAgenda publica a ocorrência avulsa ou a série completa
// com a chave de idempotência do cabeçalho. A rota exige a origem do app e
// o admin ativo, revalidados na transação do serviço. Publicação nova
// responde 201; o reenvio idempotente devolve a série original com 200.
func criarEventoDoAdminAgenda(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerEscritaDeEventoDoAdmin(w, r)
		if !ok {
			return
		}

		eventos, repeticao, err := servico.Criar(r.Context(), usuarioID, versaoDaSessao,
			r.Header.Get("Idempotency-Key"), pedido.paraEscrita())
		if err != nil {
			falhaDeAgendaDoAdmin(w, err)
			return
		}
		status := http.StatusCreated
		if repeticao {
			status = http.StatusOK
		}
		escreverListaDeEventosDoAdmin(w, status, eventos)
	})
}

// consultarEventoDoAdminAgenda devolve a ocorrência pelo ID, vigente ou
// cancelada, sem depender da categoria selecionada no formulário.
func consultarEventoDoAdminAgenda(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		evento, err := servico.DetalheDoAdmin(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDeAgendaDoAdmin(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, evento)
	})
}

// editarEventoDoAdminAgenda substitui somente a ocorrência do ID do
// caminho com a revisão esperada. A audiência é preservada no serviço e a
// alteração efetiva avisa os atletas atingidos na mesma transação.
func editarEventoDoAdminAgenda(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerEdicaoDeEventoDoAdmin(w, r)
		if !ok {
			return
		}

		evento, err := servico.Editar(r.Context(), usuarioID, versaoDaSessao,
			r.PathValue("id"), pedido.paraEdicao())
		if err != nil {
			falhaDeAgendaDoAdmin(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, evento)
	})
}

// cancelarEventoDoAdminAgenda marca a ocorrência do ID do caminho como
// cancelada com a revisão vigente e devolve o objeto cancelado.
func cancelarEventoDoAdminAgenda(sessoes *autenticacao.Sessoes, servico *agenda.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerCancelamentoDeEventoDoAdmin(w, r)
		if !ok {
			return
		}

		evento, err := servico.Cancelar(r.Context(), usuarioID, versaoDaSessao,
			r.PathValue("id"), *pedido.Revisao)
		if err != nil {
			falhaDeAgendaDoAdmin(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, evento)
	})
}

// lerEscritaDeEventoDoAdmin decodifica o corpo fechado da publicação.
// Campo fora do contrato, corpo malformado, tipo errado ou excesso de
// tamanho respondem 400 antes de qualquer gravação.
func lerEscritaDeEventoDoAdmin(w http.ResponseWriter, r *http.Request) (escritaDeEventoDoAdminHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido escritaDeEventoDoAdminHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDeEventoDoAdminHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return escritaDeEventoDoAdminHTTP{}, false
	}
	return pedido, true
}

// lerEdicaoDeEventoDoAdmin decodifica o corpo fechado do PATCH. A revisão
// é obrigatória (ausente ou nula são 400); category_id e repetir_ate fora
// do contrato também respondem 400.
func lerEdicaoDeEventoDoAdmin(w http.ResponseWriter, r *http.Request) (edicaoDeEventoDoAdminHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido edicaoDeEventoDoAdminHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return edicaoDeEventoDoAdminHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return edicaoDeEventoDoAdminHTTP{}, false
	}
	if pedido.Revisao == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "revisão obrigatória")
		return edicaoDeEventoDoAdminHTTP{}, false
	}
	return pedido, true
}

// lerCancelamentoDeEventoDoAdmin decodifica o corpo fechado do
// cancelamento. A revisão é obrigatória; ausência, nulo, campo fora do
// contrato, corpo malformado, tipo errado ou excesso de tamanho respondem
// 400 antes de qualquer gravação.
func lerCancelamentoDeEventoDoAdmin(w http.ResponseWriter, r *http.Request) (cancelamentoDeEventoDoAdminHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido cancelamentoDeEventoDoAdminHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return cancelamentoDeEventoDoAdminHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return cancelamentoDeEventoDoAdminHTTP{}, false
	}
	if pedido.Revisao == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "revisão obrigatória")
		return cancelamentoDeEventoDoAdminHTTP{}, false
	}
	return pedido, true
}

// escreverListaDeEventosDoAdmin garante o envelope {eventos:[]} com lista
// não nula.
func escreverListaDeEventosDoAdmin(w http.ResponseWriter, status int, eventos []agenda.Evento) {
	if eventos == nil {
		eventos = make([]agenda.Evento, 0)
	}
	escreverJSON(w, status, listaDeEventosDoAdminResposta{Eventos: eventos})
}

// falhaDeAgendaDoAdmin traduz os erros do domínio para o formato único da
// API. Categoria inválida é 400, como fixa o contrato de B08.
func falhaDeAgendaDoAdmin(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, agenda.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, agenda.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, agenda.ErrNaoEncontrado):
		EscreverErro(w, http.StatusNotFound, "not_found", "evento não encontrado")
	case errors.Is(err, agenda.ErrCategoriaInvalida):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "categoria fora do catálogo")
	case errors.Is(err, agenda.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "dados do evento inválidos")
	case errors.Is(err, agenda.ErrConflitoRevisao):
		EscreverErro(w, http.StatusConflict, "conflict", "o evento foi alterado por outra operação")
	case errors.Is(err, agenda.ErrEventoCancelado):
		EscreverErro(w, http.StatusConflict, "conflict", "o evento já foi cancelado")
	case errors.Is(err, agenda.ErrConflitoIdempotencia):
		EscreverErro(w, http.StatusConflict, "conflict", "chave de idempotência reutilizada com outro conteúdo")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "processar o evento")
	}
}
