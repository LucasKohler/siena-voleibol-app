import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import TreinoDaCategoria from '../app/(atleta)/treino/page';
import {
  adicionarDiasCivis,
  criarSemanaDeDataCivil,
  dataCivilDe,
  formatarResumoDoTreino,
  semanaDeInstante,
} from '../components/treinos/formato';
import { PaginaTreino } from '../components/treinos/pagina-treino';
import { ToastProvider } from '../components/ui/toast';

// Testes de A13/A14 (spec treinos-e-presenca → "Responder ao treino em A13 e
// A14", "Prazo e titularidade" e "Distribuição e lista de confirmados"; design
// D2 e screens/a13-treino-presenca/ e screens/a14-treino-ausencia/):
//
//   - "Eu vou" grava em um toque, mostra "Confirmado" e o toast com "Alterar";
//   - o prazo exibido fecha pelo relógio local e pelo `resposta_aberta` da API;
//   - A14 começa sem motivo, exige um motivo válido, preserva a resposta ao
//     cancelar e só fecha depois da gravação confirmada;
//   - o foco volta ao status da resposta depois de justificar a ausência;
//   - trocar de treino descarta a resposta atrasada da seleção anterior;
//   - cada sessão de um dia com mais de um treino é selecionável pelo ID,
//     inclusive quando os horários empatam;
//   - navegar pelo histórico fecha A14 e devolve o foco ao título da página;
//   - a distribuição usa apenas os totais da API, inclusive zero elegíveis;
//   - um deep link define a semana inicial e um ID indisponível tem estado
//     próprio, sem inventar treino ou identidade de ausentes.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type EstadoDaResposta = 'pending' | 'going' | 'absent';

type RespostaDaApi = {
  estado: EstadoDaResposta;
  revisao: number;
  motivo: string | null;
  observacao: string | null;
};

type TotaisDaApi = {
  going: number;
  absent: number;
  pending: number;
  total: number;
};

type SessaoDaApi = {
  id: string;
  categoria: string;
  titulo: string;
  inicio: string;
  fim: string | null;
  local: string;
  observacoes: string | null;
  revisao: number;
};

type DetalheDaApi = {
  sessao: SessaoDaApi;
  prazo_resposta: string;
  resposta_aberta: boolean;
  totais: TotaisDaApi;
  confirmados: Array<{ nome: string; posicao: string | null }>;
  resposta: RespostaDaApi;
};

type PedidoDaApi = {
  estado: EstadoDaResposta;
  revisao: number;
  motivo?: string;
  observacao?: string;
};

type Chamada = {
  url: string;
  metodo: string;
  init: RequestInit | undefined;
  corpo: unknown;
};

type RegistroDoDetalhe = {
  status: number;
  corpo: DetalheDaApi | null;
};

const PRINCIPAL = 'treino-principal';
const OUTRO = 'treino-outro';
const SEGUNDO = 'treino-segundo';
const DEEP = 'treino-deep';
const FORA = 'treino-fora';

const CONFIRMADOS = [
  'Ana Souza',
  'Bianca Lima',
  'Carla Dias',
  'Duda Reis',
  'Eva Melo',
  'Fernanda Alves',
].map((nome, indice) => ({
  nome,
  posicao: indice === 0 ? 'Levantadora' : 'Central',
}));

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  proximo: null as unknown,
  proximoStatus: 200,
  lista: [] as unknown[],
  listaStatus: 200,
  detalhes: {} as Record<string, RegistroDoDetalhe>,
  adiados: {} as Record<string, Promise<Response>>,
  respostaStatus: 200,
  respostaConcorrente: null as RespostaDaApi | null,
  chamadas: [] as Chamada[],
}));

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
  usePathname: () => '/treino',
}));

