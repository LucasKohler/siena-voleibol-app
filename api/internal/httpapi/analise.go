package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
)

// caminhoDaEmAnalise é o resumo de A06 exibido ao atleta pendente.
const caminhoDaEmAnalise = "/api/cadastro/em-analise"

// ExigirAtletaAtivo protege as operações reservadas ao atleta ativo. É o
// middleware compartilhado das rotas funcionais futuras (Início, Agenda,
// Treino, Convocações e Cobranças), que não ficam disponíveis ao pendente nem
// aos demais papéis enquanto o cadastro não é aprovado. A decisão reutiliza a
// consulta de sessão (Estado), que lê papel, status e versão da conta no banco
// a cada requisição; sem sessão válida a resposta é 401 e, com sessão válida
// sem permissão, 403. As duas são privadas, como as demais respostas de
// identidade.
func ExigirAtletaAtivo(sessoes *autenticacao.Sessoes, proximo http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")

		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}
		if estado.Papel != "athlete" || estado.Status != "active" {
			EscreverErro(w, http.StatusForbidden, "forbidden", "operação reservada a atleta ativo")
			return
		}

		proximo.ServeHTTP(w, r)
	})
}

// consultarEmAnalise devolve o resumo da própria conta autenticada. A sessão
// precisa pertencer a um atleta; papel diferente recebe 403 e sessão ausente,
// expirada ou de versão obsoleta recebe 401. O status atual sai no corpo para
// A06 encaminhar quem já foi aprovado a /inicio. A ficha é lida vinculada à
// versão confirmada na autorização: uma revogação durante a leitura responde
// 401 em vez de devolver o perfil.
func consultarEmAnalise(sessoes *autenticacao.Sessoes, servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}
		if estado.Papel != "athlete" {
			EscreverErro(w, http.StatusForbidden, "forbidden", "resumo restrito ao atleta")
			return
		}

		resumo, err := servico.ResumirAnalise(r.Context(), estado.UsuarioID, estado.VersaoDaSessao)
		switch {
		case errors.Is(err, cadastro.ErrSessaoRevogada):
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		case errors.Is(err, cadastro.ErrPapelNaoAutorizado):
			EscreverErro(w, http.StatusForbidden, "forbidden", "resumo restrito ao atleta")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o resumo da análise")
			return
		}
		escreverJSON(w, http.StatusOK, resumo)
	})
}

// corrigirCategoriaPendente altera somente a categoria da ficha da própria
// solicitação. A versão da sessão confirmada na autorização é revalidada dentro
// da transação: revogação responde 401, papel diferente responde 403 e uma
// decisão administrativa que já encerrou a análise responde 409 sem sobrescrever
// a ficha. Categoria fora do catálogo responde 422.
func corrigirCategoriaPendente(sessoes *autenticacao.Sessoes, servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}
		if estado.Papel != "athlete" {
			EscreverErro(w, http.StatusForbidden, "forbidden", "correção restrita ao atleta")
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
		var pedido pedidoDeCategoria
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		resumo, err := servico.CorrigirCategoria(r.Context(), estado.UsuarioID, estado.VersaoDaSessao, pedido.CategoriaID)
		switch {
		case errors.Is(err, cadastro.ErrSessaoRevogada):
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		case errors.Is(err, cadastro.ErrPapelNaoAutorizado):
			EscreverErro(w, http.StatusForbidden, "forbidden", "correção restrita ao atleta")
			return
		case errors.Is(err, cadastro.ErrAnaliseEncerrada):
			EscreverErro(w, http.StatusConflict, "review_closed", "a análise do cadastro já foi encerrada")
			return
		case errors.Is(err, cadastro.ErrCategoriaInvalida):
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "corrigir a categoria do atleta")
			return
		}

		escreverJSON(w, http.StatusOK, resumo)
	})
}
