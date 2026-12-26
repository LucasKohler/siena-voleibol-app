// Central de notificações A21 (lote 6.2): central vazia, sino, recorte por
// conta/categoria, ordenação e paginação, leitura individual e em lote com
// persistência em duas sessões, falhas com nova tentativa, destinos por tipo
// e deduplicação dos produtores reais. A massa 1.2 é lida sem mutação; os
// cenários que produzem avisos usam contas descartáveis na categoria fixture
// e2e_sem_elegiveis, com teardown 3.4 por e-mail sintético e UUID. A única
// preparação de dados é no PostgreSQL descartável e só para a conta
// descartável registrada; falhas de rede atingem apenas o pedido alvo.

import { expect, type Locator, type Page } from '@playwright/test';

import {
  idsDasCategoriasDoPainel,
  lerPainelApi,
  linhaDoPainel,
  limparContasDescartaveisCriadas,
  type LinhaDoPainelApi,
} from './fixtures/cadastros';
import { abrirSessaoComCredenciais } from './fixtures/identidade';
import {
  cancelarEventoDoAdmin,
  criarEventoDoAdmin,
  dataCivilNoFuso,
  editarEventoDoAdmin,
  horaCivilNoFuso,
  lerEventosDoAdmin,
  tituloUnico,
  type EventoDoAdminApi,
} from './fixtures/agenda';
import {
  cancelarCobrancaApi,
  criarCobrancaApi,
  dataCivilDaquiA,
  tituloUnico as tituloFinanceiro,
} from './fixtures/financeiro';
import {
  cancelarEtapa,
  cancelarSeAtiva,
  corpoDeEtapa,
  criarEtapa,
  aguardarEncerramentoDaDisponibilidade,
  detalharEtapaDoAdmin,
  editarEtapa,
  lerJson,
  lerMontagemDeConvocacao,
  publicarEtapa,
  responderDisponibilidade,
  somarHoras,
  tituloDaEtapa,
  type EtapaLiga,
} from './fixtures/ligas';
import {
  criarContaAtivaDescartavel,
  lerCaixaDeNotificacoes,
  marcarLidasAte,
  pedirCentral,
  pedirMarcarAvisoComoLido,
  pedirMarcarLidasAte,
  prepararAvisosDescartaveis,
  type AvisoDaCentralApi,
  type AvisoPreparadoDescartavel,
  type CaixaDaCentralApi,
} from './fixtures/notificacoes';
import { testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

const CATEGORIA_DAS_CONTAS = 'e2e_sem_elegiveis';

// Teardown 3.4: remove as contas sintéticas e dependentes ao fim de cada caso
// (inclusive em falha) e confere, no painel real do admin, que as contagens de
// atletas, pendências e comprovantes de todos os módulos ficaram iguais às do
// início do caso (sem assumir a massa 1.2 isolada de specs anteriores) e que a
// categoria fixture voltou a zero.
let painelAntesDoCaso62: LinhaDoPainelApi[] = [];

test.beforeEach(async ({ paginaAdmin }) => {
  painelAntesDoCaso62 = await lerPainelApi(paginaAdmin);
});

test.afterEach(async ({ paginaAdmin }) => {
  limparContasDescartaveisCriadas();
  const linhas = await lerPainelApi(paginaAdmin);
  expect(linhas.map((linha) => linha.id)).toEqual(idsDasCategoriasDoPainel());
  expect(linhas, 'contagens do painel restauradas após o teardown 6.2').toEqual(
    painelAntesDoCaso62,
  );
  const vazia = linhaDoPainel(linhas, 'e2e_sem_elegiveis');
  expect([
    vazia.atletasAtivos,
    vazia.cadastrosPendentes,
    vazia.comprovantesPendentes,
    vazia.pendingTotal,
  ]).toEqual([0, 0, 0, 0]);
});

test.afterAll(() => {
  limparContasDescartaveisCriadas();
});

function itemDaCaixa(pagina: Page, titulo: string): Locator {
  return pagina.locator('main li[data-aviso]').filter({ hasText: titulo }).first();
}

function avisosPorTipo(
  caixa: CaixaDaCentralApi,
  tipo: string,
  titulo?: string,
): AvisoDaCentralApi[] {
  return caixa.notifications.filter(
    (aviso) => aviso.type === tipo && (titulo === undefined || aviso.title === titulo),
  );
}

test('6.2 A21: central inicial de admin e atleta fica vazia sem pendência nem ação de marcar lidas', async ({
  page,
  paginaAdmin,
}) => {
  const caixaAdmin = await lerCaixaDeNotificacoes(paginaAdmin);
  expect(caixaAdmin.notifications).toEqual([]);
  expect(caixaAdmin.unread_count).toBe(0);

  await paginaAdmin.goto('/admin');
  await expect(paginaAdmin.getByRole('heading', { name: 'Painel' })).toBeVisible();
  const sinoAdmin = paginaAdmin.getByRole('link', { name: 'Notificações', exact: true });
  await expect(sinoAdmin).toHaveAttribute('href', '/admin/notificacoes');
  await sinoAdmin.click();
  await paginaAdmin.waitForURL('**/admin/notificacoes');
  await expect(paginaAdmin.getByRole('heading', { name: 'Notificações' })).toBeVisible();
  await expect(
    paginaAdmin.getByRole('link', { name: 'Voltar para Painel', exact: true }),
  ).toHaveAttribute('href', '/admin');
  await expect(
    paginaAdmin.getByRole('heading', { name: 'Nenhuma notificação por aqui' }),
  ).toBeVisible();
  await expect(
    paginaAdmin.getByText('Quando houver um aviso para você, ele aparece nesta central.'),
  ).toBeVisible();
  await expect(paginaAdmin.getByRole('button', { name: 'Marcar lidas' })).toHaveCount(0);
  await expect(paginaAdmin.getByText(/aviso não lido|avisos não lidos|Tudo lido/)).toHaveCount(0);

  // Atleta ativo com caixa vazia real: a conta descartável tem a caixa
  // esvaziada no PostgreSQL descartável e o estado vazio vem da API real,
  // distinto de erro e sem ação de leitura em lote.
  const atleta = await criarContaAtivaDescartavel(page, paginaAdmin, 'vazia');
  prepararAvisosDescartaveis(atleta, []);
  await page.goto('/notificacoes');
  await expect(page.getByRole('heading', { name: 'Notificações' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Nenhuma notificação por aqui' }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Voltar para Início', exact: true }),
  ).toHaveAttribute('href', '/inicio');
  await expect(page.getByRole('button', { name: 'Marcar lidas' })).toHaveCount(0);
  await expect(page.locator('main li[data-aviso]')).toHaveCount(0);
});

test('6.2 A21: avisos por destinatário e categoria mantêm ordem, leitura e contagens em duas sessões', async ({
  abrirPaginaDe,
}) => {
  const titular = await abrirPaginaDe('mascCompTitular');
  const pagina = titular.pagina;
  const caixa = await lerCaixaDeNotificacoes(pagina);
  expect(caixa.unread_count).toBe(1);
  const titulos = caixa.notifications.map((aviso) => aviso.title);
  expect(titulos).toContain('Cobrança E2E criada');
  expect(titulos).toContain('Lembrete E2E lido');
  expect(titulos).not.toContain('Aviso de outra categoria');
  expect(titulos).not.toContain('Cobrança E2E criada fem');
  for (let indice = 1; indice < caixa.notifications.length; indice += 1) {
    expect(
      Date.parse(caixa.notifications[indice - 1].created_at),
      'ordem do mais recente ao mais antigo',
    ).toBeGreaterThanOrEqual(Date.parse(caixa.notifications[indice].created_at));
  }
  const cobrancaSeed = caixa.notifications.find((aviso) => aviso.title === 'Cobrança E2E criada');
  const lembreteSeed = caixa.notifications.find((aviso) => aviso.title === 'Lembrete E2E lido');
  expect(cobrancaSeed).toMatchObject({
    type: 'charge_created',
    body: 'Nova cobrança fictícia da massa E2E.',
    read_at: null,
    destination: '/cobrancas',
  });
  expect(lembreteSeed).toMatchObject({
    type: 'training_reminder',
    body: 'Aviso já lido da massa E2E.',
    destination: null,
  });
  expect(lembreteSeed?.read_at).not.toBeNull();
  expect(caixa.notifications.indexOf(cobrancaSeed!)).toBeLessThan(
    caixa.notifications.indexOf(lembreteSeed!),
  );
  const naoLidas = caixa.notifications.filter((aviso) => aviso.read_at === null);
  expect(naoLidas).toHaveLength(1);
  expect(naoLidas[0].title).toBe('Cobrança E2E criada');

  await pagina.goto('/notificacoes');
  await expect(pagina.getByRole('heading', { name: 'Notificações' })).toBeVisible();
  const itemCobranca = itemDaCaixa(pagina, 'Cobrança E2E criada');
  await expect(itemCobranca).toBeVisible();
  await expect(itemCobranca).toHaveAttribute('data-lido', 'false');
  await expect(itemCobranca.getByRole('link')).toHaveAttribute('href', '/cobrancas');
  const itemLembrete = itemDaCaixa(pagina, 'Lembrete E2E lido');
  await expect(itemLembrete).toBeVisible();
  await expect(itemLembrete).toHaveAttribute('data-lido', 'true');
  await expect(itemLembrete.locator('a')).toHaveCount(0);
  await expect(pagina.getByText('Aviso de outra categoria')).toHaveCount(0);
  await expect(pagina.getByText('Cobrança E2E criada fem')).toHaveCount(0);
  await expect(pagina.getByText('1 aviso não lido.')).toBeVisible();
  await expect(pagina.getByRole('button', { name: 'Marcar lidas' })).toBeVisible();

  // Duas sessões da mesma conta leem a mesma caixa, a mesma ordem e a mesma
  // contagem sem alterar a leitura da massa.
  const segundaSessao = await abrirPaginaDe('mascCompTitular');
  const caixaSegunda = await lerCaixaDeNotificacoes(segundaSessao.pagina);
  expect(caixaSegunda.unread_count).toBe(caixa.unread_count);
  expect(caixaSegunda.notifications.map((aviso) => aviso.id)).toEqual(
    caixa.notifications.map((aviso) => aviso.id),
  );
  await segundaSessao.pagina.goto('/notificacoes');
  await expect(segundaSessao.pagina.getByText('1 aviso não lido.')).toBeVisible();
  await expect(
    itemDaCaixa(segundaSessao.pagina, 'Cobrança E2E criada'),
  ).toHaveAttribute('data-lido', 'false');
  await expect(itemDaCaixa(segundaSessao.pagina, 'Lembrete E2E lido')).toHaveAttribute(
    'data-lido',
    'true',
  );

  // O recorte pela categoria da ficha não vaza o aviso de fem_comp.
  const fem = await abrirPaginaDe('femCompTitular');
  const caixaFem = await lerCaixaDeNotificacoes(fem.pagina);
  expect(caixaFem.notifications.map((aviso) => aviso.title)).toContain('Cobrança E2E criada fem');
  expect(caixaFem.notifications.map((aviso) => aviso.title)).not.toContain('Cobrança E2E criada');
  expect(caixaFem.unread_count).toBeGreaterThanOrEqual(1);
});

test('6.2 A21: falha no carregamento mostra erro com nova tentativa distinto do estado vazio', async ({
  page,
  paginaAdmin,
}) => {
  const conta = await criarContaAtivaDescartavel(page, paginaAdmin, 'falha');
  prepararAvisosDescartaveis(conta, []);
  const pagina = page;
  await pagina.waitForLoadState('networkidle');
  let tentativas = 0;
  await pagina.route('**/api/notificacoes*', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET' || url.pathname !== '/api/notificacoes') {
      await route.continue();
      return;
    }
    tentativas += 1;
    if (tentativas === 1) {
      await route.abort('failed');
      return;
    }
    await route.continue();
  });

  await pagina.goto('/notificacoes');
  await expect(
    pagina.getByRole('heading', { name: 'Não foi possível carregar as notificações' }),
  ).toBeVisible();
  await expect(pagina.locator('main').getByRole('alert')).toContainText(
    'Tente novamente em instantes.',
  );
  await expect(
    pagina.getByRole('heading', { name: 'Nenhuma notificação por aqui' }),
  ).toHaveCount(0);
  await expect(pagina.getByRole('button', { name: 'Marcar lidas' })).toHaveCount(0);

  await pagina.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(
    pagina.getByRole('heading', { name: 'Nenhuma notificação por aqui' }),
  ).toBeVisible();
  await expect(
    pagina.getByRole('heading', { name: 'Não foi possível carregar as notificações' }),
  ).toHaveCount(0);
  await expect(pagina.locator('main').getByRole('alert')).toHaveCount(0);
  expect(tentativas).toBe(2);
});

