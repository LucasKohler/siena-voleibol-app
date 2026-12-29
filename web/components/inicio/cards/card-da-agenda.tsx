import Link from 'next/link';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import {
  CardIndisponivel,
  CarregandoCard,
  type EstadoDoCard,
} from './estado-do-card';
import {
  formatarDia,
  formatarDiaDoMes,
  formatarTituloDaAgendaNoSiena,
} from '../formato';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

// Posição 4 da Home (D2): próximos eventos acessíveis à categoria. A fonte
// própria (GET /api/atleta/agenda/proximos) preenche até três itens em ordem
// cronológica com tipo, título, data e destino interno seguro. A seção mensal
// segue o protótipo Stitch (mês de referência + lista com selo de data), e
// depois de uma consulta bem-sucedida — com itens ou sem nenhum — oferece
// "Ver agenda" em /agenda; na falha, oferece nova tentativa em vez do link.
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
  { icone: NomeDeIcone; rotulo: string; selo: string; iconeClasse: string }
> = {
  treino: {
    icone: 'assignment',
    rotulo: 'Treino',
    selo: 'bg-info-suave text-info',
    iconeClasse: 'text-info',
  },
  competicao: {
    icone: 'emoji_events',
    rotulo: 'Competição',
    selo: 'bg-carmim-100 text-carmim-600',
    iconeClasse: 'text-carmim-600',
  },
  aniversario: {
    icone: 'cake',
    rotulo: 'Aniversário',
    selo: 'bg-ouro-suave text-ouro',
    iconeClasse: 'text-ouro',
  },
  evento: {
    icone: 'event',
    rotulo: 'Evento',
    selo: 'bg-info-suave text-info',
    iconeClasse: 'text-info',
  },
};

// O destino chega resolvido, mas ainda é dado de fora: só vira link depois de
// o parser de URL confirmar que ele permanece na origem interna. O prefixo
// sozinho não basta porque tabulações e quebras de linha são descartadas e a
// barra invertida vira barra ("/\t/fora.invalid" abriria outra origem), e ".."
// normalizado pode deixar o caminho começando com "//". Sem confirmação, o
// evento continua legível, apenas sem link.
const ORIGEM_INTERNA = 'http://interno.siena.invalid';

function destinoSeguro(destino: string): string | null {
  if (!destino.startsWith('/') || destino.startsWith('//')) {
    return null;
  }
  for (const caractere of destino) {
    const codigo = caractere.charCodeAt(0);
    if (codigo < 0x20 || codigo === 0x7f) {
      return null;
    }
  }
  if (destino.includes('\\')) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(destino, ORIGEM_INTERNA);
  } catch {
    return null;
  }
  if (url.origin !== ORIGEM_INTERNA || url.pathname.startsWith('//')) {
    return null;
  }
  // Separadores codificados não mudam a autoridade para o parser, mas não
  // pertencem a nenhuma rota conhecida do app.
  if (/%2f|%5c/i.test(url.pathname)) {
    return null;
  }

  // Devolve a forma que o navegador vai abrir, já normalizada pelo parser.
  return `${url.pathname}${url.search}${url.hash}`;
}

type Props = {
  estado: EstadoDoCard<AgendaDoInicio>;
};

const CLASSES_DO_CONTEINER =
  'flex flex-col gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4';

export function CardDaAgenda({ estado }: Props) {
  const itens =
    estado.estado === 'disponivel' ? estado.dados.itens.slice(0, 3) : [];
  const tituloDoMes =
    itens.length > 0
      ? formatarTituloDaAgendaNoSiena(itens.map((item) => item.inicio))
      : null;

  return (
    <section
      aria-labelledby="card-agenda"
      data-card="agenda"
      className="flex flex-col gap-space-3"
    >
      <h2 id="card-agenda" className="sr-only">
        Agenda
      </h2>

      {estado.estado === 'vazio' && (
        <div className={CLASSES_DO_CONTEINER}>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Nenhum evento para mostrar.
          </p>
          <Link
            href="/agenda"
            className="siena-press inline-flex min-h-[44px] w-fit items-center font-label text-label-lg text-carmim-600"
          >
            Ver agenda
          </Link>
        </div>
      )}

      {estado.estado === 'carregando' && (
        <div className={CLASSES_DO_CONTEINER}>
          <CarregandoCard />
        </div>
      )}

      {estado.estado === 'indisponivel' && (
        <div className={CLASSES_DO_CONTEINER}>
          <CardIndisponivel aoTentarNovamente={estado.aoTentarNovamente} />
        </div>
      )}

      {estado.estado === 'disponivel' && itens.length === 0 && (
        <div className={CLASSES_DO_CONTEINER}>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Nenhum evento para mostrar.
          </p>
          <Link
            href="/agenda"
            className="siena-press inline-flex min-h-[44px] w-fit items-center font-label text-label-lg text-carmim-600"
          >
            Ver agenda
          </Link>
        </div>
      )}

      {estado.estado === 'disponivel' && itens.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-space-3">
            <h3 className="font-headline text-headline-md text-on-surface">
              {tituloDoMes}
            </h3>
            <Link
              href="/agenda"
              className="siena-press inline-flex min-h-[44px] items-center gap-1 font-label text-label-lg text-carmim-600"
            >
              Ver agenda
              <Icone nome="chevron_right" className="text-[18px]" />
            </Link>
          </div>
          <ul className="flex flex-col divide-y divide-outline overflow-hidden rounded-lg border border-outline bg-surface-container">
            {itens.map((item) => {
              const apresentacao = APRESENTACAO_DO_TIPO[item.tipo];
              const destino = destinoSeguro(item.destino);
              const diaDoMes = formatarDiaDoMes(item.inicio);
              const dataCompleta = formatarDia(item.inicio);
              const conteudo = (
                <>
                  <span
                    className={cx(
                      'flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-sm',
                      apresentacao.selo,
                    )}
                  >
                    {diaDoMes !== null && diaDoMes.mes !== '' ? (
                      <>
                        <span className="font-headline text-[16px] leading-none tabular-nums">
                          {diaDoMes.dia}
                        </span>
                        <span className="mt-0.5 font-label text-[10px] uppercase leading-none">
                          {diaDoMes.mes}
                        </span>
                      </>
                    ) : (
                      <Icone
                        nome={apresentacao.icone}
                        className="text-[18px]"
                      />
                    )}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-center gap-1.5">
                      <Icone
                        nome={apresentacao.icone}
                        className={cx(
                          'text-[16px]',
                          apresentacao.iconeClasse,
                        )}
                      />
                      <span className="truncate font-label text-label-lg text-on-surface">
                        {item.titulo}
                      </span>
                    </span>
                    <span className="truncate font-body text-body-sm text-on-surface-variant">
                      <time
                        dateTime={item.inicio}
                        className="tabular-nums"
                      >
                        {dataCompleta}
                      </time>
                      {' · '}
                      {apresentacao.rotulo}
                      {item.local ? ` · ${item.local}` : ''}
                    </span>
                  </span>
                </>
              );

              return (
                <li key={item.id}>
                  {destino === null ? (
                    <span className="flex min-h-[64px] items-center gap-space-3 p-space-4">
                      {conteudo}
                    </span>
                  ) : (
                    <Link
                      href={destino}
                      className="siena-press flex min-h-[64px] items-center gap-space-3 p-space-4"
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
        </>
      )}
    </section>
  );
}
