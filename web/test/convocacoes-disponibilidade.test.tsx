import {
  act,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ConvocacoesDaCategoria from '../app/(atleta)/convocacoes/page';
import { PaginaConvocacoes } from '../components/convocacoes/pagina-convocacoes';
import { ToastProvider } from '../components/ui/toast';

// Testes de A15/A17 (spec ligas-e-convocacao → "Prazo e disponibilidade";
// design, decisões 2 e 4; screens/a15-... e a17-...):
//
//   - sem resposta e com o prazo aberto, A15 grava disponível/indisponível
//     com a revisão lida (zero na primeira resposta);
//   - depois de responder, A17 mostra a resposta e a previsão de
//     publicação e permite alterar só dentro do prazo, sempre com a
//     revisão capturada; cancelar a alteração não grava nada;
//   - com o prazo vencido — inclusive com o estado persistido ainda
//     aberto, antes do job — vale A17 sem alteração, com ou sem resposta;
//   - falha recuperável preserva a escolha para tentar de novo; conflito
//     e resposta incerta relêem a etapa e mostram o dado canônico, sem
//     regravar sozinhos;
//   - cruzar o prazo no relógio local (timeout na fronteira) ou receber
//     releitura fechada com a mesma revisão encerra a alteração aberta e
//     volta a A17 sem o formulário;
//   - resposta incerta/conflito bloqueia um novo PUT enquanto a releitura
//     canônica estiver pendente ou tiver falhado, liberando só depois de
//     uma leitura bem-sucedida (pela recuperação existente);
//   - /convocacoes funciona sem etapa na URL (a lista da categoria escolhe
//     a aberta mais próxima), aceita o link direto e mostra estado próprio
//     para destino inválido, lista vazia e erros de leitura;
//   - a navegação cliente do Next na mesma rota (Link da barra para
//     /convocacoes, sem remontar nem popstate) que remove o parâmetro
//     etapa sai da etapa anterior ou do erro de deep link para a etapa
//     inicial, e a seleção manual continua valendo depois dela;
//   - resultado tardio (detalhe ou PUT) de outra etapa é descartado;
//   - publicada despacha para A16 com a lista do endpoint próprio
//     (mock abaixo; a cobertura completa está em convocacoes-lista) e
//     cancelada tem estado explícito, sem disponibilidade nem lista.
//
// Fidelidade visual (Stitch 2.3) e regras preservadas frente aos
// protótipos: o seletor de etapas da categoria substitui a etapa fixa dos
// protótipos; as abas "Disponibilidade/Convocados" ficam no topo e
// alternam as visões da mesma etapa (Disponibilidade com formulário/resumo
// e Convocados com A16 publicada ou A17 em breve), sem trocar a seleção e
// com setas do teclado e roving tabindex; as opções de A15 ganham confirmação explícita com
// a revisão, em vez de só trocar o destaque; "Etapas anteriores"
// (histórico navegável) continua fora; "Lembrar quando publicar" em A17
// dá feedback local acessível usando a data prevista de publicação,
// preservado por etapa ao alternar as abas, sem criar assinatura no
// servidor; a barra inferior vem do layout do atleta, sem este arquivo
// habilitá-la.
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
};

type Chamada = {
  url: string;
  metodo: string;
  init: RequestInit | undefined;
  corpo: unknown;
};

const A = '00000000-0000-4000-8000-000000000201';
const B = '00000000-0000-4000-8000-000000000202';
const FECHADA = '00000000-0000-4000-8000-000000000203';
const ENCERRADA = '00000000-0000-4000-8000-000000000204';
const PUBLICADA = '00000000-0000-4000-8000-000000000205';
const CANCELADA = '00000000-0000-4000-8000-000000000206';
const DESCONHECIDA = '00000000-0000-4000-8000-000000000299';

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  etapas: [] as EtapaBruta[],
  disponibilidades: {} as Record<string, DisponibilidadeDaApi | null>,
  listaStatus: 200,
  detalhesInvalidos: {} as Record<string, boolean>,
  detalheStatus: {} as Record<string, number>,
  disponibilidadeFechadaNoDetalhe: {} as Record<string, boolean>,
  adiadosDetalhe: {} as Record<string, Promise<void>>,
  adiadoPut: null as Promise<void> | null,
  putStatus: 200,
  concorrenteNoPut: null as DisponibilidadeDaApi | null,
  falharAposGravarNoPut: false,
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
      replace: (destino: string) => {
        cenario.substituidoPor = destino;
      },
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
  // Dia civil de São Paulo (UTC−3): das 21h à meia-noite o de UTC já virou.
  const agora = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const base = new Date(
    Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate() + dias),
  );
  return instanteDaDataCivil(base.toISOString().slice(0, 10), hora);
}

function diaMesNoClube(instante: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).format(new Date(instante));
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
    inicio: emDias(10, '19:30'),
    local: 'Ginásio La Salle · Canoas',
    prazo_disponibilidade: emDias(7, '12:00'),
    previsao_publicacao: emDias(8, '08:00'),
    estado: 'open_availability',
    revisao: 1,
    vagas: { ...VAGAS },
    ...ajustes,
  };
}

