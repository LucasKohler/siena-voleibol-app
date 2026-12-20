// Captura reproduzível da referência do Stitch e do app (tarefa 2.1).
//
// Referência: o HTML versionado de screens/ é aberto de file:// SEM ser
// editado. Os três recursos externos que ele pede são estabilizados por
// interceptação de rotas do próprio contexto:
//   - o script do Tailwind é servido na versão pinada de casos.ts;
//   - Plus Jakarta Sans e Material Symbols saem dos pacotes já fixados no
//     lockfile (@fontsource/plus-jakarta-sans e material-symbols), nunca da
//     rede — as URLs do googleapis/gstatic são respondidas localmente;
//   - qualquer outro pedido externo é abortado e registrado, e o caso
//     reprova se a lista não estiver vazia (nada de fundo que muda calado).
// App: contexto próprio em 390 × 844 com deviceScaleFactor 1 (não herda o
// device Pixel 7 do projeto), login real pela A02 quando o estado pede, e
// o mesmo relógio fixo. As máscaras de A14 são medidas aqui, sobre
// a captura, e só vale na geração da baseline (ver visual.spec.ts).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test';

import { baseUrlDaExecucao, resolverConta } from '../fixtures/papeis';
import {
  ALTURA_VISUAL,
  INSTANTE_VISUAL_FIXO,
  LARGURA_VISUAL,
  RAIZ_REPO,
  RAIZ_WEB,
  URL_TAILWIND_FIXADA,
  type CasoVisual,
  type MascaraRetangulo,
} from './casos';

export interface Captura {
  png: Buffer;
  mascaras: MascaraRetangulo[];
  /** URLs externas abortadas durante a captura da referência. */
  bloqueadas: string[];
  /** Falhas ao servir recurso estabilizado (ex.: CDN pinada fora do ar). */
  errosDeRecurso: string[];
}

interface RegistroDeRecursos {
  bloqueadas: string[];
  erros: string[];
}

export function sha256(conteudo: Buffer | string): string {
  return createHash('sha256').update(conteudo).digest('hex');
}

function opcoesDeContextoVisual(baseURL?: string) {
  return {
    viewport: { width: LARGURA_VISUAL, height: ALTURA_VISUAL },
    deviceScaleFactor: 1,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    colorScheme: 'light' as const,
    reducedMotion: 'reduce' as const,
    ...(baseURL ? { baseURL } : {}),
  };
}

// ---------------------------------------------------------------------------
// Recursos locais servidos no lugar dos externos dos HTMLs do Stitch
// ---------------------------------------------------------------------------

