// Plataforma, shell PWA e recursos compartilhados (tarefa 6.4 do change
// cobertura-e2e-integral): manifest e ícones, service worker real no Next de
// produção do runner, registro único no escopo /, navegador sem suporte,
// página offline e reconexão, ausência de cache de API/HTML/dados privados,
// limpeza de cache de versão antiga, contrato HTTP pela mesma origem
// (healthz, readyz, erros, X-Request-Id e catálogo migrado) e catálogo de
// componentes indisponível em produção.
//
// Todos os casos rodam sobre `next build` + `next start` contra a API Go e o
// PostgreSQL migrado do runner descartável. Os cenários de plataforma sem
// superfície no navegador (configuração por variáveis de ambiente, banco fora
// do ar, migrações reversíveis/idempotentes/fora de ordem, log JSON, pânico em
// handler e encerramento gracioso) ficam vinculados na matriz de cobertura
// com a observação do teste de integração Go correspondente em api/internal.

import { expect, test, type Page } from '@playwright/test';

import { CATEGORIAS } from './fixtures/dados';
import { baseUrlDaExecucao, resolverConta } from './fixtures/papeis';

interface RegistroSw {
  script: string;
  escopo: string | null;
}

interface InventarioCaches {
  nomes: string[];
  caminhos: string[];
  vazamento: string[];
}

interface RespostaApi {
  status: number;
  tipo: string;
  requestId: string | null;
  corpo: unknown;
}

interface OpcoesApi {
  method?: string;
  headers?: Record<string, string>;
}

const MARCAS_PRIVADAS = [
  'masc.comp.titular@siena.invalid',
  'José María Fernández de los Ángeles Júnior',
];

/** Login real pela A02 na página já aberta, com a conta sintética indicada. */
async function entrar(page: Page, chave: string): Promise<void> {
  const conta = resolverConta(chave);
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await page.getByLabel('E-mail ou telefone').fill(conta.identificador);
  await page.getByLabel('Senha', { exact: true }).fill(conta.senha);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
}

/**
 * Espera o service worker ativo controlar a página e o cache atual conter o
 * precache da página offline, os ícones e os estáticos versionados do build.
 */
async function aguardarSwAtivo(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
  }
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      timeout: 20_000,
    })
    .toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const nomes = await caches.keys();
          for (const nome of nomes) {
            const cache = await caches.open(nome);
            const caminhos = (await cache.keys()).map((req) => new URL(req.url).pathname);
            if (
              caminhos.includes('/offline') &&
              caminhos.some((caminho) => caminho.startsWith('/icons/')) &&
              caminhos.some((caminho) => caminho.startsWith('/_next/static/'))
            ) {
              return true;
            }
          }
          return false;
        }),
      { timeout: 30_000 },
    )
    .toBe(true);
}

/** Lê nomes, caminhos e marcas privadas de todos os caches do contexto. */
async function inventariarCaches(page: Page): Promise<InventarioCaches> {
  return page.evaluate(async (marcas: string[]) => {
    const nomes = await caches.keys();
    const caminhos: string[] = [];
    const vazamento: string[] = [];
    for (const nome of nomes) {
      const cache = await caches.open(nome);
      for (const req of await cache.keys()) {
        const url = new URL(req.url);
        const caminho = `${url.pathname}${url.search}`;
        caminhos.push(caminho);
        const resposta = await cache.match(req);
        const tipo = resposta?.headers.get('content-type') ?? '';
        if (resposta && /text|javascript|json|html|css/i.test(tipo)) {
          const texto = await resposta.clone().text();
          for (const marca of marcas) {
            if (texto.includes(marca)) vazamento.push(`${caminho}:${marca}`);
          }
        }
      }
    }
    return { nomes, caminhos, vazamento };
  }, MARCAS_PRIVADAS);
}

function dimensoesPng(bytes: Buffer): { largura: number; altura: number } {
  const assinatura = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(bytes.subarray(0, 8).equals(assinatura), 'assinatura PNG').toBe(true);
  expect(bytes.subarray(12, 16).toString('ascii'), 'chunk IHDR').toBe('IHDR');
  return { largura: bytes.readUInt32BE(16), altura: bytes.readUInt32BE(20) };
}

async function chamarApi(page: Page, caminho: string, init?: OpcoesApi): Promise<RespostaApi> {
  return page.evaluate(
    async ({ caminho: url, init: opcoes }) => {
      const resposta = await fetch(url, opcoes);
      const texto = await resposta.text();
      let corpo: unknown = null;
      try {
        corpo = JSON.parse(texto);
      } catch {
        corpo = null;
      }
      return {
        status: resposta.status,
        tipo: resposta.headers.get('content-type') ?? '',
        requestId: resposta.headers.get('x-request-id'),
        corpo,
      };
    },
    { caminho, init },
  );
}

