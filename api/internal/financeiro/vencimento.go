package financeiro

import (
	"context"
	"fmt"
	"time"
)

// fusoDoClube é America/Sao_Paulo. O fallback fixo cobre ambientes sem banco
// de fusos; o Brasil não aplica horário de verão desde 2019. É o mesmo
// padrão de treinos: sem depender de tzdata externa para o dia civil.
var fusoDoClube = carregarFusoDoClube()

func carregarFusoDoClube() *time.Location {
	if local, err := time.LoadLocation("America/Sao_Paulo"); err == nil {
		return local
	}
	return time.FixedZone("America/Sao_Paulo", -3*60*60)
}

// ProcessarVencimentos move de open para overdue, numa atualização
// condicional única, as cobranças cujo due_date civil é estritamente
// anterior ao dia civil de agora em America/Sao_Paulo — ou seja, só
// depois do fim do dia do vencimento no fuso do clube. Devolve quantas
// cobranças aquela passagem efetivamente alterou. A atualização é
// repetível e concorrente-segura: cada cobrança vencida transiciona uma
// única vez e é contada uma única vez na soma das passagens. Só o status
// muda: valor, vencimento e demais colunas ficam intactos, e nenhum
// aviso, envio ou objeto é tocado.
func (s *Servico) ProcessarVencimentos(ctx context.Context, agora time.Time) (int, error) {
	diaCivil := agora.In(fusoDoClube).Format("2006-01-02")

	transicao, err := s.pool.Exec(ctx, `
UPDATE charges
SET status = 'overdue'
WHERE status = 'open'
  AND due_date < $1::date`, diaCivil)
	if err != nil {
		return 0, fmt.Errorf("processar os vencimentos das cobranças: %w", err)
	}
	return int(transicao.RowsAffected()), nil
}
