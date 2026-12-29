// Financeiro 5.1 contra a stack descartável real: publicação em lote e por
// seleção (B07), consulta A11, PIX copiável/QR e edição B06, upload e leitura
// privada do comprovante, revisão manual/concorrente, reenvio, cancelamento e
// auditoria. A massa nova nasce pela API ou pela própria tela; nenhum caso
// altera seed.sql. Toda cobrança criada aqui é de uma conta cuja contagem de
// avisos a verificação 1.2 não fixa, e todo envio em análise é resolvido no
// finally para o painel terminar exatamente como a massa o descreve.

import { spawnSync } from 'node:child_process';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QRCodeSVG } from 'qrcode.react';
import { expect, type Locator, type Page } from '@playwright/test';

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
  listarCobrancasAdministrativas,
  listarCobrancasDoAtleta,
  type CobrancaAdministrativaDaApi,
  type ListaAdministrativaDaApi,
  listarFilaDaCategoria,
  nomeDaCategoria,
  pedirJson,
  salvarPixApi,
  selecionarCategoria,
  tituloUnico,
} from './fixtures/financeiro';
import { testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

const VARIANTE_SEM_PIX =
  process.env.SIENA_E2E_SEM_PIX === '1' || process.env.SIENA_E2E_SEED_COM_PIX === 'nao';

// Contrato congelado de A12/PagarComPix: QR 192px, correção H e sem margem;
// o escudo central é sobreposto pela folha/rota, não altera os módulos.
function caminhosDoQrDeReferencia(codigo: string): string[] {
  const html = renderToStaticMarkup(
    createElement(QRCodeSVG, {
      value: codigo,
      size: 192,
      level: 'H',
      includeMargin: false,
      fgColor: '#000000',
      bgColor: '#FFFFFF',
    }),
  );
  return [...html.matchAll(/\sd="([^"]+)"/g)].map((achado) => achado[1]);
}

async function exigirEscudoNoQr(qr: Locator): Promise<void> {
  await expect(qr).toBeVisible();
  const escudo = qr.locator('xpath=..').locator('img');
  await expect(escudo).toBeVisible();
  const [caixaQr, caixaEscudo] = await Promise.all([qr.boundingBox(), escudo.boundingBox()]);
  expect(caixaQr, 'caixa do QR Code PIX').not.toBeNull();
  expect(caixaEscudo, 'caixa do escudo central do QR').not.toBeNull();
  const centroQr = {
    x: caixaQr!.x + caixaQr!.width / 2,
    y: caixaQr!.y + caixaQr!.height / 2,
  };
  const centroEscudo = {
    x: caixaEscudo!.x + caixaEscudo!.width / 2,
    y: caixaEscudo!.y + caixaEscudo!.height / 2,
  };
  expect(Math.abs(centroQr.x - centroEscudo.x), 'escudo centralizado no QR (x)').toBeLessThanOrEqual(2);
  expect(Math.abs(centroQr.y - centroEscudo.y), 'escudo centralizado no QR (y)').toBeLessThanOrEqual(2);
}

const FUSO_DE_NEGOCIO = 'America/Sao_Paulo';
const PROJETO_COMPOSE_DESCARTÁVEL = /^siena-e2e-\d+-[0-9a-f]{8}$/;

// A API não expõe reviewed_at nas leituras (decisão de privacidade da
// resposta); para conferir recebido_centavos sem estimar relógio, o teste lê
// o reviewed_at real das confirmações direto do PostgreSQL descartável da
// execução, com a mesma guarda estrita do projeto Compose siena-e2e-*.
function executarSqlNoPostgresDescartavel(sql: string): string {
  const bruto = process.env.DATABASE_URL;
  if (!bruto) {
    throw new Error('[5.1] DATABASE_URL ausente; rode pelo scripts/testar-e2e.ps1');
  }
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    throw new Error('[5.1] DATABASE_URL inválida');
  }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) || !url.port) {
    throw new Error('[5.1] DATABASE_URL precisa apontar para o PostgreSQL descartável de loopback');
  }
  const usuario = decodeURIComponent(url.username);
  const banco = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/^[A-Za-z0-9_]+$/.test(usuario) || !/^[A-Za-z0-9_]+$/.test(banco)) {
    throw new Error('[5.1] usuário ou banco inesperado em DATABASE_URL');
  }
  const publicacaoEsperada = `127.0.0.1:${url.port}->5432/tcp`;
  const listagem = spawnSync(
    'docker',
    [
      'ps',
      '--filter',
      'label=com.docker.compose.service=postgres',
      '--filter',
      'label=com.docker.compose.project',
      '--format',
      '{{.ID}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}\t{{.Ports}}',
    ],
    { encoding: 'utf8', timeout: 30_000, windowsHide: true },
  );
  if (listagem.error || listagem.status !== 0) {
    throw new Error(
      `[5.1] falha ao inspecionar contêineres (${listagem.error?.message ?? listagem.stderr})`,
    );
  }
  const candidatos: string[] = [];
  for (const linha of listagem.stdout.split(/\r?\n/)) {
    if (linha.trim() === '') continue;
    const campos = linha.split('\t').map((campo) => campo.trim());
    if (campos.length !== 4) {
      throw new Error('[5.1] saída inesperada ao inspecionar contêineres do Docker');
    }
    const [id, projeto, servico, portas] = campos;
    if (servico !== 'postgres' || !PROJETO_COMPOSE_DESCARTÁVEL.test(projeto)) continue;
    if (!portas.split(',').map((item) => item.trim()).includes(publicacaoEsperada)) continue;
    if (!/^[0-9a-f]+$/i.test(id)) {
      throw new Error('[5.1] contêiner PostgreSQL descartável com ID inválido');
    }
    candidatos.push(id);
  }
  if (candidatos.length !== 1) {
    throw new Error(
      `[5.1] esperado um PostgreSQL descartável em ${publicacaoEsperada}, achados ${candidatos.length}`,
    );
  }
  const resultado = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      candidatos[0],
      'psql',
      '-X',
      '-q',
      '-At',
      '-U',
      usuario,
      '-d',
      banco,
      '--no-password',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { encoding: 'utf8', input: sql, timeout: 30_000, windowsHide: true },
  );
  if (resultado.error || resultado.status !== 0) {
    const detalhe = (resultado.stderr || resultado.stdout || resultado.error?.message || '').trim();
    throw new Error(`[5.1] psql falhou (${String(resultado.status)}): ${detalhe}`);
  }
  return resultado.stdout ?? '';
}

