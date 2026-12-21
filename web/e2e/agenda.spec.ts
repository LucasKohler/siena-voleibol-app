// Agenda (lote 6.1): B08, A09 e A10 contra a stack descartável real.
//
// Os casos publicam as suas próprias ocorrências em meses futuros fixos (ou
// no mês corrente quando a tela precisa mostrá-las) e usam uma conta da seed
// para a edição de perfil, devolvida ao nascimento original ao final. Os
// avisos de alteração/cancelamento gerados pelos próprios eventos são
// marcados como lidos nas contas afetadas. Assim os pilotos visuais e a
// verificação 1.2 continuam válidos em qualquer ordem da suíte.

import { expect, type Page } from '@playwright/test';

import {
  atualizarNascimentoDoAtleta,
  cancelarEventoDoAdmin,
  criarEventoDoAdmin,
  dataCivilNoFuso,
  dataDoMes,
  deslocarMes,
  editarEventoDoAdmin,
  esperarAgendaCarregada,
  esperarB08Pronta,
  horaCivilNoFuso,
  lerAniversarios,
  lerEventosDoAdmin,
  lerItensDoMes,
  lerJsonAgenda,
  lerPerfilDoAtleta,
  marcarAvisosDaAgendaComoLidos,
  mesCorrenteNoNavegador,
  mesCorrenteDoServidor,
  mesSeguinte,
  nomeDoMes,
  rotuloDoMes,
  tituloUnico,
  type AniversariosApi,
  type EventoDoAdminApi,
  type PedidoDeCriacaoDeEvento,
} from './fixtures/agenda';
import { ETAPAS, EVENTOS, TREINO_DISTRIBUICAO } from './fixtures/dados';
import { abrirSessao, testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

type TipoDoEvento = PedidoDeCriacaoDeEvento['tipo'];

const CATEGORIA_FIXTURE = 'e2e_sem_elegiveis';

function dataBRDeIso(data: string): string {
  const [ano, mes, dia] = data.split('-');
  return `${dia}/${mes}/${ano}`;
}

function horaBRDeHora(hora: string): string {
  return hora.replace(':', 'h');
}

const NOME_DA_CATEGORIA: Record<string, string> = {
  masc_comp: 'Masculino Competição',
  masc_base: 'Masculino Base',
  fem_comp: 'Feminino Competição',
  fem_base: 'Feminino Base',
  e2e_sem_elegiveis: 'Categoria E2E Sem Elegíveis',
};

async function abrirB08(pagina: Page, categoria: string): Promise<void> {
  await pagina.goto(`/admin/agenda?category_id=${encodeURIComponent(categoria)}`);
  await esperarB08Pronta(pagina);
  // O login da fixture passa por B01, cuja gravação assíncrona da primeira
  // categoria pode vencer o category_id da URL. O seletor visível é a
  // autoridade do recorte: garante a categoria pedida antes de abrir o B08.
  const botao = pagina
    .getByRole('group', { name: 'Categorias' })
    .getByRole('button', { name: NOME_DA_CATEGORIA[categoria] ?? categoria, exact: true });
  if ((await botao.getAttribute('aria-pressed')) !== 'true') {
    await botao.click();
  }
  await expect(botao).toHaveAttribute('aria-pressed', 'true');
}

async function publicarSerie(
  pagina: Page,
  categoria: string,
  titulo: string,
  data: string,
  repetirAte: string,
  tipo: TipoDoEvento = 'game',
): Promise<EventoDoAdminApi[]> {
  const resposta = await criarEventoDoAdmin(pagina, `${titulo}-chave`, {
    category_id: categoria,
    tipo,
    titulo,
    data,
    hora: '19:30',
    local: 'Ginásio Agenda E2E',
    repetir_ate: repetirAte,
  });
  expect(resposta.status, JSON.stringify(resposta.corpo)).toBe(201);
  const eventos = resposta.corpo.eventos ?? [];
  expect(eventos.length).toBeGreaterThan(0);
  return eventos;
}

async function preencherEvento(
  formulario: ReturnType<Page['getByRole']>,
  dados: {
    titulo: string;
    data: string;
    hora: string;
    local: string;
    descricao?: string;
    repetirAte?: string;
    audiencia?: string;
  },
): Promise<void> {
  await formulario.getByLabel('Título').fill(dados.titulo);
  await formulario.getByLabel('Data', { exact: true }).fill(dataBRDeIso(dados.data));
  await formulario.getByLabel('Horário').fill(horaBRDeHora(dados.hora));
  await formulario.getByLabel('Local').fill(dados.local);
  if (dados.descricao !== undefined) {
    await formulario.getByLabel('Descrição (opcional)').fill(dados.descricao);
  }
  if (dados.repetirAte !== undefined) {
    await formulario
      .getByLabel('Repetir semanalmente até (opcional)')
      .fill(dataBRDeIso(dados.repetirAte));
  }
  if (dados.audiencia !== undefined) {
    await formulario.getByLabel('Mostrar para').selectOption(dados.audiencia);
  }
}

async function abrirNovoEvento(pagina: Page) {
  const link = pagina.getByRole('link', { name: 'Novo evento' });
  await expect(link).toBeVisible();
  await link.click();
  await pagina.waitForURL((url) => url.pathname === '/admin/agenda/novo-evento');
  const formulario = pagina.getByRole('form', { name: 'Novo evento' });
  await expect(formulario).toBeVisible();
  await expect(
    pagina.getByRole('region', { name: 'Formulário de novo evento' }),
  ).toBeVisible();
  return formulario;
}

// ---------------------------------------------------------------------------
// Publicação de eventos em B08
// ---------------------------------------------------------------------------

test('Publicação para uma categoria', async ({ paginaAdmin, abrirPaginaDe }) => {
  const mes = await mesCorrenteNoNavegador(paginaAdmin);
  const titulo = tituloUnico('Publicacao categoria');
  const data = dataDoMes(mes, 22);

  await abrirB08(paginaAdmin, 'fem_comp');
  const dialogo = await abrirNovoEvento(paginaAdmin);
  await expect(dialogo.getByLabel('Mostrar para')).toHaveValue('fem_comp');
  await preencherEvento(dialogo, {
    titulo,
    data,
    hora: '19:30',
    local: 'Ginásio da categoria E2E',
    descricao: 'Evento sintético da publicação de uma categoria.',
  });
  await dialogo.getByRole('button', { name: 'Publicar na agenda' }).click();

  await expect(paginaAdmin.getByText('Evento publicado na agenda.')).toBeVisible();
  const cartao = paginaAdmin.getByRole('article', { name: titulo, exact: true });
  await expect(cartao).toBeVisible();
  await expect(cartao).toContainText('Ginásio da categoria E2E');

  const lista = await lerEventosDoAdmin(paginaAdmin, 'fem_comp');
  const criado = lista.find((evento) => evento.titulo === titulo);
  expect(criado, 'evento criado na lista do admin').toBeTruthy();
  expect(criado?.category_id).toBe('fem_comp');
  expect(criado?.revisao).toBe(1);
  expect(criado?.cancelado_em).toBeNull();

  const { pagina: atleta } = await abrirPaginaDe('femCompTitular');
  await atleta.goto('/agenda');
  await esperarAgendaCarregada(atleta);
  await expect(atleta.getByRole('link', { name: new RegExp(titulo) })).toBeVisible();

  const { pagina: outraCategoria } = await abrirPaginaDe('mascCompTitular');
  await outraCategoria.goto('/agenda');
  await esperarAgendaCarregada(outraCategoria);
  await expect(outraCategoria.getByRole('link', { name: new RegExp(titulo) })).toHaveCount(0);
});

test('Publicação para todas as categorias', async ({ paginaAdmin, abrirPaginaDe }) => {
  const mes = await mesCorrenteNoNavegador(paginaAdmin);
  const titulo = tituloUnico('Publicacao geral');
  const data = dataDoMes(mes, 23);

  await abrirB08(paginaAdmin, 'fem_base');
  const dialogo = await abrirNovoEvento(paginaAdmin);
  await expect(dialogo.getByLabel('Mostrar para')).toHaveValue('fem_base');
  await preencherEvento(dialogo, {
    titulo,
    data,
    hora: '10:00',
    local: 'Salão E2E',
    descricao: 'Evento sintético da audiência geral.',
    audiencia: 'all',
  });
  await expect(dialogo.getByLabel('Mostrar para')).toHaveValue('all');
  await dialogo.getByRole('button', { name: 'Publicar na agenda' }).click();

  await expect(paginaAdmin.getByText('Evento publicado na agenda.')).toBeVisible();
  const cartao = paginaAdmin.getByRole('article', { name: titulo, exact: true });
  await expect(cartao).toBeVisible();
  await expect(cartao).toContainText('Todas as categorias');

  const lista = await lerEventosDoAdmin(paginaAdmin, 'all');
  const criado = lista.find((evento) => evento.titulo === titulo);
  expect(criado?.category_id).toBe('all');

  for (const chave of ['femCompTitular', 'mascBaseTitular']) {
    const { pagina: atleta } = await abrirPaginaDe(chave);
    await atleta.goto('/agenda');
    await esperarAgendaCarregada(atleta);
    await expect(atleta.getByRole('link', { name: new RegExp(titulo) })).toBeVisible();
  }
});

test('Reenvio de publicação e dados inválidos', async ({ paginaAdmin }) => {
  const mes = await mesCorrenteNoNavegador(paginaAdmin);
  const titulo = tituloUnico('Reenvio idempotente');
  const data = dataDoMes(mes, 24);
  const chaves: string[] = [];
  const corpos: string[] = [];
  const statusDasTentativas: number[] = [];

  await abrirB08(paginaAdmin, 'masc_comp');
  await paginaAdmin.route('**/api/admin/agenda/eventos', async (route) => {
    const pedido = route.request();
    if (pedido.method() !== 'POST') {
      await route.continue();
      return;
    }
    chaves.push(pedido.headers()['idempotency-key'] ?? '');
    corpos.push(pedido.postData() ?? '');
    if (chaves.length === 1) {
      // A primeira gravação chega ao servidor e some do ponto de vista da
      // tela: o retry explícito precisa reenviar exatamente a mesma chave e
      // o mesmo corpo, recuperando a publicação original sem duplicar.
      const original = await route.fetch();
      statusDasTentativas.push(original.status());
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'unavailable', message: 'falha sintética' } }),
      });
      return;
    }
    const retentativa = await route.fetch();
    statusDasTentativas.push(retentativa.status());
    await route.fulfill({ response: retentativa });
  });

  const dialogo = await abrirNovoEvento(paginaAdmin);
  await preencherEvento(dialogo, {
    titulo,
    data,
    hora: '18:45',
    local: 'Arena do reenvio E2E',
    descricao: 'Ocorrência sintética do reenvio.',
  });
  await dialogo.getByRole('button', { name: 'Publicar na agenda' }).click();

  await expect(
    paginaAdmin.getByText(
      'Não foi possível confirmar a publicação do evento. O rascunho foi preservado; tente novamente para reenviar a mesma tentativa.',
    ),
  ).toBeVisible();
  await expect(dialogo.getByLabel('Título')).toBeDisabled();
  await expect(dialogo.getByRole('button', { name: 'Tentar novamente' })).toBeVisible();

  const retentativa = paginaAdmin.waitForResponse(
    (resposta) =>
      resposta.request().method() === 'POST' &&
      resposta.url().endsWith('/api/admin/agenda/eventos'),
  );
  await dialogo.getByRole('button', { name: 'Tentar novamente' }).click();
  const respostaDaRetentativa = await retentativa;
  expect([200, 201]).toContain(respostaDaRetentativa.status());
  await expect(paginaAdmin.getByText('Evento publicado na agenda.')).toBeVisible();
  await paginaAdmin.unroute('**/api/admin/agenda/eventos');

  expect(chaves).toHaveLength(2);
  expect(chaves[0]).not.toBe('');
  expect(chaves[1]).toBe(chaves[0]);
  expect(corpos[1]).toBe(corpos[0]);
  expect(statusDasTentativas[0]).toBe(201);
  expect([200, 201]).toContain(statusDasTentativas[1]);

  const depoisDoRetry = await lerEventosDoAdmin(paginaAdmin, 'masc_comp');
  expect(depoisDoRetry.filter((evento) => evento.titulo === titulo)).toHaveLength(1);

  // Mesma chave com conteúdo diferente é conflito sem gravar.
  const conflito = await criarEventoDoAdmin(paginaAdmin, chaves[0], {
    category_id: 'masc_comp',
    tipo: 'game',
    titulo,
    data,
    hora: '18:45',
    local: 'Outro local E2E',
  });
  expect(conflito.status).toBe(409);
  const depoisDoConflito = await lerEventosDoAdmin(paginaAdmin, 'masc_comp');
  expect(depoisDoConflito.filter((evento) => evento.titulo === titulo)).toHaveLength(1);

  // Dados inválidos na tela não disparam mutação.
  const outroDialogo = await abrirNovoEvento(paginaAdmin);
  await outroDialogo.getByRole('button', { name: 'Publicar na agenda' }).click();
  await expect(outroDialogo.getByRole('alert')).toContainText('Informe o título do evento.');
  await outroDialogo.getByRole('button', { name: 'Cancelar' }).click();
  await expect(outroDialogo).toBeHidden();

  const invalidoNaApi = await criarEventoDoAdmin(
    paginaAdmin,
    `${titulo}-invalido`,
    {
      category_id: 'masc_comp',
      tipo: 'game',
      titulo,
      data: '2031-13-40',
      hora: '18:45',
      local: 'Arena do reenvio E2E',
    },
  );
  expect(invalidoNaApi.status).toBe(400);
  const depoisDoInvalido = await lerEventosDoAdmin(paginaAdmin, 'masc_comp');
  expect(depoisDoInvalido.filter((evento) => evento.titulo === titulo)).toHaveLength(1);
});

