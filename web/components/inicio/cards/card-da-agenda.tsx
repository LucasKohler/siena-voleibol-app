import Link from 'next/link';
import { Icone } from '@/components/ui/icone';
import { CardBase } from './card-base';
import {
  CardIndisponivel,
  CarregandoCard,
  type EstadoDoCard,
} from './estado-do-card';
import { formatarDia } from '../formato';

// Posição 4 da Home (D2): próximos eventos acessíveis à categoria. A Change 3
// entrega o estado vazio; o módulo de agenda preenche até três itens em ordem
// cronológica com tipo, título, data e destino interno seguro. "Ver agenda"
// abre /agenda quando o módulo existir.
export type TipoDaAgenda = 'treino' | 'competicao' | 'aniversario' | 'evento';

export type ItemDaAgendaDoInicio = {
  id: string;
  tipo: TipoDaAgenda;
  titulo: string;
  /** Instante do evento em UTC. */
  inicio: string;
  local?: string | null;
  /** Destino interno já resolvido pela autorização do módulo. */
  destino: string;
};

export type AgendaDoInicio = {
  itens: ItemDaAgendaDoInicio[];
};

const APRESENTACAO_DO_TIPO: Record<
  TipoDaAgenda,
  { icone: string; rotulo: string }
> = {
  treino: { icone: 'assignment', rotulo: 'Treino' },
  competicao: { icone: 'emoji_events', rotulo: 'Competição' },
  aniversario: { icone: 'cake', rotulo: 'Aniversário' },
  evento: { icone: 'event', rotulo: 'Evento' },
};

function destinoSeguro(destino: string): string | null {
  if (!destino.startsWith('/') || destino.startsWith('//')) {
    return null;
  }
  return destino;
}

type Props = {
  estado: EstadoDoCard<AgendaDoInicio>;
};

export function CardDaAgenda({ estado }: Props) {
  const itens =
    estado.estado === 'disponivel' ? estado.dados.itens.slice(0, 3) : [];

  return (
    <CardBase
      id="card-agenda"
      cartao="agenda"
      titulo="Agenda"
      icone="calendar_today"
    >
      {estado.estado === 'vazio' && (
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Nenhum evento para mostrar.
        </p>
      )}
      {estado.estado === 'carregando' && <CarregandoCard />}
      {estado.estado === 'indisponivel' && (
        <CardIndisponivel aoTentarNovamente={estado.aoTentarNovamente} />
      )}
      {estado.estado === 'disponivel' && (
        <div className="flex flex-col gap-space-2">
          {itens.length === 0 ? (
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Nenhum evento para mostrar.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-outline">
              {itens.map((item) => {
                const apresentacao = APRESENTACAO_DO_TIPO[item.tipo];
                const destino = destinoSeguro(item.destino);
                const conteudo = (
                  <>
                    <span className="flex min-w-[48px] flex-col items-center justify-center rounded-sm bg-surface-container-low px-space-1 py-space-1 text-on-surface">
                      <Icone
                        nome={apresentacao.icone}
                        className="text-[16px] text-carmim-600"
                      />
                      <span className="font-label text-[11px] font-bold tabular-nums">
                        {formatarDia(item.inicio)}
                      </span>
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-label text-label-lg text-on-surface">
                        {item.titulo}
                      </span>
                      <span className="truncate font-body text-body-sm text-on-surface-variant">
                        {apresentacao.rotulo}
                        {item.local ? ` · ${item.local}` : ''}
                      </span>
                    </span>
                  </>
                );

                return (
                  <li key={item.id}>
                    {destino === null ? (
                      <span className="flex min-h-[56px] items-center gap-space-3 py-space-2">
                        {conteudo}
                      </span>
                    ) : (
                      <Link
                        href={destino}
                        className="siena-press flex min-h-[56px] items-center gap-space-3 py-space-2"
                      >
                        {conteudo}
                        <Icone
                          nome="chevron_right"
                          className="ml-auto text-[20px] text-on-surface-variant"
                        />
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <Link
            href="/agenda"
            className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
          >
            Ver agenda
          </Link>
        </div>
      )}
    </CardBase>
  );
}
