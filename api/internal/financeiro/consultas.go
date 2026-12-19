package financeiro

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// AtletaDestinatario é um item da seleção de B07: somente id e nome da
// ficha, nenhum outro dado do atleta trafega na leitura.
type AtletaDestinatario struct {
	ID   string `json:"id"`
	Nome string `json:"nome"`
}

// ListaDeDestinatarios é o envelope exato da seleção de B07. A lista é
// sempre não nula, inclusive sem atletas ativos na categoria.
type ListaDeDestinatarios struct {
	Atletas []AtletaDestinatario `json:"atletas"`
}

// CobrancaConsultada é um item das consultas do atleta (A11/A12). O valor
// viaja como string decimal exata em centavos — amount_cents é bigint e o
// texto sobrevive intacto além de MAX_SAFE_INTEGER do JavaScript — e o
// vencimento é a data civil YYYY-MM-DD de due_date, nunca um instante.
type CobrancaConsultada struct {
	ID            string `json:"id"`
	Categoria     string `json:"categoria"`
	Titulo        string `json:"titulo"`
	ValorCentavos string `json:"valor_centavos"`
	Vencimento    string `json:"vencimento"`
	Status        string `json:"status"`
}

// ListaDeCobrancasConsultadas é o envelope exato de A11. A lista é sempre
// não nula, inclusive quando o atleta nunca recebeu cobrança.
type ListaDeCobrancasConsultadas struct {
	Cobrancas []CobrancaConsultada `json:"cobrancas"`
}

// ResumoMensal é o bloco opcional de indicadores financeiros do recorte
// administrativo: valores em centavos, sem formatação nem ponto flutuante,
// e a quantidade de cobranças aguardando revisão de comprovante.
type ResumoMensal struct {
	RecebidoCentavos           int64 `json:"recebido_centavos"`
	EmAbertoCentavos           int64 `json:"em_aberto_centavos"`
	PendentesRevisaoQuantidade int   `json:"pendentes_revisao_quantidade"`
}

// CobrancaDoAdmin é um item da listagem financeira administrativa por
// categoria. O valor continua como string decimal exata em centavos, como
// nas consultas do atleta.
type CobrancaDoAdmin struct {
	ID            string `json:"id"`
	AtletaID      string `json:"atleta_id"`
	AtletaNome    string `json:"atleta_nome"`
	Categoria     string `json:"categoria"`
	Titulo        string `json:"titulo"`
	ValorCentavos string `json:"valor_centavos"`
	Vencimento    string `json:"vencimento"`
	Status        string `json:"status"`
}

// ListaDeCobrancasDoAdmin é o envelope administrativo por categoria,
// acrescido do resumo mensal opcional.
type ListaDeCobrancasDoAdmin struct {
	Cobrancas    []CobrancaDoAdmin `json:"cobrancas"`
	ResumoMensal *ResumoMensal     `json:"resumo_mensal,omitempty"`
}

// ComprovanteConsultado é um envio no histórico de A12: somente metadados
// de leitura — id, instante do envio e resultado da revisão gravado na
// coluna (null enquanto o envio está pendente de decisão). Nenhuma chave
// de objeto, URL assinada, revisor ou segredo sai por esta projeção: o
// arquivo continua na rota de acesso assinado, separada.
type ComprovanteConsultado struct {
	ID        string    `json:"id"`
	EnviadoEm time.Time `json:"enviado_em"`
	Resultado *string   `json:"resultado"`
}

// DetalheDaCobrancaConsultada é a resposta exata de A12: a cobrança de
// A11 acrescida do histórico de envios, sempre não nulo.
type DetalheDaCobrancaConsultada struct {
	ID            string                  `json:"id"`
	Categoria     string                  `json:"categoria"`
	Titulo        string                  `json:"titulo"`
	ValorCentavos string                  `json:"valor_centavos"`
	Vencimento    string                  `json:"vencimento"`
	Status        string                  `json:"status"`
	Comprovantes  []ComprovanteConsultado `json:"comprovantes"`
}

