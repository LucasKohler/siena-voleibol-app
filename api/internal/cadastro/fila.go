package cadastro

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// Filtros de B02. A fila padrão só apresenta pendências; a área de gestão de
// contas recusadas usa o mesmo caminho de leitura com o recorte "rejected".
const (
	FiltroDaFilaPendente = StatusPendente
	FiltroDaFilaRecusada = StatusRecusado
)

// CadastroDaFila é uma solicitação como B02 a apresenta ao admin: os dados da
// ficha revisada, a categoria declarada e a revisão que a decisão precisa
// confirmar. A área de contas recusadas acrescenta o motivo gravado na recusa,
// nulo quando o admin não informou justificativa.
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
	MotivoDaRecusa    *string   `json:"rejection_reason"`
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
	return s.listarPorStatus(ctx, FiltroDaFilaPendente)
}

// ListarPendentesPorCategoria é a fila de B02 recortada pela categoria
// declarada atual da ficha, usada pelo atalho de B01. A categoria é validada
// pela camada que conhece o catálogo antes da consulta; os demais critérios e a
// ordem são os mesmos de ListarPendentes, então a união dos quatro recortes é
// exatamente a fila sem filtro.
func (s *Servico) ListarPendentesPorCategoria(ctx context.Context, categoriaID string) (FilaDeCadastros, error) {
	return s.listarFila(ctx, FiltroDaFilaPendente, categoriaID)
}

// ListarRecusados lê a área de gestão de contas recusadas: as contas de atleta
// em "rejected", da mais antiga para a mais recente, com o motivo opcional
// gravado pela decisão. Contas ativas, pendentes e administrativas ficam fora.
func (s *Servico) ListarRecusados(ctx context.Context) (FilaDeCadastros, error) {
	return s.listarPorStatus(ctx, FiltroDaFilaRecusada)
}

// listarPorStatus concentra a leitura de B02: o filtro é sempre um estado de
// atleta, e a ordem é a da análise (mais antiga primeiro, ID como desempate).
func (s *Servico) listarPorStatus(ctx context.Context, filtro string) (FilaDeCadastros, error) {
	return s.listarFila(ctx, filtro, "")
}

// listarFila concentra a consulta de B02. A categoria é opcional: vazia devolve
// todo o estado pedido, e um identificador do catálogo restringe a categoria
// declarada atual da ficha. A condição é parametrizada e o filtro vazio não
// depende de o banco ter categorias.
func (s *Servico) listarFila(ctx context.Context, filtro, categoriaID string) (FilaDeCadastros, error) {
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
       u.rejection_reason,
       u.created_at
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
WHERE u.role = 'athlete' AND u.status = $1
  AND ($2::text = '' OR p.category_id = $2::text)
ORDER BY u.created_at ASC, u.id ASC`, filtro, categoriaID)
	if err != nil {
		return FilaDeCadastros{}, fmt.Errorf("consultar a fila de cadastros: %w", err)
	}
	defer linhas.Close()

	fila := FilaDeCadastros{
		Filtro:    filtro,
		Cadastros: make([]CadastroDaFila, 0),
	}
	for linhas.Next() {
		var (
			cadastro       CadastroDaFila
			secundaria     sql.NullString
			numeroDaCamisa sql.NullInt32
			motivo         sql.NullString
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
			&motivo,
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
		if motivo.Valid {
			valor := motivo.String
			cadastro.MotivoDaRecusa = &valor
		}
		fila.Cadastros = append(fila.Cadastros, cadastro)
	}
	if err := linhas.Err(); err != nil {
		return FilaDeCadastros{}, fmt.Errorf("ler a fila de cadastros: %w", err)
	}

	fila.Total = len(fila.Cadastros)
	return fila, nil
}
