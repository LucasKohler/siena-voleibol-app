import { Icone } from '@/components/ui/icone';
import {
  estadoEfetivoDaEtapa,
  type EtapaDoAdmin,
} from '../etapas/etapa-admin-api';
import { formatarDataEHoraAbsoluta } from '../etapas/formato';
import { SeloDeEstado } from '../etapas/selo-de-estado';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

// Contexto da etapa escolhida em B05: liga, título, situação efetiva pelo
// prazo, início, local, prazo da disponibilidade e previsão de publicação,
// tudo do DTO de B04 já lido na lista da categoria. As vagas vivem nas
// seções de grupo, com as cotas da API de candidatos. A nota final explicita
// o que vale para a seleção preparada em cada situação; publicada e
// cancelada não oferecem seleção para publicação.

type Props = {
  etapa: EtapaDoAdmin;
  agora: Date;
};

function LinhaDeInformacao({
  icone,
  rotulo,
  valor,
}: {
  icone: NomeDeIcone;
  rotulo: string;
  valor: string | null;
}) {
  if (valor === null) {
    return null;
  }

  return (
    <div className="flex items-start gap-space-3">
      <Icone
        nome={icone}
        className="mt-0.5 text-[20px] text-on-surface-variant"
      />
      <div className="flex min-w-0 flex-col">
        <span className="font-label text-label-sm uppercase text-on-surface-variant">
          {rotulo}
        </span>
        <span className="font-body text-body-lg text-on-surface tabular-nums">
          {valor}
        </span>
      </div>
    </div>
  );
}

export function ContextoDaEtapa({ etapa, agora }: Props) {
  const estadoEfetivo = estadoEfetivoDaEtapa(etapa, agora);
  const prazo = formatarDataEHoraAbsoluta(etapa.prazoDisponibilidade);

  return (
    <section
      aria-label="Contexto da etapa"
      className="flex flex-col gap-space-4 rounded-lg border border-outline bg-surface-container p-space-4 shadow-sm"
    >
      <div className="flex flex-col gap-space-2">
        <span className="font-label text-label-sm uppercase text-carmim-600">
          {etapa.liga}
        </span>
        <div className="flex flex-wrap items-start justify-between gap-space-3">
          <h2 className="min-w-0 font-headline text-headline-md text-on-surface">
            {etapa.titulo}
          </h2>
          <SeloDeEstado etapa={etapa} agora={agora} />
        </div>
      </div>

      <div className="flex flex-col gap-space-3">
        <LinhaDeInformacao
          icone="calendar_today"
          rotulo="Data e hora"
          valor={formatarDataEHoraAbsoluta(etapa.inicio)}
        />
        <LinhaDeInformacao
          icone="location_on"
          rotulo="Local"
          valor={etapa.local}
        />
        <LinhaDeInformacao
          icone="schedule"
          rotulo="Prazo da disponibilidade"
          valor={prazo}
        />
        <LinhaDeInformacao
          icone="timer"
          rotulo="Previsão de publicação"
          valor={formatarDataEHoraAbsoluta(etapa.previsaoPublicacao)}
        />
      </div>

      {estadoEfetivo === 'aberta' && (
        <p className="border-t border-outline pt-space-3 font-body text-body-sm text-on-surface-variant text-pretty">
          Disponibilidade aberta{prazo !== null ? ` até ${prazo}` : ''}. Os
          disponíveis ainda podem mudar; a publicação da lista acontece após
          o encerramento.
        </p>
      )}
      {estadoEfetivo === 'aguardando_lista' && (
        <p className="border-t border-outline pt-space-3 font-body text-body-sm text-on-surface-variant text-pretty">
          Disponibilidade encerrada. Monte a seleção dentro das vagas de cada
          grupo.
        </p>
      )}
      {estadoEfetivo === 'publicada' && (
        <p className="border-t border-outline pt-space-3 font-body text-body-sm text-on-surface-variant text-pretty">
          Lista publicada para esta etapa. A seleção não pode ser alterada
          aqui.
        </p>
      )}
      {estadoEfetivo === 'cancelada' && (
        <p className="border-t border-outline pt-space-3 font-body text-body-sm text-on-surface-variant text-pretty">
          Etapa cancelada, com o histórico preservado. A seleção não está
          disponível.
        </p>
      )}
    </section>
  );
}