test('Proteção da gestão', async ({
  paginaVisitante,
  paginaCoach,
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const statusDoVisitante = await paginaVisitante.evaluate(async () => {
    const resposta = await fetch('/api/admin/agenda/eventos?category_id=all');
    return resposta.status;
  });
  expect(statusDoVisitante).toBe(401);

  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const statusDoAtleta = await atleta.evaluate(async () => {
    const resposta = await fetch('/api/admin/agenda/eventos?category_id=all');
    return resposta.status;
  });
  expect(statusDoAtleta).toBe(403);

  const titulo = tituloUnico('Tentativa proibida');
  const statusDaMutacao = await atleta.evaluate(async (pedido) => {
    const resposta = await fetch('/api/admin/agenda/eventos', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Idempotency-Key': 'tentativa-proibida-e2e', // gitleaks:allow
      },
      body: JSON.stringify(pedido),
    });
    return resposta.status;
  }, {
    category_id: 'masc_comp',
    tipo: 'game',
    titulo,
    data: '2031-01-06',
    hora: '19:00',
    local: 'Ginásio proibido E2E',
  } satisfies PedidoDeCriacaoDeEvento);
  expect([401, 403]).toContain(statusDaMutacao);
  expect((await lerEventosDoAdmin(paginaAdmin, 'all')).some((evento) => evento.titulo === titulo)).toBe(false);

  const statusDoCoach = await paginaCoach.evaluate(async () => {
    const resposta = await fetch('/api/admin/agenda/eventos?category_id=all');
    return resposta.status;
  });
  expect(statusDoCoach).toBe(403);

  const statusDoAdmin = await paginaAdmin.evaluate(async () => {
    const resposta = await fetch('/api/admin/agenda/eventos?category_id=all');
    return resposta.status;
  });
  expect(statusDoAdmin).toBe(200);
});

// ---------------------------------------------------------------------------
// Recorrência semanal de eventos
// ---------------------------------------------------------------------------

test('Repetição com virada de mês', async ({ paginaAdmin, abrirPaginaDe }) => {
  const titulo = tituloUnico('Serie virada');
  const eventos = await publicarSerie(
    paginaAdmin,
    'masc_base',
    titulo,
    '2031-07-29',
    '2031-08-12',
  );
  expect(eventos).toHaveLength(3);
  expect(eventos.map((evento) => dataCivilNoFuso(evento.inicio))).toEqual([
    '2031-07-29',
    '2031-08-05',
    '2031-08-12',
  ]);

  await abrirB08(paginaAdmin, 'masc_base');
  await expect(
    paginaAdmin.getByRole('article', { name: titulo, exact: true }),
  ).toHaveCount(3);

  const { pagina: atleta } = await abrirPaginaDe('mascBaseTitular');
  const julho = await lerItensDoMes(atleta, '2031-07');
  const agosto = await lerItensDoMes(atleta, '2031-08');
  const ids = new Set(eventos.map((evento) => evento.id));
  expect(julho.itens.filter((item) => ids.has(item.id))).toHaveLength(1);
  expect(agosto.itens.filter((item) => ids.has(item.id))).toHaveLength(2);
  expect(julho.itens.find((item) => ids.has(item.id))?.inicio).toBe(eventos[0].inicio);
});

