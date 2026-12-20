// Reflexos do Financeiro 5.3 (lote 5.1): prova, contra a stack descartável
// real, que a publicação de cobrança e o envio/decisão de comprovante movem a
// Home (A07/A08), o badge do painel (B01) e a central de avisos (A21). Toda
// massa nova nasce pelas APIs e é encerrada no finally para a verificação da
// seed e o painel esperado continuarem válidos em qualquer ordem.

import { expect, type Page } from '@playwright/test';

import { COMPROVANTE_PDF } from './fixtures/arquivos';
import { CONTAS } from './fixtures/dados';
import {
  CATEGORIA_DE_PUBLICACAO,
  CATEGORIA_DO_FINANCEIRO,
  cancelarCobrancaApi,
  consultarCobrancaDoAtleta,
  criarCobrancaApi,
  dataCivilDaquiA,
  decidirComprovanteApi,
  enviarComprovanteApi,
  formatarReais,
  listarFilaDaCategoria,
  nomeDaCategoria,
  pedirJson,
  tituloUnico,
} from './fixtures/financeiro';
import { testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

type ResumoDeCobrancasDaApi = {
  open: { count: number; total_cents: number };
  overdue: { count: number; total_cents: number };
};

type LinhaDoPainelDaApi = {
  category_id: string;
  active_athletes: number;
  pending_registrations: number;
  pending_receipts: number;
  pending_total: number;
};

type AvisoDaApi = {
  id: string;
  type: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
  destination: string | null;
};

type CaixaDaApi = {
  notifications: AvisoDaApi[];
  unread_count: number;
};

async function lerResumoDaHome(pagina: Page): Promise<ResumoDeCobrancasDaApi> {
  const leitura = await pedirJson<{ charges: ResumoDeCobrancasDaApi }>(
    pagina,
    'GET',
    '/api/atleta/inicio',
  );
  expect(leitura.status, 'GET /api/atleta/inicio').toBe(200);
  return leitura.corpo.charges;
}

async function lerLinhaDoPainel(
  paginaAdmin: Page,
  categoria: string,
): Promise<LinhaDoPainelDaApi> {
  const leitura = await pedirJson<{ categories: LinhaDoPainelDaApi[] }>(
    paginaAdmin,
    'GET',
    '/api/admin/painel',
  );
  expect(leitura.status, 'GET /api/admin/painel').toBe(200);
  const linha = leitura.corpo.categories.find((item) => item.category_id === categoria);
  expect(linha, `linha do painel para ${categoria}`).toBeTruthy();
  return linha!;
}

async function lerCaixa(pagina: Page): Promise<CaixaDaApi> {
  const leitura = await pedirJson<CaixaDaApi>(
    pagina,
    'GET',
    '/api/notificacoes?limit=20',
  );
  expect(leitura.status, 'GET /api/notificacoes').toBe(200);
  return leitura.corpo;
}

async function resolverPendencia(
  paginaAdmin: Page,
  categoria: string,
  cobrancaId: string,
): Promise<void> {
  const fila = await listarFilaDaCategoria(paginaAdmin, categoria);
  const item = fila.find((entrada) => entrada.cobranca_id === cobrancaId);
  if (!item) {
    return;
  }
  const decisao = await decidirComprovanteApi(paginaAdmin, cobrancaId, item.id, 'confirmar');
  expect(decisao.status, 'limpeza do envio em análise').toBe(200);
}

async function limparCobranca(
  paginaAdmin: Page,
  paginaAtleta: Page,
  categoria: string,
  cobrancaId: string,
): Promise<void> {
  try {
    const detalhe = await consultarCobrancaDoAtleta(paginaAtleta, cobrancaId);
    if (detalhe.status === 'receipt_under_review') {
      await resolverPendencia(paginaAdmin, categoria, cobrancaId);
    } else if (detalhe.status === 'open' || detalhe.status === 'overdue') {
      const cancelamento = await cancelarCobrancaApi(
        paginaAdmin,
        cobrancaId,
        'Limpeza 5.3',
      );
      expect(cancelamento.status, 'limpeza 5.3').toBe(200);
    }
  } catch (erro) {
    console.warn(`[5.3] limpeza de ${cobrancaId} não concluiu: ${String(erro)}`);
  }
}

test('5.3 Reflexos da Home: resumo de cobranças acompanha publicação, envio e decisão', async ({
  abrirPaginaDe,
}) => {
  const admin = await abrirPaginaDe('adminPrincipal');
  const atleta = await abrirPaginaDe('mascCompTelefone');
  const titulo = tituloUnico('home');
  const card = atleta.pagina.locator('[data-card="cobrancas"]');
  let cobrancaId: string | null = null;

  await atleta.pagina.goto('/inicio');
  await expect(card).toContainText('Tudo em dia');
  expect(await lerResumoDaHome(atleta.pagina)).toEqual({
    open: { count: 0, total_cents: 0 },
    overdue: { count: 0, total_cents: 0 },
  });

  try {
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo,
      valorCentavos: 12345,
      vencimento: dataCivilDaquiA(10),
      atletaIds: [CONTAS.mascCompTelefone.id],
    });
    expect(criada).toBeTruthy();
    cobrancaId = criada.id;
    expect(criada.titulo).toBe(titulo);

    expect(await lerResumoDaHome(atleta.pagina)).toEqual({
      open: { count: 1, total_cents: 12345 },
      overdue: { count: 0, total_cents: 0 },
    });
    await atleta.pagina.reload();
    await expect(card).toContainText('1 cobrança em aberto');
    await expect(card).toContainText(formatarReais(12345));
    await expect(card).toHaveAttribute('href', '/cobrancas');

    const envio = await enviarComprovanteApi(atleta.pagina, cobrancaId, COMPROVANTE_PDF);
    expect(envio.status, 'upload do comprovante').toBe(201);
    const emAnalise = await consultarCobrancaDoAtleta(atleta.pagina, cobrancaId);
    expect(emAnalise.status).toBe('receipt_under_review');
    expect(emAnalise.comprovantes).toHaveLength(1);

    expect(await lerResumoDaHome(atleta.pagina)).toEqual({
      open: { count: 0, total_cents: 0 },
      overdue: { count: 0, total_cents: 0 },
    });
    await atleta.pagina.reload();
    await expect(card).toContainText('Tudo em dia');
    await expect(card).toContainText('Nenhuma cobrança pendente.');

    const envioId = emAnalise.comprovantes[0].id;
    const decisao = await decidirComprovanteApi(
      admin.pagina,
      cobrancaId,
      envioId,
      'confirmar',
    );
    expect(decisao.status, 'confirmação da revisão').toBe(200);
    expect((await consultarCobrancaDoAtleta(atleta.pagina, cobrancaId)).status).toBe('paid');

    await atleta.pagina.reload();
    await expect(card).toContainText('Tudo em dia');
    expect(await lerResumoDaHome(atleta.pagina)).toEqual({
      open: { count: 0, total_cents: 0 },
      overdue: { count: 0, total_cents: 0 },
    });
  } finally {
    if (cobrancaId !== null) {
      await limparCobranca(
        admin.pagina,
        atleta.pagina,
        CATEGORIA_DO_FINANCEIRO,
        cobrancaId,
      );
    }
  }
});

