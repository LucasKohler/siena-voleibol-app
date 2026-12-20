import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import InicioDaCategoria from '../app/(atleta)/inicio/page';
import { CardDaAgenda } from '../components/inicio/cards/card-da-agenda';
import { PaginaInicio } from '../components/inicio/pagina-inicio';

// Testes de A07/A08 (spec inicio-atleta → "Home da categoria aprovada" e
// "Atalhos da Home"; design D2 e screens/a07-inicio-competicao/ e
// screens/a08-inicio-base/):
//
//   - as quatro categorias veem a própria identidade, o naipe e o nível
//     corretos, com a variante Competição (A07) ou Base (A08);
//   - a Home lê GET /api/atleta/inicio de mesma origem, sem cache e sem enviar
//     categoria na URL;
//   - os quatro cards aparecem na ordem estável; as posições sem módulo seguem
//     vazias e o card Próximo treino lê a fonte própria, com estados de
//     carregamento, vazio, disponível com o ID no destino e erro isolado;
//   - o card Próximo treino revalida ao voltar de A13 e atualiza a resposta do
//     mesmo treino;
//   - o card Etapa aberta lê a lista e confirma cada candidata no detalhe da
//     API de atleta, desempata por início e ID, não expõe etapa alheia nem a
//     que fecha entre lista e detalhe, e mostra a resposta do titular com o
//     destino direto /convocacoes?etapa=<uuid>;
//   - o card Agenda (tarefa 4.2) lê GET /api/atleta/agenda/proximos na fonte
//     própria, limita a três itens nas origens treino/evento/competicao com
//     os destinos da API, mostra o vazio com "Ver agenda" após o sucesso,
//     isola a falha com nova tentativa e revalida ao voltar para a Home;
//   - com a Home visível e sem evento de janela, ao vencer o prazo da etapa
//     exibida o link vencido some e a seguinte elegível entra pela
//     reconsulta (ou o vazio), preservando os demais cards;
//   - o sino abre A21, o escudo abre A18 e o resumo abre A22, com alvos de
//     44×44 px;
//   - sessão recusada volta ao login, sessão sem o papel de atleta ativo mostra
//     o bloqueio e uma falha de consulta é distinguível do vazio, com nova
//     tentativa;
//   - o card Agenda só cria link quando o destino continua interno depois da
//     normalização do parser de URL; entrada inválida segue legível sem link.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type CategoriaDaHome = {
  id: string;
  name: string;
  gender: string;
  level: string;
};

type ResumoDaHome = {
  athlete: {
    name: string;
    primary_position: string;
    secondary_position: string | null;
    jersey_number: number | null;
  };
  category: CategoriaDaHome;
  frequencia_treinos_percentual?: number | null;
  charges?: {
    open: { count: number; total_cents: number };
    overdue: { count: number; total_cents: number };
  };
};

type Chamada = { url: string; init?: RequestInit };

type EtapaBruta = {
  id: string;
  categoria: string;
  liga: string;
  titulo: string;
  inicio: string;
  local: string;
  prazo_disponibilidade: string;
  previsao_publicacao: string;
  estado: string;
  revisao: number;
  vagas: Record<string, number>;
};

type DisponibilidadeDaApi = { disponivel: boolean; revisao: number };

const ATLETA = {
  name: 'Rafael Moura',
  primary_position: 'Levantador',
  secondary_position: 'Central',
  jersey_number: 7,
};

const ETAPA_MENOR_ID = '00000000-0000-4000-8000-000000000021';
const ETAPA_MAIOR_ID = '00000000-0000-4000-8000-000000000022';
const ETAPA_ALHEIA_ID = '00000000-0000-4000-8000-000000000020';
const ETAPA_QUE_FECHA_ID = '00000000-0000-4000-8000-000000000031';
const ETAPA_SEGUINTE_ID = '00000000-0000-4000-8000-000000000032';

function instanteDaDataCivil(dataCivil: string, hora = '12:00'): string {
  return new Date(`${dataCivil}T${hora}:00-03:00`).toISOString();
}

function emDias(dias: number, hora = '12:00'): string {
  const agora = new Date();
  const base = new Date(
    Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate() + dias),
  );
  return instanteDaDataCivil(base.toISOString().slice(0, 10), hora);
}

const VAGAS_DA_ETAPA = {
  setter: 2,
  outside_hitter: 3,
  middle_blocker: 2,
  opposite: 1,
  libero: 1,
  unassigned: 0,
};

function etapaBruta(
  id: string,
  titulo: string,
  ajustes: Partial<EtapaBruta> = {},
): EtapaBruta {
  return {
    id,
    categoria: 'masc_comp',
    liga: 'Liga Gaúcha 2026',
    titulo,
    inicio: emDias(10, '19:30'),
    local: 'Ginásio La Salle · Canoas',
    prazo_disponibilidade: emDias(7, '12:00'),
    previsao_publicacao: emDias(8, '08:00'),
    estado: 'open_availability',
    revisao: 1,
    vagas: { ...VAGAS_DA_ETAPA },
    ...ajustes,
  };
}

const TREINO_DA_HOME = {
  id: '11111111-1111-4111-8111-111111111111',
  inicio: '2026-11-18T22:30:00Z',
  fim: '2026-11-19T00:30:00Z',
  local: 'Ginásio Siena · Quadra 1',
  resposta: 'pending' as const,
  prazo_resposta: '2099-11-18T19:30:00Z',
};

const ITEM_TREINO_DA_AGENDA = {
  id: '77777777-7777-4777-8777-777777777777',
  tipo: 'treino',
  titulo: 'Treino da agenda da Home',
  inicio: '2026-11-18T22:30:00Z',
  local: 'Ginásio Siena · Quadra 1',
  destino: '/treino?treino=77777777-7777-4777-8777-777777777777',
};

const ITEM_EVENTO_DA_AGENDA = {
  id: '88888888-8888-4888-8888-888888888888',
  tipo: 'evento',
  titulo: 'Evento da agenda da Home',
  inicio: '2026-11-20T22:00:00Z',
  local: 'Sede do clube',
  destino: '/agenda?evento=88888888-8888-4888-8888-888888888888',
};

const ITEM_COMPETICAO_DA_AGENDA = {
  id: '99999999-9999-4999-8999-999999999999',
  tipo: 'competicao',
  titulo: 'Etapa da agenda da Home',
  inicio: '2026-11-22T13:00:00Z',
  local: 'Quadra da Liga',
  destino: '/convocacoes?etapa=99999999-9999-4999-8999-999999999999',
};

const ITEM_QUARTO_DA_AGENDA = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  tipo: 'treino',
  titulo: 'Quarto item da agenda oculto',
  inicio: '2026-11-25T22:30:00Z',
  local: 'Ginásio Siena · Quadra 2',
  destino: '/treino?treino=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};