function buscarArquivo(
  dir: string,
  predicado: (nome: string) => boolean,
  profundidade = 0,
): string | null {
  if (profundidade > 3) {
    return null;
  }
  let entradas: Dirent[];
  try {
    entradas = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const ordenadas = [...entradas].sort((a, b) => a.name.localeCompare(b.name));
  for (const entrada of ordenadas) {
    if (entrada.isFile() && predicado(entrada.name)) {
      return join(dir, entrada.name);
    }
  }
  for (const entrada of ordenadas) {
    if (entrada.isDirectory()) {
      const achado = buscarArquivo(join(dir, entrada.name), predicado, profundidade + 1);
      if (achado !== null) {
        return achado;
      }
    }
  }
  return null;
}

function fontePlusJakarta(peso: number): Buffer {
  const exato = join(
    RAIZ_WEB,
    'node_modules',
    '@fontsource',
    'plus-jakarta-sans',
    'files',
    `plus-jakarta-sans-latin-${peso}-normal.woff2`,
  );
  const caminho =
    existsSync(exato)
      ? exato
      : buscarArquivo(join(RAIZ_WEB, 'node_modules', '@fontsource', 'plus-jakarta-sans'), (nome) =>
          nome === `plus-jakarta-sans-latin-${peso}-normal.woff2`,
        );
  if (caminho === null) {
    throw new Error(
      `fonte local Plus Jakarta Sans ${peso} não encontrada em node_modules/@fontsource/plus-jakarta-sans ` +
        '(o runner instala as dependências do lockfile antes da suíte).',
    );
  }
  return readFileSync(caminho);
}

function fonteMaterialSymbols(): Buffer {
  const dir = join(RAIZ_WEB, 'node_modules', 'material-symbols');
  const caminho =
    buscarArquivo(dir, (nome) => nome.includes('outlined') && nome.endsWith('.woff2')) ??
    buscarArquivo(dir, (nome) => nome.includes('outlined') && nome.endsWith('.woff'));
  if (caminho === null) {
    throw new Error(
      'fonte local Material Symbols Outlined não encontrada em node_modules/material-symbols ' +
        '(o runner instala as dependências do lockfile antes da suíte).',
    );
  }
  return readFileSync(caminho);
}

const FAIXA_LATINA =
  'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';

function cssPlusJakarta(family: string): string {
  const pesos = /wght@([\d;]+)/.exec(family)?.[1]
    .split(';')
    .map((p) => Number(p))
    .filter((p) => Number.isFinite(p) && p > 0);
  if (!pesos || pesos.length === 0) {
    throw new Error(`pedido de fonte sem pesos reconhecíveis: ${family}`);
  }
  return pesos
    .map(
      (peso) =>
        `@font-face{font-family:'Plus Jakarta Sans';font-style:normal;font-weight:${peso};` +
        `font-display:swap;src:url('https://fonts.gstatic.com/s/plusjakartasans/visual-${peso}.woff2') format('woff2');` +
        `unicode-range:${FAIXA_LATINA};}`,
    )
    .join('\n');
}

function cssMaterialSymbols(): string {
  return [
    `@font-face{font-family:'Material Symbols Outlined';font-style:normal;font-weight:100 700;` +
      `font-display:swap;src:url('https://fonts.gstatic.com/s/materialsymbols/visual/outlined.woff2') format('woff2');}`,
    '.material-symbols-outlined{font-family:\'Material Symbols Outlined\';font-weight:normal;' +
      'font-style:normal;line-height:1;letter-spacing:normal;text-transform:none;display:inline-block;' +
      'white-space:nowrap;word-wrap:normal;direction:ltr;-webkit-font-smoothing:antialiased;}',
  ].join('\n');
}

let corpoTailwindPinado: Promise<string> | null = null;

function obterCorpoTailwindPinado(): Promise<string> {
  corpoTailwindPinado ??= (async () => {
    const resposta = await fetch(URL_TAILWIND_FIXADA);
    if (!resposta.ok) {
      throw new Error(
        `Tailwind pinado respondeu ${resposta.status} em ${URL_TAILWIND_FIXADA}`,
      );
    }
    return resposta.text();
  })().catch((erro: unknown) => {
    corpoTailwindPinado = null;
    throw erro;
  });
  return corpoTailwindPinado;
}

/**
 * Liga a interceptação que estabiliza os recursos da referência. Um único
 * handler decide por URL, para não depender da precedência entre handlers.
 */
async function estabilizarRecursos(
  contexto: BrowserContext,
  registro: RegistroDeRecursos,
): Promise<void> {
  await contexto.route(
    '**/*',
    async (route: Route) => {
      const url = route.request().url();
      try {
        const destino = new URL(url);
        if (
          destino.protocol === 'file:' ||
          destino.protocol === 'data:' ||
          destino.protocol === 'blob:' ||
          destino.protocol === 'about:'
        ) {
          await route.continue();
          return;
        }
        if (destino.hostname === 'cdn.tailwindcss.com') {
          const corpo = await obterCorpoTailwindPinado();
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: corpo,
          });
          return;
        }
        if (destino.hostname === 'fonts.googleapis.com') {
          const family = destino.searchParams.get('family') ?? '';
          const css = family.includes('Material Symbols')
            ? cssMaterialSymbols()
            : cssPlusJakarta(family);
          await route.fulfill({
            status: 200,
            contentType: 'text/css; charset=utf-8',
            body: css,
          });
          return;
        }
        if (destino.hostname === 'fonts.gstatic.com') {
          const peso = /plusjakartasans\/visual-(\d+)\.woff2/.exec(destino.pathname)?.[1];
          const ehMaterial = destino.pathname.includes('/materialsymbols/visual/outlined.woff2');
          if (peso) {
            await route.fulfill({
              status: 200,
              contentType: 'font/woff2',
              body: fontePlusJakarta(Number(peso)),
            });
            return;
          }
          if (ehMaterial) {
            await route.fulfill({
              status: 200,
              contentType: 'font/woff2',
              body: fonteMaterialSymbols(),
            });
            return;
          }
          throw new Error(`arquivo de fonte não previsto: ${url}`);
        }
        registro.bloqueadas.push(url);
        await route.abort('blockedbyclient');
      } catch (erro) {
        registro.erros.push(`${url}: ${erro instanceof Error ? erro.message : String(erro)}`);
        await route.abort('blockedbyclient').catch(() => undefined);
      }
    },
  );
}