test('6.2 A21: ordenação, agrupamento, paginação com falha, aviso sem destino e destino externo recusado', async ({
  page,
  paginaAdmin,
}) => {
  const conta = await criarContaAtivaDescartavel(page, paginaAdmin, 'paginacao');
  // Preserva o grupo dos avisos mais recentes se a execução cruzar a meia-noite.
  await page.clock.setFixedTime(new Date(Date.now() - 60_000));
  const diasDaSemana = [1, 1, 2, 2, 3, 3, 4, 4, 5, 6];
  const diaEmSegundos = 24 * 60 * 60;
  const base: AvisoPreparadoDescartavel[] = Array.from({ length: 25 }, (_, indice) => {
    let segundosAtras: number;
    if (indice <= 1) {
      segundosAtras = indice + 1;
    } else if (indice <= 11) {
      segundosAtras = diasDaSemana[indice - 2] * diaEmSegundos + (indice + 1);
    } else {
      segundosAtras = (8 + indice - 12) * diaEmSegundos + (indice + 1);
    }
    const lido = [1, 3, 7].includes(indice);
    let tipo = 'charge_created';
    let titulo = `Aviso da central ${String(indice).padStart(2, '0')}`;
    let corpo = `Corpo do aviso ${indice} da central 6.2.`;
    let resourceId: string | null = null;
    if (indice === 0) {
      tipo = 'training_reminder_24h';
      titulo = 'Treino amanhã';
      corpo = 'Você ainda não confirmou presença. A resposta fecha 3 horas antes do treino.';
      resourceId = '00000000-0000-4000-8000-000000000001';
    } else if (indice === 5) {
      tipo = 'aviso-legado';
      titulo = 'Aviso sem destino';
      corpo = 'Este aviso não tem uma tela de origem disponível.';
    } else if (indice === 6) {
      tipo = 'training_reminder_24h';
      titulo = 'Aviso com destino externo';
      corpo = 'O destino externo não pode virar link interno.';
      resourceId = 'https://fora.invalid/notificacao';
    }
    return {
      id: `00000000-0000-4000-8000-${String(indice + 1).padStart(12, '0')}`,
      type: tipo,
      sourceEventKey: `e2e-6.2-paginacao-${indice}`,
      resourceId,
      title: titulo,
      body: corpo,
      createdAgoSeconds: segundosAtras,
      readAgoSeconds: lido ? Math.max(1, Math.floor(segundosAtras / 2)) : null,
    };
  });
  prepararAvisosDescartaveis(conta, base);

  let tentativasDaSegundaPagina = 0;
  await page.route(/\/api\/notificacoes(?:\?|\/|$)/, async (route) => {
    const url = new URL(route.request().url());
    if (
      route.request().method() === 'GET' &&
      url.pathname === '/api/notificacoes' &&
      url.searchParams.get('cursor') !== null
    ) {
      tentativasDaSegundaPagina += 1;
      if (tentativasDaSegundaPagina === 1) {
        await route.abort('failed');
        return;
      }
    }
    await route.continue();
  });

  const pagina = page;
  await pagina.goto('/notificacoes');
  await expect(pagina.getByRole('heading', { name: 'Notificações' })).toBeVisible();
  const itens = pagina.locator('main li[data-aviso]');
  await expect(itens).toHaveCount(20);
  const idsPrimeiraPagina = await itens.evaluateAll((elementos) =>
    elementos.map((elemento) => elemento.getAttribute('data-aviso')),
  );
  expect(idsPrimeiraPagina).toEqual(base.slice(0, 20).map((aviso) => aviso.id));
  const rotulosDosGrupos = await pagina
    .locator('main section[aria-label]')
    .evaluateAll((secoes) => secoes.map((secao) => secao.getAttribute('aria-label')));
  expect(rotulosDosGrupos).toEqual(['Hoje', 'Esta semana', 'Anteriores']);
  await expect(pagina.getByText('22 avisos não lidos.')).toBeVisible();
  await expect(pagina.getByRole('button', { name: 'Carregar mais avisos' })).toBeVisible();
  await expect(pagina.getByRole('link', { name: /Aviso com destino externo/ })).toHaveCount(0);
  const itemExterno = itemDaCaixa(pagina, 'Aviso com destino externo');
  await expect(itemExterno).toBeVisible();
  await expect(itemExterno.locator('a')).toHaveCount(0);
  await expect(itemExterno.getByRole('button')).toHaveCount(1);

  // Aviso sem destino e não lido continua acionável pela leitura individual,
  // sem virar link quebrado e sem sair da central.
  const itemSemDestino = itemDaCaixa(pagina, 'Aviso sem destino');
  await expect(itemSemDestino).toHaveAttribute('data-lido', 'false');
  await expect(itemSemDestino.locator('a')).toHaveCount(0);
  await itemSemDestino.getByRole('button').click();
  await expect(itemSemDestino).toHaveAttribute('data-lido', 'true');
  await expect(itemSemDestino.getByRole('button')).toHaveCount(0);
  await expect(pagina.getByText('21 avisos não lidos.')).toBeVisible();
  expect(new URL(pagina.url()).pathname).toBe('/notificacoes');

  // A segunda página falha uma vez; o alerta aparece, o botão permanece e a
  // nova tentativa vai à API real e conclui a lista sem duplicar itens.
  await pagina.getByRole('button', { name: 'Carregar mais avisos' }).click();
  await expect(pagina.locator('main').getByRole('alert')).toContainText(
    'Não foi possível carregar mais avisos.',
  );
  await expect(itens).toHaveCount(20);
  await expect(pagina.getByRole('button', { name: 'Carregar mais avisos' })).toBeVisible();
  await pagina.getByRole('button', { name: 'Carregar mais avisos' }).click();
  await expect(itens).toHaveCount(25);
  await expect(pagina.locator('main').getByRole('alert')).toHaveCount(0);
  await expect(pagina.getByRole('button', { name: 'Carregar mais avisos' })).toHaveCount(0);
  const idsFinais = await itens.evaluateAll((elementos) =>
    elementos.map((elemento) => elemento.getAttribute('data-aviso')),
  );
  expect(idsFinais).toEqual(base.map((aviso) => aviso.id));
  expect(tentativasDaSegundaPagina).toBe(2);
});

