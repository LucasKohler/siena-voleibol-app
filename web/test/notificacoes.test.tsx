import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotificacoesDoAdmin from '../app/admin/notificacoes/page';
import NotificacoesDoAtleta from '../app/(atleta)/notificacoes/page';
import { destinoInterno } from '../components/notificacoes/central-api';
import { PaginaNotificacoes } from '../components/notificacoes/pagina-notificacoes';

// Testes de A21 (spec central-notificacoes e design D5; referência
// screens/a21-notificacoes/Notificacoes.html):
//
//   - a central existe em /notificacoes e /admin/notificacoes, com o mesmo
//     componente e retorno ao contexto de origem;
//   - a caixa vazia não tem badge, pendência simulada nem ação de marcar lidas;
//   - a listagem usa a ordem da API, agrupa Hoje/Esta semana/Anteriores, mostra
//     o ponto de não lida e só renderiza link para destino interno conhecido;
//   - um aviso sem destino continua legível e acionável para a leitura;
//   - "Marcar lidas" usa o aviso mais recente carregado, atualiza a contagem e
//     remove a ação; a leitura de um item também atualiza a contagem;
//   - falha de consulta é distinguível do vazio, oferece nova tentativa e a
//     resposta malformada não vira caixa vazia;
//   - sessão recusada volta ao login e papel sem acesso mostra o bloqueio.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type AvisoDaApi = {
  id: string;
  type: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
  destination: string | null;
};

