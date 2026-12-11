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
// opcional de cada recusa. O ?category_id opcional da fila pendente restringe
// o recorte à categoria declarada atual da ficha e precisa pertencer ao
// catálogo; sem o parâmetro a consulta legada continua devolvendo todos os
// pendentes. O parâmetro explicitamente vazio ou só com espaços é um filtro
// fornecido e inválido, não a ausência do filtro: responde 422 invalid_category
// para não devolver a fila inteira como se a categoria pedida não existisse. O
// filtro de categoria não se aplica à gestão de recusados, e qualquer outro
// status é recusado com 422. As decisões de revisão (aprovar, alterar
// categoria, recusar e liberar) ficam nos caminhos próprios.
func listarFilaDeCadastros(servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parametros := r.URL.Query()
		filtro := strings.TrimSpace(parametros.Get("status"))
		if filtro == "" {
			filtro = cadastro.FiltroDaFilaPendente
		}
		// A presença do parâmetro é distinta do valor: ?category_id= e
		// ?category_id=%20 são filtros fornecidos, enquanto a URL sem o
		// parâmetro usa a consulta legada de todos os pendentes.
		categoriaInformada := parametros.Has("category_id")
		categoriaID := strings.TrimSpace(parametros.Get("category_id"))

		var (
			fila cadastro.FilaDeCadastros
			err  error
		)
		switch filtro {
		case cadastro.FiltroDaFilaPendente:
			switch {
			case !categoriaInformada:
				fila, err = servico.ListarPendentes(r.Context())
			case categoriaID == "":
				EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
				return
			default:
				// A categoria é validada contra o catálogo antes da consulta:
				// um identificador desconhecido não pode virar a fila inteira.
				existe, erroDoCatalogo := servico.CategoriaExiste(r.Context(), categoriaID)
				if erroDoCatalogo != nil {
					EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a fila de cadastros")
					return
				}
				if !existe {
					EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
					return
				}
				fila, err = servico.ListarPendentesPorCategoria(r.Context(), categoriaID)
			}
		case cadastro.FiltroDaFilaRecusada:
			if categoriaInformada {
				EscreverErro(w, http.StatusUnprocessableEntity, "invalid_filter", "o filtro de categoria se aplica à fila pendente")
				return
			}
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