test('Limite e falha na publicação', async ({ paginaAdmin }) => {
  const titulo52 = tituloUnico('Serie limite 52');
  const resposta52 = await criarEventoDoAdmin(paginaAdmin, `${titulo52}-chave`, {
    category_id: CATEGORIA_FIXTURE,
    tipo: 'social',
    titulo: titulo52,
    data: '2031-01-06',
    hora: '08:00',
    local: 'Limite E2E',
    repetir_ate: '2031-12-29',
  });
  expect(resposta52.status, JSON.stringify(resposta52.corpo)).toBe(201);
  expect(resposta52.corpo.eventos).toHaveLength(52);

  const titulo53 = tituloUnico('Serie limite 53');
  const resposta53 = await criarEventoDoAdmin(paginaAdmin, `${titulo53}-chave`, {
    category_id: CATEGORIA_FIXTURE,
    tipo: 'social',
    titulo: titulo53,
    data: '2031-01-06',
    hora: '08:00',
    local: 'Limite E2E',
    repetir_ate: '2032-01-05',
  });
  expect([400, 409, 422]).toContain(resposta53.status);
  const listaDaFixture = await lerEventosDoAdmin(paginaAdmin, CATEGORIA_FIXTURE);
  expect(listaDaFixture.filter((evento) => evento.titulo === titulo53)).toHaveLength(0);

  const tituloInvalido = tituloUnico('Serie data invalida');
  const respostaInvalida = await criarEventoDoAdmin(
    paginaAdmin,
    `${tituloInvalido}-chave`,
    {
      category_id: CATEGORIA_FIXTURE,
      tipo: 'social',
      titulo: tituloInvalido,
      data: '2031-02-10',
      hora: '08:00',
      local: 'Limite E2E',
      repetir_ate: '2031-02-03',
    },
  );
  expect(respostaInvalida.status).toBe(400);
  expect(
    (await lerEventosDoAdmin(paginaAdmin, CATEGORIA_FIXTURE)).filter(
      (evento) => evento.titulo === tituloInvalido,
    ),
  ).toHaveLength(0);

  await abrirB08(paginaAdmin, 'masc_comp');
  await paginaAdmin.route('**/api/admin/agenda/eventos', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'internal', message: 'falha sintética' } }),
      });
      return;
    }
    await route.continue();
  });
  const tituloDaFalha = tituloUnico('Falha de publicacao');
  const dialogo = await abrirNovoEvento(paginaAdmin);
  await preencherEvento(dialogo, {
    titulo: tituloDaFalha,
    data: '2031-06-03',
    hora: '20:00',
    local: 'Ginásio da falha E2E',
  });
  await dialogo.getByRole('button', { name: 'Publicar na agenda' }).click();
  await expect(
    paginaAdmin.getByText(
      'Não foi possível confirmar a publicação do evento. O rascunho foi preservado; tente novamente para reenviar a mesma tentativa.',
    ),
  ).toBeVisible();
  await expect(dialogo.getByLabel('Título')).toBeDisabled();
  await dialogo.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialogo).toBeHidden();
  await paginaAdmin.unroute('**/api/admin/agenda/eventos');
  expect(
    (await lerEventosDoAdmin(paginaAdmin, 'masc_comp')).some(
      (evento) => evento.titulo === tituloDaFalha,
    ),
  ).toBe(false);
});

// ---------------------------------------------------------------------------
// Edição e cancelamento por ocorrência
// ---------------------------------------------------------------------------

test('Correção de uma ocorrência futura', async ({ paginaAdmin, abrirPaginaDe }) => {
  const tituloOriginal = tituloUnico('Serie correcao');
  const tituloCorrigido = `${tituloOriginal} corrigida`;
  const eventos = await publicarSerie(
    paginaAdmin,
    'masc_comp',
    tituloOriginal,
    '2031-09-02',
    '2031-09-16',
  );
  expect(eventos).toHaveLength(3);

  await abrirB08(paginaAdmin, 'masc_comp');
  const cartoes = paginaAdmin.getByRole('article', { name: tituloOriginal, exact: true });
  await expect(cartoes).toHaveCount(3);
  await cartoes
    .nth(1)
    .getByRole('button', { name: `Editar evento ${tituloOriginal}` })
    .click();

  const dialogo = paginaAdmin.getByRole('dialog', { name: 'Editar evento' });
  await expect(dialogo).toBeVisible();
  await expect(dialogo.getByLabel('Título')).toHaveValue(tituloOriginal);
  await expect(dialogo.getByText(/audiência não muda depois da criação/)).toBeVisible();

  const pedidoDeEdicao = paginaAdmin.waitForRequest(
    (pedido) =>
      pedido.method() === 'PATCH' &&
      pedido.url().includes('/api/admin/agenda/eventos/'),
  );
  await dialogo.getByLabel('Título').fill(tituloCorrigido);
  await dialogo.getByLabel('Local').fill('Ginásio corrigido E2E');
  await dialogo.getByLabel('Descrição (opcional)').fill('Ocorrência corrigida pela gestão.');
  await dialogo.getByRole('button', { name: 'Salvar alterações' }).click();
  const pedido = await pedidoDeEdicao;
  const corpo = JSON.parse(pedido.postData() ?? '{}') as Record<string, unknown>;
  expect(corpo).not.toHaveProperty('category_id');
  expect(corpo).not.toHaveProperty('repetir_ate');
  expect(corpo.revisao).toBe(1);
  expect(corpo.data).toBe('2031-09-09');
  expect(corpo.hora).toBe('19:30');
  expect(corpo.local).toBe('Ginásio corrigido E2E');

  await expect(paginaAdmin.getByText('Evento atualizado.')).toBeVisible();
  await expect(
    paginaAdmin.getByRole('article', { name: tituloCorrigido, exact: true }),
  ).toBeVisible();
  await expect(
    paginaAdmin.getByRole('article', { name: tituloOriginal, exact: true }),
  ).toHaveCount(2);

  const lista = await lerEventosDoAdmin(paginaAdmin, 'masc_comp');
  const daSerie = lista
    .filter((evento) => eventos.some((criado) => criado.id === evento.id))
    .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
  expect(daSerie.map((evento) => evento.titulo)).toEqual([
    tituloOriginal,
    tituloCorrigido,
    tituloOriginal,
  ]);
  expect(daSerie.map((evento) => evento.revisao)).toEqual([1, 2, 1]);
  expect(daSerie.map((evento) => evento.category_id)).toEqual([
    'masc_comp',
    'masc_comp',
    'masc_comp',
  ]);

  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const setembro = await lerItensDoMes(atleta, '2031-09');
  const ocorrencia = setembro.itens.find((item) => item.id === eventos[1].id);
  expect(ocorrencia?.titulo).toBe(tituloCorrigido);
  expect(setembro.itens.find((item) => item.id === eventos[0].id)?.titulo).toBe(tituloOriginal);
  expect(setembro.itens.find((item) => item.id === eventos[2].id)?.titulo).toBe(tituloOriginal);
  await marcarAvisosDaAgendaComoLidos(atleta, [tituloOriginal, tituloCorrigido]);
  for (const chave of ['mascCompSegundo', 'mascCompTelefone']) {
    const { pagina } = await abrirPaginaDe(chave);
    await marcarAvisosDaAgendaComoLidos(pagina, [tituloOriginal, tituloCorrigido]);
  }
});

