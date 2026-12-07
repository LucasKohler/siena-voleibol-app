package cadastro

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// FiltroDaFilaPendente é o recorte padrão de B02: somente solicitações de
// atleta que ainda aguardam a decisão administrativa. Estados finais
// (active e rejected) nunca entram na fila.
const FiltroDaFilaPendente = StatusPendente

// CadastroDaFila é uma pendência como B02 a apresenta ao admin: os dados da
// ficha revisada, a categoria declarada e a revisão que a decisão precisa
// confirmar.
type CadastroDaFila struct {
	UsuarioID         string    `json:"user_id"`
	Nome              string    `json:"name"`
	Nascimento        string    `json:"birth_date"`
	PosicaoPrincipal  string    `json:"primary_position"`
	PosicaoSecundaria *string   `json:"secondary_position"`
	NumeroDaCamisa    *int      `json:"jersey_number"`
	CategoriaID       string    `json:"category_id"`
	CategoriaNome     string    `json:"category_name"`
	Status            string    `json:"status"`
	Revisao           int       `json:"revision"`
	EnviadoEm         time.Time `json:"submitted_at"`
}

// FilaDeCadastros é o corpo de GET /api/admin/cadastros.
type FilaDeCadastros struct {
	Filtro    string           `json:"filter"`
	Total     int              `json:"total"`
	Cadastros []CadastroDaFila `json:"registrations"`
}

// ListarPendentes lê a fila de B02 na ordem da análise: a solicitação mais
// antiga primeiro, com o ID como desempate estável. A consulta parte das
// contas de atleta em pending_approval e junta a ficha e a categoria
// declarada; nenhum estado final e nenhuma conta administrativa é devolvida.
func (s *Servico) ListarPendentes(ctx context.Context) (FilaDeCadastros, error) {
	linhas, err := s.pool.Query(ctx, `
SELECT u.id::text,
       p.name,
       to_char(p.birth_date, 'YYYY-MM-DD'),
       p.primary_position,
       p.secondary_position,
       p.jersey_number,
       p.category_id,
       c.name,
       u.status,
       u.revision,
       u.created_at
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
WHERE u.role = 'athlete' AND u.status = $1
ORDER BY u.created_at ASC, u.id ASC`, FiltroDaFilaPendente)
	if err != nil {
		return FilaDeCadastros{}, fmt.Errorf("consultar a fila de cadastros: %w", err)
	}
	defer linhas.Close()

	fila := FilaDeCadastros{
		Filtro:    FiltroDaFilaPendente,
		Cadastros: make([]CadastroDaFila, 0),
	}
	for linhas.Next() {
		var (
			cadastro       CadastroDaFila
			secundaria     sql.NullString
			numeroDaCamisa sql.NullInt32
		)
		if err := linhas.Scan(
			&cadastro.UsuarioID,
			&cadastro.Nome,
			&cadastro.Nascimento,
			&cadastro.PosicaoPrincipal,
			&secundaria,
			&numeroDaCamisa,
			&cadastro.CategoriaID,
			&cadastro.CategoriaNome,
			&cadastro.Status,
			&cadastro.Revisao,
			&cadastro.EnviadoEm,
		); err != nil {
			return FilaDeCadastros{}, fmt.Errorf("ler o cadastro da fila: %w", err)
		}
		if secundaria.Valid {
			valor := secundaria.String
			cadastro.PosicaoSecundaria = &valor
		}
		if numeroDaCamisa.Valid {
			valor := int(numeroDaCamisa.Int32)
			cadastro.NumeroDaCamisa = &valor
		}
		fila.Cadastros = append(fila.Cadastros, cadastro)
	}
	if err := linhas.Err(); err != nil {
		return FilaDeCadastros{}, fmt.Errorf("ler a fila de cadastros: %w", err)
	}

	fila.Total = len(fila.Cadastros)
	return fila, nil
}
