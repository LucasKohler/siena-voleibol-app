package ligas

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// ResponderDisponibilidade grava a resposta do titular em uma transação. A
// linha da etapa é travada primeiro, seguida da conta e da ficha com FOR
// SHARE, então edição, cancelamento e reclassificação concorrentes esperam o
// commit. A revisão otimista — zero para quem ainda não respondeu — decide
// um único vencedor por revisão, e o relógio oficial com o prazo relidos
// depois do lock decidem a janela imediatamente antes da gravação. Uma
// edição de logística concorrente não reabre o prazo porque o estado e o
// prazo gravados são os que valem.
func (s *Servico) ResponderDisponibilidade(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string, pedido PedidoDeDisponibilidade) (Disponibilidade, error) {
	if pedido.Revisao == nil || *pedido.Revisao < 0 {
		return Disponibilidade{}, ErrValidacao
	}
	if !idDeEtapaValido(etapaID) {
		return Disponibilidade{}, ErrNaoEncontrado
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Disponibilidade{}, fmt.Errorf("abrir a transação de disponibilidade: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	var (
		categoriaDaEtapa string
		estado           string
		prazo            time.Time
	)
	err = transacao.QueryRow(ctx, `
SELECT category_id, status, availability_deadline_at
FROM league_stages
WHERE id = $1::uuid
FOR UPDATE`, etapaID).Scan(&categoriaDaEtapa, &estado, &prazo)
	if errors.Is(err, pgx.ErrNoRows) {
		return Disponibilidade{}, ErrNaoEncontrado
	}
	if err != nil {
		return Disponibilidade{}, fmt.Errorf("travar a etapa da disponibilidade: %w", err)
	}

	// O titular é sempre a conta da sessão, revalidada com papel, status,
	// versão e categoria travados até o commit.
	categoriaDoTitular, err := categoriaDoAtletaParaEscrita(ctx, transacao, usuarioID, versaoDaSessao)
	if err != nil {
		return Disponibilidade{}, err
	}
	if categoriaDoTitular != categoriaDaEtapa {
		return Disponibilidade{}, ErrNaoEncontrado
	}

	var revisaoAtual int
	err = transacao.QueryRow(ctx, `
SELECT revision
FROM stage_availabilities
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid
FOR UPDATE`, etapaID, usuarioID).Scan(&revisaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		revisaoAtual = 0
	} else if err != nil {
		return Disponibilidade{}, fmt.Errorf("consultar a disponibilidade atual: %w", err)
	}
	if revisaoAtual != *pedido.Revisao {
		return Disponibilidade{}, ErrConflitoRevisao
	}

	// O relógio e o prazo são conferidos depois de todos os locks,
	// imediatamente antes da gravação: no instante exato do prazo a janela
	// já fechou, mesmo com o estado persistido ainda aberto.
	agora := s.agora()
	etapaTravada := Etapa{Estado: estado, PrazoDisponibilidade: prazo}
	if !disponibilidadeAberta(etapaTravada, agora) {
		return Disponibilidade{}, ErrPrazoEncerrado
	}

	var revisao int
	err = transacao.QueryRow(ctx, `
INSERT INTO stage_availabilities (stage_id, athlete_id, available, revision, updated_at)
VALUES ($1::uuid, $2::uuid, $3, 1, $4)
ON CONFLICT (stage_id, athlete_id) DO UPDATE
SET available = EXCLUDED.available,
    revision = stage_availabilities.revision + 1,
    updated_at = EXCLUDED.updated_at
RETURNING revision`,
		etapaID, usuarioID, pedido.Disponivel, agora,
	).Scan(&revisao)
	if err != nil {
		return Disponibilidade{}, fmt.Errorf("gravar a disponibilidade: %w", err)
	}

	if err := transacao.Commit(ctx); err != nil {
		return Disponibilidade{}, fmt.Errorf("confirmar a disponibilidade: %w", err)
	}
	return Disponibilidade{Disponivel: pedido.Disponivel, Revisao: revisao}, nil
}

// EncerrarVencidas persiste closed_waiting_list nas etapas ainda abertas com
// o prazo vencido pelo relógio oficial, com atualização condicional: o
// instante exato do prazo está incluído, a revisão sobe uma única vez por
// etapa e repetir — inclusive em concorrência — devolve zero nas chamadas
// seguintes, sem tocar em publicada, cancelada ou futura. A devolução é
// quantas etapas aquela chamada encerrou.
func (s *Servico) EncerrarVencidas(ctx context.Context) (int, error) {
	if s.pool == nil {
		return 0, fmt.Errorf("encerrar as etapas vencidas: pool ausente")
	}

	agora := s.agora()
	tag, err := s.pool.Exec(ctx, `
UPDATE league_stages
SET status = 'closed_waiting_list',
    revision = revision + 1,
    updated_at = $2
WHERE status = 'open_availability'
  AND availability_deadline_at <= $1`, agora, agora)
	if err != nil {
		return 0, fmt.Errorf("encerrar as etapas vencidas: %w", err)
	}
	return int(tag.RowsAffected()), nil
}
