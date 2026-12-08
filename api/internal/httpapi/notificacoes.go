package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

// Caminhos da central A21. A leitura devolve a própria caixa da sessão e as
// duas mutações confirmam a origem do app antes de tocar no read_at.
const (
	caminhoDaCaixa     = "/api/notificacoes"
	caminhoDoAvisoLido = caminhoDaCaixa + "/{id}/ler"
	caminhoDaLerAte    = caminhoDaCaixa + "/ler-ate"
)

// pedidoDeLeituraEmLote recebe o aviso próprio que limita a marcação.
type pedidoDeLeituraEmLote struct {
	ID string `json:"id"`
}

// respostaDaContagem é o corpo das duas mutações de leitura.
type respostaDaContagem struct {
	NaoLidas int `json:"unread_count"`
}

// autorizarCaixa revalida papel, status e versão da sessão antes de qualquer
// parâmetro do pedido. Só atleta ou admin ativos atravessam; a sessão ausente ou
// revogada responde 401 e as demais negações de papel respondem 403 sem tocar na
// sessão. A revogação usa o Estado, que encerra somente esta sessão e deixa o
// SCS expirar o cookie como no logout.
func autorizarCaixa(w http.ResponseWriter, r *http.Request, sessoes *autenticacao.Sessoes) (autenticacao.Estado, bool) {
	estado, autenticado, err := sessoes.Estado(r.Context())
	if err != nil {
		EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
		return autenticacao.Estado{}, false
	}
	if !autenticado {
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
		return autenticacao.Estado{}, false
	}
	if (estado.Papel != "athlete" && estado.Papel != "admin") || estado.Status != "active" {
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação reservada a atleta ou admin ativo")
		return autenticacao.Estado{}, false
	}
	return estado, true
}

// listarNotificacoes devolve a página da caixa do atleta ou do admin ativos.
// A categoria enviada pelo cliente não entra na consulta: o recorte do atleta
// vem da ficha da sessão e o admin lê a própria caixa pessoal. A autorização
// decide papel, status e versão antes do limit e do cursor; a consulta ainda
// revalida o escopo na mesma visão da página. Sem sessão válida responde 401;
// papel ou status sem acesso responde 403, inclusive com entrada inválida.
func listarNotificacoes(sessoes *autenticacao.Sessoes, consulta *notificacoes.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autorizado := autorizarCaixa(w, r, sessoes)
		if !autorizado {
			return
		}

		limite := notificacoes.LimitePadrao
		if valor := r.URL.Query().Get("limit"); valor != "" {
			numero, err := strconv.Atoi(valor)
			if err != nil || numero < 1 || numero > notificacoes.LimiteMaximo {
				EscreverErro(w, http.StatusBadRequest, "invalid_request", "limite da página inválido")
				return
			}
			limite = numero
		}

		caixa, err := consulta.Listar(r.Context(), estado.UsuarioID, estado.VersaoDaSessao, limite, r.URL.Query().Get("cursor"))
		if falhaDaCaixa(w, r, sessoes, err) {
			return
		}
		escreverJSON(w, http.StatusOK, caixa)
	})
}

// marcarAvisoLido grava a primeira leitura de um aviso próprio. Aviso de outra
// conta, de categoria anterior ou inexistente responde 404 sem alterar nada.
// A autorização da sessão vem antes do identificador do caminho.
func marcarAvisoLido(sessoes *autenticacao.Sessoes, consulta *notificacoes.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autorizado := autorizarCaixa(w, r, sessoes)
		if !autorizado {
			return
		}

		naoLidas, err := consulta.MarcarLida(r.Context(), estado.UsuarioID, estado.VersaoDaSessao, r.PathValue("id"))
		if falhaDaCaixa(w, r, sessoes, err) {
			return
		}
		escreverJSON(w, http.StatusOK, respostaDaContagem{NaoLidas: naoLidas})
	})
}

// marcarCaixaAteLido marca o conjunto até o aviso mais recente da listagem
// carregada. Avisos posteriores ao limite continuam não lidos e a contagem é
// recalculada no escopo inteiro. A autorização da sessão vem antes do corpo.
func marcarCaixaAteLido(sessoes *autenticacao.Sessoes, consulta *notificacoes.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autorizado := autorizarCaixa(w, r, sessoes)
		if !autorizado {
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
		var pedido pedidoDeLeituraEmLote
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}
		if pedido.ID == "" {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "aviso limite ausente")
			return
		}

		naoLidas, err := consulta.MarcarAte(r.Context(), estado.UsuarioID, estado.VersaoDaSessao, pedido.ID)
		if falhaDaCaixa(w, r, sessoes, err) {
			return
		}
		escreverJSON(w, http.StatusOK, respostaDaContagem{NaoLidas: naoLidas})
	})
}

// falhaDaCaixa responde os erros da caixa e informa se a resposta já foi
// escrita. A revogação responde 401 e encerra a sessão atual, inclusive quando
// a revalidação concorrente a descobre depois da autorização do handler; o SCS
// então expira o cookie como no logout. O papel sem acesso 403, o aviso fora do
// escopo o 404 uniforme e a falha de persistência 500 sem dados.
func falhaDaCaixa(w http.ResponseWriter, r *http.Request, sessoes *autenticacao.Sessoes, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, notificacoes.ErrSessaoRevogada):
		_ = sessoes.Encerrar(r.Context())
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, notificacoes.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação reservada a atleta ou admin ativo")
	case errors.Is(err, notificacoes.ErrAvisoNaoEncontrado):
		EscreverErro(w, http.StatusNotFound, "not_found", "aviso não encontrado")
	case errors.Is(err, notificacoes.ErrCursorInvalido):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "cursor inválido")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a caixa de notificações")
	}
	return true
}
