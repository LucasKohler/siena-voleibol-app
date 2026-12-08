'use client';

import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import { dataCivilDe, formatarRotuloDaSemana, type SemanaCivil } from './formato';
import type { TreinoDaSemana } from './treino-api';

type Props = {
  semana: SemanaCivil;
  treinos: TreinoDaSemana[] | null;
  diaSelecionado: string | null;
  aoSelecionarDia: (dataCivil: string) => void;
  aoMudarSemana: (delta: -1 | 1) => void;
  carregando: boolean;
};

// Faixa semanal de A13 (D2): a semana inicial acompanha o treino selecionado
// ou a semana civil atual. Os pontos marcam os dias com sessão na lista
// carregada, sem preencher dias vazios com treinos de exemplo.
export function FaixaSemanal({
  semana,
  treinos,
  diaSelecionado,
  aoSelecionarDia,
  aoMudarSemana,
  carregando,
}: Props) {
  const diasComTreino = new Set(
    (treinos ?? [])
      .map((treino) => dataCivilDe(treino.inicio))
      .filter((dia): dia is string => dia !== null),
  );
  const bloqueada = treinos === null;

  return (
    <section
      aria-label="Semana do treino"
      className="flex flex-col gap-space-2"
    >
      <div className="flex items-center justify-between gap-space-2">
        <button
          type="button"
          aria-label="Semana anterior"
          onClick={() => aoMudarSemana(-1)}
          className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
        >
          <Icone nome="chevron_left" className="text-[20px]" />
        </button>
        <span
          aria-live="polite"
          className="min-w-0 truncate text-center font-label text-label-lg text-on-surface-variant"
        >
          {formatarRotuloDaSemana(semana)}
        </span>
        <button
          type="button"
          aria-label="Próxima semana"
          onClick={() => aoMudarSemana(1)}
          className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
        >
          <Icone nome="chevron_right" className="text-[20px]" />
        </button>
      </div>

      <div
        role="group"
        aria-label="Dias da semana"
        className="grid grid-cols-7 gap-1"
      >
        {semana.dias.map((dia) => {
          const temTreino = diasComTreino.has(dia.data);
          const ativo = dia.data === diaSelecionado;

          return (
            <button
              key={dia.data}
              type="button"
              data-dia={dia.data}
              aria-label={`${dia.rotuloLongo}, ${dia.dia}${
                temTreino ? ', com treino' : ', sem treino'
              }`}
              aria-pressed={ativo}
              disabled={bloqueada}
              onClick={() => aoSelecionarDia(dia.data)}
              className={cx(
                'siena-press flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-lg border py-space-2 disabled:cursor-not-allowed disabled:opacity-60',
                ativo
                  ? 'border-noite bg-noite text-on-secondary'
                  : 'border-outline bg-surface-container text-on-surface',
              )}
            >
              <span
                className={cx(
                  'font-label text-[10px]',
                  ativo ? 'text-pedra-300' : 'text-on-surface-variant',
                )}
              >
                {dia.rotulo}
              </span>
              <span className="font-title text-title-lg tabular-nums">
                {dia.dia}
              </span>
              <span
                aria-hidden="true"
                className={cx(
                  'h-1.5 w-1.5 rounded-full',
                  temTreino ? 'bg-carmim-600' : 'bg-transparent',
                )}
              />
            </button>
          );
        })}
      </div>

      {carregando && (
        <p role="status" className="sr-only">
          Atualizando a semana…
        </p>
      )}
    </section>
  );
}
