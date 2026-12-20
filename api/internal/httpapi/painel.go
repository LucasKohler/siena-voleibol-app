package httpapi

import (
	"errors"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
)

// caminhoDoPainelB01 é a leitura agregada do painel administrativo. O grupo
// /api/admin é protegido por ExigirAdmin (3.2), que revalida papel e status da
// conta a cada requisição.
const caminhoDoPainelB01 = "/api/admin/painel"

// consultarPainelB01 devolve as quatro categorias do catálogo na ordem
// publicada, inclusive as sem contas, com os atletas ativos, os cadastros
// pendentes e os comprovantes em análise de cada uma, além dos indicadores
// opcionais de presença média, valor em aberto e próximos compromissos. A
// identidade validada pelo ExigirAdmin acompanha a consulta, que relê a conta
// do admin na mesma visão das contagens: uma revogação concorrente responde
// 401 e a perda do papel ativo responde 403. O total do badge soma cadastros
// e comprovantes; a contagem do atalho de B02 continua sendo só
// pending_registrations.
func consultarPainelB01(servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoAdminDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if estado.Papel != "admin" || estado.Status != "active" {
			EscreverErro(w, http.StatusForbidden, "forbidden", "acesso restrito à administração")
			return
		}

		painel, err := servico.Painel(r.Context(), estado.UsuarioID, estado.VersaoDaSessao)
		switch {
		case errors.Is(err, cadastro.ErrSessaoDoAdminRevogada):
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		case errors.Is(err, cadastro.ErrAdminSemPermissao):
			EscreverErro(w, http.StatusForbidden, "forbidden", "acesso restrito à administração")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o painel administrativo")
			return
		}
		escreverJSON(w, http.StatusOK, painel)
	})
}