// ---------------------------------------------------------------------------
// Espera pelo estado final estável antes da foto
// ---------------------------------------------------------------------------

export async function esperarEstavel(pagina: Page): Promise<void> {
  await pagina.evaluate(async () => {
    const pesos = [500, 600, 700, 800].map((peso) =>
      document.fonts.load(`${peso} 16px "Plus Jakarta Sans"`).catch(() => []),
    );
    await Promise.all([
      document.fonts.ready,
      ...pesos,
      ...[...document.images].map((img) => img.decode().catch(() => undefined)),
    ]);
  });
  // Avança animações e timers dentro do relógio fixo até o estado final.
  await pagina.clock.runFor(1200);
}

/** Retângulo de máscara medido de um elemento, expandido e preso à viewport. */
function retanguloDaViewport(
  caixa: { x: number; y: number; width: number; height: number },
  rotulo: string,
  expandir = 0,
): MascaraRetangulo {
  const x = Math.max(0, Math.floor(caixa.x - expandir));
  const y = Math.max(0, Math.floor(caixa.y - expandir));
  const direita = Math.min(LARGURA_VISUAL, Math.ceil(caixa.x + caixa.width + expandir));
  const baixo = Math.min(ALTURA_VISUAL, Math.ceil(caixa.y + caixa.height + expandir));
  return { rotulo, x, y, width: Math.max(0, direita - x), height: Math.max(0, baixo - y) };
}

// ---------------------------------------------------------------------------
// Referência do Stitch
// ---------------------------------------------------------------------------

export async function capturarReferencia(
  browser: Browser,
  caso: CasoVisual,
): Promise<Captura> {
  const contexto = await browser.newContext(opcoesDeContextoVisual());
  const registro: RegistroDeRecursos = { bloqueadas: [], erros: [] };
  try {
    await estabilizarRecursos(contexto, registro);
    const pagina = await contexto.newPage();
    await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
    const caminhoHtml = join(RAIZ_REPO, caso.exportacao);
    await pagina.goto(pathToFileURL(caminhoHtml).href, { waitUntil: 'load' });
    // O Tailwind do CDN (servido pinado) só gera as classes após rodar: a
    // coluna de 390 px é a prova visível de que ele terminou. Em A22 a
    // moldura max-w-[390px] é o div de nível superior e o main interno não
    // tem max-width; a checagem aceita o contêiner real da coluna sem abrir
    // mão de o CSS aplicado valer 390px (A01 e A14 continuam cobertos).
    await pagina.waitForFunction(
      () => {
        const colunas = [...document.querySelectorAll('main, body > div')];
        return colunas.some(
          (coluna) => getComputedStyle(coluna).maxWidth === '390px',
        );
      },
      undefined,
      { timeout: 20_000 },
    );
    await esperarEstavel(pagina);
    const png = await pagina.screenshot({ animations: 'disabled', caret: 'hide' });
    return { png, mascaras: [], bloqueadas: registro.bloqueadas, errosDeRecurso: registro.erros };
  } finally {
    await contexto.close();
  }
}