type PaginaDaApi = {
  notifications: AvisoDaApi[];
  next_cursor: string | null;
  latest_id: string | null;
  unread_count: number;
};

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  empurradoPara: undefined as string | undefined,
  status: 200,
  resposta: undefined as unknown,
  paginaSeguinte: undefined as unknown,
  statusDaLeitura: 200,
  respostaDaLeitura: undefined as unknown,
  chamadas: [] as Chamada[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: (destino: string) => {
      cenario.empurradoPara = destino;
    },
    replace: (destino: string) => {
      cenario.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/notificacoes',
  useSearchParams: () => new URLSearchParams(),
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function aviso(sobrescritas: Partial<AvisoDaApi> = {}): AvisoDaApi {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    type: 'agenda_event',
    title: 'Aviso de teste',
    body: 'Corpo do aviso de teste.',
    created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    read_at: null,
    destination: null,
    ...sobrescritas,
  };
}

// Data civil de referência no fuso do clube: 12h em America/Sao_Paulo (UTC-3).
// Assim o grupo "Hoje" não depende do horário em que o teste roda.
function instanteEmSaoPaulo(diasAtras: number, hora = 12): string {
  const formato = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const partes: Record<string, string> = {};
  for (const parte of formato.formatToParts(new Date())) {
    if (parte.type !== 'literal') {
      partes[parte.type] = parte.value;
    }
  }
  const ano = Number(partes.year);
  const mes = Number(partes.month);
  const dia = Number(partes.day);
  return new Date(
    Date.UTC(ano, mes - 1, dia - diasAtras, hora + 3, 0, 0),
  ).toISOString();
}

function paginaDaApi(
  avisos: AvisoDaApi[],
  unreadCount: number,
  proximoCursor: string | null = null,
): PaginaDaApi {
  return {
    notifications: avisos,
    next_cursor: proximoCursor,
    latest_id: avisos[0]?.id ?? null,
    unread_count: unreadCount,
  };
}

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.empurradoPara = undefined;
  cenario.status = 200;
  cenario.resposta = paginaDaApi([], 0);
  cenario.paginaSeguinte = undefined;
  cenario.statusDaLeitura = 200;
  cenario.respostaDaLeitura = { unread_count: 0 };
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
        if (cenario.status !== 200) {
          return new Response(null, { status: cenario.status });
        }
        const comCursor = url.searchParams.get('cursor') !== null;
        const corpo =
          comCursor && cenario.paginaSeguinte !== undefined
            ? cenario.paginaSeguinte
            : cenario.resposta;
        return new Response(JSON.stringify(corpo), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname.startsWith('/api/notificacoes/') && metodo === 'PATCH') {
        if (cenario.statusDaLeitura !== 200) {
          return new Response(null, { status: cenario.statusDaLeitura });
        }
        return new Response(JSON.stringify(cenario.respostaDaLeitura), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(
        `chamada inesperada em A21: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('A21 · central de notificações', () => {
  it('as rotas do atleta e do admin montam a central', () => {
    expect(renderToStaticMarkup(<NotificacoesDoAtleta />)).toContain(
      'Carregando as notificações',
    );
    expect(renderToStaticMarkup(<NotificacoesDoAdmin />)).toContain(
      'Carregando as notificações',
    );
  });

  it('a caixa vazia não tem badge nem ação de marcar lidas', async () => {
    render(<PaginaNotificacoes contexto="atleta" />);

    expect(
      await screen.findByRole('heading', {
        name: 'Nenhuma notificação por aqui',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /marcar lidas/i }),
    ).toBeNull();
    expect(screen.queryByTestId('ponto-nao-lida')).toBeNull();
    expect(screen.queryByText(/não lida/i)).toBeNull();
    expect(screen.queryByText(/não lidas/i)).toBeNull();
  });

  it('lista os avisos na ordem da API com grupos, ponto e destino seguro', async () => {
    const avisos = [
      aviso({
        id: 'a',
        type: 'registration_approved',
        title: 'Cadastro aprovado',
        body: 'Sua conta foi aprovada na categoria.',
        destination: '/inicio',
        created_at: instanteEmSaoPaulo(0, 13),
      }),
      aviso({
        id: 'b',
        type: 'charge_created',
        title: 'Mensalidade em aberto',
        body: 'Pague com PIX em um toque.',
        created_at: instanteEmSaoPaulo(2),
      }),
      aviso({
        id: 'c',
        type: 'birthday',
        title: 'Aniversário da Ana',
        body: 'Hoje é aniversário da Ana.',
        created_at: instanteEmSaoPaulo(10),
        read_at: instanteEmSaoPaulo(9),
      }),
      aviso({
        id: 'd',
        type: 'agenda_event',
        title: 'Destino externo recusado',
        body: 'Sem link fora do app.',
        destination: 'https://fora.invalid/aviso',
        created_at: instanteEmSaoPaulo(0, 12),
      }),
    ];
    cenario.resposta = paginaDaApi(avisos, 3);

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );

    const link = await screen.findByRole('link', {
      name: /Cadastro aprovado/,
    });
    expect(link).toHaveAttribute('href', '/inicio');
    expect(
      screen.queryByRole('link', { name: /Mensalidade em aberto/ }),
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: /Mensalidade em aberto/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Aniversário da Ana'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Destino externo recusado/ }),
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: /Destino externo recusado/ }),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('heading', { name: 'Hoje' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Esta semana' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Anteriores' }),
    ).toBeInTheDocument();

    const linhas = Array.from(container.querySelectorAll('[data-aviso]'));
    expect(linhas.map((linha) => linha.getAttribute('data-aviso'))).toEqual([
      'a',
      'd',
      'b',
      'c',
    ]);
    expect(
      container.querySelectorAll('[data-lido="false"]'),
    ).toHaveLength(3);
    expect(screen.getByText('3 avisos não lidos.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /marcar lidas/i }),
    ).toBeInTheDocument();
  });

  it('usa cartões por grupo e rodapé de contagem depois das seções', async () => {
    cenario.resposta = paginaDaApi(
      [
        aviso({
          id: 'a',
          title: 'Treino hoje',
          created_at: instanteEmSaoPaulo(0, 13),
        }),
        aviso({
          id: 'b',
          title: 'Convocação da semana',
          created_at: instanteEmSaoPaulo(2),
        }),
        aviso({
          id: 'c',
          title: 'Aviso antigo',
          created_at: instanteEmSaoPaulo(10),
        }),
      ],
      3,
    );

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );
    await screen.findByText('Treino hoje');

    const main = container.querySelector('main');
    if (main === null) throw new Error('Conteúdo da central ausente');
    expect(main).toHaveClass('siena-stagger');

    const secoes = Array.from(main.querySelectorAll('section'));
    expect(
      secoes.map((secao) => secao.getAttribute('aria-label')),
    ).toEqual(['Hoje', 'Esta semana', 'Anteriores']);

    for (const secao of secoes) {
      const titulo = secao.querySelector('h2');
      expect(titulo).toHaveClass(
        'font-label',
        'text-label-sm',
        'uppercase',
        'text-on-surface-variant',
      );
      const lista = secao.querySelector('ul');
      expect(lista).toHaveClass(
        'divide-y',
        'divide-outline',
        'rounded-lg',
        'border',
        'border-outline',
        'bg-surface-container',
      );
    }

    const rodape = main.querySelector('footer');
    if (rodape === null) throw new Error('Rodapé da central ausente');
    expect(rodape).toHaveTextContent('3 avisos não lidos.');
    expect(rodape.querySelector('p')).toHaveClass('text-center', 'tabular-nums');
    const ultimaSecao = secoes[secoes.length - 1];
    expect(
      ultimaSecao.compareDocumentPosition(rodape) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('marca a lista até o aviso mais recente e atualiza a contagem', async () => {
    cenario.resposta = paginaDaApi(
      [
        aviso({ id: 'a', title: 'Treino hoje' }),
        aviso({
          id: 'b',
          title: 'Mensalidade paga',
          read_at: new Date(Date.now() - 3_600_000).toISOString(),
        }),
      ],
      1,
    );
    cenario.respostaDaLeitura = { unread_count: 0 };

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );
    await screen.findByText('Treino hoje');

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /marcar lidas/i }));

    await waitFor(() => {
      const chamada = cenario.chamadas.find(
        (item) =>
          urlDaChamada(item).pathname === '/api/notificacoes/ler-ate' &&
          (item.init?.method ?? '').toUpperCase() === 'PATCH',
      );
      expect(chamada).toBeDefined();
      expect(JSON.parse(String(chamada?.init?.body))).toEqual({ id: 'a' });
    });

    // A confirmação visível só aparece depois da resposta; o rótulo do botão
    // muda para "Marcando…" antes disso e não serve como espera.
    expect(await screen.findByText('Tudo lido por aqui.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /marcar lidas/i }),
    ).toBeNull();
    expect(
      container.querySelectorAll('[data-lido="false"]'),
    ).toHaveLength(0);
  });

  it('habilita marcar lidas quando a não lida está fora da página carregada', async () => {
    const lidos = Array.from({ length: 20 }, (_, indice) =>
      aviso({
        id: `lido-${indice}`,
        title: `Aviso lido ${indice}`,
        read_at: new Date(Date.now() - 86_400_000).toISOString(),
      }),
    );
    cenario.resposta = paginaDaApi(lidos, 1, 'cursor-2');

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Aviso lido 0');

    // A página carregada só tem avisos lidos, mas o contrato informa um não
    // lido mais antigo e a fronteira latest_id. A ação continua disponível.
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /marcar lidas/i }));

    await waitFor(() => {
      const chamada = cenario.chamadas.find(
        (item) =>
          urlDaChamada(item).pathname === '/api/notificacoes/ler-ate' &&
          (item.init?.method ?? '').toUpperCase() === 'PATCH',
      );
      expect(chamada).toBeDefined();
      expect(JSON.parse(String(chamada?.init?.body))).toEqual({
        id: 'lido-0',
      });
    });

    expect(await screen.findByText('Tudo lido por aqui.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /marcar lidas/i }),
    ).toBeNull();
  });

  it('mantém não lido o aviso novo que chega durante a marcação em lote', async () => {
    const adiadas: Array<{
      tipo: 'consulta' | 'leitura';
      responder: (resposta: Response) => void;
    }> = [];
    let consultas = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          consultas += 1;
          if (consultas === 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify(
                  paginaDaApi(
                    [
                      aviso({
                        id: 'a',
                        title: 'Aviso antigo',
                        created_at: instanteEmSaoPaulo(0, 11),
                      }),
                    ],
                    1,
                  ),
                ),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
          return new Promise<Response>((responder) => {
            adiadas.push({ tipo: 'consulta', responder });
          });
        }

        if (
          url.pathname === '/api/notificacoes/ler-ate' &&
          metodo === 'PATCH'
        ) {
          return new Promise<Response>((responder) => {
            adiadas.push({ tipo: 'leitura', responder });
          });
        }

        throw new Error(
          `chamada inesperada na corrida: ${metodo} ${url.pathname}`,
        );
      }),
    );

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );
    await screen.findByText('Aviso antigo');

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /marcar lidas/i }));
    await waitFor(() => {
      expect(adiadas.some((item) => item.tipo === 'leitura')).toBe(true);
    });

    // A releitura por visibilidade começa antes de o PATCH da fronteira
    // antiga responder e traz um aviso mais novo, ainda não lido.
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => {
      expect(adiadas.some((item) => item.tipo === 'consulta')).toBe(true);
    });

    const consulta = adiadas.find((item) => item.tipo === 'consulta');
    await act(async () => {
      consulta?.responder(
        new Response(
          JSON.stringify(
            paginaDaApi(
              [
                aviso({
                  id: 'z',
                  title: 'Aviso novo',
                  created_at: instanteEmSaoPaulo(0, 13),
                }),
                aviso({
                  id: 'a',
                  title: 'Aviso antigo',
                  created_at: instanteEmSaoPaulo(0, 11),
                }),
              ],
              2,
            ),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });
    expect(await screen.findByText('Aviso novo')).toBeInTheDocument();

    const leitura = adiadas.find((item) => item.tipo === 'leitura');
    await act(async () => {
      leitura?.responder(
        new Response(JSON.stringify({ unread_count: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await waitFor(() => {
      expect(container.querySelector('[data-aviso="a"]')).toHaveAttribute(
        'data-lido',
        'true',
      );
    });
    // O PATCH foi da fronteira "a"; o aviso "z" chegou depois e continua não
    // lido, em vez de ser varrido pelo estado atual da lista.
    expect(container.querySelector('[data-aviso="z"]')).toHaveAttribute(
      'data-lido',
      'false',
    );
    expect(screen.getByText('1 aviso não lido.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /marcar lidas/i }),
    ).toBeInTheDocument();
  });

  it('marca um aviso sem destino e recalcula a contagem', async () => {
    cenario.resposta = paginaDaApi(
      [
        aviso({
          id: 'b',
          title: 'Aviso sem destino',
          body: 'Ainda não há uma tela para este tipo.',
        }),
      ],
      1,
    );
    cenario.respostaDaLeitura = { unread_count: 0 };

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );
    const item = await screen.findByRole('button', {
      name: /Aviso sem destino/,
    });

    await userEvent.setup().click(item);

    await waitFor(() => {
      expect(
        cenario.chamadas.some(
          (chamada) =>
            urlDaChamada(chamada).pathname ===
              '/api/notificacoes/b/ler' &&
            (chamada.init?.method ?? '').toUpperCase() === 'PATCH',
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        container.querySelector('[data-aviso="b"]'),
      ).toHaveAttribute('data-lido', 'true');
    });
    expect(
      screen.queryByRole('button', { name: /marcar lidas/i }),
    ).toBeNull();
    expect(screen.getByText('Tudo lido por aqui.')).toBeInTheDocument();
  });

  it('confirma a leitura individual antes de abrir um aviso com destino', async () => {
    cenario.resposta = paginaDaApi(
      [
        aviso({
          id: 'a',
          title: 'Cadastro aprovado',
          destination: '/inicio',
        }),
      ],
      1,
    );

    let responderLeitura: ((resposta: Response) => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          return Promise.resolve(
            new Response(JSON.stringify(cenario.resposta), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (
          url.pathname === '/api/notificacoes/a/ler' &&
          metodo === 'PATCH'
        ) {
          return new Promise<Response>((responder) => {
            responderLeitura = responder;
          });
        }

        throw new Error(
          `chamada inesperada ao abrir o destino: ${metodo} ${url.pathname}`,
        );
      }),
    );

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );
    await userEvent
      .setup()
      .click(await screen.findByRole('link', { name: /Cadastro aprovado/ }));

    // A navegação fica retida enquanto a leitura não confirma; a linha mostra
    // o estado pendente em vez de abrir a tela e perder a ação.
    await waitFor(() => expect(responderLeitura).toBeDefined());
    expect(cenario.empurradoPara).toBeUndefined();
    await waitFor(() => {
      expect(
        screen.getByRole('link', { name: /Cadastro aprovado/ }),
      ).toHaveAttribute('aria-busy', 'true');
    });
    expect(screen.getByText('Marcando como lida.')).toBeInTheDocument();

    await act(async () => {
      responderLeitura?.(
        new Response(JSON.stringify({ unread_count: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await waitFor(() => expect(cenario.empurradoPara).toBe('/inicio'));
    expect(
      container.querySelector('[data-aviso="a"]'),
    ).toHaveAttribute('data-lido', 'true');
    expect(screen.getByText('Tudo lido por aqui.')).toBeInTheDocument();
  });

  it('carrega a página seguinte pelo cursor e preserva os já listados', async () => {
    cenario.resposta = paginaDaApi(
      [aviso({ id: 'a', title: 'Primeiro aviso' })],
      1,
      'cursor-2',
    );
    cenario.paginaSeguinte = paginaDaApi(
      [
        aviso({
          id: 'b',
          title: 'Segundo aviso',
          created_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
          read_at: new Date(Date.now() - 3_600_000).toISOString(),
        }),
      ],
      1,
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Primeiro aviso');

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /carregar mais avisos/i }));

    expect(await screen.findByText('Segundo aviso')).toBeInTheDocument();
    expect(screen.getByText('Primeiro aviso')).toBeInTheDocument();
    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).searchParams.get('cursor') === 'cursor-2',
    );
    expect(chamada).toBeDefined();
  });

  it('descarta a página seguinte pedida por uma consulta antiga', async () => {
    const adiadas: Array<(resposta: Response) => void> = [];
    let consultas = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          if (url.searchParams.get('cursor') !== null) {
            return new Promise<Response>((responder) => {
              adiadas.push(responder);
            });
          }

          consultas += 1;
          const corpo =
            consultas === 1
              ? paginaDaApi(
                  [aviso({ id: 'a', title: 'Aviso inicial' })],
                  1,
                  'cursor-2',
                )
              : paginaDaApi(
                  [
                    aviso({
                      id: 'novo',
                      title: 'Aviso recarregado',
                      created_at: instanteEmSaoPaulo(0, 13),
                    }),
                  ],
                  1,
                );
          return Promise.resolve(
            new Response(JSON.stringify(corpo), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }

        throw new Error(
          `chamada inesperada no cursor: ${metodo} ${url.pathname}`,
        );
      }),
    );

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );
    await screen.findByText('Aviso inicial');

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /carregar mais avisos/i }));
    await waitFor(() => expect(adiadas).toHaveLength(1));

    // A primeira página é relida e substitui a geração que pediu o cursor.
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText('Aviso recarregado')).toBeInTheDocument();

    await act(async () => {
      adiadas[0](
        new Response(
          JSON.stringify(
            paginaDaApi([aviso({ id: 'b', title: 'Página antiga' })], 2),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });

    // O cursor pertencia à lista anterior; anexá-lo misturaria páginas de
    // gerações diferentes e reescreveria a contagem já atualizada.
    await waitFor(() => {
      expect(screen.queryByText('Página antiga')).toBeNull();
    });
    expect(container.querySelector('[data-aviso="b"]')).toBeNull();
    expect(screen.getByText('Aviso recarregado')).toBeInTheDocument();
    expect(screen.getByText('1 aviso não lido.')).toBeInTheDocument();
  });

  it('falha de consulta é distinguível do vazio e permite tentar de novo', async () => {
    cenario.status = 500;
    render(<PaginaNotificacoes contexto="atleta" />);

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar as notificações',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Nenhuma notificação por aqui'),
    ).toBeNull();

    cenario.status = 200;
    cenario.resposta = paginaDaApi([], 0);
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /tentar novamente/i }));

    expect(
      await screen.findByRole('heading', {
        name: 'Nenhuma notificação por aqui',
      }),
    ).toBeInTheDocument();
  });

  it('relê a caixa ao voltar para a aba', async () => {
    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByRole('heading', {
      name: 'Nenhuma notificação por aqui',
    });

    cenario.resposta = paginaDaApi(
      [aviso({ id: 'a', title: 'Aviso ao voltar' })],
      1,
    );
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(await screen.findByText('Aviso ao voltar')).toBeInTheDocument();
    const consultas = cenario.chamadas.filter(
      (chamada) =>
        urlDaChamada(chamada).pathname === '/api/notificacoes' &&
        (chamada.init?.method ?? 'GET').toUpperCase() === 'GET',
    );
    expect(consultas.length).toBeGreaterThanOrEqual(2);
  });

  it('resposta malformada também é erro, não caixa vazia', async () => {
    cenario.resposta = {
      notifications: [],
      next_cursor: null,
      latest_id: null,
      unread_count: '0',
    };
    render(<PaginaNotificacoes contexto="atleta" />);

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar as notificações',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Nenhuma notificação por aqui'),
    ).toBeNull();
  });

  it('sessão recusada volta ao login sem renderizar avisos', async () => {
    cenario.status = 401;
    render(<PaginaNotificacoes contexto="atleta" />);

    await waitFor(() => {
      expect(cenario.substituidoPor).toBe('/login');
    });
    expect(screen.queryByText('Nenhuma notificação por aqui')).toBeNull();
  });

  it('papel sem acesso apresenta o bloqueio sem a caixa', async () => {
    cenario.status = 403;
    render(<PaginaNotificacoes contexto="admin" />);

    expect(
      await screen.findByRole('heading', {
        name: 'Acesso restrito às notificações',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Nenhuma notificação por aqui'),
    ).toBeNull();
  });

  it('cada contexto volta para a própria área', async () => {
    const atleta = render(<PaginaNotificacoes contexto="atleta" />);
    expect(
      await screen.findByRole('heading', {
        name: 'Nenhuma notificação por aqui',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /marcar lidas/i }),
    ).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Voltar para Início' }),
    ).toHaveAttribute('href', '/inicio');
    atleta.unmount();

    render(<PaginaNotificacoes contexto="admin" />);
    expect(
      await screen.findByRole('heading', {
        name: 'Nenhuma notificação por aqui',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /marcar lidas/i }),
    ).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Voltar para Painel' }),
    ).toHaveAttribute('href', '/admin');
  });

  it('destino com caractere de controle não vira link', async () => {
    cenario.resposta = paginaDaApi(
      [
        aviso({
          id: 'x',
          title: 'Destino malformado',
          destination: '/\t/fora.invalid/aviso',
        }),
      ],
      1,
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Destino malformado');

    expect(
      screen.queryByRole('link', { name: /Destino malformado/ }),
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: /Destino malformado/ }),
    ).toBeInTheDocument();
  });

  it('bloqueia cliques e Enter repetidos ou em outro aviso durante a leitura', async () => {
    cenario.resposta = paginaDaApi(
      [
        aviso({
          id: 'a',
          title: 'Primeiro destino',
          destination: '/inicio',
        }),
        aviso({
          id: 'b',
          title: 'Segundo destino',
          destination: '/clube',
        }),
      ],
      2,
    );

    const leituras: Array<{
      id: string;
      responder: (resposta: Response) => void;
    }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          return Promise.resolve(
            new Response(JSON.stringify(cenario.resposta), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (
          url.pathname.startsWith('/api/notificacoes/') &&
          metodo === 'PATCH'
        ) {
          const id = url.pathname.split('/')[3] ?? '';
          return new Promise<Response>((responder) => {
            leituras.push({ id, responder });
          });
        }

        throw new Error(
          `chamada inesperada durante a leitura: ${metodo} ${url.pathname}`,
        );
      }),
    );

    const usuario = userEvent.setup();
    render(<PaginaNotificacoes contexto="atleta" />);
    const primeiro = await screen.findByRole('link', {
      name: /Primeiro destino/,
    });
    const segundo = screen.getByRole('link', {
      name: /Segundo destino/,
    });

    await usuario.click(primeiro);
    await waitFor(() => expect(leituras).toHaveLength(1));
    expect(leituras[0].id).toBe('a');

    // O PATCH de "a" ainda está pendente: repetir a ativação no mesmo link,
    // acionar por Enter ou tentar outro aviso não pode navegar nem duplicar.
    await usuario.click(primeiro);
    primeiro.focus();
    await usuario.keyboard('{Enter}');
    segundo.focus();
    await usuario.keyboard('{Enter}');
    await usuario.click(segundo);

    expect(leituras).toHaveLength(1);
    expect(cenario.empurradoPara).toBeUndefined();

    await act(async () => {
      leituras[0].responder(
        new Response(JSON.stringify({ unread_count: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await waitFor(() => expect(cenario.empurradoPara).toBe('/inicio'));
    expect(leituras).toHaveLength(1);
  });

  it('não duplica a página seguinte em cliques repetidos antes da resposta', async () => {
    const paginas: Array<{
      cursor: string;
      responder: (resposta: Response) => void;
    }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          const cursor = url.searchParams.get('cursor');
          if (cursor === null) {
            return Promise.resolve(
              new Response(
                JSON.stringify(
                  paginaDaApi(
                    [aviso({ id: 'a', title: 'Primeiro aviso' })],
                    1,
                    'cursor-2',
                  ),
                ),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
          return new Promise<Response>((responder) => {
            paginas.push({ cursor, responder });
          });
        }

        throw new Error(
          `chamada inesperada na paginação: ${metodo} ${url.pathname}`,
        );
      }),
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Primeiro aviso');

    const botao = screen.getByRole('button', {
      name: /carregar mais avisos/i,
    });
    await act(async () => {
      botao.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      botao.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // A trava é síncrona, então os dois eventos do mesmo ciclo não abrem duas
    // requisições para o mesmo cursor.
    expect(paginas).toHaveLength(1);
    expect(paginas[0].cursor).toBe('cursor-2');

    await act(async () => {
      paginas[0].responder(
        new Response(
          JSON.stringify(
            paginaDaApi(
              [aviso({ id: 'b', title: 'Segundo aviso' })],
              1,
            ),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });

    expect(await screen.findByText('Segundo aviso')).toBeInTheDocument();
    expect(screen.getByText('Primeiro aviso')).toBeInTheDocument();
  });

  it('invalida a paginação antiga na releitura e preserva a requisição nova', async () => {
    let consultasIniciais = 0;
    const pedidos: Array<{
      cursor: string | null;
      responder: (resposta: Response) => void;
    }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          const cursor = url.searchParams.get('cursor');
          if (cursor === null) {
            consultasIniciais += 1;
            if (consultasIniciais === 1) {
              return Promise.resolve(
                new Response(
                  JSON.stringify(
                    paginaDaApi(
                      [aviso({ id: 'a', title: 'Aviso inicial' })],
                      1,
                      'cursor-2',
                    ),
                  ),
                  {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                  },
                ),
              );
            }
          }
          return new Promise<Response>((responder) => {
            pedidos.push({ cursor, responder });
          });
        }

        throw new Error(
          `chamada inesperada na releitura: ${metodo} ${url.pathname}`,
        );
      }),
    );

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );
    await screen.findByText('Aviso inicial');

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /carregar mais avisos/i }));
    await waitFor(() => expect(pedidos).toHaveLength(1));
    expect(pedidos[0].cursor).toBe('cursor-2');

    // A releitura da primeira página começa com a página antiga ainda em voo.
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(pedidos).toHaveLength(2));
    expect(pedidos[1].cursor).toBeNull();

    await act(async () => {
      pedidos[1].responder(
        new Response(
          JSON.stringify(
            paginaDaApi(
              [
                aviso({
                  id: 'novo',
                  title: 'Aviso recarregado',
                  created_at: instanteEmSaoPaulo(0, 13),
                }),
              ],
              1,
              'cursor-3',
            ),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });
    expect(await screen.findByText('Aviso recarregado')).toBeInTheDocument();

    // A releitura liberou a paginação anterior: a lista nova já aceita pedir a
    // próxima página, agora com o cursor novo.
    expect(
      screen.getByRole('button', { name: /carregar mais avisos/i }),
    ).not.toHaveAttribute('aria-busy');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /carregar mais avisos/i }));
    await waitFor(() => expect(pedidos).toHaveLength(3));
    expect(pedidos[2].cursor).toBe('cursor-3');

    // A resposta e o finally da página antiga não podem anexar conteúdo,
    // reescrever a contagem nem desligar o carregamento da requisição nova.
    await act(async () => {
      pedidos[0].responder(
        new Response(
          JSON.stringify(
            paginaDaApi(
              [aviso({ id: 'antigo', title: 'Página antiga' })],
              5,
            ),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });

    expect(screen.queryByText('Página antiga')).toBeNull();
    expect(container.querySelector('[data-aviso="antigo"]')).toBeNull();
    expect(screen.getByText('1 aviso não lido.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /carregar mais avisos/i }),
    ).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('alert')).toBeNull();

    await act(async () => {
      pedidos[2].responder(
        new Response(
          JSON.stringify(
            paginaDaApi(
              [aviso({ id: 'seguinte', title: 'Página nova' })],
              2,
            ),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });

    expect(await screen.findByText('Página nova')).toBeInTheDocument();
    expect(screen.queryByText('Página antiga')).toBeNull();
    expect(screen.getByText('2 avisos não lidos.')).toBeInTheDocument();
  });

  it('bloqueia carregar mais durante a releitura e não alerta sem cursor novo', async () => {
    const pedidos: Array<{
      cursor: string | null;
      responder: (resposta: Response) => void;
    }> = [];
    let primeiras = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname !== '/api/notificacoes' || metodo !== 'GET') {
          throw new Error(
            `chamada inesperada na releitura: ${metodo} ${url.pathname}`,
          );
        }

        const cursor = url.searchParams.get('cursor');
        if (cursor === null) {
          primeiras += 1;
          if (primeiras === 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify(
                  paginaDaApi(
                    [aviso({ id: 'a', title: 'Aviso inicial' })],
                    1,
                    'c1',
                  ),
                ),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
        }

        return new Promise<Response>((responder) => {
          pedidos.push({ cursor, responder });
        });
      }),
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Aviso inicial');

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(pedidos).toHaveLength(1));
    expect(pedidos[0].cursor).toBeNull();

    // A lista antiga continua visível, mas paginar enquanto a primeira página
    // está em voo poderia enviar o cursor c1 junto da geração nova.
    expect(screen.getByText('Aviso inicial')).toBeInTheDocument();
    const botao = screen.getByRole('button', {
      name: /carregar mais avisos/i,
    });
    expect(botao).toBeDisabled();
    expect(botao).toHaveAttribute('aria-busy', 'true');
    await userEvent.setup().click(botao);
    expect(pedidos).toHaveLength(1);

    await act(async () => {
      pedidos[0].responder(
        new Response(
          JSON.stringify(
            paginaDaApi(
              [aviso({ id: 'novo', title: 'Aviso recarregado' })],
              1,
            ),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });

    expect(await screen.findByText('Aviso recarregado')).toBeInTheDocument();
    expect(screen.queryByText('Aviso inicial')).toBeNull();
    // Sem cursor na primeira página nova não há página seguinte nem erro de
    // paginação pendente da lista anterior.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /carregar mais avisos/i }),
    ).toBeNull();
    expect(pedidos).toHaveLength(1);
  });

  it('usa só o cursor da primeira página nova depois da releitura', async () => {
    const pedidos: Array<{
      cursor: string | null;
      responder: (resposta: Response) => void;
    }> = [];
    let primeiras = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname !== '/api/notificacoes' || metodo !== 'GET') {
          throw new Error(
            `chamada inesperada na releitura: ${metodo} ${url.pathname}`,
          );
        }

        const cursor = url.searchParams.get('cursor');
        if (cursor === null) {
          primeiras += 1;
          if (primeiras === 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify(
                  paginaDaApi(
                    [aviso({ id: 'a', title: 'Aviso inicial' })],
                    1,
                    'c1',
                  ),
                ),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
        }

        return new Promise<Response>((responder) => {
          pedidos.push({ cursor, responder });
        });
      }),
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Aviso inicial');

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(pedidos).toHaveLength(1));
    expect(pedidos[0].cursor).toBeNull();

    const durante = screen.getByRole('button', {
      name: /carregar mais avisos/i,
    });
    await userEvent.setup().click(durante);
    expect(pedidos).toHaveLength(1);

    await act(async () => {
      pedidos[0].responder(
        new Response(
          JSON.stringify(
            paginaDaApi(
              [aviso({ id: 'novo', title: 'Aviso recarregado' })],
              1,
              'c2',
            ),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });
    expect(await screen.findByText('Aviso recarregado')).toBeInTheDocument();

    const botao = screen.getByRole('button', {
      name: /carregar mais avisos/i,
    });
    await waitFor(() => expect(botao).not.toBeDisabled());
    expect(botao).not.toHaveAttribute('aria-busy');

    await userEvent.setup().click(botao);
    await waitFor(() => expect(pedidos).toHaveLength(2));
    // O cursor c1 pertencia à lista substituída e não pode ser reaproveitado.
    expect(pedidos[1].cursor).toBe('c2');
    expect(pedidos.some((pedido) => pedido.cursor === 'c1')).toBe(false);

    await act(async () => {
      pedidos[1].responder(
        new Response(
          JSON.stringify(
            paginaDaApi([aviso({ id: 'b', title: 'Segundo aviso' })], 1),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });

    expect(await screen.findByText('Segundo aviso')).toBeInTheDocument();
    expect(screen.getByText('Aviso recarregado')).toBeInTheDocument();
  });

  it('retoma carregar mais depois de uma releitura que falha', async () => {
    const pedidos: Array<{
      cursor: string | null;
      responder: (resposta: Response) => void;
    }> = [];
    let primeiras = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname !== '/api/notificacoes' || metodo !== 'GET') {
          throw new Error(
            `chamada inesperada na releitura: ${metodo} ${url.pathname}`,
          );
        }

        const cursor = url.searchParams.get('cursor');
        if (cursor === null) {
          primeiras += 1;
          if (primeiras === 1) {
            return Promise.resolve(
              new Response(
                JSON.stringify(
                  paginaDaApi(
                    [aviso({ id: 'a', title: 'Aviso inicial' })],
                    1,
                    'c1',
                  ),
                ),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            );
          }
        }

        return new Promise<Response>((responder) => {
          pedidos.push({ cursor, responder });
        });
      }),
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Aviso inicial');

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(pedidos).toHaveLength(1));

    await act(async () => {
      pedidos[0].responder(new Response(null, { status: 500 }));
    });

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar as notificações',
      }),
    ).toBeInTheDocument();

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /tentar novamente/i }));
    await waitFor(() => expect(pedidos).toHaveLength(2));
    expect(pedidos[1].cursor).toBeNull();

    await act(async () => {
      pedidos[1].responder(
        new Response(
          JSON.stringify(
            paginaDaApi(
              [aviso({ id: 'novo', title: 'Aviso recarregado' })],
              1,
              'c2',
            ),
          ),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });
    expect(await screen.findByText('Aviso recarregado')).toBeInTheDocument();

    // A falha da releitura não pode deixar a paginação travada para sempre.
    const botao = screen.getByRole('button', {
      name: /carregar mais avisos/i,
    });
    await waitFor(() => expect(botao).not.toBeDisabled());
    await userEvent.setup().click(botao);
    await waitFor(() => expect(pedidos).toHaveLength(3));
    expect(pedidos[2].cursor).toBe('c2');
  });

  it('devolve o foco ao aviso sem destino depois da leitura individual', async () => {
    cenario.resposta = paginaDaApi(
      [aviso({ id: 'b', title: 'Aviso sem destino' })],
      1,
    );

    const leituras: Array<(resposta: Response) => void> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          return Promise.resolve(
            new Response(JSON.stringify(cenario.resposta), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (
          url.pathname === '/api/notificacoes/b/ler' &&
          metodo === 'PATCH'
        ) {
          return new Promise<Response>((responder) => {
            leituras.push(responder);
          });
        }

        throw new Error(
          `chamada inesperada no foco individual: ${metodo} ${url.pathname}`,
        );
      }),
    );

    const { container } = render(
      <PaginaNotificacoes contexto="atleta" />,
    );
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: /Aviso sem destino/ }));
    await waitFor(() => expect(leituras).toHaveLength(1));

    await act(async () => {
      leituras[0](
        new Response(JSON.stringify({ unread_count: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const linha = container.querySelector('[data-aviso="b"]');
    await waitFor(() => expect(linha).toHaveAttribute('data-lido', 'true'));
    expect(linha).toHaveFocus();
  });

  it('não rouba o foco individual quando ele já mudou', async () => {
    cenario.resposta = paginaDaApi(
      [aviso({ id: 'b', title: 'Aviso sem destino' })],
      1,
    );

    const leituras: Array<(resposta: Response) => void> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          return Promise.resolve(
            new Response(JSON.stringify(cenario.resposta), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (
          url.pathname === '/api/notificacoes/b/ler' &&
          metodo === 'PATCH'
        ) {
          return new Promise<Response>((responder) => {
            leituras.push(responder);
          });
        }

        throw new Error(
          `chamada inesperada no foco individual: ${metodo} ${url.pathname}`,
        );
      }),
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: /Aviso sem destino/ }));
    await waitFor(() => expect(leituras).toHaveLength(1));

    const voltar = screen.getByRole('link', { name: 'Voltar para Início' });
    voltar.focus();
    expect(voltar).toHaveFocus();

    await act(async () => {
      leituras[0](
        new Response(JSON.stringify({ unread_count: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    await waitFor(() => {
      expect(
        document.querySelector('[data-aviso="b"]'),
      ).toHaveAttribute('data-lido', 'true');
    });
    expect(voltar).toHaveFocus();
  });

  it('mantém o foco em destino estável ao ocultar Marcar lidas', async () => {
    cenario.resposta = paginaDaApi(
      [aviso({ id: 'a', title: 'Treino hoje' })],
      1,
    );

    const leituras: Array<(resposta: Response) => void> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          return Promise.resolve(
            new Response(JSON.stringify(cenario.resposta), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (
          url.pathname === '/api/notificacoes/ler-ate' &&
          metodo === 'PATCH'
        ) {
          return new Promise<Response>((responder) => {
            leituras.push(responder);
          });
        }

        throw new Error(
          `chamada inesperada no foco do lote: ${metodo} ${url.pathname}`,
        );
      }),
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Treino hoje');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /marcar lidas/i }));
    await waitFor(() => expect(leituras).toHaveLength(1));

    await act(async () => {
      leituras[0](
        new Response(JSON.stringify({ unread_count: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    const status = await screen.findByText('Tudo lido por aqui.');
    await waitFor(() => expect(status).toHaveFocus());
    expect(
      screen.queryByRole('button', { name: /marcar lidas/i }),
    ).toBeNull();
  });

  it('não rouba o foco do lote quando ele já mudou', async () => {
    cenario.resposta = paginaDaApi(
      [aviso({ id: 'a', title: 'Treino hoje' })],
      1,
    );

    const leituras: Array<(resposta: Response) => void> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = urlDaChamada({ url: String(entrada), init });
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          return Promise.resolve(
            new Response(JSON.stringify(cenario.resposta), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (
          url.pathname === '/api/notificacoes/ler-ate' &&
          metodo === 'PATCH'
        ) {
          return new Promise<Response>((responder) => {
            leituras.push(responder);
          });
        }

        throw new Error(
          `chamada inesperada no foco do lote: ${metodo} ${url.pathname}`,
        );
      }),
    );

    render(<PaginaNotificacoes contexto="atleta" />);
    await screen.findByText('Treino hoje');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /marcar lidas/i }));
    await waitFor(() => expect(leituras).toHaveLength(1));

    const voltar = screen.getByRole('link', { name: 'Voltar para Início' });
    voltar.focus();
    expect(voltar).toHaveFocus();

    await act(async () => {
      leituras[0](
        new Response(JSON.stringify({ unread_count: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    expect(await screen.findByText('Tudo lido por aqui.')).toBeInTheDocument();
    expect(voltar).toHaveFocus();
  });
});

describe('A21 · destinos de treino e aprovação', () => {
  it('aponta o lembrete para a sessão e a aprovação para a Home', async () => {
    const treino = '11111111-1111-4111-8111-111111111111';
    cenario.resposta = paginaDaApi(
      [
        aviso({
          id: 'treino-24h',
          type: 'training_reminder_24h',
          title: 'Treino em 24 horas',
          body: 'Confirme sua presença.',
          destination: `/treino?treino=${treino}`,
        }),
        aviso({
          id: 'treino-5h',
          type: 'training_reminder_5h',
          title: 'Treino em 5 horas',
          body: 'A janela de resposta está aberta.',
          destination: `/treino?treino=${treino}`,
        }),
        aviso({
          id: 'aprovacao',
          type: 'registration_approved',
          title: 'Cadastro aprovado',
          body: 'Sua conta está ativa.',
          destination: '/inicio',
        }),
      ],
      3,
    );

    render(<PaginaNotificacoes contexto="atleta" />);

    const lembrete24 = await screen.findByRole('link', {
      name: /Treino em 24 horas/,
    });
    const lembrete5 = screen.getByRole('link', { name: /Treino em 5 horas/ });
    const aprovacao = screen.getByRole('link', { name: /Cadastro aprovado/ });

    expect(lembrete24).toHaveAttribute('href', `/treino?treino=${treino}`);
    expect(lembrete5).toHaveAttribute('href', `/treino?treino=${treino}`);
    expect(aprovacao).toHaveAttribute('href', '/inicio');

    // Abrir o lembrete confirma a leitura e navega para a sessão referenciada,
    // com o mesmo ID que veio no destino da API.
    await userEvent.setup().click(lembrete24);
    await waitFor(() => {
      expect(
        cenario.chamadas.some(
          (chamada) =>
            urlDaChamada(chamada).pathname ===
              '/api/notificacoes/treino-24h/ler' &&
            (chamada.init?.method ?? '').toUpperCase() === 'PATCH',
        ),
      ).toBe(true);
    });
    await waitFor(() =>
      expect(cenario.empurradoPara).toBe(`/treino?treino=${treino}`),
    );
  });
});

describe('destino interno', () => {
  it('recusa destinos que a normalização do navegador tornaria externos', () => {
    expect(destinoInterno('/inicio')).toBe('/inicio');
    expect(destinoInterno('/clube?aba=1#topo')).toBe(
      '/clube?aba=1#topo',
    );

    for (const valor of [
      null,
      '',
      'inicio',
      ' /inicio',
      'https://fora.invalid/aviso',
      '//fora.invalid/aviso',
      '/\\fora.invalid/aviso',
      '/..//fora.invalid/aviso',
      '/%2e%2e//fora.invalid/aviso',
      '/a/%2e%2e//fora.invalid/aviso',
      '/\t/fora.invalid/aviso',
      '/\n/fora.invalid/aviso',
      '/\r/fora.invalid/aviso',
      '/\u0000/fora.invalid/aviso',
      '/%2f%2ffora.invalid/aviso',
      '/%5cfora.invalid/aviso',
    ]) {
      expect(destinoInterno(valor)).toBeNull();
    }
  });
});