test('6.4 manifest e ícones: campos do PWA, PNG 192/512 reais e apple-touch-icon 180', async ({
  page,
}) => {
  const respostaPagina = await page.goto('/');
  expect(respostaPagina?.status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');

  const hrefManifest = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(hrefManifest, 'link rel=manifest no HTML').toBeTruthy();
  const respostaManifest = await page.request.get(hrefManifest!);
  expect(respostaManifest.status()).toBe(200);
  expect(respostaManifest.headers()['content-type'] ?? '').toContain('json');
  const manifest = (await respostaManifest.json()) as {
    name: string;
    short_name: string;
    lang: string;
    start_url: string;
    scope: string;
    display: string;
    background_color: string;
    theme_color: string;
    icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
  };
  expect(manifest).toMatchObject({
    name: 'A.E. Siena Voleibol',
    short_name: 'Siena',
    lang: 'pt-BR',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#F7F3EF',
    theme_color: '#F7F3EF',
  });
  const icone192 = manifest.icons.find((icone) => icone.sizes === '192x192');
  const icone512 = manifest.icons.find((icone) => icone.sizes === '512x512');
  expect(icone192, 'ícone 192x192').toMatchObject({ type: 'image/png' });
  expect(icone512, 'ícone 512x512').toMatchObject({ type: 'image/png' });
  expect(
    manifest.icons.some(
      (icone) =>
        icone.sizes === '512x512' &&
        (icone.purpose ?? '').split(/\s+/).includes('maskable'),
    ),
    'ícone 512x512 maskable',
  ).toBe(true);

  for (const icone of manifest.icons) {
    const resposta = await page.request.get(icone.src);
    expect(resposta.status(), `GET ${icone.src}`).toBe(200);
    expect(resposta.headers()['content-type'] ?? '', `Content-Type de ${icone.src}`).toContain(
      'image/png',
    );
    const dimensoes = dimensoesPng(await resposta.body());
    expect(`${dimensoes.largura}x${dimensoes.altura}`, `dimensões de ${icone.src}`).toBe(
      icone.sizes,
    );
  }

  const hrefApple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect(hrefApple, 'link rel=apple-touch-icon').toBeTruthy();
  const respostaApple = await page.request.get(hrefApple!);
  expect(respostaApple.status()).toBe(200);
  expect(respostaApple.headers()['content-type'] ?? '').toContain('image/png');
  const dimensoesApple = dimensoesPng(await respostaApple.body());
  expect(`${dimensoesApple.largura}x${dimensoesApple.altura}`).toBe('180x180');

  console.log(
    `[6.4] manifest=${hrefManifest} icones=${manifest.icons.length} apple=${hrefApple} 180x180`,
  );
});

test('6.4 service worker: registro único em produção com /sw.js no escopo /', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const alvo = navigator.serviceWorker;
    const registros: RegistroSw[] = [];
    Object.defineProperty(window, '__registrosSW', { configurable: true, value: registros });
    if (!alvo) return;
    const original = alvo.register.bind(alvo);
    const espiao = (script: string | URL, opcoes?: RegistrationOptions) => {
      registros.push({ script: String(script), escopo: opcoes?.scope ?? null });
      return original(script, opcoes);
    };
    try {
      Object.defineProperty(alvo, 'register', { configurable: true, value: espiao });
    } catch {
      alvo.register = espiao as typeof alvo.register;
    }
  });

  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __registrosSW?: RegistroSw[] }).__registrosSW?.length ?? 0,
      ),
    )
    .toBeGreaterThanOrEqual(1);
  await aguardarSwAtivo(page);

  const registros = await page.evaluate(
    () => (window as unknown as { __registrosSW?: RegistroSw[] }).__registrosSW ?? [],
  );
  expect(registros).toEqual([{ script: '/sw.js', escopo: '/' }]);
  const escopoAtivo = await page.evaluate(async () => {
    const registro = await navigator.serviceWorker.getRegistration('/');
    return registro?.scope ?? null;
  });
  expect(escopoAtivo).toBe(`${baseUrlDaExecucao()}/`);
  console.log(`[6.4] service worker registros=${JSON.stringify(registros)} escopo=${escopoAtivo}`);
});