// ---------------------------------------------------------------------------
// App, contra a stack real do runner
// ---------------------------------------------------------------------------

const DETALHES_REFERENCIA_A14 = 'Prova final da faculdade, saio às 20h30.';

/** Login real pela A02 de uma conta sintética da massa, no contexto visual. */
export async function entrarComConta(pagina: Page, chave: string): Promise<void> {
  const conta = resolverConta(chave);
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(conta.identificador);
  await pagina.getByLabel('Senha', { exact: true }).fill(conta.senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
}

function caixaIntersectaViewport(caixa: {
  x: number;
  y: number;
  width: number;
  height: number;
}): boolean {
  return (
    caixa.width > 0 &&
    caixa.height > 0 &&
    caixa.x < LARGURA_VISUAL &&
    caixa.y < ALTURA_VISUAL &&
    caixa.x + caixa.width > 0 &&
    caixa.y + caixa.height > 0
  );
}

function mascaraDaCaixa(
  caixa: { x: number; y: number; width: number; height: number },
  rotulo: string,
): MascaraRetangulo | null {
  if (!caixaIntersectaViewport(caixa)) {
    return null;
  }
  const retangulo = retanguloDaViewport(caixa, rotulo, 4);
  return retangulo.width > 0 && retangulo.height > 0 ? retangulo : null;
}

/** Máscara medida de um alvo visível; alvo ausente (ex.: card vazio) não mascara nada. */
export async function medirSeVisivel(alvo: Locator, rotulo: string): Promise<MascaraRetangulo[]> {
  if ((await alvo.count()) === 0) {
    return [];
  }
  const caixa = await alvo.first().boundingBox().catch(() => null);
  if (caixa === null) {
    return [];
  }
  const mascara = mascaraDaCaixa(caixa, rotulo);
  return mascara === null ? [] : [mascara];
}

/** Máscaras medidas de todos os alvos visíveis (ex.: cada item da agenda). */
export async function medirTodosSeVisiveis(
  alvo: Locator,
  rotulo: string,
): Promise<MascaraRetangulo[]> {
  const total = await alvo.count();
  const mascaras: MascaraRetangulo[] = [];
  for (let indice = 0; indice < total; indice += 1) {
    const caixa = await alvo.nth(indice).boundingBox().catch(() => null);
    if (caixa === null) {
      continue;
    }
    const mascara = mascaraDaCaixa(caixa, rotulo);
    if (mascara !== null) {
      mascaras.push(mascara);
    }
  }
  return mascaras;
}

async function abrirA14(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'mascCompTitular');

  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(caso.rotaApp);
  const botaoNaoVou = pagina.getByRole('button', { name: 'Não vou', exact: true });
  await expect(botaoNaoVou).toBeVisible();
  await botaoNaoVou.click();

  const folha = pagina.getByRole('dialog', { name: 'Justificar ausência' });
  await expect(folha).toBeVisible();
  await folha.getByRole('button', { name: 'Estudos', exact: true }).click();
  await folha.getByLabel('Detalhes (opcional)').fill(DETALHES_REFERENCIA_A14);
  // Tira o foco da caixa: o estado focado (borda carmim) não é o estado da
  // referência, e o caret some via `caret: 'hide'` na foto.
  await folha.getByRole('heading', { name: 'Justificar ausência' }).click();
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);

  const caixaFolha = await folha.boundingBox();
  if (caixaFolha === null) {
    throw new Error('folha de ausência sem caixa visível para medir a máscara do fundo');
  }
  const subtitulo = folha.locator('p').filter({ hasText: 'Treino de' }).first();
  await expect(subtitulo).toBeVisible();
  const caixaSubtitulo = await subtitulo.boundingBox();
  if (caixaSubtitulo === null) {
    throw new Error('subtítulo da folha sem caixa visível para medir a máscara');
  }

  return [
    {
      rotulo:
        'fundo de A13 visível acima da folha (faixa da semana, cartão do treino e prazo, relativos à seed)',
      x: 0,
      y: 0,
      width: LARGURA_VISUAL,
      height: Math.max(0, Math.floor(caixaFolha.y)),
    },
    retanguloDaViewport(
      caixaSubtitulo,
      'subtítulo da folha com a data do treino 404 (relativa ao instante da seed)',
      4,
    ),
  ];
}