// ListarDestinatarios lista somente as contas athlete ativas cuja ficha
// está na categoria pedida, para o seletor de B07, ordenadas por nome e,
// no empate, por id — a mesma ordem estável do elenco do Clube. Ler não
// cria cobrança nem aviso.
//
// A categoria em branco é ErrValidacao (400) antes de qualquer SQL; fora
// do catálogo é ErrCategoriaInvalida (422) pelo mesmo validador do
// escopo, que confere o catálogo antes do escopo: admin restrito pedindo
// categoria desconhecida recebe 422, não 403. A conta é revalidada a cada
// pedido dentro da transação, travada FOR SHARE pela guarda de B07:
// versão da sessão (401), papel/status de admin ativo e
// finance_category_ids (403). Coach e o vínculo de comissão em
// category_staff jamais concedem a seleção.
func (s *Servico) ListarDestinatarios(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	categoriaBruta string,
) (ListaDeDestinatarios, error) {
	categoria := strings.TrimSpace(categoriaBruta)
	if categoria == "" {
		return ListaDeDestinatarios{}, ErrValidacao
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return ListaDeDestinatarios{}, fmt.Errorf("abrir a transação dos destinatários de B07: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminFinanceiro(ctx, transacao, adminID, versaoDaSessao, categoria); err != nil {
		return ListaDeDestinatarios{}, err
	}

	linhas, err := transacao.Query(ctx, `
SELECT p.user_id::text, p.name
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE p.category_id = $1
  AND u.role = 'athlete'
  AND u.status = 'active'
ORDER BY p.name, p.user_id`, categoria)
	if err != nil {
		return ListaDeDestinatarios{}, fmt.Errorf("listar os atletas destinatários da categoria: %w", err)
	}
	defer linhas.Close()

	atletas := make([]AtletaDestinatario, 0)
	for linhas.Next() {
		var item AtletaDestinatario
		if err := linhas.Scan(&item.ID, &item.Nome); err != nil {
			return ListaDeDestinatarios{}, fmt.Errorf("ler o atleta destinatário da categoria: %w", err)
		}
		atletas = append(atletas, item)
	}
	if err := linhas.Err(); err != nil {
		return ListaDeDestinatarios{}, fmt.Errorf("percorrer os atletas destinatários da categoria: %w", err)
	}
	linhas.Close()

	if err := transacao.Commit(ctx); err != nil {
		return ListaDeDestinatarios{}, fmt.Errorf("confirmar a leitura dos destinatários de B07: %w", err)
	}
	return ListaDeDestinatarios{Atletas: atletas}, nil
}

// ListarCobrancasDoAtleta lista somente as cobranças do titular da
// sessão que estão no recorte da categoria aprovada da ficha, em
// qualquer estado persistido — inclusive cancelled, que permanece
// consultável no histórico enquanto a cobrança for da categoria atual.
// A conta é revalidada a cada pedido dentro da transação, travada FOR
// SHARE pela guarda do atleta ativo: versão da sessão (401) e
// papel/status de atleta ativo (403). O recorte é sempre o athlete_id
// da sessão, nunca um valor enviado pelo cliente, e a categoria vem da
// ficha (athlete_profiles.category_id) no mesmo comando: cobrança de
// categoria anterior à atual não aparece na lista, sem deixar de ser
// alcançável pelo detalhe e pelo acesso histórico por id, que guardam
// as suas próprias decisões de posse.
func (s *Servico) ListarCobrancasDoAtleta(
	ctx context.Context,
	atletaID string,
	versaoDaSessao int,
) (ListaDeCobrancasConsultadas, error) {
	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return ListaDeCobrancasConsultadas{}, fmt.Errorf("abrir a transação das cobranças do atleta: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAtletaDoEnvio(ctx, transacao, atletaID, versaoDaSessao); err != nil {
		return ListaDeCobrancasConsultadas{}, err
	}

	linhas, err := transacao.Query(ctx, `
SELECT c.id::text, c.category_id, c.title, c.amount_cents::text, c.due_date::text, c.status
FROM charges c
JOIN athlete_profiles p ON p.user_id = c.athlete_id
WHERE c.athlete_id = $1::uuid
  AND c.category_id = p.category_id
ORDER BY c.due_date, c.id`, atletaID)
	if err != nil {
		return ListaDeCobrancasConsultadas{}, fmt.Errorf("listar as cobranças do atleta: %w", err)
	}
	defer linhas.Close()

	cobrancas := make([]CobrancaConsultada, 0)
	for linhas.Next() {
		var item CobrancaConsultada
		if err := linhas.Scan(
			&item.ID, &item.Categoria, &item.Titulo,
			&item.ValorCentavos, &item.Vencimento, &item.Status,
		); err != nil {
			return ListaDeCobrancasConsultadas{}, fmt.Errorf("ler a cobrança do atleta: %w", err)
		}
		cobrancas = append(cobrancas, item)
	}
	if err := linhas.Err(); err != nil {
		return ListaDeCobrancasConsultadas{}, fmt.Errorf("percorrer as cobranças do atleta: %w", err)
	}
	linhas.Close()

	if err := transacao.Commit(ctx); err != nil {
		return ListaDeCobrancasConsultadas{}, fmt.Errorf("confirmar a leitura das cobranças do atleta: %w", err)
	}
	return ListaDeCobrancasConsultadas{Cobrancas: cobrancas}, nil
}

// ListarCobrancasDoAdmin lista as cobranças de uma categoria para o
// recorte administrativo e devolve junto o resumo mensal opcional. Lista e
// resumo são lidos na mesma transação repetível e somente leitura, para que
// uma alteração concorrente não faça os dois blocos retratarem estados
// diferentes. A categoria em branco é ErrValidacao e fora do catálogo é
// ErrCategoriaInvalida; a conta é revalidada dentro da transação pela mesma
// guarda financeira de B06/B07, sem travar linha na visão de leitura.
func (s *Servico) ListarCobrancasDoAdmin(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	categoriaBruta string,
) (ListaDeCobrancasDoAdmin, error) {
	categoria := strings.TrimSpace(categoriaBruta)
	if categoria == "" {
		return ListaDeCobrancasDoAdmin{}, ErrValidacao
	}

	transacao, err := s.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return ListaDeCobrancasDoAdmin{}, fmt.Errorf("abrir a transação das cobranças administrativas: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminFinanceiroDaLeitura(ctx, transacao, adminID, versaoDaSessao, categoria); err != nil {
		return ListaDeCobrancasDoAdmin{}, err
	}

	linhas, err := transacao.Query(ctx, `
SELECT c.id::text,
       c.athlete_id::text,
       p.name,
       c.category_id,
       c.title,
       c.amount_cents::text,
       c.due_date::text,
       c.status
FROM charges c
JOIN athlete_profiles p ON p.user_id = c.athlete_id
WHERE c.category_id = $1
ORDER BY c.due_date, c.id`, categoria)
	if err != nil {
		return ListaDeCobrancasDoAdmin{}, fmt.Errorf("listar as cobranças administrativas: %w", err)
	}

	cobrancas := make([]CobrancaDoAdmin, 0)
	for linhas.Next() {
		var item CobrancaDoAdmin
		if err := linhas.Scan(
			&item.ID, &item.AtletaID, &item.AtletaNome, &item.Categoria,
			&item.Titulo, &item.ValorCentavos, &item.Vencimento, &item.Status,
		); err != nil {
			return ListaDeCobrancasDoAdmin{}, fmt.Errorf("ler a cobrança administrativa: %w", err)
		}
		cobrancas = append(cobrancas, item)
	}
	if err := linhas.Err(); err != nil {
		return ListaDeCobrancasDoAdmin{}, fmt.Errorf("percorrer as cobranças administrativas: %w", err)
	}
	linhas.Close()

	// Recebido considera somente cobranças pagas cuja confirmação de envio
	// (review_outcome = 'confirmed', com reviewed_at) caiu no mês civil
	// corrente de America/Sao_Paulo. O recorte mensal é feito pelo EXISTS
	// para nunca multiplicar o valor se houver mais de uma linha revisada.
	// LEAST protege os casts bigint contra somas extremas.
	var resumo ResumoMensal
	err = transacao.QueryRow(ctx, `
SELECT LEAST(COALESCE(sum(c.amount_cents) FILTER (
               WHERE c.status = 'paid'
                 AND EXISTS (
                   SELECT 1
                   FROM charge_receipts r
                   WHERE r.charge_id = c.id
                     AND r.review_outcome = 'confirmed'
                     AND (r.reviewed_at AT TIME ZONE 'America/Sao_Paulo')
                         >= date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')
                     AND (r.reviewed_at AT TIME ZONE 'America/Sao_Paulo')
                         < date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') + interval '1 month'
                 )
             ), 0), 9223372036854775807)::bigint,
       LEAST(COALESCE(sum(c.amount_cents) FILTER (WHERE c.status IN ('open', 'overdue')), 0),
             9223372036854775807)::bigint,
       count(*) FILTER (WHERE c.status = 'receipt_under_review')::int
FROM charges c
WHERE c.category_id = $1`, categoria).Scan(
		&resumo.RecebidoCentavos,
		&resumo.EmAbertoCentavos,
		&resumo.PendentesRevisaoQuantidade,
	)
	if err != nil {
		return ListaDeCobrancasDoAdmin{}, fmt.Errorf("resumir as cobranças administrativas: %w", err)
	}

	if err := transacao.Commit(ctx); err != nil {
		return ListaDeCobrancasDoAdmin{}, fmt.Errorf("confirmar a leitura das cobranças administrativas: %w", err)
	}
	return ListaDeCobrancasDoAdmin{Cobrancas: cobrancas, ResumoMensal: &resumo}, nil
}

// validarAdminFinanceiroDaLeitura revalida a conta e o escopo financeiro
// dentro da transação repetível e somente leitura da listagem
// administrativa. Diferente da guarda de escrita, não toma FOR SHARE: o
// instantâneo da transação já mantém a visão consistente entre a validação,
// a lista e o resumo, e o bloqueio de linha não é permitido na leitura pura.
func validarAdminFinanceiroDaLeitura(
	ctx context.Context,
	transacao pgx.Tx,
	adminID string,
	versaoDaSessao int,
	categoria string,
) error {
	if strings.TrimSpace(adminID) == "" || versaoDaSessao <= 0 {
		return ErrSessaoRevogada
	}

	var (
		papel             string
		status            string
		versaoAtual       int
		todasAsCategorias bool
		categorias        []string
	)
	err := transacao.QueryRow(ctx, `
SELECT role, status, session_version, finance_category_ids IS NULL,
       COALESCE(finance_category_ids, ARRAY[]::text[])
FROM users
WHERE id = $1::uuid`, adminID).Scan(&papel, &status, &versaoAtual, &todasAsCategorias, &categorias)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do admin: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoRevogada
	}
	if papel != "admin" || status != "active" {
		return ErrPapelNaoAutorizado
	}

	var existe bool
	if err := transacao.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, categoria).Scan(&existe); err != nil {
		return fmt.Errorf("consultar a categoria: %w", err)
	}
	if !existe {
		return ErrCategoriaInvalida
	}

	if !todasAsCategorias {
		for _, autorizada := range categorias {
			if autorizada == categoria {
				return nil
			}
		}
		return ErrPapelNaoAutorizado
	}
	return nil
}

