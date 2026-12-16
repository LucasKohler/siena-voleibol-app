// Pares visuais do lote 6.1 (Agenda): A09, A10 e B08.
//
// Cada caso nasce neste arquivo, como manda docs/testes-e2e.md, e leva o seu
// próprio roteiro para `executarCasoVisual`. A09 e B08 leem as APIs reais da
// stack descartável: A09 cria uma etapa e um evento descartáveis em fem_comp
// e os cancela no finally; B08 carrega painel, eventos e sino reais e
// preenche o formulário localmente, além de conferir o teclado. A10 é o
// cenário visual congelado com o fixture histórico de novembro; a privacidade
// pela API real fica no cenário "Aniversários entre categorias" de
// agenda.spec.ts.

import { expect, test, type Browser, type Page } from '@playwright/test';

import {
  cancelarEventoDoAdmin,
  criarEventoDoAdmin,
  type ItensDoMesApi,
} from './fixtures/agenda';
import {
  cancelarEtapa,
  corpoDeEtapa,
  criarEtapa,
  detalharEtapaDoAdmin,
} from './fixtures/ligas';
import { marcarAvisosComMarcadorComoLidos } from './fixtures/notificacoes';
import { abrirSessao } from './fixtures/papeis';
import { entrarComConta } from './visual/capturar';
import type { CasoVisual, MascaraRetangulo } from './visual/casos';
import { executarCasoVisual } from './visual/executar';

