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
  detalharEtapaDoAtleta,
  editarEtapa,
  lerCaixa,
  publicarEtapa,
  responderDisponibilidade,
} from './fixtures/ligas';
import { marcarAvisosComMarcadorComoLidos } from './fixtures/notificacoes';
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

async function marcarAvisosDaEtapaComoLidosSemTocarNaSeed(
  browser: Browser,
  etapaId: string,
  contas: readonly string[],
): Promise<void> {
  for (const chave of contas) {
    const sessao = await abrirSessao(browser, chave);
    try {
      await marcarAvisosComMarcadorComoLidos(sessao.pagina, etapaId);
      const caixa = await lerCaixa(sessao.pagina);
      expect(
        caixa.notifications.filter(
          (aviso) =>
            aviso.read_at === null &&
            (aviso.destination ?? '').includes(etapaId),
        ),
        `${chave}: avisos da etapa ${etapaId} ainda não lidos`,
      ).toEqual([]);
    } finally {
      await sessao.contexto.close();
    }
  }
}

const TITULO_A15 = 'Etapa E2E Aberta Masc Comp';

// A15 cria uma etapa descartável aberta em fem_base pela API real e não
// responde disponibilidade: o detalhe devolve disponibilidade null e
// disponibilidade_aberta true, então a tela mostra o formulário sem qualquer
// interceptação de JSON. O título é o mesmo da baseline (cartão e seletor
// ficam mascarados, mas o layout e a altura do cartão se mantêm) e o finally
// cancela a etapa e marca como lidos apenas os avisos dela nas duas contas
// ativas da categoria, sem tocar nos avisos da seed.
async function prepararEtapaDescartavelA15(browser: Browser): Promise<{
  etapaId: string;
  liberar: () => Promise<void>;
}> {
  const admin = await abrirSessao(browser, 'adminPrincipal');
  let etapaId: string | null = null;
  try {
    const criada = await criarEtapa(
      admin.pagina,
      corpoDeEtapa('fem_base', TITULO_A15, {
        liga: 'Liga E2E',
        local: 'Arena E2E',
      }),
    );
    etapaId = criada.id;
    expect(criada.estado).toBe('open_availability');
    return {
      etapaId: criada.id,
      async liberar() {
        try {
          await cancelarSeAtiva(admin.pagina, criada.id);
        } finally {
          try {
            await marcarAvisosDaEtapaComoLidosSemTocarNaSeed(
              browser,
              criada.id,
              ['femBaseTitular', 'femBaseSegundoTelefone'],
            );
          } finally {
            await admin.contexto.close();
          }
        }
      },
    };
  } catch (erro) {
    if (etapaId !== null) {
      await cancelarSeAtiva(admin.pagina, etapaId).catch(() => undefined);
      await marcarAvisosDaEtapaComoLidosSemTocarNaSeed(browser, etapaId, [
        'femBaseTitular',
        'femBaseSegundoTelefone',
      ]).catch(() => undefined);
    }
    await admin.contexto.close().catch(() => undefined);
    throw erro;
  }
}

// A16 fotografa uma etapa publicada cuja data/hora fixa na baseline revisada
// ("Ter, 22 dez · 14h11" em America/Sao_Paulo, sem ano no cartão). Em vez de
// um ano futuro fixo que vence com o tempo, o caso escolhe a próxima terça
// 22/12 às 14h11 no fuso de São Paulo que ainda esteja pelo menos 24h à
// frente; o texto renderizado permanece idêntico em qualquer execução. Os
// prazos seguem no passado porque a baseline mostra apenas "Prazo de
// disponibilidade encerrado". A etapa descartável em fem_comp é criada pela
// API real, convoca as duas atletas ativas da categoria (131 em oposto e 132
// em líbero) e no finally é cancelada e tem os avisos da etapa marcados como
// lidos nas duas contas ativas, preservando o aviso não lido da seed da 131.
const INSTANTE_A16_PRAZO = '2020-01-01T00:00:00.000Z';
const INSTANTE_A16_PREVISAO = '2020-01-02T00:00:00.000Z';
const TITULO_A16 = 'Etapa E2E Publicada Fem Comp';

