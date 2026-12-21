// E2E funcional de treinos-e-presenca (lote 4.1).
//
// Cobre B03 (cadastro, edição, recorrência, acompanhamento e lembretes) e
// A13/A14 (resposta, justificativa, distribuição e titularidade), além do
// reflexo já existente na Home (A07) e na central A21. A massa de 1.2 é lida,
// nunca mutada: cada cenário cria as próprias sessões pelas APIs reais.
//
// Os lembretes automáticos e o disparo manual usam o canal de controle da 1.4
// (`SIENA_E2E_CONTROLE_URL`) e só são registrados com
// SIENA_E2E_CONTRATO_TEMPO=1, como o contrato de tempo. Sem a flag o runner
// normal continua verde; com a flag e sem canal, a falha é explícita.

import { expect } from '@playwright/test';

import { testComPapeis } from './fixtures/papeis';
import {
  agendarLembreteManual,
  chamarApi,
  codigoDoErro,
  contarAvisosPorTitulo,
  criarTreino,
  detalheDoAdmin,
  detalheDoAtleta,
  editarTreino,
  executarCicloTreinos,
  fixarRelogioTreinos,
  listarTreinosDoAdmin,
  restaurarRelogioRealTreinos,
  responderTreino,
  treinosDoCorpo,
  type PedidoDeTreino,
} from './fixtures/treinos';

const test = testComPapeis;
const CONTRATO_DE_TEMPO = process.env.SIENA_E2E_CONTRATO_TEMPO === '1';

const SUFIXO = Date.now().toString(36);
let contador = 0;

function tituloDoCaso(rotulo: string): string {
  contador += 1;
  return `E2E 4.1 ${rotulo} ${SUFIXO}-${contador}`;
}

function chaveDeIdempotencia(rotulo: string): string {
  return `e2e-4.1-${SUFIXO}-${rotulo}`;
}

function pedido(
  categoria: string,
  titulo: string,
  data: string,
  horaInicio = '19:30',
  extras: Partial<PedidoDeTreino> = {},
): PedidoDeTreino {
  return {
    categoria,
    titulo,
    data,
    hora_inicio: horaInicio,
    hora_fim: '21:00',
    local: 'Ginásio E2E 4.1',
    ...extras,
  };
}