// ConsultarCobrancaDoAtleta devolve a cobrança do próprio atleta com o
// histórico de envios em ordem cronológica de submitted_at e id: o
// resultado é o review_outcome gravado (null enquanto pendente de
// decisão, "confirmed"/"rejected" depois dela) e nenhum metadado de
// storage acompanha a resposta.
//
// O id malformado é ErrCobrancaNaoEncontrada (404) antes de qualquer
// SQL, como no acesso ao comprovante; a consulta traz id e athlete_id
// juntos, de modo que cobrança inexistente e cobrança de outro titular
// são o mesmo 404, sem revelar a posse alheia. A conta é revalidada a
// cada pedido dentro da transação, travada FOR SHARE: versão da sessão
// (401) e papel/status de atleta ativo (403).
func (s *Servico) ConsultarCobrancaDoAtleta(
	ctx context.Context,
	atletaID string,
	versaoDaSessao int,
	cobrancaIDBruta string,
) (DetalheDaCobrancaConsultada, error) {
	cobrancaID := strings.ToLower(strings.TrimSpace(cobrancaIDBruta))
	if !formatoDoUUID.MatchString(cobrancaID) {
		return DetalheDaCobrancaConsultada{}, ErrCobrancaNaoEncontrada
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("abrir a transação do detalhe da cobrança: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAtletaDoEnvio(ctx, transacao, atletaID, versaoDaSessao); err != nil {
		return DetalheDaCobrancaConsultada{}, err
	}

	detalhe := DetalheDaCobrancaConsultada{Comprovantes: make([]ComprovanteConsultado, 0)}
	err = transacao.QueryRow(ctx, `
SELECT id::text, category_id, title, amount_cents::text, due_date::text, status
FROM charges
WHERE id = $1::uuid
  AND athlete_id = $2::uuid
FOR SHARE`, cobrancaID, atletaID).Scan(
		&detalhe.ID, &detalhe.Categoria, &detalhe.Titulo,
		&detalhe.ValorCentavos, &detalhe.Vencimento, &detalhe.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return DetalheDaCobrancaConsultada{}, ErrCobrancaNaoEncontrada
	}
	if err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("consultar a cobrança do atleta: %w", err)
	}

	linhas, err := transacao.Query(ctx, `
SELECT id::text, submitted_at, review_outcome
FROM charge_receipts
WHERE charge_id = $1::uuid
  AND sender_id = $2::uuid
ORDER BY submitted_at, id`, cobrancaID, atletaID)
	if err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("listar os comprovantes da cobrança: %w", err)
	}
	defer linhas.Close()

	for linhas.Next() {
		var (
			item      ComprovanteConsultado
			resultado sql.NullString
		)
		if err := linhas.Scan(&item.ID, &item.EnviadoEm, &resultado); err != nil {
			return DetalheDaCobrancaConsultada{}, fmt.Errorf("ler o comprovante da cobrança: %w", err)
		}
		item.EnviadoEm = item.EnviadoEm.UTC()
		if resultado.Valid {
			valor := resultado.String
			item.Resultado = &valor
		}
		detalhe.Comprovantes = append(detalhe.Comprovantes, item)
	}
	if err := linhas.Err(); err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("percorrer os comprovantes da cobrança: %w", err)
	}
	linhas.Close()

	if err := transacao.Commit(ctx); err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("confirmar a leitura do detalhe da cobrança: %w", err)
	}
	return detalhe, nil
}
