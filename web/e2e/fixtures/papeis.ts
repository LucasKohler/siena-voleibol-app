// Contextos de navegador por papel (tarefa 1.2).
//
// Cada pessoa da massa ganha o seu proprio BrowserContext do Playwright
// (cookies e armazenamento isolados), aberto com login real pela tela A02
// contra a stack do runner. Os casos futuros usam as fixtures
// `paginaAdmin`, `paginaAdmin2`, `paginaCoach`, `paginaAtletaTitular` etc.
// ou pedem uma sessao nova com `abrirSessao(browser, chave)` quando o
// cenario precisa de duas sessoes da mesma conta ou de outro atleta.
// O `visitante` e um contexto sem login, para os casos de acesso negado.
//
// O admin principal nao tem senha fixa no repositorio: ela e gerada por
// execucao pelo runner e chega por SIENA_E2E_ADMIN_* (mesmo contrato do
// smoke da 1.1). As demais contas vem de dados.ts/seed.sql.

import { test as base, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

import { CONTAS, type ContaSeed } from './dados';

export interface SessaoDePapel {
  contexto: BrowserContext;
  pagina: Page;
  conta: ContaSeed;
}

export interface EstadoDaSessao {
  user_id: string;
  role: string;
  status: string;
}

function credencialDaConta(chave: string): ContaSeed {
  const conta = CONTAS[chave];
  if (!conta) {
    throw new Error(`conta de seed desconhecida: ${chave} (ver fixtures/dados.ts)`);
  }
  return conta;
}

function credencialDoAdminPrincipal(): ContaSeed {
  const identificador = process.env.SIENA_E2E_ADMIN_IDENTIFIER;
  const senha = process.env.SIENA_E2E_ADMIN_PASSWORD;
  if (!identificador || !senha) {
    throw new Error(
      'Conta sintetica ausente: rode o E2E por scripts/testar-e2e.ps1, que semeia o admin com `api seed admin`.',
    );
  }
  return {
    chave: 'adminPrincipal',
    identificador,
    senha,
    papel: 'admin',
    status: 'active',
    id: '',
  };
}

/** Origem da execucao (loopback do runner) para os contextos manuais. */
export function baseUrlDaExecucao(): string {
  const bruta = process.env.SIENA_E2E_BASE_URL;
  if (!bruta) {
    throw new Error(
      'SIENA_E2E_BASE_URL ausente: rode o E2E por scripts/testar-e2e.ps1, que provisiona a stack descartável.',
    );
  }
  return new URL(bruta).origin;
}

/**
 * Contexto novo com a origem da execucao ja ligada. Contexto criado a mao
 * com `browser.newContext()` nao herda o `use.baseURL` da configuracao, e
 * sem ele os destinos relativos (/login, /api/...) nao resolvem.
 */
export async function abrirContexto(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: baseUrlDaExecucao(),
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
  });
}

/** Identificador e senha aceitos por `abrirSessao`; `adminPrincipal` usa o ambiente da execucao. */
export function resolverConta(chave: string): ContaSeed {
  return chave === 'adminPrincipal' ? credencialDoAdminPrincipal() : credencialDaConta(chave);
}

/**
 * Abre um contexto novo e faz login real pela tela A02. Volta quando a URL
 * saiu de /login; a conferencia de papel/status fica em `sessaoAtual` ou
 * nas assercoes do caso. Quem chama e responsavel por fechar o contexto
 * (as fixtures abaixo fazem isso no teardown).
 */
export async function abrirSessao(browser: Browser, chave: string): Promise<SessaoDePapel> {
  const conta = resolverConta(chave);
  const contexto = await abrirContexto(browser);
  const pagina = await contexto.newPage();
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(conta.identificador);
  await pagina.getByLabel('Senha', { exact: true }).fill(conta.senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
  return { contexto, pagina, conta };
}

/** Le /api/auth/session na origem do navegador do contexto; 401 vira null. */
export async function sessaoAtual(pagina: Page): Promise<EstadoDaSessao | null> {
  return pagina.evaluate(async () => {
    const resposta = await fetch('/api/auth/session', { credentials: 'same-origin' });
    if (resposta.status === 401) {
      return null;
    }
    if (!resposta.ok) {
      throw new Error(`/api/auth/session respondeu ${resposta.status}`);
    }
    return (await resposta.json()) as { user_id: string; role: string; status: string };
  });
}

/**
 * Tenta login pela API real num contexto isolado e devolve o status HTTP,
 * sem lancar: serve para as contas que o login local deve barrar ou
 * limitar (recusado, pendente, admin inativo, visitante). A origem e a do
 * proprio contexto, como no navegador.
 */
export async function tentarLogin(
  browser: Browser,
  identificador: string,
  senha: string,
): Promise<{ status: number; sessao: EstadoDaSessao | null }> {
  const contexto = await abrirContexto(browser);
  try {
    const pagina = await contexto.newPage();
    await pagina.goto('/login');
    const resposta = await contexto.request.post('/api/auth/login', {
      data: { identifier: identificador, password: senha },
      headers: { Origin: new URL(pagina.url()).origin },
    });
    const sessao = resposta.ok() ? await sessaoAtual(pagina) : null;
    return { status: resposta.status(), sessao };
  } finally {
    await contexto.close();
  }
}

interface FixturesDePapel {
  paginaAdmin: Page;
  paginaAdmin2: Page;
  paginaCoach: Page;
  paginaVisitante: Page;
  sessaoAdmin: SessaoDePapel;
  abrirPaginaDe: (chave: string) => Promise<SessaoDePapel>;
}

async function paginaDe(
  browser: Browser,
  chave: string,
  executarCaso: (pagina: Page, sessao: SessaoDePapel) => Promise<void>,
) {
  const sessao = await abrirSessao(browser, chave);
  try {
    await executarCaso(sessao.pagina, sessao);
  } finally {
    await sessao.contexto.close();
  }
}

export const testComPapeis = base.extend<FixturesDePapel>({
  paginaAdmin: async ({ browser }, executar) => {
    await paginaDe(browser, 'adminPrincipal', async (pagina) => executar(pagina));
  },
  paginaAdmin2: async ({ browser }, executar) => {
    await paginaDe(browser, 'admin2', async (pagina) => executar(pagina));
  },
  paginaCoach: async ({ browser }, executar) => {
    await paginaDe(browser, 'coach', async (pagina) => executar(pagina));
  },
  paginaVisitante: async ({ browser }, executar) => {
    const contexto = await abrirContexto(browser);
    try {
      const pagina = await contexto.newPage();
      // Origem estabelecida: sem goto a pagina fica em about:blank e os
      // fetch relativos das verificacoes nao tem de onde resolver.
      await pagina.goto('/login');
      await executar(pagina);
    } finally {
      await contexto.close();
    }
  },
  sessaoAdmin: async ({ browser }, executar) => {
    const sessao = await abrirSessao(browser, 'adminPrincipal');
    try {
      await executar(sessao);
    } finally {
      await sessao.contexto.close();
    }
  },
  abrirPaginaDe: async ({ browser }, executar) => {
    const abertas: SessaoDePapel[] = [];
    try {
      await executar(async (chave: string) => {
        const sessao = await abrirSessao(browser, chave);
        abertas.push(sessao);
        return sessao;
      });
    } finally {
      for (const sessao of abertas) {
        await sessao.contexto.close();
      }
    }
  },
});
