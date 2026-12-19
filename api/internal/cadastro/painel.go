package cadastro

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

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

// ProximoCompromisso é um dos até três próximos itens da agenda de uma
// categoria exibidos no painel: treino, evento do clube ou etapa de liga.
// CategoriaID identifica a categoria do item; eventos de audiência geral
// usam "all", como no DTO da agenda.
type ProximoCompromisso struct {
	Tipo        string    `json:"tipo"`
	Titulo      string    `json:"titulo"`
	Inicio      time.Time `json:"inicio"`
	Local       string    `json:"local,omitempty"`
	CategoriaID string    `json:"categoria_id"`
}

// PainelDoAdmin é o corpo de GET /api/admin/painel: as quatro linhas de
// categorias e os indicadores opcionais do clube (presença média, valor
// em aberto e próximos compromissos).
type PainelDoAdmin struct {
	Categorias              []LinhaDoPainel      `json:"categories"`
	PresencaMediaPercentual *int                 `json:"presenca_media_percentual"`
	ValorEmAbertoCentavos   int64                `json:"valor_em_aberto_centavos"`
	ProximosCompromissos    []ProximoCompromisso `json:"proximos_compromissos"`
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
	return lerLinhasDoPainel(ctx, transacao, adminUUID)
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
func lerLinhasDoPainel(ctx context.Context, leitor leitorDaVisaoDoPainel, adminUUID pgtype.UUID) (PainelDoAdmin, error) {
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

	presenca, err := consultarPresencaMediaDoPainel(ctx, leitor)
	if err != nil {
		return PainelDoAdmin{}, err
	}
	painel.PresencaMediaPercentual = presenca

	// O valor em aberto respeita o escopo financeiro do admin, com a mesma
	// semântica de financeiro: NULL (todas as categorias), '{}' (nenhuma) ou a
	// lista das categorias autorizadas. A conta é a mesma já revalidada na
	// visão repetível da leitura. LEAST evita o estouro do cast bigint em
	// somas extremas.
	if err := leitor.QueryRow(ctx, `
SELECT LEAST(COALESCE(sum(c.amount_cents), 0), 9223372036854775807)::bigint
FROM charges c
JOIN users admin ON admin.id = $1::uuid
WHERE c.status IN ('open', 'overdue')
  AND (admin.finance_category_ids IS NULL
       OR c.category_id = ANY(admin.finance_category_ids))`, adminUUID).Scan(&painel.ValorEmAbertoCentavos); err != nil {
		return PainelDoAdmin{}, fmt.Errorf("somar o valor em aberto do painel: %w", err)
	}

	compromissos, err := consultarProximosCompromissosDoPainel(ctx, leitor)
	if err != nil {
		return PainelDoAdmin{}, err
	}
	painel.ProximosCompromissos = compromissos
	return painel, nil
}

// consultarPresencaMediaDoPainel calcula o percentual inteiro de presenças
// confirmadas sobre o total esperado (atletas ativos da categoria de cada
// treino) nos treinos já encerrados e realizados depois que cada atleta
// entrou no clube, para não penalizar quem chegou depois da sessão. Sem
// treinos encerrados ou sem atletas esperados devolve nil, sem divisão por
// zero.
func consultarPresencaMediaDoPainel(ctx context.Context, leitor leitorDaVisaoDoPainel) (*int, error) {
	var presenca pgtype.Int4
	err := leitor.QueryRow(ctx, `
WITH encerrados AS (
    SELECT t.id,
           t.category_id,
           COALESCE(t.ends_at, t.starts_at) AS fim
    FROM training_sessions t
    WHERE COALESCE(t.ends_at, t.starts_at) < now()
), quadro AS (
    SELECT e.id,
           count(u.id) AS ativos,
           count(a.athlete_id) FILTER (WHERE a.status = 'going') AS presentes
    FROM encerrados e
    JOIN athlete_profiles p ON p.category_id = e.category_id
    JOIN users u ON u.id = p.user_id
                AND u.role = 'athlete'
                AND u.status = 'active'
                AND e.fim >= u.created_at
    LEFT JOIN training_attendance a
           ON a.training_id = e.id
          AND a.athlete_id = p.user_id
    GROUP BY e.id
)
SELECT CASE
         WHEN count(*) = 0 OR COALESCE(sum(quadro.ativos), 0) = 0 THEN NULL
         ELSE round(100.0 * sum(quadro.presentes) / sum(quadro.ativos))::int
       END
FROM quadro`).Scan(&presenca)
	if err != nil {
		return nil, fmt.Errorf("calcular a presença média do painel: %w", err)
	}
	if !presenca.Valid {
		return nil, nil
	}
	valor := int(presenca.Int32)
	return &valor, nil
}

// consultarProximosCompromissosDoPainel projeta até três itens futuros por
// categoria entre treinos, eventos não cancelados e etapas não canceladas,
// sem que uma categoria com muitos itens esconda as demais. Os eventos de
// audiência geral entram no grupo "all". A saída é ordenada por início e
// UUID.
func consultarProximosCompromissosDoPainel(ctx context.Context, leitor leitorDaVisaoDoPainel) ([]ProximoCompromisso, error) {
	linhas, err := leitor.Query(ctx, `
WITH futuros AS (
    SELECT 'treino' AS tipo,
           t.title AS titulo,
           t.starts_at AS inicio,
           t.location AS local,
           t.category_id AS categoria_id,
           t.id::text AS desempate
    FROM training_sessions t
    WHERE t.starts_at > now()
    UNION ALL
    SELECT 'evento',
           e.title,
           e.starts_at,
           e.location,
           COALESCE(e.category_id, 'all'),
           e.id::text
    FROM club_events e
    WHERE e.cancelled_at IS NULL
      AND e.starts_at > now()
    UNION ALL
    SELECT 'etapa',
           l.title,
           l.starts_at,
           l.location,
           l.category_id,
           l.id::text
    FROM league_stages l
    WHERE l.status <> 'cancelled'
      AND l.starts_at > now()
), ranqueados AS (
    SELECT tipo, titulo, inicio, local, categoria_id, desempate,
           row_number() OVER (
             PARTITION BY categoria_id
             ORDER BY inicio, desempate
           ) AS posicao
    FROM futuros
)
SELECT tipo, titulo, inicio, local, categoria_id, desempate
FROM ranqueados
WHERE posicao <= 3
ORDER BY inicio, desempate`)
	if err != nil {
		return nil, fmt.Errorf("consultar os próximos compromissos do painel: %w", err)
	}
	defer linhas.Close()

	compromissos := make([]ProximoCompromisso, 0, 3)
	for linhas.Next() {
		var (
			item      ProximoCompromisso
			local     string
			desempate string
		)
		if err := linhas.Scan(&item.Tipo, &item.Titulo, &item.Inicio, &local, &item.CategoriaID, &desempate); err != nil {
			return nil, fmt.Errorf("ler o próximo compromisso do painel: %w", err)
		}
		item.Inicio = item.Inicio.UTC()
		item.Local = local
		compromissos = append(compromissos, item)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("percorrer os próximos compromissos do painel: %w", err)
	}
	return compromissos, nil
}