// Mês civil corrente pelo relógio do banco e, direto do PostgreSQL
// descartável, todas as cobranças pagas da categoria com revisão confirmada
// (meses civis de America/Sao_Paulo do reviewed_at real). O recebido esperado
// é calculado só com esses dados, sem depender da listagem da API.
function lerRecebidoDaCategoriaNoBanco(categoria: string): {
  anoMesCorrente: string;
  pagasConfirmadas: Array<{ id: string; valorCentavos: number; mesesConfirmados: string[] }>;
} {
  if (!/^[a-z0-9_]+$/.test(categoria)) {
    throw new Error(`[5.1] categoria inválida para consulta de recebido: ${categoria}`);
  }
  const sql = `
SELECT 'M|' || to_char(now() AT TIME ZONE '${FUSO_DE_NEGOCIO}', 'YYYY-MM')
UNION ALL
SELECT 'P|' || c.id::text || '|' || c.amount_cents::text || '|' || COALESCE((
  SELECT string_agg(DISTINCT to_char(r.reviewed_at AT TIME ZONE '${FUSO_DE_NEGOCIO}', 'YYYY-MM'), ',')
  FROM charge_receipts r
  WHERE r.charge_id = c.id
    AND r.review_outcome = 'confirmed'
), '')
FROM charges c
WHERE c.category_id = '${categoria}'
  AND c.status = 'paid'
ORDER BY 1;`;
  let anoMesCorrente: string | null = null;
  const pagasConfirmadas: Array<{
    id: string;
    valorCentavos: number;
    mesesConfirmados: string[];
  }> = [];
  for (const linha of executarSqlNoPostgresDescartavel(sql).split(/\r?\n/)) {
    if (linha === '') continue;
    const partes = linha.split('|');
    if (partes[0] === 'M' && partes.length === 2) {
      anoMesCorrente = partes[1];
      continue;
    }
    if (partes[0] === 'P' && partes.length === 4) {
      const [, cobrancaId, valor, meses] = partes;
      const valorCentavos = Number(valor);
      if (!/^\d+$/.test(valor) || !Number.isSafeInteger(valorCentavos)) {
        throw new Error(`[5.1] valor inesperado na consulta de recebido: ${valor}`);
      }
      pagasConfirmadas.push({
        id: cobrancaId,
        valorCentavos,
        mesesConfirmados: meses === '' ? [] : meses.split(',').sort(),
      });
      continue;
    }
    throw new Error(`[5.1] linha inesperada na consulta de recebido: ${linha}`);
  }
  if (anoMesCorrente === null) {
    throw new Error('[5.1] consulta de recebido não retornou o mês corrente do banco');
  }
  return { anoMesCorrente, pagasConfirmadas };
}