async function esperarHomeEstavel(pagina: Page): Promise<void> {
  await pagina.waitForFunction(
    () => {
      const resumo = document.querySelector('section[data-variante]');
      if (resumo === null) return false;
      const esperados = resumo.getAttribute('data-variante') === 'base' ? 3 : 4;
      const cards = [...document.querySelectorAll('[data-card]')];
      return (
        cards.length === esperados &&
        cards.every((c) => !(c.textContent ?? '').includes('Carregando'))
      );
    },
    undefined,
    { timeout: 20_000 },
  );
}

/**
 * A07/A08 (3.3): Home da categoria do titular, sem carregamento. A variante
 * base (A08) omite a etapa de liga e tem três cards; a de competição (A07)
 * tem quatro. As datas relativas ao instante da seed (próximo treino, etapa
 * aberta e itens da agenda) são medidas como máscaras no instante da foto;
 * o restante — resumo, variante, cobranças e estados vazios — fica fora das
 * máscaras, como em A14.
 */
async function abrirInicio(
  pagina: Page,
  caso: CasoVisual,
  chaveDaConta: string,
): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, chaveDaConta);
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(caso.rotaApp);
  await esperarHomeEstavel(pagina);
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);

  const mascaras: MascaraRetangulo[] = [];
  mascaras.push(
    ...(await medirSeVisivel(
      pagina
        .locator('[data-card="proximo-treino"] span')
        .filter({ hasText: /\d{2}\/\d{2}\/\d{4} · \d{2}h\d{2}/ })
        .first(),
      'data e horário do próximo treino (relativos ao instante da seed)',
    )),
  );
  mascaras.push(
    ...(await medirSeVisivel(
      pagina
        .locator('[data-card="etapa-aberta"] span')
        .filter({ hasText: /\d{2}\/\d{2}\/\d{4} · \d{2}h\d{2}/ })
        .first(),
      'data e horário da etapa aberta (relativos ao instante da seed)',
    )),
    ...(await medirSeVisivel(
      pagina.locator('[data-card="etapa-aberta"] span').filter({ hasText: /Responda até/ }).first(),
      'prazo de resposta da etapa aberta (relativo ao instante da seed)',
    )),
  );
  // A agenda varia com o dia da execução: máscara cada item visível, sem
  // cobrir o título do card nem a ação do link Ver agenda.
  mascaras.push(
    ...(await medirTodosSeVisiveis(
      pagina.locator('[data-card="agenda"] ul > li'),
      'item da agenda (título e data relativos ao instante da seed)',
    )),
  );
  return mascaras;
}

/** A18 (3.3): diretório da categoria do titular, sem busca nem filtro aplicados. */
async function abrirClube(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'mascCompTitular');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(caso.rotaApp);
  await expect(pagina.getByText('Comissão técnica')).toBeVisible();
  await expect(pagina.getByRole('link', { name: /Caio Menezes Rocha/ })).toBeVisible();
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

/** A19 (3.3): ficha aberta pela rota direta, com contato de WhatsApp disponível. */
async function abrirFicha(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'mascCompTitular');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(caso.rotaApp);
  await expect(pagina.getByRole('heading', { name: 'Caio Menezes Rocha' })).toBeVisible();
  await expect(pagina.getByRole('link', { name: 'Mandar mensagem no WhatsApp' })).toBeVisible();
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

/**
 * A22 (3.3): perfil do segundo atleta de masc_comp, cuja ficha da massa tem
 * nascimento, posições e preferências fixos (sem camisa nem contato), para
 * a foto não depender do dia da execução.
 */
async function abrirMeuPerfil(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'mascCompSegundo');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(caso.rotaApp);
  await expect(pagina.locator('#perfil-nome')).toHaveValue('Rafael Souza Lima');
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

