import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Testes do destino administrativo e da proteção do painel (spec
// painel-administrativo → "Painel e seletor fixo de categoria"; design D1;
// tasks 1.3/1.4). O contrato esperado é:
//
//   - o admin ativo tem B01 (/admin) como destino principal, tanto na entrada
//     A01 quanto no login local A02, no mesmo fluxo usado pelo retorno do
//     Google: o callback devolve a conta vinculada para / (A01) e a entrada
//     resolve o destino pelo estado da sessão;
//   - o atleta ativo continua indo a /inicio, o atleta pendente a A06
//     (/cadastro/em-analise) e o coach a A01 (/), preservando a Change 2;
//   - web/lib/guarda-atleta.ts decide o mesmo destino do admin para as rotas
//     de atleta, e só devolve `null` (segue para a página) ao atleta ativo;
//   - todo destino devolvido é um caminho interno conhecido, nunca uma URL
//     externa ou um valor vindo da consulta;
//   - o grupo administrativo (web/app/admin/layout.tsx) protege B01, B02
//     (/admin/cadastros) e /admin/notificacoes: sem sessão o visitante vai ao
//     login e quem não é admin ativo volta a A01;
//   - as contas, sessões e respostas abaixo são sintéticas e a API não é
//     chamada de verdade.

type Papel = 'athlete' | 'coach' | 'admin';
type StatusDaConta = 'pending_approval' | 'active' | 'rejected';

type EstadoDaSessao = {
  user_id: string;
  role: Papel;
  status: StatusDaConta;
};

type Chamada = { url: string; init?: RequestInit };

const ADMIN_ATIVO: EstadoDaSessao = {
  user_id: '33333333-3333-3333-3333-333333333333',
  role: 'admin',
  status: 'active',
};

const ATLETA_ATIVO: EstadoDaSessao = {
  user_id: '11111111-1111-1111-1111-111111111111',
  role: 'athlete',
  status: 'active',
};

const ATLETA_PENDENTE: EstadoDaSessao = {
  user_id: '22222222-2222-2222-2222-222222222222',
  role: 'athlete',
  status: 'pending_approval',
};

const COACH_ATIVO: EstadoDaSessao = {
  user_id: '44444444-4444-4444-4444-444444444444',
  role: 'coach',
  status: 'active',
};

// Caminhos internos permitidos para uma sessão recém-autenticada (login local
// e retorno do Google). /admin é B01; /admin/cadastros continua acessível por
// atalho ou endereço direto, mas não é o destino automático do admin.
const DESTINOS_PERMITIDOS = new Set([
  '/inicio',
  '/cadastro/em-analise',
  '/admin',
  '/',
]);

const cenario = vi.hoisted(() => ({
  cookies: {} as Record<string, string>,
  destino: undefined as string | undefined,
  substituir: vi.fn(),
  parametros: new URLSearchParams(),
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
  redirect: (destino: string) => {
    cenario.destino = destino;
    throw new Error(`REDIRECIONAR:${destino}`);
  },
  useRouter: () => ({
    push: vi.fn(),
    replace: cenario.substituir,
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/login',
  useSearchParams: () => cenario.parametros,
}));

type DestinoPosAutenticacao = (
  estado: Pick<EstadoDaSessao, 'role' | 'status'> | null,
) => string | null;

type DestinoPeloEstado = (estado: EstadoDaSessao | null) => string | null;

const apiUrlOriginal = process.env.API_URL;

let PaginaInicial: () => ReactNode | Promise<ReactNode>;
let PaginaLogin: () => ReactNode;
let LayoutAdministrativo: (props: { children: ReactNode }) => Promise<ReactNode>;
let destinoPosAutenticacao: DestinoPosAutenticacao;
let destinoPeloEstado: DestinoPeloEstado;

beforeAll(async () => {
  process.env.API_URL = 'http://api.interno.invalid:8080';
  vi.resetModules();
  PaginaInicial = (await import('../app/page')).default;
  PaginaLogin = (await import('../app/login/page')).default;
  LayoutAdministrativo = (await import('../app/admin/layout')).default;
  ({ destinoPosAutenticacao } = await import('../lib/sessao-api'));
  ({ destinoPeloEstado } = await import('../lib/guarda-atleta'));
});

afterAll(() => {
  if (apiUrlOriginal === undefined) {
    delete process.env.API_URL;
  } else {
    process.env.API_URL = apiUrlOriginal;
  }
});

beforeEach(() => {
  cenario.cookies = {};
  cenario.destino = undefined;
  cenario.parametros = new URLSearchParams();
  cenario.chamadas.length = 0;
  cenario.substituir.mockReset();
  // Sem cookie, a API não tem sessão para confirmar; uma consulta
  // desnecessária recebe 401 e não muda o destino do visitante.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 401 })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function responderSessao(status: number, estado?: EstadoDaSessao) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      return new Response(estado === undefined ? null : JSON.stringify(estado), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

function responderLogin(estado: EstadoDaSessao | null, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      return new Response(estado === null ? null : JSON.stringify(estado), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

type ResultadoDaEntrada =
  | { tipo: 'tela'; elemento: ReactElement }
  | { tipo: 'redirecionamento'; destino: string };

async function abrirEntrada(): Promise<ResultadoDaEntrada> {
  cenario.destino = undefined;
  try {
    return { tipo: 'tela', elemento: (await PaginaInicial()) as ReactElement };
  } catch (erro) {
    if (cenario.destino !== undefined) {
      return { tipo: 'redirecionamento', destino: cenario.destino };
    }
    throw erro;
  }
}

async function entrar(identificador = 'conta@siena.invalid') {
  const usuario = userEvent.setup();
  await usuario.type(screen.getByLabelText('E-mail ou telefone'), identificador);
  await usuario.type(screen.getByLabelText('Senha'), 'Siena@2026');
  await usuario.click(screen.getByRole('button', { name: 'Entrar' }));
}

async function executarLayout(): Promise<{ html?: string; destino?: string }> {
  cenario.destino = undefined;
  try {
    const html = renderToStaticMarkup(
      (await LayoutAdministrativo({
        children: <p>painel B01 e fila B02</p>,
      })) as ReactNode,
    );
    return { html };
  } catch {
    return { destino: cenario.destino };
  }
}

describe('Destinos permitidos da sessão', () => {
  it.each([
    { caso: 'admin ativo', estado: ADMIN_ATIVO, esperado: '/admin' },
    { caso: 'atleta ativo', estado: ATLETA_ATIVO, esperado: '/inicio' },
    {
      caso: 'atleta pendente',
      estado: ATLETA_PENDENTE,
      esperado: '/cadastro/em-analise',
    },
    { caso: 'coach ativo', estado: COACH_ATIVO, esperado: '/' },
    {
      caso: 'admin pendente',
      estado: { ...ADMIN_ATIVO, status: 'pending_approval' as const },
      esperado: null,
    },
    { caso: 'sem sessão', estado: null, esperado: null },
  ])('$caso vai para $esperado', ({ estado, esperado }) => {
    const destino = destinoPosAutenticacao(estado);

    expect(destino).toBe(esperado);
    if (destino !== null) {
      expect(destino.startsWith('/')).toBe(true);
      expect(destino.startsWith('//')).toBe(false);
      expect(
        DESTINOS_PERMITIDOS.has(destino),
        `destino fora da lista permitida: ${destino}`,
      ).toBe(true);
    }
  });

  it('a guarda do atleta decide os mesmos destinos da sessão', () => {
    expect(destinoPeloEstado(ADMIN_ATIVO)).toBe('/admin');
    expect(destinoPeloEstado(ATLETA_ATIVO)).toBeNull();
    expect(destinoPeloEstado(ATLETA_PENDENTE)).toBe('/cadastro/em-analise');
    expect(destinoPeloEstado(COACH_ATIVO)).toBe('/');
  });
});

describe('A01 · retorno do Google e da sessão', () => {
  // O callback do Google devolve a conta vinculada para / (A01), que decide o
  // destino pelo estado confirmado pela API. O admin ativo precisa chegar a B01.
  it('admin ativo é encaminhado a B01 (/admin)', async () => {
    cenario.cookies = { siena_sessao: 'token-sintetico' };
    responderSessao(200, ADMIN_ATIVO);

    const resultado = await abrirEntrada();

    expect(resultado).toEqual({ tipo: 'redirecionamento', destino: '/admin' });
    expect(cenario.chamadas).toHaveLength(1);
    expect(cenario.chamadas[0].init?.cache).toBe('no-store');
  });

  it('atleta ativo é encaminhado a /inicio', async () => {
    cenario.cookies = { siena_sessao: 'token-sintetico' };
    responderSessao(200, ATLETA_ATIVO);

    const resultado = await abrirEntrada();

    expect(resultado).toEqual({ tipo: 'redirecionamento', destino: '/inicio' });
  });

  it('atleta pendente é encaminhado a A06', async () => {
    cenario.cookies = { siena_sessao: 'token-sintetico' };
    responderSessao(200, ATLETA_PENDENTE);

    const resultado = await abrirEntrada();

    expect(resultado).toEqual({
      tipo: 'redirecionamento',
      destino: '/cadastro/em-analise',
    });
  });

  it('coach ativo permanece em A01 com a saída da conta', async () => {
    cenario.cookies = { siena_sessao: 'token-sintetico' };
    responderSessao(200, COACH_ATIVO);

    const resultado = await abrirEntrada();
    if (resultado.tipo !== 'tela') {
      throw new Error(`a entrada redirecionou para ${resultado.destino}`);
    }
    render(resultado.elemento);

    expect(
      screen.getByRole('button', { name: 'Sair da conta' }),
    ).toBeInTheDocument();
  });

  it('visitante sem sessão vê A01', async () => {
    const resultado = await abrirEntrada();
    if (resultado.tipo !== 'tela') {
      throw new Error(`a entrada redirecionou para ${resultado.destino}`);
    }
    render(resultado.elemento);

    expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute(
      'href',
      '/login',
    );
  });
});

describe('A02 · login leva o admin a B01', () => {
  it('admin ativo entra e navega para /admin', async () => {
    responderLogin(ADMIN_ATIVO);

    render(<PaginaLogin />);
    await entrar();

    await waitFor(() => expect(cenario.substituir).toHaveBeenCalledWith('/admin'));
  });

  it('atleta ativo entra e navega para /inicio', async () => {
    responderLogin(ATLETA_ATIVO);

    render(<PaginaLogin />);
    await entrar();

    await waitFor(() =>
      expect(cenario.substituir).toHaveBeenCalledWith('/inicio'),
    );
  });

  it('atleta pendente entra e navega para A06', async () => {
    responderLogin(ATLETA_PENDENTE);

    render(<PaginaLogin />);
    await entrar();

    await waitFor(() =>
      expect(cenario.substituir).toHaveBeenCalledWith('/cadastro/em-analise'),
    );
  });

  it('coach ativo entra e volta a A01', async () => {
    responderLogin(COACH_ATIVO);

    render(<PaginaLogin />);
    await entrar();

    await waitFor(() => expect(cenario.substituir).toHaveBeenCalledWith('/'));
  });

  it('não segue destino externo informado na consulta', async () => {
    // O retorno do Google chega como /login?erro=google e não define o destino
    // da conta; um parâmetro forjado não pode transformar A02 em open redirect.
    cenario.parametros = new URLSearchParams({
      erro: 'google',
      destino: 'https://exemplo.invalid/painel',
    });
    responderLogin(ADMIN_ATIVO);

    render(<PaginaLogin />);
    await entrar();

    await waitFor(() => expect(cenario.substituir).toHaveBeenCalledWith('/admin'));
    expect(cenario.substituir).not.toHaveBeenCalledWith(
      'https://exemplo.invalid/painel',
    );
  });
});

describe('Proteção do grupo administrativo (B01 e B02)', () => {
  it('admin ativo abre o grupo administrativo', async () => {
    cenario.cookies = { siena_sessao: 'token-sintetico' };
    responderSessao(200, ADMIN_ATIVO);

    const { html, destino } = await executarLayout();

    expect(destino).toBeUndefined();
    expect(html).toContain('painel B01 e fila B02');
  });

  it.each([
    { caso: 'atleta ativo', estado: ATLETA_ATIVO },
    { caso: 'coach ativo', estado: COACH_ATIVO },
    {
      caso: 'admin pendente',
      estado: { ...ADMIN_ATIVO, status: 'pending_approval' as const },
    },
  ])('$caso não abre B01 nem B02', async ({ estado }) => {
    cenario.cookies = { siena_sessao: 'token-sintetico' };
    responderSessao(200, estado);

    const { html, destino } = await executarLayout();

    expect(html).toBeUndefined();
    expect(destino).toBe('/');
  });

  it('sem sessão manda o visitante ao login', async () => {
    const { html, destino } = await executarLayout();

    expect(html).toBeUndefined();
    expect(destino).toBe('/login');
    expect(cenario.chamadas).toHaveLength(0);
  });
});