test('Cancelamento confirmado', async ({ paginaAdmin, abrirPaginaDe }) => {
  const titulo = tituloUnico('Serie cancelamento');
  const eventos = await publicarSerie(
    paginaAdmin,
    'masc_base',
    titulo,
    '2031-10-07',
    '2031-10-21',
  );
  expect(eventos).toHaveLength(3);

  await abrirB08(paginaAdmin, 'masc_base');
  const cartoes = paginaAdmin.getByRole('article', { name: titulo, exact: true });
  await expect(cartoes).toHaveCount(3);
  await cartoes
    .nth(1)
    .getByRole('button', { name: `Cancelar evento ${titulo}` })
    .click();

  const dialogo = paginaAdmin.getByRole('dialog', { name: 'Cancelar evento' });
  await expect(dialogo).toBeVisible();
  await expect(dialogo).toContainText('Somente esta ocorrência é cancelada');
  await dialogo.getByRole('button', { name: 'Cancelar evento' }).click();

  await expect(paginaAdmin.getByText('Evento cancelado.')).toBeVisible();
  const cancelado = paginaAdmin
    .getByRole('article', { name: titulo, exact: true })
    .filter({ hasText: 'Cancelado' });
  await expect(cancelado).toHaveCount(1);
  await expect(cancelado.getByRole('button', { name: `Editar evento ${titulo}` })).toHaveCount(0);
  await expect(
    paginaAdmin.getByRole('article', { name: titulo, exact: true }),
  ).toHaveCount(3);

  const lista = await lerEventosDoAdmin(paginaAdmin, 'masc_base');
  const daSerie = lista
    .filter((evento) => eventos.some((criado) => criado.id === evento.id))
    .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
  expect(daSerie.map((evento) => evento.cancelado_em === null)).toEqual([true, false, true]);
  expect(daSerie[1].revisao).toBe(2);

  const { pagina: atleta } = await abrirPaginaDe('mascBaseTitular');
  const outubro = await lerItensDoMes(atleta, '2031-10');
  const ids = new Set(eventos.map((evento) => evento.id));
  const visiveis = outubro.itens.filter((item) => ids.has(item.id));
  expect(visiveis.map((item) => item.id).sort()).toEqual([eventos[0].id, eventos[2].id].sort());
  expect(outubro.itens.some((item) => item.id === eventos[1].id)).toBe(false);
  await marcarAvisosDaAgendaComoLidos(atleta, [titulo]);
  const { pagina: segundoBase } = await abrirPaginaDe('mascBaseSegundo');
  await marcarAvisosDaAgendaComoLidos(segundoBase, [titulo]);
});

test('Disputa entre admins', async ({ paginaAdmin, paginaAdmin2, abrirPaginaDe }) => {
  const titulo = tituloUnico('Disputa de revisao');
  const tituloDoSegundoAdmin = `${titulo} vencedora`;
  const criacao = await criarEventoDoAdmin(paginaAdmin, `${titulo}-chave`, {
    category_id: 'masc_comp',
    tipo: 'game',
    titulo,
    data: '2031-11-04',
    hora: '19:00',
    local: 'Ginásio da disputa E2E',
  });
  expect(criacao.status).toBe(201);
  const evento = criacao.corpo.eventos?.[0];
  expect(evento).toBeTruthy();
  if (evento === undefined) {
    return;
  }

  await abrirB08(paginaAdmin, 'masc_comp');
  await paginaAdmin
    .getByRole('article', { name: titulo, exact: true })
    .getByRole('button', { name: `Editar evento ${titulo}` })
    .click();
  const edicao = paginaAdmin.getByRole('dialog', { name: 'Editar evento' });
  await expect(edicao).toBeVisible();

  const vencedora = await editarEventoDoAdmin(paginaAdmin2, evento.id, {
    tipo: evento.tipo,
    titulo: tituloDoSegundoAdmin,
    data: '2031-11-04',
    hora: '19:00',
    local: 'Ginásio da disputa E2E',
    descricao: '',
    revisao: evento.revisao,
  });
  expect(vencedora.status).toBe(200);
  expect(vencedora.corpo.revisao).toBe(2);

  await edicao.getByLabel('Título').fill(`${titulo} tentativa admin1`);
  await edicao.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(edicao.getByRole('alert')).toContainText(
    'O evento mudou desde a abertura. Atualize o evento para ver a revisão atual antes de editar de novo.',
  );
  await expect(edicao.getByRole('button', { name: 'Atualizar evento' })).toBeVisible();
  await edicao.getByRole('button', { name: 'Atualizar evento' }).click();
  await expect(edicao).toBeHidden();
  await expect(
    paginaAdmin.getByRole('article', { name: tituloDoSegundoAdmin, exact: true }),
  ).toBeVisible();
  await expect(
    paginaAdmin.getByRole('article', { name: `${titulo} tentativa admin1`, exact: true }),
  ).toHaveCount(0);

  await paginaAdmin
    .getByRole('article', { name: tituloDoSegundoAdmin, exact: true })
    .getByRole('button', { name: `Cancelar evento ${tituloDoSegundoAdmin}` })
    .click();
  const cancelamento = paginaAdmin.getByRole('dialog', { name: 'Cancelar evento' });
  await expect(cancelamento).toBeVisible();

  const cancelamentoVencedor = await cancelarEventoDoAdmin(paginaAdmin2, evento.id, 2);
  expect(cancelamentoVencedor.status).toBe(200);
  expect(cancelamentoVencedor.corpo.cancelado_em).not.toBeNull();

  await cancelamento.getByRole('button', { name: 'Cancelar evento' }).click();
  await expect(cancelamento.getByRole('alert')).toContainText(
    'O evento mudou desde a abertura da confirmação. Atualize o evento para ver a revisão atual antes de cancelar de novo.',
  );
  await expect(cancelamento.getByRole('button', { name: 'Atualizar evento' })).toBeVisible();
  await cancelamento.getByRole('button', { name: 'Atualizar evento' }).click();
  await expect(cancelamento).toBeHidden();
  const cancelado = paginaAdmin
    .getByRole('article', { name: tituloDoSegundoAdmin, exact: true })
    .filter({ hasText: 'Cancelado' });
  await expect(cancelado).toHaveCount(1);

  const final = (await lerEventosDoAdmin(paginaAdmin, 'masc_comp')).find(
    (item) => item.id === evento.id,
  );
  expect(final?.titulo).toBe(tituloDoSegundoAdmin);
  expect(final?.revisao).toBe(3);
  expect(final?.cancelado_em).not.toBeNull();
  for (const chave of ['mascCompTitular', 'mascCompSegundo', 'mascCompTelefone']) {
    const { pagina } = await abrirPaginaDe(chave);
    await marcarAvisosDaAgendaComoLidos(pagina, [titulo, tituloDoSegundoAdmin]);
  }
});

// ---------------------------------------------------------------------------
// Calendário mensal da categoria aprovada
// ---------------------------------------------------------------------------

test('Consulta ao calendário com três origens', async ({ abrirPaginaDe }) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const mes = await mesCorrenteDoServidor(atleta);
  const paginaDoMes = await lerItensDoMes(atleta, mes);

  const porId = new Map(paginaDoMes.itens.map((item) => [item.id, item]));
  expect(porId.get(EVENTOS.geral)?.origem).toBe('evento');
  expect(porId.get(TREINO_DISTRIBUICAO.distribuicaoId)?.origem).toBe('treino');
  expect(porId.get(ETAPAS.abertaMascComp)?.origem).toBe('liga');

  for (let indice = 1; indice < paginaDoMes.itens.length; indice += 1) {
    const anterior = Date.parse(paginaDoMes.itens[indice - 1].inicio);
    const atual = Date.parse(paginaDoMes.itens[indice].inicio);
    expect(atual, 'ordem cronológica da API').toBeGreaterThanOrEqual(anterior);
  }

  await atleta.goto('/agenda');
  await esperarAgendaCarregada(atleta);
  await expect(atleta.getByRole('heading', { name: rotuloDoMes(mes) })).toBeVisible();
  await expect(
    atleta.getByRole('link', { name: 'Aniversários' }),
  ).toHaveAttribute('href', '/agenda/aniversarios');

  const listaDoMes = atleta.getByRole('list', { name: 'Itens do mês' });
  await expect(listaDoMes.getByRole('listitem')).toHaveCount(paginaDoMes.itens.length);
  if (paginaDoMes.itens.length > 0) {
    const primeiro = paginaDoMes.itens[0];
    const ultimo = paginaDoMes.itens[paginaDoMes.itens.length - 1];
    await expect(listaDoMes.getByRole('listitem').first()).toContainText(primeiro.titulo);
    await expect(listaDoMes.getByRole('listitem').last()).toContainText(ultimo.titulo);
  }

  const eventoGeral = porId.get(EVENTOS.geral);
  expect(eventoGeral).toBeTruthy();
  if (eventoGeral !== undefined) {
    const dia = Number(dataCivilNoFuso(eventoGeral.inicio).slice(8, 10));
    await atleta.getByRole('button', { name: new RegExp(`^${dia} de `) }).first().click();
    const listaDoDia = atleta.getByRole('list', { name: 'Itens do dia' });
    const itensDoDia = paginaDoMes.itens.filter(
      (item) => dataCivilNoFuso(item.inicio) === dataCivilNoFuso(eventoGeral.inicio),
    );
    await expect(listaDoDia.getByRole('listitem')).toHaveCount(itensDoDia.length);
    await expect(listaDoDia).toContainText(eventoGeral.titulo);
    await atleta.getByRole('button', { name: 'Ver mês inteiro' }).click();
    await expect(atleta.getByRole('list', { name: 'Itens do mês' })).toBeVisible();
  }
});