const CASO_A09: CasoVisual = {
  id: 'a09-agenda-competicoes',
  tela: 'A09',
  estado:
    'agenda de novembro de 2026 com etapa da liga e amistoso nas datas do par, calendário e lista sincronizados',
  exportacao: 'screens/a09-agenda-competicoes/AgendaCompeticoes.html',
  rotaApp: '/agenda',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A10: CasoVisual = {
  id: 'a10-agenda-aniversarios',
  tela: 'A10',
  estado:
    'aniversariantes de novembro com o destaque do dia 18 e a lista do mês, sem ano nem idade',
  exportacao: 'screens/a10-agenda-aniversarios/AgendaAniversarios.html',
  rotaApp: '/agenda/aniversarios',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B08: CasoVisual = {
  id: 'b08-admin-evento',
  tela: 'B08',
  estado:
    'formulário de novo evento aberto a partir da gestão, tipo Jogo, campos do par e audiência geral explícita',
  exportacao: 'screens/b08-admin-evento/AdminEvento.html',
  rotaApp: '/admin/agenda?category_id=masc_comp',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const ANIVERSARIANTES_DE_NOVEMBRO = [
  { nome: 'Ana Lima', dia: 18, mes: 11 },
  { nome: 'Lívia Costa', dia: 24, mes: 11 },
  { nome: 'Bruno Reis', dia: 27, mes: 11 },
];

const CATEGORIA_A09 = 'fem_comp';
const INSTANTE_A09 = '2026-11-06T12:00:00-03:00';
const MES_A09 = '2026-11';
const TITULO_ETAPA_A09 = 'Etapa 3 · Fase classificatória';
const LOCAL_ETAPA_A09 = 'Ginásio La Salle · Canoas';
const INICIO_ETAPA_A09 = '2026-11-22T11:00:00.000Z';
const PRAZO_ETAPA_A09 = '2026-11-20T11:00:00.000Z';
const PREVISAO_ETAPA_A09 = '2026-11-21T11:00:00.000Z';
const TITULO_EVENTO_A09 = 'Siena x Grêmio Náutico União';
const INICIO_EVENTO_A09 = '2026-11-29T13:00:00.000Z';
const CONTAS_AVISOS_A09 = ['femCompTitular', 'femCompSegunda'] as const;

async function cancelarEtapaA09(pagina: Page, etapaId: string): Promise<void> {
  let atual = await detalharEtapaDoAdmin(pagina, etapaId);
  if (atual.estado === 'cancelled') {
    return;
  }
  let cancelamento = await cancelarEtapa(pagina, etapaId, atual.revisao);
  if (cancelamento.status === 409) {
    atual = await detalharEtapaDoAdmin(pagina, etapaId);
    if (atual.estado === 'cancelled') {
      return;
    }
    cancelamento = await cancelarEtapa(pagina, etapaId, atual.revisao);
  }
  expect(cancelamento.status, JSON.stringify(cancelamento.corpo)).toBe(200);
}

async function prepararItensDescartaveisA09(browser: Browser): Promise<{
  liberar: () => Promise<void>;
}> {
  const admin = await abrirSessao(browser, 'adminPrincipal');
  let etapaId: string | null = null;
  let eventoId: string | null = null;
  let eventoRevisao = 1;

  async function liberar(): Promise<void> {
    try {
      if (eventoId !== null) {
        const cancelamento = await cancelarEventoDoAdmin(
          admin.pagina,
          eventoId,
          eventoRevisao,
        );
        expect(cancelamento.status, JSON.stringify(cancelamento.corpo)).toBe(200);
      }
      if (etapaId !== null) {
        await cancelarEtapaA09(admin.pagina, etapaId);
      }
      if (etapaId !== null || eventoId !== null) {
        for (const chave of CONTAS_AVISOS_A09) {
          const atleta = await abrirSessao(browser, chave);
          try {
            if (etapaId !== null) {
              await marcarAvisosComMarcadorComoLidos(atleta.pagina, etapaId);
            }
            if (eventoId !== null) {
              await marcarAvisosComMarcadorComoLidos(atleta.pagina, TITULO_EVENTO_A09);
            }
          } finally {
            await atleta.contexto.close();
          }
        }
      }
    } finally {
      await admin.contexto.close();
    }
  }

  try {
    const etapa = await criarEtapa(
      admin.pagina,
      corpoDeEtapa(CATEGORIA_A09, TITULO_ETAPA_A09, {
        liga: 'Liga Gaúcha 2026',
        local: LOCAL_ETAPA_A09,
        inicio: INICIO_ETAPA_A09,
        prazo: PRAZO_ETAPA_A09,
        previsao: PREVISAO_ETAPA_A09,
      }),
    );
    etapaId = etapa.id;
    expect(etapa.titulo).toBe(TITULO_ETAPA_A09);
    expect(etapa.local).toBe(LOCAL_ETAPA_A09);
    expect(Date.parse(etapa.inicio)).toBe(Date.parse(INICIO_ETAPA_A09));

    const criacao = await criarEventoDoAdmin(
      admin.pagina,
      `visual-a09-${Date.now()}`,
      {
        category_id: CATEGORIA_A09,
        tipo: 'friendly',
        titulo: TITULO_EVENTO_A09,
        data: '2026-11-29',
        hora: '10:00',
        local: 'Em casa',
      },
    );
    expect(criacao.status, JSON.stringify(criacao.corpo)).toBe(201);
    const eventos = criacao.corpo.eventos ?? [];
    expect(eventos, JSON.stringify(criacao.corpo)).toHaveLength(1);
    eventoId = eventos[0].id;
    eventoRevisao = eventos[0].revisao;
    expect(eventos[0].titulo).toBe(TITULO_EVENTO_A09);
    expect(Date.parse(eventos[0].inicio)).toBe(Date.parse(INICIO_EVENTO_A09));
    expect(eventos[0].cancelado_em).toBeNull();

    return { liberar };
  } catch (erro) {
    await liberar().catch(() => undefined);
    throw erro;
  }
}

async function abrirAgenda(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'femCompTitular');
  await pagina.clock.install({ time: new Date(INSTANTE_A09) });
  const respostaItens = pagina.waitForResponse((resposta) => {
    const url = new URL(resposta.url());
    return (
      resposta.request().method() === 'GET' &&
      url.pathname === '/api/atleta/agenda/itens' &&
      url.searchParams.get('mes') === MES_A09 &&
      resposta.status() === 200
    );
  });
  await pagina.goto(caso.rotaApp);
  const dados = (await (await respostaItens).json()) as ItensDoMesApi;
  expect(dados.mes).toBe(MES_A09);
  expect(dados.itens).toHaveLength(2);

  const [itemLiga, itemEvento] = dados.itens;
  expect(itemLiga.origem).toBe('liga');
  expect(itemLiga.tipo).toBe('competicao');
  expect(itemLiga.titulo).toBe(TITULO_ETAPA_A09);
  expect(itemLiga.local).toBe(LOCAL_ETAPA_A09);
  expect(Date.parse(itemLiga.inicio)).toBe(Date.parse(INICIO_ETAPA_A09));
  expect(itemLiga.destino).toBe(`/convocacoes?etapa=${itemLiga.id}`);

  expect(itemEvento.origem).toBe('evento');
  expect(itemEvento.tipo).toBe('friendly');
  expect(itemEvento.titulo).toBe(TITULO_EVENTO_A09);
  expect(itemEvento.local).toBe('Em casa');
  expect(Date.parse(itemEvento.inicio)).toBe(Date.parse(INICIO_EVENTO_A09));
  expect(itemEvento.destino).toBe(`/agenda?evento=${itemEvento.id}`);

  await expect(pagina.getByRole('heading', { name: 'Novembro de 2026' })).toBeVisible();
  const linkDaEtapa = pagina.getByRole('link', { name: /Etapa 3 · Fase classificatória/ });
  const linkDoEvento = pagina.getByRole('link', { name: /Siena x Grêmio Náutico União/ });
  await expect(linkDaEtapa).toBeVisible();
  await expect(linkDoEvento).toBeVisible();
  await expect(linkDaEtapa).toHaveAttribute('href', itemLiga.destino);
  await expect(linkDoEvento).toHaveAttribute('href', itemEvento.destino);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function abrirAniversarios(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'mascCompTitular');
  await pagina.clock.install({ time: new Date('2026-11-18T12:00:00-03:00') });
  // Cenário visual congelado: o fixture histórico de novembro reproduz a
  // baseline revisada de A10. A privacidade e o recorte real por categorias
  // são testados pela API real em agenda.spec.ts, no cenário
  // "Aniversários entre categorias".
  await pagina.route('**/api/atleta/agenda/aniversarios', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        mes: 11,
        hoje: 18,
        aniversariantes: ANIVERSARIANTES_DE_NOVEMBRO,
      }),
    });
  });
  await pagina.goto(caso.rotaApp);
  await expect(
    pagina.getByRole('heading', { name: 'Aniversariantes de novembro' }),
  ).toBeVisible();
  await expect(
    pagina.getByRole('list', { name: 'Aniversariantes do mês' }).getByRole('listitem'),
  ).toHaveCount(3);
  await expect(
    pagina
      .getByRole('list', { name: 'Aniversariantes do mês' })
      .getByRole('listitem')
      .filter({ hasText: 'Ana Lima' }),
  ).toContainText('Hoje');
  await expect(pagina.locator('main')).not.toContainText(/\b(19|20)\d{2}\b/);
  await expect(pagina.locator('main')).not.toContainText(/\b\d{1,3} anos\b/);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function verificarTecladoB08(browser: Browser): Promise<void> {
  const sessao = await abrirSessao(browser, 'adminPrincipal');
  try {
    const pagina = sessao.pagina;
    await pagina.goto('/admin/agenda?category_id=masc_comp');
    const abrir = pagina.getByRole('button', { name: 'Novo evento' });
    await expect(abrir).toBeVisible();
    await expect(abrir).toBeEnabled();
    await abrir.focus();
    await pagina.keyboard.press('Enter');
    const dialogo = pagina.getByRole('dialog', { name: 'Novo evento' });
    await expect(dialogo).toBeVisible();
    await dialogo.getByLabel('Título').focus();
    await pagina.keyboard.press('Escape');
    await expect(dialogo).toBeHidden();
    await expect(abrir).toBeFocused();
  } finally {
    await sessao.contexto.close();
  }
}

