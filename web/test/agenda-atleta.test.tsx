import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LayoutDoAtleta from '../app/(atleta)/layout';
import { PaginaAgenda } from '../components/agenda/pagina-agenda';
import { PaginaAniversarios } from '../components/agenda/pagina-aniversarios';

// A09/A10 · Agenda do atleta (change agenda, tarefa 4.1): o mês corrente
// abre a tela, a troca de mês consulta o novo mês civil, a grade e a lista
// representam os mesmos itens, evento abre o detalhe autorizado (inclusive
// no acesso direto, sincronizando o mês ao início da ocorrência), treino e
// etapa saem pelos destinos da API, e aniversários mostram só nome, dia e
// mês com o destaque de hoje pelos inteiros da API — 29 de fevereiro
// presente em fevereiro sem destaque quando hoje não é dia 29. As
// respostas são sintéticas nos contratos reais de
// GET /api/atleta/agenda/itens, /eventos/{id} e /aniversarios; a sessão e
// o recorte são sempre da API, nunca da tela.

const navegacao = vi.hoisted(() => ({
  search: '',
  caminho: '/agenda',
  substituidoPor: undefined as string | undefined,
}));

vi.mock('next/navigation', () => {
  const roteador = {
    push: vi.fn(),
    replace: (destino: string) => {
      navegacao.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  };
  return {
    useRouter: () => roteador,
    usePathname: () => navegacao.caminho,
    useSearchParams: () => new URLSearchParams(navegacao.search),
  };
});

type ItemBruto = {
  origem: 'evento' | 'treino' | 'liga';
  id: string;
  tipo: string;
  titulo: string;
  inicio: string;
  local: string;
  destino: string;
  // Opcional no contrato sintético: identifica etapa de liga com
  // disponibilidade aberta para o selo visual de A09.
  convocacao_aberta?: boolean;
};

type RespostaProgramada = { status: number; corpo: unknown };

type Cenario = {
  itensPorMes: Map<string, ItemBruto[]>;
  detalhes: Map<string, RespostaProgramada>;
  falharDetalheUmaVez: boolean;
  segurarProximoDetalhe: boolean;
  promessaDoDetalheSegurado: Promise<void> | null;
  resolverDetalheSegurado: (() => void) | null;
  aniversarios: RespostaProgramada;
  falharAniversariosUmaVez: boolean;
  falharItensUmaVez: Map<string, RespostaProgramada>;
  chamadas: string[];
};

let cenario: Cenario;

const NOMES_DOS_MESES = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
] as const;

function partesCivisAgora(): { ano: number; mes: number; dia: number } {
  const partes = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).formatToParts(new Date());
  const ano = Number(partes.find((p) => p.type === 'year')?.value);
  const mes = Number(partes.find((p) => p.type === 'month')?.value);
  const dia = Number(partes.find((p) => p.type === 'day')?.value);
  return { ano, mes, dia };
}

function textoDoMes(ano: number, mes: number): string {
  return `${String(ano).padStart(4, '0')}-${String(mes).padStart(2, '0')}`;
}

function mesDeslocado(delta: number): { texto: string; ano: number; mes: number } {
  const { ano, mes } = partesCivisAgora();
  const data = new Date(Date.UTC(ano, mes - 1 + delta, 1));
  const novoAno = data.getUTCFullYear();
  const novoMes = data.getUTCMonth() + 1;
  return { texto: textoDoMes(novoAno, novoMes), ano: novoAno, mes: novoMes };
}

const MES_ATUAL = mesDeslocado(0);
const MES_SEGUINTE = mesDeslocado(1);

function rotuloDoMesEsperado(mes: { ano: number; mes: number }): string {
  const nome = NOMES_DOS_MESES[mes.mes - 1];
  return `${nome.charAt(0).toUpperCase()}${nome.slice(1)} de ${mes.ano}`;
}

function rotuloDoDiaEsperado(
  ano: number,
  mes: number,
  dia: number,
): string {
  return `${dia} de ${NOMES_DOS_MESES[mes - 1]} de ${ano}`;
}

function instanteCivil(
  ano: number,
  mes: number,
  dia: number,
  hora: number,
  minuto = 0,
): string {
  const texto = `${String(ano).padStart(4, '0')}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}T${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}:00-03:00`;
  return new Date(texto).toISOString();
}

const ID_TREINO = '11111111-1111-4111-8111-111111111111';
const ID_EVENTO = '22222222-2222-4222-8222-222222222222';
const ID_ETAPA = '33333333-3333-4333-8333-333333333333';
const ID_EVENTO_DO_PROXIMO_MES = '44444444-4444-4444-8444-444444444444';
const ID_EVENTO_DE_OUTRA_CATEGORIA = '55555555-5555-4555-8555-555555555555';