function resumoDaMassa(categoria: string): {
  emAbertoCentavos: number;
  pendentesRevisao: number;
} {
  let emAbertoCentavos = 0;
  let pendentesRevisao = 0;
  for (const cobranca of COBRANCAS) {
    const conta = CONTAS[cobranca.atletaChave];
    if (conta.categoria !== categoria) {
      continue;
    }
    if (cobranca.status === 'open' || cobranca.status === 'overdue') {
      emAbertoCentavos += Number(cobranca.valorCentavos);
    }
    if (cobranca.status === 'receipt_under_review') {
      pendentesRevisao += 1;
    }
  }
  return { emAbertoCentavos, pendentesRevisao };
}

// Soma exatamente as cobranças pagas da categoria cujo envio confirmado tem
// reviewed_at no mesmo mês civil corrente de America/Sao_Paulo do relógio do
// banco — cobrindo a massa e qualquer cobrança sintética de execuções anteriores.
function recebidoEsperadoNoMes(
  recebido: ReturnType<typeof lerRecebidoDaCategoriaNoBanco>,
): number {
  return recebido.pagasConfirmadas
    .filter((paga) => paga.mesesConfirmados.includes(recebido.anoMesCorrente))
    .reduce((total, paga) => total + paga.valorCentavos, 0);
}

// Toda cobrança paga confirmada no mês corrente precisa aparecer na listagem
// administrativa com o mesmo status e valor; omitir uma da lista não pode
// passar despercebido só porque o resumo também a omitiu.
function conferirPagasConfirmadasNaListagem(
  cobrancasApi: CobrancaAdministrativaDaApi[],
  recebido: ReturnType<typeof lerRecebidoDaCategoriaNoBanco>,
): void {
  const porId = new Map(cobrancasApi.map((item) => [item.id, item]));
  for (const paga of recebido.pagasConfirmadas.filter((item) =>
    item.mesesConfirmados.includes(recebido.anoMesCorrente),
  )) {
    const item = porId.get(paga.id);
    expect(
      item,
      `cobrança paga ${paga.id} confirmada em ${recebido.anoMesCorrente} ausente da listagem administrativa`,
    ).toBeTruthy();
    expect(item!.status, `status da cobrança paga ${paga.id} na listagem`).toBe('paid');
    expect(Number(item!.valor_centavos), `valor da cobrança paga ${paga.id} na listagem`).toBe(
      paga.valorCentavos,
    );
  }
}

// Lê o mês/valores no banco ANTES da API e confere o mês DEPOIS; se a virada
// de mês acontecer no meio, descarta a resposta e refaz a leitura da API uma
// única vez para o mês corrente, comparando com o banco desse mesmo mês.
async function listarCobrancasAdministrativasNoMesDoBanco(
  pagina: Page,
  categoria: string,
): Promise<{
  recebido: ReturnType<typeof lerRecebidoDaCategoriaNoBanco>;
  lista: ListaAdministrativaDaApi;
}> {
  for (let tentativa = 0; tentativa < 2; tentativa += 1) {
    const antes = lerRecebidoDaCategoriaNoBanco(categoria);
    const lista = await listarCobrancasAdministrativas(pagina, categoria);
    const depois = lerRecebidoDaCategoriaNoBanco(categoria);
    if (antes.anoMesCorrente === depois.anoMesCorrente) {
      return { recebido: antes, lista };
    }
  }
  throw new Error(
    `[5.1] o mês civil de ${FUSO_DE_NEGOCIO} mudou nas duas tentativas de leitura de ${categoria}; refaça a execução`,
  );
}

type AvisoDaCaixa = {
  id: string;
  type: string;
  title: string;
  body: string;
  destination: string | null;
  read_at: string | null;
};