const CATEGORIAS: Array<{
  categoria: CategoriaDaHome;
  variante: 'competicao' | 'base';
  rotulo: string;
  avatar: string;
}> = [
  {
    categoria: {
      id: 'masc_comp',
      name: 'Masculino Competição',
      gender: 'male',
      level: 'competition',
    },
    variante: 'competicao',
    rotulo: 'Competição · Masculino',
    avatar: 'bg-carmim-600',
  },
  {
    categoria: {
      id: 'masc_base',
      name: 'Masculino Base',
      gender: 'male',
      level: 'base',
    },
    variante: 'base',
    rotulo: 'Base · Masculino',
    avatar: 'bg-avatar-petroleo',
  },
  {
    categoria: {
      id: 'fem_comp',
      name: 'Feminino Competição',
      gender: 'female',
      level: 'competition',
    },
    variante: 'competicao',
    rotulo: 'Competição · Feminino',
    avatar: 'bg-carmim-600',
  },
  {
    categoria: {
      id: 'fem_base',
      name: 'Feminino Base',
      gender: 'female',
      level: 'base',
    },
    variante: 'base',
    rotulo: 'Base · Feminino',
    avatar: 'bg-avatar-petroleo',
  },
];

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  status: 200,
  resposta: undefined as unknown,
  proximoStatus: 200,
  proximoResposta: null as unknown,
  proximoAdiado: false,
  respostaStatus: 200,
  respostaAdiada: false,
  respostaCorpo: undefined as unknown,
  agendaStatus: 200,
  agendaResposta: undefined as unknown,
  notificacoesStatus: 200,
  naoLidas: 0,
  etapas: [] as EtapaBruta[],
  disponibilidades: {} as Record<string, DisponibilidadeDaApi | null>,
  etapasStatus: 200,
  disponibilidadeFechadaNoDetalhe: {} as Record<string, boolean>,
  chamadas: [] as Chamada[],
}));

let liberarProximoAdiado: (() => void) | null = null;
let liberarRespostaAdiada: (() => void) | null = null;

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: (destino: string) => {
      cenario.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/inicio',
}));

function responderHome(categoria: CategoriaDaHome): ResumoDaHome {
  return {
    athlete: ATLETA,
    category: categoria,
  };
}

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function chamadasPara(caminho: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => urlDaChamada(chamada).pathname === caminho,
  );
}

function chamadasDeDetalheDaEtapa(id: string): Chamada[] {
  return chamadasPara(`/api/atleta/etapas/${encodeURIComponent(id)}`);
}

