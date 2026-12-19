import {
  act,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PaginaConvocacoes } from '../components/convocacoes/pagina-convocacoes';
import { ToastProvider } from '../components/ui/toast';

// Testes de A16 (spec ligas-e-convocacao → "Consulta da lista publicada";
// design, decisão 4; screens/a16-convocacoes-lista; contrato 3.2):
//
//   - etapa publicada da categoria da sessão mostra a lista oficial de
//     GET /api/atleta/etapas/{id}/lista, com os nomes e os grupos
//     congelados devolvidos pela API, na ordem do catálogo;
//   - a identidade pessoal ("Você foi convocado!"/"Você não foi
//     convocado") sai somente do `convocado` da resposta — a
//     disponibilidade registrada ("disponível") nunca a implica;
//   - lista vazia, carregamento e falha recuperável (HTTP ou fora do
//     contrato) têm estado próprio, sem nome nenhum por dedução;
//   - trocar de etapa limpa a lista anterior no ato, erro na troca não
//     ressuscita a lista anterior, resposta tardia de outra etapa é
//     descartada e etapa alheia nem chega a pedir a lista;
//   - cancelamento aplicado numa releitura (foco) apaga a lista na hora
//     e mostra o estado explícito preservando a resposta registrada;
//   - 404 (etapa que deixou de ser publicada), falha, resposta inválida
//     ou divergente na revalidação apagam nomes/banner já carregados no
//     ato, antes de o detalhe paralelo responder, sem ressuscitá-los;
//   - a navegação cliente do Next na mesma rota (Link da barra para
//     /convocacoes, sem remontar nem popstate) que remove o parâmetro
//     etapa sai da lista publicada para a etapa inicial da categoria.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type DisponibilidadeDaApi = { disponivel: boolean; revisao: number };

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
  taxa_centavos?: string;
  horario_apresentacao?: string;
  horario_inicio?: string;
  publicada_em?: string;
};

type ConvocadoBruto = { id: string; nome: string; grupo: string };

type Chamada = {
  url: string;
  metodo: string;
  init: RequestInit | undefined;
};

const PUB_A = '00000000-0000-4000-8000-000000000210';
const PUB_B = '00000000-0000-4000-8000-000000000211';
const ABERTA = '00000000-0000-4000-8000-000000000212';
const DESCONHECIDA = '00000000-0000-4000-8000-000000000299';

const cenario = vi.hoisted(() => ({
  etapas: [] as EtapaBruta[],
  disponibilidades: {} as Record<string, DisponibilidadeDaApi | null>,
  listas: {} as Record<
    string,
    { convocado: boolean; convocados: ConvocadoBruto[] }
  >,
  listaStatus: {} as Record<string, number>,
  listaInvalida: {} as Record<string, boolean>,
  listaEtapaDivergente: {} as Record<string, string>,
  adiadosLista: {} as Record<string, Promise<void>>,
  adiadosDetalhe: {} as Record<string, Promise<void>>,
  detalheStatus: {} as Record<string, number>,
  chamadas: [] as Chamada[],
}));

vi.mock('next/navigation', () => {
  // O mock devolve o mesmo objeto enquanto a busca não muda, como o Next,
  // e um novo quando a URL muda: trocar a busca e rerenderizar a mesma
  // árvore modela a navegação cliente sem remontar nem emitir popstate.
  let emCache: { busca: string; parametros: URLSearchParams } | null = null;
  return {
    useRouter: () => ({
      push: vi.fn(),
      replace: vi.fn(),
      refresh: vi.fn(),
      back: vi.fn(),
      forward: vi.fn(),
      prefetch: vi.fn(),
    }),
    usePathname: () => '/convocacoes',
    useSearchParams: () => {
      const busca = window.location.search;
      if (emCache === null || emCache.busca !== busca) {
        emCache = { busca, parametros: new URLSearchParams(busca) };
      }
      return emCache.parametros;
    },
  };
});

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function erro(status: number, mensagem: string): Response {
  return json(status, { error: { code: 'erro', message: mensagem } });
}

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