test('Semana inicia no domingo e aba chama Competições', async ({ abrirPaginaDe }) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const mes = await mesCorrenteDoServidor(atleta);
  await atleta.goto('/agenda');
  await esperarAgendaCarregada(atleta);

  const abas = atleta.getByRole('navigation', { name: 'Seções da agenda' });
  const competicoes = abas.getByRole('link', { name: 'Competições' });
  await expect(competicoes).toHaveAttribute('aria-current', 'page');
  await expect(competicoes).toHaveAttribute('href', '/agenda');
  await expect(abas.getByRole('link', { name: 'Calendário' })).toHaveCount(0);
  await expect(abas.getByRole('link', { name: 'Aniversários' })).toHaveAttribute(
    'href',
    '/agenda/aniversarios',
  );
  await expect(atleta.getByRole('heading', { name: rotuloDoMes(mes) })).toBeVisible();

  const calendario = atleta.getByRole('region', { name: 'Calendário do mês' });
  await expect(calendario).toBeVisible();
  await expect(
    calendario.locator('div[aria-hidden="true"]').first().locator('span'),
  ).toHaveText(['D', 'S', 'T', 'Q', 'Q', 'S', 'S']);

  const busca = atleta.getByRole('searchbox', { name: 'Buscar evento' });
  await expect(busca).toBeVisible();
  await busca.fill('Evento Geral E2E');
  await expect(atleta.getByRole('link', { name: /Evento Geral E2E/ })).toBeVisible();
  await expect(
    atleta.getByRole('link', { name: /Treino E2E Distribuicao Masc Comp/ }),
  ).toHaveCount(0);
  await busca.fill('termo-sem-resultado-e2e');
  await expect(
    atleta.getByText('Nenhum evento encontrado para essa busca'),
  ).toBeVisible();
  await busca.fill('');
});

test('Selo de convocação aberta no item da agenda', async ({ abrirPaginaDe }) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const mes = await mesCorrenteDoServidor(atleta);
  const dados = await lerItensDoMes(atleta, mes);
  const etapa = dados.itens.find((item) => item.id === ETAPAS.abertaMascComp);
  const evento = dados.itens.find((item) => item.id === EVENTOS.geral);
  expect(etapa?.origem).toBe('liga');
  expect(etapa?.convocacao_aberta).toBe(true);
  expect(evento?.origem).toBe('evento');
  expect(evento?.convocacao_aberta ?? false).toBe(false);

  await atleta.goto('/agenda');
  await esperarAgendaCarregada(atleta);
  const linkDaEtapa = atleta.getByRole('link', {
    name: new RegExp(etapa?.titulo ?? '^$'),
  });
  await expect(linkDaEtapa).toBeVisible();
  await expect(
    linkDaEtapa.getByText('Convocação aberta', { exact: true }),
  ).toBeVisible();
  const linkDoEvento = atleta.getByRole('link', {
    name: new RegExp(evento?.titulo ?? '^$'),
  });
  await expect(linkDoEvento).toBeVisible();
  await expect(
    linkDoEvento.getByText('Convocação aberta', { exact: true }),
  ).toHaveCount(0);
});

test('Limite civil do mês e destinos', async ({ paginaAdmin, abrirPaginaDe }) => {
  const mes = await mesCorrenteNoNavegador(paginaAdmin);
  const proximo = mesSeguinte(mes);
  const tituloDaVirada = tituloUnico('Virada meia-noite');
  const criacao = await criarEventoDoAdmin(paginaAdmin, `${tituloDaVirada}-chave`, {
    category_id: 'masc_comp',
    tipo: 'game',
    titulo: tituloDaVirada,
    data: dataDoMes(proximo, 1),
    hora: '00:00',
    local: 'Arena da virada E2E',
  });
  expect(criacao.status, JSON.stringify(criacao.corpo)).toBe(201);
  const criado = criacao.corpo.eventos?.[0];
  expect(criado).toBeTruthy();

  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const atual = await lerItensDoMes(atleta, mes);
  expect(atual.itens.some((item) => item.id === criado?.id)).toBe(false);

  await atleta.goto('/agenda');
  await esperarAgendaCarregada(atleta);
  await expect(atleta.getByRole('link', { name: new RegExp(tituloDaVirada) })).toHaveCount(0);
  await atleta.getByRole('button', { name: 'Próximo mês' }).click();
  await expect(atleta.getByRole('heading', { name: rotuloDoMes(proximo) })).toBeVisible();
  await expect(atleta.getByRole('link', { name: new RegExp(tituloDaVirada) })).toBeVisible();

  const seguinte = await lerItensDoMes(atleta, proximo);
  const daVirada = seguinte.itens.find((item) => item.id === criado?.id);
  expect(daVirada).toBeTruthy();
  if (daVirada !== undefined) {
    expect(dataCivilNoFuso(daVirada.inicio)).toBe(dataDoMes(proximo, 1));
    expect(horaCivilNoFuso(daVirada.inicio)).toBe('00:00');
  }

  // Os três destinos vêm da API e são links internos coerentes com a origem.
  const eventoGeral = atual.itens.find((item) => item.id === EVENTOS.geral);
  const treino = atual.itens.find((item) => item.id === TREINO_DISTRIBUICAO.distribuicaoId);
  const etapa = atual.itens.find((item) => item.id === ETAPAS.abertaMascComp);
  expect(eventoGeral?.destino).toBe(`/agenda?evento=${EVENTOS.geral}`);
  expect(treino?.destino).toBe(`/treino?treino=${TREINO_DISTRIBUICAO.distribuicaoId}`);
  expect(etapa?.destino).toBe(`/convocacoes?etapa=${ETAPAS.abertaMascComp}`);

  await atleta.goto('/agenda');
  await esperarAgendaCarregada(atleta);
  await atleta.getByRole('link', { name: new RegExp(eventoGeral?.titulo ?? '^$') }).click();
  const detalhe = atleta.getByRole('dialog', { name: eventoGeral?.titulo ?? '' });
  await expect(detalhe).toBeVisible();
  await expect(detalhe).toContainText('Salão E2E');

  await atleta.goto('/agenda');
  await esperarAgendaCarregada(atleta);
  await Promise.all([
    atleta.waitForURL(
      (url) =>
        url.pathname === '/treino' &&
        url.searchParams.get('treino') === TREINO_DISTRIBUICAO.distribuicaoId,
    ),
    atleta.getByRole('link', { name: new RegExp(treino?.titulo ?? '^$') }).click(),
  ]);

  await atleta.goto('/agenda');
  await esperarAgendaCarregada(atleta);
  await Promise.all([
    atleta.waitForURL(
      (url) =>
        url.pathname === '/convocacoes' &&
        url.searchParams.get('etapa') === ETAPAS.abertaMascComp,
    ),
    atleta.getByRole('link', { name: new RegExp(etapa?.titulo ?? '^$') }).click(),
  ]);
});

