package cadastro

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// LinhaDoPainel é uma das quatro categorias de B01 com as contagens de D6.
// AtletasAtivos conta as contas de atleta ativas, CadastrosPendentes conta as
// pendências de análise da categoria declarada atual da ficha e
// ComprovantesPendentes conta, uma vez por cobrança, as cobranças da própria
// categoria em receipt_under_review. TotalPendente é a soma das duas
// pendências e alimenta o badge; o atalho de B02 usa só CadastrosPendentes.
type LinhaDoPainel struct {
	CategoriaID           string `json:"category_id"`
	Nome                  string `json:"name"`
	AtletasAtivos         int    `json:"active_athletes"`
	CadastrosPendentes    int    `json:"pending_registrations"`
	ComprovantesPendentes int    `json:"pending_receipts"`
	TotalPendente         int    `json:"pending_total"`
}

// PainelDoAdmin é o corpo de GET /api/admin/painel.
type PainelDoAdmin struct {
	Categorias []LinhaDoPainel `json:"categories"`
}

// leitorDaVisaoDoPainel é o subconjunto comum entre o pool e a transação de
// leitura, para a autorização do admin e a projeção das quatro linhas rodarem
// na mesma visão do banco.
type leitorDaVisaoDoPainel interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Painel lê as quatro categorias do catálogo na ordem publicada, inclusive as
// sem contas, e conta as contas de atleta pela categoria declarada atual da
// ficha (athlete_profiles). Contas coach/admin, contas de atleta sem ficha e
// contas recusadas não entram em nenhuma contagem. A autorização do admin
// ativo e as contagens são lidas na mesma transação repetível e somente
// leitura: uma desativação ou decisão concorrente não combina a autorização
// com um estado posterior, e as quatro linhas vêm do mesmo instantâneo.
func (s *Servico) Painel(ctx context.Context, adminID string, versaoDaSessao int) (PainelDoAdmin, error) {
	adminID = strings.TrimSpace(adminID)
	if adminID == "" || versaoDaSessao <= 0 {
		return PainelDoAdmin{}, ErrSessaoDoAdminRevogada
	}
	// O identificador vem da sessão validada, mas é conferido antes de qualquer
	// cast SQL: um valor malformado não pode virar erro 500.
	var adminUUID pgtype.UUID
	if err := adminUUID.Scan(adminID); err != nil || !adminUUID.Valid {
		return PainelDoAdmin{}, ErrSessaoDoAdminRevogada
	}

	transacao, err := s.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return PainelDoAdmin{}, fmt.Errorf("abrir a visão de leitura do painel: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := exigirAdminDaLeitura(ctx, transacao, adminUUID, versaoDaSessao); err != nil {
		return PainelDoAdmin{}, err
	}
	return lerLinhasDoPainel(ctx, transacao)
}

// exigirAdminDaLeitura revalida papel, status e versão da sessão do admin na
// mesma visão das contagens. A conta removida ou com a versão avançada responde
// 401; a conta existente que deixou de ser admin ativo responde 403.
func exigirAdminDaLeitura(ctx context.Context, leitor leitorDaVisaoDoPainel, adminUUID pgtype.UUID, versaoDaSessao int) error {
	var (
		papel       string
		status      string
		versaoAtual int
	)
	err := leitor.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid`, adminUUID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoDoAdminRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar o admin do painel: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoDoAdminRevogada
	}
	if papel != "admin" || status != "active" {
		return ErrAdminSemPermissao
	}
	return nil
}

// lerLinhasDoPainel projeta o catálogo inteiro e agrega as três contagens em
// subconsultas separadas antes do join, para nenhuma linha se multiplicar. As
// categorias sem contas continuam presentes com zeros. Os comprovantes contam
// uma vez por cobrança em receipt_under_review da categoria (os envios já
// revisados de um reenvio não contam de novo); o total do badge soma cadastros
// e comprovantes, sem alterar a contagem do atalho de B02.
func lerLinhasDoPainel(ctx context.Context, leitor leitorDaVisaoDoPainel) (PainelDoAdmin, error) {
	linhas, err := leitor.Query(ctx, `
WITH ativos AS (
    SELECT p.category_id, count(*)::int AS total
    FROM users u
    JOIN athlete_profiles p ON p.user_id = u.id
    WHERE u.role = 'athlete' AND u.status = 'active'
    GROUP BY p.category_id
), pendentes AS (
    SELECT p.category_id, count(*)::int AS total
    FROM users u
    JOIN athlete_profiles p ON p.user_id = u.id
    WHERE u.role = 'athlete' AND u.status = 'pending_approval'
    GROUP BY p.category_id
), comprovantes AS (
    SELECT category_id, count(*)::int AS total
    FROM charges
    WHERE status = 'receipt_under_review'
    GROUP BY category_id
)
SELECT c.id,
       c.name,
       COALESCE(ativos.total, 0),
       COALESCE(pendentes.total, 0),
       COALESCE(comprovantes.total, 0)
FROM categories c
LEFT JOIN ativos ON ativos.category_id = c.id
LEFT JOIN pendentes ON pendentes.category_id = c.id
LEFT JOIN comprovantes ON comprovantes.category_id = c.id
ORDER BY c.sort_order`)
	if err != nil {
		return PainelDoAdmin{}, fmt.Errorf("consultar o painel administrativo: %w", err)
	}
	defer linhas.Close()

	painel := PainelDoAdmin{Categorias: make([]LinhaDoPainel, 0, 4)}
	for linhas.Next() {
		var linha LinhaDoPainel
		if err := linhas.Scan(
			&linha.CategoriaID,
			&linha.Nome,
			&linha.AtletasAtivos,
			&linha.CadastrosPendentes,
			&linha.ComprovantesPendentes,
		); err != nil {
			return PainelDoAdmin{}, fmt.Errorf("ler a linha do painel administrativo: %w", err)
		}
		linha.TotalPendente = linha.CadastrosPendentes + linha.ComprovantesPendentes
		painel.Categorias = append(painel.Categorias, linha)
	}
	if err := linhas.Err(); err != nil {
		return PainelDoAdmin{}, fmt.Errorf("ler o painel administrativo: %w", err)
	}
	return painel, nil
}
