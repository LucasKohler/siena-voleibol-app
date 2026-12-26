import type { ReactNode } from 'react';
import { Icone } from '@/components/ui/icone';
import { GRUPOS_DAS_POSICOES, type EtapaDoAdmin } from './etapa-admin-api';
import {
  formatarDataEHoraAbsoluta,
  formatarInicioDaEtapa,
} from './formato';
import { SeloDeEstado } from './selo-de-estado';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

// Detalhe da etapa selecionada em B04: liga, título, situação efetiva, data e
// hora, local, prazo da disponibilidade, previsão de publicação e vagas dos
// seis grupos, tudo do DTO devolvido pela API. O slot `acoes` recebe editar e
// cancelar ligados à revisão desta etapa, sem remontar o cartão; a etapa
// cancelada não recebe ações e conserva o registro exibido.

type Props = {
  etapa: EtapaDoAdmin;
  agora: Date;
  acoes?: ReactNode;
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

export function DetalheDaEtapa({ etapa, agora, acoes }: Props) {
  return (
    <section
      aria-label="Detalhe da etapa"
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
          valor={formatarInicioDaEtapa(etapa.inicio, agora)}
        />
        <LinhaDeInformacao
          icone="location_on"
          rotulo="Local"
          valor={etapa.local}
        />
        <LinhaDeInformacao
          icone="schedule"
          rotulo="Prazo da disponibilidade"
          valor={formatarDataEHoraAbsoluta(etapa.prazoDisponibilidade)}
        />
        <LinhaDeInformacao
          icone="timer"
          rotulo="Previsão de publicação"
          valor={formatarDataEHoraAbsoluta(etapa.previsaoPublicacao)}
        />
      </div>

      <div className="flex flex-col gap-space-2 border-t border-outline pt-space-3">
        <h3 className="flex items-center gap-space-2 font-title text-title-lg text-on-surface">
          <Icone nome="groups" className="text-[20px] text-on-surface-variant" />
          Vagas por grupo
        </h3>
        <ul className="grid grid-cols-2 gap-x-space-3 gap-y-space-2">
          {GRUPOS_DAS_POSICOES.map((grupo) => (
            <li
              key={grupo.valor}
              className="flex items-baseline justify-between gap-space-2 font-body text-body-sm text-on-surface-variant"
            >
              <span>{grupo.rotulo}</span>
              <span className="font-label text-label-lg text-on-surface tabular-nums">
                {etapa.vagas[grupo.valor]}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {acoes}
    </section>
  );
}