function json(status: number, corpo: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function instanteDaDataCivil(dataCivil: string, hora = '19:30'): string {
  return new Date(`${dataCivil}T${hora}:00-03:00`).toISOString();
}

function emDias(dias: number, hora = '19:30'): string {
  const agora = new Date();
  const base = new Date(
    Date.UTC(
      agora.getUTCFullYear(),
      agora.getUTCMonth(),
      agora.getUTCDate() + dias,
    ),
  );
  return instanteDaDataCivil(base.toISOString().slice(0, 10), hora);
}

function treinoDaLista(id: string, inicio: string) {
  return {
    id,
    inicio,
    fim: new Date(Date.parse(inicio) + 2 * 60 * 60 * 1000).toISOString(),
  };
}

function detalheDaApi(
  id: string,
  inicio: string,
  ajustes: Partial<DetalheDaApi> = {},
): DetalheDaApi {
  return {
    sessao: {
      id,
      categoria: 'Feminino Base',
      titulo: 'Treino técnico',
      inicio,
      fim: new Date(
        Date.parse(inicio) + 2 * 60 * 60 * 1000,
      ).toISOString(),
      local: 'Ginásio do Siena',
      observacoes: 'Chegar 15 minutos antes.',
      revisao: 7,
    },
    prazo_resposta: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
    resposta_aberta: true,
    totais: { going: 6, absent: 1, pending: 3, total: 10 },
    confirmados: CONFIRMADOS,
    resposta: { estado: 'pending', revisao: 3, motivo: null, observacao: null },
    ...ajustes,
  };
}

function aplicarResposta(
  id: string,
  pedido: PedidoDaApi | undefined,
): RespostaDaApi {
  const registro = cenario.detalhes[id];
  if (!registro?.corpo || !pedido) {
    throw new Error(`resposta sem detalhe para ${id}`);
  }

  const anterior = registro.corpo.resposta.estado;
  const novo = pedido.estado;
  if (anterior !== novo) {
    registro.corpo.totais[anterior] -= 1;
    registro.corpo.totais[novo] += 1;
  }

  const resposta: RespostaDaApi = {
    estado: novo,
    revisao: registro.corpo.resposta.revisao + 1,
    motivo: novo === 'absent' ? (pedido.motivo ?? null) : null,
    observacao: novo === 'absent' ? (pedido.observacao ?? null) : null,
  };
  registro.corpo.resposta = resposta;
  return resposta;
}

function criarAdiado(): {
  promessa: Promise<Response>;
  responder: (resposta: Response) => void;
} {
  let responder!: (resposta: Response) => void;
  const promessa = new Promise<Response>((resolver) => {
    responder = resolver;
  });
  return { promessa, responder };
}

function urlDaChamada(chamada: { url: string }): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function chamadaDaLista(): Chamada | undefined {
  return cenario.chamadas.find(
    (chamada) =>
      chamada.metodo === 'GET' &&
      urlDaChamada(chamada).pathname === '/api/atleta/treinos',
  );
}

function chamadasDeDetalhe(id: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      chamada.metodo === 'GET' &&
      urlDaChamada(chamada).pathname ===
        `/api/atleta/treinos/${encodeURIComponent(id)}`,
  );
}

function chamadasDeGravacao(): Chamada[] {
  return cenario.chamadas.filter((chamada) => chamada.metodo === 'PUT');
}

function montar(): ReturnType<typeof render> {
  return render(
    <ToastProvider>
      <PaginaTreino />
    </ToastProvider>,
  );
}

