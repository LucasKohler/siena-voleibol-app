// Casos transversais de responsividade e navegação compartilhada
// (tarefa 2.2 do change cobertura-e2e-integral): reflow a 320 CSS px,
// alvos de toque da barra inferior, foco visível e ativação por teclado,
// barra visível durante a rolagem sem cobrir o último item, movimento
// reduzido e abertura dos destinos da barra de atleta e de admin —
// Agenda (A09/B08) incluída — sempre pela UI, com heading e item ativo
// como prova, nunca só a URL.
//
// Projetos (web/playwright.config.ts): este spec é o único restrito aos
// projetos novos `chromium-desktop` (1440 × 900) e `webkit-mobile`
// (iPhone 13); no projeto original `chromium` (Pixel 7) ele roda ao lado
// da suíte existente, sem mudar a descoberta dos demais specs. Os
// viewports de 320 px e de 390 × 640 são aplicados dentro dos casos via
// setViewportSize, em qualquer projeto — nos móveis é a prova em contexto
// móvel; no desktop é evidência complementar do mesmo layout.
//
// Login sempre real pela A02, com as contas sintéticas da massa
// (fixtures/dados + admin principal do ambiente), nos contextos do
// próprio projeto — nada de contexto manual sem device, para viewport,
// toque e agente de usuário serem os do projeto em execução. O caso de
// motion reduzido é a exceção deliberada: compara dois contextos novos
// (padrão × reducedMotion) sob o mesmo navegador do projeto, porque a
// preferência é do contexto, não da página.
//
// Como rodar (runner com a stack descartável; o WebKit exige o navegador
// do lockfile instalado localmente, ver docs/testes-e2e.md):
//   powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/responsividade-navegacao.spec.ts
//   powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/responsividade-navegacao.spec.ts --project=chromium-desktop
//   powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/responsividade-navegacao.spec.ts --project=webkit-mobile
//
// Evidências: capturas de tela anexadas aos casos de reflow a 320 px,
// de foco por teclado e do fim da rolagem no Clube (sanitizadas por
// construção: só dados sintéticos da massa); traces/screenshots de
// falha ficam no diretório da execução do runner. Os vínculos da matriz
// (e2e/matriz/cobertura/) apontam só para os cenários que estes
// casos demonstram de fato — o ponto de pendência da barra e os ramos
// históricos de módulos indisponíveis não são exercitados aqui.

import { expect, test, type Page } from '@playwright/test';

import { resolverConta } from './fixtures/papeis';

interface Destino {
  rotulo: string;
  rota: string;
  heading: string;
}

const DESTINOS_ATLETA: Destino[] = [
  { rotulo: 'Início', rota: '/inicio', heading: 'José' },
  { rotulo: 'Agenda', rota: '/agenda', heading: 'Agenda' },
  { rotulo: 'Treino', rota: '/treino', heading: 'Treino' },
  { rotulo: 'Convocações', rota: '/convocacoes', heading: 'Convocações' },
  { rotulo: 'Cobranças', rota: '/cobrancas', heading: 'Cobranças' },
];

const DESTINOS_ADMIN: Destino[] = [
  { rotulo: 'Painel', rota: '/admin', heading: 'Painel' },
  { rotulo: 'Agenda', rota: '/admin/agenda', heading: 'Agenda' },
  { rotulo: 'Treinos', rota: '/admin/treinos', heading: 'Treinos' },
  { rotulo: 'Convocações', rota: '/admin/convocacoes', heading: 'Convocações' },
  { rotulo: 'Financeiro', rota: '/admin/financeiro', heading: 'Financeiro' },
];

function barra(page: Page) {
  return page.getByRole('navigation', { name: 'Navegação principal' });
}

/** Login real pela A02; resolve quando a URL saiu de /login. */
async function entrar(page: Page, chave: string): Promise<void> {
  const conta = resolverConta(chave);
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await page.getByLabel('E-mail ou telefone').fill(conta.identificador);
  await page.getByLabel('Senha', { exact: true }).fill(conta.senha);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
}

async function headingVisivel(page: Page, nome: string) {
  const heading = page.getByRole('heading', { level: 1, name: nome });
  await expect(heading).toBeVisible();
  return heading;
}