function criarEtapasPadrao(): EtapaBruta[] {
  return [
    etapaBruta(A, 'Etapa 3 · Canoas'),
    etapaBruta(B, 'Etapa 4 · Semifinal', {
      inicio: emDias(12, '09:00'),
      prazo_disponibilidade: emDias(10, '12:00'),
      previsao_publicacao: emDias(11, '08:00'),
    }),
    etapaBruta(FECHADA, 'Etapa 2 · Rodada', {
      inicio: emDias(5, '16:00'),
      prazo_disponibilidade: emDias(-1, '08:00'),
      previsao_publicacao: emDias(1, '08:00'),
    }),
    etapaBruta(ENCERRADA, 'Etapa 1 · Porto Alegre', {
      inicio: emDias(4, '16:00'),
      prazo_disponibilidade: emDias(-2, '08:00'),
      previsao_publicacao: emDias(1, '08:00'),
      estado: 'closed_waiting_list',
      revisao: 2,
    }),
    etapaBruta(PUBLICADA, 'Etapa Final · São Leopoldo', {
      inicio: emDias(3, '16:00'),
      prazo_disponibilidade: emDias(-3, '08:00'),
      previsao_publicacao: emDias(-2, '08:00'),
      estado: 'published',
      revisao: 4,
    }),
    etapaBruta(CANCELADA, 'Etapa Cancelada', {
      inicio: emDias(15, '16:00'),
      estado: 'cancelled',
      revisao: 2,
    }),
  ];
}

function disponibilidadeAbertaNaApi(etapa: EtapaBruta): boolean {
  return (
    etapa.estado === 'open_availability' &&
    Date.now() < Date.parse(etapa.prazo_disponibilidade)
  );
}

function detalheDe(etapa: EtapaBruta): unknown {
  const disponibilidade = cenario.disponibilidades[etapa.id] ?? null;
  return {
    ...etapa,
    disponibilidade_aberta:
      cenario.disponibilidadeFechadaNoDetalhe[etapa.id] === true
        ? false
        : disponibilidadeAbertaNaApi(etapa),
    disponibilidade:
      disponibilidade === null
        ? null
        : {
            disponivel: disponibilidade.disponivel,
            revisao: disponibilidade.revisao,
          },
  };
}

function criarAdiado(): {
  promessa: Promise<void>;
  responder: () => void;
} {
  let responder!: () => void;
  const promessa = new Promise<void>((resolve) => {
    responder = resolve;
  });
  return { promessa, responder };
}

function urlDaChamada(chamada: { url: string }): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function chamadasDeDetalhe(id: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      chamada.metodo === 'GET' &&
      urlDaChamada(chamada).pathname ===
        `/api/atleta/etapas/${encodeURIComponent(id)}`,
  );
}

