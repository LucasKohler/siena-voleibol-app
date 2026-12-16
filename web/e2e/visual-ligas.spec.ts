// Casos visuais do módulo ligas-e-convocacao (lote 4.2): A15, A16, A17,
// B04 e B05 nascem aqui, com roteiro próprio e máscaras medidas na execução,
// sem alterar os pilotos de visual/casos.ts ou visual.spec.ts.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

import { CONTAS, ETAPAS } from './fixtures/dados';
import {
  cancelarSeAtiva,
  corpoDeEtapa,
  criarEtapa,
  detalharEtapaDoAdmin,
  editarEtapa,
  publicarEtapa,
  responderDisponibilidade,
} from './fixtures/ligas';
import { abrirSessao } from './fixtures/papeis';
import { entrarComConta, esperarEstavel, lerRevisaoGit, medirSeVisivel, sha256 } from './visual/capturar';
import { DIR_BASELINES, INSTANTE_VISUAL_FIXO, RAIZ_REPO, type CasoVisual } from './visual/casos';
import { executarCasoVisual } from './visual/executar';

const CASO_A15: CasoVisual = {
  id: 'a15-convocacoes-disponibilidade',
  tela: 'A15',
  estado: 'etapa aberta de masc_comp com disponibilidade do titular ainda não respondida',
  exportacao: 'screens/a15-convocacoes-disponibilidade/ConvocacoesDisponibilidade.html',
  rotaApp: `/convocacoes?etapa=${ETAPAS.abertaMascComp}`,
  mascarasPlanejadas: [
    'seletor de etapas (datas e situação relativas ao instante da seed)',
    'cartão da etapa selecionada (título e datas relativos ao instante da seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A16: CasoVisual = {
  id: 'a16-convocacoes-lista',
  tela: 'A16',
  estado: 'lista publicada de fem_comp vista pela atleta convocada',
  exportacao: 'screens/a16-convocacoes-lista/ConvocacoesLista.html',
  rotaApp: `/convocacoes?etapa=${ETAPAS.publicadaFemComp}`,
  mascarasPlanejadas: [
    'seletor de etapas (datas e situação relativas ao instante da seed)',
    'banner pessoal de convocação (data e resumo da etapa relativos à seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

// A16 fotografa uma etapa publicada cuja data/hora é fixa na baseline
// revisada ("Ter, 22 dez · 14h11" em America/Sao_Paulo). A etapa 503 da
// seed é relativa ao instante da execução; por isso o caso cria uma etapa
// descartável em fem_comp pela API real, publica a mesma atleta convocada
// (131, grupo oposto) e a cancela no finally. A massa da seed não é
// alterada e a tela continua lendo detalhe e lista das APIs reais.
const INSTANTE_A16_INICIO = '2026-12-22T17:11:00.000Z';
const INSTANTE_A16_PRAZO = '2020-01-01T00:00:00.000Z';
const INSTANTE_A16_PREVISAO = '2020-01-02T00:00:00.000Z';
const TITULO_A16 = 'Etapa E2E Publicada Fem Comp';

async function prepararEtapaDescartavelA16(browser: Browser): Promise<{
  etapaId: string;
  liberar: () => Promise<void>;
}> {
  const admin = await abrirSessao(browser, 'adminPrincipal');
  let atleta: Awaited<ReturnType<typeof abrirSessao>> | null = null;
  let etapaId: string | null = null;
  try {
    const criada = await criarEtapa(
      admin.pagina,
      corpoDeEtapa('fem_comp', TITULO_A16, {
        liga: 'Liga E2E',
        local: 'Arena E2E',
        vagas: {
          setter: 1,
          outside_hitter: 0,
          middle_blocker: 0,
          opposite: 1,
          libero: 0,
          unassigned: 0,
        },
      }),
    );
    etapaId = criada.id;
    expect(criada.estado).toBe('open_availability');
    expect(criada.revisao).toBe(1);

    atleta = await abrirSessao(browser, 'femCompTitular');
    const disponibilidade = await responderDisponibilidade(
      atleta.pagina,
      criada.id,
      true,
      0,
    );
    expect(
      disponibilidade.status,
      JSON.stringify(disponibilidade.corpo),
    ).toBe(200);
    await atleta.contexto.close();
    atleta = null;

    const atual = await detalharEtapaDoAdmin(admin.pagina, criada.id);
    const ajustada = await editarEtapa(admin.pagina, atual, {
      inicio: INSTANTE_A16_INICIO,
      prazo_disponibilidade: INSTANTE_A16_PRAZO,
      previsao_publicacao: INSTANTE_A16_PREVISAO,
    });
    expect(ajustada.revisao).toBe(2);

    const convocados = [
      { atleta_id: CONTAS.femCompTitular.id, grupo: 'opposite' as const },
    ];
    let publicacao = await publicarEtapa(
      admin.pagina,
      criada.id,
      ajustada.revisao,
      convocados,
    );
    // O ciclo periódico normal pode persistir closed_waiting_list entre a
    // edição e a publicação, incrementando a revisão uma única vez. Nesse
    // caso a fixture relê a transição real e publica com a revisão vigente,
    // sem mascarar o conflito nem tocar no relógio oficial.
    if (publicacao.status === 409) {
      const vigente = await detalharEtapaDoAdmin(admin.pagina, criada.id);
      expect(
        vigente.estado,
        JSON.stringify(publicacao.corpo),
      ).toBe('closed_waiting_list');
      expect(vigente.revisao).toBe(ajustada.revisao + 1);
      publicacao = await publicarEtapa(
        admin.pagina,
        criada.id,
        vigente.revisao,
        convocados,
      );
    }
    expect(publicacao.status, JSON.stringify(publicacao.corpo)).toBe(200);
    expect(publicacao.corpo.etapa).toMatchObject({
      id: criada.id,
      estado: 'published',
    });
    expect(Date.parse(publicacao.corpo.etapa.inicio)).toBe(
      Date.parse(INSTANTE_A16_INICIO),
    );
    expect(publicacao.corpo.convocados.map((item) => item.id)).toEqual([
      CONTAS.femCompTitular.id,
    ]);

    return {
      etapaId: criada.id,
      async liberar() {
        try {
          await cancelarSeAtiva(admin.pagina, criada.id);
        } finally {
          await admin.contexto.close();
        }
      },
    };
  } catch (erro) {
    if (atleta !== null) {
      await atleta.contexto.close().catch(() => undefined);
    }
    if (etapaId !== null) {
      await cancelarSeAtiva(admin.pagina, etapaId).catch(() => undefined);
    }
    await admin.contexto.close().catch(() => undefined);
    throw erro;
  }
}

const CASO_A17: CasoVisual = {
  id: 'a17-convocacoes-breve',
  tela: 'A17',
  estado: 'etapa aberta de masc_comp com resposta disponível registrada e lista ainda não publicada',
  exportacao: 'screens/a17-convocacoes-breve/ConvocacoesBreve.html',
  rotaApp: `/convocacoes?etapa=${ETAPAS.abertaMascComp}`,
  mascarasPlanejadas: [
    'seletor de etapas (datas e situação relativas ao instante da seed)',
    'cartão da etapa selecionada (título e datas relativos ao instante da seed)',
    'previsão de publicação e prazo de alteração (datas relativas à seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B04: CasoVisual = {
  id: 'b04-admin-etapa',
  tela: 'B04',
  estado: 'admin com etapa aberta de masc_comp selecionada na gestão de etapas',
  exportacao: 'screens/b04-admin-etapa/AdminEtapa.html',
  rotaApp: '/admin/etapas?category_id=masc_comp',
  mascarasPlanejadas: [
    'lista de etapas da categoria (datas e situações relativas ao instante da seed)',
    'detalhe da etapa selecionada (datas, prazos e previsão relativos à seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B05: CasoVisual = {
  id: 'b05-admin-convocacao',
  tela: 'B05',
  estado: 'admin montando a convocação da etapa fechada de masc_comp com candidatos disponíveis',
  exportacao: 'screens/b05-admin-convocacao/AdminConvocacao.html',
  rotaApp: `/admin/convocacoes?category_id=masc_comp&etapa=${ETAPAS.fechadaMascComp}`,
  mascarasPlanejadas: [
    'lista de etapas da categoria (datas e situações relativas ao instante da seed)',
    'contexto da etapa (início, prazo e previsão relativos à seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

async function mascarar(
  pares: Array<[Locator, string]>,
): Promise<Awaited<ReturnType<typeof medirSeVisivel>>> {
  const mascaras: Awaited<ReturnType<typeof medirSeVisivel>> = [];
  for (const [alvo, rotulo] of pares) {
    mascaras.push(...(await medirSeVisivel(alvo, rotulo)));
  }
  return mascaras;
}

async function prepararPagina(
  pagina: Page,
  chaveDaConta: string,
  rota: string,
): Promise<void> {
  await entrarComConta(pagina, chaveDaConta);
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(rota);
}

async function finalizarCaptura(
  pagina: Page,
  pares: Array<[Locator, string]>,
): Promise<Awaited<ReturnType<typeof medirSeVisivel>>> {
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return mascarar(pares);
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
      revisor: 'Pi (lote 4.2)',
      data: new Date().toISOString().slice(0, 10),
      sha256Html: sha256(html),
      revisaoGit: lerRevisaoGit(),
      navegador: browser.version(),
      sha256ReferenciaPng: sha256(stitch),
      sha256AppPng: sha256(app),
      sha256Mascaras: sha256(mascaras.replace(/\r\n/g, '\n')),
      decisao:
        'Registrar como baseline de regressão do lote 4.2; diferenças de fidelidade ao Stitch seguem para o aceite visual de produto.',
    },
    mascaras: caso.mascarasPlanejadas,
    divergencias: [
      {
        tipo: 'fidelidade-a-conferir',
        descricao:
          'A captura usa a massa e os componentes reais do app; textos e dados dinâmicos são mascarados e as diferenças de composição em relação ao protótipo Stitch ficam registradas para o aceite visual.',
      },
    ],
  };
  writeFileSync(
    join(DIR_BASELINES, `${caso.id}--revisao.json`),
    `${JSON.stringify(revisao, null, 2)}\n`,
  );
}

test('visual 4.2 A15: disponibilidade da etapa em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A15, browser, info, async (pagina, caso) => {
    await entrarComConta(pagina, 'mascCompTitular');
    await pagina.route(`**/api/atleta/etapas/${ETAPAS.abertaMascComp}`, async (route) => {
      const resposta = await route.fetch();
      const dados = (await resposta.json()) as Record<string, unknown>;
      dados.disponibilidade = null;
      dados.disponibilidade_aberta = true;
      await route.fulfill({
        status: resposta.status(),
        headers: {
          ...resposta.headers(),
          'content-type': 'application/json',
        },
        body: JSON.stringify(dados),
      });
    });
    await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
    await pagina.goto(caso.rotaApp);
    await expect(
      pagina.getByRole('heading', { name: 'Você estará disponível para esta etapa?' }),
    ).toBeVisible();
    return finalizarCaptura(pagina, [
      [pagina.getByLabel('Etapas da sua categoria'), 'seletor de etapas'],
      [pagina.getByLabel('Etapa selecionada'), 'cartão da etapa selecionada'],
    ]);
  });
  registrarRevisaoSePedida(CASO_A15, browser);
});

test('visual 4.2 A16: lista publicada de convocados em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  const descartavel = await prepararEtapaDescartavelA16(browser);
  try {
    await executarCasoVisual(CASO_A16, browser, info, async (pagina) => {
      await entrarComConta(pagina, 'femCompTitular');
      await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
      const [respostaDetalhe, respostaLista] = await Promise.all([
        pagina.waitForResponse((resposta) => {
          const url = new URL(resposta.url());
          return (
            resposta.request().method() === 'GET' &&
            url.pathname === `/api/atleta/etapas/${descartavel.etapaId}` &&
            resposta.status() === 200
          );
        }),
        pagina.waitForResponse((resposta) => {
          const url = new URL(resposta.url());
          return (
            resposta.request().method() === 'GET' &&
            url.pathname ===
              `/api/atleta/etapas/${descartavel.etapaId}/lista` &&
            resposta.status() === 200
          );
        }),
        pagina.goto(`/convocacoes?etapa=${descartavel.etapaId}`),
      ]);
      const detalhe = (await respostaDetalhe.json()) as {
        id?: string;
        estado?: string;
        inicio?: string;
      };
      expect(detalhe).toMatchObject({
        id: descartavel.etapaId,
        estado: 'published',
      });
      expect(Date.parse(detalhe.inicio ?? '')).toBe(
        Date.parse(INSTANTE_A16_INICIO),
      );
      const lista = (await respostaLista.json()) as {
        etapa?: { id?: string; estado?: string };
        convocado?: boolean;
      };
      expect(lista.etapa).toMatchObject({
        id: descartavel.etapaId,
        estado: 'published',
      });
      expect(lista.convocado).toBe(true);

      await expect(
        pagina.getByRole('heading', { name: 'Você foi convocado!' }),
      ).toBeVisible();
      const banner = pagina
        .locator('section')
        .filter({ has: pagina.getByRole('heading', { name: 'Você foi convocado!' }) })
        .first();
      await expect(banner).toContainText('Ter, 22 dez · 14h11');
      await expect(pagina.getByLabel('Etapa selecionada')).toContainText(
        'Ter, 22 dez · 14h11',
      );
      await expect(pagina.getByLabel('Etapa selecionada')).toContainText(
        'Prazo de disponibilidade encerrado',
      );
      await expect(
        pagina.getByText('Sua resposta registrada: disponível'),
      ).toBeVisible();
      return finalizarCaptura(pagina, [
        [pagina.getByLabel('Etapas da sua categoria'), 'seletor de etapas'],
        [banner, 'banner pessoal de convocação'],
      ]);
    });
  } finally {
    await descartavel.liberar();
  }
  registrarRevisaoSePedida(CASO_A16, browser);
});

test('visual 4.2 A17: resposta registrada e lista em breve em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A17, browser, info, async (pagina, caso) => {
    await prepararPagina(pagina, 'mascCompTitular', caso.rotaApp);
    await expect(
      pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeVisible();
    await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
    return finalizarCaptura(pagina, [
      [pagina.getByLabel('Etapas da sua categoria'), 'seletor de etapas'],
      [pagina.getByLabel('Etapa selecionada'), 'cartão da etapa selecionada'],
      [
        pagina.getByText(/A comissão publica os convocados de/).first(),
        'previsão de publicação',
      ],
      [pagina.getByText(/^Pode alterar até /).first(), 'prazo para alterar resposta'],
    ]);
  });
  registrarRevisaoSePedida(CASO_A17, browser);
});

