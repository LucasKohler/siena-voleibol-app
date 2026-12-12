'use client';

import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import {
  estadoEfetivoDaEtapa,
  rotuloDoEstadoEfetivo,
  type EtapaDoAdmin,
} from '../admin/etapas/etapa-admin-api';
import { formatarResumoDaEtapa } from './formato';
import { SeloDeEstado } from './selo-de-estado';

// Seleção entre as etapas elegíveis da própria categoria (decisão 4). A
// lista vem de GET /api/atleta/etapas, já recortada pela categoria da
// sessão na API: aqui o atleta só escolhe pelo ID, e o detalhe é lido de
// novo a cada troca. Canceladas e publicadas ficam na lista com o estado
// explícito — são estados navegáveis, não disponibilidade escondida.

type Props = {
  etapas: readonly EtapaDoAdmin[];
  selecionadaId: string | null;
  agora: Date;
  desabilitada: boolean;
  aoSelecionar: (etapaId: string) => void;
};

export function SeletorDeEtapas({
  etapas,
  selecionadaId,
  agora,
  desabilitada,
  aoSelecionar,
}: Props) {
  return (
    <div
      role="group"
      aria-label="Etapas da sua categoria"
      className="flex flex-col gap-space-2"
    >
      {etapas.map((etapa) => {
        const ativa = etapa.id === selecionadaId;
        const resumo = formatarResumoDaEtapa(etapa.inicio);
        const situacao = rotuloDoEstadoEfetivo(
          estadoEfetivoDaEtapa(etapa, agora),
        );

        return (
          <button
            key={etapa.id}
            type="button"
            aria-pressed={ativa}
            aria-label={`${etapa.titulo} · ${resumo ?? 'data a confirmar'} · ${situacao}`}
            disabled={desabilitada}
            onClick={() => aoSelecionar(etapa.id)}
            className={cx(
              'siena-press flex min-h-[44px] w-full flex-col gap-1 rounded-lg border p-space-4 text-left disabled:cursor-not-allowed disabled:opacity-60',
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
            <span className="flex flex-wrap items-center gap-x-space-3 gap-y-1 font-body text-body-sm text-on-surface-variant tabular-nums">
              {resumo !== null && <span>{resumo}</span>}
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
