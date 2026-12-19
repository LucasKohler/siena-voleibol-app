package httpapi

import (
	"errors"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/clube"
)

// Caminhos do diretório do Clube (D3). A leitura é privada e reservada ao
// atleta ativo; o tipo separa as projeções de atleta e comissão e o destino de
// WhatsApp é o único caminho que resolve o contato, sempre por ação explícita.
const (
	caminhoDosMembrosDoClube  = "/api/atleta/clube/membros"
	caminhoDoMembroDoClube   = caminhoDosMembrosDoClube + "/{tipo}/{id}"
	caminhoDoWhatsappDoClube = caminhoDosMembrosDoClube + "/atleta/{id}/whatsapp"
)

// respostaDoMembro é o corpo de A19: o objeto do membro varia com o tipo, mas
// o envelope é o mesmo.
type respostaDoMembro struct {
	Membro any `json:"member"`
}

// listarMembrosDoClube devolve o elenco ativo e a comissão da categoria
// aprovada na ficha da sessão com os dados institucionais do clube. A
// categoria enviada pelo cliente na URL é ignorada; seções vazias chegam
// como []. As fichas incluem indicadores opcionais sem expor nascimento
// completo nem contato.
func listarMembrosDoClube(sessoes *autenticacao.Sessoes, consulta *clube.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		lista, err := consulta.MembrosDaCategoria(r.Context(), usuarioID, versaoDaSessao)
		if falhaDoClube(w, err) {
			return
		}
		escreverJSON(w, http.StatusOK, lista)
	})
}

// consultarMembroDoClube devolve a ficha de A19 conforme o tipo do membro:
// atleta ou comissão. Tipo inválido e membro fora do recorte respondem o mesmo
// 404, sem revelar a existência fora da categoria da sessão.
func consultarMembroDoClube(sessoes *autenticacao.Sessoes, consulta *clube.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		membroID := r.PathValue("id")
		switch r.PathValue("tipo") {
		case "atleta":
			ficha, err := consulta.FichaDoAtleta(r.Context(), usuarioID, versaoDaSessao, membroID)
			if falhaDoClube(w, err) {
				return
			}
			escreverJSON(w, http.StatusOK, respostaDoMembro{Membro: ficha})
		case "comissao":
			ficha, err := consulta.FichaDaComissao(r.Context(), usuarioID, versaoDaSessao, membroID)
			if falhaDoClube(w, err) {
				return
			}
			escreverJSON(w, http.StatusOK, respostaDoMembro{Membro: ficha})
		default:
			escreverMembroNaoEncontrado(w)
		}
	})
}

// redirecionarWhatsappDoClube é o único destino do botão de A19. Ele relê a
// sessão, a categoria, o status do membro e o contato da ficha a cada acesso,
// responde sem cache e sem referenciador e só então entrega os dígitos ao
// wa.me. O app não abre a conversa nem envia mensagem por conta própria.
func redirecionarWhatsappDoClube(sessoes *autenticacao.Sessoes, consulta *clube.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		digitos, err := consulta.ContatoWhatsapp(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if falhaDoClube(w, err) {
			return
		}

		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Location", "https://wa.me/"+digitos)
		w.WriteHeader(http.StatusFound)
	})
}

// falhaDoClube responde os erros da consulta do Clube e informa se a resposta
// já foi escrita. A revogação responde 401, o papel sem permissão 403, o membro
// fora do recorte o 404 uniforme e a falha de persistência 500 sem dados.
func falhaDoClube(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, clube.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, clube.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação reservada a atleta ativo")
	case errors.Is(err, clube.ErrMembroNaoEncontrado):
		escreverMembroNaoEncontrado(w)
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o Clube")
	}
	return true
}

// escreverMembroNaoEncontrado é o 404 uniforme do diretório: o mesmo corpo para
// membro inexistente, de outra categoria, pendente, recusado, de tipo inválido
// e para o contato ausente no destino de WhatsApp.
func escreverMembroNaoEncontrado(w http.ResponseWriter) {
	EscreverErro(w, http.StatusNotFound, "not_found", "membro não encontrado")
}