test('Acesso direto fora do recorte', async ({ abrirPaginaDe }) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const mes = await mesCorrenteDoServidor(atleta);
  const paginaDoMes = await lerItensDoMes(atleta, mes);
  expect(paginaDoMes.itens.some((item) => item.id === EVENTOS.serieSeletiva[0])).toBe(false);

  const detalheAlheio = await lerJsonAgenda(
    atleta,
    'GET',
    `/api/atleta/agenda/eventos/${EVENTOS.serieSeletiva[0]}`,
  );
  expect(detalheAlheio.status).toBe(404);
  const detalheCancelado = await lerJsonAgenda(
    atleta,
    'GET',
    `/api/atleta/agenda/eventos/${EVENTOS.canceladoFemBase}`,
  );
  expect(detalheCancelado.status).toBe(404);

  await atleta.goto(`/agenda?evento=${EVENTOS.serieSeletiva[0]}&category_id=fem_comp`);
  await esperarAgendaCarregada(atleta);
  const indisponivel = atleta.getByRole('dialog', { name: 'Evento' });
  await expect(indisponivel).toBeVisible();
  await expect(indisponivel).toContainText('Este evento não está disponível para você.');
  await expect(indisponivel).not.toContainText('Seletiva E2E Fem Comp');
  await expect(atleta.getByText('Seletiva E2E Fem Comp')).toHaveCount(0);

  await atleta.goto(`/agenda?evento=${EVENTOS.canceladoFemBase}`);
  await esperarAgendaCarregada(atleta);
  await expect(atleta.getByRole('dialog', { name: 'Evento' })).toContainText(
    'Este evento não está disponível para você.',
  );
  await expect(atleta.getByText('Evento Cancelado E2E Fem Base')).toHaveCount(0);
});

test('Vazio e falha de consulta', async ({ abrirPaginaDe }) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const vazioNaApi = await lerItensDoMes(atleta, '2019-01');
  expect(vazioNaApi.mes).toBe('2019-01');
  expect(vazioNaApi.itens).toEqual([]);

  let tentativas = 0;
  await atleta.route('**/api/atleta/agenda/itens*', async (route) => {
    tentativas += 1;
    if (tentativas === 1) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'internal', message: 'falha sintética' } }),
      });
      return;
    }
    await route.continue();
  });
  await atleta.goto('/agenda');
  await expect(
    atleta.getByRole('heading', { name: 'Não foi possível carregar a agenda' }),
  ).toBeVisible();
  await expect(atleta.getByText('Tente novamente em instantes.')).toBeVisible();
  await atleta.unroute('**/api/atleta/agenda/itens*');
  await atleta.getByRole('button', { name: 'Tentar novamente' }).click();
  await esperarAgendaCarregada(atleta);
  await expect(atleta.getByRole('link', { name: /Evento Geral E2E/ })).toBeVisible();

  await atleta.route('**/api/atleta/agenda/itens*', async (route) => {
    const url = new URL(route.request().url());
    const mes = url.searchParams.get('mes') ?? '2020-01';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ mes, itens: [] }),
    });
  });
  await atleta.getByRole('button', { name: 'Mês anterior' }).click();
  await expect(atleta.getByText('Nenhum item neste mês')).toBeVisible();
  await expect(atleta.getByRole('region', { name: 'Calendário do mês' })).toBeVisible();
  await atleta.unroute('**/api/atleta/agenda/itens*');
});

// ---------------------------------------------------------------------------
// Aniversariantes do mês de todo o clube
// ---------------------------------------------------------------------------

test('Aniversários entre categorias', async ({ abrirPaginaDe }) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const aniversarios = await lerAniversarios(atleta);

  expect(Object.keys(aniversarios).sort()).toEqual([
    'aniversariantes',
    'hoje',
    'mes',
    'mes_seguinte',
  ]);
  expect(Array.isArray(aniversarios.mes_seguinte)).toBe(true);
  for (const item of [
    ...aniversarios.aniversariantes,
    ...(aniversarios.mes_seguinte ?? []),
  ]) {
    expect(Object.keys(item).sort()).toEqual([
      'categoria_nome',
      'dia',
      'mes',
      'nome',
      'posicao_principal',
    ]);
  }
  for (const item of aniversarios.aniversariantes) {
    expect(item.mes).toBe(aniversarios.mes);
  }
  expect(aniversarios.aniversariantes).toEqual(
    expect.arrayContaining([
      {
        nome: 'José María Fernández de los Ángeles Júnior',
        dia: 5,
        mes: aniversarios.mes,
        categoria_nome: 'Masculino Competição',
        posicao_principal: 'Ponta',
      },
      {
        nome: 'Base Titular Masc',
        dia: 12,
        mes: aniversarios.mes,
        categoria_nome: 'Masculino Base',
        posicao_principal: 'Levantador',
      },
      {
        nome: 'Base Titular Fem',
        dia: 20,
        mes: aniversarios.mes,
        categoria_nome: 'Feminino Base',
        posicao_principal: 'Central',
      },
    ]),
  );
  for (const ausente of [
    'Rui Recusado Masc Comp',
    'Pedro Pendente Masc Comp',
    'Base Pendente Masc',
    'Pendente Fem Comp',
    'Base Pendente Fem',
  ]) {
    expect(aniversarios.aniversariantes.some((item) => item.nome === ausente)).toBe(false);
  }
  for (let indice = 1; indice < aniversarios.aniversariantes.length; indice += 1) {
    expect(aniversarios.aniversariantes[indice].dia).toBeGreaterThanOrEqual(
      aniversarios.aniversariantes[indice - 1].dia,
    );
  }

  await atleta.goto('/agenda/aniversarios');
  await expect(
    atleta.getByRole('heading', {
      name: `Aniversariantes de ${nomeDoMes(aniversarios.mes)}`,
    }),
  ).toBeVisible();
  const deHoje = aniversarios.aniversariantes.filter(
    (item) => item.dia === aniversarios.hoje && item.mes === aniversarios.mes,
  );
  const doMes = aniversarios.aniversariantes.filter(
    (item) => !(item.dia === aniversarios.hoje && item.mes === aniversarios.mes),
  );
  const destaque = atleta.getByRole('region', { name: 'Aniversariantes de hoje' });
  if (deHoje.length > 0) {
    await expect(destaque).toBeVisible();
    await expect(destaque).toContainText('Hoje');
    for (const item of deHoje) {
      await expect(destaque).toContainText(item.nome);
      await expect(destaque).toContainText(`${item.dia} de ${nomeDoMes(item.mes)}`);
      if (item.categoria_nome && item.posicao_principal) {
        await expect(destaque).toContainText(
          `${item.categoria_nome} · ${item.posicao_principal}`,
        );
      }
    }
  } else {
    await expect(destaque).toHaveCount(0);
  }
  const lista = atleta.getByRole('list', {
    name: 'Aniversariantes do mês',
    exact: true,
  });
  await expect(lista.getByRole('listitem')).toHaveCount(doMes.length);
  await expect(atleta.locator('main')).not.toContainText(/\b(19|20)\d{2}\b/);
  await expect(atleta.locator('main')).not.toContainText(/\b\d{1,3} anos\b/);

  for (const item of doMes) {
    const linha = lista.getByRole('listitem').filter({ hasText: item.nome });
    await expect(linha).toContainText(`${item.dia} de ${nomeDoMes(item.mes)}`);
    await expect(linha.getByText('Hoje', { exact: true })).toHaveCount(0);
  }
  await expect(atleta.getByRole('link', { name: 'Competições' })).toHaveAttribute(
    'href',
    '/agenda',
  );
});

test('Aniversariante de hoje com cartão dourado e sem idade', async ({
  browser,
  abrirPaginaDe,
}) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const base = await lerAniversarios(atleta);
  const nascimentoHoje = `2000-${String(base.mes).padStart(2, '0')}-${String(base.hoje).padStart(2, '0')}`;
  const alvo = await abrirSessao(browser, 'femCompSegunda');
  const original = (await lerPerfilDoAtleta(alvo.pagina)).athlete.birth_date;
  try {
    await atualizarNascimentoDoAtleta(alvo.pagina, nascimentoHoje);
    const aniversarios = await lerAniversarios(atleta);
    const deHoje = aniversarios.aniversariantes.find(
      (item) =>
        item.nome === 'Beatriz Lima Duarte' &&
        item.dia === aniversarios.hoje &&
        item.mes === aniversarios.mes,
    );
    expect(deHoje).toBeTruthy();
    expect(deHoje?.categoria_nome).toBe('Feminino Competição');
    expect(deHoje?.posicao_principal).toBe('Líbero');

    await atleta.goto('/agenda/aniversarios');
    await expect(
      atleta.getByRole('heading', {
        name: `Aniversariantes de ${nomeDoMes(aniversarios.mes)}`,
      }),
    ).toBeVisible();
    const destaque = atleta.getByRole('region', { name: 'Aniversariantes de hoje' });
    await expect(destaque).toBeVisible();
    await expect(destaque).toContainText('Beatriz Lima Duarte');
    await expect(destaque).toContainText(
      `${aniversarios.hoje} de ${nomeDoMes(aniversarios.mes)}`,
    );
    await expect(destaque).toContainText('Feminino Competição · Líbero');
    await expect(destaque).toContainText('Hoje');
    await expect(destaque).toHaveClass(/bg-ouro-suave/);
    await expect(atleta.locator('main')).not.toContainText(/\b(19|20)\d{2}\b/);
    await expect(atleta.locator('main')).not.toContainText(/\b\d{1,3} anos\b/);
  } finally {
    await atualizarNascimentoDoAtleta(alvo.pagina, original);
    await alvo.contexto.close();
  }
});

