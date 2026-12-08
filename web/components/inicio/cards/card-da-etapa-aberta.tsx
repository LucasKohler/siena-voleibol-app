import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import { CardBase } from './card-base';
import {
  CardIndisponivel,
  CarregandoCard,
  type EstadoDoCard,
} from './estado-do-card';
import { formatarDia } from '../formato';

// Posição 3 da Home (D2): próxima etapa da categoria aberta para
// disponibilidade. A Change 3 entrega o estado vazio; o módulo de ligas preenche
// `disponivel` com título, início, local, prazo e a situação do próprio atleta.
// O destino /convocacoes leva a etapa selecionada quando a rota existir.
export type SituacaoDaEtapa = 'pendente' | 'disponivel' | 'indisponivel';

export type EtapaAbertaDoInicio = {
  id: string;
  titulo: string;
  /** Instante de início em UTC. */
  inicio: string;
  local: string;
  /** Prazo de resposta em UTC. */
  prazo: string;
  situacao: SituacaoDaEtapa;
};

const ROTULOS_DA_SITUACAO: Record<SituacaoDaEtapa, string> = {
  pendente: 'Aguardando resposta',
  disponivel: 'Disponível para resposta',
  indisponivel: 'Resposta indisponível',
};

const CLASSES_DA_SITUACAO: Record<SituacaoDaEtapa, string> = {
  pendente: 'bg-atencao-suave text-atencao',
  disponivel: 'bg-sucesso-suave text-sucesso',
  indisponivel: 'bg-surface-container-low text-on-surface-variant',
};

type Props = {
  estado: EstadoDoCard<EtapaAbertaDoInicio>;
};

export function CardDaEtapaAberta({ estado }: Props) {
  return (
    <CardBase
      id="card-etapa-aberta"
      cartao="etapa-aberta"
      titulo="Etapa aberta"
      icone="emoji_events"
      href={estado.estado === 'disponivel' ? '/convocacoes' : undefined}
    >
      {estado.estado === 'vazio' && (
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Nenhuma etapa aberta para mostrar.
        </p>
      )}
      {estado.estado === 'carregando' && <CarregandoCard />}
      {estado.estado === 'indisponivel' && (
        <CardIndisponivel aoTentarNovamente={estado.aoTentarNovamente} />
      )}
      {estado.estado === 'disponivel' && (
        <div className="flex flex-col gap-space-2">
          <span className="font-title text-title-lg text-on-surface">
            {estado.dados.titulo}
          </span>
          <span className="flex items-center gap-1 font-body text-body-sm text-on-surface-variant">
            <Icone nome="location_on" className="text-[16px]" />
            {estado.dados.local} · {formatarDia(estado.dados.inicio)}
          </span>
          <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
            Responda até {formatarDia(estado.dados.prazo)}
          </span>
          <span
            className={cx(
              'inline-flex min-h-[32px] w-fit items-center rounded-full px-space-3 font-label text-label-lg',
              CLASSES_DA_SITUACAO[estado.dados.situacao],
            )}
          >
            {ROTULOS_DA_SITUACAO[estado.dados.situacao]}
          </span>
        </div>
      )}
    </CardBase>
  );
}
