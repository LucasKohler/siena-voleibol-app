package httpapi

import (
	"net/http"
	"strings"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
)

// caminhoDaFilaDeCadastros é a leitura de B02. O grupo /api/admin é protegido
// pela autorização de 3.2 (ExigirAdmin), que revalida papel e status da conta
// a cada requisição.
const caminhoDaFilaDeCadastros = "/api/admin/cadastros"

// listarFilaDeCadastros devolve a fila de pendências de B02. O recorte padrão é
// pending_approval e o mesmo valor pode ser pedido explicitamente; qualquer
// outro filtro é recusado com 422 em vez de devolver uma lista diferente da
// que o admin pediu. As decisões de revisão (aprovar, alterar categoria e
// recusar) são tratadas nos pares 12 e 13.
func listarFilaDeCadastros(servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		filtro := strings.TrimSpace(r.URL.Query().Get("status"))
		if filtro != "" && filtro != cadastro.FiltroDaFilaPendente {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_filter", "filtro de cadastros inválido")
			return
		}

		fila, err := servico.ListarPendentes(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a fila de cadastros")
			return
		}
		escreverJSON(w, http.StatusOK, fila)
	})
}
