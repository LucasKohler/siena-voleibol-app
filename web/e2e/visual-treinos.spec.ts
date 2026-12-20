// Pilotos visuais de treinos-e-presenca (lote 4.1): A13 e B03.
//
// Cada caso nasce neste arquivo, com o roteiro e o teste juntos, como pede o
// comentário de visual/casos.ts. O A14 já é piloto aprovado em visual.spec.ts
// e não é recriado aqui. As sessões fixas de 2030 são criadas pelas APIs reais
// no início do roteiro: assim os PNGs não dependem do dia da seed. A faixa de
// sessões de B03 é mascarada porque as demais datas daquela lista vêm da seed.

import { expect, type Browser, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  capturarPreferenciaDoAdmin,
  limparContasDescartaveisCriadas,
  registrarTreinoDescartavel,
  restaurarPreferenciaDoAdmin,
} from './fixtures/cadastros';
import { abrirSessao, resolverConta, testComPapeis } from './fixtures/papeis';
import {
  criarTreino,
  detalheDoAtleta,
  responderTreino,
} from './fixtures/treinos';
import {
  INSTANTE_VISUAL_FIXO,
  LARGURA_VISUAL,
  DIR_BASELINES,
  RAIZ_REPO,
  type CasoVisual,
  type MascaraRetangulo,
} from './visual/casos';
import { lerRevisaoGit, sha256 } from './visual/capturar';
import { executarCasoVisual } from './visual/executar';

const test = testComPapeis;

test.afterEach(() => {
  limparContasDescartaveisCriadas();
});

test.afterAll(() => {
  limparContasDescartaveisCriadas();
});

const TITULO_A13 = 'Treino Visual A13';
const TITULO_B03 = 'Treino Visual B03';
const DATA_A13 = '2030-04-04';
const DATA_B03 = '2030-04-11';