function rotuloDePendencias(quantidade: number): string {
  return quantidade === 1 ? '1 pendência' : `${quantidade} pendências`;
}

function rotuloDeCadastrosAguardando(quantidade: number): string {
  if (quantidade === 0) return 'Nenhum cadastro aguardando você';
  return quantidade === 1
    ? '1 cadastro aguardando você'
    : `${quantidade} cadastros aguardando você`;
}

test('5.3 Reflexos do Painel B01: badge soma comprovantes em análise e volta ao decidir', async ({
  abrirPaginaDe,
}) => {
  const admin = await abrirPaginaDe('adminPrincipal');
  const atleta = await abrirPaginaDe('mascCompTelefone');
  const nomeCategoria = await nomeDaCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
  const titulo = tituloUnico('painel');
  let cobrancaId: string | null = null;

  try {
    const antes = await lerLinhaDoPainel(admin.pagina, CATEGORIA_DO_FINANCEIRO);
    expect(antes.pending_total, 'badge do painel soma cadastros e comprovantes').toBe(
      antes.pending_registrations + antes.pending_receipts,
    );
    await admin.pagina.goto('/admin');
    await expect(admin.pagina.getByRole('heading', { name: 'Painel' })).toBeVisible();
    const grupo = admin.pagina.getByRole('group', { name: 'Categorias' });
    await expect(grupo).toBeVisible();
    const botao = grupo.getByRole('button', { name: nomeCategoria, exact: true });
    await botao.click();
    if (antes.pending_total > 0) {
      const badge = botao.getByLabel(rotuloDePendencias(antes.pending_total));
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText(String(antes.pending_total));
    } else {
      await expect(botao.locator('span[aria-label]')).toHaveCount(0);
    }
    await expect(
      admin.pagina.getByText(rotuloDeCadastrosAguardando(antes.pending_registrations)).first(),
    ).toBeVisible();

    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo,
      valorCentavos: 23456,
      vencimento: dataCivilDaquiA(12),
      atletaIds: [CONTAS.mascCompTelefone.id],
    });
    expect(criada).toBeTruthy();
    cobrancaId = criada.id;

    const envio = await enviarComprovanteApi(atleta.pagina, cobrancaId, COMPROVANTE_PDF);
    expect(envio.status, 'upload do comprovante').toBe(201);
    const emAnalise = await consultarCobrancaDoAtleta(atleta.pagina, cobrancaId);
    expect(emAnalise.status).toBe('receipt_under_review');

    const depoisDoEnvio = await lerLinhaDoPainel(admin.pagina, CATEGORIA_DO_FINANCEIRO);
    expect(depoisDoEnvio).toMatchObject({
      pending_registrations: antes.pending_registrations,
      pending_receipts: antes.pending_receipts + 1,
      pending_total: antes.pending_total + 1,
    });

    await admin.pagina.reload();
    await expect(admin.pagina.getByRole('heading', { name: 'Painel' })).toBeVisible();
    const botaoDepois = admin.pagina
      .getByRole('group', { name: 'Categorias' })
      .getByRole('button', { name: nomeCategoria, exact: true });
    await botaoDepois.click();
    const badgeDepois = botaoDepois.getByLabel(
      rotuloDePendencias(depoisDoEnvio.pending_total),
    );
    await expect(badgeDepois).toBeVisible();
    await expect(badgeDepois).toHaveText(String(depoisDoEnvio.pending_total));
    await expect(
      admin.pagina
        .getByText(rotuloDeCadastrosAguardando(depoisDoEnvio.pending_registrations))
        .first(),
    ).toBeVisible();

    const envioId = emAnalise.comprovantes[0].id;
    const decisao = await decidirComprovanteApi(
      admin.pagina,
      cobrancaId,
      envioId,
      'confirmar',
    );
    expect(decisao.status, 'confirmação da revisão').toBe(200);
    const depoisDaDecisao = await lerLinhaDoPainel(admin.pagina, CATEGORIA_DO_FINANCEIRO);
    expect(depoisDaDecisao).toMatchObject({
      pending_registrations: antes.pending_registrations,
      pending_receipts: antes.pending_receipts,
      pending_total: antes.pending_total,
    });

    await admin.pagina.reload();
    await expect(admin.pagina.getByRole('heading', { name: 'Painel' })).toBeVisible();
    const botaoFinal = admin.pagina
      .getByRole('group', { name: 'Categorias' })
      .getByRole('button', { name: nomeCategoria, exact: true });
    await botaoFinal.click();
    if (depoisDaDecisao.pending_total > 0) {
      const badgeFinal = botaoFinal.getByLabel(
        rotuloDePendencias(depoisDaDecisao.pending_total),
      );
      await expect(badgeFinal).toBeVisible();
      await expect(badgeFinal).toHaveText(String(depoisDaDecisao.pending_total));
    } else {
      await expect(botaoFinal.locator('span[aria-label]')).toHaveCount(0);
    }
  } finally {
    if (cobrancaId !== null) {
      await limparCobranca(
        admin.pagina,
        atleta.pagina,
        CATEGORIA_DO_FINANCEIRO,
        cobrancaId,
      );
    }
  }
});