test('Seção do mês seguinte visível', async ({ browser, abrirPaginaDe }) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const base = await lerAniversarios(atleta);
  const proximo = base.mes === 12 ? 1 : base.mes + 1;
  const nascimento = `2001-${String(proximo).padStart(2, '0')}-15`;
  const alvo = await abrirSessao(browser, 'mascBaseSegundo');
  const original = (await lerPerfilDoAtleta(alvo.pagina)).athlete.birth_date;
  try {
    await atualizarNascimentoDoAtleta(alvo.pagina, nascimento);
    const aniversarios = await lerAniversarios(atleta);
    const seguinte = aniversarios.mes_seguinte ?? [];
    const item = seguinte.find(
      (aniversariante) => aniversariante.nome === 'Base Segundo Masc',
    );
    expect(item).toMatchObject({
      nome: 'Base Segundo Masc',
      dia: 15,
      mes: proximo,
      categoria_nome: 'Masculino Base',
      posicao_principal: 'Central',
    });

    await atleta.goto('/agenda/aniversarios');
    await expect(
      atleta.getByRole('heading', { name: `Aniversariantes de ${nomeDoMes(proximo)}` }),
    ).toBeVisible();
    const secao = atleta.getByRole('region', {
      name: 'Aniversariantes do mês seguinte',
    });
    await expect(secao).toBeVisible();
    await expect(secao).toContainText('Mês seguinte');
    await expect(secao).toContainText('Base Segundo Masc');
    await expect(secao).toContainText(`15 de ${nomeDoMes(proximo)}`);
    await expect(secao).toContainText('Masculino Base · Central');
    await expect(atleta.locator('main')).not.toContainText(/\b(19|20)\d{2}\b/);
    await expect(atleta.locator('main')).not.toContainText(/\b\d{1,3} anos\b/);
  } finally {
    await atualizarNascimentoDoAtleta(alvo.pagina, original);
    await alvo.contexto.close();
  }
});

test('Atualização do cadastro', async ({ abrirPaginaDe }) => {
  const { pagina: referencia } = await abrirPaginaDe('mascCompTitular');
  const referenciaAniversarios = await lerAniversarios(referencia);
  const mesAtual = referenciaAniversarios.mes;
  const diaAtual = referenciaAniversarios.hoje === 15 ? 16 : 15;
  const outroMes = mesAtual === 1 ? 2 : 1;
  const nascimentoOutro = `2002-${String(outroMes).padStart(2, '0')}-15`;
  const nascimentoAtual = `2002-${String(mesAtual).padStart(2, '0')}-${String(diaAtual).padStart(2, '0')}`;

  const { pagina: atleta } = await abrirPaginaDe('mascBaseSegundo');
  const perfilInicial = await lerPerfilDoAtleta(atleta);
  const nome = perfilInicial.athlete.name;
  const nascimentoOriginal = perfilInicial.athlete.birth_date;

  try {
    await atualizarNascimentoDoAtleta(atleta, nascimentoOutro);
    await atleta.goto('/agenda/aniversarios');
    await expect(
      atleta
        .getByRole('list', { name: 'Aniversariantes do mês', exact: true })
        .getByText(nome),
    ).toHaveCount(0);
    await expect(
      atleta
        .getByRole('region', { name: 'Aniversariantes de hoje' })
        .getByText(nome),
    ).toHaveCount(0);
    expect(
      (await lerAniversarios(atleta)).aniversariantes.some((item) => item.nome === nome),
    ).toBe(false);

    await atleta.goto('/meu-perfil');
    await expect(atleta.locator('#perfil-nascimento')).toBeVisible();
    await atleta.locator('#perfil-nascimento').fill(dataBRDeIso(nascimentoAtual));
    const salvamento = atleta.waitForResponse(
      (resposta) =>
        resposta.request().method() === 'PATCH' &&
        resposta.url().endsWith('/api/atleta/meu-perfil'),
    );
    await atleta.getByRole('button', { name: 'Salvar alterações' }).click();
    expect((await salvamento).status()).toBe(200);

    await atleta.goto('/agenda/aniversarios');
    await expect(
      atleta.getByRole('heading', { name: `Aniversariantes de ${nomeDoMes(mesAtual)}` }),
    ).toBeVisible();
    const linha = atleta
      .getByRole('list', { name: 'Aniversariantes do mês', exact: true })
      .getByRole('listitem')
      .filter({ hasText: nome });
    await expect(linha).toContainText(`${diaAtual} de ${nomeDoMes(mesAtual)}`);
    await expect(linha).toContainText('Masculino Base · Central');
    await expect(atleta.locator('main')).not.toContainText(/\b(19|20)\d{2}\b/);
    await expect(atleta.locator('main')).not.toContainText(/\b\d{1,3} anos\b/);

    const depois = await lerAniversarios(atleta);
    const item = depois.aniversariantes.find(
      (aniversariante) => aniversariante.nome === nome,
    );
    expect(item).toMatchObject({
      nome,
      dia: diaAtual,
      mes: mesAtual,
      categoria_nome: 'Masculino Base',
      posicao_principal: 'Central',
    });
    expect(Object.keys(item ?? {}).sort()).toEqual([
      'categoria_nome',
      'dia',
      'mes',
      'nome',
      'posicao_principal',
    ]);
  } finally {
    // Devolve a conta da seed ao nascimento original: a verificação da massa
    // e os pilotos de A10 continuam lendo a massa intacta.
    await atualizarNascimentoDoAtleta(atleta, nascimentoOriginal);
  }
});

test('Dia 29 de fevereiro', async ({ abrirPaginaDe }) => {
  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  const real = await lerAniversarios(atleta);
  if (real.mes === 2) {
    expect(real.aniversariantes).toContainEqual(
      expect.objectContaining({
        nome: 'María Clara Rodrigues de Almeida Santos',
        dia: 29,
        mes: 2,
      }),
    );
  }

  let hoje = 15;
  await atleta.route('**/api/atleta/agenda/aniversarios', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        mes: 2,
        hoje,
        aniversariantes: [
          { nome: 'María Clara Rodrigues de Almeida Santos', dia: 29, mes: 2 },
        ],
        mes_seguinte: [],
      } satisfies AniversariosApi),
    });
  });

  await atleta.goto('/agenda/aniversarios');
  await expect(atleta.getByRole('heading', { name: 'Aniversariantes de fevereiro' })).toBeVisible();
  const lista = atleta.getByRole('list', {
    name: 'Aniversariantes do mês',
    exact: true,
  });
  const linha = lista.getByRole('listitem').filter({
    hasText: 'María Clara Rodrigues de Almeida Santos',
  });
  await expect(linha).toContainText('29 de fevereiro');
  await expect(linha).not.toContainText('Hoje');
  await expect(atleta.locator('main')).not.toContainText(/\b(19|20)\d{2}\b/);
  await expect(atleta.locator('main')).not.toContainText(/\b\d{1,3} anos\b/);

  hoje = 29;
  await atleta.reload();
  await expect(atleta.getByRole('heading', { name: 'Aniversariantes de fevereiro' })).toBeVisible();
  const destaque = atleta.getByRole('region', { name: 'Aniversariantes de hoje' });
  await expect(destaque).toBeVisible();
  await expect(destaque).toContainText('María Clara Rodrigues de Almeida Santos');
  await expect(destaque).toContainText('Hoje');
  await expect(destaque).toContainText('29 de fevereiro');
  await expect(
    atleta.getByRole('list', { name: 'Aniversariantes do mês', exact: true }),
  ).toHaveCount(0);
  await atleta.unroute('**/api/atleta/agenda/aniversarios');
});