/**
 * Contrato da casca nos cinco destinos: ordem e hrefs dos itens, cada
 * alvo com pelo menos 44 × 44 px, barra sticky e exatamente um item
 * ativo — o esperado — com aria-current="page" e a cor Carmim do
 * design system (text-carmim-600 = #B3122E).
 */
async function conferirBarra(page: Page, destinos: Destino[], rotuloAtivo: string): Promise<void> {
  const nav = barra(page);
  await expect(nav).toBeVisible();

  const itens = await nav.evaluate((elementoNav) => {
    const links = [...elementoNav.querySelectorAll('a')];
    const spans = (el: HTMLAnchorElement) =>
      [...el.querySelectorAll(':scope > span')];
    return {
      position: getComputedStyle(elementoNav).position,
      itens: links.map((link) => {
        const caixa = link.getBoundingClientRect();
        return {
          href: link.getAttribute('href'),
          rotulo:
            spans(link).at(-1)?.textContent?.trim() ?? link.textContent.trim(),
          largura: caixa.width,
          altura: caixa.height,
          ariaCurrent: link.getAttribute('aria-current'),
          classes: link.className,
          cor: getComputedStyle(link).color,
        };
      }),
    };
  });

  expect(itens.position, 'barra inferior precisa ser sticky').toBe('sticky');
  expect(itens.itens.map((i) => i.rotulo)).toEqual(destinos.map((d) => d.rotulo));
  expect(itens.itens.map((i) => i.href)).toEqual(destinos.map((d) => d.rota));
  for (const item of itens.itens) {
    expect(item.largura, `${item.rotulo}: largura de toque`).toBeGreaterThanOrEqual(44);
    expect(item.altura, `${item.rotulo}: altura de toque`).toBeGreaterThanOrEqual(44);
  }

  const ativos = itens.itens.filter((i) => i.ariaCurrent === 'page');
  expect(ativos, 'exatamente um item ativo na barra').toHaveLength(1);
  expect(ativos[0].rotulo).toBe(rotuloAtivo);
  expect(ativos[0].classes).toContain('text-carmim-600');
  expect(ativos[0].cor, 'item ativo em Carmim 600 (#B3122E)').toBe('rgb(179, 18, 46)');
}

/** Clica num destino da barra pela UI e prova a abertura por heading + item ativo. */
async function abrirDestinoPelaBarra(page: Page, destino: Destino): Promise<void> {
  await barra(page).getByRole('link', { name: destino.rotulo, exact: true }).click();
  await headingVisivel(page, destino.heading);
  expect(new URL(page.url()).pathname).toBe(destino.rota);
}

async function semRolagemHorizontal(page: Page): Promise<void> {
  const medidas = await page.evaluate(() => ({
    larguraInterna: window.innerWidth,
    larguraDocumento: document.documentElement.scrollWidth,
    larguraCorpo: document.body.scrollWidth,
  }));
  expect(
    medidas.larguraDocumento,
    `documento maior que o viewport de ${medidas.larguraInterna}px`,
  ).toBeLessThanOrEqual(medidas.larguraInterna + 1);
  expect(
    medidas.larguraCorpo,
    `corpo maior que o viewport de ${medidas.larguraInterna}px`,
  ).toBeLessThanOrEqual(medidas.larguraInterna + 1);
}

async function anexarCaptura(page: Page, nome: string): Promise<void> {
  const png = await page.screenshot();
  await test.info().attach(nome, { body: png, contentType: 'image/png' });
}

test('2.2 atleta: barra inferior abre os cinco destinos com item ativo e alvos de 44px', async ({ page }) => {
  await entrar(page, 'mascCompTitular');
  await headingVisivel(page, 'José');
  await conferirBarra(page, DESTINOS_ATLETA, 'Início');

  // Ordem de clique fora da inicial: cada parada prova heading próprio
  // e o item correspondente marcado na barra.
  const sequencia = [
    DESTINOS_ATLETA[1],
    DESTINOS_ATLETA[2],
    DESTINOS_ATLETA[3],
    DESTINOS_ATLETA[4],
    DESTINOS_ATLETA[0],
  ];
  for (const destino of sequencia) {
    await abrirDestinoPelaBarra(page, destino);
    await conferirBarra(page, DESTINOS_ATLETA, destino.rotulo);
  }
});