function prepararTreino(inicio: string): void {
  cenario.proximo = {
    id: PRINCIPAL,
    inicio,
    fim: new Date(Date.parse(inicio) + 2 * 60 * 60 * 1000).toISOString(),
    local: 'Ginásio do Siena',
    resposta: 'pending',
  };
  cenario.lista = [treinoDaLista(PRINCIPAL, inicio)];
  cenario.detalhes[PRINCIPAL] = {
    status: 200,
    corpo: detalheDaApi(PRINCIPAL, inicio),
  };
}

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.proximo = null;
  cenario.proximoStatus = 200;
  cenario.lista = [];
  cenario.listaStatus = 200;
  cenario.detalhes = {};
  cenario.adiados = {};
  cenario.respostaStatus = 200;
  cenario.respostaConcorrente = null;
  cenario.chamadas.length = 0;

  window.history.replaceState({}, '', '/treino');
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });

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

      if (url.pathname === '/api/atleta/treinos/proximo' && metodo === 'GET') {
        return json(cenario.proximoStatus, cenario.proximo);
      }

      if (url.pathname === '/api/atleta/treinos' && metodo === 'GET') {
        return json(cenario.listaStatus, { treinos: cenario.lista });
      }

      const correspondencia =
        /^\/api\/atleta\/treinos\/([^/]+)(\/resposta)?$/.exec(url.pathname);
      if (correspondencia !== null) {
        const id = decodeURIComponent(correspondencia[1] ?? '');

        if (correspondencia[2] === '/resposta' && metodo === 'PUT') {
          if (cenario.respostaStatus === 409) {
            const registro = cenario.detalhes[id];
            if (registro?.corpo && cenario.respostaConcorrente !== null) {
              registro.corpo.resposta = cenario.respostaConcorrente;
            }
            return new Response(null, { status: 409 });
          }
          if (cenario.respostaStatus >= 400) {
            return new Response(null, { status: cenario.respostaStatus });
          }
          return json(200, aplicarResposta(id, corpo));
        }

        if (metodo === 'GET') {
          const adiado = cenario.adiados[id];
          if (adiado !== undefined) {
            return adiado;
          }
          const registro = cenario.detalhes[id];
          if (registro === undefined) {
            return new Response(null, { status: 404 });
          }
          return json(registro.status, registro.corpo);
        }
      }

      throw new Error(
        `chamada inesperada em A13/A14: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('A13/A14 · Treino', () => {
  it('a rota /treino monta a tela de carregamento', () => {
    const html = renderToStaticMarkup(
      <ToastProvider>
        <TreinoDaCategoria />
      </ToastProvider>,
    );
    expect(html).toContain('Carregando o seu treino');
  });

  it('mostra o próximo treino, o prazo, a distribuição e só os confirmados', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);

    const { container } = montar();

    expect(
      await screen.findByRole('heading', { name: 'Treino técnico' }),
    ).toBeInTheDocument();
    expect(screen.getByText('19h30 – 21h30')).toBeInTheDocument();
    expect(screen.getByText('Ginásio do Siena')).toBeInTheDocument();
    expect(screen.getByText('Chegar 15 minutos antes.')).toBeInTheDocument();
    expect(screen.getByText(/^Responda até /)).toBeInTheDocument();
    // Um único treino no dia não ganha um seletor redundante.
    expect(
      screen.queryByRole('group', { name: 'Treinos do dia' }),
    ).toBeNull();

    expect(
      screen.getByRole('img', {
        name: '60% confirmados, 10% ausentes, 30% sem resposta.',
      }),
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-contador="going"]')?.textContent,
    ).toBe('6');
    expect(
      container.querySelector('[data-contador="absent"]')?.textContent,
    ).toBe('1');
    expect(
      container.querySelector('[data-contador="pending"]')?.textContent,
    ).toBe('3');

    expect(screen.getByText('Ana Souza')).toBeInTheDocument();
    expect(screen.getByText('Bianca Lima')).toBeInTheDocument();
    expect(screen.queryByText('Carla Dias')).toBeNull();
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(
      2,
    );

    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Ver lista' }),
    );
    expect(screen.getByText('Carla Dias')).toBeInTheDocument();
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(
      6,
    );

    // A lista é só de confirmados: nenhuma identidade ou justificativa de
    // ausente chega ao componente.
    expect(screen.queryByText('Ausente')).toBeNull();
    expect(screen.queryByText('Rafael Moura')).toBeNull();

    const proximo = cenario.chamadas.find(
      (chamada) =>
        urlDaChamada(chamada).pathname === '/api/atleta/treinos/proximo',
    );
    expect(proximo).toBeDefined();
    expect(proximo?.init?.cache).toBe('no-store');
    expect(proximo?.init?.credentials ?? 'same-origin').not.toBe('omit');

    const semana = semanaDeInstante(inicio);
    if (semana === null) throw new Error('semana do treino ausente');
    expect(chamadaDaLista()?.url).toBe(
      `/api/atleta/treinos?de=${semana.de}&ate=${semana.ate}`,
    );
    expect(chamadaDaLista()?.init?.cache).toBe('no-store');
  });

  it('exibe os 7 dias da semana em grade de 7 colunas sem corte horizontal', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);

    montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });

    const grupo = screen.getByRole('group', { name: 'Dias da semana' });
    expect(grupo).toHaveClass('grid', 'grid-cols-7', 'w-full', 'min-w-0');
    expect(grupo).not.toHaveClass('overflow-x-auto');
    expect(grupo).not.toHaveClass('overflow-x-scroll');

    // A cadeia de ancestrais da faixa também precisa poder encolher até 390px,
    // sem rolagem horizontal nem largura mínima fixa maior que a viewport.
    const ancestrais: HTMLElement[] = [];
    let atual: HTMLElement | null = grupo;
    while (atual !== null) {
      ancestrais.push(atual);
      if (atual.tagName === 'MAIN') break;
      atual = atual.parentElement;
    }
    expect(ancestrais.at(-1)?.tagName).toBe('MAIN');
    for (const ancestral of ancestrais) {
      expect(ancestral).toHaveClass('min-w-0');
      expect(ancestral).not.toHaveClass('overflow-x-auto');
      expect(ancestral).not.toHaveClass('overflow-x-scroll');
      for (const classe of Array.from(ancestral.classList)) {
        const minimo = /^min-w-\[(\d+(?:\.\d+)?)px\]$/.exec(classe);
        if (minimo !== null) {
          expect(Number(minimo[1])).toBeLessThanOrEqual(390);
        }
      }
    }

    const dias = within(grupo).getAllByRole('button');
    expect(dias).toHaveLength(7);
    expect(
      dias.map((dia) => dia.querySelector('span')?.textContent),
    ).toEqual(['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB', 'DOM']);
    // Cada coluna encolhe dentro da largura de 390px em vez de estourar a
    // faixa ou exigir rolagem horizontal.
    for (const dia of dias) {
      expect(dia).toHaveClass('min-w-0');
      for (const elemento of [dia, ...Array.from(dia.querySelectorAll('*'))]) {
        expect(elemento).not.toHaveClass('shrink-0');
        expect(elemento).not.toHaveClass('whitespace-nowrap');
      }
    }
    expect(
      new Set(dias.map((dia) => dia.getAttribute('data-dia'))).size,
    ).toBe(7);
  });

  it('cartão e distribuição acompanham a resposta e a lista mostra a posição dos confirmados', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);
    const usuario = userEvent.setup();

    const { container } = montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });

    // A hierarquia do cartão mantém o prazo textual sem ícone concorrente e
    // cada item confirmado mostra nome e posição.
    const prazo = screen.getByText(/^Responda até /);
    expect(prazo.querySelector('.material-symbols-outlined')).toBeNull();
    const primeiroItem = within(screen.getByRole('list')).getAllByRole(
      'listitem',
    )[0];
    if (primeiroItem === undefined) throw new Error('confirmado ausente');
    expect(within(primeiroItem).getByText('Ana Souza')).toBeInTheDocument();
    expect(
      within(primeiroItem).getByText('Levantadora'),
    ).toBeInTheDocument();

    expect(
      container.querySelector('[data-contador="going"]')?.textContent,
    ).toBe('6');
    expect(
      container.querySelector('[data-contador="absent"]')?.textContent,
    ).toBe('1');
    expect(
      container.querySelector('[data-contador="pending"]')?.textContent,
    ).toBe('3');

    await usuario.click(screen.getByRole('button', { name: 'Eu vou' }));

    await waitFor(() => {
      expect(
        container.querySelector('[data-contador="going"]')?.textContent,
      ).toBe('7');
      expect(
        container.querySelector('[data-contador="absent"]')?.textContent,
      ).toBe('1');
      expect(
        container.querySelector('[data-contador="pending"]')?.textContent,
      ).toBe('2');
    });
    expect(
      screen.getByRole('img', {
        name: '70% confirmados, 10% ausentes, 20% sem resposta.',
      }),
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-segmento="going"]'),
    ).toHaveStyle({ width: '70.0%' });
    expect(
      container.querySelector('[data-segmento="absent"]'),
    ).toHaveStyle({ width: '10.0%' });
    const statusConfirmado = container.querySelector(
      '[data-status-resposta="going"]',
    );
    expect(statusConfirmado).toHaveClass('border', 'border-sucesso');

    await usuario.click(
      await screen.findByRole('button', { name: 'Alterar' }),
    );
    await waitFor(() => {
      expect(
        container.querySelector('[data-contador="going"]')?.textContent,
      ).toBe('6');
      expect(
        container.querySelector('[data-contador="pending"]')?.textContent,
      ).toBe('3');
    });
    expect(
      screen.getByRole('img', {
        name: '60% confirmados, 10% ausentes, 30% sem resposta.',
      }),
    ).toBeInTheDocument();
  });

  it('"Eu vou" grava em um toque, mostra Confirmado e permite Alterar no toast', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);
    const usuario = userEvent.setup();

    const { container } = montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });

    await usuario.click(screen.getByRole('button', { name: 'Eu vou' }));

    await waitFor(() => {
      expect(chamadasDeGravacao()).toHaveLength(1);
    });
    expect(chamadasDeGravacao()[0]?.url).toBe(
      `/api/atleta/treinos/${PRINCIPAL}/resposta`,
    );
    expect(chamadasDeGravacao()[0]?.corpo).toEqual({
      estado: 'going',
      revisao: 3,
    });

    const status = await waitFor(() => {
      const elemento = container.querySelector(
        '[data-status-resposta="going"]',
      );
      if (elemento === null) throw new Error('status de confirmação ausente');
      return elemento;
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(status);
    });

    expect(screen.getAllByText('Confirmado').length).toBeGreaterThanOrEqual(1);
    const alterarNoToast = screen.getByRole('button', { name: 'Alterar' });
    expect(
      screen.getByRole('button', { name: 'Alterar resposta' }),
    ).toBeInTheDocument();

    await usuario.click(alterarNoToast);

    await waitFor(() => {
      expect(chamadasDeGravacao()).toHaveLength(2);
    });
    expect(chamadasDeGravacao()[1]?.corpo).toEqual({
      estado: 'pending',
      revisao: 4,
    });

    expect(
      await screen.findByRole('button', { name: 'Eu vou' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Resposta desfeita')).toBeInTheDocument();
  });

  it.each([
    {
      caso: 'relógio local passou do prazo',
      prazo: () => new Date(Date.now() - 60_000).toISOString(),
      aberta: true,
    },
    {
      caso: 'instante exato do prazo',
      prazo: () => new Date().toISOString(),
      aberta: true,
    },
    {
      caso: 'servidor fechou a resposta',
      prazo: () => new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      aberta: false,
    },
  ])(
    'indica o encerramento e desabilita as ações quando $caso',
    async ({ prazo, aberta }) => {
      const inicio = emDias(2);
      cenario.lista = [treinoDaLista(PRINCIPAL, inicio)];
      cenario.detalhes[PRINCIPAL] = {
        status: 200,
        corpo: detalheDaApi(PRINCIPAL, inicio, {
          prazo_resposta: prazo(),
          resposta_aberta: aberta,
        }),
      };

      montar();
      await screen.findByRole('heading', { name: 'Treino técnico' });

      expect(screen.getByText('Prazo encerrado')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Eu vou' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Não vou' })).toBeDisabled();
      expect(chamadasDeGravacao()).toHaveLength(0);
    },
  );

  it('A14 começa sem motivo, exige justificativa, cancela sem gravar e devolve o foco', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);
    const usuario = userEvent.setup();

    montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });

    await usuario.click(screen.getByRole('button', { name: 'Não vou' }));
    const folha = await screen.findByRole('dialog', {
      name: 'Justificar ausência',
    });

    for (const motivo of [
      'Trabalho',
      'Estudos',
      'Saúde',
      'Viagem',
      'Lesão',
      'Outro',
    ]) {
      expect(
        within(folha).getByRole('button', { name: motivo }),
      ).toHaveAttribute('aria-pressed', 'false');
    }

    await usuario.click(
      within(folha).getByRole('button', { name: 'Enviar justificativa' }),
    );
    expect(
      await within(folha).findByText(
        'Escolha um motivo para justificar a ausência.',
      ),
    ).toBeInTheDocument();
    expect(chamadasDeGravacao()).toHaveLength(0);
    expect(screen.getByRole('dialog', { name: 'Justificar ausência' })).toBeInTheDocument();

    await usuario.click(within(folha).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(chamadasDeGravacao()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Eu vou' })).toBeInTheDocument();

    // Reabrir não reaproveita o motivo de uma tentativa cancelada.
    await usuario.click(screen.getByRole('button', { name: 'Não vou' }));
    const reaberta = await screen.findByRole('dialog', {
      name: 'Justificar ausência',
    });
    expect(
      within(reaberta).getByRole('button', { name: 'Saúde' }),
    ).toHaveAttribute('aria-pressed', 'false');

    await usuario.click(
      within(reaberta).getByRole('button', { name: 'Saúde' }),
    );
    await usuario.type(
      within(reaberta).getByLabelText('Detalhes (opcional)'),
      'Consulta médica',
    );
    await usuario.click(
      within(reaberta).getByRole('button', { name: 'Enviar justificativa' }),
    );

    await waitFor(() => {
      expect(chamadasDeGravacao()).toHaveLength(1);
    });
    expect(chamadasDeGravacao()[0]?.corpo).toEqual({
      estado: 'absent',
      revisao: 3,
      motivo: 'saude',
      observacao: 'Consulta médica',
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const status = await waitFor(() => {
      const elemento = document.querySelector('[data-status-resposta="absent"]');
      if (elemento === null) throw new Error('status de ausência ausente');
      return elemento;
    });
    expect(status).toHaveTextContent('Não vou');
    expect(screen.getByText('Justificativa: Saúde · Consulta médica')).toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(status);
    });
    expect(screen.getByText('Ausência justificada')).toBeInTheDocument();
  });

  it('A14 mantém a composição do sheet, o aviso de visibilidade restrita e o Botão bloco', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);
    const usuario = userEvent.setup();

    montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });
    await usuario.click(screen.getByRole('button', { name: 'Não vou' }));

    const folha = await screen.findByRole('dialog', {
      name: 'Justificar ausência',
    });
    expect(folha).toHaveClass(
      'siena-sheet-panel',
      'max-h-[90dvh]',
      'overflow-y-auto',
    );
    const resumo = formatarResumoDoTreino(inicio);
    expect(resumo).not.toBeNull();
    const resumoNoSheet = within(folha).getByText(resumo ?? '');
    expect(resumoNoSheet).toBeInTheDocument();
    // O resumo fica compacto junto ao título, como subtítulo do sheet: o
    // deslocamento negativo aproxima Motivo em 16 px da referência do Stitch.
    expect(resumoNoSheet).toHaveClass(
      '-mt-space-6',
      'font-body',
      'text-body-sm',
      'tabular-nums',
    );
    expect(within(folha).getByText('Motivo')).toBeInTheDocument();
    expect(
      within(folha).getByText('Detalhes (opcional)'),
    ).toBeInTheDocument();
    expect(
      within(folha).getByText(
        'A comissão vê sua justificativa e o motivo.',
      ),
    ).toBeInTheDocument();

    const enviar = within(folha).getByRole('button', {
      name: 'Enviar justificativa',
    });
    expect(enviar).toHaveClass('rounded-md', 'w-full', 'min-h-[52px]');
    expect(enviar).not.toHaveClass('rounded-full');
    expect(
      enviar.querySelector('.material-symbols-outlined'),
    ).toHaveTextContent('send');

    await usuario.click(
      within(folha).getByRole('button', { name: 'Trabalho' }),
    );
    expect(
      within(folha).getByRole('button', { name: 'Trabalho' }),
    ).toHaveClass(
      'border-2',
      'border-carmim-600',
      'bg-carmim-100',
      'text-carmim-600',
    );

    await usuario.click(within(folha).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(chamadasDeGravacao()).toHaveLength(0);
  });

  it('falha de gravação mantém A14 aberta e permite tentar de novo sem falso sucesso', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);
    cenario.respostaStatus = 500;
    const usuario = userEvent.setup();

    montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });
    await usuario.click(screen.getByRole('button', { name: 'Não vou' }));

    const folha = await screen.findByRole('dialog', {
      name: 'Justificar ausência',
    });
    await usuario.click(within(folha).getByRole('button', { name: 'Trabalho' }));
    await usuario.click(
      within(folha).getByRole('button', { name: 'Enviar justificativa' }),
    );

    expect(
      await within(folha).findByText(
        'Não foi possível enviar sua justificativa. Tente de novo.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('dialog', { name: 'Justificar ausência' }),
    ).toBeInTheDocument();
    expect(
      within(folha).getByRole('button', { name: 'Trabalho' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Ausência justificada')).toBeNull();
    expect(chamadasDeGravacao()).toHaveLength(1);

    cenario.respostaStatus = 200;
    await usuario.click(
      within(folha).getByRole('button', { name: 'Enviar justificativa' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(chamadasDeGravacao()).toHaveLength(2);
    expect(
      await screen.findByText('Justificativa: Trabalho'),
    ).toBeInTheDocument();
  });

  it('selecionar outro treino descarta a resposta atrasada da seleção anterior', async () => {
    const hoje = dataCivilDe(new Date());
    if (hoje === null) throw new Error('data civil ausente');
    const semana = criarSemanaDeDataCivil(hoje);
    if (semana === null) throw new Error('semana ausente');
    const proximaSegunda = adicionarDiasCivis(semana.de, 7);
    const proximaTerca = adicionarDiasCivis(semana.de, 8);
    if (proximaSegunda === null || proximaTerca === null) {
      throw new Error('datas da próxima semana ausentes');
    }

    const inicioA = instanteDaDataCivil(proximaSegunda);
    const inicioB = instanteDaDataCivil(proximaTerca);

    cenario.proximo = {
      id: PRINCIPAL,
      inicio: inicioA,
      fim: null,
      local: 'Ginásio do Siena',
      resposta: 'pending',
    };
    cenario.lista = [
      treinoDaLista(PRINCIPAL, inicioA),
      treinoDaLista(OUTRO, inicioB),
    ];
    cenario.detalhes[PRINCIPAL] = {
      status: 200,
      corpo: detalheDaApi(PRINCIPAL, inicioA),
    };
    cenario.detalhes[OUTRO] = {
      status: 200,
      corpo: detalheDaApi(OUTRO, inicioB, {
        sessao: {
          ...detalheDaApi(OUTRO, inicioB).sessao,
          titulo: 'Treino de defesa',
        },
      }),
    };
    const adiadoB = criarAdiado();
    cenario.adiados[OUTRO] = adiadoB.promessa;
    const usuario = userEvent.setup();

    montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });

    const diaA = dataCivilDe(inicioA);
    const diaB = dataCivilDe(inicioB);
    if (diaA === null || diaB === null) throw new Error('dia ausente');

    await usuario.click(
      screen.getByRole('button', {
        name: new RegExp(`terça-feira, ${Number(diaB.slice(8, 10))}`),
      }),
    );
    expect(await screen.findByText('Carregando o treino…')).toBeInTheDocument();

    await usuario.click(
      screen.getByRole('button', {
        name: new RegExp(`segunda-feira, ${Number(diaA.slice(8, 10))}`),
      }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Treino técnico' }),
    ).toBeInTheDocument();

    await act(async () => {
      adiadoB.responder(json(200, cenario.detalhes[OUTRO]?.corpo ?? null));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Treino técnico' }),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('heading', { name: 'Treino de defesa' }),
    ).toBeNull();
    expect(chamadasDeDetalhe(OUTRO).length).toBeGreaterThanOrEqual(1);
    expect(window.location.search).toContain(
      `treino=${encodeURIComponent(PRINCIPAL)}`,
    );
  });

  it('dia com mais de uma sessão escolhe cada treino pelo ID, inclusive com horário empatado', async () => {
    const inicio = emDias(2);
    const dia = dataCivilDe(inicio);
    if (dia === null) throw new Error('dia do treino ausente');

    window.history.replaceState({}, '', `/treino?treino=${SEGUNDO}`);
    cenario.proximo = {
      id: PRINCIPAL,
      inicio,
      fim: null,
      local: 'Ginásio do Siena',
      resposta: 'pending',
    };
    cenario.lista = [
      treinoDaLista(PRINCIPAL, inicio),
      treinoDaLista(SEGUNDO, inicio),
    ];
    cenario.detalhes[PRINCIPAL] = {
      status: 200,
      corpo: detalheDaApi(PRINCIPAL, inicio),
    };
    cenario.detalhes[SEGUNDO] = {
      status: 200,
      corpo: detalheDaApi(SEGUNDO, inicio, {
        sessao: {
          ...detalheDaApi(SEGUNDO, inicio).sessao,
          titulo: 'Treino de defesa',
        },
      }),
    };
    const usuario = userEvent.setup();

    montar();
    await screen.findByRole('heading', { name: 'Treino de defesa' });

    const grupo = await screen.findByRole('group', { name: 'Treinos do dia' });
    const sessoes = within(grupo).getAllByRole('button');
    expect(sessoes).toHaveLength(2);
    // No empate, a ordem recebida (início e ID) é mantida e cada opção tem
    // nome inequívoco, além do ID que a seleção usa.
    expect(sessoes[0]).toHaveAttribute('data-treino', PRINCIPAL);
    expect(sessoes[1]).toHaveAttribute('data-treino', SEGUNDO);
    expect(sessoes[0]).toHaveAccessibleName('19h30 – 21h30, sessão 1 de 2');
    expect(sessoes[1]).toHaveAccessibleName('19h30 – 21h30, sessão 2 de 2');
    expect(sessoes[0]).toHaveAttribute('aria-pressed', 'false');
    expect(sessoes[1]).toHaveAttribute('aria-pressed', 'true');
    expect(
      document.querySelector('button[data-dia][aria-pressed="true"]'),
    ).toHaveAttribute('data-dia', dia);

    // Tocar de novo no dia preserva o deep link em vez de voltar à escolha
    // automática da primeira sessão.
    const botaoDoDia = document.querySelector<HTMLButtonElement>(
      `button[data-dia="${dia}"]`,
    );
    if (botaoDoDia === null) throw new Error('botão do dia ausente');
    await usuario.click(botaoDoDia);
    expect(
      within(grupo).getByRole('button', { name: /sessão 2 de 2/ }),
    ).toHaveAttribute('aria-pressed', 'true');

    await usuario.click(sessoes[0]);
    expect(
      await screen.findByRole('heading', { name: 'Treino técnico' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(window.location.search).toContain(
        `treino=${encodeURIComponent(PRINCIPAL)}`,
      );
    });
    expect(
      within(grupo).getByRole('button', { name: /sessão 1 de 2/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(grupo).getByRole('button', { name: /sessão 2 de 2/ }),
    ).toHaveAttribute('aria-pressed', 'false');
    expect(
      document.querySelector('button[data-dia][aria-pressed="true"]'),
    ).toHaveAttribute('data-dia', dia);

    // Dia sem sessão não herda o seletor do dia anterior.
    const diaVazio = Array.from(
      document.querySelectorAll<HTMLButtonElement>('button[data-dia]'),
    ).find((botao) => botao.dataset.dia !== dia);
    if (diaVazio === undefined) throw new Error('dia vazio ausente');
    await usuario.click(diaVazio);
    expect(
      await screen.findByRole('heading', { name: 'Nenhum treino neste dia' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Treinos do dia' })).toBeNull();
  });

  it('popstate com A14 aberta fecha a folha, troca para o novo treino e foca o título', async () => {
    const inicioA = emDias(2);
    const inicioB = new Date(
      Date.parse(inicioA) + 90 * 60 * 1000,
    ).toISOString();
    cenario.proximo = {
      id: PRINCIPAL,
      inicio: inicioA,
      fim: null,
      local: 'Ginásio do Siena',
      resposta: 'pending',
    };
    cenario.lista = [
      treinoDaLista(PRINCIPAL, inicioA),
      treinoDaLista(OUTRO, inicioB),
    ];
    cenario.detalhes[PRINCIPAL] = {
      status: 200,
      corpo: detalheDaApi(PRINCIPAL, inicioA),
    };
    cenario.detalhes[OUTRO] = {
      status: 200,
      corpo: detalheDaApi(OUTRO, inicioB, {
        sessao: {
          ...detalheDaApi(OUTRO, inicioB).sessao,
          titulo: 'Treino de defesa',
        },
      }),
    };
    const usuario = userEvent.setup();

    montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });
    await usuario.click(screen.getByRole('button', { name: 'Não vou' }));
    expect(
      await screen.findByRole('dialog', { name: 'Justificar ausência' }),
    ).toBeInTheDocument();

    await act(async () => {
      window.history.replaceState(
        {},
        '',
        `/treino?treino=${encodeURIComponent(OUTRO)}`,
      );
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(
      await screen.findByRole('heading', { name: 'Treino de defesa' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(chamadasDeGravacao()).toHaveLength(0);
    expect(window.location.search).toContain(
      `treino=${encodeURIComponent(OUTRO)}`,
    );

    const titulo = screen.getByRole('heading', { name: 'Treino', level: 1 });
    await waitFor(() => {
      expect(document.activeElement).toBe(titulo);
    });

    const grupo = await screen.findByRole('group', {
      name: 'Treinos do dia',
    });
    expect(
      within(grupo).getByRole('button', { name: /sessão 2 de 2/ }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('popstate que mantém o treino selecionado preserva o detalhe carregado', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);

    montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });
    const detalhesAntes = chamadasDeDetalhe(PRINCIPAL).length;

    await act(async () => {
      window.history.replaceState(
        {},
        '',
        `/treino?treino=${encodeURIComponent(PRINCIPAL)}#detalhes`,
      );
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(
      screen.getByRole('heading', { name: 'Treino técnico' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Carregando o treino…')).toBeNull();
    expect(chamadasDeDetalhe(PRINCIPAL)).toHaveLength(detalhesAntes);
    expect(window.location.search).toContain(
      `treino=${encodeURIComponent(PRINCIPAL)}`,
    );
    expect(window.location.hash).toBe('#detalhes');
  });

  it('um deep link válido abre o treino e usa a semana da sessão', async () => {
    const inicio = emDias(9);
    const semana = semanaDeInstante(inicio);
    if (semana === null) throw new Error('semana ausente');

    window.history.replaceState({}, '', `/treino?treino=${DEEP}`);
    cenario.proximo = {
      id: PRINCIPAL,
      inicio: emDias(1),
      fim: null,
      local: 'Ginásio do Siena',
      resposta: 'pending',
    };
    cenario.lista = [
      treinoDaLista(DEEP, inicio),
      treinoDaLista(PRINCIPAL, emDias(1)),
    ];
    cenario.detalhes[DEEP] = {
      status: 200,
      corpo: detalheDaApi(DEEP, inicio, {
        sessao: {
          ...detalheDaApi(DEEP, inicio).sessao,
          titulo: 'Treino profundo',
        },
      }),
    };
    cenario.detalhes[PRINCIPAL] = {
      status: 200,
      corpo: detalheDaApi(PRINCIPAL, emDias(1)),
    };

    montar();
    expect(
      await screen.findByRole('heading', { name: 'Treino profundo' }),
    ).toBeInTheDocument();

    expect(
      cenario.chamadas.some(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/atleta/treinos/proximo',
      ),
    ).toBe(false);
    expect(chamadaDaLista()?.url).toBe(
      `/api/atleta/treinos?de=${semana.de}&ate=${semana.ate}`,
    );

    const dia = dataCivilDe(inicio);
    if (dia === null) throw new Error('dia do treino ausente');
    const selecionado = document.querySelector(
      'button[data-dia][aria-pressed="true"]',
    );
    expect(selecionado).not.toBeNull();
    expect(selecionado).toHaveAttribute('data-dia', dia);
  });

  it('um ID indisponível tem estado próprio e permite voltar à semana', async () => {
    const inicio = emDias(2);
    window.history.replaceState({}, '', `/treino?treino=${FORA}`);
    cenario.lista = [treinoDaLista(PRINCIPAL, inicio)];
    cenario.detalhes[PRINCIPAL] = {
      status: 200,
      corpo: detalheDaApi(PRINCIPAL, inicio),
    };

    montar();
    expect(
      await screen.findByRole('heading', { name: 'Treino não encontrado' }),
    ).toBeInTheDocument();
    expect(
      cenario.chamadas.some(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/atleta/treinos/proximo',
      ),
    ).toBe(false);

    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: 'Ver treinos da semana' }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Treino técnico' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(window.location.search).toContain(
        `treino=${encodeURIComponent(PRINCIPAL)}`,
      );
    });
  });

  it('revalida a lista e o treino ao recuperar a visibilidade', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);

    montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });

    const listasAntes = cenario.chamadas.filter(
      (chamada) =>
        chamada.metodo === 'GET' &&
        urlDaChamada(chamada).pathname === '/api/atleta/treinos',
    ).length;
    const detalhesAntes = chamadasDeDetalhe(PRINCIPAL).length;

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => {
      const listasDepois = cenario.chamadas.filter(
        (chamada) =>
          chamada.metodo === 'GET' &&
          urlDaChamada(chamada).pathname === '/api/atleta/treinos',
      ).length;
      expect(listasDepois).toBeGreaterThan(listasAntes);
    });
    await waitFor(() => {
      expect(chamadasDeDetalhe(PRINCIPAL).length).toBeGreaterThan(
        detalhesAntes,
      );
    });
  });

  it('sem treino na semana mostra o vazio sem inventar sessão ou ação', async () => {
    cenario.proximo = null;
    cenario.lista = [];

    montar();
    expect(
      await screen.findByRole('heading', { name: 'Nenhum treino nesta semana' }),
    ).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: 'Eu vou' })).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Distribuição de respostas' }),
    ).toBeNull();
    expect(screen.queryByRole('group', { name: 'Treinos do dia' })).toBeNull();
    expect(screen.queryByText('Treino técnico')).toBeNull();

    const semana = semanaDeInstante(new Date().toISOString());
    if (semana === null) throw new Error('semana atual ausente');
    expect(chamadaDaLista()?.url).toBe(
      `/api/atleta/treinos?de=${semana.de}&ate=${semana.ate}`,
    );
  });

  it('com zero elegíveis zera os contadores sem dividir por zero', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);
    cenario.detalhes[PRINCIPAL] = {
      status: 200,
      corpo: detalheDaApi(PRINCIPAL, inicio, {
        totais: { going: 0, absent: 0, pending: 0, total: 0 },
        confirmados: [],
      }),
    };

    const { container } = montar();
    await screen.findByRole('heading', { name: 'Treino técnico' });

    expect(
      container.querySelector('[data-contador="going"]')?.textContent,
    ).toBe('0');
    expect(
      container.querySelector('[data-contador="absent"]')?.textContent,
    ).toBe('0');
    expect(
      container.querySelector('[data-contador="pending"]')?.textContent,
    ).toBe('0');
    expect(
      screen.getByRole('img', {
        name: 'Nenhum atleta elegível nesta categoria.',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Ninguém confirmou ainda.')).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toContain('NaN');
  });

  it('resposta fora do contrato vira erro, sem completar a tela com dados fictícios', async () => {
    const inicio = emDias(2);
    prepararTreino(inicio);
    const detalhe = detalheDaApi(PRINCIPAL, inicio);
    cenario.detalhes[PRINCIPAL] = {
      status: 200,
      corpo: {
        sessao: detalhe.sessao,
        prazo_resposta: detalhe.prazo_resposta,
        resposta_aberta: detalhe.resposta_aberta,
        confirmados: detalhe.confirmados,
        resposta: detalhe.resposta,
      } as unknown as DetalheDaApi,
    };

    montar();
    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar este treino',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('60% confirmados')).toBeNull();
    expect(screen.queryByText('Ninguém confirmou ainda.')).toBeNull();
  });

  it.each([
    { status: 401, caso: 'sessão recusada' },
    { status: 403, caso: 'conta sem o papel de atleta' },
  ])('$caso não renderiza dados do treino', async ({ status }) => {
    cenario.proximoStatus = status;

    montar();

    if (status === 401) {
      await waitFor(() => {
        expect(cenario.substituidoPor).toBe('/login');
      });
      expect(screen.queryByText('Treino')).toBeNull();
    } else {
      expect(
        await screen.findByRole('heading', {
          name: 'Acesso restrito ao treino',
        }),
      ).toBeInTheDocument();
      expect(screen.queryByText('Treino técnico')).toBeNull();
    }
  });
});