test('6.2 A21: aviso de aprovação abre Início, leitura individual persiste e atualiza o sino em duas sessões', async ({
  page,
  paginaAdmin,
  browser,
}) => {
  const conta = await criarContaAtivaDescartavel(page, paginaAdmin, 'aprovacao');
  const caixaInicial = await lerCaixaDeNotificacoes(page);
  expect(caixaInicial.unread_count).toBe(1);
  expect(caixaInicial.notifications).toHaveLength(1);
  const boasVindas = caixaInicial.notifications[0];
  expect(boasVindas).toMatchObject({
    type: 'registration_approved',
    title: 'Cadastro aprovado',
    body: 'Seu cadastro foi aprovado. Sua conta está ativa.',
    read_at: null,
    destination: '/inicio',
  });

  await page.goto('/inicio');
  await expect(page.locator('section[data-variante]')).toBeVisible();
  const sinoComPendencia = page.getByRole('link', { name: 'Notificações, 1 não lida', exact: true });
  await expect(sinoComPendencia).toBeVisible();
  await expect(sinoComPendencia).toHaveAttribute('href', '/notificacoes');
  const pontoComPendencia = sinoComPendencia.getByTestId('ponto-de-nao-lidas');
  await expect(pontoComPendencia).toBeVisible();
  await expect(pontoComPendencia).toHaveAttribute('aria-hidden', 'true');
  await expect(pontoComPendencia).toHaveText('');
  expect(await sinoComPendencia.innerText()).not.toMatch(/\d/);
  await sinoComPendencia.click();
  await page.waitForURL('**/notificacoes');
  await expect(page.getByRole('heading', { name: 'Notificações' })).toBeVisible();
  const itemBoasVindas = itemDaCaixa(page, 'Cadastro aprovado');
  await expect(itemBoasVindas).toHaveAttribute('data-lido', 'false');
  await expect(itemBoasVindas.getByRole('link')).toHaveAttribute('href', '/inicio');
  await expect(page.getByText('1 aviso não lido.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Marcar lidas' })).toBeVisible();

  const segunda = await abrirSessaoComCredenciais(browser, conta.identidade.email, conta.identidade.senha);
  try {
    await segunda.pagina.waitForURL('**/inicio');
    const caixaSegunda = await lerCaixaDeNotificacoes(segunda.pagina);
    expect(caixaSegunda.unread_count).toBe(1);
    expect(caixaSegunda.notifications[0].id).toBe(boasVindas.id);
    await expect(
      segunda.pagina.getByRole('link', { name: 'Notificações, 1 não lida', exact: true }),
    ).toBeVisible();

    // O clique no aviso com destino confirma a leitura e só então navega para
    // a tela de origem (/inicio).
    await itemBoasVindas.getByRole('link').click();
    await page.waitForURL((url) => url.pathname === '/inicio');
    const depoisDaLeitura = await lerCaixaDeNotificacoes(page);
    expect(depoisDaLeitura.unread_count).toBe(0);
    expect(depoisDaLeitura.notifications[0].read_at).not.toBeNull();
    const sinoSemPendencia = page.getByRole('link', { name: 'Notificações', exact: true });
    await expect(sinoSemPendencia).toHaveAttribute('href', '/notificacoes');
    await expect(sinoSemPendencia.getByTestId('ponto-de-nao-lidas')).toHaveCount(0);

    const caixaSegundaDepois = await lerCaixaDeNotificacoes(segunda.pagina);
    expect(caixaSegundaDepois.unread_count).toBe(0);
    expect(caixaSegundaDepois.notifications[0].read_at).toBe(
      depoisDaLeitura.notifications[0].read_at,
    );
    await segunda.pagina.goto('/notificacoes');
    await expect(segunda.pagina.getByText('Tudo lido por aqui.')).toBeVisible();
    await expect(itemDaCaixa(segunda.pagina, 'Cadastro aprovado')).toHaveAttribute(
      'data-lido',
      'true',
    );
    await expect(segunda.pagina.getByRole('button', { name: 'Marcar lidas' })).toHaveCount(0);
  } finally {
    await segunda.contexto.close();
  }
});

