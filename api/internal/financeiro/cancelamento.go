package financeiro

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var (
	// ErrCobrancaNaoEncontrada indica cobrança inexistente ou id
	// malformado no cancelamento. O chamador responde 404.
	ErrCobrancaNaoEncontrada = errors.New("cobrança não encontrada para o cancelamento")
	// ErrCancelamentoConflito indica cobrança fora de open/overdue
	// (em análise, paga, já cancelada) ou perdedora de uma disputa
	// concorrente. O chamador responde 409 sem efeito.
	ErrCancelamentoConflito = errors.New("estado incompatível com o cancelamento da cobrança")
)

// Cancelamento é a resposta exata do cancelamento bem-sucedido: a
// cobrança cancelada com a auditoria gravada (motivo aparado, autor da
// sessão revalidado e horário do banco).
type Cancelamento struct {
	ID           string    `json:"id"`
	Categoria    string    `json:"categoria"`
	Estado       string    `json:"estado"`
	Motivo       string    `json:"motivo"`
	CanceladoPor string    `json:"cancelado_por"`
	CanceladoEm  time.Time `json:"cancelado_em"`
}

// CancelarCobranca cancela uma cobrança open ou overdue, gravando na
// mesma transação da transição o motivo aparado, o autor da sessão e o
// horário do banco, tudo ou nada (D4).
//
// A sequência espelha upload e revisão: id malformado é 404 antes de
// qualquer SQL e motivo em branco é 400; depois, a cobrança é travada
// FOR UPDATE — serializando cancelar×cancelar e cancelar×enviar, com o
// perdedor relendo o estado já decidido e recebendo 409 sem escrever —
// e conta, papel, status, versão da sessão e escopo financeiro da
// categoria da cobrança são revalidados na mesma transação pela guarda
// de B07, com a conta travada FOR SHARE até o commit. Só então o estado
// open/overdue é exigido e a auditoria e a transição são gravadas juntas
// numa atualização condicional ao estado elegível. A autoria jamais vem
// do cliente: cancelled_by é sempre o admin da sessão revalidado, e o
// horário devolvido é o cancelled_at persistido (RETURNING). Valor,
// vencimento, categoria, título, atleta, envios e objetos não são
// tocados; cancelar não apaga a linha nem publica aviso.
func (s *Servico) CancelarCobranca(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	cobrancaIDBruta string,
	motivoBruto string,
) (Cancelamento, error) {
	cobrancaID := strings.ToLower(strings.TrimSpace(cobrancaIDBruta))
	if !formatoDoUUID.MatchString(cobrancaID) {
		return Cancelamento{}, ErrCobrancaNaoEncontrada
	}

	motivo := strings.TrimSpace(motivoBruto)
	if motivo == "" {
		return Cancelamento{}, ErrValidacao
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Cancelamento{}, fmt.Errorf("abrir a transação do cancelamento da cobrança: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	// A trava da cobrança serializa os cancelamentos e os envios
	// concorrentes sobre ela: a segunda transação espera esta e volta
	// a ler o estado já atualizado.
	var (
		categoria string
		status    string
	)
	err = transacao.QueryRow(ctx, `
SELECT category_id, status
FROM charges
WHERE id = $1::uuid
FOR UPDATE`, cobrancaID).Scan(&categoria, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return Cancelamento{}, ErrCobrancaNaoEncontrada
	}
	if err != nil {
		return Cancelamento{}, fmt.Errorf("travar a cobrança do cancelamento: %w", err)
	}

	if err := validarAdminFinanceiro(ctx, transacao, adminID, versaoDaSessao, categoria); err != nil {
		return Cancelamento{}, err
	}

	if status != "open" && status != "overdue" {
		return Cancelamento{}, ErrCancelamentoConflito
	}

	// Auditoria e transição juntas, condicionais ao estado elegível já
	// conferido sob a trava: qualquer desencontro desfaz os dois e
	// nenhuma das três colunas de auditoria fica preenchida pela metade.
	var (
		motivoGravado    string
		autorGravado     string
		canceladoEm      time.Time
		idGravado        string
		categoriaGravada string
		estadoGravado    string
	)
	err = transacao.QueryRow(ctx, `
UPDATE charges
SET status = 'cancelled',
    cancellation_reason = $2,
    cancelled_by = $3::uuid,
    cancelled_at = now()
WHERE id = $1::uuid
  AND status IN ('open', 'overdue')
RETURNING id::text, category_id, status, cancellation_reason, cancelled_by::text, cancelled_at`,
		cobrancaID, motivo, adminID).Scan(
		&idGravado, &categoriaGravada, &estadoGravado,
		&motivoGravado, &autorGravado, &canceladoEm)
	if errors.Is(err, pgx.ErrNoRows) {
		return Cancelamento{}, ErrCancelamentoConflito
	}
	if err != nil {
		return Cancelamento{}, fmt.Errorf("gravar o cancelamento da cobrança: %w", err)
	}

	if err := transacao.Commit(ctx); err != nil {
		return Cancelamento{}, fmt.Errorf("confirmar o cancelamento da cobrança: %w", err)
	}
	return Cancelamento{
		ID:           idGravado,
		Categoria:    categoriaGravada,
		Estado:       estadoGravado,
		Motivo:       motivoGravado,
		CanceladoPor: autorGravado,
		CanceladoEm:  canceladoEm.UTC(),
	}, nil
}