function chamadasDePut(): Chamada[] {
  return cenario.chamadas.filter((chamada) => chamada.metodo === 'PUT');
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

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.etapas = criarEtapasPadrao();
  cenario.disponibilidades = {
    [A]: null,
    [B]: null,
    [FECHADA]: { disponivel: true, revisao: 1 },
    [ENCERRADA]: null,
    [PUBLICADA]: { disponivel: true, revisao: 1 },
    [CANCELADA]: null,
  };
  cenario.listaStatus = 200;
  cenario.detalhesInvalidos = {};
  cenario.detalheStatus = {};
  cenario.disponibilidadeFechadaNoDetalhe = {};
  cenario.adiadosDetalhe = {};
  cenario.adiadoPut = null;
  cenario.putStatus = 200;
  cenario.concorrenteNoPut = null;
  cenario.falharAposGravarNoPut = false;
  cenario.chamadas.length = 0;

  window.history.replaceState({}, '', '/convocacoes');

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();
      const corpo =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      cenario.chamadas.push({
        url: `${url.pathname}${url.search}`,
        metodo,
        init,
        corpo,
      });

      if (url.pathname === '/api/atleta/etapas' && metodo === 'GET') {
        if (cenario.listaStatus !== 200) {
          return erro(cenario.listaStatus, 'falha na lista');
        }
        const etapas = [...cenario.etapas].sort((a, b) => {
          const porInicio = Date.parse(a.inicio) - Date.parse(b.inicio);
          return porInicio !== 0 ? porInicio : a.id.localeCompare(b.id);
        });
        return json(200, { etapas });
      }

      const correspondencia =
        /^\/api\/atleta\/etapas\/([^/]+)(\/disponibilidade|\/lista)?$/.exec(
          url.pathname,
        );
      if (correspondencia !== null) {
        const id = decodeURIComponent(correspondencia[1] ?? '');

        if (correspondencia[2] === '/lista' && metodo === 'GET') {
          const etapa = cenario.etapas.find((item) => item.id === id);
          if (etapa === undefined || etapa.estado !== 'published') {
            return erro(404, 'etapa não encontrada');
          }
          return json(200, {
            etapa,
            convocado: false,
            convocados: [
              {
                id: '00000000-0000-4000-8000-000000000301',
                nome: 'Atleta Da Lista Publicada',
                grupo: 'setter',
              },
            ],
          });
        }

        if (correspondencia[2] === '/disponibilidade' && metodo === 'PUT') {
          if (cenario.adiadoPut !== null) {
            const adiado = cenario.adiadoPut;
            cenario.adiadoPut = null;
            await adiado;
          }

          if (
            cenario.concorrenteNoPut !== null &&
            cenario.disponibilidades[id] !== undefined
          ) {
            cenario.disponibilidades[id] = cenario.concorrenteNoPut;
            cenario.concorrenteNoPut = null;
            return erro(409, 'a etapa foi alterada por outra operação');
          }

          if (cenario.putStatus !== 200) {
            return erro(cenario.putStatus, 'falha ao gravar');
          }

          const etapa = cenario.etapas.find((item) => item.id === id);
          if (etapa === undefined) {
            return erro(404, 'etapa não encontrada');
          }
          if (!disponibilidadeAbertaNaApi(etapa)) {
            return erro(403, 'o prazo de disponibilidade encerrou');
          }

          const pedido = corpo as DisponibilidadeDaApi;
          const atual = cenario.disponibilidades[id] ?? null;
          const revisaoAtual = atual?.revisao ?? 0;
          if (pedido.revisao !== revisaoAtual) {
            return erro(409, 'a etapa foi alterada por outra operação');
          }

          const gravada: DisponibilidadeDaApi = {
            disponivel: pedido.disponivel,
            revisao: revisaoAtual + 1,
          };
          cenario.disponibilidades[id] = gravada;

          if (cenario.falharAposGravarNoPut) {
            cenario.falharAposGravarNoPut = false;
            throw new TypeError('falha de rede após a gravação');
          }

          return json(200, gravada);
        }

        if (metodo === 'GET') {
          const adiado = cenario.adiadosDetalhe[id];
          if (adiado !== undefined) {
            delete cenario.adiadosDetalhe[id];
            await adiado;
          }

          const etapa = cenario.etapas.find((item) => item.id === id);
          if (etapa === undefined) {
            return erro(404, 'etapa não encontrada');
          }
          const statusDoDetalhe = cenario.detalheStatus[id];
          if (statusDoDetalhe !== undefined && statusDoDetalhe !== 200) {
            return erro(statusDoDetalhe, 'falha ao carregar o detalhe');
          }
          if (cenario.detalhesInvalidos[id] === true) {
            return json(200, {
              ...etapa,
              disponibilidade: cenario.disponibilidades[id] ?? null,
            });
          }
          return json(200, detalheDe(etapa));
        }
      }

      throw new Error(
        `chamada inesperada em A15/A17: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('A15/A17 · Convocações', () => {
  it('a rota /convocacoes monta a tela de carregamento', () => {
    const html = renderToStaticMarkup(
      <ToastProvider>
        <ConvocacoesDaCategoria />
      </ToastProvider>,
    );
    expect(html).toContain('Carregando as suas convocações');
  });

  it('sem etapa na URL escolhe a aberta mais próxima e mostra A15', async () => {
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole('region', { name: 'Etapa selecionada' }),
      ).getByText('Liga Gaúcha 2026'),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Ginásio La Salle · Canoas/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Responda até .*faltam 7 dias/)).toBeInTheDocument();
    expect(
      screen.getByText('Você estará disponível para esta etapa?'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Se você for convocado, avisaremos quando a lista for publicada.',
      ),
    ).toBeInTheDocument();

    const disponivel = screen.getByRole('button', {
      name: 'Estou disponível',
    });
    expect(disponivel).toHaveAttribute('aria-pressed', 'false');
    expect(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    ).toHaveAttribute('aria-pressed', 'false');
    expect(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    ).toBeDisabled();

    const lista = screen.getByRole('group', {
      name: 'Etapas da sua categoria',
    });
    expect(within(lista).getAllByRole('button')).toHaveLength(6);
    expect(
      within(lista).getByRole('button', {
        name: /Etapa 3 · Canoas · .* · Disponibilidade aberta/,
      }),
    ).toBeInTheDocument();

    const chamadaDaLista = cenario.chamadas.find(
      (chamada) =>
        chamada.metodo === 'GET' &&
        urlDaChamada(chamada).pathname === '/api/atleta/etapas',
    );
    expect(chamadaDaLista?.init?.cache).toBe('no-store');
    expect(chamadasDeDetalhe(A).length).toBeGreaterThanOrEqual(1);
    expect(chamadasDePut()).toHaveLength(0);
  });

  it('responder "Estou disponível" grava com revisão zero e abre A17', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });

    await usuario.click(
      screen.getByRole('button', { name: 'Estou disponível' }),
    );
    expect(
      screen.getByRole('button', { name: 'Estou disponível' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );

    await waitFor(() => expect(chamadasDePut()).toHaveLength(1));
    expect(chamadasDePut()[0]?.url).toBe(
      `/api/atleta/etapas/${A}/disponibilidade`,
    );
    expect(chamadasDePut()[0]?.corpo).toEqual({ disponivel: true, revisao: 0 });

    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Sua resposta: disponível')).toBeInTheDocument();
    expect(screen.getByText(/com previsão para/)).toBeInTheDocument();
    expect(
      screen.getByText(/Publicação prevista para/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Pode alterar até/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Alterar' })).toBeInTheDocument();
    expect(await screen.findByText('Disponibilidade registrada')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Confirmar disponibilidade' }),
    ).toBeNull();
  });

  it('responder "Não estarei disponível" grava a indisponibilidade e abre A17', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });

    await usuario.click(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );

    await waitFor(() => expect(chamadasDePut()).toHaveLength(1));
    expect(chamadasDePut()[0]?.corpo).toEqual({
      disponivel: false,
      revisao: 0,
    });

    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Sua resposta: indisponível')).toBeInTheDocument();
    expect(
      await screen.findByText('Indisponibilidade registrada'),
    ).toBeInTheDocument();
  });

  it('A17 permite alterar dentro do prazo com a revisão vigente e cancelar não grava', async () => {
    cenario.disponibilidades[A] = { disponivel: false, revisao: 2 };
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Sua resposta: indisponível')).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Alterar' }));
    expect(
      await screen.findByText('Alterar sua disponibilidade'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('button', { name: 'Salvar alteração' }),
    ).toBeDisabled();

    await usuario.click(
      screen.getByRole('button', { name: 'Cancelar alteração' }),
    );
    expect(screen.getByText('Sua resposta: indisponível')).toBeInTheDocument();
    expect(chamadasDePut()).toHaveLength(0);

    await usuario.click(screen.getByRole('button', { name: 'Alterar' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Estou disponível' }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alteração' }),
    );

    await waitFor(() => expect(chamadasDePut()).toHaveLength(1));
    expect(chamadasDePut()[0]?.corpo).toEqual({ disponivel: true, revisao: 2 });

    expect(
      await screen.findByText('Sua resposta: disponível'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Salvar alteração' }),
    ).toBeNull();
  });

  it('prazo vencido antes do job persistir (estado ainda aberto) mostra A17 sem alterar', async () => {
    window.history.replaceState({}, '', `/convocacoes?etapa=${FECHADA}`);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Sua resposta: disponível')).toBeInTheDocument();
    expect(
      screen.getByText('O prazo para alterar encerrou.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Prazo de disponibilidade encerrado'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alterar' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Estou disponível' }),
    ).toBeNull();

    const lista = screen.getByRole('group', {
      name: 'Etapas da sua categoria',
    });
    expect(
      within(lista).getByRole('button', {
        name: /Etapa 2 · Rodada · .* · Aguardando lista/,
      }),
    ).toBeInTheDocument();
  });

  it('prazo encerrado sem resposta mostra A17 com a ausência registrada', async () => {
    window.history.replaceState({}, '', `/convocacoes?etapa=${ENCERRADA}`);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Sua resposta: não registrada'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('O prazo para responder encerrou.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alterar' })).toBeNull();
    expect(screen.queryByRole('button', { name: /disponível/ })).toBeNull();
  });

  it('falha recuperável no envio preserva a escolha e permite tentar de novo', async () => {
    cenario.putStatus = 500;
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });
    const detalhesAntes = chamadasDeDetalhe(A).length;

    await usuario.click(
      screen.getByRole('button', { name: 'Estou disponível' }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );

    expect(
      await screen.findByText(/Não foi possível salvar sua disponibilidade/),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Você estará disponível para esta etapa?'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Estou disponível' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Disponibilidade registrada')).toBeNull();
    expect(chamadasDePut()).toHaveLength(1);

    // A etapa é relida depois da falha incerta; o novo envio só volta a
    // ficar liberado quando essa leitura confirma o estado canônico.
    await waitFor(() => {
      expect(chamadasDeDetalhe(A).length).toBeGreaterThan(detalhesAntes);
    });
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
      ).toBeEnabled();
    });

    cenario.putStatus = 200;
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );
    await waitFor(() => expect(chamadasDePut()).toHaveLength(2));
    expect(chamadasDePut()[1]?.corpo).toEqual({ disponivel: true, revisao: 0 });

    expect(
      await screen.findByText('Sua resposta: disponível'),
    ).toBeInTheDocument();
  });

  it('em conflito relê a etapa, mostra a resposta canônica e não regrava sozinho', async () => {
    cenario.disponibilidades[A] = { disponivel: true, revisao: 1 };
    const usuario = userEvent.setup();
    montar();
    await screen.findByText('Sua resposta: disponível');

    await usuario.click(screen.getByRole('button', { name: 'Alterar' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    );
    cenario.concorrenteNoPut = { disponivel: true, revisao: 3 };
    const releitura = criarAdiado();
    cenario.adiadosDetalhe[A] = releitura.promessa;
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alteração' }),
    );

    expect(
      await screen.findByText(/alterada em outro dispositivo/),
    ).toBeInTheDocument();
    releitura.responder();
    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Sua resposta: disponível')).toBeInTheDocument();
    expect(chamadasDePut()).toHaveLength(1);

    // A próxima alteração usa a revisão canônica relida (3), não a antiga.
    await usuario.click(screen.getByRole('button', { name: 'Alterar' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alteração' }),
    );
    await waitFor(() => expect(chamadasDePut()).toHaveLength(2));
    expect(chamadasDePut()[1]?.corpo).toEqual({
      disponivel: false,
      revisao: 3,
    });
    expect(
      await screen.findByText('Sua resposta: indisponível'),
    ).toBeInTheDocument();
  });

  it('resposta incerta após gravar relê a etapa e mostra a resposta registrada', async () => {
    cenario.falharAposGravarNoPut = true;
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });

    await usuario.click(
      screen.getByRole('button', { name: 'Estou disponível' }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Sua resposta: disponível')).toBeInTheDocument();
    expect(
      screen.getByText(/Não foi possível salvar sua disponibilidade/),
    ).toBeInTheDocument();
    expect(screen.queryByText('Disponibilidade registrada')).toBeNull();
    expect(chamadasDePut()).toHaveLength(1);
  });

  it('cruzar o prazo com a alteração aberta volta a A17 e esconde o formulário', async () => {
    const etapaA = cenario.etapas.find((item) => item.id === A);
    expect(etapaA).toBeDefined();
    const prazoMs = Date.now() + 60_000;
    if (etapaA !== undefined) {
      etapaA.prazo_disponibilidade = new Date(prazoMs).toISOString();
    }
    cenario.disponibilidades[A] = { disponivel: true, revisao: 1 };
    window.history.replaceState({}, '', `/convocacoes?etapa=${A}`);

    // Captura os timers via window.setTimeout para disparar manualmente o
    // da fronteira do prazo, sem depender do relógio real nem de esperas.
    type TemporizadorCapturado = {
      id: number;
      callback: TimerHandler;
      atraso: number | undefined;
      cancelado: boolean;
    };
    const capturados: TemporizadorCapturado[] = [];
    const setTimeoutOriginal = window.setTimeout;
    const clearTimeoutOriginal = window.clearTimeout;
    window.setTimeout = ((
      callback: TimerHandler,
      atraso?: number,
      ...args: unknown[]
    ) => {
      const id = setTimeoutOriginal(callback, atraso, ...args);
      capturados.push({ id, callback, atraso, cancelado: false });
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      const capturado = capturados.find((item) => item.id === id);
      if (capturado !== undefined) {
        capturado.cancelado = true;
      }
      clearTimeoutOriginal(id);
    }) as typeof window.clearTimeout;

    try {
      const usuario = userEvent.setup();
      montar();

      expect(
        await screen.findByRole('heading', {
          name: 'Lista ainda não publicada',
        }),
      ).toBeInTheDocument();
      await usuario.click(screen.getByRole('button', { name: 'Alterar' }));
      expect(
        await screen.findByText('Alterar sua disponibilidade'),
      ).toBeInTheDocument();
      await usuario.click(
        screen.getByRole('button', { name: 'Não estarei disponível' }),
      );
      expect(
        screen.getByRole('button', { name: 'Salvar alteração' }),
      ).toBeEnabled();

      // O timer do prazo é o único agendado para dezenas de segundos.
      const temporizadorDoPrazo = capturados
        .filter((item) => !item.cancelado && (item.atraso ?? 0) > 10_000)
        .at(-1);
      expect(temporizadorDoPrazo).toBeDefined();
      if (temporizadorDoPrazo === undefined) {
        throw new Error('timer do prazo não capturado');
      }
      clearTimeoutOriginal(temporizadorDoPrazo.id);
      temporizadorDoPrazo.cancelado = true;

      // Corrida reproduzida: o timer dispara 1 ms antes do prazo (o `agora`
      // registrado ainda está anterior ao prazo), mas o relógio avança para
      // o prazo antes de o efeito seguinte rodar. Enquanto o estado estiver
      // anterior ao prazo, o efeito precisa reagendar um timer corretivo de
      // atraso zero em vez de abandonar o agendamento.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(prazoMs - 1);
        const totalAntesDaCorrida = capturados.length;
        act(() => {
          if (typeof temporizadorDoPrazo.callback === 'function') {
            (temporizadorDoPrazo.callback as () => void)();
          }
          vi.setSystemTime(prazoMs);
        });
        expect(
          screen.getByRole('button', { name: 'Salvar alteração' }),
        ).toBeEnabled();

        const temporizadorCorretivo = capturados
          .slice(totalAntesDaCorrida)
          .find((item) => !item.cancelado && item.atraso === 0);
        expect(temporizadorCorretivo).toBeDefined();
        if (temporizadorCorretivo === undefined) {
          throw new Error('timer corretivo de atraso zero não agendado');
        }
        clearTimeoutOriginal(temporizadorCorretivo.id);
        temporizadorCorretivo.cancelado = true;
        act(() => {
          if (typeof temporizadorCorretivo.callback === 'function') {
            (temporizadorCorretivo.callback as () => void)();
          }
        });
      } finally {
        vi.useRealTimers();
      }
    } finally {
      window.setTimeout = setTimeoutOriginal;
      window.clearTimeout = clearTimeoutOriginal;
    }

    // O timeout da fronteira fecha a janela sem esperar nenhuma releitura.
    expect(
      screen.getByText('O prazo para alterar encerrou.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Salvar alteração' }),
    ).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Sua resposta: disponível')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alterar' })).toBeNull();
    expect(chamadasDePut()).toHaveLength(0);
  }, 10_000);

  it('releitura fechada com a mesma revisão encerra a alteração aberta', async () => {
    cenario.disponibilidades[A] = { disponivel: true, revisao: 1 };
    window.history.replaceState({}, '', `/convocacoes?etapa=${A}`);
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Alterar' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    );
    expect(
      screen.getByRole('button', { name: 'Salvar alteração' }),
    ).toBeEnabled();
    const detalhesAntes = chamadasDeDetalhe(A).length;

    // A releitura devolve a mesma revisão (1), mas já fechada.
    cenario.disponibilidadeFechadaNoDetalhe[A] = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(chamadasDeDetalhe(A).length).toBeGreaterThan(detalhesAntes);
      expect(
        screen.getByText('O prazo para alterar encerrou.'),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('button', { name: 'Salvar alteração' }),
    ).toBeNull();
    expect(screen.getByText('Sua resposta: disponível')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alterar' })).toBeNull();
    expect(chamadasDePut()).toHaveLength(0);
  });

  it('resposta incerta com releitura pendente bloqueia novo envio até a leitura voltar', async () => {
    cenario.putStatus = 503;
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });

    // A próxima releitura (a do PUT incerto) fica pendente.
    const adiadoDetalhe = criarAdiado();
    cenario.adiadosDetalhe[A] = adiadoDetalhe.promessa;

    await usuario.click(
      screen.getByRole('button', { name: 'Estou disponível' }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );

    expect(
      await screen.findByText(/Não foi possível salvar sua disponibilidade/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Os dados foram atualizados/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Estou disponível' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    ).toBeDisabled();
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );
    expect(chamadasDePut()).toHaveLength(1);

    adiadoDetalhe.responder();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
      ).toBeEnabled();
    });
    expect(
      screen.getByRole('button', { name: 'Estou disponível' }),
    ).toHaveAttribute('aria-pressed', 'true');

    cenario.putStatus = 200;
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );
    await waitFor(() => expect(chamadasDePut()).toHaveLength(2));
    expect(chamadasDePut()[1]?.corpo).toEqual({ disponivel: true, revisao: 0 });
    expect(
      await screen.findByText('Sua resposta: disponível'),
    ).toBeInTheDocument();
  });

  it('conflito com releitura falha bloqueia o envio e a nova leitura libera a revisão canônica', async () => {
    cenario.disponibilidades[A] = { disponivel: true, revisao: 1 };
    const usuario = userEvent.setup();
    montar();
    expect(
      await screen.findByText('Sua resposta: disponível'),
    ).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Alterar' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    );
    cenario.concorrenteNoPut = { disponivel: true, revisao: 3 };
    cenario.detalheStatus[A] = 500;
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alteração' }),
    );

    expect(
      await screen.findByText(/alterada em outro dispositivo/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Os dados foram atualizados/)).toBeNull();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Salvar alteração' }),
      ).toBeDisabled();
      expect(
        screen.getByRole('button', { name: 'Tentar novamente' }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alteração' }),
    );
    expect(chamadasDePut()).toHaveLength(1);

    delete cenario.detalheStatus[A];
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Sua resposta: disponível')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Salvar alteração' }),
    ).toBeNull();

    await usuario.click(screen.getByRole('button', { name: 'Alterar' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Não estarei disponível' }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alteração' }),
    );
    await waitFor(() => expect(chamadasDePut()).toHaveLength(2));
    expect(chamadasDePut()[1]?.corpo).toEqual({
      disponivel: false,
      revisao: 3,
    });
    expect(
      await screen.findByText('Sua resposta: indisponível'),
    ).toBeInTheDocument();
  });

  it('destino inexistente tem estado próprio e volta à seleção da categoria', async () => {
    window.history.replaceState({}, '', `/convocacoes?etapa=${DESCONHECIDA}`);
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Etapa não encontrada' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Confirmar disponibilidade' }),
    ).toBeNull();
    expect(
      screen.getByRole('group', { name: 'Etapas da sua categoria' }),
    ).toBeInTheDocument();

    await usuario.click(
      screen.getByRole('button', { name: 'Ver etapas da categoria' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(window.location.search).toContain(`etapa=${A}`);
    });
  });

  it('destino malformado na URL é tratado como indisponível, sem inventar etapa', async () => {
    window.history.replaceState({}, '', '/convocacoes?etapa=nao-e-uuid');
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Etapa não encontrada' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /disponível/ }),
    ).toBeNull();
  });

  it('link direto abre a etapa pedida e a seleção troca pelo ID e pela URL', async () => {
    window.history.replaceState({}, '', `/convocacoes?etapa=${B}`);
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Etapa 4 · Semifinal' }),
    ).toBeInTheDocument();
    expect(chamadasDeDetalhe(B).length).toBeGreaterThanOrEqual(1);
    expect(chamadasDeDetalhe(A)).toHaveLength(0);

    const lista = screen.getByRole('group', {
      name: 'Etapas da sua categoria',
    });
    await usuario.click(
      within(lista).getByRole('button', { name: /Etapa 3 · Canoas/ }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(window.location.search).toContain(`etapa=${A}`);
    });
    expect(chamadasDeDetalhe(A).length).toBeGreaterThanOrEqual(1);
  });

  it('remoção do parâmetro pela navegação do cliente sai da etapa anterior para a inicial, sem remontar nem popstate', async () => {
    window.history.replaceState({}, '', `/convocacoes?etapa=${B}`);
    const vista = montar();
    const usuario = userEvent.setup();

    expect(
      await screen.findByRole('heading', { name: 'Etapa 4 · Semifinal' }),
    ).toBeInTheDocument();

    // Mesmo componente montado, nova busca sem etapa: é a saída pelo
    // Link da barra para /convocacoes, que não emite popstate.
    removerEtapaPelaNavegacaoDoCliente(vista);

    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Etapa 4 · Semifinal' }),
    ).toBeNull();
    expect(chamadasDeDetalhe(A).length).toBeGreaterThanOrEqual(1);

    // A seleção manual continua valendo depois da troca pela URL: o
    // seletor troca etapa e parâmetro sem ser revertido pela navegação.
    const lista = screen.getByRole('group', {
      name: 'Etapas da sua categoria',
    });
    await usuario.click(
      within(lista).getByRole('button', { name: /Etapa 4 · Semifinal/ }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Etapa 4 · Semifinal' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(window.location.search).toContain(`etapa=${B}`);
    });
    expect(chamadasDeDetalhe(B).length).toBeGreaterThanOrEqual(2);
  });

  it('remoção do parâmetro pela navegação do cliente sai do erro de deep link para a inicial', async () => {
    window.history.replaceState({}, '', `/convocacoes?etapa=${DESCONHECIDA}`);
    const vista = montar();

    expect(
      await screen.findByRole('heading', { name: 'Etapa não encontrada' }),
    ).toBeInTheDocument();

    removerEtapaPelaNavegacaoDoCliente(vista);

    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Etapa não encontrada' }),
    ).toBeNull();
    expect(chamadasDeDetalhe(A).length).toBeGreaterThanOrEqual(1);
    expect(chamadasDePut()).toHaveLength(0);
  });

  it('resultado tardio do detalhe de outra etapa é descartado', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });

    const adiadoB = criarAdiado();
    cenario.adiadosDetalhe[B] = adiadoB.promessa;

    const lista = screen.getByRole('group', {
      name: 'Etapas da sua categoria',
    });
    await usuario.click(
      within(lista).getByRole('button', { name: /Etapa 4 · Semifinal/ }),
    );
    expect(
      await screen.findByText('Carregando a etapa…'),
    ).toBeInTheDocument();

    await usuario.click(
      within(lista).getByRole('button', { name: /Etapa 3 · Canoas/ }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();

    adiadoB.responder();
    await descarregarPromessas();

    expect(
      screen.getByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Etapa 4 · Semifinal' }),
    ).toBeNull();
    expect(chamadasDeDetalhe(B).length).toBeGreaterThanOrEqual(1);
  });

  it('resultado tardio de um PUT de outra etapa não altera a etapa atual', async () => {
    const adiadoPut = criarAdiado();
    cenario.adiadoPut = adiadoPut.promessa;
    const usuario = userEvent.setup();
    const vista = montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });

    await usuario.click(
      screen.getByRole('button', { name: 'Estou disponível' }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Confirmar disponibilidade' }),
    );
    await waitFor(() => expect(chamadasDePut()).toHaveLength(1));

    await act(async () => {
      window.history.replaceState({}, '', `/convocacoes?etapa=${B}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    // O Next também rerenderiza a rota com a nova busca nessa navegação.
    vista.rerender(arvoreDaPagina());
    expect(
      await screen.findByRole('heading', { name: 'Etapa 4 · Semifinal' }),
    ).toBeInTheDocument();

    adiadoPut.responder();
    await descarregarPromessas();

    expect(
      screen.getByRole('heading', { name: 'Etapa 4 · Semifinal' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Sua resposta:/)).toBeNull();
    expect(screen.queryByText('Disponibilidade registrada')).toBeNull();
    expect(chamadasDePut()).toHaveLength(1);
  });

  it('sem etapas na categoria mostra o vazio sem ações inventadas', async () => {
    cenario.etapas = [];
    cenario.disponibilidades = {};
    montar();

    expect(
      await screen.findByRole('heading', {
        name: 'Nenhuma etapa na sua categoria',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('group', { name: 'Etapas da sua categoria' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /disponível/ }),
    ).toBeNull();
    expect(chamadasDePut()).toHaveLength(0);
  });

  it('falha ao carregar a lista é recuperável pelo botão de tentar de novo', async () => {
    cenario.listaStatus = 500;
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar as etapas',
      }),
    ).toBeInTheDocument();
    expect(chamadasDeDetalhe(A)).toHaveLength(0);

    cenario.listaStatus = 200;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
  });

  it('detalhe fora do contrato vira erro recuperável, sem completar a tela', async () => {
    cenario.detalhesInvalidos[A] = true;
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar esta etapa',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Confirmar disponibilidade' }),
    ).toBeNull();

    cenario.detalhesInvalidos[A] = false;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
  });

  it('401 volta ao login sem renderizar etapa nenhuma', async () => {
    cenario.listaStatus = 401;
    montar();

    await waitFor(() => {
      expect(cenario.substituidoPor).toBe('/login');
    });
    expect(
      screen.queryByRole('heading', { name: 'Convocações' }),
    ).toBeNull();
    expect(screen.queryByText('Etapa 3 · Canoas')).toBeNull();
  });

  it('403 mostra o acesso restrito sem dados da etapa', async () => {
    cenario.listaStatus = 403;
    montar();

    expect(
      await screen.findByRole('heading', {
        name: 'Acesso restrito às convocações',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeNull();
  });

  it('etapa publicada despacha para A16 com a lista oficial, sem inferir da disponibilidade', async () => {
    window.history.replaceState({}, '', `/convocacoes?etapa=${PUBLICADA}`);
    montar();

    // A disponibilidade registrada é "disponível", mas quem manda na
    // identidade pessoal é o `convocado: false` da lista de 3.2.
    expect(
      await screen.findByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '1 convocado' }),
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole('region', { name: 'Grupo Levantadores' }),
      ).getByText('Atleta Da Lista Publicada'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Sua resposta registrada: disponível'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /disponível/ }),
    ).toBeNull();
    expect(chamadasDePut()).toHaveLength(0);
  });

  it('etapa cancelada tem estado explícito, sem disponibilidade nem lista', async () => {
    window.history.replaceState({}, '', `/convocacoes?etapa=${CANCELADA}`);
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Etapa cancelada' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/foi cancelada pela comissão/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Confirmar disponibilidade' }),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeNull();
    expect(chamadasDePut()).toHaveLength(0);
  });

  it('abas Disponibilidade e Convocados ficam no topo e alternam sem trocar a etapa selecionada', async () => {
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
    const abas = screen.getByRole('tablist', {
      name: 'Seções de convocações',
    });
    const disponibilidade = within(abas).getByRole('tab', {
      name: 'Disponibilidade',
    });
    const convocados = within(abas).getByRole('tab', { name: 'Convocados' });
    expect(disponibilidade).toHaveAttribute('aria-selected', 'true');
    expect(convocados).toHaveAttribute('aria-selected', 'false');
    expect(
      abas.compareDocumentPosition(
        screen.getByRole('region', { name: 'Etapa selecionada' }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole('main')).toHaveClass('max-w-[390px]');
    expect(new URLSearchParams(window.location.search).get('etapa')).toBe(A);

    await usuario.click(convocados);
    expect(
      screen.getByRole('tab', { name: 'Convocados' }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Lista em breve')).toBeInTheDocument();
    expect(
      screen.queryByText('Você estará disponível para esta etapa?'),
    ).toBeNull();
    expect(
      screen.queryByRole('heading', { name: 'Você não foi convocado' }),
    ).toBeNull();
    expect(new URLSearchParams(window.location.search).get('etapa')).toBe(A);
    expect(chamadasDeDetalhe(PUBLICADA)).toHaveLength(0);

    await usuario.click(
      screen.getByRole('tab', { name: 'Disponibilidade' }),
    );
    expect(
      screen.getByRole('tab', { name: 'Disponibilidade' }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByText('Você estará disponível para esta etapa?'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();
  });

  it('abas seguem roving tabindex e setas alternam a partir da aba focada', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });

    const disponibilidade = screen.getByRole('tab', {
      name: 'Disponibilidade',
    });
    const convocados = screen.getByRole('tab', { name: 'Convocados' });
    expect(disponibilidade).toHaveAttribute('tabindex', '0');
    expect(convocados).toHaveAttribute('tabindex', '-1');

    disponibilidade.focus();
    expect(disponibilidade).toHaveFocus();
    await usuario.tab();
    expect(convocados).not.toHaveFocus();

    disponibilidade.focus();
    await usuario.keyboard('{ArrowRight}');
    const convocadosDepois = screen.getByRole('tab', {
      name: 'Convocados',
    });
    expect(convocadosDepois).toHaveAttribute('aria-selected', 'true');
    expect(convocadosDepois).toHaveFocus();
    expect(convocadosDepois).toHaveAttribute('tabindex', '0');
    expect(
      screen.getByRole('tab', { name: 'Disponibilidade' }),
    ).toHaveAttribute('tabindex', '-1');
    expect(
      screen.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Etapa 3 · Canoas' }),
    ).toBeInTheDocument();

    await usuario.keyboard('{ArrowLeft}');
    const disponibilidadeDepois = screen.getByRole('tab', {
      name: 'Disponibilidade',
    });
    expect(disponibilidadeDepois).toHaveAttribute('aria-selected', 'true');
    expect(disponibilidadeDepois).toHaveFocus();
    expect(disponibilidadeDepois).toHaveAttribute('tabindex', '0');
    expect(
      screen.getByRole('tab', { name: 'Convocados' }),
    ).toHaveAttribute('tabindex', '-1');
    expect(
      screen.getByText('Você estará disponível para esta etapa?'),
    ).toBeInTheDocument();

    const convocadosForaDoRoving = screen.getByRole('tab', {
      name: 'Convocados',
    });
    convocadosForaDoRoving.focus();
    await usuario.keyboard('{ArrowRight}');
    const disponibilidadeFocada = screen.getByRole('tab', {
      name: 'Disponibilidade',
    });
    expect(disponibilidadeFocada).toHaveAttribute('aria-selected', 'true');
    expect(disponibilidadeFocada).toHaveFocus();
  });

  it('A17 mostra Lista em breve e o botão Lembrar quando publicar com feedback acessível', async () => {
    cenario.disponibilidades[A] = { disponivel: true, revisao: 1 };
    const etapaA = cenario.etapas.find((item) => item.id === A);
    expect(etapaA).toBeDefined();
    if (etapaA === undefined) {
      return;
    }
    const diaDaPrevisao = diaMesNoClube(etapaA.previsao_publicacao);
    const diaDoPrazo = diaMesNoClube(etapaA.prazo_disponibilidade);
    expect(diaDaPrevisao).not.toBe(diaDoPrazo);
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Lista em breve')).toBeInTheDocument();
    expect(
      screen.getByText(`Pode alterar até ${diaDoPrazo}`),
    ).toBeInTheDocument();

    const lembrar = screen.getByRole('button', {
      name: 'Lembrar quando publicar',
    });
    expect(lembrar).toHaveAttribute('aria-pressed', 'false');

    await usuario.click(lembrar);
    const ativado = screen.getByRole('button', {
      name: `Lembrete ativado para ${diaDaPrevisao}`,
    });
    expect(ativado).toHaveAttribute('aria-pressed', 'true');
    expect(ativado.className).toContain('bg-sucesso-suave');
    expect(
      screen.queryByRole('button', {
        name: `Lembrete ativado para ${diaDoPrazo}`,
      }),
    ).toBeNull();
    expect(
      screen.getByText(`Lembrete local ativado para ${diaDaPrevisao}.`),
    ).toBeInTheDocument();

    await usuario.click(ativado);
    expect(
      screen.getByRole('button', { name: 'Lembrar quando publicar' }),
    ).toHaveAttribute('aria-pressed', 'false');
  });

  it('mantém o lembrete local ativado ao alternar Convocados, Disponibilidade e Convocados na mesma etapa', async () => {
    const etapaA = cenario.etapas.find((item) => item.id === A);
    expect(etapaA).toBeDefined();
    if (etapaA === undefined) {
      return;
    }
    const diaDaPrevisao = diaMesNoClube(etapaA.previsao_publicacao);
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { name: 'Etapa 3 · Canoas' });

    await usuario.click(screen.getByRole('tab', { name: 'Convocados' }));
    const lembrar = screen.getByRole('button', {
      name: 'Lembrar quando publicar',
    });
    await usuario.click(lembrar);
    expect(
      screen.getByRole('button', {
        name: `Lembrete ativado para ${diaDaPrevisao}`,
      }),
    ).toHaveAttribute('aria-pressed', 'true');

    await usuario.click(
      screen.getByRole('tab', { name: 'Disponibilidade' }),
    );
    expect(
      screen.getByText('Você estará disponível para esta etapa?'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Lembrar|Lembrete/ }),
    ).toBeNull();

    await usuario.click(screen.getByRole('tab', { name: 'Convocados' }));
    const lembreteAoVoltar = screen.getByRole('button', {
      name: `Lembrete ativado para ${diaDaPrevisao}`,
    });
    expect(lembreteAoVoltar).toHaveAttribute('aria-pressed', 'true');
    expect(lembreteAoVoltar.className).toContain('bg-sucesso-suave');
    expect(
      screen.getByText(`Lembrete local ativado para ${diaDaPrevisao}.`),
    ).toBeInTheDocument();
  });
});