test('6.2 A21: sino usa ponto discreto com contagem acessível sem badge numérico', async ({
  page,
  paginaAdmin,
}) => {
  const conta = await criarContaAtivaDescartavel(page, paginaAdmin, 'sino');
  await page.goto('/inicio');
  await expect(page.locator('section[data-variante]')).toBeVisible();

  const sinoUma = page.getByRole('link', { name: 'Notificações, 1 não lida', exact: true });
  await expect(sinoUma).toBeVisible();
  await expect(sinoUma).toHaveAttribute('href', '/notificacoes');
  const pontoUma = sinoUma.getByTestId('ponto-de-nao-lidas');
  await expect(pontoUma).toBeVisible();
  await expect(pontoUma).toHaveAttribute('aria-hidden', 'true');
  await expect(pontoUma).toHaveText('');
  expect(await sinoUma.innerText()).not.toMatch(/\d/);

  prepararAvisosDescartaveis(conta, [
    {
      id: 'e6200000-0000-4000-8000-00000000c101',
      type: 'training_reminder',
      sourceEventKey: 'e2e-6.2-sino-dois-a',
      resourceId: null,
      title: 'Aviso recente do sino',
      body: 'Corpo do aviso mais recente.',
      createdAgoSeconds: 60,
      readAgoSeconds: null,
    },
    {
      id: 'e6200000-0000-4000-8000-00000000c102',
      type: 'training_reminder',
      sourceEventKey: 'e2e-6.2-sino-dois-b',
      resourceId: null,
      title: 'Aviso anterior do sino',
      body: 'Corpo do aviso anterior.',
      createdAgoSeconds: 120,
      readAgoSeconds: null,
    },
  ]);
  await page.reload();
  await expect(page.locator('section[data-variante]')).toBeVisible();

  const sinoDuas = page.getByRole('link', { name: 'Notificações, 2 não lidas', exact: true });
  await expect(sinoDuas).toBeVisible();
  const pontoDuas = sinoDuas.getByTestId('ponto-de-nao-lidas');
  await expect(pontoDuas).toBeVisible();
  await expect(pontoDuas).toHaveAttribute('aria-hidden', 'true');
  expect(await sinoDuas.innerText()).not.toMatch(/\d/);

  // A leitura individual atualiza a contagem exata no rótulo acessível e o
  // ponto continua discreto enquanto houver pendência.
  await sinoDuas.click();
  await page.waitForURL('**/notificacoes');
  await expect(page.getByRole('heading', { name: 'Notificações' })).toBeVisible();
  const itemRecente = itemDaCaixa(page, 'Aviso recente do sino');
  await expect(itemRecente).toHaveAttribute('data-lido', 'false');
  await itemRecente.getByRole('button').click();
  await expect(itemRecente).toHaveAttribute('data-lido', 'true');
  await expect(page.getByText('1 aviso não lido.', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Voltar para Início', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/inicio');
  const sinoVoltaUma = page.getByRole('link', { name: 'Notificações, 1 não lida', exact: true });
  await expect(sinoVoltaUma).toBeVisible();
  await expect(sinoVoltaUma.getByTestId('ponto-de-nao-lidas')).toBeVisible();
});

test('6.2 A21: agrupamento Hoje, Esta semana e Anteriores com rodapé do Stitch', async ({
  page,
  paginaAdmin,
}) => {
  const conta = await criarContaAtivaDescartavel(page, paginaAdmin, 'grupos');
  // Relógio fixo no início do caso mantém os grupos estáveis mesmo perto da
  // meia-noite; os avisos são preparados no PostgreSQL descartável depois.
  await page.clock.setFixedTime(new Date());
  prepararAvisosDescartaveis(conta, [
    {
      id: 'e6200000-0000-4000-8000-00000000d101',
      type: 'training_reminder',
      sourceEventKey: 'e2e-6.2-grupos-hoje', // gitleaks:allow
      resourceId: null,
      title: 'Aviso de hoje',
      body: 'Aviso não lido do grupo Hoje.',
      createdAgoSeconds: 60,
      readAgoSeconds: null,
    },
    {
      id: 'e6200000-0000-4000-8000-00000000d102',
      type: 'training_reminder_24h',
      sourceEventKey: 'e2e-6.2-grupos-semana', // gitleaks:allow
      resourceId: null,
      title: 'Aviso da semana',
      body: 'Aviso não lido do grupo Esta semana.',
      createdAgoSeconds: 3 * 24 * 60 * 60,
      readAgoSeconds: null,
    },
    {
      id: 'e6200000-0000-4000-8000-00000000d103',
      type: 'training_reminder_5h',
      sourceEventKey: 'e2e-6.2-grupos-anteriores', // gitleaks:allow
      resourceId: null,
      title: 'Aviso anterior lido',
      body: 'Aviso já lido do grupo Anteriores.',
      createdAgoSeconds: 10 * 24 * 60 * 60,
      readAgoSeconds: 9 * 24 * 60 * 60,
    },
  ]);

  await page.goto('/notificacoes');
  await expect(page.getByRole('heading', { name: 'Notificações' })).toBeVisible();
  const secoes = page.locator('main section[aria-label]');
  await expect(secoes).toHaveCount(3);
  expect(
    await secoes.evaluateAll((elementos) =>
      elementos.map((elemento) => elemento.getAttribute('aria-label')),
    ),
  ).toEqual(['Hoje', 'Esta semana', 'Anteriores']);
  await expect(secoes.nth(0).getByRole('heading', { name: 'Hoje', exact: true })).toBeVisible();
  await expect(
    secoes.nth(1).getByRole('heading', { name: 'Esta semana', exact: true }),
  ).toBeVisible();
  await expect(
    secoes.nth(2).getByRole('heading', { name: 'Anteriores', exact: true }),
  ).toBeVisible();

  const itemHoje = itemDaCaixa(page, 'Aviso de hoje');
  await expect(itemHoje).toHaveAttribute('data-lido', 'false');
  await expect(itemHoje.getByTestId('ponto-nao-lida')).toBeVisible();
  await expect(itemHoje.getByRole('button')).toHaveCount(1);
  const itemSemana = itemDaCaixa(page, 'Aviso da semana');
  await expect(itemSemana).toHaveAttribute('data-lido', 'false');
  await expect(itemSemana.getByTestId('ponto-nao-lida')).toBeVisible();
  const itemAnterior = itemDaCaixa(page, 'Aviso anterior lido');
  await expect(itemAnterior).toHaveAttribute('data-lido', 'true');
  await expect(itemAnterior.getByTestId('ponto-nao-lida')).toHaveCount(0);
  await expect(itemAnterior.getByRole('button')).toHaveCount(0);
  await expect(secoes.nth(0)).toContainText('Aviso de hoje');
  await expect(secoes.nth(1)).toContainText('Aviso da semana');
  await expect(secoes.nth(2)).toContainText('Aviso anterior lido');

  const estiloDaLista = await secoes.nth(0).locator('ul').evaluate((elemento) => {
    const computado = getComputedStyle(elemento);
    return {
      raio: Number.parseFloat(computado.borderTopLeftRadius),
      borda: Number.parseFloat(computado.borderTopWidth),
      fundo: computado.backgroundColor,
    };
  });
  expect(estiloDaLista.raio).toBeGreaterThan(0);
  expect(estiloDaLista.borda).toBeGreaterThan(0);
  expect(estiloDaLista.fundo).not.toBe('rgba(0, 0, 0, 0)');

  const rodape = page.locator('main footer');
  await expect(rodape).toBeVisible();
  const status = rodape.locator('p[aria-live="polite"]');
  await expect(status).toHaveText('2 avisos não lidos.');
  await expect(rodape.getByText('2 avisos não lidos.', { exact: true })).toBeVisible();

  const marcarLidas = page.getByRole('button', { name: 'Marcar lidas', exact: true });
  await expect(marcarLidas).toBeVisible();
  await marcarLidas.click();
  await expect(status).toHaveText('Tudo lido por aqui.');
  await expect(page.getByRole('button', { name: 'Marcar lidas', exact: true })).toHaveCount(0);
  await expect(page.locator('main li[data-aviso][data-lido="false"]')).toHaveCount(0);
  await expect(page.locator('main [data-testid="ponto-nao-lida"]')).toHaveCount(0);
});

test('6.2 A21: marcar lidas em lote persiste a primeira leitura e cobrança nova chega com push desligado', async ({
  page,
  paginaAdmin,
  browser,
}) => {
  const conta = await criarContaAtivaDescartavel(page, paginaAdmin, 'cobranca');
  const perfil = await lerJson<{
    preferences: { push_training_reminders: boolean; push_league_and_billing: boolean };
  }>(page, 'GET', '/api/atleta/meu-perfil');
  expect(perfil.status).toBe(200);
  expect(perfil.corpo.preferences).toMatchObject({
    push_training_reminders: false,
    push_league_and_billing: false,
  });

  const titulo = tituloFinanceiro('cobranca 6.2');
  const [cobranca] = await criarCobrancaApi(paginaAdmin, {
    categoria: CATEGORIA_DAS_CONTAS,
    titulo,
    valorCentavos: 2500,
    vencimento: dataCivilDaquiA(12),
    atletaIds: [conta.usuarioID],
  });
  try {
    const caixa = await lerCaixaDeNotificacoes(page);
    expect(caixa.unread_count).toBe(2);
    const avisosDeCobranca = avisosPorTipo(caixa, 'charge_created');
    expect(avisosDeCobranca).toHaveLength(1);
    expect(avisosDeCobranca[0]).toMatchObject({
      title: 'Nova cobrança',
      body: 'Você tem uma nova cobrança. Toque para ver os detalhes.',
      read_at: null,
      destination: '/cobrancas',
    });
    expect(caixa.notifications[0].id).toBe(avisosDeCobranca[0].id);
    expect(caixa.notifications.map((aviso) => aviso.type)).toContain('registration_approved');

    await page.goto('/notificacoes');
    await expect(page.getByRole('heading', { name: 'Notificações' })).toBeVisible();
    const itemCobranca = itemDaCaixa(page, 'Nova cobrança');
    await expect(itemCobranca.getByRole('link')).toHaveAttribute('href', '/cobrancas');
    await expect(page.getByText('2 avisos não lidos.')).toBeVisible();
    await page.getByRole('button', { name: 'Marcar lidas' }).click();
    await expect(page.getByText('Tudo lido por aqui.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Marcar lidas' })).toHaveCount(0);
    await expect(
      page.locator('main li[data-aviso]').filter({ hasText: 'Nova cobrança' }),
    ).toHaveAttribute('data-lido', 'true');

    const caixaDepois = await lerCaixaDeNotificacoes(page);
    expect(caixaDepois.unread_count).toBe(0);
    expect(caixaDepois.notifications).toHaveLength(2);
    expect(caixaDepois.notifications.every((aviso) => aviso.read_at !== null)).toBe(true);
    const primeiraLeitura = new Map(
      caixaDepois.notifications.map((aviso) => [aviso.id, aviso.read_at]),
    );
    const limite = caixaDepois.notifications[0].id;

    // Repetir o lote não reabre nem reescreve a primeira data de leitura.
    const repeticao = await marcarLidasAte(page, limite);
    expect(repeticao.unread_count).toBe(0);
    const caixaRepetida = await lerCaixaDeNotificacoes(page);
    for (const aviso of caixaRepetida.notifications) {
      expect(aviso.read_at).toBe(primeiraLeitura.get(aviso.id));
    }

    const segunda = await abrirSessaoComCredenciais(
      browser,
      conta.identidade.email,
      conta.identidade.senha,
    );
    try {
      await segunda.pagina.waitForURL('**/inicio');
      const caixaSegunda = await lerCaixaDeNotificacoes(segunda.pagina);
      expect(caixaSegunda.unread_count).toBe(0);
      for (const aviso of caixaSegunda.notifications) {
        expect(aviso.read_at).toBe(primeiraLeitura.get(aviso.id));
      }
    } finally {
      await segunda.contexto.close();
    }

    // Aviso já lido mantém o link interno e abre a tela de cobranças.
    await itemDaCaixa(page, 'Nova cobrança').getByRole('link').click();
    await page.waitForURL((url) => url.pathname === '/cobrancas');
    await expect(page.getByRole('heading', { name: 'Cobranças' })).toBeVisible();
  } finally {
    await cancelarCobrancaApi(paginaAdmin, cobranca.id, 'Limpeza 6.2').catch(() => undefined);
  }
});