test('Acesso sem aprovação e mês sem aniversários', async ({
  browser,
  abrirPaginaDe,
}) => {
  const pendente = await abrirSessao(browser, 'mascCompPendente');
  try {
    const negado = await lerJsonAgenda(
      pendente.pagina,
      'GET',
      '/api/atleta/agenda/aniversarios',
    );
    expect(negado.status).toBe(403);
    await pendente.pagina.goto('/agenda/aniversarios');
    const restrito = pendente.pagina.getByRole('heading', {
      name: 'Acesso restrito aos aniversariantes',
    });
    const emAnalise = pendente.pagina.getByRole('heading', { name: 'Cadastro enviado!' });
    await expect(restrito.or(emAnalise).first()).toBeVisible();
  } finally {
    await pendente.contexto.close();
  }

  const { pagina: atleta } = await abrirPaginaDe('mascCompTitular');
  await atleta.route('**/api/atleta/agenda/aniversarios', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        mes: 2,
        hoje: 15,
        aniversariantes: [],
        mes_seguinte: [],
      } satisfies AniversariosApi),
    });
  });
  await atleta.goto('/agenda/aniversarios');
  await expect(atleta.getByRole('heading', { name: 'Aniversariantes de fevereiro' })).toBeVisible();
  await expect(atleta.getByText('Nenhum aniversariante neste mês')).toBeVisible();
  await expect(
    atleta.getByRole('list', { name: 'Aniversariantes do mês', exact: true }),
  ).toHaveCount(0);
  await atleta.unroute('**/api/atleta/agenda/aniversarios');
});

// ---------------------------------------------------------------------------
// Atalho do painel administrativo (B01 → B08)
// ---------------------------------------------------------------------------

test('Acesso à gestão e abertura de novo evento', async ({ paginaAdmin }) => {
  const nomeCategoria = 'Masculino Base';
  await paginaAdmin.goto('/admin');
  const seletor = paginaAdmin.getByRole('group', { name: 'Categorias' });
  await seletor.getByRole('button', { name: nomeCategoria }).click();
  await expect(seletor.getByRole('button', { name: nomeCategoria })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await paginaAdmin.getByRole('link', { name: /Agenda de eventos/ }).click();
  await paginaAdmin.waitForURL(
    (url) =>
      url.pathname === '/admin/agenda' && url.searchParams.get('category_id') === 'masc_base',
  );
  await esperarB08Pronta(paginaAdmin);
  await expect(
    paginaAdmin
      .getByRole('group', { name: 'Categorias' })
      .getByRole('button', { name: nomeCategoria }),
  ).toHaveAttribute('aria-pressed', 'true');

  const dialogo = await abrirNovoEvento(paginaAdmin);
  await expect(dialogo.getByLabel('Mostrar para')).toHaveValue('masc_base');
  await expect(
    dialogo.getByRole('option', { name: 'Todas as categorias' }),
  ).toHaveCount(1);
  expect(
    await dialogo.getByLabel('Mostrar para').inputValue(),
  ).not.toBe('all');
  await dialogo.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialogo).toBeHidden();

  // A conta usada é a massa somente leitura; o evento criado por outros
  // casos não foi publicado neste fluxo.
  const lista = await lerEventosDoAdmin(paginaAdmin, 'masc_base');
  expect(lista.every((evento) => evento.category_id === 'masc_base' || evento.category_id === 'all')).toBe(true);
});

test('Formulário de novo evento em página inteira', async ({
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const mes = await mesCorrenteNoNavegador(paginaAdmin);
  const mesDoEvento = deslocarMes(mes, 2);
  const data = dataDoMes(mesDoEvento, 10);
  const dataBR = dataBRDeIso(data);
  const tituloAgenda = tituloUnico('Pagina inteira agenda');

  // A partir do painel administrativo (B01 → B08), pelo atalho da grade Lançar.
  await paginaAdmin.goto('/admin');
  const seletor = paginaAdmin.getByRole('group', { name: 'Categorias' });
  await seletor.getByRole('button', { name: 'Masculino Base' }).click();
  await expect(
    seletor.getByRole('button', { name: 'Masculino Base' }),
  ).toHaveAttribute('aria-pressed', 'true');
  const abrirDoPainel = paginaAdmin
    .getByRole('region', { name: 'Lançar' })
    .getByRole('link', { name: 'Novo evento' });
  await expect(abrirDoPainel).toHaveAttribute('href', '/admin/agenda/novo-evento');
  await abrirDoPainel.click();
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin/agenda/novo-evento');
  await expect(
    paginaAdmin.getByRole('heading', { name: 'Novo evento', level: 1 }),
  ).toBeVisible();
  const formularioDoPainel = paginaAdmin.getByRole('form', { name: 'Novo evento' });
  await expect(formularioDoPainel).toBeVisible();
  await expect(paginaAdmin.getByRole('dialog')).toHaveCount(0);
  await expect(
    paginaAdmin.getByRole('region', { name: 'Formulário de novo evento' }),
  ).toBeVisible();
  await expect(formularioDoPainel.getByLabel('Mostrar para')).toHaveValue('masc_base');
  for (const tipo of ['Jogo', 'Amistoso', 'Seletiva', 'Confraternização']) {
    await expect(
      formularioDoPainel.getByRole('button', { name: tipo, exact: true }),
    ).toBeVisible();
  }
  await expect(formularioDoPainel.getByLabel('Descrição (opcional)')).toBeVisible();
  const voltar = paginaAdmin.getByRole('link', { name: 'Voltar para a agenda' });
  await expect(voltar).toHaveAttribute('href', '/admin/agenda');
  await voltar.click();
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin/agenda');
  await esperarB08Pronta(paginaAdmin);

  // A partir da Agenda, por teclado, conferindo o foco de chegada e o retorno.
  const abrir = paginaAdmin.getByRole('link', { name: 'Novo evento' });
  await abrir.focus();
  await expect(abrir).toBeFocused();
  await paginaAdmin.keyboard.press('Enter');
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin/agenda/novo-evento');
  await expect(paginaAdmin.getByRole('form', { name: 'Novo evento' })).toBeVisible();
  const voltarPeloTeclado = paginaAdmin.getByRole('link', {
    name: 'Voltar para a agenda',
  });
  await expect(voltarPeloTeclado).toBeVisible();
  await paginaAdmin.keyboard.press('Tab');
  await expect(voltarPeloTeclado).toBeFocused();
  await paginaAdmin.keyboard.press('Enter');
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin/agenda');
  await esperarB08Pronta(paginaAdmin);

  // Publicação a partir da Agenda, com audiência explícita e data/hora BR.
  const formulario = await abrirNovoEvento(paginaAdmin);
  const campoData = formulario.getByLabel('Data', { exact: true });
  const campoHora = formulario.getByLabel('Horário');
  await expect(campoData).toHaveAttribute('placeholder', 'dd/mm/aaaa');
  await expect(campoHora).toHaveAttribute('placeholder', 'HHhMM');
  await preencherEvento(formulario, {
    titulo: tituloAgenda,
    data,
    hora: '09:15',
    local: 'Ginásio página inteira E2E',
    descricao: 'Publicado na página inteira dedicada.',
    audiencia: 'all',
  });
  await expect(campoData).toHaveValue(dataBR);
  await expect(campoHora).toHaveValue('09h15');
  await expect(formulario.getByLabel('Mostrar para')).toHaveValue('all');
  await formulario.getByRole('button', { name: 'Publicar na agenda' }).click();
  await expect(paginaAdmin.getByText('Evento publicado na agenda.')).toBeVisible();
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin/agenda');
  await esperarB08Pronta(paginaAdmin);
  await expect(
    paginaAdmin.getByRole('article', { name: tituloAgenda, exact: true }),
  ).toBeVisible();

  const lista = await lerEventosDoAdmin(paginaAdmin, 'all');
  const criado = lista.find((evento) => evento.titulo === tituloAgenda);
  expect(criado?.category_id).toBe('all');
  expect(criado?.cancelado_em).toBeNull();
  expect(criado ? dataCivilNoFuso(criado.inicio) : null).toBe(data);
  expect(criado ? horaCivilNoFuso(criado.inicio) : null).toBe('09:15');

  const { pagina: atleta } = await abrirPaginaDe('femCompTitular');
  const itensDaAtleta = await lerItensDoMes(atleta, mesDoEvento);
  expect(
    itensDaAtleta.itens.some((item) => item.titulo === tituloAgenda),
  ).toBe(true);
});
