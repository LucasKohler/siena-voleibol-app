import { render, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Testes do requisito "Boas-vindas A01" (spec onboarding-atleta) e do delta
// app-shell-pwa, que remove a "Página inicial provisória". Substituem a
// expectativa provisória de escudo e nome do clube pelo contrato esperado de
// 8.2 em web/app/page.tsx:
//
//   - a rota `/` exporta a entrada A01 como componente servidor; para um
//     visitante sem sessão, mostra o escudo com descrição acessível, a
//     identificação do clube e as ações "Entrar", "Criar conta" e
//     "Continuar com Google";
//   - "Entrar" leva a /login e "Criar conta" leva a /cadastro/acesso;
//   - "Continuar com Google" é submit de um formulário próprio, de mesma
//     origem, com action /api/auth/google/start e method="post", sem
//     credenciais locais no mesmo formulário (mesmo fluxo de A02);
//   - a entrada do visitante não depende da API para renderizar.
//
// A sessão e o provedor abaixo são sintéticos; a API não é chamada de verdade.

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
  // Sem cookie, a API não tem sessão para confirmar; a entrada do visitante
  // continua disponível mesmo que algo consulte a API.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 401 })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function montarEntrada() {
  const elemento = (await PaginaInicial()) as ReactElement;
  render(elemento);
}

describe('Boas-vindas A01', () => {
  it('visitante vê o escudo, o clube e as três ações de entrada', async () => {
    await montarEntrada();

    expect(screen.getByRole('img', { name: /escudo/i })).toBeInTheDocument();
    expect(screen.getAllByText(/A\.\s*E\.\s*Siena/i).length).toBeGreaterThan(0);

    expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute(
      'href',
      '/login',
    );
    expect(screen.getByRole('link', { name: 'Criar conta' })).toHaveAttribute(
      'href',
      '/cadastro/acesso',
    );
    expect(
      screen.getByRole('button', { name: 'Continuar com Google' }),
    ).toBeEnabled();
  });

  it('"Continuar com Google" inicia o fluxo pela mesma origem', async () => {
    await montarEntrada();

    const botao = screen.getByRole('button', { name: 'Continuar com Google' });
    expect(botao).toHaveAttribute('type', 'submit');

    const formulario = botao.closest('form');
    if (!formulario) {
      throw new Error(
        'o botão "Continuar com Google" precisa ser submit de um formulário próprio',
      );
    }

    expect(formulario).toHaveAttribute('action', '/api/auth/google/start');
    expect(formulario).toHaveAttribute('method', 'post');
    expect(formulario.querySelector('input[name="password"]')).toBeNull();
    expect(formulario.querySelector('input[name="identifier"]')).toBeNull();
  });
});
