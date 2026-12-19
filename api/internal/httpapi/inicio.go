package httpapi

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/perfil"
)

// caminhoDoInicio é a Home da categoria aprovada, apresentada em A07/A08.
const caminhoDoInicio = "/api/atleta/inicio"

// respostaDoInicio é o corpo de GET /api/atleta/inicio: o resumo de perfil
// (athlete, category e charges) acrescido da frequência percentual opcional
// do atleta nos treinos encerrados da categoria aprovada.
type respostaDoInicio struct {
	perfil.ResumoDaHome
	FrequenciaTreinosPercentual *int `json:"frequencia_treinos_percentual"`
}

// consultarFrequenciaDeTreinos calcula o percentual inteiro de presenças
// confirmadas (status going) do atleta nos treinos já encerrados da sua
// categoria e realizados depois que a conta entrou no clube (users.created_at),
// para não penalizar quem chegou depois das sessões antigas. Sem treinos
// elegíveis não há denominador e o resultado é nil, sem divisão por zero;
// com treinos encerrados e nenhuma confirmação o resultado é 0.
func consultarFrequenciaDeTreinos(ctx context.Context, pool *pgxpool.Pool, usuarioID, categoriaID string) (*int, error) {
	var frequencia sql.NullInt32
	err := pool.QueryRow(ctx, `
SELECT CASE
         WHEN count(*) = 0 THEN NULL
         ELSE round(100.0 * count(*) FILTER (WHERE a.status = 'going') / count(*))::int
       END
FROM users u
JOIN training_sessions t
  ON t.category_id = $1
 AND COALESCE(t.ends_at, t.starts_at) < now()
 AND COALESCE(t.ends_at, t.starts_at) >= u.created_at
LEFT JOIN training_attendance a
       ON a.training_id = t.id
      AND a.athlete_id = u.id
WHERE u.id = $2::uuid`, categoriaID, usuarioID).Scan(&frequencia)
	if err != nil {
		return nil, fmt.Errorf("consultar a frequência de treinos: %w", err)
	}
	if !frequencia.Valid {
		return nil, nil
	}
	valor := int(frequencia.Int32)
	return &valor, nil
}

// consultarInicio devolve a identidade de apresentação, a categoria da
// própria sessão e o resumo financeiro do titular na categoria aprovada
// (charges.open/overdue, sempre presentes inclusive zerados), além da
// frequência percentual opcional nos treinos encerrados da categoria. A rota é
// protegida por ExigirAtletaAtivo; a consulta revalida papel, status e versão
// de sessão e lê a categoria da ficha no mesmo instantâneo, então categoria
// enviada pelo cliente na URL ou no corpo é ignorada. Sem sessão válida a
// resposta é 401, conta sem permissão de atleta ativo é 403 e conta atleta
// ativa sem ficha falha fechada com 500, sem devolver nome, categoria ou
// bloco financeiro.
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

		frequencia, err := consultarFrequenciaDeTreinos(r.Context(), sessoes.Pool(), usuarioID, resumo.Categoria.ID)
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o resumo da Home")
			return
		}

		escreverJSON(w, http.StatusOK, respostaDoInicio{
			ResumoDaHome:                resumo,
			FrequenciaTreinosPercentual: frequencia,
		})
	})
}