function itemTreino(): ItemBruto {
  return {
    origem: 'treino',
    id: ID_TREINO,
    tipo: 'treino',
    titulo: 'Treino da categoria',
    inicio: instanteCivil(MES_ATUAL.ano, MES_ATUAL.mes, 5, 19, 30),
    local: 'Ginásio Siena',
    destino: `/treino?treino=${ID_TREINO}`,
  };
}

function itemEvento(): ItemBruto {
  return {
    origem: 'evento',
    id: ID_EVENTO,
    tipo: 'friendly',
    titulo: 'Amistoso contra o rival',
    inicio: instanteCivil(MES_ATUAL.ano, MES_ATUAL.mes, 12, 19),
    local: 'Ginásio Siena',
    destino: `/agenda?evento=${ID_EVENTO}`,
  };
}

function itemEtapa(): ItemBruto {
  return {
    origem: 'liga',
    id: ID_ETAPA,
    tipo: 'competicao',
    titulo: 'Etapa classificatória',
    inicio: instanteCivil(MES_ATUAL.ano, MES_ATUAL.mes, 20, 15),
    local: 'Quadra da Liga',
    destino: `/convocacoes?etapa=${ID_ETAPA}`,
  };
}

function detalheDoEvento(daCategoria = true): RespostaProgramada {
  const inicio = daCategoria
    ? instanteCivil(MES_ATUAL.ano, MES_ATUAL.mes, 12, 19)
    : instanteCivil(MES_SEGUINTE.ano, MES_SEGUINTE.mes, 10, 19);
  return {
    status: 200,
    corpo: {
      id: daCategoria ? ID_EVENTO : ID_EVENTO_DO_PROXIMO_MES,
      tipo: 'friendly',
      titulo: daCategoria
        ? 'Amistoso contra o rival'
        : 'Amistoso do mês seguinte',
      inicio,
      local: 'Ginásio Siena',
      descricao: 'Chegar 30 min antes',
    },
  };
}

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function erroResposta(status: number, codigo: string): RespostaProgramada {
  return { status, corpo: { error: { code: codigo, message: 'falha sintética' } } };
}

function criarCenario(): Cenario {
  return {
    itensPorMes: new Map([
      [MES_ATUAL.texto, [itemTreino(), itemEvento(), itemEtapa()]],
    ]),
    detalhes: new Map([[ID_EVENTO, detalheDoEvento()]]),
    falharDetalheUmaVez: false,
    segurarProximoDetalhe: false,
    promessaDoDetalheSegurado: null,
    resolverDetalheSegurado: null,
    aniversarios: {
      status: 200,
      corpo: { mes: 2, hoje: 28, aniversariantes: [], mes_seguinte: [] },
    },
    falharAniversariosUmaVez: false,
    falharItensUmaVez: new Map(),
    chamadas: [],
  };
}

function instalarFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      cenario.chamadas.push(url.pathname + url.search);

      if (url.pathname === '/api/atleta/agenda/itens') {
        const mes = url.searchParams.get('mes') ?? '';
        const falha = cenario.falharItensUmaVez.get(mes);
        if (falha !== undefined) {
          cenario.falharItensUmaVez.delete(mes);
          return resposta(falha.corpo, falha.status);
        }
        return resposta({
          mes,
          itens: cenario.itensPorMes.get(mes) ?? [],
        });
      }

      const detalhe = /^\/api\/atleta\/agenda\/eventos\/([^/]+)$/.exec(url.pathname);
      if (detalhe !== null) {
        if (cenario.segurarProximoDetalhe) {
          cenario.segurarProximoDetalhe = false;
          await cenario.promessaDoDetalheSegurado;
        }
        if (cenario.falharDetalheUmaVez) {
          cenario.falharDetalheUmaVez = false;
          const falha = erroResposta(500, 'internal');
          return resposta(falha.corpo, falha.status);
        }
        const id = decodeURIComponent(detalhe[1] ?? '');
        const programado = cenario.detalhes.get(id);
        if (programado === undefined) {
          const naoEncontrado = erroResposta(404, 'not_found');
          return resposta(naoEncontrado.corpo, naoEncontrado.status);
        }
        return resposta(programado.corpo, programado.status);
      }

      if (url.pathname === '/api/atleta/agenda/aniversarios') {
        if (cenario.falharAniversariosUmaVez) {
          cenario.falharAniversariosUmaVez = false;
          const falha = erroResposta(500, 'internal');
          return resposta(falha.corpo, falha.status);
        }
        return resposta(cenario.aniversarios.corpo, cenario.aniversarios.status);
      }

      throw new Error(`chamada inesperada na agenda do atleta: ${url.pathname}`);
    }),
  );
}

function chamadasDe(prefixo: string): string[] {
  return cenario.chamadas.filter((chamada) => chamada.startsWith(prefixo));
}

// Segura a próxima consulta do detalhe até liberarDetalheSegurado():
// permite observar o estado transitório da folha (carregando) entre o
// clique e a resposta, sem depender da velocidade do mock síncrono.
function segurarProximoDetalhe() {
  let resolver: () => void = () => undefined;
  cenario.promessaDoDetalheSegurado = new Promise<void>((resolve) => {
    resolver = resolve;
  });
  cenario.resolverDetalheSegurado = resolver;
  cenario.segurarProximoDetalhe = true;
}

