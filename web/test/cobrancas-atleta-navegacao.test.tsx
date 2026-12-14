import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import LayoutDoAtleta from '../app/(atleta)/layout';

// Destinos financeiros nos dois shells (change financeiro-pix, tarefa
// 3.2): a barra do atleta entrega /cobrancas como link (item ativo no
// subcaminho do detalhe A12) e a barra do admin entrega
// /admin/financeiro como link (item ativo em B06 e em B07). Com a
// Agenda administrativa (B08) ativa, restou só a Agenda do atleta como
// posição futura no shell do atleta; no shell do admin, nenhum item
// continua indisponível. A proteção do
// grupo administrativo continua no layout de servidor, consultada
// aqui com sessão sintética de admin ativo; as respostas são
// sintéticas e a API não é chamada de verdade.

const cenario = vi.hoisted(() => ({
  cookies: {} as Record<string, string>,
  caminhoAtual: '/cobrancas',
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

vi.mock('next/navigation', () => {
  // O mock devolve sempre o mesmo objeto de roteador, como o roteador
  // do Next: um objeto novo a cada render repetiria efeitos à toa.
  const roteador = {
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  };
  return {
    redirect: (destino: string) => {
      cenario.redirecionadoPara = destino;
      throw new Error(`REDIRECIONAR:${destino}`);
    },
    useRouter: () => roteador,
    usePathname: () => cenario.caminhoAtual,
    useSearchParams: () => new URLSearchParams(),
  };
});

const apiUrlOriginal = process.env.API_URL;

let LayoutAdministrativo: (props: { children: ReactNode }) => Promise<ReactNode>;

beforeAll(async () => {
  process.env.API_URL = 'http://api.interno.invalid:8080';
  vi.resetModules();
  LayoutAdministrativo = (await import('../app/admin/layout')).default;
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
  cenario.caminhoAtual = '/cobrancas';
  cenario.redirecionadoPara = undefined;
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function htmlDoLayoutDoAtleta(): string {
  return renderToStaticMarkup(
    <LayoutDoAtleta>
      <main>
        <p>conteúdo do atleta</p>
      </main>
    </LayoutDoAtleta>,
  );
}

async function htmlDoLayoutAdministrativo(): Promise<string> {
  cenario.cookies = { siena_sessao: 'token-sintetico' };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          user_id: '33333333-3333-3333-3333-333333333333',
          role: 'admin',
          status: 'active',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  );
  const elemento = (await LayoutAdministrativo({
    children: <p>conteúdo administrativo</p>,
  })) as ReactNode;
  return renderToStaticMarkup(elemento);
}

function documentoDe(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('Navegação financeira dos shells', () => {
  it('o atleta tem Cobranças como destino ativo, também no detalhe A12', () => {
    cenario.caminhoAtual = '/cobrancas/11111111-1111-1111-1111-111111111111';
    const documento = documentoDe(htmlDoLayoutDoAtleta());
    const barra = documento.querySelector('nav[aria-label="Navegação principal"]');
    expect(barra).not.toBeNull();

    const links = Array.from(barra!.querySelectorAll('a'));
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/inicio',
      '/treino',
      '/convocacoes',
      '/cobrancas',
    ]);
    const cobrancas = links.find(
      (link) => link.getAttribute('href') === '/cobrancas',
    );
    expect(cobrancas?.textContent).toContain('Cobranças');
    expect(cobrancas?.getAttribute('aria-current')).toBe('page');

    // Só a Agenda continua futura no shell do atleta.
    const indisponiveis = barra!.querySelectorAll('[aria-disabled="true"]');
    expect(indisponiveis).toHaveLength(1);
    expect(indisponiveis[0]?.textContent).toContain('Agenda');
  });

  it('o admin tem Financeiro como destino ativo em B06 e no subcaminho de B07', async () => {
    cenario.caminhoAtual = '/admin/financeiro/nova-cobranca';
    const documento = documentoDe(await htmlDoLayoutAdministrativo());
    const barra = documento.querySelector('nav[aria-label="Navegação principal"]');
    expect(barra).not.toBeNull();
    expect(cenario.redirecionadoPara).toBeUndefined();

    const links = Array.from(barra!.querySelectorAll('a'));
    const hrefs = links.map((link) => link.getAttribute('href'));
    expect(hrefs).toContain('/admin/financeiro');
    expect(hrefs).toContain('/admin/agenda');
    const financeiro = links.find(
      (link) => link.getAttribute('href') === '/admin/financeiro',
    );
    expect(financeiro?.textContent).toContain('Financeiro');
    expect(financeiro?.getAttribute('aria-current')).toBe('page');

    // Com a Agenda administrativa (B08) ativa, nenhum item do shell do
    // admin continua indisponível.
    const indisponiveis = barra!.querySelectorAll('[aria-disabled="true"]');
    expect(indisponiveis).toHaveLength(0);
  });
});
