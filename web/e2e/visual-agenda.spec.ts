// Pares visuais do lote 6.1 (Agenda): A09, A10 e B08.
//
// Cada caso nasce neste arquivo, como manda docs/testes-e2e.md, e leva o seu
// próprio roteiro para `executarCasoVisual`. As respostas de leitura são
// fixadas no contexto da captura (datas civis do par) para a foto não
// depender do dia em que a suíte roda; o login continua sendo o real de A02.
// Assim o asssunto visual é o estado da tela, não a massa relativa.

import { expect, test, type Page } from '@playwright/test';

import { ETAPAS } from './fixtures/dados';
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

const ITENS_DE_NOVEMBRO = [
  {
    origem: 'liga',
    id: ETAPAS.abertaMascComp,
    tipo: 'competicao',
    titulo: 'Etapa 3 · Fase classificatória',
    inicio: '2026-11-22T11:00:00Z',
    local: 'Ginásio La Salle · Canoas',
    destino: `/convocacoes?etapa=${ETAPAS.abertaMascComp}`,
  },
  {
    origem: 'evento',
    id: 'e2000000-0000-4000-8000-000000000699',
    tipo: 'friendly',
    titulo: 'Siena x Grêmio Náutico União',
    inicio: '2026-11-29T13:00:00Z',
    local: 'Em casa',
    destino: '/agenda?evento=e2000000-0000-4000-8000-000000000699',
  },
];

const ANIVERSARIANTES_DE_NOVEMBRO = [
  { nome: 'Ana Lima', dia: 18, mes: 11 },
  { nome: 'Lívia Costa', dia: 24, mes: 11 },
  { nome: 'Bruno Reis', dia: 27, mes: 11 },
];

async function abrirAgenda(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'mascCompTitular');
  await pagina.clock.install({ time: new Date('2026-11-06T12:00:00-03:00') });
  await pagina.route('**/api/atleta/agenda/itens*', async (route) => {
    const url = new URL(route.request().url());
    const mes = url.searchParams.get('mes') ?? '2026-11';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ mes, itens: ITENS_DE_NOVEMBRO }),
    });
  });
  await pagina.goto(caso.rotaApp);
  await expect(pagina.getByRole('heading', { name: 'Novembro de 2026' })).toBeVisible();
  await expect(pagina.getByRole('link', { name: /Etapa 3 · Fase classificatória/ })).toBeVisible();
  await expect(pagina.getByRole('link', { name: /Siena x Grêmio Náutico União/ })).toBeVisible();
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function abrirAniversarios(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'mascCompTitular');
  await pagina.clock.install({ time: new Date('2026-11-18T12:00:00-03:00') });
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

async function abrirFormularioDeEvento(pagina: Page, caso: CasoVisual): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'adminPrincipal');
  await pagina.clock.install({ time: new Date('2026-11-18T12:00:00-03:00') });

  const categorias = [
    { id: 'masc_comp', nome: 'Masculino Competição' },
    { id: 'masc_base', nome: 'Masculino Base' },
    { id: 'fem_comp', nome: 'Feminino Competição' },
    { id: 'fem_base', nome: 'Feminino Base' },
  ];
  await pagina.route('**/api/admin/painel', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        categories: categorias.map((categoria) => ({
          category_id: categoria.id,
          name: categoria.nome,
          active_athletes: 0,
          pending_registrations: 0,
          pending_receipts: 0,
          pending_total: 0,
        })),
      }),
    });
  });
  await pagina.route('**/api/notificacoes*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ unread_count: 0, notifications: [] }),
    });
  });
  await pagina.route('**/api/admin/agenda/eventos*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ eventos: [] }),
    });
  });

  await pagina.goto(caso.rotaApp);
  await pagina.getByRole('button', { name: 'Novo evento' }).click();
  const dialogo = pagina.getByRole('dialog', { name: 'Novo evento' });
  await expect(dialogo).toBeVisible();
  await dialogo.getByRole('button', { name: 'Jogo', exact: true }).click();
  await dialogo.getByLabel('Título').fill('Liga Gaúcha · Etapa 3');
  await dialogo.getByLabel('Data', { exact: true }).fill('2026-11-22');
  await dialogo.getByLabel('Horário').fill('08:00');
  await dialogo.getByLabel('Local').fill('Ginásio La Salle · Canoas');
  await dialogo.getByLabel('Mostrar para').selectOption('all');
  await expect(dialogo.getByLabel('Mostrar para')).toHaveValue('all');
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

test('visual 6.1 A09: agenda de competições em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A09, browser, info, abrirAgenda);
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
});