test('2.2 admin: barra inferior abre os cinco destinos com item ativo e alvos de 44px', async ({ page }) => {
  await entrar(page, 'adminPrincipal');
  await headingVisivel(page, 'Painel');
  await conferirBarra(page, DESTINOS_ADMIN, 'Painel');

  const sequencia = [
    DESTINOS_ADMIN[1],
    DESTINOS_ADMIN[2],
    DESTINOS_ADMIN[3],
    DESTINOS_ADMIN[4],
    DESTINOS_ADMIN[0],
  ];
  for (const destino of sequencia) {
    await abrirDestinoPelaBarra(page, destino);
    await conferirBarra(page, DESTINOS_ADMIN, destino.rotulo);
  }
});

test('2.2 reflow a 320px no atleta: Início e Cobranças sem rolagem horizontal', async ({ page }) => {
  await entrar(page, 'mascCompTitular');
  await headingVisivel(page, 'José');

  await page.setViewportSize({ width: 320, height: 700 });
  await page.reload();
  await headingVisivel(page, 'José');
  expect(await page.evaluate(() => window.innerWidth)).toBe(320);
  await semRolagemHorizontal(page);
  await conferirBarra(page, DESTINOS_ATLETA, 'Início');
  await anexarCaptura(page, 'atleta em 320px — Início');

  // A barra continua utilizável a 320 px: Cobranças abre com o conteúdo
  // real da massa (título sintético da cobrança aberta do titular).
  await abrirDestinoPelaBarra(page, DESTINOS_ATLETA[4]);
  await semRolagemHorizontal(page);
  await expect(page.getByText('Mensalidade E2E', { exact: true }).first()).toBeVisible();
  await conferirBarra(page, DESTINOS_ATLETA, 'Cobranças');
  await anexarCaptura(page, 'atleta em 320px — Cobranças');
});

test('2.2 reflow a 320px no admin: Painel e Agenda sem rolagem horizontal', async ({ page }) => {
  await entrar(page, 'adminPrincipal');
  await headingVisivel(page, 'Painel');

  await page.setViewportSize({ width: 320, height: 700 });
  await page.reload();
  await headingVisivel(page, 'Painel');
  expect(await page.evaluate(() => window.innerWidth)).toBe(320);
  await semRolagemHorizontal(page);
  await conferirBarra(page, DESTINOS_ADMIN, 'Painel');
  await anexarCaptura(page, 'admin em 320px — Painel');

  await abrirDestinoPelaBarra(page, DESTINOS_ADMIN[1]);
  await semRolagemHorizontal(page);
  await expect(
    page.getByRole('link', { name: 'Novo evento', exact: true }),
  ).toBeVisible();
  await conferirBarra(page, DESTINOS_ADMIN, 'Agenda');
  await anexarCaptura(page, 'admin em 320px — Agenda (B08)');
});

test('2.2 botão pílula: ação inline Marcar lidas em A21 usa rounded-full com alvo de 44px', async ({ page }) => {
  await entrar(page, 'mascCompTitular');
  await headingVisivel(page, 'José');
  await page.goto('/notificacoes');
  await headingVisivel(page, 'Notificações');

  const acao = page.getByRole('button', { name: 'Marcar lidas', exact: true });
  await expect(acao).toBeVisible();
  const estilo = await acao.evaluate((elemento) => {
    const caixa = elemento.getBoundingClientRect();
    const computado = getComputedStyle(elemento);
    return {
      classes: elemento.className,
      altura: caixa.height,
      raio: Number.parseFloat(computado.borderTopLeftRadius),
    };
  });
  expect(estilo.classes).toContain('rounded-full');
  expect(estilo.classes).not.toContain('rounded-md');
  expect(estilo.classes).toContain('min-h-[44px]');
  expect(estilo.classes).toContain('siena-press');
  expect(
    Math.round(estilo.altura),
    'alvo de toque de 44px (tolerância sub-pixel)',
  ).toBeGreaterThanOrEqual(44);
  expect(estilo.raio).toBeGreaterThanOrEqual(estilo.altura / 2);
});

