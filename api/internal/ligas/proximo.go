package ligas

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// ProximoPrazo devolve o menor prazo de disponibilidade entre as etapas ainda
// abertas, isto é, quando EncerrarVencidas terá trabalho. Prazo já vencido
// devolve o próprio agora; sem etapa aberta, o segundo retorno é false.
func (s *Servico) ProximoPrazo(ctx context.Context) (time.Time, bool, error) {
	if s.pool == nil {
		return time.Time{}, false, errors.New("consultar o próximo prazo de etapa: pool ausente")
	}

	var prazo time.Time
	err := s.pool.QueryRow(ctx, `
SELECT GREATEST(availability_deadline_at, $1::timestamptz)
FROM league_stages
WHERE status = 'open_availability'
ORDER BY availability_deadline_at
LIMIT 1`, s.agora()).Scan(&prazo)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, fmt.Errorf("consultar o próximo prazo de etapa: %w", err)
	}
	return prazo, true, nil
}
