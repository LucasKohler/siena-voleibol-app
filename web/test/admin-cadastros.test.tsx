import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import LayoutAdmin from '../app/admin/layout';
import PaginaAdminCadastros from '../app/admin/cadastros/page';

// Testes da tela B02 (spec gestao-de-cadastros → "Fila administrativa B02";
// design D5/D7 e screens/b02-admin-cadastros/AdminCadastros.html) e do
// contrato esperado de 11.2 em web/app/admin/cadastros/page.tsx:
//
//   - a página exporta o componente cliente de B02, com "Cadastros" no topo, a
//     contagem "N aguardando aprovação" e um cartão por pendência com o nome do
//     atleta, a posição, a categoria declarada ("Declarou: ...") e as ações
//     "Alterar", "Recusar" e "Aprovar";
//   - a fila vem de GET /api/admin/cadastros?status=pending_approval, de mesma
//     origem e sem cache; sem pendências a tela diz que não há cadastro
//     aguardando aprovação;
//   - o coach não vê a fila: o grupo /admin redireciona ao entrar e a página
//     apresenta "acesso restrito à administração" quando a API recusa com 403,
//     sem dados de conta;
//   - sessão recusada (401) volta ao login sem renderizar a fila;
//   - "Sair da conta" encerra a sessão pela mesma origem e volta a A01, e a
//     barra inferior é irmã do main, não filha dele.
//
// A API não é chamada de verdade: as respostas abaixo são sintéticas, como o
// banco descartável dos testes de API.

type CadastroDaFila = {
  user_id: string;
  name: string;
  birth_date: string;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  category_id: string;
  category_name: string;
  status: string;
  revision: number;
  submitted_at: string;
};

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  cookies: {} as Record<string, string>,
  redirecionadoPara: undefined as string | undefined,
  substituidoPor: undefined as string | undefined,
  statusDaFila: 200,
  statusDaSessao: 200,
  statusDoLogout: 204,
  fila: {
    filter: 'pending_approval',
    total: 0,
    registrations: [] as unknown[],
  },
  sessao: undefined as unknown,
  chamadas: [] as Chamada[],
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (nome: string) =>
      cenario.cookies[nome] === undefined
        ? undefined
        : { name: nome, value: cenario.cookies[nome] },
    has: (nome: string) => cenario.cookies[nome] !== undefined,
    getAll: () =>
      Object.entries(cenario.cookies).map(([name, value]) => ({ name, value })),
    toString: () =>
      Object.entries(cenario.cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join('; '),
  }),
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
  usePathname: () => '/admin/cadastros',
  useSearchParams: () => new URLSearchParams(),
  redirect: (destino: string) => {
    cenario.redirecionadoPara = destino;
    throw new Error(`REDIRECIONAR:${destino}`);
  },
}));

const apiUrlOriginal = process.env.API_URL;

beforeAll(() => {
  process.env.API_URL = 'http://api.interno.invalid:8080';
});

afterAll(() => {
  if (apiUrlOriginal === undefined) {
    delete process.env.API_URL;
  } else {
    process.env.API_URL = apiUrlOriginal;
  }
});

function cadastro(sobrescritas: Partial<CadastroDaFila> = {}): CadastroDaFila {
  return {
    user_id: '5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11',
    name: 'Atleta Recém-Enviado',
    birth_date: '1999-08-22',
    primary_position: 'Levantador',
    secondary_position: 'Central',
    jersey_number: 7,
    category_id: 'fem_comp',
    category_name: 'Feminino Competição',
    status: 'pending_approval',
    revision: 1,
    submitted_at: '2026-12-07T10:00:00Z',
    ...sobrescritas,
  };
}

function responderFila(registros: CadastroDaFila[]) {
  cenario.fila = {
    filter: 'pending_approval',
    total: registros.length,
    registrations: registros,
  };
}

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

// orientouPara confere o destino do login tanto pelo redirecionamento do
// cliente quanto por um link renderizado na tela.
function orientouPara(destino: string): boolean {
  if (cenario.substituidoPor === destino) {
    return true;
  }
  return screen
    .queryAllByRole('link')
    .some((link) => link.getAttribute('href') === destino);
}

beforeEach(() => {
  cenario.cookies = {};
  cenario.redirecionadoPara = undefined;
  cenario.substituidoPor = undefined;
  cenario.statusDaFila = 200;
  cenario.statusDaSessao = 200;
  cenario.statusDoLogout = 204;
  cenario.sessao = undefined;
  cenario.chamadas.length = 0;
  responderFila([]);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/cadastros' && metodo === 'GET') {
        return new Response(
          cenario.statusDaFila === 200 ? JSON.stringify(cenario.fila) : null,
          {
            status: cenario.statusDaFila,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (url.pathname === '/api/auth/session' && metodo === 'GET') {
        return new Response(
          cenario.sessao === undefined ? null : JSON.stringify(cenario.sessao),
          {
            status: cenario.statusDaSessao,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: cenario.statusDoLogout });
      }
      throw new Error(`chamada inesperada em B02: ${metodo} ${url.pathname}`);
    }),
  );
});

