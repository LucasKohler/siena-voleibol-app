import { render, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Testes de navegação da entrada A01 (spec onboarding-atleta → "Boas-vindas
// A01"; design D2/D7) e do contrato esperado de 8.2 na integração de sessão
// do web:
//
//   - web/app/page.tsx protege a entrada no servidor, antes de renderizar
//     A01: lê somente o cookie siena_sessao de next/headers e consulta
//     GET ${API_URL}/api/auth/session com cache: 'no-store', encaminhando só
//     esse cookie para a API;
//   - visitante (sem cookie) e sessão recusada pela API veem A01, sem
//     redirecionamento;
//   - atleta autenticado pendente é encaminhado a A06
//     (/cadastro/em-analise);
//   - atleta autenticado ativo é encaminhado a /inicio;
//   - falha da API de sessão não derruba a entrada: o visitante continua
//     podendo entrar ou criar conta.
//
// API_URL segue o destino interno de next.config.ts; as contas, sessões e
// falhas abaixo são sintéticas e a API não é chamada de verdade.

const cenario = vi.hoisted(() => ({
  cookies: {} as Record<string, string>,
  destino: undefined as string | undefined,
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
}));

type Papel = 'athlete' | 'coach' | 'admin';
type StatusDaConta = 'pending_approval' | 'active' | 'rejected';

type EstadoDaSessao = {
  user_id: string;
  role: Papel;
  status: StatusDaConta;
};

type Chamada = { url: string; init?: RequestInit };

const chamadas: Chamada[] = [];
const apiUrlOriginal = process.env.API_URL;

let PaginaInicial: () => ReactNode | Promise<ReactNode>;

beforeAll(async () => {
  process.env.API_URL = 'http://api.interno.invalid:8080';
  vi.resetModules();
  PaginaInicial = (await import('../app/page')).default;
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
  chamadas.length = 0;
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
      chamadas.push({ url: String(entrada), init });
      return new Response(estado === undefined ? null : JSON.stringify(estado), {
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

function esperarTela(resultado: ResultadoDaEntrada): ReactElement {
  if (resultado.tipo !== 'tela') {
    throw new Error(
      `a entrada redirecionou para ${resultado.destino} em vez de mostrar A01`,
    );
  }
  return resultado.elemento;
}

function esperarRedirecionamento(
  resultado: ResultadoDaEntrada,
  destino: string,
) {
  expect(resultado).toEqual({ tipo: 'redirecionamento', destino });
}

describe('Entrada A01 conforme a sessão', () => {
  it('visitante sem sessão vê A01', async () => {
    const resultado = await abrirEntrada();
    render(esperarTela(resultado));

    expect(cenario.destino).toBeUndefined();
    expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute(
      'href',
      '/login',
    );
    expect(screen.getByRole('link', { name: 'Criar conta' })).toHaveAttribute(
      'href',
      '/cadastro/acesso',
    );
  });

  it('atleta pendente é encaminhado a A06', async () => {
    cenario.cookies = {
      siena_sessao: 'token-sintetico',
      outro_cookie: 'nao-deve-seguir',
    };
    responderSessao(200, {
      user_id: '11111111-1111-1111-1111-111111111111',
      role: 'athlete',
      status: 'pending_approval',
    });

    const resultado = await abrirEntrada();
    esperarRedirecionamento(resultado, '/cadastro/em-analise');

    expect(chamadas).toHaveLength(1);
    const chamada = chamadas[0];
    expect(chamada.url).toBe(
      'http://api.interno.invalid:8080/api/auth/session',
    );
    expect(chamada.init?.cache).toBe('no-store');
    const cabecalhos = new Headers(chamada.init?.headers);
    expect(cabecalhos.get('cookie')).toBe('siena_sessao=token-sintetico');
  });

  it('atleta ativo é encaminhado a /inicio', async () => {
    cenario.cookies = { siena_sessao: 'token-sintetico' };
    responderSessao(200, {
      user_id: '22222222-2222-2222-2222-222222222222',
      role: 'athlete',
      status: 'active',
    });

    const resultado = await abrirEntrada();
    esperarRedirecionamento(resultado, '/inicio');
  });

  it('sessão recusada pela API volta a A01', async () => {
    cenario.cookies = { siena_sessao: 'token-expirado' };
    responderSessao(401);

    const resultado = await abrirEntrada();
    render(esperarTela(resultado));

    expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute(
      'href',
      '/login',
    );
  });

  it('falha da API de sessão não derruba a entrada', async () => {
    cenario.cookies = { siena_sessao: 'token-sintetico' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('falha de rede sintética');
      }),
    );

    const resultado = await abrirEntrada();
    render(esperarTela(resultado));

    expect(screen.getByRole('link', { name: 'Entrar' })).toBeInTheDocument();
  });
});