/** Leva o app ao estado do caso e devolve as máscaras medidas. */
export type RoteiroApp = (pagina: Page, caso: CasoVisual) => Promise<MascaraRetangulo[]>;

export async function capturarApp(
  browser: Browser,
  caso: CasoVisual,
  roteiro?: RoteiroApp,
): Promise<Captura> {
  const contexto = await browser.newContext(opcoesDeContextoVisual(baseUrlDaExecucao()));
  try {
    const pagina = await contexto.newPage();
    let mascaras: MascaraRetangulo[] = [];

    if (roteiro) {
      mascaras = await roteiro(pagina, caso);
    } else if (caso.id === 'a01-boas-vindas') {
      await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
      await pagina.goto('/');
      await expect(
        pagina.getByRole('heading', { name: 'Seu time inteiro na palma da mão.' }),
      ).toBeVisible();
      await esperarEstavel(pagina);
    } else if (caso.id === 'a14-justificar-ausencia') {
      mascaras = await abrirA14(pagina, caso);
    } else if (caso.id === 'a07-inicio-competicao') {
      mascaras = await abrirInicio(pagina, caso, 'mascCompTitular');
    } else if (caso.id === 'a08-inicio-base') {
      mascaras = await abrirInicio(pagina, caso, 'femBaseTitular');
    } else if (caso.id === 'a18-o-clube-membros') {
      mascaras = await abrirClube(pagina, caso);
    } else if (caso.id === 'a19-o-clube-perfil') {
      mascaras = await abrirFicha(pagina, caso);
    } else if (caso.id === 'a22-meu-perfil') {
      mascaras = await abrirMeuPerfil(pagina, caso);
    } else {
      throw new Error(`roteiro de captura do app não escrito para o caso ${caso.id}`);
    }

    const png = await pagina.screenshot({ animations: 'disabled', caret: 'hide' });
    return { png, mascaras, bloqueadas: [], errosDeRecurso: [] };
  } finally {
    await contexto.close();
  }
}

// ---------------------------------------------------------------------------
// Revisão do repo para o manifesto de execução
// ---------------------------------------------------------------------------

function lerTexto(caminho: string): string | null {
  try {
    return readFileSync(caminho, 'utf8');
  } catch {
    return null;
  }
}

/**
 * SHA curto do HEAD quando legível (worktree comum ou ligada). Se a
 * estrutura do .git não resolver, devolve a frase honesta em vez de chutar.
 */
export function lerRevisaoGit(): string {
  try {
    const entradaGit = join(RAIZ_REPO, '.git');
    let dirGit = entradaGit;
    if (statSync(entradaGit).isFile()) {
      const conteudo = lerTexto(entradaGit) ?? '';
      const destino = /^gitdir:\s*(.+)$/m.exec(conteudo)?.[1]?.trim();
      if (!destino) {
        return 'não identificada (worktree sem gitdir legível)';
      }
      dirGit = join(RAIZ_REPO, destino);
    }
    const head = (lerTexto(join(dirGit, 'HEAD')) ?? '').trim();
    const shaDe = (ref: string): string | null => {
      const solta = lerTexto(join(dirGit, ref))?.trim();
      if (solta) {
        return solta;
      }
      const commondir = lerTexto(join(dirGit, 'commondir'))?.trim();
      const base = commondir ? join(dirGit, commondir) : dirGit;
      const daSolta = lerTexto(join(base, ref))?.trim();
      if (daSolta) {
        return daSolta;
      }
      const packed = lerTexto(join(base, 'packed-refs')) ?? '';
      const nomeRef = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`^([0-9a-f]{40}) ${nomeRef}$`, 'm').exec(packed)?.[1] ?? null;
    };
    if (/^[0-9a-f]{40}$/.test(head)) {
      return head.slice(0, 12);
    }
    if (head.startsWith('ref:')) {
      const sha = shaDe(head.slice(4).trim());
      return sha ? sha.slice(0, 12) : 'não identificada (ref sem SHA legível)';
    }
    return 'não identificada (HEAD ilegível)';
  } catch {
    return 'não identificada (sem .git legível)';
  }
}