type CaixaDaApi = {
  notifications: AvisoDaCaixa[];
  unread_count: number;
};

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
  // B07 pós-Stitch usa CampoDataBR: o atleta/admin digita dd/mm/aaaa.
  await paginaAdmin.getByLabel('Vencimento').fill(formatarDataBR(vencimento));
  await expect(paginaAdmin.getByLabel('Vencimento')).toHaveValue(formatarDataBR(vencimento));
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

  test('Resumo em aberto e chave PIX em A11', async ({ abrirPaginaDe }) => {
    const titular = await abrirPaginaDe('mascCompTitular');
    const cobrancas = await listarCobrancasDoAtleta(titular.pagina);
    const emAberto = cobrancas.filter(
      (item) => item.status === 'open' || item.status === 'overdue',
    );
    const totalEmAberto = emAberto.reduce(
      (total, item) => total + Number(item.valor_centavos),
      0,
    );
    const vencidas = emAberto.filter((item) => item.status === 'overdue').length;
    expect(totalEmAberto).toBe(15000);
    expect(emAberto).toHaveLength(1);
    const pix = await lerPix(titular.pagina);

    await titular.pagina.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (texto: string) => {
            (window as Window & { __chavePixCopiada?: string }).__chavePixCopiada = texto;
          },
        },
      });
    });
    await titular.pagina.goto('/cobrancas');
    await expect(titular.pagina.getByRole('heading', { name: 'Cobranças' })).toBeVisible();
    const escudo = titular.pagina.getByRole('link', { name: 'Abrir O Clube' });
    await expect(escudo).toBeVisible();
    await expect(escudo.locator('img')).toBeVisible();

    const resumo = titular.pagina.locator('section').filter({ hasText: 'Total em aberto' });
    await expect(resumo).toContainText('Total em aberto');
    await expect(resumo).toContainText(formatarReais(totalEmAberto));
    const legendaEmAberto = [
      `${emAberto.length} ${emAberto.length === 1 ? 'cobrança' : 'cobranças'}`,
      vencidas > 0 ? `${vencidas} ${vencidas === 1 ? 'vencida' : 'vencidas'}` : null,
    ]
      .filter((parte): parte is string => parte !== null)
      .join(' · ');
    await expect(resumo).toContainText(legendaEmAberto);
    await expect(resumo.getByRole('button', { name: 'Pagar tudo' })).toBeVisible();
    await expect(titular.pagina.getByRole('list', { name: 'Suas cobranças' })).toBeVisible();
    const resumoAntesDaLista = await resumo.evaluate((elemento, alvo) => {
      const lista = document.querySelector(alvo);
      return (
        lista !== null &&
        (elemento.compareDocumentPosition(lista) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      );
    }, 'ul[aria-label="Suas cobranças"]');
    expect(resumoAntesDaLista, 'resumo em aberto antes da lista de cobranças').toBe(true);

    const blocoPix = titular.pagina.locator('section').filter({
      hasText: 'Código PIX do clube',
    });
    await expect(blocoPix).toBeVisible();
    if (pix.codigo_pix === null) {
      await expect(blocoPix).toContainText(
        'Código PIX indisponível: o clube ainda não configurou o PIX.',
      );
      await expect(blocoPix.getByRole('button', { name: 'Copiar código PIX do clube' })).toHaveCount(0);
      return;
    }
    await expect(blocoPix.getByRole('textbox', { name: 'Código PIX do clube' })).toHaveValue(pix.codigo_pix);
    const copiar = blocoPix.getByRole('button', { name: 'Copiar código PIX do clube' });
    await expect(copiar).toBeVisible();
    await expect(copiar.locator('.material-symbols-outlined')).toHaveText('content_copy');
    await copiar.click();
    await expect
      .poll(() =>
        titular.pagina.evaluate(
          () => (window as Window & { __chavePixCopiada?: string }).__chavePixCopiada ?? null,
        ),
      )
      .toBe(pix.codigo_pix);
    await expect(copiar).toContainText('Copiado');
    await expect(copiar.locator('.material-symbols-outlined')).toHaveText('check');
  });

  test('Pagamento PIX em bottom sheet com QR e escudo', async ({ abrirPaginaDe }) => {
    const titular = await abrirPaginaDe('mascCompSegundo');
    const cobranca = COBRANCAS[1];
    const detalhe = await consultarCobrancaDoAtleta(titular.pagina, cobranca.id);
    const pix = await lerPix(titular.pagina);
    expect(detalhe.titulo).toBe(cobranca.titulo);
    expect(detalhe.status).toBe('overdue');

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
    await titular.pagina.goto('/cobrancas');
    await expect(titular.pagina.getByRole('heading', { name: 'Cobranças' })).toBeVisible();
    const gatilho = titular.pagina.locator(`a[href="/cobrancas/${cobranca.id}"]`);
    await expect(gatilho).toHaveCount(1);
    await gatilho.focus();
    await expect(gatilho).toBeFocused();
    await gatilho.press('Enter');

    const folha = titular.pagina.getByRole('dialog', { name: 'Pagar com PIX' });
    await expect(folha).toBeVisible();
    await expect(titular.pagina).toHaveURL(/\/cobrancas$/);
    await expect(titular.pagina.getByRole('heading', { name: 'Cobranças' })).toBeVisible();
    const fechar = folha.getByRole('button', { name: 'Fechar' });
    await expect(fechar).toBeFocused();
    await expect
      .poll(() => titular.pagina.evaluate(() => document.body.style.overflow))
      .toBe('hidden');

    await expect(folha.getByText(cobranca.titulo, { exact: true })).toBeVisible();
    await expect(
      folha.getByText(formatarReais(cobranca.valorCentavos), { exact: true }).first(),
    ).toBeVisible();
    await expect(folha.getByLabel('Arquivo do comprovante')).toBeVisible();
    await expect(folha.getByRole('button', { name: 'Enviar comprovante' })).toBeVisible();

    const codigoPix = pix.codigo_pix;
    if (VARIANTE_SEM_PIX) {
      expect(codigoPix, 'código PIX nulo na variante -SemPix').toBeNull();
      await expect(
        folha.getByText('Código PIX indisponível: o clube ainda não configurou o PIX.'),
      ).toBeVisible();
      await expect(folha.locator('[aria-label="QR Code PIX"]')).toHaveCount(0);
      await expect(folha.getByLabel('Código PIX para cópia manual')).toHaveCount(0);
      await expect(folha.getByRole('button', { name: 'Copiar código PIX' })).toHaveCount(0);
      await expect(folha.getByText('Código PIX copiado', { exact: true })).toHaveCount(0);
    } else {
      expect(codigoPix, 'código PIX configurado na massa para QR, escudo e cópia').not.toBeNull();
      if (codigoPix === null) {
        throw new Error('código PIX ausente na massa para QR, escudo e cópia');
      }
      const qr = folha.locator('[aria-label="QR Code PIX"]');
      await exigirEscudoNoQr(qr);
      const manual = folha.getByLabel('Código PIX para cópia manual');
      await expect(manual).toHaveValue(codigoPix);
      const copiar = folha.getByRole('button', { name: 'Copiar código PIX' });
      await expect(copiar.locator('.material-symbols-outlined')).toHaveText('content_copy');
      await copiar.focus();
      await expect(copiar).toBeFocused();
      await copiar.press('Enter');
      await expect
        .poll(() =>
          titular.pagina.evaluate(
            () => (window as Window & { __pixCopiado?: string }).__pixCopiado ?? null,
          ),
        )
        .toBe(codigoPix);
      const caminhosDoQr = await qr
        .locator('path')
        .evaluateAll((paths) => paths.map((path) => path.getAttribute('d')));
      expect(caminhosDoQr).toEqual(caminhosDoQrDeReferencia(codigoPix));
      await expect(titular.pagina.getByText('Código PIX copiado', { exact: true })).toBeVisible();
      const botaoCopiado = folha.getByRole('button', { name: 'Código PIX copiado!' });
      await expect(botaoCopiado).toBeFocused();
      await expect(botaoCopiado.locator('.material-symbols-outlined')).toHaveText('check');
    }

    const focaveis = folha.locator(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const primeiro = focaveis.first();
    const ultimo = focaveis.last();
    await primeiro.focus();
    await expect(primeiro).toBeFocused();
    await titular.pagina.keyboard.press('Shift+Tab');
    await expect(ultimo).toBeFocused();
    await titular.pagina.keyboard.press('Tab');
    await expect(primeiro).toBeFocused();

    await titular.pagina.keyboard.press('Escape');
    await expect(folha).toHaveCount(0);
    await expect(gatilho).toBeFocused();
    await expect
      .poll(() => titular.pagina.evaluate(() => document.body.style.overflow === 'hidden'))
      .toBe(false);
  });

  test('Resumo mensal no topo de B06', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const pagina = admin.pagina;
    const { recebido: recebidoMasc, lista: masc } =
      await listarCobrancasAdministrativasNoMesDoBanco(pagina, CATEGORIA_DO_FINANCEIRO);
    const nomeMasc = await nomeDaCategoria(pagina, CATEGORIA_DO_FINANCEIRO);
    const massaMasc = resumoDaMassa(CATEGORIA_DO_FINANCEIRO);
    expect(massaMasc).toEqual({
      emAbertoCentavos: 27000,
      pendentesRevisao: 1,
    });
    expect(
      recebidoMasc.pagasConfirmadas.find((paga) => paga.id === COBRANCAS[3].id)
        ?.mesesConfirmados,
      'reviewed_at real da cobrança paga da massa lido do PostgreSQL',
    ).toEqual([expect.stringMatching(/^\d{4}-\d{2}$/)]);
    const recebidoEsperadoMasc = recebidoEsperadoNoMes(recebidoMasc);
    conferirPagasConfirmadasNaListagem(masc.cobrancas, recebidoMasc);
    expect(masc.resumo_mensal.recebido_centavos).toBe(recebidoEsperadoMasc);
    expect(masc.resumo_mensal.em_aberto_centavos).toBe(massaMasc.emAbertoCentavos);
    expect(masc.resumo_mensal.pendentes_revisao_quantidade).toBe(massaMasc.pendentesRevisao);
    expect(
      masc.cobrancas
        .filter((item) => item.status === 'open' || item.status === 'overdue')
        .reduce((total, item) => total + Number(item.valor_centavos), 0),
    ).toBe(masc.resumo_mensal.em_aberto_centavos);
    expect(
      masc.cobrancas.filter((item) => item.status === 'receipt_under_review'),
    ).toHaveLength(masc.resumo_mensal.pendentes_revisao_quantidade);

    const { recebido: recebidoFem, lista: fem } =
      await listarCobrancasAdministrativasNoMesDoBanco(
        pagina,
        CATEGORIA_DE_PUBLICACAO_EM_LOTE,
      );
    const massaFem = resumoDaMassa(CATEGORIA_DE_PUBLICACAO_EM_LOTE);
    expect(massaFem).toEqual({
      emAbertoCentavos: 5000,
      pendentesRevisao: 2,
    });
    const recebidoEsperadoFem = recebidoEsperadoNoMes(recebidoFem);
    conferirPagasConfirmadasNaListagem(fem.cobrancas, recebidoFem);
    expect(fem.resumo_mensal).toEqual({
      recebido_centavos: recebidoEsperadoFem,
      em_aberto_centavos: massaFem.emAbertoCentavos,
      pendentes_revisao_quantidade: massaFem.pendentesRevisao,
    });

    await pagina.goto('/admin/financeiro');
    await expect(pagina.getByRole('heading', { name: 'Financeiro' })).toBeVisible();
    await selecionarCategoria(pagina, CATEGORIA_DO_FINANCEIRO);
    const resumo = pagina.getByRole('region', { name: 'Resumo mensal' });
    await expect(resumo).toBeVisible();
    await expect(resumo).toContainText(`${nomeMasc} · Resumo do mês`);
    await expect(resumo).toContainText('Recebido');
    await expect(resumo).toContainText(formatarReais(recebidoEsperadoMasc));
    await expect(resumo).toContainText('Em aberto');
    await expect(resumo).toContainText(formatarReais(massaMasc.emAbertoCentavos));
    const pendentesMasc = resumo
      .getByText('Pendentes de revisão', { exact: true })
      .locator('xpath=following-sibling::span');
    await expect(pendentesMasc).toHaveText(String(massaMasc.pendentesRevisao));

    const pix = pagina.getByLabel('PIX copia e cola');
    await expect(pix).toBeVisible();
    const caixaResumo = await resumo.boundingBox();
    const caixaPix = await pix.boundingBox();
    expect(caixaResumo, 'caixa do resumo mensal').not.toBeNull();
    expect(caixaPix, 'caixa do campo PIX').not.toBeNull();
    expect(
      caixaResumo!.y,
      'resumo mensal acima da configuração do PIX',
    ).toBeLessThan(caixaPix!.y);
    const resumoAntesDoPix = await resumo.evaluate((elemento, alvo) => {
      const campo = document.querySelector(alvo);
      return (
        campo !== null &&
        (elemento.compareDocumentPosition(campo) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      );
    }, '#codigo-pix-do-clube');
    expect(resumoAntesDoPix, 'resumo mensal antes do bloco de PIX no DOM').toBe(true);

    const nomeFem = await nomeDaCategoria(pagina, CATEGORIA_DE_PUBLICACAO_EM_LOTE);
    await selecionarCategoria(pagina, CATEGORIA_DE_PUBLICACAO_EM_LOTE);
    await expect(resumo).toContainText(`${nomeFem} · Resumo do mês`);
    await expect(resumo).toContainText(formatarReais(recebidoEsperadoFem));
    await expect(resumo).toContainText(formatarReais(massaFem.emAbertoCentavos));
    const pendentesFem = resumo
      .getByText('Pendentes de revisão', { exact: true })
      .locator('xpath=following-sibling::span');
    await expect(pendentesFem).toHaveText(String(massaFem.pendentesRevisao));
    await expect(resumo).not.toContainText(formatarReais(massaMasc.emAbertoCentavos));
  });

  test('Repetição e prévia visíveis em B07', async ({ abrirPaginaDe }) => {
    const admin = await abrirPaginaDe('adminPrincipal');
    const pagina = admin.pagina;
    const atleta = await abrirPaginaDe('mascBaseSegundo');
    const titulo = tituloUnico('previa-b07');
    const vencimentoIso = '2030-12-10';
    const vencimentoBr = formatarDataBR(vencimentoIso);
    const cobrancasCriadas = new Set<string>();
    const antesAvisos = await pedirJson<CaixaDaApi>(
      atleta.pagina,
      'GET',
      '/api/notificacoes?limit=20',
    );
    expect(antesAvisos.status, 'GET /api/notificacoes').toBe(200);

    try {
      await pagina.goto('/admin/financeiro/nova-cobranca');
      await expect(pagina.getByRole('heading', { name: 'Nova cobrança' })).toBeVisible();
      await selecionarCategoria(pagina, CATEGORIA_DE_PUBLICACAO);

      const repetir = pagina.getByLabel('Repetir');
      await expect(repetir).toBeVisible();
      await expect(repetir).toHaveValue('unica');
      await expect(repetir.locator('option')).toHaveText(['Não repetir', 'Todo mês']);

      const previa = pagina.getByRole('region', { name: 'Prévia no app do atleta' });
      await expect(previa).toBeVisible();
      await expect(previa).toContainText('Nova cobrança');
      await expect(previa).toContainText('Vence em —');
      await expect(previa).toContainText('PIX');
      await expect(previa).toContainText('R$ 0,00');

      await repetir.selectOption('mensal');
      const avisoNoControle =
        'A recorrência automática ainda não está ativa: este envio publica apenas a cobrança do vencimento informado.';
      const avisoNaPrevia =
        'Repetição mensal selecionada: a recorrência automática ainda não está ativa e este envio publica apenas a cobrança do vencimento informado.';
      await expect(pagina.getByText(avisoNoControle, { exact: true })).toBeVisible();
      await expect(previa.getByText(avisoNaPrevia, { exact: true })).toBeVisible();

      const vencimento = pagina.getByLabel('Vencimento');
      await expect(vencimento).toHaveAttribute('placeholder', 'dd/mm/aaaa');
      await vencimento.fill(vencimentoBr);
      await expect(vencimento).toHaveValue(vencimentoBr);
      await expect(previa).toContainText(`Vence em ${vencimentoBr} · PIX`);

      await pagina.getByLabel('Título da cobrança').fill(titulo);
      await pagina.getByLabel('Valor por atleta').fill('90,00');
      await expect(previa).toContainText(titulo);
      await expect(previa).toContainText('R$ 90,00');
      await expect(previa).toContainText(`Vence em ${vencimentoBr} · PIX`);

      await pagina.getByRole('radio', { name: 'Selecionar atletas' }).check();
      const destinatarios = await lerDestinatarios(pagina, CATEGORIA_DE_PUBLICACAO);
      const selecionado = destinatarios.find((item) => item.id === CONTAS.mascBaseSegundo.id);
      expect(selecionado, 'mascBaseSegundo entre os destinatários').toBeTruthy();
      await pagina.getByRole('checkbox', { name: selecionado!.nome }).check();
      await expect(previa).toContainText(`1 atleta selecionado · ${selecionado!.nome}`);
      await expect(previa).toContainText(vencimentoBr);

      const requisicao = pagina.waitForRequest((pedido) => {
        const url = new URL(pedido.url());
        return url.pathname === '/api/admin/cobrancas' && pedido.method() === 'POST';
      });
      const respostaCriacao = pagina.waitForResponse((resposta) => {
        const url = new URL(resposta.url());
        return url.pathname === '/api/admin/cobrancas' && resposta.request().method() === 'POST';
      });
      await pagina
        .getByRole('button', { name: 'Lançar para 1 atleta selecionado' })
        .click();
      const resposta = await respostaCriacao;
      const corpoResposta = (await resposta.json().catch(() => null)) as
        | { cobrancas?: Array<{ id?: unknown }> }
        | null;
      for (const item of corpoResposta?.cobrancas ?? []) {
        if (typeof item?.id === 'string' && item.id !== '') {
          cobrancasCriadas.add(item.id);
        }
      }
      expect(resposta.status(), 'POST /api/admin/cobrancas').toBe(201);
      expect(
        cobrancasCriadas.size,
        'IDs das cobranças criadas registrados para limpeza',
      ).toBeGreaterThan(0);
      const corpo = (await requisicao).postDataJSON() as Record<string, unknown>;
      expect(corpo).toEqual({
        categoria: CATEGORIA_DE_PUBLICACAO,
        titulo,
        valor_centavos: 9000,
        vencimento: vencimentoIso,
        atleta_ids: [CONTAS.mascBaseSegundo.id],
      });
      await pagina.waitForURL('**/admin/financeiro');
      await expect(
        pagina.getByText('Cobrança publicada para 1 atleta', { exact: true }),
      ).toBeVisible();

      const criadas = (await listarCobrancasDoAtleta(atleta.pagina)).filter(
        (item) => item.titulo === titulo,
      );
      for (const item of criadas) {
        cobrancasCriadas.add(item.id);
      }
      expect(criadas).toHaveLength(1);
      const criada = criadas[0];
      expect(criada).toMatchObject({
        categoria: CATEGORIA_DE_PUBLICACAO,
        valor_centavos: '9000',
        vencimento: vencimentoIso,
        status: 'open',
      });

      await atleta.pagina.goto('/cobrancas');
      const resumo = atleta.pagina.locator('section').filter({ hasText: 'Total em aberto' });
      await expect(resumo).toContainText(formatarReais(9000));
      const link = atleta.pagina.locator(`a[href="/cobrancas/${criada.id}"]`);
      await expect(link).toContainText(formatarReais(9000));
      await expect(link).toContainText(`Vence em ${vencimentoBr}`);
      await expect(link).toContainText('Em aberto');

      await atleta.pagina.goto('/inicio');
      const card = atleta.pagina.locator('[data-card="cobrancas"]');
      await expect(card).toContainText('1 cobrança em aberto');
      await expect(card).toContainText(formatarReais(9000));

      const depoisAvisos = await pedirJson<CaixaDaApi>(
        atleta.pagina,
        'GET',
        '/api/notificacoes?limit=20',
      );
      expect(depoisAvisos.status, 'GET /api/notificacoes').toBe(200);
      const idsAnteriores = new Set(antesAvisos.corpo.notifications.map((item) => item.id));
      const novos = depoisAvisos.corpo.notifications.filter(
        (item) => !idsAnteriores.has(item.id),
      );
      expect(novos).toHaveLength(1);
      const aviso = novos[0];
      expect(aviso).toMatchObject({
        type: 'charge_created',
        title: 'Nova cobrança',
        body: 'Você tem uma nova cobrança. Toque para ver os detalhes.',
        destination: '/cobrancas',
        read_at: null,
      });
      expect(depoisAvisos.corpo.unread_count).toBe(antesAvisos.corpo.unread_count + 1);

      await atleta.pagina.goto('/notificacoes');
      await expect(atleta.pagina.getByRole('heading', { name: 'Notificações' })).toBeVisible();
      const linha = atleta.pagina.locator(`[data-aviso="${aviso.id}"]`);
      await expect(linha).toBeVisible();
      await expect(linha).toContainText('Nova cobrança');
      await expect(linha.getByRole('link')).toHaveAttribute('href', '/cobrancas');
    } finally {
      try {
        // Consulta sempre, mesmo com IDs já registrados: falha depois da
        // criação no servidor mas antes de popular o Set, ou cobrança extra
        // aberta com o título único, precisa ser coletada para limpeza.
        const existentes = await listarCobrancasDoAtleta(atleta.pagina);
        for (const cobranca of existentes) {
          if (
            cobranca.titulo === titulo &&
            cobranca.status !== 'cancelled' &&
            cobranca.status !== 'paid'
          ) {
            cobrancasCriadas.add(cobranca.id);
          }
        }
      } catch (erro) {
        console.warn(`[5.1] coleta de cobranças de B07 pelo título não concluiu: ${String(erro)}`);
      }
      const limpezas: Array<{ id: string; status: number }> = [];
      for (const cobrancaId of cobrancasCriadas) {
        const cancelamento = await cancelarCobrancaApi(
          admin.pagina,
          cobrancaId,
          'Limpeza 5.1',
        );
        limpezas.push({ id: cobrancaId, status: cancelamento.status });
      }
      for (const limpeza of limpezas) {
        expect(
          limpeza.status,
          `limpeza da cobrança publicada em B07 (${limpeza.id})`,
        ).toBe(200);
      }
    }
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
    await expect(titular.pagina.getByRole('heading', { name: 'Pagar com PIX' })).toBeVisible();
    await expect(titular.pagina.getByRole('dialog')).toHaveCount(0);
    await expect(titular.pagina.getByText(cobranca.titulo, { exact: true }).first()).toBeVisible();
    await expect(titular.pagina.getByText(formatarReais(cobranca.valorCentavos), { exact: true }).first()).toBeVisible();

    if (pix.codigo_pix === null) {
      await expect(
        titular.pagina.getByText('Código PIX indisponível: o clube ainda não configurou o PIX.'),
      ).toBeVisible();
      await expect(titular.pagina.locator('[aria-label="QR Code PIX"]')).toHaveCount(0);
      await expect(titular.pagina.getByRole('button', { name: 'Copiar código PIX' })).toHaveCount(0);
      return;
    }

    const botao = titular.pagina.getByRole('button', { name: 'Copiar código PIX' });
    const qr = titular.pagina.locator('[aria-label="QR Code PIX"]');
    await expect(botao).toBeVisible();
    await exigirEscudoNoQr(qr);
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