const VAGAS = {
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
    categoria: 'fem_base',
    liga: 'Liga Gaúcha 2026',
    titulo,
    inicio: emDias(3, '16:00'),
    local: 'Ginásio La Salle · Canoas',
    prazo_disponibilidade: emDias(-3, '08:00'),
    previsao_publicacao: emDias(-2, '08:00'),
    estado: 'published',
    revisao: 4,
    vagas: { ...VAGAS },
    ...ajustes,
  };
}

function criarEtapasPadrao(): EtapaBruta[] {
  return [
    etapaBruta(PUB_A, 'Etapa Publicada A'),
    etapaBruta(PUB_B, 'Etapa Publicada B', {
      inicio: emDias(4, '16:00'),
      revisao: 3,
    }),
    etapaBruta(ABERTA, 'Etapa Aberta', {
      inicio: emDias(10, '19:30'),
      prazo_disponibilidade: emDias(7, '12:00'),
      previsao_publicacao: emDias(8, '08:00'),
      estado: 'open_availability',
      revisao: 1,
    }),
  ];
}

function listasPadrao(): Record<
  string,
  { convocado: boolean; convocados: ConvocadoBruto[] }
> {
  return {
    // Ordem global da API (por nome), com grupos intercalados de propósito:
    // o agrupamento exibido é o do catálogo, não o da resposta crua.
    [PUB_A]: {
      convocado: true,
      convocados: [
        {
          id: '00000000-0000-4000-8000-000000000301',
          nome: 'Ana Beatriz',
          grupo: 'outside_hitter',
        },
        {
          id: '00000000-0000-4000-8000-000000000302',
          nome: 'Bruno Carvalho',
          grupo: 'middle_blocker',
        },
        {
          id: '00000000-0000-4000-8000-000000000303',
          nome: 'Carla Dias',
          grupo: 'setter',
        },
        {
          id: '00000000-0000-4000-8000-000000000304',
          nome: 'Diego Melo',
          grupo: 'outside_hitter',
        },
      ],
    },
    [PUB_B]: {
      convocado: false,
      convocados: [
        {
          id: '00000000-0000-4000-8000-000000000305',
          nome: 'Elisa Rocha',
          grupo: 'libero',
        },
        {
          id: '00000000-0000-4000-8000-000000000306',
          nome: 'Fabio Nunes',
          grupo: 'setter',
        },
      ],
    },
  };
}

function detalheDe(etapa: EtapaBruta): unknown {
  const disponibilidade = cenario.disponibilidades[etapa.id] ?? null;
  return {
    ...etapa,
    disponibilidade_aberta:
      etapa.estado === 'open_availability' &&
      Date.now() < Date.parse(etapa.prazo_disponibilidade),
    disponibilidade,
  };
}

function criarAdiado(): { promessa: Promise<void>; responder: () => void } {
  let responder!: () => void;
  const promessa = new Promise<void>((resolve) => {
    responder = resolve;
  });
  return { promessa, responder };
}

function urlDaChamada(chamada: { url: string }): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function chamadasDeLista(id: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      chamada.metodo === 'GET' &&
      urlDaChamada(chamada).pathname ===
        `/api/atleta/etapas/${encodeURIComponent(id)}/lista`,
  );
}

function chamadasDeDetalhe(id: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      chamada.metodo === 'GET' &&
      urlDaChamada(chamada).pathname ===
        `/api/atleta/etapas/${encodeURIComponent(id)}`,
  );
}

