package cadastro

import (
	"context"
	"fmt"
)

// Categoria é uma linha do catálogo persistido de A05.
type Categoria struct {
	ID    string `json:"id"`
	Nome  string `json:"name"`
	Naipe string `json:"gender"`
	Nivel string `json:"level"`
	Ordem int    `json:"sort_order"`
}

// CategoriaExiste informa se o identificador pertence ao catálogo persistido.
// A fila de B02 valida o filtro opcional por aqui, antes de consultar os
// pendentes, para responder 422 em vez de devolver uma lista diferente da
// pedida.
func (s *Servico) CategoriaExiste(ctx context.Context, categoriaID string) (bool, error) {
	var existe bool
	if err := s.pool.QueryRow(ctx, `
SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, categoriaID).Scan(&existe); err != nil {
		return false, fmt.Errorf("consultar a categoria do filtro: %w", err)
	}
	return existe, nil
}

// ListarCategorias lê o catálogo real na ordem exibida por A05. A tela nunca
// mantém uma lista fixa: a combinação de nível e naipe vira o id desta tabela.
func (s *Servico) ListarCategorias(ctx context.Context) ([]Categoria, error) {
	linhas, err := s.pool.Query(ctx, `
SELECT id, name, gender, level, sort_order
FROM categories
ORDER BY sort_order`)
	if err != nil {
		return nil, fmt.Errorf("consultar as categorias do cadastro: %w", err)
	}
	defer linhas.Close()

	categorias := make([]Categoria, 0)
	for linhas.Next() {
		var categoria Categoria
		if err := linhas.Scan(&categoria.ID, &categoria.Nome, &categoria.Naipe, &categoria.Nivel, &categoria.Ordem); err != nil {
			return nil, fmt.Errorf("ler a categoria do cadastro: %w", err)
		}
		categorias = append(categorias, categoria)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("ler as categorias do cadastro: %w", err)
	}
	return categorias, nil
}
