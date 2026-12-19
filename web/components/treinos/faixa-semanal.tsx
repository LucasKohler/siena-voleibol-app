'use client';

import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import {
  dataCivilDe,
  formatarHorario,
  formatarRotuloDaSemana,
  type SemanaCivil,
} from './formato';
import type { TreinoDaSemana } from './treino-api';

type Props = {
  semana: SemanaCivil;
  treinos: TreinoDaSemana[] | null;
  diaSelecionado: string | null;
  idSelecionado: string | null;
  aoSelecionarDia: (dataCivil: string) => void;
  aoSelecionarTreino: (id: string) => void;
  aoMudarSemana: (delta: -1 | 1) => void;
  carregando: boolean;
};

// Faixa semanal de A13 (D2): a semana inicial acompanha o treino selecionado
// ou a semana civil atual. Os pontos marcam os dias com sessão na lista
// carregada, sem preencher dias vazios com treinos de exemplo. Quando o dia
// selecionado tem mais de uma sessão, a faixa oferece a escolha de cada uma
// pelo ID, sem alterar a ordem recebida nem mostrar um seletor redundante para
// zero ou uma sessão.
export function FaixaSemanal({
  semana,
  treinos,
  diaSelecionado,
  idSelecionado,
  aoSelecionarDia,
  aoSelecionarTreino,
  aoMudarSemana,
  carregando,
}: Props) {
  const diasComTreino = new Set(
    (treinos ?? [])
      .map((treino) => dataCivilDe(treino.inicio))
      .filter((dia): dia is string => dia !== null),
  );
  const bloqueada = treinos === null;
  // A ordem é a da lista recebida; com horário empatado, o ID da sessão é o
  // que distingue as opções. O seletor só existe quando há escolha real no dia.
  const sessoesDoDia =
    diaSelecionado === null
      ? []
      : (treinos ?? []).filter(
          (treino) => dataCivilDe(treino.inicio) === diaSelecionado,
        );

  return (
    <section
      aria-label="Semana do treino"
      className="flex min-w-0 flex-col gap-space-2"
    >
      <div className="flex min-w-0 items-center justify-between gap-space-2">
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
        className="grid w-full min-w-0 grid-cols-7 gap-1"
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
                'siena-press flex min-h-[44px] min-w-0 w-full flex-col items-center justify-center gap-0.5 rounded-lg border px-0 py-space-2 disabled:cursor-not-allowed disabled:opacity-60',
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

      {sessoesDoDia.length > 1 && (
        <div className="flex flex-col gap-space-1">
          <p className="font-label text-label-sm uppercase text-on-surface-variant">
            Treinos do dia
          </p>
          <div
            role="group"
            aria-label="Treinos do dia"
            className="flex flex-wrap gap-space-2"
          >
            {sessoesDoDia.map((treino, indice) => {
              const selecionado = treino.id === idSelecionado;
              const horario =
                formatarHorario(treino.inicio, treino.fim) ??
                'Horário a confirmar';
              const rotulo =
                `${horario}, sessão ${indice + 1} de ` +
                `${sessoesDoDia.length}`;

              return (
                <button
                  key={treino.id}
                  type="button"
                  data-treino={treino.id}
                  aria-label={rotulo}
                  aria-pressed={selecionado}
                  onClick={() => aoSelecionarTreino(treino.id)}
                  className={cx(
                    'siena-press flex min-h-[44px] min-w-[132px] flex-1 flex-col items-center justify-center gap-0.5 rounded-lg border px-space-2 py-space-1',
                    selecionado
                      ? 'border-noite bg-noite text-on-secondary'
                      : 'border-outline bg-surface-container text-on-surface',
                  )}
                >
                  <span className="font-label text-body-sm tabular-nums">
                    {horario}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cx(
                      'font-label text-[10px] uppercase tracking-wide',
                      selecionado
                        ? 'text-pedra-300'
                        : 'text-on-surface-variant',
                    )}
                  >
                    Sessão {indice + 1} de {sessoesDoDia.length}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {carregando && (
        <p role="status" className="sr-only">
          Atualizando a semana…
        </p>
      )}
    </section>
  );
}
