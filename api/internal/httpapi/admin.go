package httpapi

import (
	"context"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

// chaveDoEstadoAdmin guarda o estado que o ExigirAdmin acabou de validar. O
// handler de uma decisão lê o mesmo estado para passar a versão da sessão à
// revalidação transacional, sem repetir a consulta ao banco no caminho feliz.
type chaveDoEstadoAdmin struct{}

// estadoAdminDoContexto devolve o estado administrativo validado pelo
// ExigirAdmin. A ausência indica que o handler foi montado fora da proteção
// esperada e não deve decidir nada.
func estadoAdminDoContexto(ctx context.Context) (autenticacao.Estado, bool) {
	estado, ok := ctx.Value(chaveDoEstadoAdmin{}).(autenticacao.Estado)
	return estado, ok
}

// ExigirAdmin protege os caminhos administrativos: só um admin ativo alcança o
// handler. A decisão reutiliza a consulta de sessão (Estado), que lê papel,
// status e versão da conta no banco a cada requisição; uma conta removida ou
// com a versão avançada por recusa, reclassificação ou troca de senha deixa de
// autorizar na hora. Sem sessão válida a resposta é 401 e, com sessão válida
// sem permissão, 403. As duas são privadas, como as demais respostas de
// identidade. O estado validado acompanha a requisição para as operações que
// precisam revalidá-lo dentro da própria transação (D2).
func ExigirAdmin(sessoes *autenticacao.Sessoes, proximo http.Handler) http.Handler {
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
		if estado.Papel != "admin" || estado.Status != "active" {
			EscreverErro(w, http.StatusForbidden, "forbidden", "acesso restrito à administração")
			return
		}

		ctx := context.WithValue(r.Context(), chaveDoEstadoAdmin{}, estado)
		proximo.ServeHTTP(w, r.WithContext(ctx))
	})
}