test('5.3 Reflexos da central A21: aviso de nova cobrança abre A11 e leitura persiste', async ({
  abrirPaginaDe,
}) => {
  const admin = await abrirPaginaDe('adminPrincipal');
  const atleta = await abrirPaginaDe('mascBaseSegundo');
  const outra = await abrirPaginaDe('mascBaseTitular');
  const titulo = tituloUnico('aviso');
  let cobrancaId: string | null = null;
  let avisoId: string | null = null;

  try {
    const antes = await lerCaixa(atleta.pagina);
    const antesIds = new Set(antes.notifications.map((item) => item.id));

    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DE_PUBLICACAO,
      titulo,
      valorCentavos: 34567,
      vencimento: dataCivilDaquiA(20),
      atletaIds: [CONTAS.mascBaseSegundo.id],
    });
    expect(criada).toBeTruthy();
    cobrancaId = criada.id;

    const depois = await lerCaixa(atleta.pagina);
    const novos = depois.notifications.filter((item) => !antesIds.has(item.id));
    expect(novos).toHaveLength(1);
    const aviso = novos[0];
    avisoId = aviso.id;
    expect(aviso).toMatchObject({
      type: 'charge_created',
      title: 'Nova cobrança',
      body: 'Você tem uma nova cobrança. Toque para ver os detalhes.',
      destination: '/cobrancas',
      read_at: null,
    });
    expect(depois.unread_count).toBe(antes.unread_count + 1);

    const caixaOutra = await lerCaixa(outra.pagina);
    expect(caixaOutra.notifications.some((item) => item.id === aviso.id)).toBe(false);

    await atleta.pagina.goto('/notificacoes');
    await expect(atleta.pagina.getByRole('heading', { name: 'Notificações' })).toBeVisible();
    const linha = atleta.pagina.locator(`[data-aviso="${aviso.id}"]`);
    await expect(linha).toBeVisible();
    await expect(linha).toHaveAttribute('data-lido', 'false');
    await expect(linha).toContainText('Nova cobrança');
    await expect(linha).toContainText(
      'Você tem uma nova cobrança. Toque para ver os detalhes.',
    );
    const link = linha.getByRole('link');
    await expect(link).toHaveAttribute('href', '/cobrancas');
    await link.click();
    await atleta.pagina.waitForURL('**/cobrancas');
    await expect(atleta.pagina.getByRole('heading', { name: 'Cobranças' })).toBeVisible();

    const aposLeitura = await lerCaixa(atleta.pagina);
    const lido = aposLeitura.notifications.find((item) => item.id === aviso.id);
    expect(lido?.read_at).not.toBeNull();
    expect(aposLeitura.unread_count).toBe(antes.unread_count);

    await atleta.pagina.goto('/notificacoes');
    await expect(atleta.pagina.getByRole('heading', { name: 'Notificações' })).toBeVisible();
    const linhaLida = atleta.pagina.locator(`[data-aviso="${aviso.id}"]`);
    await expect(linhaLida).toBeVisible();
    await expect(linhaLida).toHaveAttribute('data-lido', 'true');
    await expect(linhaLida.locator('[data-testid="ponto-nao-lida"]')).toHaveCount(0);
  } finally {
    if (avisoId !== null) {
      try {
        await pedirJson(
          atleta.pagina,
          'PATCH',
          `/api/notificacoes/${encodeURIComponent(avisoId)}/ler`,
        );
      } catch (erro) {
        console.warn(`[5.3] leitura de ${avisoId} não concluiu: ${String(erro)}`);
      }
    }
    if (cobrancaId !== null) {
      await limparCobranca(
        admin.pagina,
        atleta.pagina,
        CATEGORIA_DE_PUBLICACAO,
        cobrancaId,
      );
    }
  }
});