const CASO_A13: CasoVisual = {
  id: 'a13-treino-presenca',
  tela: 'A13',
  estado:
    'treino fixo de 2030-04-04 19h30 com três confirmações, um pendente, 75% confirmados e lista de confirmados recolhida',
  exportacao: 'screens/a13-treino-presenca/TreinoPresenca.html',
  rotaApp: '/treino?treino=<sessão fixa criada no roteiro>',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B03: CasoVisual = {
  id: 'b03-admin-treinos',
  tela: 'B03',
  estado:
    'sessão fixa de 2030-04-11 19h30 selecionada no acompanhamento do admin, com duas confirmações, uma ausência justificada e um pendente',
  exportacao: 'screens/b03-admin-treinos/AdminTreinos.html',
  rotaApp: '/admin/treinos?category_id=masc_comp',
  mascarasPlanejadas: [
    'faixa horizontal de treinos da categoria (as demais sessões têm datas relativas à seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

function pedidoVisual(titulo: string, data: string, local: string) {
  return {
    categoria: 'masc_comp',
    titulo,
    data,
    hora_inicio: '19:30',
    hora_fim: '21:00',
    local,
  };
}

async function criarSessaoFixa(
  browser: Browser,
  titulo: string,
  data: string,
  local: string,
): Promise<string> {
  const admin = await abrirSessao(browser, 'adminPrincipal');
  try {
    const criados = await criarTreino(
      admin.pagina,
      pedidoVisual(titulo, data, local),
      `visual-4.1-${data}`,
    );
    for (const criado of criados) {
      registrarTreinoDescartavel(criado.id);
    }
    if (criados.length !== 1) {
      throw new Error(
        `visual 4.1: criação de treino fixo devolveu ${criados.length} sessões (esperado 1)`,
      );
    }
    return criados[0].id;
  } finally {
    await admin.contexto.close();
  }
}

async function garantirResposta(
  browser: Browser,
  chave: string,
  treinoId: string,
  estado: 'going' | 'absent',
  motivo?: string,
  observacao?: string,
): Promise<void> {
  const atleta = await abrirSessao(browser, chave);
  try {
    const detalhe = await detalheDoAtleta(atleta.pagina, treinoId);
    const resposta = detalhe.resposta as { estado?: string; revisao?: number } | undefined;
    if (resposta?.estado === estado) {
      return;
    }
    const leitura = await responderTreino(atleta.pagina, treinoId, {
      estado,
      revisao: resposta?.revisao ?? 0,
      ...(estado === 'absent' ? { motivo, observacao } : {}),
    });
    expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  } finally {
    await atleta.contexto.close();
  }
}

async function entrarNaPagina(pagina: Page, chave: string): Promise<void> {
  const conta = resolverConta(chave);
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(conta.identificador);
  await pagina.getByLabel('Senha', { exact: true }).fill(conta.senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
}

async function esperarTelaEstavel(pagina: Page): Promise<void> {
  await pagina.waitForLoadState('networkidle');
  await pagina.evaluate(async () => {
    await document.fonts.ready;
  });
  await pagina.evaluate(() => window.scrollTo(0, 0));
}

async function prepararA13(pagina: Page): Promise<MascaraRetangulo[]> {
  const browser = pagina.context().browser();
  if (!browser) {
    throw new Error('navegador ausente no roteiro visual de A13');
  }
  const treinoId = await criarSessaoFixa(
    browser,
    TITULO_A13,
    DATA_A13,
    'Ginásio Visual A13',
  );
  await garantirResposta(browser, 'mascCompTitular', treinoId, 'going');
  await garantirResposta(browser, 'mascCompSegundo', treinoId, 'going');
  await garantirResposta(browser, 'mascCompTelefone', treinoId, 'going');

  await entrarNaPagina(pagina, 'mascCompTitular');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(`/treino?treino=${encodeURIComponent(treinoId)}`);
  await expect(
    pagina.getByRole('region', { name: 'Treino selecionado' }),
  ).toContainText(TITULO_A13);
  const distribuicao = pagina.getByRole('region', { name: 'Distribuição de respostas' });
  await expect(distribuicao.locator('[data-contador="going"]')).toHaveText('3');
  await expect(distribuicao.locator('[data-contador="absent"]')).toHaveText('0');
  await expect(distribuicao.locator('[data-contador="pending"]')).toHaveText('1');
  await expect(distribuicao.getByRole('img')).toHaveAccessibleName(
    '75% confirmados, 0% ausentes, 25% sem resposta.',
  );
  await expect(pagina.getByRole('button', { name: 'Ver lista' })).toBeVisible();
  const semana = pagina.getByRole('region', { name: 'Semana do treino' });
  await expect(semana).toBeVisible();
  const dias = pagina.getByRole('group', { name: 'Dias da semana' });
  const botoesDosDias = dias.getByRole('button');
  await expect(botoesDosDias).toHaveCount(7);
  const caixaDias = await dias.boundingBox();
  if (!caixaDias) {
    throw new Error('faixa semanal de A13 sem retângulo para conferir');
  }
  expect(caixaDias.x).toBeGreaterThanOrEqual(0);
  expect(caixaDias.x + caixaDias.width).toBeLessThanOrEqual(LARGURA_VISUAL + 0.5);
  const rolagemDias = await dias.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    overflowX: getComputedStyle(el).overflowX,
  }));
  expect(rolagemDias.overflowX).not.toBe('scroll');
  expect(rolagemDias.scrollWidth).toBeLessThanOrEqual(rolagemDias.clientWidth + 1);
  const datasDosDias = await botoesDosDias.evaluateAll((lista) =>
    lista.map((el) => (el as HTMLElement).dataset.dia ?? ''),
  );
  expect(datasDosDias).toEqual([
    '2030-04-01',
    '2030-04-02',
    '2030-04-03',
    '2030-04-04',
    '2030-04-05',
    '2030-04-06',
    '2030-04-07',
  ]);
  for (let i = 0; i < 7; i += 1) {
    const botao = botoesDosDias.nth(i);
    await expect(botao).toBeVisible();
    const caixa = await botao.boundingBox();
    if (!caixa) {
      throw new Error(`dia ${i} da faixa de A13 sem retângulo`);
    }
    expect(caixa.x).toBeGreaterThanOrEqual(caixaDias.x - 1);
    expect(caixa.x + caixa.width).toBeLessThanOrEqual(
      caixaDias.x + caixaDias.width + 1,
    );
    expect(caixa.width).toBeGreaterThanOrEqual(44);
    expect(caixa.height).toBeGreaterThanOrEqual(44);
    const conteudo = await botao.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(conteudo.scrollWidth).toBeLessThanOrEqual(conteudo.clientWidth + 1);
    expect(conteudo.scrollHeight).toBeLessThanOrEqual(conteudo.clientHeight + 1);
  }
  await esperarTelaEstavel(pagina);
  return [];
}

async function prepararB03(pagina: Page): Promise<MascaraRetangulo[]> {
  const browser = pagina.context().browser();
  if (!browser) {
    throw new Error('navegador ausente no roteiro visual de B03');
  }
  const treinoId = await criarSessaoFixa(
    browser,
    TITULO_B03,
    DATA_B03,
    'Ginásio Visual B03',
  );
  await garantirResposta(
    browser,
    'mascCompTitular',
    treinoId,
    'absent',
    'estudos',
    'Prova final da faculdade, saio às 20h30.',
  );
  await garantirResposta(browser, 'mascCompSegundo', treinoId, 'going');
  await garantirResposta(browser, 'mascCompTelefone', treinoId, 'going');

  await entrarNaPagina(pagina, 'adminPrincipal');
  const preferenciaAdmin = await capturarPreferenciaDoAdmin(pagina);
  try {
    await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
    await pagina.goto('/admin/treinos?category_id=masc_comp');
    await expect(pagina.getByRole('button', { name: 'Novo treino' })).toBeVisible();
    const faixa = pagina.getByRole('group', { name: 'Treinos da categoria' });
    await expect(faixa).toBeVisible();
    const caixaFaixa = await faixa.boundingBox();
    if (!caixaFaixa) {
      throw new Error('faixa de treinos de B03 sem retângulo');
    }
    expect(caixaFaixa.x).toBeGreaterThanOrEqual(0);
    expect(caixaFaixa.x + caixaFaixa.width).toBeLessThanOrEqual(
      LARGURA_VISUAL + 0.5,
    );
    const estiloDaFaixa = await faixa.evaluate((el) => ({
      overflowX: getComputedStyle(el).overflowX,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(['auto', 'scroll']).toContain(estiloDaFaixa.overflowX);
    const botoesDaFaixa = faixa.getByRole('button');
    const totalDeSessoes = await botoesDaFaixa.count();
    expect(totalDeSessoes).toBeGreaterThan(1);
    for (let i = 0; i < totalDeSessoes; i += 1) {
      const botao = botoesDaFaixa.nth(i);
      await botao.scrollIntoViewIfNeeded();
      await expect(botao).toBeVisible();
      const caixa = await botao.boundingBox();
      if (!caixa) {
        throw new Error(`sessão ${i} da faixa de B03 sem retângulo`);
      }
      expect(caixa.x).toBeGreaterThanOrEqual(caixaFaixa.x - 1);
      expect(caixa.x + caixa.width).toBeLessThanOrEqual(
        caixaFaixa.x + caixaFaixa.width + 1,
      );
      expect(caixa.height).toBeGreaterThanOrEqual(44);
      expect((await botao.innerText()).trim().length).toBeGreaterThan(0);
    }
    const chip = pagina.getByRole('button', { name: new RegExp(TITULO_B03) });
    await chip.scrollIntoViewIfNeeded();
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(
      pagina.getByRole('region', { name: 'Resumo do treino' }),
    ).toContainText(TITULO_B03);
    await expect(pagina.getByRole('region', { name: 'Resumo do treino' })).toContainText(
      '2 vão',
    );
    await expect(pagina.getByRole('region', { name: 'Resumo do treino' })).toContainText(
      '1 sem resposta',
    );
    const presenca = pagina.getByRole('group', { name: 'Presença no treino' });
    await expect(presenca).toBeVisible();
    const caixaPresenca = await presenca.boundingBox();
    if (!caixaPresenca) {
      throw new Error('abas de presença de B03 sem retângulo');
    }
    expect(caixaPresenca.x).toBeGreaterThanOrEqual(0);
    expect(caixaPresenca.x + caixaPresenca.width).toBeLessThanOrEqual(
      LARGURA_VISUAL + 0.5,
    );
    const abasDePresenca = presenca.getByRole('button');
    await expect(abasDePresenca).toHaveCount(3);
    for (let i = 0; i < 3; i += 1) {
      const aba = abasDePresenca.nth(i);
      await expect(aba).toBeVisible();
      const caixa = await aba.boundingBox();
      if (!caixa) {
        throw new Error(`aba ${i} de presença de B03 sem retângulo`);
      }
      expect(caixa.x).toBeGreaterThanOrEqual(caixaPresenca.x - 1);
      expect(caixa.x + caixa.width).toBeLessThanOrEqual(
        caixaPresenca.x + caixaPresenca.width + 1,
      );
      expect(caixa.height).toBeGreaterThanOrEqual(44);
      const conteudo = await aba.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(conteudo.scrollWidth).toBeLessThanOrEqual(conteudo.clientWidth + 1);
      await expect(aba).toHaveText(/^(Vão|Não vão|Sem resp\.) \(\d+\)$/);
    }
    await pagina.getByRole('button', { name: 'Novo treino' }).click();
    const formulario = pagina.getByRole('dialog', { name: 'Novo treino' });
    await expect(formulario).toBeVisible();
    for (const campo of ['data', 'repetir_ate']) {
      await expect(formulario.locator(`input[name="${campo}"]`)).toHaveAttribute(
        'placeholder',
        'dd/mm/aaaa',
      );
    }
    for (const campo of ['hora_inicio', 'hora_fim']) {
      await expect(formulario.locator(`input[name="${campo}"]`)).toHaveAttribute(
        'placeholder',
        'HHhMM',
      );
    }
    await formulario.getByRole('button', { name: 'Cancelar' }).click();
    await expect(formulario).toBeHidden();
    await faixa.evaluate((el) => {
      el.scrollLeft = 0;
    });
    await pagina.getByRole('button', { name: 'Novo treino' }).scrollIntoViewIfNeeded();
    await pagina.evaluate(() => window.scrollTo(0, 0));
    await esperarTelaEstavel(pagina);
    const caixa = await faixa.boundingBox();
    if (!caixa) {
      throw new Error('faixa de treinos de B03 sem retângulo para mascarar');
    }
    const margem = 2;
    const x = Math.max(0, Math.floor(caixa.x) - margem);
    const y = Math.max(0, Math.floor(caixa.y) - margem);
    return [
      {
        rotulo: 'faixa horizontal de treinos da categoria (datas relativas à seed)',
        x,
        y,
        width: Math.min(LARGURA_VISUAL - x, Math.ceil(caixa.width) + margem * 2),
        height: Math.min(844 - y, Math.ceil(caixa.height) + margem * 2),
      },
    ];
  } finally {
    await restaurarPreferenciaDoAdmin(pagina, preferenciaAdmin);
  }
}

function registrarRevisaoSePedida(caso: CasoVisual, browser: Browser): void {
  if (process.env.SIENA_E2E_REVISAR !== '1') {
    return;
  }
  const html = readFileSync(join(RAIZ_REPO, caso.exportacao), 'utf8').replace(/\r\n/g, '\n');
  const stitch = readFileSync(join(DIR_BASELINES, `${caso.id}--stitch.png`));
  const app = readFileSync(join(DIR_BASELINES, `${caso.id}--app.png`));
  const mascaras = readFileSync(join(DIR_BASELINES, `${caso.id}--mascaras.json`), 'utf8');
  const revisao = {
    id: caso.id,
    tela: caso.tela,
    estado: caso.estado,
    referencia: caso.exportacao,
    rotaApp: caso.rotaApp,
    revisao: {
      status: 'revisada',
      revisor: 'Pi (lote 4.1)',
      data: new Date().toISOString().slice(0, 10),
      sha256Html: sha256(html),
      revisaoGit: lerRevisaoGit(),
      navegador: browser.version(),
      sha256ReferenciaPng: sha256(stitch),
      sha256AppPng: sha256(app),
      sha256Mascaras: sha256(mascaras.replace(/\r\n/g, '\n')),
      decisao:
        'Registrar como baseline de regressão do lote 4.1 após o layout pós-Stitch; diferenças de fidelidade ao Stitch seguem para o aceite visual de produto.',
    },
    mascaras: caso.mascarasPlanejadas,
    divergencias: [
      {
        tipo: 'fidelidade-a-conferir',
        descricao:
          'A captura usa a massa e os componentes reais do app; dados dinâmicos das sessões de 2030 são criados no roteiro e as diferenças de composição em relação ao protótipo Stitch ficam registradas para o aceite visual.',
      },
    ],
  };
  writeFileSync(
    join(DIR_BASELINES, `${caso.id}--revisao.json`),
    `${JSON.stringify(revisao, null, 2)}\n`,
  );
}

test('visual 4.1 A13: presença do treino em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A13, browser, info, prepararA13);
  registrarRevisaoSePedida(CASO_A13, browser);
});

test('visual 4.1 B03: acompanhamento de treinos em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B03, browser, info, prepararB03);
  registrarRevisaoSePedida(CASO_B03, browser);
});
