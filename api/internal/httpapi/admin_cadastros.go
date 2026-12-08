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

// listarFilaDeCadastros devolve a fila de B02. O recorte padrão é
// pending_approval; ?status=pending_approval devolve o mesmo conjunto e
// ?status=rejected abre a área de gestão de contas recusadas, com o motivo
// opcional de cada recusa. Qualquer outro filtro é recusado com 422 em vez de
// devolver uma lista diferente da que o admin pediu. As decisões de revisão
// (aprovar, alterar categoria, recusar e liberar) ficam nos caminhos próprios.
func listarFilaDeCadastros(servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		filtro := strings.TrimSpace(r.URL.Query().Get("status"))
		if filtro == "" {
			filtro = cadastro.FiltroDaFilaPendente
		}

		var (
			fila cadastro.FilaDeCadastros
			err  error
		)
		switch filtro {
		case cadastro.FiltroDaFilaPendente:
			fila, err = servico.ListarPendentes(r.Context())
		case cadastro.FiltroDaFilaRecusada:
			fila, err = servico.ListarRecusados(r.Context())
		default:
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_filter", "filtro de cadastros inválido")
			return
		}
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a fila de cadastros")
			return
		}
		escreverJSON(w, http.StatusOK, fila)
	})
}