// Categoria que o backend simulado deriva da sessão: a do resumo da Home.
function categoriaDaSessaoSimulada(): string {
  const resposta = cenario.resposta as ResumoDaHome | undefined;
  return resposta?.category?.id ?? CATEGORIAS[0].categoria.id;
}

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.status = 200;
  cenario.resposta = responderHome(CATEGORIAS[0].categoria);
  cenario.proximoStatus = 200;
  cenario.proximoResposta = null;
  cenario.proximoAdiado = false;
  cenario.respostaStatus = 200;
  cenario.respostaAdiada = false;
  cenario.respostaCorpo = undefined;
  cenario.agendaStatus = 200;
  cenario.agendaResposta = { itens: [] };
  cenario.notificacoesStatus = 200;
  cenario.naoLidas = 0;
  cenario.etapas = [];
  cenario.disponibilidades = {};
  cenario.etapasStatus = 200;
  cenario.disponibilidadeFechadaNoDetalhe = {};
  cenario.chamadas.length = 0;
  liberarProximoAdiado = null;
  liberarRespostaAdiada = null;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/atleta/inicio' && metodo === 'GET') {
        return new Response(
          cenario.status === 200 ? JSON.stringify(cenario.resposta) : null,
          {
            status: cenario.status,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (url.pathname === '/api/atleta/treinos/proximo' && metodo === 'GET') {
        if (cenario.proximoAdiado) {
          cenario.proximoAdiado = false;
          return new Promise<Response>((resolve) => {
            liberarProximoAdiado = () => {
              resolve(
                new Response(
                  cenario.proximoStatus === 200
                    ? JSON.stringify(cenario.proximoResposta)
                    : null,
                  {
                    status: cenario.proximoStatus,
                    headers: { 'Content-Type': 'application/json' },
                  },
                ),
              );
            };
          });
        }
        return new Response(
          cenario.proximoStatus === 200
            ? JSON.stringify(cenario.proximoResposta)
            : null,
          {
            status: cenario.proximoStatus,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (
        /^\/api\/atleta\/treinos\/[^/]+\/resposta$/.test(url.pathname) &&
        metodo === 'PUT'
      ) {
        if (cenario.respostaStatus !== 200) {
          return new Response(null, { status: cenario.respostaStatus });
        }
        const corpo = JSON.parse(String(init?.body ?? '{}')) as {
          estado?: string;
          motivo?: string;
          observacao?: string;
        };
        const montarResposta = () =>
          new Response(
            JSON.stringify(
              cenario.respostaCorpo ?? {
                estado: corpo.estado,
                revisao: 1,
                motivo: corpo.motivo ?? null,
                observacao: corpo.observacao ?? null,
              },
            ),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        if (cenario.respostaAdiada) {
          cenario.respostaAdiada = false;
          return new Promise<Response>((resolve) => {
            liberarRespostaAdiada = () => resolve(montarResposta());
          });
        }
        return montarResposta();
      }

      if (url.pathname === '/api/atleta/agenda/proximos' && metodo === 'GET') {
        return new Response(
          cenario.agendaStatus === 200
            ? JSON.stringify(cenario.agendaResposta)
            : null,
          {
            status: cenario.agendaStatus,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      // Backend simulado da API de atleta: a lista recorta pela categoria
      // da sessão (a etapa alheia fica no banco, fora da resposta), na
      // ordem do banco de propósito — quem ordena e desempata na tela é o
      // cliente. O detalhe de outra categoria responde 404, como na API.
      if (url.pathname === '/api/atleta/etapas' && metodo === 'GET') {
        if (cenario.etapasStatus !== 200) {
          return new Response(null, { status: cenario.etapasStatus });
        }
        const categoria = categoriaDaSessaoSimulada();
        return new Response(
          JSON.stringify({
            etapas: cenario.etapas.filter(
              (etapa) => etapa.categoria === categoria,
            ),
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      const detalheDaEtapa =
        /^\/api\/atleta\/etapas\/([^/]+)$/.exec(url.pathname);
      if (detalheDaEtapa !== null && metodo === 'GET') {
        const id = decodeURIComponent(detalheDaEtapa[1] ?? '');
        const etapa = cenario.etapas.find((item) => item.id === id);
        if (
          etapa === undefined ||
          etapa.categoria !== categoriaDaSessaoSimulada()
        ) {
          return new Response(
            JSON.stringify({
              error: { code: 'not_found', message: 'etapa não encontrada' },
            }),
            {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        const disponibilidadeAberta =
          cenario.disponibilidadeFechadaNoDetalhe[id] !== true &&
          etapa.estado === 'open_availability' &&
          Date.now() < Date.parse(etapa.prazo_disponibilidade);
        return new Response(
          JSON.stringify({
            ...etapa,
            disponibilidade_aberta: disponibilidadeAberta,
            disponibilidade: cenario.disponibilidades[id] ?? null,
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
        return new Response(
          cenario.notificacoesStatus === 200
            ? JSON.stringify({
                notifications: [],
                next_cursor: null,
                latest_id: null,
                unread_count: cenario.naoLidas,
              })
            : null,
          {
            status: cenario.notificacoesStatus,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      throw new Error(
        `chamada inesperada na Home: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('A07/A08 · Início', () => {
  it('a rota /inicio monta a Home do atleta', () => {
    const html = renderToStaticMarkup(<InicioDaCategoria />);
    expect(html).toContain('Carregando sua Home');
  });

  it.each(CATEGORIAS)(
    'mostra a identidade e a variante de $categoria.name',
    async ({ categoria, variante, rotulo, avatar }) => {
      cenario.resposta = responderHome(categoria);
      const { container } = render(<PaginaInicio />);

      expect(
        await screen.findByRole('heading', { name: 'Rafael' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'Rafael Moura' }),
      ).toBeInTheDocument();
      expect(screen.getByText(rotulo)).toBeInTheDocument();
      expect(screen.getByText('Levantador · Central · #7')).toBeInTheDocument();

      const resumo = container.querySelector('[data-variante]');
      expect(resumo).not.toBeNull();
      expect(resumo).toHaveAttribute('data-variante', variante);

      const iniciais = screen.getByText('RM');
      expect(iniciais.className.split(' ')).toContain(avatar);
    },
  );

  it('cartão herói mostra barra e percentual de frequência quando o campo vem no resumo', async () => {
    cenario.resposta = {
      ...responderHome(CATEGORIAS[0].categoria),
      frequencia_treinos_percentual: 86,
    };
    const { container } = render(<PaginaInicio />);
    await screen.findByText('Rafael Moura');

    const heroi = container.querySelector('[data-variante]');
    expect(heroi).not.toBeNull();
    expect(heroi).toHaveClass('bg-noite');
    expect(screen.getByText('Frequência em treinos')).toBeInTheDocument();
    expect(screen.getByText('86%')).toBeInTheDocument();
    const barra = screen.getByRole('progressbar', {
      name: 'Frequência em treinos',
    });
    expect(barra).toHaveAttribute('aria-valuenow', '86');
    const preenchimento = barra.querySelector('.siena-bar-fill');
    expect(preenchimento).not.toBeNull();
    expect(preenchimento).toHaveStyle({ width: '86%' });
  });

  it.each([
    { caso: 'nulo', frequencia: null },
    { caso: 'ausente', frequencia: undefined },
  ])(
    'cartão herói omite a frequência com fallback limpo quando o campo é $caso',
    async ({ frequencia }) => {
      const base = responderHome(CATEGORIAS[0].categoria);
      cenario.resposta =
        frequencia === undefined
          ? base
          : { ...base, frequencia_treinos_percentual: frequencia };
      const { container } = render(<PaginaInicio />);
      await screen.findByText('Rafael Moura');

      const heroi = container.querySelector('[data-variante]');
      expect(heroi).not.toBeNull();
      expect(heroi?.textContent).not.toContain('%');
      expect(screen.queryByText('Frequência em treinos')).toBeNull();
      expect(screen.queryByRole('progressbar')).toBeNull();
    },
  );

  it('faixa de cobrança pendente destaca bg-carmim-100 / border-carmim-200 e abre /cobrancas', async () => {
    cenario.resposta = {
      ...responderHome(CATEGORIAS[0].categoria),
      charges: {
        open: { count: 2, total_cents: 14000 },
        overdue: { count: 1, total_cents: 5000 },
      },
    };
    render(<PaginaInicio />);
    await screen.findByText('Rafael Moura');

    expect(
      screen.getByText('Há pendências em seu nome'),
    ).toBeInTheDocument();
    expect(screen.getByText('2 cobranças em aberto')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*140,00 em aberto/)).toBeInTheDocument();
    expect(screen.getByText('1 cobrança atrasada')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*50,00 em atraso/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Cobranças' });
    expect(link).toHaveAttribute('href', '/cobrancas');
    expect(link).toHaveClass('bg-carmim-100', 'border-carmim-200');
  });

  it('pede o resumo de mesma origem, sem categoria no pedido e sem cache', async () => {
    render(<PaginaInicio />);
    await screen.findByText('Rafael Moura');

    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).pathname === '/api/atleta/inicio',
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A Home não consultou o resumo do atleta');
    }

    expect(urlDaChamada(chamada).search).toBe('');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('mostra os quatro cards na ordem estável, com as posições sem módulo vazias', async () => {
    const { container } = render(<PaginaInicio />);
    await screen.findByText('Rafael Moura');
    await screen.findByText('Nenhum treino para mostrar.');
    await screen.findByText('Nenhuma etapa aberta para mostrar.');

    const cards = Array.from(container.querySelectorAll('[data-card]'));
    expect(cards.map((card) => card.getAttribute('data-card'))).toEqual([
      'cobrancas',
      'proximo-treino',
      'etapa-aberta',
      'agenda',
    ]);

    expect(
      screen.getByRole('heading', { name: 'Próximo treino' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Etapa aberta' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Cobranças ainda indisponíveis.')).toBeInTheDocument();
    expect(screen.getByText('Nenhum treino para mostrar.')).toBeInTheDocument();
    expect(
      screen.getByText('Nenhuma etapa aberta para mostrar.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Nenhum evento para mostrar.')).toBeInTheDocument();
    // O vazio da Agenda é sucesso sem atividades (tarefa 4.2): oferece
    // "Ver agenda" em /agenda, sem nova tentativa.
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );

    // Nada do protótipo é simulado no estado vazio.
    expect(screen.queryByText(/R\$/)).toBeNull();
    expect(screen.queryByText(/Liga Gaúcha/)).toBeNull();
    expect(screen.queryByText(/19h30/)).toBeNull();
    expect(screen.queryByText('Tentar novamente')).toBeNull();
  });

  it('Próximo treino: consulta a fonte própria e abre o ID exibido', async () => {
    cenario.proximoResposta = TREINO_DA_HOME;
    render(<PaginaInicio />);

    expect(
      await screen.findByText(/18\/11\/2026 · 19h30 – 21h30/),
    ).toBeInTheDocument();
    expect(screen.getByText('Ginásio Siena · Quadra 1')).toBeInTheDocument();
    expect(screen.getByText('Aguardando resposta')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);

    const chamada = chamadasPara('/api/atleta/treinos/proximo')[0];
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A Home não consultou o próximo treino');
    }
    expect(urlDaChamada(chamada).search).toBe('');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('Próximo treino: sucesso sem treino futuro fica vazio e sem link', async () => {
    cenario.proximoResposta = null;
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Nenhum treino para mostrar.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Próximo treino' })).toBeNull();
    expect(
      screen.queryByText('Não foi possível carregar este card agora.'),
    ).toBeNull();
    expect(chamadasPara('/api/atleta/treinos/proximo')).toHaveLength(1);
  });

  it('Próximo treino: falha do módulo fica isolada e a nova tentativa não recarrega a Home', async () => {
    cenario.proximoStatus = 500;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(
      await screen.findByText('Não foi possível carregar este card agora.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Cobranças ainda indisponíveis.')).toBeInTheDocument();
    expect(screen.getByText('Nenhum evento para mostrar.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Próximo treino' })).toBeNull();

    const resumosAntes = chamadasPara('/api/atleta/inicio').length;
    expect(resumosAntes).toBe(1);

    cenario.proximoStatus = 200;
    cenario.proximoResposta = TREINO_DA_HOME;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(
      await screen.findByText(/18\/11\/2026 · 19h30 – 21h30/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);
    expect(chamadasPara('/api/atleta/inicio')).toHaveLength(resumosAntes);
    expect(screen.getByText('Cobranças ainda indisponíveis.')).toBeInTheDocument();
  });

  it('Próximo treino: "Eu vou" responde direto no card e mostra toast', async () => {
    cenario.proximoResposta = TREINO_DA_HOME;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Eu vou' }),
    );

    const caminhoDaResposta = `/api/atleta/treinos/${TREINO_DA_HOME.id}/resposta`;
    await waitFor(() => {
      expect(chamadasPara(caminhoDaResposta)).toHaveLength(1);
    });
    const chamada = chamadasPara(caminhoDaResposta)[0];
    expect(chamada?.init?.method).toBe('PUT');
    expect(JSON.parse(String(chamada?.init?.body))).toEqual({
      estado: 'going',
      revisao: 0,
    });
    expect(
      await screen.findByText('Presença confirmada'),
    ).toBeInTheDocument();
    expect(await screen.findByText('Confirmado')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eu vou' })).toBeNull();
  });

  it('Próximo treino: "Não vou" justifica a ausência no card e mostra toast', async () => {
    cenario.proximoResposta = TREINO_DA_HOME;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Não vou' }),
    );
    const folha = await screen.findByRole('dialog', {
      name: 'Justificar ausência',
    });

    await usuario.click(
      within(folha).getByRole('button', { name: 'Enviar justificativa' }),
    );
    expect(
      await within(folha).findByText(
        'Escolha um motivo para justificar a ausência.',
      ),
    ).toBeInTheDocument();
    expect(
      chamadasPara(`/api/atleta/treinos/${TREINO_DA_HOME.id}/resposta`),
    ).toHaveLength(0);

    await usuario.click(within(folha).getByRole('button', { name: 'Saúde' }));
    await usuario.type(
      within(folha).getByLabelText('Detalhes (opcional)'),
      'Consulta médica',
    );
    await usuario.click(
      within(folha).getByRole('button', { name: 'Enviar justificativa' }),
    );

    const caminhoDaResposta = `/api/atleta/treinos/${TREINO_DA_HOME.id}/resposta`;
    await waitFor(() => {
      expect(chamadasPara(caminhoDaResposta)).toHaveLength(1);
    });
    const chamada = chamadasPara(caminhoDaResposta)[0];
    expect(chamada?.init?.method).toBe('PUT');
    expect(JSON.parse(String(chamada?.init?.body))).toEqual({
      estado: 'absent',
      revisao: 0,
      motivo: 'saude',
      observacao: 'Consulta médica',
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(
      await screen.findByText('Ausência justificada'),
    ).toBeInTheDocument();
    expect(screen.getByText('Não vou')).toBeInTheDocument();
  });

  it('Próximo treino: a folha de ausência congela o treino aberto quando a revalidação troca o próximo', async () => {
    const treinoA = {
      ...TREINO_DA_HOME,
      revisao: 3,
      prazo_resposta: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };
    const treinoB = {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      inicio: '2026-11-20T22:30:00Z',
      fim: '2026-11-21T00:30:00Z',
      local: 'Ginásio Siena · Quadra 2',
      resposta: 'pending' as const,
    };
    cenario.proximoResposta = treinoA;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Não vou' }),
    );
    const folha = await screen.findByRole('dialog', {
      name: 'Justificar ausência',
    });
    expect(
      within(folha).getByText(/18\/11 · 19h30/),
    ).toBeInTheDocument();

    // A revalidação troca o próximo treino para B enquanto a folha segue
    // aberta; o alvo da folha precisa continuar sendo A.
    cenario.proximoResposta = treinoB;
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });
    await waitFor(() => {
      expect(
        screen.getByRole('link', { name: 'Próximo treino' }),
      ).toHaveAttribute('href', `/treino?treino=${treinoB.id}`);
    });
    expect(
      within(folha).getByText(/18\/11 · 19h30/),
    ).toBeInTheDocument();
    expect(within(folha).queryByText(/20\/11/)).toBeNull();

    await usuario.click(within(folha).getByRole('button', { name: 'Saúde' }));
    await usuario.click(
      within(folha).getByRole('button', { name: 'Enviar justificativa' }),
    );

    const caminhoDeA = `/api/atleta/treinos/${treinoA.id}/resposta`;
    const caminhoDeB = `/api/atleta/treinos/${treinoB.id}/resposta`;
    await waitFor(() => {
      expect(chamadasPara(caminhoDeA)).toHaveLength(1);
    });
    expect(chamadasPara(caminhoDeB)).toHaveLength(0);
    expect(
      JSON.parse(String(chamadasPara(caminhoDeA)[0]?.init?.body)),
    ).toEqual({
      estado: 'absent',
      revisao: 3,
      motivo: 'saude',
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('Próximo treino: revalidação durante o PUT não troca o card por indisponível', async () => {
    cenario.proximoResposta = TREINO_DA_HOME;
    cenario.respostaAdiada = true;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Eu vou' }),
    );
    await waitFor(() => {
      expect(liberarRespostaAdiada).not.toBeNull();
    });
    const consultasAntes = chamadasPara('/api/atleta/treinos/proximo').length;

    // A revalidação por foco acontece durante o PUT e o GET responderia 503
    // antes da gravação terminar; ela precisa ser ignorada.
    cenario.proximoStatus = 503;
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(chamadasPara('/api/atleta/treinos/proximo')).toHaveLength(
      consultasAntes,
    );
    expect(
      screen.queryByText('Não foi possível carregar este card agora.'),
    ).toBeNull();

    await act(async () => {
      liberarRespostaAdiada?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText('Confirmado')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);
    expect(
      screen.queryByText('Não foi possível carregar este card agora.'),
    ).toBeNull();
  });

  it('Próximo treino: GET anterior ao "Eu vou" não sobrescreve a resposta confirmada', async () => {
    cenario.proximoResposta = TREINO_DA_HOME;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    const euVou = await screen.findByRole('button', { name: 'Eu vou' });
    expect(await screen.findByText('Aguardando resposta')).toBeInTheDocument();

    // Uma revalidação começa antes do PUT e só responde depois dele, com o
    // estado antigo `pending`.
    cenario.proximoAdiado = true;
    cenario.proximoResposta = {
      ...TREINO_DA_HOME,
      resposta: 'pending' as const,
    };
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });
    await waitFor(() => {
      expect(chamadasPara('/api/atleta/treinos/proximo')).toHaveLength(2);
    });
    expect(liberarProximoAdiado).not.toBeNull();

    await usuario.click(euVou);
    expect(await screen.findByText('Confirmado')).toBeInTheDocument();
    const consultaAntiga = chamadasPara('/api/atleta/treinos/proximo')[1];
    expect(consultaAntiga?.init?.signal).toBeDefined();
    expect(consultaAntiga?.init?.signal?.aborted).toBe(true);

    await act(async () => {
      liberarProximoAdiado?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText('Confirmado')).toBeInTheDocument();
    expect(screen.queryByText('Aguardando resposta')).toBeNull();
  });

  it('Próximo treino: prazo encerrado desabilita as ações rápidas e mostra Prazo encerrado', async () => {
    cenario.proximoResposta = {
      ...TREINO_DA_HOME,
      inicio: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
      fim: null,
      prazo_resposta: new Date(Date.now() - 60 * 1000).toISOString(),
    };
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    expect(await screen.findByText('Prazo encerrado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eu vou' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Não vou' })).toBeDisabled();
    await usuario.click(screen.getByRole('button', { name: 'Não vou' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      chamadasPara(`/api/atleta/treinos/${TREINO_DA_HOME.id}/resposta`),
    ).toHaveLength(0);
  });

  it('Próximo treino: sem prazo_resposta, início em menos de 3h encerra o prazo e bloqueia ações', async () => {
    cenario.proximoResposta = {
      id: TREINO_DA_HOME.id,
      inicio: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      fim: null,
      local: TREINO_DA_HOME.local,
      resposta: 'pending' as const,
    };
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    expect(await screen.findByText('Prazo encerrado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eu vou' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Não vou' })).toBeDisabled();
    await usuario.click(screen.getByRole('button', { name: 'Não vou' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      chamadasPara(`/api/atleta/treinos/${TREINO_DA_HOME.id}/resposta`),
    ).toHaveLength(0);
  });

  it('Próximo treino: resposta_aberta false encerra o prazo mesmo com início futuro', async () => {
    cenario.proximoResposta = {
      id: TREINO_DA_HOME.id,
      inicio: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
      fim: null,
      local: TREINO_DA_HOME.local,
      resposta: 'pending' as const,
      resposta_aberta: false,
    };
    render(<PaginaInicio />);

    expect(await screen.findByText('Prazo encerrado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eu vou' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Não vou' })).toBeDisabled();
  });

  it('Próximo treino: prazo que vence com a folha aberta desabilita Enviar justificativa', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.setSystemTime(new Date('2026-11-10T15:00:00.000Z'));
      cenario.proximoResposta = {
        ...TREINO_DA_HOME,
        inicio: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
        fim: null,
        prazo_resposta: new Date(Date.now() + 30 * 1000).toISOString(),
      };
      const usuario = userEvent.setup();
      render(<PaginaInicio />);

      await usuario.click(
        await screen.findByRole('button', { name: 'Não vou' }),
      );
      const folha = await screen.findByRole('dialog', {
        name: 'Justificar ausência',
      });
      await usuario.click(
        within(folha).getByRole('button', { name: 'Saúde' }),
      );
      expect(
        within(folha).getByRole('button', { name: 'Enviar justificativa' }),
      ).toBeEnabled();

      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });

      expect(
        within(folha).getByRole('button', { name: 'Enviar justificativa' }),
      ).toBeDisabled();
      expect(
        within(folha).getByText('O prazo para responder terminou.'),
      ).toBeInTheDocument();
      expect(
        chamadasPara(`/api/atleta/treinos/${TREINO_DA_HOME.id}/resposta`),
      ).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(CATEGORIAS.filter(({ variante }) => variante === 'base'))(
    'categoria Base ($categoria.name) omite etapa aberta e não consulta etapas de liga',
    async ({ categoria }) => {
      cenario.resposta = responderHome(categoria);
      cenario.etapas = [
        etapaBruta(ETAPA_MENOR_ID, 'Etapa De Liga Que Não Deve Aparecer'),
      ];
      cenario.disponibilidades = { [ETAPA_MENOR_ID]: null };
      render(<PaginaInicio />);

      expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
      expect(
        await screen.findByText('Nenhum treino para mostrar.'),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Etapa aberta' }),
      ).toBeNull();
      expect(screen.queryByText(/Etapa De Liga/)).toBeNull();
      expect(
        screen.queryByText('Nenhuma etapa aberta para mostrar.'),
      ).toBeNull();
      expect(chamadasPara('/api/atleta/etapas')).toHaveLength(0);
    },
  );

  it('Próximo treino: revalida ao voltar do treino e atualiza a resposta do mesmo ID', async () => {
    cenario.proximoResposta = TREINO_DA_HOME;
    render(<PaginaInicio />);

    expect(await screen.findByText('Aguardando resposta')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);
    expect(chamadasPara('/api/atleta/treinos/proximo')).toHaveLength(1);

    cenario.proximoResposta = { ...TREINO_DA_HOME, resposta: 'going' as const };
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });

    expect(await screen.findByText('Confirmado')).toBeInTheDocument();
    expect(screen.queryByText('Aguardando resposta')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);
    expect(chamadasPara('/api/atleta/treinos/proximo')).toHaveLength(2);
  });

  it('Etapa aberta: desempata por ID entre autorizadas e não expõe a alheia anterior', async () => {
    // Banco com duas abertas empatadas no início e uma alheia anterior:
    // a lista simulada recorta pela sessão e devolve fora de ordem, e o
    // card confirma o menor ID no detalhe.
    cenario.etapas = [
      etapaBruta(ETAPA_MAIOR_ID, 'Etapa Empatada Maior', {
        local: 'Local Da Maior',
      }),
      etapaBruta(ETAPA_ALHEIA_ID, 'Etapa Alheia Secreta', {
        categoria: 'fem_base',
        inicio: emDias(5, '19:30'),
        local: 'Local Alheio',
        prazo_disponibilidade: emDias(3, '12:00'),
      }),
      etapaBruta(ETAPA_MENOR_ID, 'Etapa Empatada Menor', {
        local: 'Ginásio La Salle · Canoas',
      }),
    ];
    cenario.disponibilidades = {
      [ETAPA_MENOR_ID]: null,
      [ETAPA_MAIOR_ID]: null,
      [ETAPA_ALHEIA_ID]: null,
    };
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Etapa Empatada Menor'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Ginásio La Salle · Canoas · .*19h30/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Responda até .* · 12h00/)).toBeInTheDocument();
    expect(screen.getByText('Aguardando resposta')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Etapa aberta' })).toHaveAttribute(
      'href',
      `/convocacoes?etapa=${ETAPA_MENOR_ID}`,
    );

    expect(screen.queryByText('Etapa Alheia Secreta')).toBeNull();
    expect(screen.queryByText(/Local Alheio/)).toBeNull();
    expect(screen.queryByText('Etapa Empatada Maior')).toBeNull();
    expect(chamadasDeDetalheDaEtapa(ETAPA_ALHEIA_ID)).toHaveLength(0);
    expect(chamadasDeDetalheDaEtapa(ETAPA_MENOR_ID).length).toBeGreaterThanOrEqual(1);

    const chamadaDaLista = chamadasPara('/api/atleta/etapas');
    expect(chamadaDaLista.length).toBeGreaterThanOrEqual(1);
    const primeiraDaLista = chamadaDaLista[0];
    expect(primeiraDaLista).toBeDefined();
    if (primeiraDaLista !== undefined) {
      expect(urlDaChamada(primeiraDaLista).search).toBe('');
      expect(primeiraDaLista.init?.cache).toBe('no-store');
      expect(primeiraDaLista.init?.credentials ?? 'same-origin').not.toBe(
        'omit',
      );
    }
  });

  it.each([
    {
      nome: 'pendente',
      disponibilidade: null as DisponibilidadeDaApi | null,
      rotulo: 'Aguardando resposta',
    },
    {
      nome: 'disponível',
      disponibilidade: { disponivel: true, revisao: 2 },
      rotulo: 'Disponível',
    },
    {
      nome: 'indisponível',
      disponibilidade: { disponivel: false, revisao: 2 },
      rotulo: 'Indisponível',
    },
  ])(
    'Etapa aberta: resposta $nome do titular confirmada no detalhe',
    async ({ disponibilidade, rotulo }) => {
      cenario.etapas = [etapaBruta(ETAPA_MENOR_ID, 'Etapa Empatada Menor')];
      cenario.disponibilidades = { [ETAPA_MENOR_ID]: disponibilidade };
      render(<PaginaInicio />);

      expect(
        await screen.findByText('Etapa Empatada Menor'),
      ).toBeInTheDocument();
      expect(screen.getByText(rotulo)).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Etapa aberta' }),
      ).toHaveAttribute('href', `/convocacoes?etapa=${ETAPA_MENOR_ID}`);
    },
  );

  it('Etapa aberta: a primeira fecha entre lista e detalhe e a seguinte elegível aparece', async () => {
    cenario.etapas = [
      etapaBruta(ETAPA_QUE_FECHA_ID, 'Etapa Que Fecha', {
        inicio: emDias(9, '19:30'),
        local: 'Local Da Primeira',
        prazo_disponibilidade: emDias(6, '12:00'),
      }),
      etapaBruta(ETAPA_SEGUINTE_ID, 'Etapa Seguinte Elegível', {
        inicio: emDias(11, '19:30'),
        local: 'Local Da Seguinte',
        prazo_disponibilidade: emDias(8, '12:00'),
      }),
    ];
    cenario.disponibilidades = {
      [ETAPA_QUE_FECHA_ID]: null,
      [ETAPA_SEGUINTE_ID]: { disponivel: true, revisao: 1 },
    };
    cenario.disponibilidadeFechadaNoDetalhe = {
      [ETAPA_QUE_FECHA_ID]: true,
    };
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Etapa Seguinte Elegível'),
    ).toBeInTheDocument();
    expect(screen.getByText('Disponível')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Etapa aberta' })).toHaveAttribute(
      'href',
      `/convocacoes?etapa=${ETAPA_SEGUINTE_ID}`,
    );
    expect(screen.queryByText('Etapa Que Fecha')).toBeNull();
    expect(screen.queryByText(/Local Da Primeira/)).toBeNull();
    expect(chamadasDeDetalheDaEtapa(ETAPA_QUE_FECHA_ID).length).toBeGreaterThanOrEqual(1);
    expect(chamadasDeDetalheDaEtapa(ETAPA_SEGUINTE_ID).length).toBeGreaterThanOrEqual(1);
  });

  it('Etapa aberta: sem candidata elegível fica vazio e sem link', async () => {
    cenario.etapas = [
      etapaBruta(ETAPA_QUE_FECHA_ID, 'Etapa Fechada', {
        inicio: emDias(5, '16:00'),
        prazo_disponibilidade: emDias(-1, '08:00'),
      }),
      etapaBruta(ETAPA_SEGUINTE_ID, 'Etapa Publicada', {
        inicio: emDias(4, '16:00'),
        prazo_disponibilidade: emDias(-2, '08:00'),
        previsao_publicacao: emDias(1, '08:00'),
        estado: 'published',
        revisao: 3,
      }),
      etapaBruta(ETAPA_MENOR_ID, 'Etapa Cancelada', {
        estado: 'cancelled',
        revisao: 2,
      }),
    ];
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Nenhuma etapa aberta para mostrar.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Etapa aberta' })).toBeNull();
    expect(screen.queryByText('Etapa Fechada')).toBeNull();
    expect(screen.queryByText('Etapa Publicada')).toBeNull();
    expect(screen.queryByText('Etapa Cancelada')).toBeNull();
    expect(
      screen.queryByText('Não foi possível carregar este card agora.'),
    ).toBeNull();
  });

  it('Etapa aberta: sem foco, ao vencer o prazo o link vencido some e a seguinte elegível aparece', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.setSystemTime(new Date('2026-11-10T15:00:00.000Z'));
      cenario.proximoResposta = TREINO_DA_HOME;
      cenario.etapas = [
        etapaBruta(ETAPA_QUE_FECHA_ID, 'Etapa Do Prazo Curto', {
          inicio: emDias(10, '19:30'),
          local: 'Local Do Prazo Curto',
          prazo_disponibilidade: new Date(Date.now() + 30_000).toISOString(),
        }),
        etapaBruta(ETAPA_SEGUINTE_ID, 'Etapa Seguinte Elegível', {
          inicio: emDias(11, '19:30'),
          local: 'Local Da Seguinte',
          prazo_disponibilidade: emDias(8, '12:00'),
        }),
      ];
      cenario.disponibilidades = {
        [ETAPA_QUE_FECHA_ID]: null,
        [ETAPA_SEGUINTE_ID]: { disponivel: true, revisao: 1 },
      };
      render(<PaginaInicio />);

      expect(
        await screen.findByText('Etapa Do Prazo Curto'),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Etapa aberta' })).toHaveAttribute(
        'href',
        `/convocacoes?etapa=${ETAPA_QUE_FECHA_ID}`,
      );
      expect(
        await screen.findByText(/18\/11\/2026 · 19h30 – 21h30/),
      ).toBeInTheDocument();
      const listasAntes = chamadasPara('/api/atleta/etapas').length;
      expect(listasAntes).toBeGreaterThanOrEqual(1);

      // Nenhum evento de foco, pageshow ou histórico: só o relógio
      // controlado cruza o prazo da etapa exibida.
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });

      expect(
        await screen.findByText('Etapa Seguinte Elegível'),
      ).toBeInTheDocument();
      expect(screen.queryByText('Etapa Do Prazo Curto')).toBeNull();
      expect(screen.queryByText(/Local Do Prazo Curto/)).toBeNull();
      expect(screen.getByRole('link', { name: 'Etapa aberta' })).toHaveAttribute(
        'href',
        `/convocacoes?etapa=${ETAPA_SEGUINTE_ID}`,
      );
      // A resposta do titular da seguinte elegível é a exibida.
      expect(screen.getByText('Disponível')).toBeInTheDocument();
      expect(chamadasPara('/api/atleta/etapas').length).toBeGreaterThan(
        listasAntes,
      );

      // Os demais cards e a identidade não são tocados pela reconsulta.
      expect(screen.getByText('Rafael Moura')).toBeInTheDocument();
      expect(
        screen.getByText('Cobranças ainda indisponíveis.'),
      ).toBeInTheDocument();
      expect(screen.getByText(/18\/11\/2026 · 19h30 – 21h30/)).toBeInTheDocument();
      expect(
        screen.getByText('Nenhum evento para mostrar.'),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Etapa aberta: sem foco, ao vencer o prazo sem seguinte elegível o card fica vazio', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.setSystemTime(new Date('2026-11-10T15:00:00.000Z'));
      cenario.proximoResposta = TREINO_DA_HOME;
      cenario.etapas = [
        etapaBruta(ETAPA_QUE_FECHA_ID, 'Etapa Do Prazo Curto', {
          inicio: emDias(10, '19:30'),
          local: 'Local Do Prazo Curto',
          prazo_disponibilidade: new Date(Date.now() + 30_000).toISOString(),
        }),
      ];
      cenario.disponibilidades = { [ETAPA_QUE_FECHA_ID]: null };
      render(<PaginaInicio />);

      expect(
        await screen.findByText('Etapa Do Prazo Curto'),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Etapa aberta' })).toHaveAttribute(
        'href',
        `/convocacoes?etapa=${ETAPA_QUE_FECHA_ID}`,
      );
      const listasAntes = chamadasPara('/api/atleta/etapas').length;
      expect(listasAntes).toBeGreaterThanOrEqual(1);

      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });

      expect(
        await screen.findByText('Nenhuma etapa aberta para mostrar.'),
      ).toBeInTheDocument();
      expect(screen.queryByText('Etapa Do Prazo Curto')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Etapa aberta' })).toBeNull();
      expect(chamadasPara('/api/atleta/etapas').length).toBeGreaterThan(
        listasAntes,
      );

      expect(screen.getByText('Rafael Moura')).toBeInTheDocument();
      expect(screen.getByText(/18\/11\/2026 · 19h30 – 21h30/)).toBeInTheDocument();
      expect(
        screen.getByText('Nenhum evento para mostrar.'),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Etapa aberta: falha da lista fica isolada e a nova tentativa não recarrega a Home', async () => {
    cenario.etapasStatus = 500;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(
      await screen.findByText('Não foi possível carregar este card agora.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Cobranças ainda indisponíveis.')).toBeInTheDocument();
    expect(
      await screen.findByText('Nenhum treino para mostrar.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Etapa aberta' })).toBeNull();

    const resumosAntes = chamadasPara('/api/atleta/inicio').length;
    expect(resumosAntes).toBe(1);

    cenario.etapasStatus = 200;
    cenario.etapas = [etapaBruta(ETAPA_MENOR_ID, 'Etapa Empatada Menor')];
    cenario.disponibilidades = { [ETAPA_MENOR_ID]: null };
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(
      await screen.findByText('Etapa Empatada Menor'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Etapa aberta' })).toHaveAttribute(
      'href',
      `/convocacoes?etapa=${ETAPA_MENOR_ID}`,
    );
    expect(chamadasPara('/api/atleta/inicio')).toHaveLength(resumosAntes);
  });

  it('Agenda: consulta a fonte própria, limita a três e abre os destinos de cada origem', async () => {
    cenario.agendaResposta = {
      itens: [
        ITEM_TREINO_DA_AGENDA,
        ITEM_EVENTO_DA_AGENDA,
        ITEM_COMPETICAO_DA_AGENDA,
        ITEM_QUARTO_DA_AGENDA,
      ],
    };
    const { container } = render(<PaginaInicio />);

    expect(
      await screen.findByText('Treino da agenda da Home'),
    ).toBeInTheDocument();
    expect(screen.getByText('Evento da agenda da Home')).toBeInTheDocument();
    expect(screen.getByText('Etapa da agenda da Home')).toBeInTheDocument();
    expect(screen.queryByText('Quarto item da agenda oculto')).toBeNull();
    expect(
      screen.getByRole('link', { name: /Treino da agenda da Home/ }),
    ).toHaveAttribute(
      'href',
      `/treino?treino=${ITEM_TREINO_DA_AGENDA.id}`,
    );
    expect(
      screen.getByRole('link', { name: /Evento da agenda da Home/ }),
    ).toHaveAttribute(
      'href',
      `/agenda?evento=${ITEM_EVENTO_DA_AGENDA.id}`,
    );
    expect(
      screen.getByRole('link', { name: /Etapa da agenda da Home/ }),
    ).toHaveAttribute(
      'href',
      `/convocacoes?etapa=${ITEM_COMPETICAO_DA_AGENDA.id}`,
    );
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );

    const agenda = container.querySelector('[data-card="agenda"]');
    expect(agenda?.textContent).toContain('Treino · Ginásio Siena · Quadra 1');
    expect(agenda?.textContent).toContain('Evento · Sede do clube');
    expect(agenda?.textContent).toContain('Competição · Quadra da Liga');

    const chamada = chamadasPara('/api/atleta/agenda/proximos')[0];
    expect(chamada).toBeDefined();
    if (chamada !== undefined) {
      expect(urlDaChamada(chamada).search).toBe('');
      expect(chamada.init?.cache).toBe('no-store');
      expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
    }
  });

  it('Agenda: falha fica isolada dos demais cards e a nova tentativa não recarrega a Home', async () => {
    cenario.agendaStatus = 500;
    cenario.proximoResposta = TREINO_DA_HOME;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(
      await screen.findByText('Não foi possível carregar este card agora.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Cobranças ainda indisponíveis.')).toBeInTheDocument();
    expect(screen.getByText(/18\/11\/2026 · 19h30 – 21h30/)).toBeInTheDocument();
    expect(
      screen.getByText('Nenhuma etapa aberta para mostrar.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Nenhum evento para mostrar.')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Ver agenda' })).toBeNull();

    const resumosAntes = chamadasPara('/api/atleta/inicio').length;
    expect(resumosAntes).toBe(1);

    cenario.agendaStatus = 200;
    cenario.agendaResposta = { itens: [ITEM_EVENTO_DA_AGENDA] };
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(
      await screen.findByText('Evento da agenda da Home'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Evento da agenda da Home/ }),
    ).toHaveAttribute('href', `/agenda?evento=${ITEM_EVENTO_DA_AGENDA.id}`);
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
    expect(chamadasPara('/api/atleta/inicio')).toHaveLength(resumosAntes);
  });

  it('Agenda: revalida ao voltar para a Home e reflete publicação, edição e cancelamento', async () => {
    cenario.agendaResposta = {
      itens: [ITEM_TREINO_DA_AGENDA, ITEM_EVENTO_DA_AGENDA],
    };
    const { container } = render(<PaginaInicio />);

    expect(
      await screen.findByText('Evento da agenda da Home'),
    ).toBeInTheDocument();
    expect(chamadasPara('/api/atleta/agenda/proximos')).toHaveLength(1);

    // Um evento mais próximo é publicado, o treino é editado e o evento
    // anterior é cancelado: a próxima consulta reflete o estado novo.
    cenario.agendaResposta = {
      itens: [
        {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          tipo: 'evento',
          titulo: 'Evento publicado agora',
          inicio: '2026-11-17T22:00:00Z',
          local: 'Sede do clube',
          destino: '/agenda?evento=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        },
        {
          ...ITEM_TREINO_DA_AGENDA,
          titulo: 'Treino editado da Home',
          local: 'Ginásio Editado',
        },
      ],
    };
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });

    expect(
      await screen.findByText('Evento publicado agora'),
    ).toBeInTheDocument();
    expect(screen.getByText('Treino editado da Home')).toBeInTheDocument();
    expect(screen.queryByText('Treino da agenda da Home')).toBeNull();
    expect(screen.queryByText('Evento da agenda da Home')).toBeNull();
    expect(
      screen.getByRole('link', { name: /Evento publicado agora/ }),
    ).toHaveAttribute(
      'href',
      '/agenda?evento=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    );

    const agenda = container.querySelector('[data-card="agenda"]');
    expect(agenda?.textContent).toContain('Treino · Ginásio Editado');
    expect(chamadasPara('/api/atleta/agenda/proximos').length).toBeGreaterThan(1);
  });

  it('o sino abre A21, o escudo abre A18 e o resumo abre A22', async () => {
    render(<PaginaInicio />);
    await screen.findByText('Rafael Moura');

    const sino = screen.getByRole('link', { name: 'Notificações' });
    const escudo = screen.getByRole('link', { name: 'Abrir O Clube' });
    const resumo = screen.getByRole('link', { name: 'Abrir Meu Perfil' });

    expect(sino).toHaveAttribute('href', '/notificacoes');
    expect(escudo).toHaveAttribute('href', '/clube');
    expect(resumo).toHaveAttribute('href', '/meu-perfil');

    // Alvos de toque da referência: 44×44 px no cabeçalho.
    expect(sino.className.split(' ')).toEqual(
      expect.arrayContaining(['h-11', 'w-11']),
    );
    expect(escudo.className.split(' ')).toEqual(
      expect.arrayContaining(['h-11', 'w-11']),
    );
  });

  it.each([
    { naoLidas: 0, rotulo: 'Notificações', ponto: false },
    { naoLidas: 1, rotulo: 'Notificações, 1 não lida', ponto: true },
    { naoLidas: 3, rotulo: 'Notificações, 3 não lidas', ponto: true },
  ])(
    'o sino reflete $naoLidas não lidas sem simular pendência',
    async ({ naoLidas, rotulo, ponto }) => {
      cenario.naoLidas = naoLidas;
      render(<PaginaInicio />);
      await screen.findByText('Rafael Moura');

      const sino = await screen.findByRole('link', { name: rotulo });
      expect(sino).toHaveAttribute('href', '/notificacoes');
      expect(within(sino).queryByText(/^\d+$/)).toBeNull();
      if (ponto) {
        expect(within(sino).getByTestId('ponto-de-nao-lidas')).toBeInTheDocument();
      } else {
        expect(within(sino).queryByTestId('ponto-de-nao-lidas')).toBeNull();
      }
    },
  );

  it('consulta a contagem no contrato de A21 com a menor página', async () => {
    cenario.naoLidas = 3;
    render(<PaginaInicio />);
    await screen.findByRole('link', { name: 'Notificações, 3 não lidas' });

    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).pathname === '/api/notificacoes',
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A Home não consultou a contagem de notificações');
    }

    const url = urlDaChamada(chamada);
    expect(url.searchParams.get('limit')).toBe('1');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('falha da contagem não impede a Home nem inventa badge', async () => {
    cenario.notificacoesStatus = 500;
    render(<PaginaInicio />);

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    const sino = await screen.findByRole('link', { name: 'Notificações' });
    expect(sino).toHaveAttribute('href', '/notificacoes');
    expect(within(sino).queryByText(/^\d+$/)).toBeNull();
    expect(within(sino).queryByTestId('ponto-de-nao-lidas')).toBeNull();
  });

  it('sessão recusada volta ao login sem renderizar a Home', async () => {
    cenario.status = 401;
    render(<PaginaInicio />);

    await waitFor(() => {
      expect(cenario.substituidoPor).toBe('/login');
    });
    expect(screen.queryByText('Rafael Moura')).toBeNull();
    expect(screen.queryByText('Cobranças ainda indisponíveis.')).toBeNull();
  });

  it('sessão sem o papel de atleta ativo apresenta o bloqueio', async () => {
    cenario.status = 403;
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Acesso restrito à Home'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Rafael Moura')).toBeNull();
  });

  it('falha de consulta é distinguível do vazio e permite tentar de novo', async () => {
    cenario.status = 500;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Não foi possível carregar sua Home'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Cobranças ainda indisponíveis.'),
    ).toBeNull();

    cenario.status = 200;
    cenario.resposta = responderHome(CATEGORIAS[3].categoria);
    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(screen.getByText('Base · Feminino')).toBeInTheDocument();
  });

  it('resposta fora do contrato falha fechado, sem identidade parcial', async () => {
    cenario.resposta = { athlete: ATLETA };
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Não foi possível carregar sua Home'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Rafael Moura')).toBeNull();
  });
});

// O card Agenda recebe o destino já resolvido pela autorização do módulo, mas
// ainda assim só pode linkar o que permanece na origem interna depois da
// normalização do parser de URL. Uma entrada duvidosa não vira link: o evento
// continua legível, sem abrir URL fora do app.
describe('D2 · Card Agenda · destino interno', () => {
  const EVENTO = {
    id: '55555555-5555-4555-8555-555555555555',
    tipo: 'treino' as const,
    titulo: 'Treino de defesa',
    inicio: '2026-11-18T22:30:00Z',
    local: 'Ginásio Siena · Quadra 1',
  };

  function agendaCom(destino: string) {
    return {
      estado: 'disponivel' as const,
      dados: { itens: [{ ...EVENTO, destino }] },
    };
  }

  it('mantém os caminhos internos conhecidos e normaliza o que o parser resolve', () => {
    render(
      <CardDaAgenda
        estado={{
          estado: 'disponivel',
          dados: {
            itens: [
              {
                ...EVENTO,
                id: 'a',
                destino: '/agenda?semana=1#quarta',
              },
              {
                ...EVENTO,
                id: 'b',
                tipo: 'competicao',
                titulo: 'Liga Gaúcha · Etapa 3',
                destino: '/convocacoes',
              },
              {
                ...EVENTO,
                id: 'c',
                tipo: 'evento',
                titulo: 'Evento do clube',
                destino: '/agenda/./semana',
              },
            ],
          },
        }}
      />,
    );

    expect(screen.getByText('Treino de defesa')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Treino de defesa/ }),
    ).toHaveAttribute('href', '/agenda?semana=1#quarta');
    expect(
      screen.getByRole('link', { name: /Liga Gaúcha · Etapa 3/ }),
    ).toHaveAttribute('href', '/convocacoes');
    expect(
      screen.getByRole('link', { name: /Evento do clube/ }),
    ).toHaveAttribute('href', '/agenda/semana');
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
  });

  it.each([
    'agenda',
    ' /agenda',
    'https://fora.invalid/evento',
    'javascript:alert(1)',
    '//fora.invalid/evento',
    '/\\fora.invalid/evento',
    '/..//fora.invalid/evento',
    '/%2e%2e//fora.invalid/evento',
    '/evento/%2e%2e//fora.invalid/evento',
    '/\t/fora.invalid/evento',
    '/evento\nfora.invalid',
    '/evento\rfora.invalid',
    '/evento\u0000fora.invalid',
    '/%2f%2ffora.invalid/evento',
    '/%5cfora.invalid/evento',
  ])('destino %j fica sem link e mantém o texto visível', (destino) => {
    render(<CardDaAgenda estado={agendaCom(destino)} />);

    expect(screen.getByText('Treino de defesa')).toBeInTheDocument();
    expect(screen.getByText(/Ginásio Siena · Quadra 1/)).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Treino de defesa/ }),
    ).toBeNull();
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
  });
});
