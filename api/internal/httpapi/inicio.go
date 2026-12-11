package httpapi

import (
	"errors"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/perfil"
)

// caminhoDoInicio é a Home da categoria aprovada, apresentada em A07/A08.
const caminhoDoInicio = "/api/atleta/inicio"

// consultarInicio devolve a identidade de apresentação e a categoria da
// própria sessão. A rota é protegida por ExigirAtletaAtivo; a consulta
// revalida papel, status e versão de sessão e lê a categoria da ficha, então
// categoria enviada pelo cliente na URL ou no corpo é ignorada. Sem sessão
// válida a resposta é 401, conta sem permissão de atleta ativo é 403 e conta
// atleta ativa sem ficha falha fechada com 500, sem devolver nome ou categoria.
func consultarInicio(sessoes *autenticacao.Sessoes, consulta *perfil.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		resumo, err := consulta.ResumoDaHome(r.Context(), usuarioID, versaoDaSessao)
		switch {
		case errors.Is(err, perfil.ErrSessaoRevogada):
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		case errors.Is(err, perfil.ErrPapelNaoAutorizado):
			EscreverErro(w, http.StatusForbidden, "forbidden", "operação reservada a atleta ativo")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o resumo da Home")
			return
		}

		escreverJSON(w, http.StatusOK, resumo)
	})
}