function calcularInicioA16(): string {
  const agora = Date.now();
  const anoAtual = Number(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
    }).format(new Date(agora)),
  );
  for (let ano = anoAtual; ano < anoAtual + 50; ano += 1) {
    const candidato = new Date(`${ano}-12-22T17:11:00.000Z`);
    if (candidato.getTime() <= agora + 24 * 60 * 60 * 1000) {
      continue;
    }
    const partes = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Sao_Paulo',
        weekday: 'short',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(candidato)
        .map((parte) => [parte.type, parte.value]),
    );
    if (
      partes.weekday === 'Tue' &&
      partes.day === '22' &&
      partes.month === '12' &&
      partes.hour === '14' &&
      partes.minute === '11'
    ) {
      return candidato.toISOString();
    }
  }
  throw new Error(
    'A16: não foi possível encontrar a próxima terça 22/12 às 14h11 em America/Sao_Paulo',
  );
}

async function prepararEtapaDescartavelA16(browser: Browser): Promise<{
  etapaId: string;
  inicio: string;
  liberar: () => Promise<void>;
}> {
  const inicio = calcularInicioA16();
  const admin = await abrirSessao(browser, 'adminPrincipal');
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
          libero: 1,
          unassigned: 0,
        },
      }),
    );
    etapaId = criada.id;
    expect(criada.estado).toBe('open_availability');
    expect(criada.revisao).toBe(1);

    for (const chave of ['femCompTitular', 'femCompSegunda'] as const) {
      const sessaoDaAtleta = await abrirSessao(browser, chave);
      try {
        const disponibilidade = await responderDisponibilidade(
          sessaoDaAtleta.pagina,
          criada.id,
          true,
          0,
        );
        expect(
          disponibilidade.status,
          JSON.stringify(disponibilidade.corpo),
        ).toBe(200);
      } finally {
        await sessaoDaAtleta.contexto.close();
      }
    }

    const atual = await detalharEtapaDoAdmin(admin.pagina, criada.id);
    const ajustada = await editarEtapa(admin.pagina, atual, {
      inicio,
      prazo_disponibilidade: INSTANTE_A16_PRAZO,
      previsao_publicacao: INSTANTE_A16_PREVISAO,
    });
    expect(ajustada.revisao).toBe(2);

    const convocados = [
      { atleta_id: CONTAS.femCompTitular.id, grupo: 'opposite' as const },
      { atleta_id: CONTAS.femCompSegunda.id, grupo: 'libero' as const },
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
    expect(Date.parse(publicacao.corpo.etapa.inicio)).toBe(Date.parse(inicio));
    expect(publicacao.corpo.convocados).toHaveLength(2);
    expect(
      new Set(publicacao.corpo.convocados.map((item) => item.id)),
    ).toEqual(
      new Set([CONTAS.femCompTitular.id, CONTAS.femCompSegunda.id]),
    );

    return {
      etapaId: criada.id,
      inicio,
      async liberar() {
        try {
          await cancelarSeAtiva(admin.pagina, criada.id);
        } finally {
          try {
            await marcarAvisosDaEtapaComoLidosSemTocarNaSeed(
              browser,
              criada.id,
              ['femCompTitular', 'femCompSegunda'],
            );
          } finally {
            await admin.contexto.close();
          }
        }
      },
    };
  } catch (erro) {
    if (etapaId !== null) {
      await cancelarSeAtiva(admin.pagina, etapaId).catch(() => undefined);
      await marcarAvisosDaEtapaComoLidosSemTocarNaSeed(browser, etapaId, [
        'femCompTitular',
        'femCompSegunda',
      ]).catch(() => undefined);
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

// Evidência R1 — limites das máscaras amplas (viewport 390x844 = 329160 px).
// As baselines e os JSONs de máscara foram regenerados com o layout pós-Stitch;
// os números abaixo registram o que a comparação de pixels deixa de ver em
// cada caso e o que segue coberto por asserções de DOM/API nos próprios roteiros:
// - A15 mascara 100956 px (30,7%): cartão selecionado e faixa horizontal do seletor de etapas.
//   A comparação direta cobre título da página, formulário, navegação; DOM e
//   API conferem etapa real, disponibilidade null/aberta e textos mascarados.
// - A16 mascara 47972 px (14,6%): banner pessoal de convocação.
//   Seletor, cartão, lista publicada e navegação seguem comparados; DOM e API
//   conferem banner, seletor e lista.
// - A17 mascara 114636 px (34,8%): cartão, previsão e prazo.
// - B04 mascara 202986 px (61,7%): lista de etapas e detalhe da etapa.
// - B05 mascara 227330 px (69,1%): lista de etapas e contexto da etapa; fora
//   das máscaras só ficam cabeçalho, seletor de categoria, descrição e
//   navegação. DOM confere lista, contexto e título da seleção; a folha de
//   confirmação é coberta no funcional 4.2 (teclado, Escape e retorno de foco).
// A composição/pixels dentro das máscaras segue para o aceite visual de produto
// (7.5), fora desta spec de regressão.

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
  const descartavel = await prepararEtapaDescartavelA15(browser);
  try {
    await executarCasoVisual(CASO_A15, browser, info, async (pagina) => {
      await entrarComConta(pagina, 'femBaseTitular');
      await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
      await pagina.goto(`/convocacoes?etapa=${descartavel.etapaId}`);
      const leitura = await detalharEtapaDoAtleta(pagina, descartavel.etapaId);
      expect(leitura.status).toBe(200);
      expect(leitura.corpo).toMatchObject({
        id: descartavel.etapaId,
        disponibilidade: null,
        disponibilidade_aberta: true,
      });
      await expect(
        pagina.getByRole('heading', { name: 'Você estará disponível para esta etapa?' }),
      ).toBeVisible();
      await expect(pagina.getByText(/^Sua resposta:/)).toHaveCount(0);
      const abas = pagina.getByRole('tablist', { name: 'Seções de convocações' });
      await expect(abas).toBeVisible();
      const caixaAbas = await abas.boundingBox();
      expect(caixaAbas).not.toBeNull();
      expect(caixaAbas!.x).toBeGreaterThanOrEqual(0);
      expect(caixaAbas!.x + caixaAbas!.width).toBeLessThanOrEqual(390.5);
      const abaDisponibilidade = abas.getByRole('tab', { name: 'Disponibilidade' });
      const abaConvocados = abas.getByRole('tab', { name: 'Convocados' });
      await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
      await expect(abaConvocados).toHaveAttribute('aria-selected', 'false');
      await abaConvocados.click();
      await expect(abaConvocados).toHaveAttribute('aria-selected', 'true');
      await expect(
        pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
      ).toBeVisible();
      await expect(pagina.getByText('Sua resposta: não registrada')).toBeVisible();
      await expect(
        pagina.getByRole('button', { name: 'Lembrar quando publicar', exact: true }),
      ).toBeVisible();
      await abaDisponibilidade.click();
      await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
      await expect(
        pagina.getByRole('heading', { name: 'Você estará disponível para esta etapa?' }),
      ).toBeVisible();
      await expect(pagina.getByLabel('Etapa selecionada')).toContainText(TITULO_A15);
      await expect(pagina.getByLabel('Etapas da sua categoria')).toContainText(
        TITULO_A15,
      );
      return finalizarCaptura(pagina, [
        [pagina.getByLabel('Etapas da sua categoria'), 'seletor de etapas'],
        [pagina.getByLabel('Etapa selecionada'), 'cartão da etapa selecionada'],
      ]);
    });
  } finally {
    await descartavel.liberar();
  }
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
        Date.parse(descartavel.inicio),
      );
      const lista = (await respostaLista.json()) as {
        etapa?: { id?: string; estado?: string };
        convocado?: boolean;
        convocados?: Array<{ nome?: string; grupo?: string }>;
      };
      expect(lista.etapa).toMatchObject({
        id: descartavel.etapaId,
        estado: 'published',
      });
      expect(lista.convocado).toBe(true);
      expect(lista.convocados?.map((convocado) => convocado.nome).sort()).toEqual(
        ['Beatriz Lima Duarte', 'María Clara Rodrigues de Almeida Santos'].sort(),
      );

      const abas = pagina.getByRole('tablist', { name: 'Seções de convocações' });
      await expect(abas).toBeVisible();
      const caixaAbas = await abas.boundingBox();
      expect(caixaAbas).not.toBeNull();
      expect(caixaAbas!.x).toBeGreaterThanOrEqual(0);
      expect(caixaAbas!.x + caixaAbas!.width).toBeLessThanOrEqual(390.5);
      const abaDisponibilidade = abas.getByRole('tab', { name: 'Disponibilidade' });
      const abaConvocados = abas.getByRole('tab', { name: 'Convocados' });
      await expect(abaConvocados).toHaveAttribute('aria-selected', 'true');
      await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'false');
      const listaConvocados = pagina.getByLabel('Convocados da etapa');
      await expect(listaConvocados).toBeVisible();
      const infoDaEtapa = listaConvocados.locator('xpath=preceding-sibling::div[1]');
      await expect(infoDaEtapa).toContainText('Início');
      await expect(infoDaEtapa).toContainText('14h11');
      const linkTaxa = infoDaEtapa
        .locator('a[href="/cobrancas"]')
        .filter({ hasText: 'Taxa' });
      await expect(linkTaxa).toBeVisible();
      await expect(linkTaxa).toContainText('Ver cobranças');
      await expect(listaConvocados).toContainText('2 convocados');
      await expect(listaConvocados).toContainText('Previsão 01/01/2020');
      for (const nome of [
        'María Clara Rodrigues de Almeida Santos',
        'Beatriz Lima Duarte',
      ]) {
        const nomeEl = listaConvocados.getByText(nome, { exact: true });
        await expect(nomeEl).toBeVisible();
        const caixaNome = await nomeEl.boundingBox();
        expect(caixaNome).not.toBeNull();
        expect(caixaNome!.x).toBeGreaterThanOrEqual(0);
        expect(caixaNome!.x + caixaNome!.width).toBeLessThanOrEqual(390.5);
        const estilo = await nomeEl.evaluate((el) => {
          const computado = getComputedStyle(el);
          return {
            overflow: computado.overflow,
            textOverflow: computado.textOverflow,
            whiteSpace: computado.whiteSpace,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          };
        });
        expect(estilo.overflow).not.toBe('hidden');
        expect(estilo.textOverflow).not.toBe('ellipsis');
        expect(estilo.whiteSpace).toBe('normal');
        expect(estilo.scrollWidth).toBeLessThanOrEqual(estilo.clientWidth + 1);
      }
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
      await expect(pagina.getByLabel('Etapas da sua categoria')).toContainText(
        TITULO_A16,
      );
      await expect(pagina.getByLabel('Etapas da sua categoria')).toContainText(
        'Lista publicada',
      );
      await abaDisponibilidade.click();
      await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
      await expect(
        pagina.getByRole('heading', { name: 'Disponibilidade encerrada' }),
      ).toBeVisible();
      await expect(
        pagina.getByText('Sua resposta registrada: disponível'),
      ).toBeVisible();
      await abaConvocados.click();
      await expect(abaConvocados).toHaveAttribute('aria-selected', 'true');
      await expect(
        pagina.getByRole('heading', { name: 'Você foi convocado!' }),
      ).toBeVisible();
      await expect(listaConvocados).toContainText('2 convocados');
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
    const abas = pagina.getByRole('tablist', { name: 'Seções de convocações' });
    await expect(abas).toBeVisible();
    const caixaAbas = await abas.boundingBox();
    expect(caixaAbas).not.toBeNull();
    expect(caixaAbas!.x).toBeGreaterThanOrEqual(0);
    expect(caixaAbas!.x + caixaAbas!.width).toBeLessThanOrEqual(390.5);
    const abaDisponibilidade = abas.getByRole('tab', { name: 'Disponibilidade' });
    const abaConvocados = abas.getByRole('tab', { name: 'Convocados' });
    await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
    await expect(abaConvocados).toHaveAttribute('aria-selected', 'false');
    await expect(
      pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeVisible();
    await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
    const lembrar = pagina.getByRole('button', {
      name: 'Lembrar quando publicar',
      exact: true,
    });
    await expect(lembrar).toBeVisible();
    await expect(lembrar).toHaveAttribute('aria-pressed', 'false');
    await abaConvocados.click();
    await expect(abaConvocados).toHaveAttribute('aria-selected', 'true');
    await expect(
      pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeVisible();
    await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
    await expect(lembrar).toBeVisible();
    await lembrar.click();
    const ativado = pagina.getByRole('button', {
      name: /^Lembrete ativado para \d{2}\/\d{2}$/,
    });
    await expect(ativado).toBeVisible();
    await expect(ativado).toHaveAttribute('aria-pressed', 'true');
    const recado = pagina.locator('span[role="status"].sr-only');
    await expect(recado).toHaveText(/^Lembrete local ativado para \d{2}\/\d{2}\.$/);
    await abaDisponibilidade.click();
    await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
    await expect(ativado).toHaveAttribute('aria-pressed', 'true');
    await expect(recado).toHaveText(/^Lembrete local ativado para \d{2}\/\d{2}\.$/);
    await abaDisponibilidade.focus();
    await pagina.keyboard.press('ArrowRight');
    await expect(abaConvocados).toHaveAttribute('aria-selected', 'true');
    await expect(abaConvocados).toBeFocused();
    await expect(ativado).toHaveAttribute('aria-pressed', 'true');
    await ativado.click();
    const lembrarDesativado = pagina.getByRole('button', {
      name: 'Lembrar quando publicar',
      exact: true,
    });
    await expect(lembrarDesativado).toHaveAttribute('aria-pressed', 'false');
    await expect(recado).toHaveText('');
    await abaDisponibilidade.click();
    await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
    await expect(
      pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeVisible();
    await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
    await expect(lembrarDesativado).toBeVisible();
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
    await expect(lista).toContainText('Etapa E2E');
    const primeiro = lista.getByRole('button').first();
    await expect(primeiro).toBeVisible();
    await primeiro.click();
    const detalhe = pagina.getByLabel('Detalhe da etapa');
    await expect(detalhe).toBeVisible();
    await expect(detalhe).toContainText('Etapa E2E');
    await pagina.getByRole('button', { name: 'Lançar etapa' }).click();
    const formulario = pagina.getByRole('dialog', { name: 'Lançar etapa' });
    await expect(formulario).toBeVisible();
    for (const campo of ['inicio_data', 'prazo_data', 'previsao_data']) {
      await expect(formulario.locator(`input[name="${campo}"]`)).toHaveAttribute(
        'placeholder',
        'dd/mm/aaaa',
      );
    }
    for (const campo of ['inicio_hora', 'prazo_hora', 'previsao_hora']) {
      await expect(formulario.locator(`input[name="${campo}"]`)).toHaveAttribute(
        'placeholder',
        'HHhMM',
      );
    }
    const caixaFormulario = await formulario.boundingBox();
    expect(caixaFormulario).not.toBeNull();
    expect(caixaFormulario!.x).toBeGreaterThanOrEqual(0);
    expect(caixaFormulario!.x + caixaFormulario!.width).toBeLessThanOrEqual(390.5);
    await formulario.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(formulario).toBeHidden();
    return finalizarCaptura(pagina, [
      [lista, 'lista de etapas da categoria'],
      [detalhe, 'detalhe da etapa selecionada'],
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
    const lista = pagina.getByLabel('Etapas da categoria');
    const contexto = pagina.getByLabel('Contexto da etapa');
    await expect(lista).toContainText('Etapa E2E Fechada Masc Comp');
    await expect(contexto).toContainText('Etapa E2E Fechada Masc Comp');
    await expect(contexto).toContainText('Aguardando lista');
    const grupos = pagina.locator('section[aria-label^="Grupo "]');
    await expect(grupos).toHaveCount(6);
    const publicar = pagina.getByRole('button', { name: /^Publicar \(\d+\)$/ });
    await expect(publicar).toBeVisible();
    const caixaContexto = await contexto.boundingBox();
    expect(caixaContexto).not.toBeNull();
    expect(caixaContexto!.x).toBeGreaterThanOrEqual(0);
    expect(caixaContexto!.x + caixaContexto!.width).toBeLessThanOrEqual(390.5);
    const caixaPublicar = await publicar.boundingBox();
    expect(caixaPublicar).not.toBeNull();
    expect(caixaPublicar!.x).toBeGreaterThanOrEqual(0);
    expect(caixaPublicar!.x + caixaPublicar!.width).toBeLessThanOrEqual(390.5);
    return finalizarCaptura(pagina, [
      [lista, 'lista de etapas da categoria'],
      [contexto, 'contexto da etapa'],
    ]);
  });
  registrarRevisaoSePedida(CASO_B05, browser);
});