async function abrirFormularioDeEvento(
  pagina: Page,
  caso: CasoVisual,
): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'adminPrincipal');
  await pagina.clock.install({ time: new Date('2026-11-18T12:00:00-03:00') });

  const respostaPainel = pagina.waitForResponse((resposta) => {
    const url = new URL(resposta.url());
    return (
      resposta.request().method() === 'GET' &&
      url.pathname === '/api/admin/painel' &&
      resposta.status() === 200
    );
  });
  const respostaEventos = pagina.waitForResponse((resposta) => {
    const url = new URL(resposta.url());
    return (
      resposta.request().method() === 'GET' &&
      url.pathname === '/api/admin/agenda/eventos' &&
      url.searchParams.get('category_id') === 'masc_comp' &&
      resposta.status() === 200
    );
  });
  const respostaNotificacoes = pagina.waitForResponse((resposta) => {
    const url = new URL(resposta.url());
    return (
      resposta.request().method() === 'GET' &&
      url.pathname === '/api/notificacoes' &&
      resposta.status() === 200
    );
  });

  await pagina.goto(caso.rotaApp);
  const [respostaDoPainel, respostaDaLista, respostaDoSino] = await Promise.all([
    respostaPainel,
    respostaEventos,
    respostaNotificacoes,
  ]);
  const painel = (await respostaDoPainel.json()) as {
    categories?: Array<{ category_id: string; name: string }>;
  };
  expect(Array.isArray(painel.categories)).toBe(true);
  expect(painel.categories?.slice(0, 4).map((categoria) => categoria.category_id)).toEqual([
    'masc_comp',
    'masc_base',
    'fem_comp',
    'fem_base',
  ]);
  const listaDeEventos = (await respostaDaLista.json()) as {
    eventos?: Array<{ titulo: string }>;
  };
  expect(Array.isArray(listaDeEventos.eventos)).toBe(true);
  expect(listaDeEventos.eventos?.some((evento) => evento.titulo === 'Jogo E2E Masc Comp')).toBe(
    true,
  );
  const sino = (await respostaDoSino.json()) as { unread_count?: unknown };
  expect(typeof sino.unread_count).toBe('number');

  await pagina.getByRole('button', { name: 'Novo evento' }).click();
  const dialogo = pagina.getByRole('dialog', { name: 'Novo evento' });
  await expect(dialogo).toBeVisible();
  const botaoJogo = dialogo.getByRole('button', { name: 'Jogo', exact: true });
  await botaoJogo.click();
  await expect(botaoJogo).toHaveAttribute('aria-pressed', 'true');
  await dialogo.getByLabel('Título').fill('Liga Gaúcha · Etapa 3');
  await dialogo.getByLabel('Data', { exact: true }).fill('2026-11-22');
  await dialogo.getByLabel('Horário').fill('08:00');
  await dialogo.getByLabel('Local').fill('Ginásio La Salle · Canoas');
  const audiencia = dialogo.getByLabel('Mostrar para');
  await expect(audiencia).toHaveValue('masc_comp');
  await expect(audiencia.locator('option')).toHaveText([
    'Masculino Competição',
    'Todas as categorias',
  ]);
  await audiencia.selectOption('all');
  await expect(audiencia).toHaveValue('all');
  await expect(dialogo.getByLabel('Título')).toHaveValue('Liga Gaúcha · Etapa 3');
  await expect(dialogo.getByLabel('Data', { exact: true })).toHaveValue('2026-11-22');
  await expect(dialogo.getByLabel('Horário')).toHaveValue('08:00');
  await expect(dialogo.getByLabel('Local')).toHaveValue('Ginásio La Salle · Canoas');
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

test('visual 6.1 A09: agenda de competições em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  const preparado = await prepararItensDescartaveisA09(browser);
  try {
    await executarCasoVisual(CASO_A09, browser, info, abrirAgenda);
  } finally {
    await preparado.liberar();
  }
});

test('visual 6.1 A10: aniversariantes do mês em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A10, browser, info, abrirAniversarios);
});

test('visual 6.1 B08: novo evento da agenda em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B08, browser, info, abrirFormularioDeEvento);
  await verificarTecladoB08(browser);
});