test('2.2 data: formulário de evento do admin aceita e exibe dd/mm/aaaa', async ({ page }) => {
  await entrar(page, 'adminPrincipal');
  await headingVisivel(page, 'Painel');
  await page.goto('/admin/agenda/novo-evento');
  await expect(page.getByRole('heading', { level: 1, name: 'Novo evento' })).toBeVisible();
  const formulario = page.getByRole('form', { name: 'Novo evento' });
  await expect(formulario).toBeVisible();

  const campoData = formulario.getByLabel('Data', { exact: true });
  await expect(campoData).toHaveAttribute('type', 'text');
  await expect(campoData).toHaveAttribute('inputmode', 'numeric');
  await expect(campoData).toHaveAttribute('placeholder', 'dd/mm/aaaa');
  await expect(campoData).toHaveValue('');
  await campoData.fill('05032030');
  await expect(campoData).toHaveValue('05/03/2030');
  const valorDaData = await campoData.inputValue();
  expect(valorDaData).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
  expect(valorDaData).not.toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test('2.2 horário: formulário de evento do admin exibe HHhMM em 24h', async ({ page }) => {
  await entrar(page, 'adminPrincipal');
  await headingVisivel(page, 'Painel');
  await page.goto('/admin/agenda/novo-evento');
  await expect(page.getByRole('heading', { level: 1, name: 'Novo evento' })).toBeVisible();
  const formulario = page.getByRole('form', { name: 'Novo evento' });
  await expect(formulario).toBeVisible();

  const campoHora = formulario.getByLabel('Horário', { exact: true });
  await expect(campoHora).toHaveAttribute('type', 'text');
  await expect(campoHora).toHaveAttribute('inputmode', 'numeric');
  await expect(campoHora).toHaveAttribute('placeholder', 'HHhMM');
  await expect(campoHora).toHaveValue('');
  await campoHora.fill('1930');
  await expect(campoHora).toHaveValue('19h30');
  expect(await campoHora.inputValue()).not.toMatch(/AM|PM/i);
  await campoHora.fill('0800');
  await expect(campoHora).toHaveValue('08h00');
  expect(await campoHora.inputValue()).not.toMatch(/AM|PM/i);
});

test('2.2 teclado: foco visível na barra ativa a Agenda do atleta por Enter', async ({ page }) => {
  await entrar(page, 'mascCompTitular');
  await headingVisivel(page, 'José');

  // Tab até o foco cair no link Agenda da barra: a ordem de tablatura
  // é a do DOM (cabeçalho, conteúdo, barra por último), então o laço é
  // limitado mas folgado para os atalhos reais da Home. O critério de
  // parada é o próprio locator da barra — um link /agenda do conteúdo
  // da Home, fora do nav, não encerra o laço nem é confundido com ele.
  // A barra renderiza tabIndex={0} nos links disponíveis: sem isso o
  // WebKit salta links na tabulação nativa, e o Tab real (não uma
  // variante) precisa alcançá-los nos três projetos.
  const linkAgendaDaBarra = barra(page).getByRole('link', { name: 'Agenda', exact: true });
  let focadoNaBarra = false;
  for (let tentativa = 0; tentativa < 80 && !focadoNaBarra; tentativa += 1) {
    await page.keyboard.press('Tab');
    focadoNaBarra = await linkAgendaDaBarra.evaluate(
      (elemento) => document.activeElement === elemento,
    );
  }
  expect(
    focadoNaBarra,
    'Tab precisa alcançar o link Agenda da barra pelo próprio locator',
  ).toBe(true);
  await expect(linkAgendaDaBarra).toBeFocused();

  const foco = await page.evaluate(() => {
    const ativo = document.activeElement as HTMLAnchorElement;
    const estilo = getComputedStyle(ativo);
    const caixa = ativo.getBoundingClientRect();
    return {
      ehLinkDaBarra: ativo.closest('nav')?.getAttribute('aria-label') === 'Navegação principal',
      focoVisivel: ativo.matches(':focus-visible'),
      outlineStyle: estilo.outlineStyle,
      outlineWidth: estilo.outlineWidth,
      boxShadow: estilo.boxShadow,
      dentroDoViewport:
        caixa.left >= 0 &&
        caixa.top >= 0 &&
        caixa.right <= window.innerWidth &&
        caixa.bottom <= window.innerHeight,
    };
  });
  expect(foco.ehLinkDaBarra).toBe(true);
  expect(foco.focoVisivel, 'foco por teclado precisa ser :focus-visible').toBe(true);
  expect(foco.dentroDoViewport, 'item focado precisa estar no viewport').toBe(true);
  const anelVisivel =
    (foco.outlineStyle !== 'none' && foco.outlineWidth !== '0px') ||
    foco.boxShadow !== 'none';
  expect(
    anelVisivel,
    `anel de foco visível (outline ${foco.outlineStyle} ${foco.outlineWidth}, shadow ${foco.boxShadow})`,
  ).toBe(true);
  await anexarCaptura(page, 'foco visível no link Agenda da barra');

  await page.keyboard.press('Enter');
  await headingVisivel(page, 'Agenda');
  expect(new URL(page.url()).pathname).toBe('/agenda');
  await conferirBarra(page, DESTINOS_ATLETA, 'Agenda');
});

test('2.2 barra visível na rolagem: último item do Clube fica fora da barra e abre a ficha', async ({ page }) => {
  await entrar(page, 'mascCompTitular');
  await page.goto('/clube');
  await headingVisivel(page, 'A.E. Siena Voleibol');

  // Viewport curto dos dois só para a lista do Clube passar do fim da
  // tela em qualquer projeto (inclusive no desktop 1440 × 900).
  await page.setViewportSize({ width: 390, height: 640 });
  await page.reload();
  await headingVisivel(page, 'A.E. Siena Voleibol');

  const linksAtletas = page.locator('a[href^="/clube/membros/atleta/"]');
  // O h1 pode aparecer antes de a lista terminar de carregar (WebKit):
  // esperar o estado da lista por asserção retryável antes de obter a
  // última linha, em vez de uma contagem única imediata.
  await expect
    .poll(async () => linksAtletas.count(), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(2);
  const ultimo = linksAtletas.last();
  await expect(ultimo).toBeVisible();
  // Parte semântica de nome do card (components/clube/pagina-clube.tsx):
  // o primeiro span dentro do contêiner flex-col é o nome exibido do
  // atleta. O avatar aria-hidden traz só as iniciais (ex.: "RL") e a
  // segunda linha é a posição — nenhuma das duas é o nome da ficha.
  // textContent (não innerText) porque o nome pode truncar no card.
  const elementoNome = ultimo.locator('span.flex-col > span').first();
  await expect(elementoNome).toBeVisible();
  const nomeEsperado = (await elementoNome.textContent())?.trim() ?? '';
  expect(nomeEsperado.length).toBeGreaterThan(0);

  const rolavel = await page.evaluate(
    () => document.documentElement.scrollHeight > window.innerHeight,
  );
  expect(rolavel, 'a lista do Clube precisa passar do viewport para rolar').toBe(true);

  // Durante a rolagem (meio do documento), a barra sticky continua
  // inteira dentro do viewport, colada na base.
  await page.evaluate(() => {
    const documento = document.documentElement;
    window.scrollTo(0, (documento.scrollHeight - documento.clientHeight) / 2);
  });
  const barraNoMeio = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Navegação principal"]');
    const caixa = nav?.getBoundingClientRect();
    return caixa
      ? { topo: caixa.top, base: caixa.bottom, alturaViewport: window.innerHeight }
      : null;
  });
  expect(barraNoMeio).not.toBeNull();
  expect(barraNoMeio!.topo).toBeGreaterThanOrEqual(0);
  expect(Math.abs(barraNoMeio!.base - barraNoMeio!.alturaViewport)).toBeLessThanOrEqual(1);

  // No fim da rolagem, o último item do elenco está acima da caixa da
  // barra e é o alvo do ponto no seu centro (elementFromPoint).
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  const fim = await page.evaluate(() => {
    const links = [...document.querySelectorAll('a[href^="/clube/membros/atleta/"]')];
    const ultimo = links.at(-1);
    const nav = document.querySelector('nav[aria-label="Navegação principal"]');
    if (!ultimo || !nav) return null;
    const caixaItem = ultimo.getBoundingClientRect();
    const caixaBarra = nav.getBoundingClientRect();
    const centroX = caixaItem.left + caixaItem.width / 2;
    const centroY = caixaItem.top + caixaItem.height / 2;
    const documento = document.documentElement;
    return {
      href: ultimo.getAttribute('href'),
      baseItem: caixaItem.bottom,
      topoBarra: caixaBarra.top,
      baseBarra: caixaBarra.bottom,
      alturaViewport: window.innerHeight,
      noFim: window.scrollY + documento.clientHeight >= documento.scrollHeight - 2,
      alvoDoCentroEhOItem:
        document.elementFromPoint(centroX, centroY)?.closest('a') === ultimo,
    };
  });
  expect(fim).not.toBeNull();
  expect(fim!.noFim, 'a rolagem precisa ter chegado ao fim do documento').toBe(true);
  expect(fim!.baseBarra).toBeLessThanOrEqual(fim!.alturaViewport + 1);
  expect(
    fim!.baseItem,
    'último item precisa terminar fora (acima) da caixa da barra',
  ).toBeLessThanOrEqual(fim!.topoBarra + 1);
  expect(fim!.alvoDoCentroEhOItem, 'o centro do último item não pode estar coberto').toBe(true);
  await anexarCaptura(page, 'fim da rolagem no Clube — último item acima da barra');

  await ultimo.click();
  // No layout pós-Stitch o clique no card abre a ficha (A19) em BottomSheet
  // sobre o diretório (A18), mantendo a URL em /clube; a rota direta da ficha
  // continua valendo para links abertos fora do app.
  expect(new URL(page.url()).pathname).toBe('/clube');
  const folhaDaFicha = page.getByRole('dialog', { name: 'Ficha do membro' });
  await expect(folhaDaFicha).toBeVisible();
  await expect(
    folhaDaFicha.getByRole('heading', { level: 1, name: nomeEsperado }),
  ).toBeVisible();
  await expect(
    folhaDaFicha.getByRole('button', { name: 'Voltar ao diretório', exact: true }),
  ).toBeVisible();
});

test('2.2 motion reduzido: pressionar item da barra não desloca (contexto reduzido) e desloca no padrão', async ({
  browser,
  baseURL,
}) => {
  async function transformoAoPressionar(reducedMotion: 'reduce' | 'no-preference') {
    const contexto = await browser.newContext({
      baseURL: baseURL ?? undefined,
      viewport: { width: 390, height: 844 },
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
      reducedMotion,
    });
    try {
      const pagina = await contexto.newPage();
      await entrar(pagina, 'mascCompTitular');
      await headingVisivel(pagina, 'José');

      const link = barra(pagina).getByRole('link', { name: 'Agenda', exact: true });
      await link.scrollIntoViewIfNeeded();
      const caixa = await link.boundingBox();
      expect(caixa).not.toBeNull();

      await pagina.mouse.move(caixa!.x + caixa!.width / 2, caixa!.y + caixa!.height / 2);
      await pagina.mouse.down();
      // Tempo de sobra sobre a transição de 130ms do .siena-press para
      // ler o estado assentado do :active, não um quadro do caminho.
      await pagina.waitForTimeout(300);
      const leitura = await pagina.evaluate(() => {
        const ativo = document.querySelector<HTMLAnchorElement>(
          'nav[aria-label="Navegação principal"] a[href="/agenda"]',
        );
        if (!ativo) return null;
        const estilo = getComputedStyle(ativo);
        return {
          estaPressionado: ativo.matches(':active'),
          transform: estilo.transform,
          duracaoTransicao: estilo.transitionDuration,
          reduzDisponivel: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        };
      });
      await pagina.mouse.up();
      expect(leitura).not.toBeNull();
      return leitura!;
    } finally {
      await contexto.close();
    }
  }

  // Sem preferência: o :active do .siena-press escala o item (0.972).
  const padrao = await transformoAoPressionar('no-preference');
  expect(padrao.reduzDisponivel).toBe(false);
  expect(padrao.estaPressionado).toBe(true);
  const escalaPadrao = /matrix\(([\d.]+)/.exec(padrao.transform)?.[1];
  expect(escalaPadrao, `transform ao pressionar no padrão: ${padrao.transform}`).toBeTruthy();
  expect(Number(escalaPadrao)).toBeCloseTo(0.972, 2);

  // Com movimento reduzido: o mesmo pressionar não desloca nem escala
  // (a regra capa o transform do :active e a transição em 120ms) — é o
  // comportamento observável da media query, não só a presença dela.
  const reduzido = await transformoAoPressionar('reduce');
  expect(reduzido.reduzDisponivel).toBe(true);
  expect(reduzido.estaPressionado).toBe(true);
  expect(reduzido.transform, 'pressionado com motion reduzido não pode deslocar').toBe('none');
  const primeiraDuracao = Number.parseFloat(reduzido.duracaoTransicao.split(',')[0]);
  expect(primeiraDuracao).toBeLessThanOrEqual(0.12);
});

test('2.2 layout raiz: pt-BR, coluna de 390px centrada e sem fonte de terceiros', async ({ page }) => {
  await entrar(page, 'mascCompTitular');
  await headingVisivel(page, 'José');

  // O Next 16 reconcilia os metadados do <head> no cliente: durante a
  // navegação para /inicio o <meta name="viewport"> do SSR é removido e
  // reinserido junto com o theme-color. As asserções auto-retentivas abaixo
  // aguardam o estado assentado do DOM sem enfraquecer o valor exigido.
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /width=device-width/,
  );
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    'content',
    '#F7F3EF',
  );

  // O HTML SSR bruto de /inicio (com a sessão do login, sem hidratação)
  // também precisa entregar os metadados: aguardar a reconciliação no
  // cliente não pode mascarar ausência no servidor.
  const respostaSsr = await page.context().request.get('/inicio', { maxRedirects: 0 });
  expect(respostaSsr.status(), 'SSR de /inicio precisa responder 200 sem redirecionar').toBe(200);
  expect(new URL(respostaSsr.url()).pathname, 'SSR precisa permanecer na rota /inicio').toBe(
    '/inicio',
  );
  const htmlSsr = await respostaSsr.text();
  const metasSsr = (nome: string) =>
    [...htmlSsr.matchAll(/<meta\b[^>]*>/gi)]
      .map((m) => m[0])
      .filter((tag) => new RegExp(`\\sname=["']${nome}["']`, 'i').test(tag));
  const viewportSsr = metasSsr('viewport');
  expect(
    viewportSsr.some((tag) => /\scontent=["'][^"']*width=device-width/i.test(tag)),
    `SSR de /inicio precisa conter meta viewport com width=device-width: ${viewportSsr.join(' | ')}`,
  ).toBe(true);
  const themeColorSsr = metasSsr('theme-color');
  expect(
    themeColorSsr.some((tag) => /\scontent=["']#F7F3EF["']/i.test(tag)),
    `SSR de /inicio precisa conter meta theme-color com #F7F3EF: ${themeColorSsr.join(' | ')}`,
  ).toBe(true);

  const documento = await page.evaluate(() => {
    // Coluna de web/app/layout.tsx (max-w-[390px] mx-auto), localizada
    // pelo seletor estável da casca ligado ao conteúdo — precisa conter
    // o main e a barra — em vez de `body > div`, que pode selecionar um
    // nó de largura zero anterior à coluna efetiva.
    const coluna = document.querySelector(
      'div[class*="max-w-[390px]"]:has(main, nav[aria-label="Navegação principal"])',
    );
    const caixa = coluna?.getBoundingClientRect();
    return {
      lang: document.documentElement.lang,
      fontesDeTerceiros: [...document.querySelectorAll<HTMLLinkElement>('link[href]')]
        .map((link) => link.href)
        .filter(
          (href) => href.includes('fonts.googleapis.com') || href.includes('fonts.gstatic.com'),
        ),
      fonteDoCorpo: getComputedStyle(document.body).fontFamily,
      coluna: caixa ? { x: caixa.x, largura: caixa.width } : null,
      contemMain: coluna !== null && coluna.querySelector('main') !== null,
      contemBarra:
        coluna !== null &&
        coluna.querySelector('nav[aria-label="Navegação principal"]') !== null,
      larguraInterna: window.innerWidth,
    };
  });

  expect(documento.lang).toBe('pt-BR');
  expect(documento.fontesDeTerceiros).toEqual([]);
  expect(documento.fonteDoCorpo).toContain('Plus Jakarta Sans');

  expect(documento.coluna).not.toBeNull();
  expect(documento.contemMain, 'a coluna precisa conter o main da página').toBe(true);
  expect(documento.contemBarra, 'a coluna precisa conter a barra inferior').toBe(true);
  const larguraEsperada = Math.min(390, documento.larguraInterna);
  expect(Math.abs(documento.coluna!.largura - larguraEsperada)).toBeLessThanOrEqual(1);
  expect(Math.abs(documento.coluna!.x - (documento.larguraInterna - larguraEsperada) / 2)).toBeLessThanOrEqual(1);
});