test('6.4 service worker: navegador sem suporte carrega o app sem registrar nem lançar erro', async ({
  browser,
}) => {
  const contexto = await browser.newContext({
    baseURL: baseUrlDaExecucao(),
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
  });
  try {
    await contexto.addInitScript(() => {
      try {
        delete (Navigator.prototype as unknown as Record<string, unknown>).serviceWorker;
      } catch {
        // já sem suporte
      }
      try {
        delete (navigator as unknown as Record<string, unknown>).serviceWorker;
      } catch {
        // já sem suporte
      }
    });
    const pagina = await contexto.newPage();
    const erros: string[] = [];
    pagina.on('pageerror', (erro) => erros.push(erro.message));
    pagina.on('console', (mensagem) => {
      if (mensagem.type() === 'error') erros.push(mensagem.text());
    });
    const resposta = await pagina.goto('/login');
    expect(resposta?.status()).toBe(200);
    await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
    expect(await pagina.evaluate(() => 'serviceWorker' in navigator)).toBe(false);
    await pagina.waitForTimeout(500);
    const relevantes = erros.filter((texto) => !/Failed to load resource.*404/i.test(texto));
    expect(relevantes).toEqual([]);
    console.log('[6.4] sem serviceWorker: app carregou sem erro');
  } finally {
    await contexto.close();
  }
});

test('6.4 offline e reconexão: rede usa o servidor, sem rede mostra a página offline e Tentar de novo volta ao app', async ({
  page,
  context,
}) => {
  await entrar(page, 'mascCompTitular');
  const tituloInicio = page.getByRole('heading', { level: 1, name: 'José' });
  await expect(tituloInicio).toBeVisible();
  await aguardarSwAtivo(page);

  // Navegação com rede: documento vem do servidor, não da cópia offline.
  const comRede = await page.goto('/inicio');
  expect(comRede?.status()).toBe(200);
  await expect(tituloInicio).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sem conexão' })).toHaveCount(0);

  // Sem rede: qualquer navegação recebe a página offline pré-armazenada.
  // No Chromium do Playwright o contexto offline não alcança o alvo do service
  // worker; além de setOffline(true), o fetch global do worker real é levado a
  // rejeitar, exercitando o catch de produção contra o cache real.
  await expect.poll(() => context.serviceWorkers().length).toBeGreaterThan(0);
  const sw = context.serviceWorkers()[0];
  await sw.evaluate(() => {
    const alvo = globalThis as unknown as { fetch: typeof fetch; __fetchOriginal?: typeof fetch };
    alvo.__fetchOriginal = alvo.fetch;
    alvo.fetch = () => Promise.reject(new TypeError('rede indisponível no E2E offline'));
  });
  await context.setOffline(true);
  const semRede = await page.goto('/inicio');
  expect(semRede?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Sem conexão' })).toBeVisible();
  const botaoTentarDeNovo = page.getByRole('button', { name: 'Tentar de novo' });
  await expect(botaoTentarDeNovo).toBeVisible();
  await expect(tituloInicio).toHaveCount(0);

  // O botão recarrega: ainda offline, permanece na página offline.
  await botaoTentarDeNovo.click();
  await expect(page.getByRole('heading', { name: 'Sem conexão' })).toBeVisible();

  // Reconexão: o mesmo botão volta a carregar a página real do app.
  await sw.evaluate(() => {
    const alvo = globalThis as unknown as { fetch: typeof fetch; __fetchOriginal?: typeof fetch };
    if (alvo.__fetchOriginal) alvo.fetch = alvo.__fetchOriginal;
    delete alvo.__fetchOriginal;
  });
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(tituloInicio).toBeVisible({ timeout: 20_000 });
  expect(new URL(page.url()).pathname).toBe('/inicio');
  console.log('[6.4] offline/reconexão: página offline servida e retorno a /inicio com sessão');
});

test('6.4 API e dados privados: service worker não grava /api nem HTML privado e falha offline sem cache', async ({
  page,
  context,
}) => {
  await entrar(page, 'mascCompTitular');
  await expect(page.getByRole('heading', { level: 1, name: 'José' })).toBeVisible();
  await aguardarSwAtivo(page);

  const perfil = await chamarApi(page, '/api/atleta/meu-perfil');
  expect(perfil.status, 'GET /api/atleta/meu-perfil autenticado').toBe(200);
  const health = await chamarApi(page, '/api/healthz');
  expect(health.status, 'GET /api/healthz').toBe(200);

  const inventario = await inventariarCaches(page);
  expect(inventario.nomes.length, 'caches do service worker').toBeGreaterThan(0);
  expect(inventario.caminhos).toContain('/offline');
  expect(inventario.caminhos.some((caminho) => caminho.startsWith('/icons/'))).toBe(true);
  expect(inventario.caminhos.some((caminho) => caminho.startsWith('/_next/static/'))).toBe(true);
  for (const caminho of inventario.caminhos) {
    const permitido =
      caminho === '/offline' ||
      caminho.startsWith('/icons/') ||
      caminho.startsWith('/_next/static/');
    expect(permitido, `cache inesperado do service worker: ${caminho}`).toBe(true);
  }
  expect(inventario.caminhos.some((caminho) => caminho.startsWith('/api/'))).toBe(false);
  expect(inventario.caminhos).not.toContain('/inicio');
  expect(inventario.caminhos).not.toContain('/login');
  expect(inventario.vazamento, 'dados privados encontrados em cache').toEqual([]);

  // Sem rede, a API não é servida do cache do service worker.
  await context.setOffline(true);
  const offline = await page.evaluate(async () => {
    try {
      const resposta = await fetch('/api/healthz');
      return { ok: true, status: resposta.status };
    } catch (erro) {
      return { ok: false, erro: String(erro) };
    }
  });
  expect(offline.ok, 'API não pode ser respondida do cache offline').toBe(false);
  await context.setOffline(false);

  console.log(
    `[6.4] caches=${inventario.nomes.join(',')} entradas=${inventario.caminhos.length} vazamento=0`,
  );
});

test('6.4 nova versão do service worker remove caches antigos e mantém o cache atual', async ({
  page,
}) => {
  // /sw.js é estático público e não carrega o layout/registro do app: a
  // origem fica disponível para criar o cache da versão anterior antes de o
  // service worker novo instalar e ativar.
  await page.goto('/sw.js');
  const cacheAntigo = await page.evaluate(async () => {
    const cache = await caches.open('siena-v1');
    await cache.put(
      new Request('/pagina-antiga'),
      new Response('<!doctype html><html><body>versão antiga</body></html>', {
        headers: { 'content-type': 'text/html' },
      }),
    );
    return caches.keys();
  });
  expect(cacheAntigo).toContain('siena-v1');

  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await aguardarSwAtivo(page);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const nomes = await caches.keys();
          return (
            !nomes.includes('siena-v1') &&
            nomes.length === 1 &&
            /^siena-v\d+$/.test(nomes[0])
          );
        }),
      { timeout: 20_000 },
    )
    .toBe(true);

  const inventario = await inventariarCaches(page);
  expect(inventario.nomes).toHaveLength(1);
  expect(inventario.nomes[0]).toMatch(/^siena-v\d+$/);
  expect(inventario.caminhos).not.toContain('/pagina-antiga');
  expect(inventario.caminhos).toContain('/offline');
  console.log(`[6.4] cache antigo removido; cache atual=${inventario.nomes[0]}`);
});

