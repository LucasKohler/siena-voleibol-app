import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Testes do requisito "Acesso administrativo por papel" (spec autenticacao) no
// grupo administrativo do Next. O contrato esperado de 3.2 é:
//
//   - web/app/admin/layout.tsx exporta o layout do grupo, que protege no
//     servidor antes de resolver a página;
//   - a proteção lê somente o cookie siena_sessao de next/headers e consulta
//     GET ${API_URL}/api/auth/session com cache: 'no-store', encaminhando só
//     esse cookie para a API;
//   - ausência de sessão (cookie ausente ou 401 da API) redireciona a /login;
//   - sessão válida sem papel admin ou sem status active redireciona a /;
//   - o admin ativo renderiza o conteúdo do grupo.
//
// API_URL segue o destino interno de next.config.ts (padrão
// http://localhost:8080). Todas as contas e sessões são sintéticas.

const cenario = vi.hoisted(() => ({
  cookies: {} as Record<string, string>,
  redirecionadoPara: undefined as string | undefined,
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
    cenario.redirecionadoPara = destino;
    throw new Error(`REDIRECIONAR:${destino}`);
  },
  usePathname: () => '/admin',
}));

type Papel = 'athlete' | 'coach' | 'admin';
type StatusDaConta = 'pending_approval' | 'active' | 'rejected';

type EstadoDaSessao = {
  user_id: string;
  role: Papel;
  status: StatusDaConta;
};

type PropsDoLayout = { children: ReactNode };

const chamadas: Array<{ url: string; init?: RequestInit }> = [];
const apiUrlOriginal = process.env.API_URL;

let LayoutAdmin: (props: PropsDoLayout) => Promise<ReactNode>;

beforeAll(async () => {
  process.env.API_URL = 'http://api.interno.invalid:8080';
  vi.resetModules();
  const modulo = await import('../app/admin/layout');
  LayoutAdmin = modulo.default;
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
  cenario.redirecionadoPara = undefined;
  chamadas.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('a API não deveria ser consultada neste cenário');
    }),
  );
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

describe('Proteção do grupo administrativo', () => {
  it('sem sessão redireciona para o login sem consultar a API', async () => {
    const { html, destino } = await executarLayout();

    expect(html).toBeUndefined();
    expect(destino).toBe('/login');
    expect(chamadas).toHaveLength(0);
  });

  it('sessão recusada pela API redireciona para o login', async () => {
    cenario.cookies = { siena_sessao: 'token-expirado' };
    responderSessao(401);

    const { html, destino } = await executarLayout();

    expect(html).toBeUndefined();
    expect(destino).toBe('/login');
  });

  const semPermissao: Array<{ nome: string; estado: EstadoDaSessao }> = [
    {
      nome: 'atleta ativo',
      estado: {
        user_id: '11111111-1111-1111-1111-111111111111',
        role: 'athlete',
        status: 'active',
      },
    },
    {
      nome: 'coach ativo',
      estado: {
        user_id: '22222222-2222-2222-2222-222222222222',
        role: 'coach',
        status: 'active',
      },
    },
    {
      nome: 'admin inativo',
      estado: {
        user_id: '33333333-3333-3333-3333-333333333333',
        role: 'admin',
        status: 'pending_approval',
      },
    },
  ];

  for (const caso of semPermissao) {
    it(`${caso.nome} é barrado para a entrada do app`, async () => {
      cenario.cookies = { siena_sessao: 'token-sintetico' };
      responderSessao(200, caso.estado);

      const { html, destino } = await executarLayout();

      expect(html).toBeUndefined();
      expect(destino).toBe('/');
      expect(chamadas).toHaveLength(1);
    });
  }

  it('admin ativo entra no grupo', async () => {
    cenario.cookies = {
      siena_sessao: 'token-sintetico',
      outro_cookie: 'nao-deve-seguir',
    };
    responderSessao(200, {
      user_id: '44444444-4444-4444-4444-444444444444',
      role: 'admin',
      status: 'active',
    });

    const { html, destino } = await executarLayout();

    expect(destino).toBeUndefined();
    expect(html).toContain('conteúdo administrativo');

    // A barra exibe os módulos ativos e a posição ainda indisponível.
    expect(html).toContain('aria-label="Navegação principal"');
    expect(html).toContain('href="/admin"');
    expect(html).toContain('href="/admin/treinos"');
    expect(html).toContain('href="/admin/convocacoes"');
    expect(html).toContain('href="/admin/financeiro"');
    expect(html).toContain('href="/admin/agenda"');
    // Com a Agenda (B08) ativa, os cinco módulos da barra estão disponíveis.
    expect(html?.match(/aria-disabled="true"/g) ?? []).toHaveLength(0);

    expect(chamadas).toHaveLength(1);
    const chamada = chamadas[0];
    expect(chamada.url).toBe(
      'http://api.interno.invalid:8080/api/auth/session',
    );
    expect(chamada.init?.cache).toBe('no-store');
    const cabecalhos = new Headers(chamada.init?.headers);
    expect(cabecalhos.get('cookie')).toBe('siena_sessao=token-sintetico');
  });
});
