import type { TotaisDoTreino } from './treino-api';

function percentual(parte: number, total: number): number {
  return total === 0 ? 0 : Math.round((parte / total) * 100);
}

function largura(parte: number, total: number): string {
  return total === 0 ? '0%' : `${((parte / total) * 100).toFixed(1)}%`;
}

// Distribuição do treino exibido (spec treinos-e-presenca → "Distribuição e
// lista de confirmados em A13"). O denominador é o total de atletas elegíveis
// devolvido pela API; com zero elegíveis os três contadores ficam zerados e a
// barra não desenha proporção nenhuma. As identidades e justificativas de
// ausentes de terceiros nunca chegam a este componente.
export function DistribuicaoDoTreino({ totais }: { totais: TotaisDoTreino }) {
  const rotulo =
    totais.total === 0
      ? 'Nenhum atleta elegível nesta categoria.'
      : `${percentual(totais.going, totais.total)}% confirmados, ${percentual(
          totais.absent,
          totais.total,
        )}% ausentes, ${percentual(totais.pending, totais.total)}% sem resposta.`;

  return (
    <section
      aria-label="Distribuição de respostas"
      className="flex flex-col gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4"
    >
      <div className="grid grid-cols-3 gap-space-2 tabular-nums">
        <div className="flex flex-col">
          <span
            data-contador="going"
            className="font-headline text-headline-lg text-sucesso"
          >
            {totais.going}
          </span>
          <span className="font-body text-body-sm text-on-surface-variant">
            Confirmados
          </span>
        </div>
        <div className="flex flex-col">
          <span
            data-contador="absent"
            className="font-headline text-headline-lg text-carmim-600"
          >
            {totais.absent}
          </span>
          <span className="font-body text-body-sm text-on-surface-variant">
            Ausentes
          </span>
        </div>
        <div className="flex flex-col">
          <span
            data-contador="pending"
            className="font-headline text-headline-lg text-on-surface-variant"
          >
            {totais.pending}
          </span>
          <span className="font-body text-body-sm text-on-surface-variant">
            Sem resposta
          </span>
        </div>
      </div>

      <div
        role="img"
        aria-label={rotulo}
        className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-surface-container-low"
      >
        <div
          data-segmento="going"
          className="siena-bar-fill h-full rounded-full bg-sucesso"
          style={{ width: largura(totais.going, totais.total) }}
        />
        <div
          data-segmento="absent"
          className="h-full rounded-full bg-carmim-600"
          style={{ width: largura(totais.absent, totais.total) }}
        />
      </div>
    </section>
  );
}