function liberarDetalheSegurado() {
  cenario.resolverDetalheSegurado?.();
  cenario.resolverDetalheSegurado = null;
  cenario.promessaDoDetalheSegurado = null;
  cenario.segurarProximoDetalhe = false;
}

beforeEach(() => {
  navegacao.search = '';
  navegacao.caminho = '/agenda';
  navegacao.substituidoPor = undefined;
  window.history.replaceState(null, '', '/agenda');
  cenario = criarCenario();
  instalarFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('A09 · calendário mensal do atleta', () => {
  it('abre no mês corrente com as três origens em ordem, destinos e abas', async () => {
    render(<PaginaAgenda />);

    await screen.findByText('Amistoso contra o rival');
    expect(
      screen.getByRole('heading', { name: rotuloDoMesEsperado(MES_ATUAL) }),
    ).toBeInTheDocument();
    expect(chamadasDe('/api/atleta/agenda/itens')).toContain(
      `/api/atleta/agenda/itens?mes=${MES_ATUAL.texto}`,
    );

    const lista = screen.getByRole('list', { name: 'Itens do mês' });
    const links = within(lista).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      expect.stringContaining('Treino da categoria'),
      expect.stringContaining('Amistoso contra o rival'),
      expect.stringContaining('Etapa classificatória'),
    ]);

    // Destinos resolvidos pela API: treino e etapa abrem os módulos de
    // origem; o evento aponta para a própria rota com o UUID.
    expect(
      screen.getByRole('link', { name: /Treino da categoria/ }),
    ).toHaveAttribute('href', `/treino?treino=${ID_TREINO}`);
    expect(
      screen.getByRole('link', { name: /Amistoso contra o rival/ }),
    ).toHaveAttribute('href', `/agenda?evento=${ID_EVENTO}`);
    expect(
      screen.getByRole('link', { name: /Etapa classificatória/ }),
    ).toHaveAttribute('href', `/convocacoes?etapa=${ID_ETAPA}`);

    // Rótulos por origem/tipo, na ordem devolvida pela API.
    expect(within(lista).getByText(/Treino ·/)).toBeInTheDocument();
    expect(within(lista).getByText(/Amistoso ·/)).toBeInTheDocument();
    expect(within(lista).getByText(/Competição ·/)).toBeInTheDocument();

    // A grade marca o mesmo dia do evento da lista.
    expect(
      screen.getByRole('button', {
        name: `${rotuloDoDiaEsperado(MES_ATUAL.ano, MES_ATUAL.mes, 12)}, 1 item`,
      }),
    ).toBeInTheDocument();

    // Abas: Competições é a seção aberta, Aniversários leva a A10.
    expect(
      screen.getByRole('link', { name: 'Competições' }),
    ).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Aniversários' })).toHaveAttribute(
      'href',
      '/agenda/aniversarios',
    );
  });

  it('mostra a grade a partir de domingo (D S T Q Q S S) e filtra a lista e a grade pela busca textual', async () => {
    const usuario = userEvent.setup();
    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');

    const calendario = screen.getByRole('region', {
      name: 'Calendário do mês',
    });
    const cabecalhoDaGrade = calendario.querySelector('div[aria-hidden="true"]');
    expect(
      Array.from(cabecalhoDaGrade?.children ?? []).map(
        (celula) => celula.textContent,
      ),
    ).toEqual(['D', 'S', 'T', 'Q', 'Q', 'S', 'S']);

    // O primeiro dia do mês ocupa a coluna do dia da semana com domingo = 0.
    const primeiroDia = screen.getByRole('button', {
      name: rotuloDoDiaEsperado(MES_ATUAL.ano, MES_ATUAL.mes, 1),
    });
    const irmaos = Array.from(primeiroDia.parentElement?.children ?? []);
    expect(irmaos.indexOf(primeiroDia)).toBe(
      new Date(Date.UTC(MES_ATUAL.ano, MES_ATUAL.mes - 1, 1)).getUTCDay(),
    );

    const busca = screen.getByRole('searchbox', { name: /buscar/i });
    await usuario.type(busca, 'amistoso');

    const lista = screen.getByRole('list', { name: 'Itens do mês' });
    expect(
      within(lista).getByText('Amistoso contra o rival'),
    ).toBeInTheDocument();
    expect(
      within(lista).queryByText('Treino da categoria'),
    ).not.toBeInTheDocument();
    expect(
      within(lista).queryByText('Etapa classificatória'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: rotuloDoDiaEsperado(MES_ATUAL.ano, MES_ATUAL.mes, 5),
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: `${rotuloDoDiaEsperado(MES_ATUAL.ano, MES_ATUAL.mes, 12)}, 1 item`,
      }),
    ).toBeInTheDocument();

    // Sem acento também encontra o rótulo de origem (Competição).
    await usuario.clear(busca);
    await usuario.type(busca, 'competicao');
    expect(
      within(lista).getByText('Etapa classificatória'),
    ).toBeInTheDocument();
    expect(
      within(lista).queryByText('Amistoso contra o rival'),
    ).not.toBeInTheDocument();
  });

  it('mostra busca sem resultados com ação para limpar quando o mês tem itens', async () => {
    const usuario = userEvent.setup();
    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');

    const busca = screen.getByRole('searchbox', { name: /buscar/i });
    await usuario.type(busca, 'partida inexistente');

    expect(screen.queryByText('Nenhum item neste mês')).not.toBeInTheDocument();
    expect(
      screen.getByText('Nenhum evento encontrado para essa busca'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('list', { name: 'Itens do mês' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Treino da categoria')).not.toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Limpar busca' }));

    await screen.findByText('Amistoso contra o rival');
    expect(busca).toHaveValue('');
    expect(
      screen.queryByText('Nenhum evento encontrado para essa busca'),
    ).not.toBeInTheDocument();
  });

  it('não emite aviso de chaves duplicadas ao renderizar o calendário', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      render(<PaginaAgenda />);
      await screen.findByText('Amistoso contra o rival');
      const avisos = consoleError.mock.calls.map((chamada) =>
        chamada.map((valor) => String(valor)).join(' '),
      );
      expect(
        avisos.filter((aviso) => /same key|chave duplicada/i.test(aviso)),
      ).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('destaca Convocação aberta somente na etapa de liga aberta, preservando origens e destinos', async () => {
    const etapaFechada: ItemBruto = {
      ...itemEtapa(),
      id: '77777777-7777-4777-8777-777777777777',
      titulo: 'Etapa encerrada',
      destino:
        '/convocacoes?etapa=77777777-7777-4777-8777-777777777777',
      convocacao_aberta: false,
    };
    const etapaAberta: ItemBruto = {
      ...itemEtapa(),
      convocacao_aberta: true,
    };
    const eventoComSinal: ItemBruto = {
      ...itemEvento(),
      convocacao_aberta: true,
    };
    const treinoComSinal: ItemBruto = {
      ...itemTreino(),
      convocacao_aberta: true,
    };
    cenario.itensPorMes.set(MES_ATUAL.texto, [
      treinoComSinal,
      eventoComSinal,
      etapaFechada,
      etapaAberta,
    ]);

    render(<PaginaAgenda />);
    await screen.findByText('Etapa classificatória');

    const lista = screen.getByRole('list', { name: 'Itens do mês' });
    const linkAberto = within(lista).getByRole('link', {
      name: /Etapa classificatória/,
    });
    expect(within(linkAberto).getByText('Convocação aberta')).toBeInTheDocument();
    expect(linkAberto).toHaveAttribute(
      'href',
      `/convocacoes?etapa=${ID_ETAPA}`,
    );
    expect(within(linkAberto).getByText(/Competição ·/)).toBeInTheDocument();

    const linkFechado = within(lista).getByRole('link', {
      name: /Etapa encerrada/,
    });
    expect(
      within(linkFechado).queryByText('Convocação aberta'),
    ).not.toBeInTheDocument();
    expect(within(linkFechado).getByText(/Competição ·/)).toBeInTheDocument();
    expect(linkFechado).toHaveAttribute(
      'href',
      '/convocacoes?etapa=77777777-7777-4777-8777-777777777777',
    );

    const linkEvento = within(lista).getByRole('link', {
      name: /Amistoso contra o rival/,
    });
    expect(
      within(linkEvento).queryByText('Convocação aberta'),
    ).not.toBeInTheDocument();
    expect(linkEvento).toHaveAttribute('href', `/agenda?evento=${ID_EVENTO}`);

    const linkTreino = within(lista).getByRole('link', {
      name: /Treino da categoria/,
    });
    expect(
      within(linkTreino).queryByText('Convocação aberta'),
    ).not.toBeInTheDocument();
    expect(linkTreino).toHaveAttribute(
      'href',
      `/treino?treino=${ID_TREINO}`,
    );

    expect(screen.getAllByText('Convocação aberta')).toHaveLength(1);
  });

  it('troca de mês consulta o novo mês civil e o item da meia-noite só aparece nele', async () => {
    const usuario = userEvent.setup();
    const itemDaVirada: ItemBruto = {
      origem: 'treino',
      id: '66666666-6666-4666-8666-666666666666',
      tipo: 'treino',
      titulo: 'Treino da virada do mês',
      inicio: instanteCivil(MES_SEGUINTE.ano, MES_SEGUINTE.mes, 1, 0),
      local: 'Ginásio Siena',
      destino: '/treino?treino=66666666-6666-4666-8666-666666666666',
    };
    cenario.itensPorMes.set(MES_SEGUINTE.texto, [itemDaVirada]);

    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');
    expect(screen.queryByText('Treino da virada do mês')).not.toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Próximo mês' }));

    await screen.findByText('Treino da virada do mês');
    expect(
      screen.getByRole('heading', { name: rotuloDoMesEsperado(MES_SEGUINTE) }),
    ).toBeInTheDocument();
    expect(chamadasDe('/api/atleta/agenda/itens')).toContain(
      `/api/atleta/agenda/itens?mes=${MES_SEGUINTE.texto}`,
    );
    expect(screen.queryByText('Amistoso contra o rival')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Ir para o mês atual' }),
    ).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Mês anterior' }));
    await screen.findByText('Amistoso contra o rival');
    expect(
      screen.getByRole('heading', { name: rotuloDoMesEsperado(MES_ATUAL) }),
    ).toBeInTheDocument();
  });

  it('mostra o estado vazio do mês, sem erro nem nova tentativa', async () => {
    cenario.itensPorMes.set(MES_ATUAL.texto, []);
    render(<PaginaAgenda />);

    await screen.findByText('Nenhum item neste mês');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Tentar novamente' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Itens do mês' })).not.toBeInTheDocument();
  });

  it('oferece nova tentativa na falha, sem mostrar o vazio, e recupera a lista', async () => {
    const usuario = userEvent.setup();
    cenario.falharItensUmaVez.set(MES_ATUAL.texto, erroResposta(500, 'internal'));
    render(<PaginaAgenda />);

    await screen.findByText('Não foi possível carregar a agenda');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Nenhum item neste mês')).not.toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    await screen.findByText('Amistoso contra o rival');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('seleciona o dia na grade e filtra a lista para aquele dia civil', async () => {
    const usuario = userEvent.setup();
    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');

    await usuario.click(
      screen.getByRole('button', {
        name: `${rotuloDoDiaEsperado(MES_ATUAL.ano, MES_ATUAL.mes, 12)}, 1 item`,
      }),
    );

    expect(
      screen.getByText(
        `Itens de ${rotuloDoDiaEsperado(MES_ATUAL.ano, MES_ATUAL.mes, 12)}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Treino da categoria')).not.toBeInTheDocument();
    expect(screen.getByText('Amistoso contra o rival')).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Ver mês inteiro' }));
    await screen.findByText('Treino da categoria');
  });

  it('marca só a data corrente com aria-current="date", preservando a seleção', async () => {
    const usuario = userEvent.setup();
    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');

    const { ano, mes, dia } = partesCivisAgora();
    const rotuloHoje = rotuloDoDiaEsperado(ano, mes, dia);
    const comDataCorrente = () =>
      screen
        .getAllByRole('button')
        .filter((botao) => botao.getAttribute('aria-current') !== null);

    const marcados = comDataCorrente();
    expect(marcados).toHaveLength(1);
    expect(marcados[0]).toHaveAttribute('aria-current', 'date');
    expect(marcados[0]?.getAttribute('aria-label')?.startsWith(rotuloHoje)).toBe(
      true,
    );

    const outroDia = dia === 1 ? 2 : 1;
    expect(
      screen.getByRole('button', {
        name: rotuloDoDiaEsperado(ano, mes, outroDia),
      }).getAttribute('aria-current'),
    ).toBeNull();

    // Selecionar a data corrente preserva o aria-pressed sem perder o
    // aria-current="date".
    await usuario.click(marcados[0]!);
    expect(marcados[0]).toHaveAttribute('aria-pressed', 'true');
    expect(marcados[0]).toHaveAttribute('aria-current', 'date');

    // Fora do mês corrente nenhuma data é marcada como corrente.
    await usuario.click(screen.getByRole('button', { name: 'Próximo mês' }));
    await screen.findByText('Nenhum item neste mês');
    expect(comDataCorrente()).toHaveLength(0);
  });

  it('abre o detalhe do evento pelo item, com tipo, data, local e descrição', async () => {
    const usuario = userEvent.setup();
    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');

    await usuario.click(screen.getByRole('link', { name: /Amistoso contra o rival/ }));

    const dialogo = await screen.findByRole('dialog', {
      name: 'Amistoso contra o rival',
    });
    expect(within(dialogo).getByText('Amistoso')).toBeInTheDocument();
    expect(within(dialogo).getByText('Ginásio Siena')).toBeInTheDocument();
    expect(
      within(dialogo).getByText('Chegar 30 min antes'),
    ).toBeInTheDocument();
    expect(
      within(dialogo).getByText(
        new RegExp(rotuloDoDiaEsperado(MES_ATUAL.ano, MES_ATUAL.mes, 12)),
      ),
    ).toBeInTheDocument();
    expect(chamadasDe('/api/atleta/agenda/eventos/')).toContain(
      `/api/atleta/agenda/eventos/${ID_EVENTO}`,
    );
    expect(
      new URL(window.location.href).searchParams.get('evento'),
    ).toBe(ID_EVENTO);

    await usuario.click(within(dialogo).getByRole('button', { name: 'Fechar' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
  });

  it('sincroniza o mês ao início da ocorrência no acesso direto ao evento', async () => {
    const itemDoProximoMes: ItemBruto = {
      origem: 'evento',
      id: ID_EVENTO_DO_PROXIMO_MES,
      tipo: 'friendly',
      titulo: 'Amistoso do mês seguinte',
      inicio: instanteCivil(MES_SEGUINTE.ano, MES_SEGUINTE.mes, 10, 19),
      local: 'Ginásio Siena',
      destino: `/agenda?evento=${ID_EVENTO_DO_PROXIMO_MES}`,
    };
    cenario.itensPorMes.set(MES_SEGUINTE.texto, [itemDoProximoMes]);
    cenario.detalhes.set(ID_EVENTO_DO_PROXIMO_MES, detalheDoEvento(false));
    navegacao.search = `evento=${ID_EVENTO_DO_PROXIMO_MES}`;

    render(<PaginaAgenda />);

    const dialogo = await screen.findByRole('dialog', {
      name: 'Amistoso do mês seguinte',
    });
    expect(within(dialogo).getByText('Ginásio Siena')).toBeInTheDocument();

    await screen.findByRole('heading', {
      name: rotuloDoMesEsperado(MES_SEGUINTE),
    });
    expect(chamadasDe('/api/atleta/agenda/itens')).toContain(
      `/api/atleta/agenda/itens?mes=${MES_SEGUINTE.texto}`,
    );
    const lista = await screen.findByRole('list', { name: 'Itens do mês' });
    expect(
      within(lista).getByText('Amistoso do mês seguinte'),
    ).toBeInTheDocument();
  });

  it('não revela o evento fora do recorte no acesso direto', async () => {
    navegacao.search = `evento=${ID_EVENTO_DE_OUTRA_CATEGORIA}`;
    render(<PaginaAgenda />);

    const dialogo = await screen.findByRole('dialog', { name: 'Evento' });
    await within(dialogo).findByText(
      'Este evento não está disponível para você.',
    );
    // Sem revelar nada do evento alheio: nenhum local ou descrição na folha.
    expect(within(dialogo).queryByText('Ginásio Siena')).not.toBeInTheDocument();
    expect(
      within(dialogo).queryByText('Chegar 30 min antes'),
    ).not.toBeInTheDocument();
  });

  it('recupera a falha do detalhe pela nova tentativa na folha', async () => {
    const usuario = userEvent.setup();
    cenario.falharDetalheUmaVez = true;
    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');

    await usuario.click(screen.getByRole('link', { name: /Amistoso contra o rival/ }));

    const dialogo = await screen.findByRole('dialog', { name: 'Evento' });
    await within(dialogo).findByText(/Não foi possível carregar o evento/);

    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Tentar novamente' }),
    );

    const dialogoAberto = await screen.findByRole('dialog', {
      name: 'Amistoso contra o rival',
    });
    expect(
      within(dialogoAberto).getByText('Chegar 30 min antes'),
    ).toBeInTheDocument();
  });

  it('reabre o mesmo evento após a falha mostrando o carregamento até a nova resposta', async () => {
    const usuario = userEvent.setup();
    cenario.falharDetalheUmaVez = true;
    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');

    await usuario.click(screen.getByRole('link', { name: /Amistoso contra o rival/ }));
    const dialogo = await screen.findByRole('dialog', { name: 'Evento' });
    await within(dialogo).findByText(/Não foi possível carregar o evento/);

    await usuario.click(within(dialogo).getByRole('button', { name: 'Fechar' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );

    // A reabertura consulta o evento de novo: enquanto a resposta não
    // chega, a folha mostra o carregamento, nunca a falha anterior.
    segurarProximoDetalhe();
    try {
      await usuario.click(
        screen.getByRole('link', { name: /Amistoso contra o rival/ }),
      );
      const dialogoCarregando = await screen.findByRole('dialog', {
        name: 'Evento',
      });
      expect(
        within(dialogoCarregando).getByText('Carregando o evento…'),
      ).toBeInTheDocument();
      expect(
        within(dialogoCarregando).queryByText(
          /Não foi possível carregar o evento/,
        ),
      ).not.toBeInTheDocument();
      await waitFor(() =>
        expect(chamadasDe('/api/atleta/agenda/eventos/')).toHaveLength(2),
      );
    } finally {
      liberarDetalheSegurado();
    }

    const dialogoAberto = await screen.findByRole('dialog', {
      name: 'Amistoso contra o rival',
    });
    expect(
      within(dialogoAberto).getByText('Chegar 30 min antes'),
    ).toBeInTheDocument();
  });

  it('volta ao login quando a sessão expira na abertura', async () => {
    cenario.falharItensUmaVez.set(
      MES_ATUAL.texto,
      erroResposta(401, 'unauthorized'),
    );
    render(<PaginaAgenda />);

    await screen.findByText('Sua sessão expirou');
    await waitFor(() => expect(navegacao.substituidoPor).toBe('/login'));
  });

  it('mostra o acesso restrito quando o papel não é de atleta ativo', async () => {
    cenario.falharItensUmaVez.set(
      MES_ATUAL.texto,
      erroResposta(403, 'forbidden'),
    );
    render(<PaginaAgenda />);

    await screen.findByText('Acesso restrito à agenda');
  });

  it.each([200, 500])('preserva o acesso restrito quando a lista responde %i depois do 403 do detalhe', async (status) => {
    let concluirLista: (valor: Response) => void = () => undefined;
    const lista = new Promise<Response>((resolve) => {
      concluirLista = resolve;
    });
    vi.mocked(fetch).mockImplementationOnce(() => lista);
    navegacao.search = `evento=${ID_EVENTO}`;
    cenario.detalhes.set(ID_EVENTO, erroResposta(403, 'forbidden'));

    render(<PaginaAgenda />);
    await screen.findByRole('heading', { name: 'Acesso restrito à agenda' });
    await act(async () => {
      concluirLista(resposta({ mes: MES_ATUAL.texto, itens: [itemEvento()] }, status));
    });

    expect(screen.getByRole('heading', { name: 'Acesso restrito à agenda' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('transita para o acesso restrito quando o detalhe responde 403 após a lista', async () => {
    const usuario = userEvent.setup();
    cenario.detalhes.set(ID_EVENTO, erroResposta(403, 'forbidden'));
    render(<PaginaAgenda />);
    await screen.findByText('Amistoso contra o rival');

    await usuario.click(screen.getByRole('link', { name: /Amistoso contra o rival/ }));

    expect(
      await screen.findByRole('heading', { name: 'Acesso restrito à agenda' }),
    ).toBeInTheDocument();
    // Sem retry transitório da folha: nem o diálogo, nem a falha de
    // carregamento do evento, nem o botão de nova tentativa.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Não foi possível carregar o evento/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Tentar novamente' }),
    ).not.toBeInTheDocument();
    expect(chamadasDe('/api/atleta/agenda/eventos/')).toHaveLength(1);
  });
});

describe('A10 · aniversariantes do clube', () => {
  it('mostra o destaque dourado de hoje com categoria e posição, e lista o restante do mês sem idade nem ano', async () => {
    cenario.aniversarios = {
      status: 200,
      corpo: {
        mes: 2,
        hoje: 28,
        aniversariantes: [
          {
            nome: 'Carlos Lima',
            dia: 3,
            mes: 2,
            categoria_nome: 'Base Masculino',
            posicao_principal: 'Central',
          },
          {
            nome: 'Ana Souza',
            dia: 28,
            mes: 2,
            categoria_nome: 'Competição Feminino',
            posicao_principal: 'Levantadora',
          },
          // Campo a mais na resposta nunca é exibido: A10 só lê os campos
          // aprovados de cada aniversariante.
          { nome: 'Beatriz Reis', dia: 29, mes: 2, ano: 1998 },
        ],
        mes_seguinte: [],
      },
    };
    render(<PaginaAniversarios />);

    await screen.findByText('Aniversariantes de fevereiro');
    expect(screen.getByRole('link', { name: 'Aniversários' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    const cartaoHoje = screen.getByRole('region', {
      name: 'Aniversariantes de hoje',
    });
    expect(cartaoHoje.className).toContain('bg-ouro-suave');
    expect(within(cartaoHoje).getByText('Hoje')).toBeInTheDocument();
    expect(within(cartaoHoje).getByText('Ana Souza')).toBeInTheDocument();
    expect(
      within(cartaoHoje).getByText('28 de fevereiro'),
    ).toBeInTheDocument();
    expect(
      within(cartaoHoje).getByText('Competição Feminino · Levantadora'),
    ).toBeInTheDocument();
    expect(
      within(cartaoHoje).queryByText('Beatriz Reis'),
    ).not.toBeInTheDocument();

    const lista = screen.getByRole('list', { name: 'Aniversariantes do mês' });
    const itens = within(lista).getAllByRole('listitem');
    expect(itens.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Carlos Lima'),
      expect.stringContaining('Beatriz Reis'),
    ]);
    expect(within(itens[0]!).getByText('3 de fevereiro')).toBeInTheDocument();
    expect(
      within(itens[0]!).getByText('Base Masculino · Central'),
    ).toBeInTheDocument();
    expect(within(itens[1]!).getByText('29 de fevereiro')).toBeInTheDocument();
    expect(
      within(itens[1]!).queryByText(/Base Masculino|Central/),
    ).not.toBeInTheDocument();

    // Nem ano nem idade em lugar nenhum da tela.
    const conteudo = screen.getByRole('main').textContent ?? '';
    expect(conteudo).not.toContain('1998');
    expect(conteudo).not.toMatch(/\d+\s*anos/);
    expect(conteudo).not.toMatch(/\bidade\b/i);
  });

  it('exibe a seção do mês seguinte com mes_seguinte sem expor idade nem ano de nascimento', async () => {
    cenario.aniversarios = {
      status: 200,
      corpo: {
        mes: 12,
        hoje: 20,
        aniversariantes: [
          {
            nome: 'Ana Souza',
            dia: 20,
            mes: 12,
            categoria_nome: 'Competição Feminino',
            posicao_principal: 'Levantadora',
          },
        ],
        mes_seguinte: [
          {
            nome: 'Tiago Machado',
            dia: 3,
            mes: 1,
            categoria_nome: 'Competição Masculino',
            posicao_principal: 'Central',
            ano: 1995,
            idade: 30,
          },
          {
            nome: 'Sofia Prado',
            dia: 11,
            mes: 1,
            categoria_nome: 'Base Feminino',
            posicao_principal: 'Ponteira',
          },
        ],
      },
    };
    render(<PaginaAniversarios />);

    const secao = await screen.findByRole('region', {
      name: 'Aniversariantes do mês seguinte',
    });
    expect(within(secao).getByText('Mês seguinte')).toBeInTheDocument();
    expect(
      within(secao).getByRole('heading', {
        name: 'Aniversariantes de janeiro',
      }),
    ).toBeInTheDocument();

    const lista = within(secao).getByRole('list', {
      name: 'Aniversariantes do mês seguinte',
    });
    const itens = within(lista).getAllByRole('listitem');
    expect(itens.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Tiago Machado'),
      expect.stringContaining('Sofia Prado'),
    ]);
    expect(within(itens[0]!).getByText('3 de janeiro')).toBeInTheDocument();
    expect(
      within(itens[0]!).getByText('Competição Masculino · Central'),
    ).toBeInTheDocument();
    expect(within(itens[1]!).getByText('11 de janeiro')).toBeInTheDocument();
    expect(
      within(itens[1]!).getByText('Base Feminino · Ponteira'),
    ).toBeInTheDocument();

    const conteudo = screen.getByRole('main').textContent ?? '';
    expect(conteudo).not.toContain('1995');
    expect(conteudo).not.toMatch(/\b30\b/);
    expect(conteudo).not.toMatch(/\d+\s*anos/);
    expect(conteudo).not.toMatch(/\bidade\b/i);
  });

  it('mostra o estado vazio próprio do mês sem aniversariantes', async () => {
    cenario.aniversarios = {
      status: 200,
      corpo: { mes: 6, hoje: 15, aniversariantes: [], mes_seguinte: [] },
    };
    render(<PaginaAniversarios />);

    await screen.findByText('Nenhum aniversariante neste mês');
    expect(screen.getByText('Aniversariantes de junho')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Aniversariantes de hoje' }),
    ).not.toBeInTheDocument();
  });

  it('oferece nova tentativa quando a consulta falha e recupera a lista', async () => {
    const usuario = userEvent.setup();
    cenario.falharAniversariosUmaVez = true;
    cenario.aniversarios = {
      status: 200,
      corpo: {
        mes: 11,
        hoje: 12,
        aniversariantes: [{ nome: 'Ana Souza', dia: 12, mes: 11 }],
        mes_seguinte: [],
      },
    };
    render(<PaginaAniversarios />);

    await screen.findByText('Não foi possível carregar os aniversariantes');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(
      screen.queryByText('Nenhum aniversariante neste mês'),
    ).not.toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    await screen.findByText('Ana Souza');
    expect(screen.getByText('Hoje')).toBeInTheDocument();
  });

  it('volta ao login quando a sessão expira na consulta', async () => {
    cenario.aniversarios = erroResposta(401, 'unauthorized');
    render(<PaginaAniversarios />);

    await screen.findByText('Sua sessão expirou');
    await waitFor(() =>
      expect(navegacao.substituidoPor).toBe('/login'),
    );
  });
});

describe('Navegação inferior na Agenda do atleta', () => {
  it('mantém Agenda como link ativo também no subcaminho dos aniversários', () => {
    navegacao.caminho = '/agenda/aniversarios';
    const html = renderToStaticMarkup(
      <LayoutDoAtleta>
        <main>conteúdo da agenda</main>
      </LayoutDoAtleta>,
    );
    const documento = new DOMParser().parseFromString(html, 'text/html');
    const barra = documento.querySelector(
      'nav[aria-label="Navegação principal"]',
    );
    if (barra === null) throw new Error('Barra inferior ausente');

    const links = Array.from(barra.querySelectorAll('a'));
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/inicio',
      '/agenda',
      '/treino',
      '/convocacoes',
      '/cobrancas',
    ]);
    const agenda = links.find((link) => link.getAttribute('href') === '/agenda');
    expect(agenda?.textContent).toContain('Agenda');
    expect(agenda?.getAttribute('aria-current')).toBe('page');
    expect(barra.querySelectorAll('[aria-disabled="true"]')).toHaveLength(0);
  });
});
