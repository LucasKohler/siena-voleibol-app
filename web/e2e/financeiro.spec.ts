// Financeiro 5.1 contra a stack descartável real: publicação em lote e por
// seleção (B07), consulta A11, PIX copiável/QR e edição B06, upload e leitura
// privada do comprovante, revisão manual/concorrente, reenvio, cancelamento e
// auditoria. A massa nova nasce pela API ou pela própria tela; nenhum caso
// altera seed.sql. Toda cobrança criada aqui é de uma conta cuja contagem de
// avisos a verificação 1.2 não fixa, e todo envio em análise é resolvido no
// finally para o painel terminar exatamente como a massa o descreve.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QRCodeSVG } from 'qrcode.react';
import { expect, type Page } from '@playwright/test';

import { ARQUIVO_INVALIDO, COMPROVANTE_JPG, COMPROVANTE_PDF, COMPROVANTE_PNG } from './fixtures/arquivos';
import { COBRANCAS, CONTAS, PIX_SINTETICO } from './fixtures/dados';
import {
  CATEGORIA_DE_PUBLICACAO,
  CATEGORIA_DE_PUBLICACAO_EM_LOTE,
  CATEGORIA_DO_FINANCEIRO,
  ROTULO_DO_ESTADO,
  acessarComprovanteApi,
  baixarBytesDaUrl,
  cancelarCobrancaApi,
  consultarCobrancaDoAtleta,
  contaPorAtletaId,
  criarCobrancaApi,
  dataCivilDaquiA,
  decidirComprovanteApi,
  enviarComprovanteApi,
  formatarDataBR,
  formatarReais,
  lerDestinatarios,
  lerPix,
  listarCobrancasDoAtleta,
  listarFilaDaCategoria,
  pedirJson,
  salvarPixApi,
  selecionarCategoria,
  tituloUnico,
} from './fixtures/financeiro';
import { testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

function caminhosDoQrDeReferencia(codigo: string): string[] {
  const html = renderToStaticMarkup(
    createElement(QRCodeSVG, {
      value: codigo,
      size: 128,
      level: 'M',
      includeMargin: false,
      fgColor: '#000000',
      bgColor: '#FFFFFF',
    }),
  );
  return [...html.matchAll(/\sd="([^"]+)"/g)].map((achado) => achado[1]);
}

function itemDaFila(pagina: Page, titulo: string) {
  return pagina
    .getByRole('list', { name: 'Fila de revisão' })
    .locator('li')
    .filter({ hasText: titulo });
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

async function limparPendencia(
  paginaAdmin: Page,
  categoria: string,
  cobrancaId: string,
): Promise<void> {
  try {
    await resolverPendencia(paginaAdmin, categoria, cobrancaId);
  } catch (erro) {
    console.warn(`[5.1] limpeza de ${cobrancaId} não concluiu: ${String(erro)}`);
  }
}

function linhaDoVencimento(cobranca: { status: string; vencimento: string }): string {
  const data = formatarDataBR(cobranca.vencimento);
  if (cobranca.status === 'overdue') {
    return `Venceu em ${data}`;
  }
  if (cobranca.status === 'open') {
    return `Vence em ${data}`;
  }
  return `Vencimento em ${data}`;
}

async function publicarNaTela(
  paginaAdmin: Page,
  categoria: string,
  titulo: string,
  valor: string,
  vencimento: string,
): Promise<void> {
  await paginaAdmin.goto('/admin/financeiro/nova-cobranca');
  await expect(paginaAdmin.getByRole('heading', { name: 'Nova cobrança' })).toBeVisible();
  await selecionarCategoria(paginaAdmin, categoria);
  await paginaAdmin.getByLabel('Título da cobrança').fill(titulo);
  await paginaAdmin.getByLabel('Valor por atleta').fill(valor);
  await paginaAdmin.getByLabel('Vencimento').fill(vencimento);
}

test.describe('financeiro 5.1', () => {
  test('Publicar para a categoria', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const titulo = tituloUnico('categoria');
    const vencimento = dataCivilDaquiA(15);
    const valorCentavos = 4321;

    await publicarNaTela(admin.pagina, CATEGORIA_DE_PUBLICACAO_EM_LOTE, titulo, '43,21', vencimento);
    await admin.pagina.getByRole('button', { name: /Lançar para 2 atletas/ }).click();
    await admin.pagina.waitForURL('**/admin/financeiro');
    await expect(admin.pagina.getByText('Cobranças publicadas para 2 atletas', { exact: true })).toBeVisible();

    const titular = await abrirPaginaDe('femCompTitular');
    const segundo = await abrirPaginaDe('femCompSegunda');
    for (const sessao of [titular, segundo]) {
      const cobranca = (await listarCobrancasDoAtleta(sessao.pagina)).find(
        (item) => item.titulo === titulo,
      );
      expect(cobranca, `cobrança publicada para ${sessao.conta.chave}`).toBeTruthy();
      expect(cobranca).toMatchObject({
        categoria: CATEGORIA_DE_PUBLICACAO_EM_LOTE,
        valor_centavos: String(valorCentavos),
        vencimento,
        status: 'open',
      });

      await sessao.pagina.goto('/cobrancas');
      const link = sessao.pagina.locator(`a[href="/cobrancas/${cobranca?.id}"]`);
      await expect(link).toHaveCount(1);
      await expect(link).toContainText(formatarReais(valorCentavos));
      await expect(link).toContainText(`Vence em ${formatarDataBR(vencimento)}`);
      await expect(link).toContainText('Em aberto');

      await sessao.pagina.reload();
      await expect(sessao.pagina.locator(`a[href="/cobrancas/${cobranca?.id}"]`)).toContainText(
        formatarReais(valorCentavos),
      );
      await sessao.pagina.locator(`a[href="/cobrancas/${cobranca?.id}"]`).click();
      await expect(sessao.pagina.getByRole('heading', { name: 'Pagar com PIX' })).toBeVisible();
      await expect(sessao.pagina.getByText(titulo, { exact: true }).first()).toBeVisible();
      await expect(sessao.pagina.getByText(formatarReais(valorCentavos), { exact: true }).first()).toBeVisible();
      // A publicação é da massa desta execução: encerra a cobrança para as
      // telas seguintes da mesma stack (Home/B01) voltarem ao estado semeado.
      const encerramento = await cancelarCobrancaApi(admin.pagina, cobranca!.id, 'Limpeza 5.1');
      expect(encerramento.status).toBe(200);
    }
  });

  test('Restringir seleção e gravação parcial', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const ativa = await abrirPaginaDe('mascBaseTitular');
    const titulo = tituloUnico('selecao-invalida');
    const vencimento = dataCivilDaquiA(10);

    const antesCobrancas = await listarCobrancasDoAtleta(ativa.pagina);
    const antesAvisos = await pedirJson<{
      notifications: Array<{ title: string }>;
      unread_count: number;
    }>(ativa.pagina, 'GET', '/api/notificacoes');

    const leitura = await pedirJson<{ error?: { code?: string } }>(
      admin.pagina,
      'POST',
      '/api/admin/cobrancas',
      {
        categoria: CATEGORIA_DE_PUBLICACAO,
        titulo,
        valor_centavos: 7777,
        vencimento,
        atleta_ids: [CONTAS.mascBaseTitular.id, CONTAS.mascBasePendente.id],
      },
    );
    expect(leitura.status).toBe(422);
    expect(leitura.corpo.error?.code).toBe('invalid_data');

    const depoisCobrancas = await listarCobrancasDoAtleta(ativa.pagina);
    expect(depoisCobrancas.map((item) => item.id)).toEqual(
      antesCobrancas.map((item) => item.id),
    );
    expect(depoisCobrancas.some((item) => item.titulo === titulo)).toBe(false);

    const depoisAvisos = await pedirJson<{
      notifications: Array<{ title: string }>;
      unread_count: number;
    }>(ativa.pagina, 'GET', '/api/notificacoes');
    expect(depoisAvisos.status).toBe(200);
    expect(depoisAvisos.corpo.unread_count).toBe(antesAvisos.corpo.unread_count);
    expect(depoisAvisos.corpo.notifications.map((item) => item.title)).not.toContain(titulo);
  });

  test('Publicar para atletas selecionados', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const destinatarios = await lerDestinatarios(admin.pagina, CATEGORIA_DE_PUBLICACAO);
    expect(destinatarios.length).toBe(2);
    // A08 (Home da base) fotografa o mascBaseTitular: a publicação sintética
    // seleciona só o outro atleta para não deixar um aviso novo no sino dele.
    const selecionado = destinatarios.find((item) => item.id === CONTAS.mascBaseSegundo.id);
    const naoSelecionado = destinatarios.find((item) => item.id === CONTAS.mascBaseTitular.id);
    expect(selecionado).toBeTruthy();
    expect(naoSelecionado).toBeTruthy();
    const titulo = tituloUnico('selecionado');
    const vencimento = dataCivilDaquiA(20);
    const valorCentavos = 123456;

    await publicarNaTela(admin.pagina, CATEGORIA_DE_PUBLICACAO, titulo, '1.234,56', vencimento);
    await admin.pagina.getByRole('radio', { name: 'Selecionar atletas' }).check();
    await admin.pagina.getByRole('checkbox', { name: selecionado!.nome }).check();
    await admin.pagina.getByRole('button', { name: /Lançar para 1 atleta selecionado/ }).click();
    await admin.pagina.waitForURL('**/admin/financeiro');
    await expect(admin.pagina.getByText('Cobrança publicada para 1 atleta', { exact: true })).toBeVisible();

    const contaSelecionada = contaPorAtletaId(selecionado!.id);
    const contaNaoSelecionada = contaPorAtletaId(naoSelecionado!.id);
    const sessaoSelecionada = await abrirPaginaDe(contaSelecionada.chave);
    const sessaoNaoSelecionada = await abrirPaginaDe(contaNaoSelecionada.chave);

    const daSelecionada = (await listarCobrancasDoAtleta(sessaoSelecionada.pagina)).find(
      (item) => item.titulo === titulo,
    );
    expect(daSelecionada).toMatchObject({
      categoria: CATEGORIA_DE_PUBLICACAO,
      valor_centavos: String(valorCentavos),
      vencimento,
      status: 'open',
    });
    await sessaoSelecionada.pagina.goto('/cobrancas');
    const link = sessaoSelecionada.pagina.locator(`a[href="/cobrancas/${daSelecionada?.id}"]`);
    await expect(link).toContainText(formatarReais(valorCentavos));
    await expect(link).toContainText(`Vence em ${formatarDataBR(vencimento)}`);

    const daOutra = await listarCobrancasDoAtleta(sessaoNaoSelecionada.pagina);
    expect(daOutra.some((item) => item.titulo === titulo)).toBe(false);
    await sessaoNaoSelecionada.pagina.goto('/cobrancas');
    await expect(sessaoNaoSelecionada.pagina.getByText(titulo, { exact: true })).toHaveCount(0);
    expect((await cancelarCobrancaApi(admin.pagina, daSelecionada!.id, 'Limpeza 5.1')).status).toBe(200);
  });

  test('Copiar código fixo', async ({ abrirPaginaDe }) => {
    const titular = await abrirPaginaDe('mascCompTitular');
    const pix = await lerPix(titular.pagina);
    const cobranca = COBRANCAS[0];

    await titular.pagina.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (texto: string) => {
            (window as Window & { __pixCopiado?: string }).__pixCopiado = texto;
          },
        },
      });
    });
    await titular.pagina.goto(`/cobrancas/${cobranca.id}`);
    await expect(titular.pagina.getByText(cobranca.titulo, { exact: true }).first()).toBeVisible();
    await expect(titular.pagina.getByText(formatarReais(cobranca.valorCentavos), { exact: true }).first()).toBeVisible();

    if (pix.codigo_pix === null) {
      await expect(
        titular.pagina.getByText('Código PIX indisponível: o clube ainda não configurou o PIX.'),
      ).toBeVisible();
      await expect(titular.pagina.getByRole('button', { name: 'Copiar código PIX' })).toHaveCount(0);
      return;
    }

    const botao = titular.pagina.getByRole('button', { name: 'Copiar código PIX' });
    const qr = titular.pagina.locator('[aria-label="QR Code PIX"]');
    await expect(botao).toBeVisible();
    await expect(qr).toBeVisible();
    await expect(
      titular.pagina.getByLabel('Código PIX para cópia manual'),
    ).toHaveValue(pix.codigo_pix);
    await expect(botao.locator('.material-symbols-outlined')).toHaveText('content_copy');

    await botao.focus();
    await expect(botao).toBeFocused();
    await botao.press('Enter');
    const copiado = await titular.pagina.evaluate(
      () => (window as Window & { __pixCopiado?: string }).__pixCopiado ?? null,
    );
    expect(copiado).toBe(pix.codigo_pix);

    const caminhosDoQr = await qr
      .locator('path')
      .evaluateAll((paths) => paths.map((path) => path.getAttribute('d')));
    expect(caminhosDoQr).toEqual(caminhosDoQrDeReferencia(copiado ?? ''));
    await expect(titular.pagina.getByText('Código PIX copiado', { exact: true })).toBeVisible();
    await expect(titular.pagina.getByRole('button', { name: 'Código PIX copiado!' })).toBeFocused();

    const voltar = titular.pagina.getByRole('link', { name: 'Voltar para a lista de cobranças' });
    await voltar.focus();
    await voltar.press('Enter');
    await expect(titular.pagina).toHaveURL(/\/cobrancas$/);
    await expect(titular.pagina.getByText(cobranca.titulo, { exact: true }).first()).toBeVisible();
  });

  test('Editar PIX do clube', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const original = await lerPix(admin.pagina, 'admin');
    if (original.codigo_pix === null) {
      return;
    }
    const novo = `${original.codigo_pix.slice(0, -4)}E2E1`;
    try {
      await admin.pagina.goto('/admin/financeiro');
      await expect(admin.pagina.getByLabel('PIX copia e cola')).toBeVisible();
      await admin.pagina.getByLabel('PIX copia e cola').fill(novo);
      await admin.pagina.getByRole('button', { name: 'Salvar código PIX' }).click();
      await expect(admin.pagina.getByText('Código PIX atualizado', { exact: true })).toBeVisible();

      for (const [chave, cobranca] of [
        ['mascCompTitular', COBRANCAS[0]],
        ['mascCompSegundo', COBRANCAS[1]],
      ] as const) {
        const sessao = await abrirPaginaDe(chave);
        await sessao.pagina.goto(`/cobrancas/${cobranca.id}`);
        await expect(sessao.pagina.getByLabel('Código PIX para cópia manual')).toHaveValue(novo);
        const lido = await lerPix(sessao.pagina);
        expect(lido.codigo_pix).toBe(novo);
      }
    } finally {
      const restauracao = await salvarPixApi(admin.pagina, original.codigo_pix);
      expect(restauracao.status, 'restaurar o PIX original').toBe(200);
    }
  });

  test('Bloquear edição do PIX por outros papéis', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const original = await lerPix(admin.pagina, 'admin');
    const tentativa = `${PIX_SINTETICO.slice(0, -4)}NOPE`;

    for (const chave of ['mascCompTitular', 'coach', 'admin2']) {
      const sessao = await abrirPaginaDe(chave);
      const resposta = await salvarPixApi(sessao.pagina, tentativa);
      expect(resposta.status, `PUT do PIX por ${chave}`).toBe(403);
    }

    const depois = await lerPix(admin.pagina, 'admin');
    expect(depois).toEqual(original);
  });

  test('Consultar cobranças próprias', async ({ abrirPaginaDe }) => {
    const sessoes = [await abrirPaginaDe('mascCompTitular'), await abrirPaginaDe('femCompTitular')];
    for (const sessao of sessoes) {
      const cobrancas = await listarCobrancasDoAtleta(sessao.pagina);
      await sessao.pagina.goto('/cobrancas');
      const lista = sessao.pagina.getByRole('list', { name: 'Suas cobranças' });
      await expect(lista).toBeVisible();
      await expect(lista.locator('li')).toHaveCount(cobrancas.length);
      for (const cobranca of cobrancas) {
        const link = sessao.pagina.locator(`a[href="/cobrancas/${cobranca.id}"]`);
        await expect(link).toHaveCount(1);
        await expect(link).toContainText(formatarReais(cobranca.valor_centavos));
        await expect(link).toContainText(linhaDoVencimento(cobranca));
        await expect(link).toContainText(ROTULO_DO_ESTADO[cobranca.status] ?? cobranca.status);
      }
      await sessao.pagina.reload();
      await expect(sessao.pagina.getByRole('list', { name: 'Suas cobranças' }).locator('li')).toHaveCount(
        cobrancas.length,
      );
    }
    const [masc, fem] = sessoes;
    await masc.pagina.goto('/cobrancas');
    await fem.pagina.goto('/cobrancas');
    for (const cobranca of await listarCobrancasDoAtleta(masc.pagina)) {
      await expect(fem.pagina.locator(`a[href="/cobrancas/${cobranca.id}"]`)).toHaveCount(0);
    }
    for (const cobranca of await listarCobrancasDoAtleta(fem.pagina)) {
      await expect(masc.pagina.locator(`a[href="/cobrancas/${cobranca.id}"]`)).toHaveCount(0);
    }
  });

  test('Enviar arquivo válido', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const titulo = tituloUnico('upload-valido');
    const vencimento = dataCivilDaquiA(12);
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo,
      valorCentavos: 2590,
      vencimento,
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    try {
      await atleta.pagina.goto(`/cobrancas/${criada.id}`);
      await atleta.pagina
        .getByLabel('Arquivo do comprovante')
        .setInputFiles({
          name: COMPROVANTE_PDF.nome,
          mimeType: COMPROVANTE_PDF.tipoConteudo,
          buffer: COMPROVANTE_PDF.bytes,
        });
      await atleta.pagina.getByRole('button', { name: 'Enviar comprovante' }).click();
      await atleta.pagina.waitForURL('**/cobrancas');
      await expect(atleta.pagina.getByText('Comprovante enviado · Em análise', { exact: true })).toBeVisible();

      const detalhe = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(detalhe.status).toBe('receipt_under_review');
      expect(detalhe.comprovantes).toHaveLength(1);
      expect(detalhe.comprovantes[0].resultado).toBeNull();
      const envio = detalhe.comprovantes[0];

      const fila = await listarFilaDaCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
      expect(fila.some((item) => item.cobranca_id === criada.id && item.id === envio.id)).toBe(true);
      const acesso = await acessarComprovanteApi(admin.pagina, 'admin', criada.id, envio.id);
      expect(acesso.status).toBe(200);
      const bytes = await baixarBytesDaUrl(admin.pagina, acesso.corpo.url);
      expect(bytes.equals(COMPROVANTE_PDF.bytes)).toBe(true);

      const limpeza = await decidirComprovanteApi(admin.pagina, criada.id, envio.id, 'confirmar');
      expect(limpeza.status).toBe(200);
      expect((await consultarCobrancaDoAtleta(atleta.pagina, criada.id)).status).toBe('paid');
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
    }
  });

  test('Rejeitar envio inválido ou interrompido', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: tituloUnico('upload-invalido'),
      valorCentavos: 3000,
      vencimento: dataCivilDaquiA(9),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    try {
      const invalido = await enviarComprovanteApi(atleta.pagina, criada.id, ARQUIVO_INVALIDO);
      expect(invalido.status).toBe(400);
      const depoisInvalido = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(depoisInvalido.status).toBe('open');
      expect(depoisInvalido.comprovantes).toHaveLength(0);

      const primeiro = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PNG);
      expect(primeiro.status).toBe(201);
      const segundo = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_JPG);
      expect(segundo.status).toBe(409);
      const depois = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(depois.status).toBe('receipt_under_review');
      expect(depois.comprovantes).toHaveLength(1);
      const fila = await listarFilaDaCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
      expect(fila.filter((item) => item.cobranca_id === criada.id)).toHaveLength(1);
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
    }
  });

  test('Concorrência entre envios', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const primeira = await abrirPaginaDe('mascCompSegundo');
    const segunda = await abrirPaginaDe('mascCompSegundo');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: tituloUnico('upload-concorrente'),
      valorCentavos: 4000,
      vencimento: dataCivilDaquiA(11),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    try {
      const [comPdf, comPng] = await Promise.all([
        enviarComprovanteApi(primeira.pagina, criada.id, COMPROVANTE_PDF),
        enviarComprovanteApi(segunda.pagina, criada.id, COMPROVANTE_PNG),
      ]);
      const respostas = [
        { leitura: comPdf, arquivo: COMPROVANTE_PDF },
        { leitura: comPng, arquivo: COMPROVANTE_PNG },
      ];
      expect(respostas.map((item) => item.leitura.status).sort()).toEqual([201, 409]);
      const vencedora = respostas.find((item) => item.leitura.status === 201);
      expect(vencedora).toBeTruthy();
      const detalhe = await consultarCobrancaDoAtleta(primeira.pagina, criada.id);
      expect(detalhe.status).toBe('receipt_under_review');
      expect(detalhe.comprovantes).toHaveLength(1);
      const envio = detalhe.comprovantes[0];
      const fila = await listarFilaDaCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
      expect(fila.filter((item) => item.cobranca_id === criada.id)).toHaveLength(1);
      const acesso = await acessarComprovanteApi(admin.pagina, 'admin', criada.id, envio.id);
      expect(acesso.status).toBe(200);
      expect((await baixarBytesDaUrl(admin.pagina, acesso.corpo.url)).equals(vencedora?.arquivo.bytes ?? Buffer.alloc(0))).toBe(true);
      expect((await decidirComprovanteApi(admin.pagina, criada.id, envio.id, 'confirmar')).status).toBe(200);
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
    }
  });

  test('Acesso autorizado ao envio', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: tituloUnico('acesso-autorizado'),
      valorCentavos: 5000,
      vencimento: dataCivilDaquiA(8),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    try {
      const envio = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PDF);
      expect(envio.status).toBe(201);
      const envioId = (envio.corpo as { id: string }).id;
      for (const [papel, pagina] of [
        ['atleta', atleta.pagina],
        ['admin', admin.pagina],
      ] as const) {
        const acesso = await acessarComprovanteApi(pagina, papel, criada.id, envioId);
        expect(acesso.status).toBe(200);
        expect(Object.keys(acesso.corpo).sort()).toEqual(['expira_em', 'url']);
        const url = new URL(acesso.corpo.url);
        expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
        expect(url.searchParams.get('X-Amz-Signature') ?? '').not.toBe('');
        expect((await baixarBytesDaUrl(pagina, acesso.corpo.url)).equals(COMPROVANTE_PDF.bytes)).toBe(true);
      }
      expect((await decidirComprovanteApi(admin.pagina, criada.id, envioId, 'confirmar')).status).toBe(200);
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
    }
  });

  test('Acesso fora do escopo', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const dona = await abrirPaginaDe('femCompTitular');
    const outra = await abrirPaginaDe('mascCompTitular');
    const admin2 = await abrirPaginaDe('admin2');
    const coach = await abrirPaginaDe('coach');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DE_PUBLICACAO_EM_LOTE,
      titulo: tituloUnico('acesso-fora'),
      valorCentavos: 6000,
      vencimento: dataCivilDaquiA(7),
      atletaIds: [CONTAS.femCompTitular.id],
    });
    try {
      const envio = await enviarComprovanteApi(dona.pagina, criada.id, COMPROVANTE_PDF);
      expect(envio.status).toBe(201);
      const envioId = (envio.corpo as { id: string }).id;

      expect((await acessarComprovanteApi(admin.pagina, 'admin', criada.id, envioId)).status).toBe(200);
      expect((await acessarComprovanteApi(outra.pagina, 'atleta', criada.id, envioId)).status).toBe(404);
      expect((await acessarComprovanteApi(admin2.pagina, 'admin', criada.id, envioId)).status).toBe(403);
      expect((await acessarComprovanteApi(coach.pagina, 'admin', criada.id, envioId)).status).toBe(403);
      expect((await decidirComprovanteApi(admin.pagina, criada.id, envioId, 'confirmar')).status).toBe(200);
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DE_PUBLICACAO_EM_LOTE, criada.id);
    }
  });

  test('Confirmar pagamento', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const titulo = tituloUnico('confirmar');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo,
      valorCentavos: 7000,
      vencimento: dataCivilDaquiA(6),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    try {
      const envio = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PDF);
      expect(envio.status).toBe(201);
      const envioId = (envio.corpo as { id: string }).id;

      await admin.pagina.goto('/admin/financeiro');
      await selecionarCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
      const item = itemDaFila(admin.pagina, titulo);
      await expect(item).toBeVisible();
      await item.getByRole('button', { name: 'Confirmar PIX' }).click();
      await expect(item).toHaveCount(0);

      const detalhe = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(detalhe.status).toBe('paid');
      expect(detalhe.comprovantes.find((comprovante) => comprovante.id === envioId)?.resultado).toBe('confirmed');

      await atleta.pagina.goto(`/cobrancas/${criada.id}`);
      await expect(atleta.pagina.getByRole('heading', { name: titulo })).toBeVisible();
      await expect(atleta.pagina.getByText('O clube confirmou o PIX desta cobrança.')).toBeVisible();
      await atleta.pagina.goto('/cobrancas');
      await expect(atleta.pagina.getByRole('link').filter({ hasText: titulo })).toContainText('Paga');

      const acesso = await acessarComprovanteApi(admin.pagina, 'admin', criada.id, envioId);
      expect(acesso.status).toBe(200);
      expect((await baixarBytesDaUrl(admin.pagina, acesso.corpo.url)).equals(COMPROVANTE_PDF.bytes)).toBe(true);
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
    }
  });

  test('Recusar e reenviar', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const titulo = tituloUnico('recusar');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo,
      valorCentavos: 8000,
      vencimento: dataCivilDaquiA(5),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    try {
      const primeiro = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PDF);
      expect(primeiro.status).toBe(201);
      const primeiroId = (primeiro.corpo as { id: string }).id;

      await admin.pagina.goto('/admin/financeiro');
      await selecionarCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
      const item = itemDaFila(admin.pagina, titulo);
      await expect(item).toBeVisible();
      await item.getByRole('button', { name: 'Recusar' }).click();
      await expect(item).toHaveCount(0);

      const recusada = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(recusada.status).toBe('open');
      expect(recusada.comprovantes.find((comprovante) => comprovante.id === primeiroId)?.resultado).toBe('rejected');

      await atleta.pagina.goto(`/cobrancas/${criada.id}`);
      await expect(
        atleta.pagina.getByText('O comprovante anterior foi recusado. Envie um novo arquivo para continuar.'),
      ).toBeVisible();
      await atleta.pagina
        .getByLabel('Arquivo do comprovante')
        .setInputFiles({
          name: COMPROVANTE_PNG.nome,
          mimeType: COMPROVANTE_PNG.tipoConteudo,
          buffer: COMPROVANTE_PNG.bytes,
        });
      await atleta.pagina.getByRole('button', { name: 'Enviar comprovante' }).click();
      await atleta.pagina.waitForURL('**/cobrancas');

      const detalhe = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(detalhe.status).toBe('receipt_under_review');
      expect(detalhe.comprovantes).toHaveLength(2);
      expect(detalhe.comprovantes[0]).toMatchObject({ id: primeiroId, resultado: 'rejected' });
      expect(detalhe.comprovantes[1].resultado).toBeNull();
      const novoId = detalhe.comprovantes[1].id;
      const fila = await listarFilaDaCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
      expect(fila.filter((entrada) => entrada.cobranca_id === criada.id).map((entrada) => entrada.id)).toEqual([
        novoId,
      ]);
      expect((await decidirComprovanteApi(admin.pagina, criada.id, novoId, 'confirmar')).status).toBe(200);
      const confirmada = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(confirmada.status).toBe('paid');
      expect(confirmada.comprovantes.find((comprovante) => comprovante.id === primeiroId)?.resultado).toBe('rejected');
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
    }
  });

  test('Ações conflitantes', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const admin2 = await abrirPaginaDe('admin2');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: tituloUnico('revisao-concorrente'),
      valorCentavos: 9000,
      vencimento: dataCivilDaquiA(4),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    try {
      const envio = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PDF);
      expect(envio.status).toBe(201);
      const envioId = (envio.corpo as { id: string }).id;

      const [confirmacao, recusa] = await Promise.all([
        decidirComprovanteApi(admin.pagina, criada.id, envioId, 'confirmar'),
        decidirComprovanteApi(admin2.pagina, criada.id, envioId, 'recusar'),
      ]);
      expect([confirmacao.status, recusa.status].sort()).toEqual([200, 409]);
      const vencedora = confirmacao.status === 200 ? confirmacao : recusa;
      expect(vencedora.corpo.resultado).toBe(confirmacao.status === 200 ? 'confirmed' : 'rejected');

      const detalhe = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(detalhe.comprovantes).toHaveLength(1);
      expect(detalhe.comprovantes[0].resultado).toBe(vencedora.corpo.resultado);
      expect(detalhe.status).toBe(vencedora.corpo.resultado === 'confirmed' ? 'paid' : 'open');
      const fila = await listarFilaDaCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
      expect(fila.some((item) => item.id === envioId)).toBe(false);
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
      const estado = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      if (estado.status === 'open' || estado.status === 'overdue') {
        await cancelarCobrancaApi(admin.pagina, criada.id, 'Limpeza 5.1');
      }
    }
  });

  test('Revisão de comprovante substituído', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: tituloUnico('substituido'),
      valorCentavos: 10000,
      vencimento: dataCivilDaquiA(14),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    try {
      const antigo = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PDF);
      expect(antigo.status).toBe(201);
      const antigoId = (antigo.corpo as { id: string }).id;
      expect((await decidirComprovanteApi(admin.pagina, criada.id, antigoId, 'recusar')).status).toBe(200);
      const novo = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PNG);
      expect(novo.status).toBe(201);
      const novoId = (novo.corpo as { id: string }).id;

      expect((await decidirComprovanteApi(admin.pagina, criada.id, antigoId, 'confirmar')).status).toBe(409);
      const detalhe = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(detalhe.status).toBe('receipt_under_review');
      expect(detalhe.comprovantes).toHaveLength(2);
      expect(detalhe.comprovantes[0]).toMatchObject({ id: antigoId, resultado: 'rejected' });
      expect(detalhe.comprovantes[1]).toMatchObject({ id: novoId, resultado: null });
      const fila = await listarFilaDaCategoria(admin.pagina, CATEGORIA_DO_FINANCEIRO);
      expect(fila.filter((item) => item.cobranca_id === criada.id).map((item) => item.id)).toEqual([novoId]);
      expect((await decidirComprovanteApi(admin.pagina, criada.id, novoId, 'confirmar')).status).toBe(200);
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
    }
  });

  test('Cancelar uma cobrança', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const titulo = tituloUnico('cancelar');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo,
      valorCentavos: 11000,
      vencimento: dataCivilDaquiA(3),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    const cancelamento = await cancelarCobrancaApi(admin.pagina, criada.id, 'Cancelamento sintético 5.1');
    expect(cancelamento.status).toBe(200);
    expect(cancelamento.corpo).toMatchObject({
      id: criada.id,
      categoria: CATEGORIA_DO_FINANCEIRO,
      estado: 'cancelled',
      motivo: 'Cancelamento sintético 5.1',
    });
    expect(cancelamento.corpo.cancelado_por).not.toBe('');
    expect(cancelamento.corpo.cancelado_em).not.toBe('');

    const detalhe = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
    expect(detalhe.status).toBe('cancelled');
    expect(detalhe.comprovantes).toHaveLength(0);
    await atleta.pagina.goto('/cobrancas');
    await expect(atleta.pagina.getByRole('link').filter({ hasText: titulo })).toContainText('Cancelada');
    await atleta.pagina.goto(`/cobrancas/${criada.id}`);
    await expect(atleta.pagina.getByRole('heading', { name: titulo })).toBeVisible();
    await expect(atleta.pagina.getByLabel('Arquivo do comprovante')).toHaveCount(0);
    const envioNegado = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PDF);
    expect(envioNegado.status).toBe(409);
    expect((await consultarCobrancaDoAtleta(atleta.pagina, criada.id)).comprovantes).toHaveLength(0);
  });

  test('Corrigir valor ou vencimento', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const antigoTitulo = tituloUnico('corrigir-antigo');
    const novoTitulo = tituloUnico('corrigir-novo');
    const [antiga] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: antigoTitulo,
      valorCentavos: 12000,
      vencimento: dataCivilDaquiA(2),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    expect((await cancelarCobrancaApi(admin.pagina, antiga.id, 'Valor a corrigir')).status).toBe(200);
    const [nova] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: novoTitulo,
      valorCentavos: 12500,
      vencimento: dataCivilDaquiA(17),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    expect(nova).toMatchObject({
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: novoTitulo,
      valor_centavos: 12500,
      atleta_id: CONTAS.mascCompSegundo.id,
      estado: 'open',
    });
    const antigaDepois = await consultarCobrancaDoAtleta(atleta.pagina, antiga.id);
    expect(antigaDepois.status).toBe('cancelled');
    const novaDepois = await consultarCobrancaDoAtleta(atleta.pagina, nova.id);
    expect(novaDepois).toMatchObject({
      status: 'open',
      valor_centavos: '12500',
      vencimento: dataCivilDaquiA(17),
    });
    await atleta.pagina.goto('/cobrancas');
    await expect(atleta.pagina.getByRole('link').filter({ hasText: antigoTitulo })).toContainText('Cancelada');
    await expect(atleta.pagina.getByRole('link').filter({ hasText: novoTitulo })).toContainText(
      formatarReais(12500),
    );
    expect((await cancelarCobrancaApi(admin.pagina, nova.id, 'Limpeza 5.1')).status).toBe(200);
  });

  test('Bloquear transição incompatível', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const atleta = await abrirPaginaDe('mascCompSegundo');
    const [criada] = await criarCobrancaApi(admin.pagina, {
      categoria: CATEGORIA_DO_FINANCEIRO,
      titulo: tituloUnico('transicao-incompativel'),
      valorCentavos: 13000,
      vencimento: dataCivilDaquiA(13),
      atletaIds: [CONTAS.mascCompSegundo.id],
    });
    const envio = await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_PDF);
    expect(envio.status).toBe(201);
    const envioId = (envio.corpo as { id: string }).id;
    try {
      expect((await cancelarCobrancaApi(admin.pagina, criada.id, 'Não pode cancelar em análise')).status).toBe(409);
      expect((await consultarCobrancaDoAtleta(atleta.pagina, criada.id)).status).toBe('receipt_under_review');
      expect((await decidirComprovanteApi(admin.pagina, criada.id, envioId, 'confirmar')).status).toBe(200);
      const paga = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(paga.status).toBe('paid');
      expect(paga.comprovantes).toHaveLength(1);
      expect(paga.comprovantes[0].resultado).toBe('confirmed');
      expect((await cancelarCobrancaApi(admin.pagina, criada.id, 'Não pode cancelar paga')).status).toBe(409);
      expect((await decidirComprovanteApi(admin.pagina, criada.id, envioId, 'confirmar')).status).toBe(409);
      expect((await decidirComprovanteApi(admin.pagina, criada.id, envioId, 'recusar')).status).toBe(409);
      expect((await enviarComprovanteApi(atleta.pagina, criada.id, COMPROVANTE_JPG)).status).toBe(409);
      const final = await consultarCobrancaDoAtleta(atleta.pagina, criada.id);
      expect(final).toMatchObject({
        status: 'paid',
        valor_centavos: '13000',
        vencimento: dataCivilDaquiA(13),
      });
      expect(final.comprovantes).toHaveLength(1);
    } finally {
      await limparPendencia(admin.pagina, CATEGORIA_DO_FINANCEIRO, criada.id);
    }
  });
});