test('6.4 mesma origem e contrato da API em produção: healthz, readyz, erros, request-id e catálogo migrado', async ({
  page,
}) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();

  const health = await chamarApi(page, '/api/healthz');
  expect(health.status, 'liveness /api/healthz').toBe(200);
  expect(health.tipo).toContain('application/json');
  expect(health.corpo).toEqual({ status: 'ok' });
  expect(health.requestId, 'X-Request-Id gerado quando ausente').toBeTruthy();

  const healthComId = await chamarApi(page, '/api/healthz', {
    headers: { 'X-Request-Id': 'abc-123' },
  });
  expect(healthComId.status).toBe(200);
  expect(healthComId.requestId, 'X-Request-Id ecoado do cliente').toBe('abc-123');

  const ready = await chamarApi(page, '/api/readyz');
  expect(ready.status, 'readiness /api/readyz com banco migrado').toBe(200);
  expect(ready.tipo).toContain('application/json');
  expect(ready.corpo).toEqual({ status: 'ok' });

  const naoExiste = await chamarApi(page, '/api/nao-existe');
  expect(naoExiste.status, 'rota inexistente').toBe(404);
  expect(naoExiste.tipo).toContain('application/json');
  expect(naoExiste.corpo).toMatchObject({ error: { code: 'not_found' } });
  const erroNaoExiste = naoExiste.corpo as { error: { code: string; message: string } };
  expect(erroNaoExiste.error.message.length).toBeGreaterThan(0);

  const metodo = await chamarApi(page, '/api/healthz', { method: 'POST' });
  expect(metodo.status, 'método não permitido').toBe(405);
  expect(metodo.tipo).toContain('application/json');
  expect(metodo.corpo).toMatchObject({ error: { code: 'method_not_allowed' } });

  const categorias = await chamarApi(page, '/api/cadastro/categorias');
  expect(categorias.status, 'catálogo das categorias após migrar').toBe(200);
  const ids = (categorias.corpo as { categories: Array<{ id: string }> }).categories.map(
    (categoria) => categoria.id,
  );
  expect(ids.slice(0, CATEGORIAS.length)).toEqual([...CATEGORIAS]);

  console.log(
    `[6.4] API mesma origem health=${health.status} ready=${ready.status} 404=${naoExiste.status} 405=${metodo.status} requestId=${healthComId.requestId}`,
  );
});

test('6.4 catálogo de componentes responde 404 no build de produção', async ({ page }) => {
  const resposta = await page.goto('/catalogo');
  expect(resposta?.status(), 'GET /catalogo em produção').toBe(404);
  await expect(page.getByRole('heading', { name: 'Catálogo de componentes' })).toHaveCount(0);
  console.log('[6.4] /catalogo em produção respondeu 404 sem renderizar o catálogo');
});