test('6.2 A21: tentativa de marcar aviso alheio ou fora do escopo responde 404 sem alterar leitura', async ({
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const dona = await abrirPaginaDe('mascCompTitular');
  const antes = await lerCaixaDeNotificacoes(dona.pagina);
  const avisoAlheio = antes.notifications.find((aviso) => aviso.title === 'Cobrança E2E criada');
  expect(avisoAlheio, 'aviso não lido da massa de masc_comp').toBeTruthy();
  expect(avisoAlheio?.read_at).toBeNull();

  const outroAtleta = await abrirPaginaDe('mascCompSegundo');
  const tentativas = await Promise.all([
    pedirMarcarAvisoComoLido(outroAtleta.pagina, avisoAlheio!.id),
    pedirMarcarLidasAte(outroAtleta.pagina, avisoAlheio!.id),
    pedirMarcarAvisoComoLido(outroAtleta.pagina, 'nao-e-um-uuid'),
    pedirMarcarAvisoComoLido(paginaAdmin, avisoAlheio!.id),
    pedirMarcarLidasAte(paginaAdmin, avisoAlheio!.id),
  ]);
  for (const tentativa of tentativas) {
    expect(tentativa.status).toBe(404);
  }

  const depois = await lerCaixaDeNotificacoes(dona.pagina);
  const avisoDepois = depois.notifications.find((aviso) => aviso.id === avisoAlheio!.id);
  expect(avisoDepois?.read_at).toBeNull();
  expect(depois.unread_count).toBe(1);
});

test('6.2 A21: visitante, coach e conta pendente são barrados na caixa de notificações', async ({
  paginaVisitante,
  paginaCoach,
  abrirPaginaDe,
}) => {
  expect((await pedirCentral(paginaVisitante, 'GET', '/api/notificacoes')).status).toBe(401);
  expect(
    (await pedirMarcarAvisoComoLido(paginaVisitante, 'e2000000-0000-4000-8000-000000000801'))
      .status,
  ).toBe(401);
  expect(
    (
      await pedirMarcarLidasAte(
        paginaVisitante,
        'e2000000-0000-4000-8000-000000000801',
      )
    ).status,
  ).toBe(401);

  expect((await pedirCentral(paginaCoach, 'GET', '/api/notificacoes')).status).toBe(403);
  expect(
    (await pedirMarcarAvisoComoLido(paginaCoach, 'e2000000-0000-4000-8000-000000000801')).status,
  ).toBe(403);
  expect(
    (await pedirMarcarLidasAte(paginaCoach, 'e2000000-0000-4000-8000-000000000801')).status,
  ).toBe(403);

  const pendente = await abrirPaginaDe('mascCompPendente');
  expect((await pedirCentral(pendente.pagina, 'GET', '/api/notificacoes')).status).toBe(403);
  await pendente.pagina.goto('/notificacoes');
  await expect(pendente.pagina).toHaveURL(/\/cadastro\/em-analise$/);
  await expect(
    pendente.pagina.getByRole('heading', { name: 'Cadastro enviado!' }),
  ).toBeVisible();
});

test('6.2 A21: eventos de agenda alterado e cancelado chegam com destino /agenda e deduplicam sem web push', async ({
  page,
  paginaAdmin,
  abrirPaginaDe,
}) => {
  await criarContaAtivaDescartavel(page, paginaAdmin, 'agenda');
  const outraCategoria = await abrirPaginaDe('mascBaseTitular');
  const caixaOutraAntes = await lerCaixaDeNotificacoes(outraCategoria.pagina);
  const titulo = tituloUnico('Evento A21');
  let evento: EventoDoAdminApi | null = null;
  let cancelado = false;

  try {
    const criacao = await criarEventoDoAdmin(paginaAdmin, `${titulo}-chave`, {
      category_id: CATEGORIA_DAS_CONTAS,
      tipo: 'game',
      titulo,
      data: '2035-12-02',
      hora: '19:30',
      local: 'Ginásio E2E 6.2',
      descricao: 'Nota inicial 6.2',
    });
    expect(criacao.status, JSON.stringify(criacao.corpo)).toBe(201);
    evento = criacao.corpo.eventos?.[0] ?? null;
    expect(evento).toBeTruthy();
    if (evento === null) return;

    // Publicação inicial e reenvio idempotente não geram aviso.
    const caixaInicial = await lerCaixaDeNotificacoes(page);
    expect(caixaInicial.unread_count).toBe(1);
    expect(caixaInicial.notifications.map((aviso) => aviso.type)).toEqual([
      'registration_approved',
    ]);
    const reenvio = await criarEventoDoAdmin(paginaAdmin, `${titulo}-chave`, {
      category_id: CATEGORIA_DAS_CONTAS,
      tipo: 'game',
      titulo,
      data: '2035-12-02',
      hora: '19:30',
      local: 'Ginásio E2E 6.2',
      descricao: 'Nota inicial 6.2',
    });
    expect([200, 201]).toContain(reenvio.status);
    expect(reenvio.corpo.eventos?.[0]?.id).toBe(evento.id);
    expect((await lerCaixaDeNotificacoes(page)).unread_count).toBe(1);

    // Gravação sem mudança preserva a revisão e não gera aviso.
    const semMudanca = await editarEventoDoAdmin(paginaAdmin, evento.id, {
      tipo: evento.tipo,
      titulo: evento.titulo,
      data: dataCivilNoFuso(evento.inicio),
      hora: horaCivilNoFuso(evento.inicio),
      local: evento.local,
      descricao: evento.descricao ?? '',
      revisao: evento.revisao,
    });
    expect(semMudanca.status).toBe(200);
    expect(semMudanca.corpo.revisao).toBe(evento.revisao);
    expect((await lerCaixaDeNotificacoes(page)).unread_count).toBe(1);

    const alteracao = await editarEventoDoAdmin(paginaAdmin, evento.id, {
      tipo: evento.tipo,
      titulo: evento.titulo,
      data: dataCivilNoFuso(evento.inicio),
      hora: horaCivilNoFuso(evento.inicio),
      local: 'Ginásio E2E 6.2 alterado',
      descricao: evento.descricao ?? '',
      revisao: evento.revisao,
    });
    expect(alteracao.status).toBe(200);
    expect(alteracao.corpo.revisao).toBe(2);

    const caixaAlterada = await lerCaixaDeNotificacoes(page);
    expect(caixaAlterada.unread_count).toBe(2);
    const alterados = avisosPorTipo(caixaAlterada, 'agenda_event', 'Evento alterado');
    expect(alterados).toHaveLength(1);
    expect(alterados[0]).toMatchObject({
      body: `O evento "${titulo}" foi alterado. Confira em Agenda.`,
      destination: '/agenda',
      read_at: null,
    });
    expect(caixaAlterada.notifications[0].id).toBe(alterados[0].id);

    await page.goto('/notificacoes');
    await expect(page.getByRole('heading', { name: 'Notificações' })).toBeVisible();
    const linkAlterado = itemDaCaixa(page, 'Evento alterado').getByRole('link');
    await expect(linkAlterado).toHaveAttribute('href', '/agenda');
    await linkAlterado.click();
    await page.waitForURL((url) => url.pathname === '/agenda');

    const caixaDepoisDaLeitura = await lerCaixaDeNotificacoes(page);
    expect(caixaDepoisDaLeitura.unread_count).toBe(1);
    expect(avisosPorTipo(caixaDepoisDaLeitura, 'agenda_event', 'Evento alterado')[0]?.read_at).not
      .toBeNull();

    // Reenvio depois da leitura é conflito de revisão, não duplica o aviso nem
    // reabre a leitura.
    const leituraOriginal = avisosPorTipo(
      caixaDepoisDaLeitura,
      'agenda_event',
      'Evento alterado',
    )[0]?.read_at;
    const repetida = await editarEventoDoAdmin(paginaAdmin, evento.id, {
      tipo: evento.tipo,
      titulo: evento.titulo,
      data: dataCivilNoFuso(evento.inicio),
      hora: horaCivilNoFuso(evento.inicio),
      local: 'Ginásio E2E 6.2 alterado',
      descricao: evento.descricao ?? '',
      revisao: 1,
    });
    expect(repetida.status).toBe(409);
    const caixaAposConflito = await lerCaixaDeNotificacoes(page);
    expect(avisosPorTipo(caixaAposConflito, 'agenda_event', 'Evento alterado')).toHaveLength(1);
    expect(
      avisosPorTipo(caixaAposConflito, 'agenda_event', 'Evento alterado')[0]?.read_at,
    ).toBe(leituraOriginal);

    const cancelamento = await cancelarEventoDoAdmin(paginaAdmin, evento.id, 2);
    expect(cancelamento.status).toBe(200);
    expect(cancelamento.corpo.cancelado_em).not.toBeNull();
    cancelado = true;

    const caixaCancelada = await lerCaixaDeNotificacoes(page);
    expect(caixaCancelada.unread_count).toBe(2);
    const cancelados = avisosPorTipo(caixaCancelada, 'agenda_event', 'Evento cancelado');
    expect(cancelados).toHaveLength(1);
    expect(cancelados[0]).toMatchObject({
      body: `O evento "${titulo}" foi cancelado. Confira em Agenda.`,
      destination: '/agenda',
      read_at: null,
    });
    await page.goto('/notificacoes');
    const linkCancelado = itemDaCaixa(page, 'Evento cancelado').getByRole('link');
    await expect(linkCancelado).toHaveAttribute('href', '/agenda');
    await linkCancelado.click();
    await page.waitForURL((url) => url.pathname === '/agenda');
    const caixaFinal = await lerCaixaDeNotificacoes(page);
    expect(caixaFinal.unread_count).toBe(1);
    expect(avisosPorTipo(caixaFinal, 'agenda_event', 'Evento cancelado')[0]?.read_at).not
      .toBeNull();

    const caixaOutraDepois = await lerCaixaDeNotificacoes(outraCategoria.pagina);
    expect(caixaOutraDepois.notifications.map((aviso) => aviso.id)).toEqual(
      caixaOutraAntes.notifications.map((aviso) => aviso.id),
    );
  } finally {
    if (evento !== null && !cancelado) {
      const lista = await lerEventosDoAdmin(paginaAdmin, CATEGORIA_DAS_CONTAS);
      const atual = lista.find((item) => item.id === evento?.id);
      if (atual && atual.cancelado_em === null) {
        await cancelarEventoDoAdmin(paginaAdmin, atual.id, atual.revisao).catch(() => undefined);
      }
    }
  }
});

test('6.2 A21: avisos de etapa aberta, atualizada, convocação publicada e cancelada chegam com destino da etapa mesmo com push desligado', async ({
  page,
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const conta = await criarContaAtivaDescartavel(page, paginaAdmin, 'ligas');
  const massaFemComp = await abrirPaginaDe('femCompTitular');
  const caixaMassaAntes = await lerCaixaDeNotificacoes(massaFemComp.pagina);
  let etapaID: string | null = null;
  let titulo = '';
  try {
    const perfil = await lerJson<{
      preferences: { push_training_reminders: boolean; push_league_and_billing: boolean };
    }>(page, 'GET', '/api/atleta/meu-perfil');
    expect(perfil.status).toBe(200);
    expect(perfil.corpo.preferences).toMatchObject({
      push_training_reminders: false,
      push_league_and_billing: false,
    });

    titulo = tituloDaEtapa('A21 liga');
    const etapa = await criarEtapa(paginaAdmin, corpoDeEtapa(CATEGORIA_DAS_CONTAS, titulo));
    etapaID = etapa.id;
    const destino = `/convocacoes?etapa=${etapa.id}`;

    const caixaAberta = await lerCaixaDeNotificacoes(page);
    expect(caixaAberta.unread_count).toBe(2);
    const abertos = avisosPorTipo(caixaAberta, 'league_stage_opened');
    expect(abertos).toHaveLength(1);
    expect(abertos[0]).toMatchObject({
      title: 'Etapa de liga aberta',
      body: `A etapa "${titulo}" foi aberta para a sua categoria. Confira em Convocações.`,
      destination: destino,
      read_at: null,
    });
    expect(caixaAberta.notifications[0].id).toBe(abertos[0].id);

    await page.goto('/notificacoes');
    await expect(page.getByRole('heading', { name: 'Notificações' })).toBeVisible();
    const linkAberto = itemDaCaixa(page, 'Etapa de liga aberta').getByRole('link');
    await expect(linkAberto).toHaveAttribute('href', destino);
    await linkAberto.click();
    await page.waitForURL((url) => {
      return url.pathname === '/convocacoes' && url.searchParams.get('etapa') === etapa.id;
    });
    await expect(
      page.getByRole('heading', { name: 'Você estará disponível para esta etapa?' }),
    ).toBeVisible();

    const caixaAposAbertura = await lerCaixaDeNotificacoes(page);
    expect(caixaAposAbertura.unread_count).toBe(1);
    expect(avisosPorTipo(caixaAposAbertura, 'league_stage_opened')[0]?.read_at).not.toBeNull();

    const atualizada = await editarEtapa(paginaAdmin, etapa, {
      local: 'Ginásio E2E 6.2 atualizado',
    });
    expect(atualizada.revisao).toBe(2);

    const caixaAtualizada = await lerCaixaDeNotificacoes(page);
    expect(caixaAtualizada.unread_count).toBe(2);
    const atualizados = avisosPorTipo(caixaAtualizada, 'league_stage_updated');
    expect(atualizados).toHaveLength(1);
    expect(atualizados[0]).toMatchObject({
      title: 'Etapa de liga atualizada',
      body: `A data, o horário ou o local da etapa "${titulo}" foram alterados. Confira em Convocações.`,
      destination: destino,
      read_at: null,
    });
    expect(avisosPorTipo(caixaAtualizada, 'league_stage_opened')).toHaveLength(1);

    const duplicada = await lerJson<EtapaLiga>(
      paginaAdmin,
      'PATCH',
      `/api/admin/etapas/${etapa.id}`,
      {
        ...corpoDeEtapa(CATEGORIA_DAS_CONTAS, titulo, {
          inicio: etapa.inicio,
          prazo: etapa.prazo_disponibilidade,
          previsao: etapa.previsao_publicacao,
          local: 'Ginásio E2E 6.2 duplicado',
        }),
        revisao: etapa.revisao,
      },
    );
    expect(duplicada.status).toBe(409);
    const caixaAposDuplicada = await lerCaixaDeNotificacoes(page);
    expect(avisosPorTipo(caixaAposDuplicada, 'league_stage_updated')).toHaveLength(1);
    expect(
      avisosPorTipo(caixaAposDuplicada, 'league_stage_updated')[0]?.read_at,
    ).toBeNull();

    // A resposta afirmativa e o fechamento do prazo habilitam a publicação real
    // da lista, que gera callup_published só para a conta convocada.
    const disponibilidade = await responderDisponibilidade(page, etapa.id, true, 0);
    expect(disponibilidade.status, JSON.stringify(disponibilidade.corpo)).toBe(200);
    const editada = await editarEtapa(paginaAdmin, atualizada, {
      prazo_disponibilidade: somarHoras(-3),
      previsao_publicacao: somarHoras(-2),
    });
    expect(editada.revisao).toBe(3);
    const fechada = await aguardarEncerramentoDaDisponibilidade(paginaAdmin, etapa.id, 4);
    const montagem = await lerMontagemDeConvocacao(paginaAdmin, etapa.id);
    expect(montagem.status, JSON.stringify(montagem.corpo)).toBe(200);
    const candidato = montagem.corpo.grupos
      .flatMap((grupo) => grupo.candidatos.map((item) => ({ id: item.id, grupo: item.grupo })))
      .find((item) => item.id === conta.usuarioID);
    expect(candidato, 'conta descartável na montagem da convocação').toBeTruthy();
    const publicada = await publicarEtapa(paginaAdmin, etapa.id, fechada.revisao, [
      { atleta_id: conta.usuarioID, grupo: candidato!.grupo },
    ]);
    expect(publicada.status, JSON.stringify(publicada.corpo)).toBe(200);
    expect(publicada.corpo.etapa.estado).toBe('published');

    const caixaPublicada = await lerCaixaDeNotificacoes(page);
    expect(caixaPublicada.unread_count).toBe(3);
    const convocacoes = avisosPorTipo(caixaPublicada, 'callup_published');
    expect(convocacoes).toHaveLength(1);
    expect(convocacoes[0]).toMatchObject({
      title: 'Convocação publicada',
      body: `A lista de convocados da etapa "${titulo}" foi publicada. Confira em Convocações.`,
      destination: destino,
      read_at: null,
    });
    await page.goto('/notificacoes');
    await expect(
      itemDaCaixa(page, 'Convocação publicada').getByRole('link'),
    ).toHaveAttribute('href', destino);

    const antesDoCancelamento = await detalharEtapaDoAdmin(paginaAdmin, etapa.id);
    const cancelamento = await cancelarEtapa(paginaAdmin, etapa.id, antesDoCancelamento.revisao);
    expect(cancelamento.status).toBe(200);
    expect(cancelamento.corpo.estado).toBe('cancelled');

    const caixaCancelada = await lerCaixaDeNotificacoes(page);
    expect(caixaCancelada.unread_count).toBe(4);
    expect(avisosPorTipo(caixaCancelada, 'callup_published')).toHaveLength(1);
    const cancelados = avisosPorTipo(caixaCancelada, 'league_stage_cancelled');
    expect(cancelados).toHaveLength(1);
    expect(cancelados[0]).toMatchObject({
      title: 'Etapa de liga cancelada',
      body: `A etapa "${titulo}" foi cancelada. Confira em Convocações.`,
      destination: destino,
      read_at: null,
    });
    await page.goto('/notificacoes');
    const linkCancelado = itemDaCaixa(page, 'Etapa de liga cancelada').getByRole('link');
    await expect(linkCancelado).toHaveAttribute('href', destino);
    await linkCancelado.click();
    await page.waitForURL((url) => {
      return url.pathname === '/convocacoes' && url.searchParams.get('etapa') === etapa.id;
    });
    const caixaFinal = await lerCaixaDeNotificacoes(page);
    expect(avisosPorTipo(caixaFinal, 'league_stage_cancelled')[0]?.read_at).not.toBeNull();
    const caixaMassaDepois = await lerCaixaDeNotificacoes(massaFemComp.pagina);
    expect(caixaMassaDepois.notifications.map((aviso) => aviso.id)).toEqual(
      caixaMassaAntes.notifications.map((aviso) => aviso.id),
    );
    expect(caixaMassaDepois.unread_count).toBe(caixaMassaAntes.unread_count);
  } finally {
    if (etapaID !== null) {
      await cancelarSeAtiva(paginaAdmin, etapaID).catch(() => undefined);
    }
  }
});