async function descarregarPromessas(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function arvoreDaPagina() {
  return (
    <ToastProvider>
      <PaginaConvocacoes />
    </ToastProvider>
  );
}

function montar(): ReturnType<typeof render> {
  return render(arvoreDaPagina());
}

// Modela o clique no Link da barra para /convocacoes já estando na rota:
// o Next atualiza a busca e rerenderiza a mesma árvore — sem remontar o
// componente e sem nenhum popstate.
function removerEtapaPelaNavegacaoDoCliente(
  vista: ReturnType<typeof render>,
): void {
  act(() => {
    window.history.replaceState({}, '', '/convocacoes');
  });
  vista.rerender(arvoreDaPagina());
}

function abrirEtapa(id: string) {
  window.history.replaceState({}, '', `/convocacoes?etapa=${id}`);
}

async function revalidarPeloFoco(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
}

beforeEach(() => {
  cenario.etapas = criarEtapasPadrao();
  cenario.disponibilidades = {
    [PUB_A]: { disponivel: true, revisao: 1 },
    [PUB_B]: { disponivel: true, revisao: 1 },
    [ABERTA]: null,
  };
  cenario.listas = listasPadrao();
  cenario.listaStatus = {};
  cenario.listaInvalida = {};
  cenario.listaEtapaDivergente = {};
  cenario.adiadosLista = {};
  cenario.adiadosDetalhe = {};
  cenario.detalheStatus = {};
  cenario.chamadas.length = 0;

  window.history.replaceState({}, '', '/convocacoes');

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({
        url: `${url.pathname}${url.search}`,
        metodo,
        init,
      });

      if (url.pathname === '/api/atleta/etapas' && metodo === 'GET') {
        const etapas = [...cenario.etapas].sort((a, b) => {
          const porInicio = Date.parse(a.inicio) - Date.parse(b.inicio);
          return porInicio !== 0 ? porInicio : a.id.localeCompare(b.id);
        });
        return json(200, { etapas });
      }

      const correspondencia =
        /^\/api\/atleta\/etapas\/([^/]+)((?:\/lista|\/disponibilidade))?$/.exec(
          url.pathname,
        );
      if (correspondencia !== null) {
        const id = decodeURIComponent(correspondencia[1] ?? '');

        if (correspondencia[2] === '/lista' && metodo === 'GET') {
          const adiado = cenario.adiadosLista[id];
          if (adiado !== undefined) {
            delete cenario.adiadosLista[id];
            await adiado;
          }

          const etapa = cenario.etapas.find((item) => item.id === id);
          if (etapa === undefined || etapa.estado !== 'published') {
            return erro(404, 'etapa não encontrada');
          }
          const statusDaLista = cenario.listaStatus[id];
          if (statusDaLista !== undefined && statusDaLista !== 200) {
            return erro(statusDaLista, 'falha ao carregar a lista');
          }

          const lista = cenario.listas[id] ?? {
            convocado: false,
            convocados: [] as ConvocadoBruto[],
          };
          const idDivergente = cenario.listaEtapaDivergente[id];
          const etapaRetornada =
            idDivergente !== undefined
              ? (cenario.etapas.find((item) => item.id === idDivergente) ??
                etapa)
              : etapa;

          if (cenario.listaInvalida[id] === true) {
            return json(200, {
              etapa: etapaRetornada,
              convocado: lista.convocado,
            });
          }
          return json(200, {
            etapa: etapaRetornada,
            convocado: lista.convocado,
            convocados: lista.convocados,
          });
        }

        if (metodo === 'GET' && correspondencia[2] === undefined) {
          const adiadoDetalhe = cenario.adiadosDetalhe[id];
          if (adiadoDetalhe !== undefined) {
            delete cenario.adiadosDetalhe[id];
            await adiadoDetalhe;
          }
          const etapa = cenario.etapas.find((item) => item.id === id);
          if (etapa === undefined) {
            return erro(404, 'etapa não encontrada');
          }
          const statusDoDetalhe = cenario.detalheStatus[id];
          if (statusDoDetalhe !== undefined && statusDoDetalhe !== 200) {
            return erro(statusDoDetalhe, 'falha ao carregar o detalhe');
          }
          return json(200, detalheDe(etapa));
        }
      }

      throw new Error(
        `chamada inesperada em A16: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('A16 · Convocações — lista publicada', () => {
  it('convocado vê o banner pessoal e a lista oficial da sua categoria', async () => {
    abrirEtapa(PUB_A);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '4 convocados' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Sua resposta registrada: disponível'),
    ).toBeInTheDocument();
    for (const nome of [
      'Ana Beatriz',
      'Bruno Carvalho',
      'Carla Dias',
      'Diego Melo',
    ]) {
      expect(screen.getByText(nome)).toBeInTheDocument();
    }
    expect(
      screen.queryByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeNull();

    // A lista é lida do endpoint próprio, sem cache, uma vez publicado o
    // detalhe da mesma etapa.
    expect(chamadasDeLista(PUB_A).length).toBeGreaterThanOrEqual(1);
    expect(chamadasDeLista(PUB_A)[0]?.init?.cache).toBe('no-store');
    expect(chamadasDeLista(PUB_B)).toHaveLength(0);
  });

  it('mostra início em HHhMM, taxa, previsão dd/mm/aaaa e nomes completos sem truncar quando só há início e previsão', async () => {
    const etapaA = cenario.etapas.find((item) => item.id === PUB_A);
    expect(etapaA).toBeDefined();
    if (etapaA === undefined) {
      return;
    }
    etapaA.taxa_centavos = '5000';
    const nomeCompleto = 'Ana Beatriz de Albuquerque Souza e Silva';
    cenario.listas[PUB_A] = {
      convocado: true,
      convocados: [
        {
          id: '00000000-0000-4000-8000-000000000307',
          nome: nomeCompleto,
          grupo: 'outside_hitter',
        },
      ],
    };
    abrirEtapa(PUB_A);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Início')).toBeInTheDocument();
    expect(screen.queryByText('Apresentação')).toBeNull();
    expect(screen.getByText('16h00')).toBeInTheDocument();
    expect(screen.getByText('Taxa')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*50,00/)).toBeInTheDocument();

    const dataDaPrevisao = new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'America/Sao_Paulo',
    }).format(new Date(etapaA.previsao_publicacao));
    expect(
      screen.getByText(`Previsão ${dataDaPrevisao}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Publicada em/)).toBeNull();

    const nome = screen.getByText(nomeCompleto);
    expect(nome.textContent).toBe(nomeCompleto);
    expect(nome.className).not.toMatch(/truncate|text-ellipsis/);
    expect(nome.closest('li')?.className ?? '').not.toMatch(
      /truncate|text-ellipsis/,
    );
  });

  it('usa Apresentação e Publicada em somente quando o DTO traz horario_apresentacao e publicada_em', async () => {
    const etapaA = cenario.etapas.find((item) => item.id === PUB_A);
    expect(etapaA).toBeDefined();
    if (etapaA === undefined) {
      return;
    }
    etapaA.horario_apresentacao = '15:30';
    etapaA.publicada_em = instanteDaDataCivil('2026-11-17', '09:00');
    abrirEtapa(PUB_A);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Apresentação')).toBeInTheDocument();
    expect(screen.getByText('15h30')).toBeInTheDocument();
    expect(screen.queryByText('Início')).toBeNull();
    expect(screen.getByText('Publicada em 17/11/2026')).toBeInTheDocument();
    expect(screen.queryByText(/^Previsão /)).toBeNull();
  });

  it('alternar para Disponibilidade mantém a etapa publicada e mostra o resumo da resposta sem a lista', async () => {
    abrirEtapa(PUB_A);
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('tab', { name: 'Convocados' }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(new URLSearchParams(window.location.search).get('etapa')).toBe(
      PUB_A,
    );

    await usuario.click(
      screen.getByRole('tab', { name: 'Disponibilidade' }),
    );
    expect(
      screen.getByRole('tab', { name: 'Disponibilidade' }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByRole('heading', { name: 'Etapa Publicada A' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Disponibilidade encerrada' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Sua resposta registrada: disponível'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(new URLSearchParams(window.location.search).get('etapa')).toBe(
      PUB_A,
    );

    await usuario.click(
      screen.getByRole('tab', { name: 'Convocados' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();
  });

  it('não convocado da mesma categoria vê a mesma lista, sem inferir da disponibilidade', async () => {
    // Disponibilidade "disponível" registrada, mas o `convocado` da lista
    // é false: a identidade é a da resposta, nunca a da disponibilidade.
    const listaPadraoA = listasPadrao()[PUB_A] ?? {
      convocado: true,
      convocados: [],
    };
    cenario.listas[PUB_A] = { ...listaPadraoA, convocado: false };
    abrirEtapa(PUB_A);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(
      screen.getByText('Sua resposta registrada: disponível'),
    ).toBeInTheDocument();
    for (const nome of [
      'Ana Beatriz',
      'Bruno Carvalho',
      'Carla Dias',
      'Diego Melo',
    ]) {
      expect(screen.getByText(nome)).toBeInTheDocument();
    }
  });

  it('agrupamento respeita os grupos oficiais da API na ordem do catálogo', async () => {
    cenario.listas[PUB_A] = {
      convocado: true,
      convocados: [
        {
          id: '00000000-0000-4000-8000-000000000301',
          nome: 'Aline Melo',
          grupo: 'libero',
        },
        {
          id: '00000000-0000-4000-8000-000000000302',
          nome: 'Bruno Melo',
          grupo: 'unassigned',
        },
        {
          id: '00000000-0000-4000-8000-000000000303',
          nome: 'Carla Melo',
          grupo: 'setter',
        },
        {
          id: '00000000-0000-4000-8000-000000000304',
          nome: 'Dora Melo',
          grupo: 'outside_hitter',
        },
        {
          id: '00000000-0000-4000-8000-000000000305',
          nome: 'Elena Melo',
          grupo: 'setter',
        },
      ],
    };
    abrirEtapa(PUB_A);
    montar();

    await screen.findByRole('heading', { name: 'Você foi convocado!' });

    // Só grupos com convocados, na ordem do catálogo (levantadores,
    // ponteiros, centrais, opostos, líberos, sem posição).
    const titulosDosGrupos = screen
      .getAllByRole('heading', { level: 3 })
      .map((item) => item.textContent);
    expect(titulosDosGrupos).toEqual([
      'Levantadores',
      'Ponteiros',
      'Líberos',
      'Sem posição',
    ]);
    expect(
      screen.queryByRole('region', { name: 'Grupo Centrais' }),
    ).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Grupo Opostos' }),
    ).toBeNull();

    const levantadores = screen.getByRole('region', {
      name: 'Grupo Levantadores',
    });
    expect(within(levantadores).getByText('Carla Melo')).toBeInTheDocument();
    expect(within(levantadores).getByText('Elena Melo')).toBeInTheDocument();
    expect(within(levantadores).queryByText('Aline Melo')).toBeNull();
    // Dentro do grupo vale a ordem devolvida pela API.
    const itens = within(levantadores).getAllByRole('listitem');
    expect(itens[0]?.textContent).toContain('Carla Melo');
    expect(itens[1]?.textContent).toContain('Elena Melo');

    expect(
      within(screen.getByRole('region', { name: 'Grupo Ponteiros' })).getByText(
        'Dora Melo',
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Grupo Líberos' })).getByText(
        'Aline Melo',
      ),
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole('region', { name: 'Grupo Sem posição' }),
      ).getByText('Bruno Melo'),
    ).toBeInTheDocument();
  });

  it('lista vazia mostra o vazio publicado sem grupos inventados', async () => {
    cenario.listas[PUB_A] = { convocado: false, convocados: [] };
    abrirEtapa(PUB_A);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '0 convocados' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Nenhum convocado publicado' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Grupo Levantadores' }),
    ).toBeNull();
  });

  it('carregamento da lista não mostra nome nenhum antes da resposta', async () => {
    const adiado = criarAdiado();
    cenario.adiadosLista[PUB_A] = adiado.promessa;
    abrirEtapa(PUB_A);
    montar();

    expect(
      await screen.findByText('Carregando a lista publicada…'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Etapa Publicada A' }),
    ).toBeInTheDocument();

    adiado.responder();
    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();
  });

  it('falha recuperável da lista oferece nova tentativa e depois mostra a lista', async () => {
    cenario.listaStatus[PUB_A] = 500;
    abrirEtapa(PUB_A);
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar a lista publicada',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeNull();

    delete cenario.listaStatus[PUB_A];
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();
    expect(chamadasDeLista(PUB_A).length).toBeGreaterThanOrEqual(2);
  });

  it('lista fora do contrato vira erro recuperável, sem completar nomes', async () => {
    cenario.listaInvalida[PUB_A] = true;
    abrirEtapa(PUB_A);
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar a lista publicada',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();

    cenario.listaInvalida[PUB_A] = false;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();
  });

  it('resposta de lista de outra etapa é rejeitada sem mostrar nomes alheios', async () => {
    // O endpoint devolve a etapa de PUB_B para o pedido de PUB_A (outra
    // etapa/categoria): nada com esse objeto pode aparecer.
    cenario.listaEtapaDivergente[PUB_A] = PUB_B;
    abrirEtapa(PUB_A);
    montar();

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar a lista publicada',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(screen.queryByText('Elisa Rocha')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
  });

  it('troca de etapa limpa a lista anterior durante o carregamento da nova', async () => {
    abrirEtapa(PUB_A);
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Você foi convocado!' });
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    const adiadoB = criarAdiado();
    cenario.adiadosLista[PUB_B] = adiadoB.promessa;
    await usuario.click(
      within(
        screen.getByRole('group', { name: 'Etapas da sua categoria' }),
      ).getByRole('button', { name: /Etapa Publicada B/ }),
    );

    expect(
      await screen.findByText('Carregando a lista publicada…'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Etapa Publicada B' }),
    ).toBeInTheDocument();
    // Nem a lista anterior nem a nova (ainda em voo) aparecem.
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(screen.queryByText('Elisa Rocha')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();

    adiadoB.responder();
    expect(
      await screen.findByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Elisa Rocha')).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
  });

  it('resultado tardio da lista de outra etapa é descartado ao voltar', async () => {
    abrirEtapa(PUB_A);
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Você foi convocado!' });

    const adiadoB = criarAdiado();
    cenario.adiadosLista[PUB_B] = adiadoB.promessa;
    const seletor = () =>
      screen.getByRole('group', { name: 'Etapas da sua categoria' });

    await usuario.click(
      within(seletor()).getByRole('button', { name: /Etapa Publicada B/ }),
    );
    expect(
      await screen.findByText('Carregando a lista publicada…'),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(chamadasDeLista(PUB_B).length).toBeGreaterThanOrEqual(1);
    });

    await usuario.click(
      within(seletor()).getByRole('button', { name: /Etapa Publicada A/ }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    adiadoB.responder();
    await descarregarPromessas();

    // A lista tardia de B não troca etapa, banner nem nomes de A.
    expect(
      screen.getByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Etapa Publicada A' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();
    expect(screen.queryByText('Elisa Rocha')).toBeNull();
    expect(screen.queryByText('Fabio Nunes')).toBeNull();
  });

  it('erro ao trocar para outra etapa não mostra a lista anterior', async () => {
    abrirEtapa(PUB_A);
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Você foi convocado!' });
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    cenario.detalheStatus[PUB_B] = 500;
    await usuario.click(
      within(
        screen.getByRole('group', { name: 'Etapas da sua categoria' }),
      ).getByRole('button', { name: /Etapa Publicada B/ }),
    );

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar esta etapa',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(screen.queryByText('Elisa Rocha')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(chamadasDeLista(PUB_B)).toHaveLength(0);
  });

  it('cancelamento na revalidação apaga a lista e preserva a resposta registrada', async () => {
    abrirEtapa(PUB_A);
    montar();
    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    const etapaA = cenario.etapas.find((item) => item.id === PUB_A);
    expect(etapaA).toBeDefined();
    if (etapaA !== undefined) {
      etapaA.estado = 'cancelled';
      etapaA.revisao = 5;
    }

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(
      await screen.findByRole('heading', { name: 'Etapa cancelada' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/foi cancelada pela comissão/)).toBeInTheDocument();
    expect(
      screen.getByText('Sua resposta registrada: disponível'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(screen.queryByText('Ana Beatriz')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Grupo Levantadores' }),
    ).toBeNull();
    expect(chamadasDeDetalhe(PUB_A).length).toBeGreaterThanOrEqual(2);
  });

  it('404 da lista na revalidação apaga nomes e banner antes do detalhe cancelado chegar', async () => {
    abrirEtapa(PUB_A);
    montar();
    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    // A comissão cancela: o GET da lista passa a responder 404 e o GET
    // do detalhe, paralelo, fica segurado numa promessa controlada.
    const etapaA = cenario.etapas.find((item) => item.id === PUB_A);
    expect(etapaA).toBeDefined();
    if (etapaA !== undefined) {
      etapaA.estado = 'cancelled';
      etapaA.revisao = 5;
    }
    const detalheAdiado = criarAdiado();
    cenario.adiadosDetalhe[PUB_A] = detalheAdiado.promessa;

    await revalidarPeloFoco();
    await waitFor(() => {
      expect(chamadasDeDetalhe(PUB_A).length).toBeGreaterThanOrEqual(2);
    });

    // A lista já respondeu 404: nomes e banner somem de imediato, ainda
    // com o detalhe em voo — o estado cancelado não chegou à tela.
    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar a lista publicada',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(screen.queryByText('Ana Beatriz')).toBeNull();
    expect(
      screen.queryByText('Sua resposta registrada: disponível'),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Etapa cancelada' }),
    ).toBeNull();

    // Liberado o detalhe, o cancelamento confirmado assume a tela e a
    // resposta registrada é preservada, sem nomes nem banner.
    detalheAdiado.responder();
    expect(
      await screen.findByRole('heading', { name: 'Etapa cancelada' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/foi cancelada pela comissão/)).toBeInTheDocument();
    expect(
      screen.getByText('Sua resposta registrada: disponível'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', {
        name: 'Não foi possível carregar a lista publicada',
      }),
    ).toBeNull();
  });

  it('falha da lista na revalidação apaga nomes e banner já carregados até leitura válida', async () => {
    abrirEtapa(PUB_A);
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Você foi convocado!' });
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    cenario.listaStatus[PUB_A] = 500;
    await revalidarPeloFoco();

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar a lista publicada',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();

    // Só uma leitura válida traz nomes e banner de volta.
    delete cenario.listaStatus[PUB_A];
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();
  });

  it('resposta de outra etapa na revalidação apaga a lista já carregada', async () => {
    abrirEtapa(PUB_A);
    montar();
    await screen.findByRole('heading', { name: 'Você foi convocado!' });
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    cenario.listaEtapaDivergente[PUB_A] = PUB_B;
    await revalidarPeloFoco();

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar a lista publicada',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(screen.queryByText('Elisa Rocha')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeNull();
  });

  it('resposta inválida na revalidação apaga a lista já carregada', async () => {
    abrirEtapa(PUB_A);
    montar();
    await screen.findByRole('heading', { name: 'Você foi convocado!' });
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    cenario.listaInvalida[PUB_A] = true;
    await revalidarPeloFoco();

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar a lista publicada',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeNull();
  });

  it('etapa alheia na URL não pede a lista nem mostra nome algum', async () => {
    abrirEtapa(DESCONHECIDA);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Etapa não encontrada' }),
    ).toBeInTheDocument();
    expect(chamadasDeLista(DESCONHECIDA)).toHaveLength(0);
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(screen.queryByText('Elisa Rocha')).toBeNull();
  });

  it('remoção do parâmetro pela navegação do cliente sai da lista publicada para a inicial, sem remontar nem popstate', async () => {
    abrirEtapa(PUB_A);
    const vista = montar();
    expect(
      await screen.findByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();

    // Mesmo componente montado, nova busca sem etapa: é a saída pelo
    // Link da barra para /convocacoes, que não emite popstate. A lista
    // publicada anterior não pode conviver com a etapa inicial escolhida
    // pela lista da categoria (a aberta mais próxima).
    removerEtapaPelaNavegacaoDoCliente(vista);

    expect(
      await screen.findByRole('heading', { name: 'Etapa Aberta' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Você estará disponível para esta etapa?'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Você foi convocado!' }),
    ).toBeNull();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(screen.queryByText('Elisa Rocha')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Etapa Publicada A' }),
    ).toBeNull();
    expect(chamadasDeDetalhe(ABERTA).length).toBeGreaterThanOrEqual(1);
  });
});