test('visual 4.2 B04: gestão de etapas do admin em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B04, browser, info, async (pagina, caso) => {
    await prepararPagina(pagina, 'adminPrincipal', caso.rotaApp);
    await expect(pagina.getByRole('heading', { name: 'Etapas' })).toBeVisible();
    const lista = pagina.getByLabel('Etapas da categoria');
    const primeiro = lista.getByRole('button').first();
    await expect(primeiro).toBeVisible();
    await primeiro.click();
    await expect(pagina.getByLabel('Detalhe da etapa')).toBeVisible();
    return finalizarCaptura(pagina, [
      [lista, 'lista de etapas da categoria'],
      [pagina.getByLabel('Detalhe da etapa'), 'detalhe da etapa selecionada'],
    ]);
  });
  registrarRevisaoSePedida(CASO_B04, browser);
});

test('visual 4.2 B05: montagem de convocação do admin em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B05, browser, info, async (pagina, caso) => {
    await prepararPagina(pagina, 'adminPrincipal', caso.rotaApp);
    await expect(
      pagina.getByRole('heading', { name: 'Selecione os convocados' }),
    ).toBeVisible();
    return finalizarCaptura(pagina, [
      [pagina.getByLabel('Etapas da categoria'), 'lista de etapas da categoria'],
      [pagina.getByLabel('Contexto da etapa'), 'contexto da etapa'],
    ]);
  });
  registrarRevisaoSePedida(CASO_B05, browser);
});