async function executarLayout(): Promise<{ html?: string; destino?: string }> {
  cenario.redirecionadoPara = undefined;
  try {
    const html = renderToStaticMarkup(
      (await LayoutAdmin({
        children: <p>conteúdo administrativo</p>,
      })) as ReactNode,
    );
    return { html };
  } catch {
    return { destino: cenario.redirecionadoPara };
  }
}

describe('B02 · fila de cadastros', () => {
  it('mostra o cadastro recém-enviado com a categoria declarada', async () => {
    responderFila([cadastro()]);

    render(<PaginaAdminCadastros />);

    expect(
      await screen.findByRole('heading', { level: 1, name: /cadastros/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/1 aguardando aprovação/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Atleta Recém-Enviado'),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/levantador/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/feminino competição/i).length).toBeGreaterThan(0);

    // As ações de revisão acompanham cada pendência.
    expect(
      screen.getByRole('button', { name: /aprovar/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /recusar/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /alterar/i }),
    ).toBeInTheDocument();
  });

  it('pede à API só a pendência, de mesma origem e sem cache', async () => {
    responderFila([
      cadastro(),
      cadastro({
        user_id: 'a0c1d2e3-4567-4890-abcd-ef0123456789',
        name: 'Atleta Pendente Antigo',
        primary_position: 'Oposta',
        category_id: 'fem_base',
        category_name: 'Feminino Base',
      }),
    ]);

    render(<PaginaAdminCadastros />);

    expect(
      await screen.findByText(/2 aguardando aprovação/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Atleta Pendente Antigo')).toBeInTheDocument();

    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).pathname === '/api/admin/cadastros',
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('B02 não consultou a fila de cadastros');
    }

    const url = urlDaChamada(chamada);
    expect(url.searchParams.get('status')).toBe('pending_approval');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('sem pendências avisa que não há cadastro aguardando aprovação', async () => {
    render(<PaginaAdminCadastros />);

    expect(
      await screen.findByText(/nenhum cadastro aguardando aprovação/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /aprovar/i })).toBeNull();
  });

  it('resposta 403 da API bloqueia a fila sem dados de conta', async () => {
    cenario.statusDaFila = 403;
    responderFila([cadastro()]);

    render(<PaginaAdminCadastros />);

    expect(await screen.findByText(/acesso restrito/i)).toBeInTheDocument();
    expect(screen.queryByText('Atleta Recém-Enviado')).toBeNull();
    expect(screen.queryByRole('button', { name: /aprovar/i })).toBeNull();
  });

  it('sessão recusada volta ao login sem renderizar a fila', async () => {
    cenario.statusDaFila = 401;
    responderFila([cadastro()]);

    render(<PaginaAdminCadastros />);

    await waitFor(() => {
      expect(orientouPara('/login')).toBe(true);
    });
    expect(screen.queryByText('Atleta Recém-Enviado')).toBeNull();
  });

  it('oferece sair da conta pela mesma origem e volta a A01', async () => {
    render(<PaginaAdminCadastros />);
    await screen.findByText(/nenhum cadastro aguardando aprovação/i);

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Sair da conta' }));

    await waitFor(() => {
      const saida = cenario.chamadas.find(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/auth/logout' &&
          (chamada.init?.method ?? '').toUpperCase() === 'POST',
      );
      expect(saida).toBeDefined();
    });

    const saida = cenario.chamadas.find(
      (chamada) =>
        urlDaChamada(chamada).pathname === '/api/auth/logout' &&
        (chamada.init?.method ?? '').toUpperCase() === 'POST',
    );
    if (saida === undefined) {
      throw new Error('B02 não enviou a saída da conta');
    }
    expect(urlDaChamada(saida).origin).toBe(window.location.origin);
    await waitFor(() => expect(cenario.substituidoPor).toBe('/'));
  });

  it('não duplica a barra inferior, que pertence ao layout do grupo', async () => {
    render(<PaginaAdminCadastros />);
    await screen.findByText(/nenhum cadastro aguardando aprovação/i);

    // A partir da Change 3 a barra fica no layout administrativo, para também
    // acompanhar B01 e as telas auxiliares. B02 não renderiza outra.
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(
      screen.queryByRole('navigation', { name: 'Navegação principal' }),
    ).toBeNull();
  });
});

describe('B02 · acesso do admin e negação ao coach na página', () => {
  it('coach é barrado antes da página do grupo administrativo', async () => {
    cenario.cookies = { siena_sessao: 'token-do-coach' };
    cenario.sessao = {
      user_id: '22222222-2222-2222-2222-222222222222',
      role: 'coach',
      status: 'active',
    };

    const { html, destino } = await executarLayout();

    expect(html).toBeUndefined();
    expect(destino).toBe('/');
  });

  it('admin ativo chega à página de cadastros', async () => {
    cenario.cookies = { siena_sessao: 'token-do-admin' };
    cenario.sessao = {
      user_id: '44444444-4444-4444-4444-444444444444',
      role: 'admin',
      status: 'active',
    };

    const { html, destino } = await executarLayout();

    expect(destino).toBeUndefined();
    expect(html).toContain('conteúdo administrativo');

    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).pathname === '/api/auth/session',
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('a proteção do grupo não consultou a sessão');
    }
    expect(chamada.url).toBe('http://api.interno.invalid:8080/api/auth/session');
    expect(chamada.init?.cache).toBe('no-store');
  });
});
