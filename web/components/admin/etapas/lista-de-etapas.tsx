'use client';

import { cx } from '@/lib/cx';
import { Icone } from '@/components/ui/icone';
import {
  estadoEfetivoDaEtapa,
  rotuloDoEstadoEfetivo,
  type EtapaDoAdmin,
} from './etapa-admin-api';
import {
  formatarDataEHoraAbsoluta,
  formatarInicioDaEtapa,
} from './formato';
import { SeloDeEstado } from './selo-de-estado';

// Lista das etapas da categoria selecionada, na ordem devolvida pela API
// (início e ID), incluídas as canceladas. Cada item é um botão de seleção com
// pelo menos 44px: título, liga, início, local e situação efetiva; o detalhe
// da etapa escolhida é lido pelo ID na página.

type Props = {
  etapas: readonly EtapaDoAdmin[];
  selecionadaId: string | null;
  agora: Date;
  /** B05 exibe a data absoluta dd/mm/aaaa · HHhMM na lista. */
  formatoDoInicio?: 'relativo' | 'absoluto';
  aoSelecionar: (etapaId: string) => void;
};

export function ListaDeEtapas({
  etapas,
  selecionadaId,
  agora,
  formatoDoInicio = 'relativo',
  aoSelecionar,
}: Props) {
  return (
    <div
      role="group"
      aria-label="Etapas da categoria"
      className="flex flex-col gap-space-2"
    >
      {etapas.map((etapa) => {
        const ativa = etapa.id === selecionadaId;
        const inicio =
          formatoDoInicio === 'absoluto'
            ? formatarDataEHoraAbsoluta(etapa.inicio)
            : formatarInicioDaEtapa(etapa.inicio, agora);
        const situacao = rotuloDoEstadoEfetivo(
          estadoEfetivoDaEtapa(etapa, agora),
        );

        return (
          <button
            key={etapa.id}
            type="button"
            aria-pressed={ativa}
            aria-label={`${etapa.titulo} · ${inicio ?? 'data a confirmar'} · ${situacao}`}
            onClick={() => aoSelecionar(etapa.id)}
            className={cx(
              'siena-press flex min-h-[52px] w-full min-w-0 flex-col gap-1 rounded-lg border p-space-4 text-left',
              ativa
                ? 'border-carmim-600 bg-carmim-100'
                : 'border-outline bg-surface-container',
            )}
          >
            <span className="flex w-full items-start justify-between gap-space-3">
              <span className="flex min-w-0 flex-col">
                <span className="font-headline text-headline-md text-on-surface">
                  {etapa.titulo}
                </span>
                <span className="font-label text-body-sm text-on-surface-variant">
                  {etapa.liga}
                </span>
              </span>
              <SeloDeEstado etapa={etapa} agora={agora} />
            </span>
            <span className="flex flex-wrap items-center gap-x-space-3 gap-y-1 font-body text-body-sm normal-case text-on-surface-variant tabular-nums">
              {inicio !== null && <span>{inicio}</span>}
              <span className="inline-flex items-center gap-1">
                <Icone nome="location_on" className="text-[16px]" />
                {etapa.local}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
