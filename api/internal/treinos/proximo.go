package treinos

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ProximoInstante devolve o menor instante em que uma passagem terá trabalho:
// a abertura da próxima fase automática ainda não consumida ou o vencimento de
// uma reserva de push interrompida. Trabalho já devido, inclusive um item
// pendente na fila, devolve o próprio agora. O segundo retorno é false quando
// não há nada a esperar. As janelas são as mesmas de faseAutomaticaDevida.
func ProximoInstante(ctx context.Context, pool *pgxpool.Pool, agora time.Time) (time.Time, bool, error) {
	var instante time.Time
	err := pool.QueryRow(ctx, `
SELECT GREATEST(min(devido), $1::timestamptz)
FROM (
  SELECT f.de AS devido
  FROM training_sessions t
  CROSS JOIN LATERAL (VALUES
    ('24h', t.starts_at - interval '24 hours', t.starts_at - interval '5 hours'),
    ('5h', t.starts_at - interval '5 hours', t.starts_at - interval '3 hours')
  ) AS f (fase, de, ate)
  WHERE t.starts_at > $1::timestamptz + interval '3 hours'
    AND f.ate > $1::timestamptz
    AND NOT EXISTS (
      SELECT 1
      FROM training_reminder_phases r
      WHERE r.training_id = t.id AND r.phase = f.fase
    )
  UNION ALL
  SELECT $1::timestamptz
  WHERE EXISTS (SELECT 1 FROM push_deliveries WHERE status = 'pending')
  UNION ALL
  SELECT last_attempt_at + interval '5 minutes'
  FROM push_deliveries
  WHERE status = 'sending' AND last_attempt_at IS NOT NULL
) AS trabalhos
HAVING count(devido) > 0`, agora.UTC()).Scan(&instante)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, fmt.Errorf("consultar o próximo lembrete: %w", err)
	}
	return instante, true, nil
}