function escaparRegex(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NOME_DA_CATEGORIA: Record<string, string> = {
  masc_comp: 'Masculino Competição',
  masc_base: 'Masculino Base',
  fem_comp: 'Feminino Competição',
  fem_base: 'Feminino Base',
};

async function abrirB03(
  pagina: import('@playwright/test').Page,
  categoria: string,
): Promise<void> {
  await pagina.goto(`/admin/treinos?category_id=${encodeURIComponent(categoria)}`);
  const seletor = pagina.getByRole('group', { name: 'Categorias' });
  await expect(seletor).toBeVisible();
  const botaoDaCategoria = seletor.getByRole('button', {
    name: NOME_DA_CATEGORIA[categoria] ?? categoria,
    exact: true,
  });
  if ((await botaoDaCategoria.getAttribute('aria-pressed')) !== 'true') {
    await botaoDaCategoria.click();
  }
  await expect(botaoDaCategoria).toHaveAttribute('aria-pressed', 'true');
  await expect(pagina.getByRole('button', { name: 'Novo treino' })).toBeVisible();
}

async function selecionarTreinoNaLista(
  pagina: import('@playwright/test').Page,
  titulo: string,
): Promise<void> {
  const chip = pagina.getByRole('button', { name: new RegExp(escaparRegex(titulo)) });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(pagina.getByRole('region', { name: 'Resumo do treino' })).toContainText(titulo);
}

test('4.1 B03: cadastro e edição de treino avulso refletem em A13 e no acompanhamento do admin', async ({
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const titulo = tituloDoCaso('Treino avulso');
  const localCriado = 'Ginásio E2E 4.1 — quadra 1';
  const localEditado = 'Ginásio E2E 4.1 — quadra 2';

  await abrirB03(paginaAdmin, 'fem_base');
  await paginaAdmin.getByRole('button', { name: 'Novo treino' }).click();
  await expect(paginaAdmin.getByRole('heading', { name: 'Novo treino' })).toBeVisible();
  const campoData = paginaAdmin.getByLabel('Data');
  const campoInicio = paginaAdmin.getByLabel('Início');
  const campoTermino = paginaAdmin.getByLabel('Término (opcional)');
  await expect(campoData).toHaveAttribute('placeholder', 'dd/mm/aaaa');
  await expect(campoInicio).toHaveAttribute('placeholder', 'HHhMM');
  await expect(campoTermino).toHaveAttribute('placeholder', 'HHhMM');
  await paginaAdmin.getByLabel('Título').fill(titulo);
  await campoData.fill('10/01/2030');
  await expect(campoData).toHaveValue('10/01/2030');
  await campoInicio.fill('19h30');
  await expect(campoInicio).toHaveValue('19h30');
  await campoTermino.fill('21h00');
  await expect(campoTermino).toHaveValue('21h00');
  await paginaAdmin.getByLabel('Local').fill(localCriado);
  await paginaAdmin.getByRole('button', { name: 'Criar treino' }).click();
  await expect(paginaAdmin.getByRole('heading', { name: 'Novo treino' })).toBeHidden();

  const criados = await listarTreinosDoAdmin(paginaAdmin, 'fem_base');
  const criado = criados.find((treino) => treino.titulo === titulo);
  expect(criado, 'treino criado pela tela não apareceu na lista da categoria').toBeTruthy();
  expect(criado!.id).not.toBe('');
  await selecionarTreinoNaLista(paginaAdmin, titulo);

  const detalheCriado = await detalheDoAdmin(paginaAdmin, criado!.id);
  expect(detalheCriado.totais).toMatchObject({ going: 0, absent: 0, pending: 2, total: 2 });
  expect((detalheCriado.sessao as Record<string, unknown>).local).toBe(localCriado);

  await paginaAdmin.getByRole('button', { name: 'Editar treino' }).click();
  await expect(paginaAdmin.getByRole('heading', { name: 'Editar treino' })).toBeVisible();
  await paginaAdmin.getByLabel('Local').fill(localEditado);
  await paginaAdmin.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(paginaAdmin.getByRole('heading', { name: 'Editar treino' })).toBeHidden();
  await expect(paginaAdmin.getByRole('region', { name: 'Resumo do treino' })).toContainText(localEditado);

  const sessao = await abrirPaginaDe('femBaseTitular');
  await sessao.pagina.goto(`/treino?treino=${encodeURIComponent(criado!.id)}`);
  await expect(sessao.pagina.getByRole('region', { name: 'Treino selecionado' })).toContainText(titulo);
  await expect(sessao.pagina.getByRole('region', { name: 'Treino selecionado' })).toContainText(localEditado);
  await expect(sessao.pagina.getByText('Responda até', { exact: false })).toBeVisible();

  const detalheEditado = await detalheDoAdmin(paginaAdmin, criado!.id);
  expect((detalheEditado.sessao as Record<string, unknown>).local).toBe(localEditado);
  expect((detalheEditado.sessao as Record<string, unknown>).revisao).toBe(2);
});

test('4.1 B03: recorrência semanal inclusiva, idempotência e isolamento das ocorrências', async ({
  paginaAdmin,
}) => {
  const titulo = tituloDoCaso('Série semanal');
  const chave = chaveDeIdempotencia('serie');
  const pedidoDaSerie = pedido('masc_comp', titulo, '2030-02-07', '19:30', {
    repetir_ate: '2030-02-21',
    local: 'Ginásio E2E 4.1 — série',
  });

  const primeira = await criarTreino(paginaAdmin, pedidoDaSerie, chave);
  expect(primeira).toHaveLength(3);
  expect(primeira.map((treino) => treino.inicio.slice(0, 10))).toEqual([
    '2030-02-07',
    '2030-02-14',
    '2030-02-21',
  ]);
  expect(new Set(primeira.map((treino) => treino.id)).size).toBe(3);
  for (const sessao of primeira) {
    expect(sessao.categoria).toBe('masc_comp');
    expect(sessao.titulo).toBe(titulo);
  }

  const repetida = await chamarApi(paginaAdmin, 'POST', '/api/admin/treinos', pedidoDaSerie, {
    'Idempotency-Key': chave,
  });
  expect([200, 201]).toContain(repetida.status);
  const treinosRepetidos = treinosDoCorpo(repetida.corpo);
  expect(new Set(treinosRepetidos.map((treino) => treino.id))).toEqual(
    new Set(primeira.map((treino) => treino.id)),
  );
  expect(treinosRepetidos).toHaveLength(3);

  const comOutroConteudo = await chamarApi(
    paginaAdmin,
    'POST',
    '/api/admin/treinos',
    { ...pedidoDaSerie, local: 'Outro local' },
    { 'Idempotency-Key': chave },
  );
  expect(comOutroConteudo.status).toBe(409);
  expect(codigoDoErro(comOutroConteudo.corpo)).toBe('conflict');

  const limiteInvalido = await chamarApi(
    paginaAdmin,
    'POST',
    '/api/admin/treinos',
    { ...pedidoDaSerie, titulo: tituloDoCaso('Série inválida'), data: '2030-02-07', repetir_ate: '2030-02-06' },
    { 'Idempotency-Key': chaveDeIdempotencia('serie-invalida') },
  );
  expect(limiteInvalido.status).toBe(400);
  expect(codigoDoErro(limiteInvalido.corpo)).toBe('invalid_request');

  const lista = await listarTreinosDoAdmin(paginaAdmin, 'masc_comp');
  expect(lista.filter((treino) => treino.titulo === titulo)).toHaveLength(3);

  await paginaAdmin.goto('/admin/treinos?category_id=masc_comp');
  await expect(
    paginaAdmin.getByRole('button', { name: new RegExp(escaparRegex(titulo)) }),
  ).toHaveCount(3);

  const ocorrenciaDoMeio = primeira[1];
  const outroLocal = 'Ginásio E2E 4.1 — ocorrência isolada';
  const edicao = await editarTreino(paginaAdmin, ocorrenciaDoMeio.id, {
    ...pedido('masc_comp', titulo, '2030-02-14', '19:30', { local: outroLocal }),
    revisao: ocorrenciaDoMeio.revisao,
  });
  expect(edicao.status, JSON.stringify(edicao.corpo)).toBe(200);

  const detalheMeio = await detalheDoAdmin(paginaAdmin, ocorrenciaDoMeio.id);
  expect((detalheMeio.sessao as Record<string, unknown>).local).toBe(outroLocal);
  for (const outra of [primeira[0], primeira[2]]) {
    const detalheOutra = await detalheDoAdmin(paginaAdmin, outra.id);
    expect((detalheOutra.sessao as Record<string, unknown>).local).toBe('Ginásio E2E 4.1 — série');
  }
});

test('4.1 B03: dados inválidos e categoria trocada são recusados sem alterar a sessão', async ({
  paginaAdmin,
}) => {
  const titulo = tituloDoCaso('Treino inválido');
  const [criado] = await criarTreino(
    paginaAdmin,
    pedido('masc_comp', titulo, '2030-03-07'),
    chaveDeIdempotencia('invalido-criacao'),
  );
  const antes = await detalheDoAdmin(paginaAdmin, criado.id);

  const terminoAntesDoInicio = await editarTreino(paginaAdmin, criado.id, {
    ...pedido('masc_comp', titulo, '2030-03-07', '19:30', { hora_fim: '19:00' }),
    revisao: criado.revisao,
  });
  expect(terminoAntesDoInicio.status).toBe(400);
  expect(codigoDoErro(terminoAntesDoInicio.corpo)).toBe('invalid_request');

  const categoriaTrocada = await editarTreino(paginaAdmin, criado.id, {
    ...pedido('fem_comp', titulo, '2030-03-07'),
    revisao: criado.revisao,
  });
  expect([400, 404]).toContain(categoriaTrocada.status);
  expect(['invalid_request', 'not_found']).toContain(codigoDoErro(categoriaTrocada.corpo));

  const depois = await detalheDoAdmin(paginaAdmin, criado.id);
  expect(depois).toEqual(antes);
});

test('4.1 A13/A14: confirmação, desfazer, justificativa e troca de resposta', async ({
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const titulo = tituloDoCaso('Resposta A13');
  const [criado] = await criarTreino(
    paginaAdmin,
    pedido('masc_comp', titulo, '2030-03-14'),
    chaveDeIdempotencia('resposta'),
  );
  const atleta = await abrirPaginaDe('mascCompTitular');
  const pagina = atleta.pagina;
  await pagina.goto(`/treino?treino=${encodeURIComponent(criado.id)}`);
  const cartao = pagina.getByRole('region', { name: 'Treino selecionado' });
  await expect(cartao).toContainText(titulo);

  await cartao.getByRole('button', { name: 'Eu vou' }).click();
  await expect(cartao.getByRole('status')).toContainText('Confirmado');
  await expect(pagina.getByRole('button', { name: 'Alterar', exact: true })).toBeVisible();
  await pagina.getByRole('button', { name: 'Alterar', exact: true }).click();
  await expect(pagina.getByText('Resposta desfeita', { exact: true })).toBeVisible();
  expect((await detalheDoAtleta(pagina, criado.id)).resposta).toMatchObject({
    estado: 'pending',
    revisao: 2,
  });

  await cartao.getByRole('button', { name: 'Não vou' }).click();
  await expect(pagina.getByRole('heading', { name: 'Justificar ausência' })).toBeVisible();
  await pagina.getByRole('button', { name: 'Estudos', exact: true }).click();
  await pagina.getByLabel('Detalhes (opcional)').fill('Aula de laboratório no mesmo horário.');
  await pagina.getByRole('button', { name: 'Enviar justificativa' }).click();
  await expect(pagina.getByText('Ausência justificada', { exact: true })).toBeVisible();
  await expect(pagina.getByRole('heading', { name: 'Justificar ausência' })).toBeHidden();
  const aposAusencia = await detalheDoAtleta(pagina, criado.id);
  expect(aposAusencia.resposta).toMatchObject({
    estado: 'absent',
    motivo: 'estudos',
    observacao: 'Aula de laboratório no mesmo horário.',
    revisao: 3,
  });

  await abrirB03(paginaAdmin, 'masc_comp');
  await selecionarTreinoNaLista(paginaAdmin, titulo);
  await paginaAdmin.getByRole('button', { name: /Não vão/ }).click();
  await expect(
    paginaAdmin.getByText('José María Fernández de los Ángeles Júnior', { exact: false }),
  ).toBeVisible();
  await expect(paginaAdmin.getByText('Estudos', { exact: true })).toBeVisible();
  await expect(
    paginaAdmin.getByText('Aula de laboratório no mesmo horário.', { exact: false }),
  ).toBeVisible();

  await pagina.bringToFront();
  await cartao.getByRole('button', { name: 'Mudar para Eu vou' }).click();
  await expect(cartao.getByRole('status')).toContainText('Confirmado');
  const trocada = await detalheDoAtleta(pagina, criado.id);
  expect(trocada.resposta).toMatchObject({ estado: 'going', revisao: 4 });
  const respostaTrocada = trocada.resposta as {
    motivo?: string | null;
    observacao?: string | null;
  };
  expect(respostaTrocada.motivo ?? null).toBeNull();
  expect(respostaTrocada.observacao ?? null).toBeNull();
});

test('4.1 A13: distribuição, lista de confirmados e troca de treino no mesmo dia', async ({
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const tituloA = tituloDoCaso('Distribuição A');
  const tituloB = tituloDoCaso('Distribuição B');
  const [treinoA] = await criarTreino(
    paginaAdmin,
    pedido('masc_comp', tituloA, '2030-03-21'),
    chaveDeIdempotencia('distribuicao-a'),
  );
  const [treinoB] = await criarTreino(
    paginaAdmin,
    pedido('masc_comp', tituloB, '2030-03-21', '20:30'),
    chaveDeIdempotencia('distribuicao-b'),
  );

  for (const chave of ['mascCompTitular', 'mascCompSegundo', 'mascCompTelefone']) {
    const sessao = await abrirPaginaDe(chave);
    const leitura = await responderTreino(sessao.pagina, treinoA.id, {
      estado: 'going',
      revisao: 0,
    });
    expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  }

  const atleta = await abrirPaginaDe('mascCompTitular');
  await atleta.pagina.goto(`/treino?treino=${encodeURIComponent(treinoA.id)}`);
  const pagina = atleta.pagina;
  const detalheDaDistribuicao = await detalheDoAtleta(pagina, treinoA.id);
  const totalDaDistribuicao = (detalheDaDistribuicao.totais as { total: number }).total;
  const pendentesDaDistribuicao = totalDaDistribuicao - 3;
  const percentualConfirmados = Math.round((3 / totalDaDistribuicao) * 100);
  const percentualPendentes = Math.round((pendentesDaDistribuicao / totalDaDistribuicao) * 100);
  const distribuicao = pagina.getByRole('region', { name: 'Distribuição de respostas' });
  await expect(distribuicao.getByRole('img')).toHaveAccessibleName(
    `${percentualConfirmados}% confirmados, 0% ausentes, ${percentualPendentes}% sem resposta.`,
  );
  await expect(distribuicao.locator('[data-contador="going"]')).toContainText('3');
  await expect(distribuicao.locator('[data-contador="absent"]')).toContainText('0');
  await expect(distribuicao.locator('[data-contador="pending"]')).toContainText(
    String(pendentesDaDistribuicao),
  );

  const quemVai = pagina.getByRole('region', { name: 'Quem vai' });
  const confirmados = (
    (await detalheDoAtleta(pagina, treinoA.id)).confirmados as Array<{ nome: string }>
  ).map((confirmado) => confirmado.nome);
  expect(confirmados).toHaveLength(3);
  for (const nome of confirmados.slice(0, 2)) {
    await expect(quemVai).toContainText(nome);
  }
  const foraDaListaCurta = confirmados[2];
  await expect(quemVai).not.toContainText(foraDaListaCurta);
  await pagina.getByRole('button', { name: 'Ver lista' }).click();
  await expect(quemVai).toContainText(foraDaListaCurta);
  await pagina.getByRole('button', { name: 'Recolher' }).click();
  await expect(quemVai).not.toContainText(foraDaListaCurta);

  const semana = pagina.getByRole('region', { name: 'Semana do treino' });
  await expect(semana.getByRole('group', { name: 'Treinos do dia' })).toBeVisible();
  await semana.getByRole('button', { name: /sessão 2 de 2/i }).click();
  await expect(pagina.getByRole('region', { name: 'Treino selecionado' })).toContainText(tituloB);
  await expect(pagina).toHaveURL(new RegExp(escaparRegex(treinoB.id)));

  const detalheAdmin = await detalheDoAdmin(paginaAdmin, treinoA.id);
  expect(detalheAdmin.totais).toMatchObject({
    going: 3,
    absent: 0,
    pending: pendentesDaDistribuicao,
    total: totalDaDistribuicao,
  });
});

test('4.1 A13: semana sem treino mantém a tela sem conteúdo inventado', async ({
  abrirPaginaDe,
}) => {
  const atleta = await abrirPaginaDe('femCompTitular');
  await atleta.pagina.goto('/treino');
  await expect(atleta.pagina.getByRole('region', { name: 'Treino selecionado' })).toBeVisible();
  const semana = atleta.pagina.getByRole('region', { name: 'Semana do treino' });
  await expect(semana).toBeVisible();

  const carregandoLista = atleta.pagina
    .getByRole('status')
    .filter({ hasText: 'Carregando os treinos…' });
  for (let passo = 0; passo < 8; passo += 1) {
    const vazio = atleta.pagina.getByRole('heading', { name: 'Nenhum treino nesta semana' });
    if (await vazio.isVisible().catch(() => false)) {
      await expect(vazio).toBeVisible();
      return;
    }
    const carregouLista = atleta.pagina.waitForResponse(
      (resposta) =>
        resposta.request().method() === 'GET' &&
        resposta.url().includes('/api/atleta/treinos?de='),
    );
    await atleta.pagina.getByRole('button', { name: 'Próxima semana' }).click();
    await carregouLista;
    await expect
      .poll(async () => carregandoLista.isVisible().catch(() => false), { timeout: 3_000 })
      .toBe(false);
  }

  await expect(
    atleta.pagina.getByRole('heading', { name: 'Nenhum treino nesta semana' }),
  ).toBeVisible();
});

test('4.1 A13: atleta fora do recorte não lê nem altera o treino de outra categoria', async ({
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const titulo = tituloDoCaso('Fora do recorte');
  const [criado] = await criarTreino(
    paginaAdmin,
    pedido('masc_comp', titulo, '2030-05-16'),
    chaveDeIdempotencia('recorte'),
  );
  const atleta = await abrirPaginaDe('femCompTitular');
  const leitura = await chamarApi(
    atleta.pagina,
    'GET',
    `/api/atleta/treinos/${encodeURIComponent(criado.id)}`,
  );
  expect(leitura.status).not.toBe(200);
  const escrita = await responderTreino(atleta.pagina, criado.id, {
    estado: 'going',
    revisao: 0,
  });
  expect(escrita.status).not.toBe(200);

  const depois = await detalheDoAdmin(paginaAdmin, criado.id);
  const totalDepois = (depois.totais as { total: number }).total;
  expect(totalDepois).toBeGreaterThanOrEqual(4);
  expect(depois.totais).toMatchObject({
    going: 0,
    absent: 0,
    pending: totalDepois,
    total: totalDepois,
  });
});

test('4.1 B03: troca de categoria descarta a leitura anterior em andamento', async ({
  paginaAdmin,
}) => {
  const controle: { liberar: (() => void) | null } = { liberar: null };
  let detalheInterceptadoResolve: (() => void) | null = null;
  const detalheInterceptado = new Promise<void>((resolve) => {
    detalheInterceptadoResolve = resolve;
  });
  let primeiroDetalhe = true;

  await paginaAdmin.route('**/api/admin/treinos/*', async (rota) => {
    if (primeiroDetalhe && rota.request().method() === 'GET') {
      primeiroDetalhe = false;
      detalheInterceptadoResolve?.();
      await new Promise<void>((resolve) => {
        controle.liberar = resolve;
      });
    }
    await rota.continue();
  });

  await paginaAdmin.goto('/admin/treinos?category_id=masc_comp');
  await detalheInterceptado;
  await paginaAdmin
    .getByRole('group', { name: 'Categorias' })
    .getByRole('button', { name: 'Feminino Competição', exact: true })
    .click();
  controle.liberar?.();

  await expect(
    paginaAdmin.getByRole('button', { name: /Treino E2E Fem Comp/ }),
  ).toBeVisible();
  await expect(paginaAdmin.getByText('Treino E2E Serie Masc Comp')).toHaveCount(0);
  await paginaAdmin.unroute('**/api/admin/treinos/*');
});

test('4.1 A07: Home mostra a resposta do próximo treino e abre a sessão exibida', async ({
  abrirPaginaDe,
}) => {
  const atleta = await abrirPaginaDe('mascCompTitular');
  await atleta.pagina.goto('/inicio');
  const cartao = atleta.pagina.locator('[data-card="proximo-treino"]');
  await expect(cartao).toBeVisible();
  await expect(cartao).toContainText('Confirmado');
  await expect(cartao).toContainText('Próximo treino');
  const link = cartao.getByRole('link', { name: 'Próximo treino', exact: true });
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  expect(href).toMatch(/e2000000-0000-4000-8000-00000000040[23]/);
  await link.click();
  await expect(atleta.pagina).toHaveURL(
    /\/treino\?treino=e2000000-0000-4000-8000-00000000040[23]/,
  );
  await expect(
    atleta.pagina.getByRole('region', { name: 'Treino selecionado' }),
  ).toBeVisible();
});

test('4.1 A13: faixa semanal exibe os 7 dias completos sem corte em 390x844', async ({
  abrirPaginaDe,
}) => {
  const atleta = await abrirPaginaDe('mascCompTitular');
  const pagina = atleta.pagina;
  await pagina.setViewportSize({ width: 390, height: 844 });
  await pagina.goto('/treino');
  await expect(
    pagina.getByRole('region', { name: 'Semana do treino' }),
  ).toBeVisible();
  const dias = pagina.getByRole('group', { name: 'Dias da semana' });
  const botoes = dias.getByRole('button');
  await expect(botoes).toHaveCount(7);
  await expect(botoes.filter({ hasText: 'DOM' })).toHaveCount(1);

  const caixaDias = await dias.boundingBox();
  expect(caixaDias).not.toBeNull();
  expect(caixaDias!.x).toBeGreaterThanOrEqual(0);
  expect(caixaDias!.x + caixaDias!.width).toBeLessThanOrEqual(390.5);
  const rolagem = await dias.evaluate((el) => ({
    overflowX: getComputedStyle(el).overflowX,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(rolagem.overflowX).not.toBe('scroll');
  expect(rolagem.scrollWidth).toBeLessThanOrEqual(rolagem.clientWidth + 1);
  expect(
    await pagina.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

  const datas = await botoes.evaluateAll((lista) =>
    lista.map((el) => (el as HTMLElement).dataset.dia ?? ''),
  );
  expect(new Set(datas).size).toBe(7);
  for (let i = 1; i < datas.length; i += 1) {
    expect(Date.parse(datas[i]) - Date.parse(datas[i - 1])).toBe(86_400_000);
  }
  const diasDaSemana = datas.map((data) =>
    new Date(`${data}T12:00:00Z`).getUTCDay(),
  );
  expect(new Set(diasDaSemana)).toEqual(new Set([0, 1, 2, 3, 4, 5, 6]));
  await expect(dias.locator('button[aria-pressed="true"]')).toHaveCount(1);

  for (let i = 0; i < 7; i += 1) {
    const botao = botoes.nth(i);
    await expect(botao).toBeVisible();
    const caixa = await botao.boundingBox();
    expect(caixa).not.toBeNull();
    expect(caixa!.x).toBeGreaterThanOrEqual(caixaDias!.x - 1);
    expect(caixa!.x + caixa!.width).toBeLessThanOrEqual(
      caixaDias!.x + caixaDias!.width + 1,
    );
    expect(caixa!.width).toBeGreaterThanOrEqual(44);
    expect(caixa!.height).toBeGreaterThanOrEqual(44);
    const conteudo = await botao.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(conteudo.scrollWidth).toBeLessThanOrEqual(conteudo.clientWidth + 1);
    expect(conteudo.scrollHeight).toBeLessThanOrEqual(conteudo.clientHeight + 1);
    await expect(botao).toHaveAttribute(
      'aria-label',
      /^(segunda-feira|terça-feira|quarta-feira|quinta-feira|sexta-feira|sábado|domingo), \d{1,2}, (com treino|sem treino)$/,
    );
  }
});

test('4.1 A14: folha de justificativa segue o Stitch com aviso à comissão e teclado', async ({
  paginaAdmin,
  abrirPaginaDe,
}) => {
  const titulo = tituloDoCaso('Folha A14');
  const [criado] = await criarTreino(
    paginaAdmin,
    pedido('masc_comp', titulo, '2030-04-18'),
    chaveDeIdempotencia('folha-a14'),
  );
  const atleta = await abrirPaginaDe('mascCompTitular');
  const pagina = atleta.pagina;
  await pagina.setViewportSize({ width: 390, height: 844 });
  await pagina.goto(`/treino?treino=${encodeURIComponent(criado.id)}`);
  const cartao = pagina.getByRole('region', { name: 'Treino selecionado' });
  await expect(cartao).toContainText(titulo);
  const abridor = cartao.getByRole('button', { name: 'Não vou', exact: true });
  await expect(abridor).toBeVisible();
  await abridor.focus();
  await pagina.keyboard.press('Enter');

  const folha = pagina.getByRole('dialog', { name: 'Justificar ausência' });
  await expect(folha).toBeVisible();
  const caixa = await folha.boundingBox();
  expect(caixa).not.toBeNull();
  expect(caixa!.x).toBeGreaterThanOrEqual(0);
  expect(caixa!.x + caixa!.width).toBeLessThanOrEqual(390.5);
  expect(caixa!.y + caixa!.height).toBeGreaterThanOrEqual(843.5);
  expect(caixa!.height).toBeGreaterThanOrEqual(480);
  expect(caixa!.height).toBeLessThanOrEqual(844);

  for (const rotulo of ['Trabalho', 'Estudos', 'Saúde', 'Viagem', 'Lesão', 'Outro']) {
    await expect(
      folha.getByRole('button', { name: rotulo, exact: true }),
    ).toBeVisible();
  }
  await expect(folha.getByText('Detalhes (opcional)', { exact: true })).toBeVisible();
  await expect(folha.getByText('0/140', { exact: true })).toBeVisible();
  await expect(
    folha.getByRole('button', { name: 'Enviar justificativa' }),
  ).toBeVisible();
  await expect(
    folha.getByText('A comissão vê sua justificativa e o motivo.', {
      exact: true,
    }),
  ).toBeVisible();

  await pagina.keyboard.press('Escape');
  await expect(folha).toBeHidden();
  await expect(abridor).toBeFocused();
  const antes = await detalheDoAtleta(pagina, criado.id);
  expect(antes.resposta).toMatchObject({ estado: 'pending' });

  await abridor.click();
  await expect(folha).toBeVisible();
  await folha.getByRole('button', { name: 'Enviar justificativa' }).click();
  await expect(folha.getByRole('alert')).toHaveText(
    'Escolha um motivo para justificar a ausência.',
  );
  await expect(
    folha.getByRole('button', { name: 'Trabalho', exact: true }),
  ).toBeFocused();

  await folha.getByRole('button', { name: 'Estudos', exact: true }).click();
  await folha
    .getByLabel('Detalhes (opcional)')
    .fill('Aula prática no mesmo horário.');
  await expect(folha.getByText('30/140', { exact: true })).toBeVisible();
  await folha.getByRole('button', { name: 'Enviar justificativa' }).click();
  await expect(pagina.getByText('Ausência justificada', { exact: true })).toBeVisible();
  await expect(folha).toBeHidden();
  await expect(cartao.getByRole('status')).toContainText('Não vou');
  await expect(cartao.getByRole('status')).toBeFocused();
  await expect(cartao).toContainText(
    'Justificativa: Estudos · Aula prática no mesmo horário.',
  );
  const depois = await detalheDoAtleta(pagina, criado.id);
  expect(depois.resposta).toMatchObject({
    estado: 'absent',
    motivo: 'estudos',
    observacao: 'Aula prática no mesmo horário.',
    revisao: 1,
  });
});

test('4.1 B03: faixa horizontal, presença e campos BR sem corte em 390x844', async ({
  paginaAdmin,
}) => {
  const pagina = paginaAdmin;
  await pagina.setViewportSize({ width: 390, height: 844 });
  await pagina.goto('/admin/treinos?category_id=masc_comp');
  await expect(pagina.getByRole('heading', { name: 'Treinos' })).toBeVisible();
  const faixa = pagina.getByRole('group', { name: 'Treinos da categoria' });
  await expect(faixa).toBeVisible();
  const caixaFaixa = await faixa.boundingBox();
  expect(caixaFaixa).not.toBeNull();
  expect(caixaFaixa!.x).toBeGreaterThanOrEqual(0);
  expect(caixaFaixa!.x + caixaFaixa!.width).toBeLessThanOrEqual(390.5);
  const estiloDaFaixa = await faixa.evaluate((el) => ({
    overflowX: getComputedStyle(el).overflowX,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(['auto', 'scroll']).toContain(estiloDaFaixa.overflowX);

  const chips = faixa.getByRole('button');
  const totalDeChips = await chips.count();
  expect(totalDeChips).toBeGreaterThan(1);
  for (let i = 0; i < totalDeChips; i += 1) {
    const chip = chips.nth(i);
    await chip.scrollIntoViewIfNeeded();
    await expect(chip).toBeVisible();
    const caixa = await chip.boundingBox();
    expect(caixa).not.toBeNull();
    expect(caixa!.x).toBeGreaterThanOrEqual(caixaFaixa!.x - 1);
    expect(caixa!.x + caixa!.width).toBeLessThanOrEqual(
      caixaFaixa!.x + caixaFaixa!.width + 1,
    );
    expect(caixa!.height).toBeGreaterThanOrEqual(44);
    expect((await chip.innerText()).trim().length).toBeGreaterThan(0);
  }
  await chips.first().click();
  const presenca = pagina.getByRole('group', { name: 'Presença no treino' });
  await expect(presenca).toBeVisible();
  const caixaPresenca = await presenca.boundingBox();
  expect(caixaPresenca).not.toBeNull();
  expect(caixaPresenca!.x).toBeGreaterThanOrEqual(0);
  expect(caixaPresenca!.x + caixaPresenca!.width).toBeLessThanOrEqual(390.5);
  const abasDePresenca = presenca.getByRole('button');
  await expect(abasDePresenca).toHaveCount(3);
  for (let i = 0; i < 3; i += 1) {
    const aba = abasDePresenca.nth(i);
    await expect(aba).toBeVisible();
    const caixaAba = await aba.boundingBox();
    expect(caixaAba).not.toBeNull();
    expect(caixaAba!.x).toBeGreaterThanOrEqual(caixaPresenca!.x - 1);
    expect(caixaAba!.x + caixaAba!.width).toBeLessThanOrEqual(
      caixaPresenca!.x + caixaPresenca!.width + 1,
    );
    expect(caixaAba!.height).toBeGreaterThanOrEqual(44);
    const conteudo = await aba.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(conteudo.scrollWidth).toBeLessThanOrEqual(conteudo.clientWidth + 1);
    await expect(aba).toHaveText(/^(Vão|Não vão|Sem resp\.) \(\d+\)$/);
  }
  const resumo = pagina.getByRole('region', { name: 'Resumo do treino' });
  const caixaResumo = await resumo.boundingBox();
  expect(caixaResumo).not.toBeNull();
  expect(caixaResumo!.x).toBeGreaterThanOrEqual(0);
  expect(caixaResumo!.x + caixaResumo!.width).toBeLessThanOrEqual(390.5);
  expect(
    await pagina.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

  await pagina.getByRole('button', { name: 'Novo treino' }).click();
  const dialogo = pagina.getByRole('dialog', { name: 'Novo treino' });
  await expect(dialogo).toBeVisible();
  const data = dialogo.locator('input[name="data"]');
  const inicio = dialogo.locator('input[name="hora_inicio"]');
  const fim = dialogo.locator('input[name="hora_fim"]');
  const repetir = dialogo.locator('input[name="repetir_ate"]');
  await expect(data).toHaveAttribute('placeholder', 'dd/mm/aaaa');
  await expect(inicio).toHaveAttribute('placeholder', 'HHhMM');
  await expect(fim).toHaveAttribute('placeholder', 'HHhMM');
  await expect(repetir).toHaveAttribute('placeholder', 'dd/mm/aaaa');
  await data.fill('10012030');
  await expect(data).toHaveValue('10/01/2030');
  await inicio.fill('1930');
  await expect(inicio).toHaveValue('19h30');
  await fim.fill('2100');
  await expect(fim).toHaveValue('21h00');
  await repetir.fill('17012030');
  await expect(repetir).toHaveValue('17/01/2030');
  const caixaDialogo = await dialogo.boundingBox();
  expect(caixaDialogo).not.toBeNull();
  expect(caixaDialogo!.x).toBeGreaterThanOrEqual(0);
  expect(caixaDialogo!.x + caixaDialogo!.width).toBeLessThanOrEqual(390.5);
  for (const campo of [data, inicio, fim, repetir]) {
    const caixaCampo = await campo.boundingBox();
    expect(caixaCampo).not.toBeNull();
    expect(caixaCampo!.x).toBeGreaterThanOrEqual(caixaDialogo!.x - 1);
    expect(caixaCampo!.x + caixaCampo!.width).toBeLessThanOrEqual(
      caixaDialogo!.x + caixaDialogo!.width + 1,
    );
  }
  await dialogo.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialogo).toBeHidden();
});

if (CONTRATO_DE_TEMPO) {
  test.describe('lembretes com relógio controlado', () => {
    test.afterEach(async () => {
      await restaurarRelogioRealTreinos().catch(() => undefined);
    });

    test('4.1 B03/A21: lembretes automáticos 24h/5h geram aviso único e abrem o treino', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      const titulo = tituloDoCaso('Lembretes automáticos');
      await fixarRelogioTreinos('2030-05-08T19:30:00-03:00');
      const [criado] = await criarTreino(
        paginaAdmin,
        pedido('masc_comp', titulo, '2030-05-09'),
        chaveDeIdempotencia('lembretes-automaticos'),
      );
      const atleta = await abrirPaginaDe('mascCompTitular');
      const base24 = await contarAvisosPorTitulo(atleta.pagina, 'Treino amanhã');
      const base5 = await contarAvisosPorTitulo(atleta.pagina, 'Treino em 5 horas');

      await fixarRelogioTreinos('2030-05-08T19:30:00-03:00');
      let ciclo = await executarCicloTreinos();
      expect(ciclo.fases).toBe(1);
      expect(ciclo.avisos).toBeGreaterThanOrEqual(1);
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino amanhã')).toBe(base24 + 1);
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino em 5 horas')).toBe(base5);

      ciclo = await executarCicloTreinos();
      expect(ciclo.fases).toBe(0);
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino amanhã')).toBe(base24 + 1);

      await fixarRelogioTreinos('2030-05-09T14:30:00-03:00');
      ciclo = await executarCicloTreinos();
      expect(ciclo.fases).toBe(1);
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino em 5 horas')).toBe(base5 + 1);
      ciclo = await executarCicloTreinos();
      expect(ciclo.fases).toBe(0);

      await fixarRelogioTreinos('2030-05-09T16:30:00-03:00');
      ciclo = await executarCicloTreinos();
      expect(ciclo.fases).toBe(0);
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino amanhã')).toBe(base24 + 1);
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino em 5 horas')).toBe(base5 + 1);

      await atleta.pagina.goto('/notificacoes');
      await expect(atleta.pagina.getByText('Treino amanhã', { exact: true }).first()).toBeVisible();
      await expect(atleta.pagina.getByText('Treino em 5 horas', { exact: true }).first()).toBeVisible();
      const linkDoAviso = atleta.pagina.getByRole('link', { name: /Treino em 5 horas/ }).first();
      await expect(linkDoAviso).toBeVisible();
      await linkDoAviso.click();
      await expect(atleta.pagina).toHaveURL(new RegExp(escaparRegex(criado.id)));
      await expect(
        atleta.pagina.getByRole('region', { name: 'Treino selecionado' }),
      ).toContainText(titulo);
    });

    test('4.1 B03: lembrete manual agenda push e informa quantos atletas foram contemplados', async ({
      paginaAdmin,
    }) => {
      const titulo = tituloDoCaso('Lembrete manual');
      await fixarRelogioTreinos('2030-05-22T19:30:00-03:00');
      const [criado] = await criarTreino(
        paginaAdmin,
        pedido('masc_comp', titulo, '2030-05-23'),
        chaveDeIdempotencia('lembrete-manual'),
      );

      await abrirB03(paginaAdmin, 'masc_comp');
      await selecionarTreinoNaLista(paginaAdmin, titulo);
      const botao = paginaAdmin.getByRole('button', { name: /Lembrar \d+ sem resposta por push/ });
      await expect(botao).toBeVisible();
      await botao.click();
      const confirmacao = paginaAdmin.getByRole('region', { name: 'Lembrete manual' });
      await expect(confirmacao).toContainText('Envio programado');
      await expect(confirmacao).toContainText('Envio programado para 1 atleta.');

      const repetido = await agendarLembreteManual(paginaAdmin, criado.id, 'masc_comp');
      expect(repetido.status).toBe(409);
      expect(codigoDoErro(repetido.corpo)).toBe('reminder_already_used');
    });

    test('4.1 B03: lembrete manual sem destinatários e fora do prazo não dispara', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      const tituloSemElegiveis = tituloDoCaso('Sem destinatários');
      await fixarRelogioTreinos('2030-06-05T19:30:00-03:00');
      const [semElegiveis] = await criarTreino(
        paginaAdmin,
        pedido('masc_comp', tituloSemElegiveis, '2030-06-06'),
        chaveDeIdempotencia('manual-sem-elegiveis'),
      );

      const atleta = await abrirPaginaDe('mascCompTitular');
      const resposta = await responderTreino(atleta.pagina, semElegiveis.id, {
        estado: 'going',
        revisao: 0,
      });
      expect(resposta.status, JSON.stringify(resposta.corpo)).toBe(200);

      await abrirB03(paginaAdmin, 'masc_comp');
      await selecionarTreinoNaLista(paginaAdmin, tituloSemElegiveis);
      await paginaAdmin
        .getByRole('button', { name: /Lembrar \d+ sem resposta por push/ })
        .click();
      await expect(
        paginaAdmin.getByText('Nenhum atleta pendente tem push elegível neste treino.', {
          exact: true,
        }),
      ).toBeVisible();

      const semDestinatarios = await agendarLembreteManual(
        paginaAdmin,
        semElegiveis.id,
        'masc_comp',
      );
      expect(semDestinatarios.status).toBe(422);
      expect(codigoDoErro(semDestinatarios.corpo)).toBe('no_eligible_recipients');

      const tituloForaDoPrazo = tituloDoCaso('Fora do prazo');
      const [foraDoPrazo] = await criarTreino(
        paginaAdmin,
        pedido('masc_comp', tituloForaDoPrazo, '2030-06-13'),
        chaveDeIdempotencia('manual-fora-do-prazo'),
      );
      await fixarRelogioTreinos('2030-06-13T16:30:00-03:00');
      const encerrado = await agendarLembreteManual(
        paginaAdmin,
        foraDoPrazo.id,
        'masc_comp',
      );
      expect(encerrado.status).toBe(409);
      expect(codigoDoErro(encerrado.corpo)).toBe('response_deadline_closed');
    });
  });
}
