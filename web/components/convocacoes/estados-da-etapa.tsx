import { Icone } from '@/components/ui/icone';
import type { EtapaDoAdmin } from '../admin/etapas/etapa-admin-api';
import type { DisponibilidadeDoAtleta } from './convocacoes-api';

// Estados terminais da etapa, já despachados pela página a partir do
// estado efetivo da API — é aqui que a 5.4 pluga a lista de A16 sem mexer
// no despacho: `EstadoPublicado` recebe o mesmo detalhe que A15/A17 já
// leem e hoje só afirma a publicação e a resposta do titular, sem nenhum
// nome de convocado (a lista tem leitura própria e entra na 5.4).
// `EstadoCancelado` preserva o histórico: afirma o cancelamento e a
// resposta que o titular tiver registrado, sem disponibilidade nem lista.

type Props = {
  etapa: EtapaDoAdmin;
  disponibilidade: DisponibilidadeDoAtleta | null;
};

function linhaDaResposta(
  disponibilidade: DisponibilidadeDoAtleta | null,
): string | null {
  if (disponibilidade === null) {
    return null;
  }
  return disponibilidade.disponivel
    ? 'Sua resposta registrada: disponível'
    : 'Sua resposta registrada: indisponível';
}

export function EstadoPublicado({ etapa, disponibilidade }: Props) {
  const resposta = linhaDaResposta(disponibilidade);

  return (
    <section className="flex flex-col items-center gap-space-4 py-space-4 text-center">
      <div className="flex h-24 w-24 items-center justify-center rounded-full border border-outline bg-surface-container">
        <Icone nome="campaign" className="text-[40px] text-info" />
      </div>
      <span className="rounded-full bg-info-suave px-space-3 py-1 font-label text-[11px] font-extrabold tracking-wider text-info uppercase">
        Publicada
      </span>
      <div className="flex flex-col gap-space-2">
        <h2 className="font-headline text-headline-md text-on-surface">
          Lista publicada
        </h2>
        <p className="max-w-[300px] font-body text-body-lg text-pretty text-on-surface-variant">
          A lista de convocados de {etapa.titulo} foi publicada pela
          comissão.
        </p>
        {resposta !== null && (
          <p role="status" className="font-body text-body-sm text-on-surface-variant">
            {resposta}
          </p>
        )}
      </div>
    </section>
  );
}

export function EstadoCancelado({ etapa, disponibilidade }: Props) {
  const resposta = linhaDaResposta(disponibilidade);

  return (
    <section className="flex flex-col items-center gap-space-4 py-space-4 text-center">
      <div className="flex h-24 w-24 items-center justify-center rounded-full border border-outline bg-surface-container">
        <Icone nome="event_busy" className="text-[40px] text-carmim-600" />
      </div>
      <span className="rounded-full bg-surface-container-low px-space-3 py-1 font-label text-[11px] font-extrabold tracking-wider text-on-surface-variant uppercase">
        Cancelada
      </span>
      <div className="flex flex-col gap-space-2">
        <h2 className="font-headline text-headline-md text-on-surface">
          Etapa cancelada
        </h2>
        <p className="max-w-[300px] font-body text-body-lg text-pretty text-on-surface-variant">
          A etapa {etapa.titulo} foi cancelada pela comissão. O registro é
          preservado, mas não há disponibilidade nem lista para ela.
        </p>
        {resposta !== null && (
          <p role="status" className="font-body text-body-sm text-on-surface-variant">
            {resposta}
          </p>
        )}
      </div>
    </section>
  );
}
