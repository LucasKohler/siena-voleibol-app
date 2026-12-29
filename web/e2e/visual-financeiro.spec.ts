// Casos visuais do módulo Financeiro (lote 5.3): A11, A12, B06 e B07 nascem
// aqui, com roteiro próprio e máscaras medidas na execução, sem alterar os
// pilotos de visual/casos.ts ou os casos de outros módulos.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

import {
  lerPainelApi,
  linhaDoPainel,
  type LinhaDoPainelApi,
} from './fixtures/cadastros';
import { COBRANCAS, CONTAS } from './fixtures/dados';
import {
  CATEGORIA_DO_FINANCEIRO,
  formatarReais,
  lerDestinatarios,
  lerPix,
  listarCobrancasAdministrativas,
  listarCobrancasDoAtleta,
  listarFilaDaCategoria,
  selecionarCategoria,
  type PixDaApi,
} from './fixtures/financeiro';
import { baseUrlDaExecucao } from './fixtures/papeis';
import {
  entrarComConta,
  esperarEstavel,
  lerRevisaoGit,
  medirSeVisivel,
  medirTodosSeVisiveis,
  sha256,
} from './visual/capturar';
import {
  DIR_BASELINES,
  INSTANTE_VISUAL_FIXO,
  LARGURA_VISUAL,
  RAIZ_REPO,
  ALTURA_VISUAL,
  type CasoVisual,
  type MascaraRetangulo,
} from './visual/casos';
import { executarCasoVisual } from './visual/executar';

const CASO_A11: CasoVisual = {
  id: 'a11-cobrancas',
  tela: 'A11',
  estado:
    'lista do titular de masc_comp com resumo em aberto, chave PIX copiável, cobrança em aberto e comprovante em análise',
  exportacao: 'screens/a11-cobrancas/Cobrancas.html',
  rotaApp: '/cobrancas',
  mascarasPlanejadas: ['linhas de vencimento relativas ao instante da seed'],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A12: CasoVisual = {
  id: 'a12-cobrancas-pix',
  tela: 'A12',
  estado:
    'cobrança atrasada em bottom sheet sobre a lista, com QR e escudo, código PIX copiado e toast',
  exportacao: 'screens/a12-cobrancas-pix/CobrancasPix.html',
  rotaApp: '/cobrancas',
  mascarasPlanejadas: [
    'fundo da lista e da barra do app atrás do bottom sheet (conteúdo mutável de outros casos)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A12_SEM_CODIGO: CasoVisual = {
  id: 'a12-cobrancas-pix-sem-codigo',
  tela: 'A12',
  estado: 'cobrança em aberto com código PIX nulo devolvido pela API (sem QR nem cópia)',
  exportacao: 'screens/a12-cobrancas-pix/CobrancasPix.html',
  rotaApp: `/cobrancas/${COBRANCAS[0].id}`,
  mascarasPlanejadas: ['linha de vencimento relativa ao instante da seed'],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B06: CasoVisual = {
  id: 'b06-admin-financeiro',
  tela: 'B06',
  estado:
    'resumo mensal no topo de masc_comp, fila de revisão com comprovante em análise e PIX do clube',
  exportacao: 'screens/b06-admin-financeiro/AdminFinanceiro.html',
  rotaApp: '/admin/financeiro',
  mascarasPlanejadas: [
    'valor recebido do resumo mensal relativo às confirmações de outros casos',
    'atualização do PIX relativa ao instante da seed',
    'datas de vencimento e envio dos comprovantes relativas à seed',
    'contagens de atletas e badges de pendências do seletor de categoria (dados mutáveis por contas descartáveis)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B07: CasoVisual = {
  id: 'b07-admin-cobranca',
  tela: 'B07',
  estado:
    'nova cobrança para toda a categoria masc_comp com repetição mensal, valor, vencimento BR e prévia preenchidos',
  exportacao: 'screens/b07-admin-cobranca/AdminCobranca.html',
  rotaApp: '/admin/financeiro/nova-cobranca',
  mascarasPlanejadas: [
    'contagens de atletas e badges de pendências do seletor de categoria (dados mutáveis por contas descartáveis)',
    'contagem de atletas ativos da categoria selecionada (dados mutáveis por contas descartáveis)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

async function prepararPagina(
  pagina: Page,
  chaveDaConta: string,
  rota: string,
): Promise<void> {
  await entrarComConta(pagina, chaveDaConta);
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(rota);
}

function retanguloDaCaixa(
  caixa: { x: number; y: number; width: number; height: number },
  rotulo: string,
  expandirX = 4,
  expandirY = 4,
): MascaraRetangulo | null {
  const x = Math.max(0, Math.floor(caixa.x - expandirX));
  const y = Math.max(0, Math.floor(caixa.y - expandirY));
  const direita = Math.min(LARGURA_VISUAL, Math.ceil(caixa.x + caixa.width + expandirX));
  const baixo = Math.min(ALTURA_VISUAL, Math.ceil(caixa.y + caixa.height + expandirY));
  const width = Math.max(0, direita - x);
  const height = Math.max(0, baixo - y);
  if (width === 0 || height === 0) {
    return null;
  }
  return { rotulo, x, y, width, height };
}

/** Contagens e badges do seletor compartilhado: mudam com contas descartáveis. */
async function mascarasDoSeletor(pagina: Page): Promise<MascaraRetangulo[]> {
  const botoes = pagina.locator('[role="group"][aria-label="Categorias"] button');
  const total = await botoes.count();
  const mascaras: MascaraRetangulo[] = [];
  for (let indice = 0; indice < total; indice += 1) {
    const botao = botoes.nth(indice);
    const nome = (await botao.getAttribute('aria-label')) ?? `categoria ${indice + 1}`;
    const caixaBotao = await botao.boundingBox().catch(() => null);
    if (caixaBotao === null) {
      continue;
    }
    const contagem = botao.locator('span').nth(1);
    const caixaContagem = await contagem.boundingBox().catch(() => null);
    if (caixaContagem !== null) {
      const mascara = retanguloDaCaixa(
        {
          x: caixaBotao.x,
          y: caixaContagem.y,
          width: caixaBotao.width,
          height: caixaContagem.height,
        },
        `contagem de atletas do seletor (${nome})`,
        0,
        3,
      );
      if (mascara !== null) {
        mascaras.push(mascara);
      }
    }
    const badge = botao.locator('span[aria-label]');
    if ((await badge.count()) > 0) {
      const caixaBadge = await badge.first().boundingBox().catch(() => null);
      if (caixaBadge !== null) {
        const x = Math.max(0, Math.floor(caixaBadge.x - 40));
        const direita = Math.min(
          LARGURA_VISUAL,
          Math.ceil(caixaBadge.x + caixaBadge.width + 4),
        );
        const y = Math.max(0, Math.floor(caixaBadge.y - 4));
        const baixo = Math.min(
          ALTURA_VISUAL,
          Math.ceil(caixaBadge.y + caixaBadge.height + 4),
        );
        if (direita > x && baixo > y) {
          mascaras.push({
            rotulo: `badge de pendências do seletor (${nome})`,
            x,
            y,
            width: direita - x,
            height: baixo - y,
          });
        }
      }
    }
  }
  return mascaras;
}

function rotuloDePendencias(quantidade: number): string {
  return quantidade === 1 ? '1 pendência' : `${quantidade} pendências`;
}

async function conferirSeletorComPainel(
  pagina: Page,
  linhas: readonly LinhaDoPainelApi[],
): Promise<void> {
  const grupo = pagina.getByRole('group', { name: 'Categorias' });
  await expect(grupo).toBeVisible();
  for (const linha of linhas) {
    const botao = grupo.getByRole('button', { name: linha.nome, exact: true });
    await expect(botao, `categoria ${linha.id} no seletor`).toBeVisible();
    const atletas = linha.atletasAtivos === 1 ? '1 atleta' : `${linha.atletasAtivos} atletas`;
    await expect(botao).toContainText(atletas);
    if (linha.pendingTotal > 0) {
      const badge = botao.getByLabel(rotuloDePendencias(linha.pendingTotal));
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText(String(linha.pendingTotal));
    } else {
      await expect(botao.locator('span[aria-label]')).toHaveCount(0);
    }
  }
}

const PROJETO_COMPOSE_DESCARTÁVEL = /^siena-e2e-\d+-[0-9a-f]{8}$/;

function executarDocker(args: string[], entrada?: string): string {
  const resultado = spawnSync('docker', args, {
    encoding: 'utf8',
    input: entrada,
    timeout: 30_000,
    windowsHide: true,
  });
  if (resultado.error) {
    throw new Error(`[5.3 PIX] falha ao chamar docker (${resultado.error.message})`);
  }
  if (resultado.status !== 0) {
    const detalhe = (resultado.stderr ?? resultado.stdout ?? '').trim();
    throw new Error(
      `[5.3 PIX] docker ${args[0] ?? ''} saiu com código ${String(resultado.status)}: ${detalhe}`,
    );
  }
  return resultado.stdout ?? '';
}

function bancoDaExecucao(): { porta: string; usuario: string; banco: string } {
  const bruto = process.env.DATABASE_URL;
  if (!bruto) {
    throw new Error('[5.3 PIX] DATABASE_URL ausente; rode pelo scripts/testar-e2e.ps1');
  }
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    throw new Error('[5.3 PIX] DATABASE_URL inválida');
  }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) || !url.port) {
    throw new Error('[5.3 PIX] DATABASE_URL precisa apontar para o PostgreSQL de loopback da execução');
  }
  const usuario = decodeURIComponent(url.username);
  const banco = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/^[A-Za-z0-9_]+$/.test(usuario) || !/^[A-Za-z0-9_]+$/.test(banco)) {
    throw new Error('[5.3 PIX] usuário ou banco inesperado em DATABASE_URL');
  }
  return { porta: url.port, usuario, banco };
}

function containerDoPostgres(porta: string): string {
  const publicacaoEsperada = `127.0.0.1:${porta}->5432/tcp`;
  const saida = executarDocker([
    'ps',
    '--filter',
    'label=com.docker.compose.service=postgres',
    '--filter',
    'label=com.docker.compose.project',
    '--format',
    '{{.ID}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}\t{{.Ports}}',
  ]);
  const candidatos: string[] = [];
  for (const linha of saida.split(/\r?\n/)) {
    if (linha.trim() === '') continue;
    const campos = linha.split('\t');
    if (campos.length !== 4) {
      throw new Error('[5.3 PIX] saída inesperada ao inspecionar contêineres do Docker');
    }
    const [brutoId, brutoProjeto, brutoServico, brutoPortas] = campos;
    const id = brutoId.trim();
    const projeto = brutoProjeto.trim();
    const servico = brutoServico.trim();
    if (servico !== 'postgres' || !PROJETO_COMPOSE_DESCARTÁVEL.test(projeto)) {
      continue;
    }
    const publicacoes = brutoPortas.split(',').map((item) => item.trim());
    if (!publicacoes.includes(publicacaoEsperada)) {
      continue;
    }
    if (!/^[0-9a-f]+$/i.test(id)) {
      throw new Error('[5.3 PIX] contêiner PostgreSQL descartável com ID inválido');
    }
    candidatos.push(id);
  }
  if (candidatos.length !== 1) {
    const motivo =
      candidatos.length === 0
        ? `nenhum contêiner PostgreSQL do projeto descartável siena-e2e publica exatamente ${publicacaoEsperada}`
        : `mais de um contêiner PostgreSQL do projeto descartável siena-e2e publica exatamente ${publicacaoEsperada} (${candidatos.length} candidatos)`;
    throw new Error(`[5.3 PIX] ${motivo}; recusando executar psql`);
  }
  return candidatos[0];
}

function textoBase64Sql(valor: string): string {
  const base64 = Buffer.from(valor, 'utf8').toString('base64');
  if (!/^[A-Za-z0-9+/=]+$/.test(base64)) {
    throw new Error('[5.3 PIX] codificação inesperada do texto SQL');
  }
  return `convert_from(decode('${base64}', 'base64'), 'UTF8')`;
}

function executarSqlNoPostgres(container: string, usuario: string, banco: string, sql: string): void {
  executarDocker(
    [
      'exec',
      '-i',
      container,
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
    sql,
  );
}

function validarRestauracaoDoPix(original: PixDaApi): string {
  if (original.codigo_pix === null) {
    throw new Error('[5.3 PIX] restauração chamada sem código PIX original');
  }
  const codigo = textoBase64Sql(original.codigo_pix);
  const por =
    original.atualizado_por === null
      ? 'NULL'
      : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            original.atualizado_por,
          )
        ? `'${original.atualizado_por}'::uuid`
        : null;
  if (por === null) {
    throw new Error('[5.3 PIX] atualizado_por original com formato inesperado');
  }
  const em =
    original.atualizado_em === null
      ? 'NULL'
      : Number.isFinite(Date.parse(original.atualizado_em))
        ? `${textoBase64Sql(original.atualizado_em)}::timestamptz`
        : null;
  if (em === null) {
    throw new Error('[5.3 PIX] atualizado_em original com formato inesperado');
  }
  return `
BEGIN;
UPDATE club_settings
SET pix_copy_paste = ${codigo},
    updated_by = ${por},
    updated_at = ${em}
WHERE id = 1;
COMMIT;
`;
}

/**
 * Na stack normal, retira o PIX real pelo banco descartável e devolve a ação
 * que restaura exatamente código, autor e instante. Na variante -SemPix o
 * endpoint já devolve nulo e nenhuma escrita é feita.
 */
async function prepararPixSemCodigoRestauravel(paginaAdmin: Page): Promise<() => Promise<void>> {
  const original = await lerPix(paginaAdmin, 'admin');
  if (original.codigo_pix === null) {
    expect(original.atualizado_por, 'PIX nulo da variante -SemPix sem autor').toBeNull();
    expect(original.atualizado_em, 'PIX nulo da variante -SemPix sem instante').toBeNull();
    return async () => undefined;
  }
  const sqlRestauracao = validarRestauracaoDoPix(original);
  const { porta, usuario, banco } = bancoDaExecucao();
  const container = containerDoPostgres(porta);
  executarSqlNoPostgres(
    container,
    usuario,
    banco,
    `
BEGIN;
UPDATE club_settings
SET pix_copy_paste = NULL,
    updated_by = NULL,
    updated_at = NULL
WHERE id = 1;
COMMIT;
`,
  );
  let restaurado = false;
  return async () => {
    if (restaurado) return;
    restaurado = true;
    executarSqlNoPostgres(container, usuario, banco, sqlRestauracao);
    const relido = await lerPix(paginaAdmin, 'admin');
    expect(relido.codigo_pix, 'PIX original restaurado').toBe(original.codigo_pix);
    expect(relido.atualizado_por, 'autor original do PIX restaurado').toBe(
      original.atualizado_por,
    );
    if (original.atualizado_em === null) {
      expect(relido.atualizado_em).toBeNull();
    } else {
      expect(Date.parse(relido.atualizado_em ?? ''), 'instante original do PIX restaurado').toBe(
        Date.parse(original.atualizado_em),
      );
    }
  };
}

function retanguloNoViewport(
  rotulo: string,
  x: number,
  y: number,
  width: number,
  height: number,
): MascaraRetangulo | null {
  const esquerda = Math.max(0, Math.floor(x));
  const topo = Math.max(0, Math.floor(y));
  const direita = Math.min(LARGURA_VISUAL, Math.ceil(x + width));
  const baixo = Math.min(ALTURA_VISUAL, Math.ceil(y + height));
  if (direita <= esquerda || baixo <= topo) {
    return null;
  }
  return { rotulo, x: esquerda, y: topo, width: direita - esquerda, height: baixo - topo };
}

/**
 * A12 em folha cobre a lista com o bottom sheet; o fundo (lista, barra e
 * scrim) muda com os casos anteriores, então só ele é mascarado. O toast de
 * sucesso fica acima do painel e é preservado na captura.
 */
async function mascarasDoFundoDaFolha(pagina: Page): Promise<MascaraRetangulo[]> {
  const painel = pagina.getByRole('dialog', { name: 'Pagar com PIX' });
  const caixaPainel = await painel.boundingBox();
  if (caixaPainel === null) {
    throw new Error('[5.3 A12] bottom sheet sem caixa para medir as máscaras');
  }
  const topoDoPainel = Math.max(0, Math.floor(caixaPainel.y) - 2);
  const toast = pagina.locator('.siena-toast');
  const caixaToast = (await toast.count()) > 0 ? await toast.first().boundingBox() : null;
  const rotulo = 'fundo da lista atrás do bottom sheet (conteúdo mutável de outros casos)';
  const mascaras: MascaraRetangulo[] = [];
  const adicionar = (x: number, y: number, width: number, height: number) => {
    const mascara = retanguloNoViewport(rotulo, x, y, width, height);
    if (mascara !== null) {
      mascaras.push(mascara);
    }
  };
  if (caixaToast === null) {
    adicionar(0, 0, LARGURA_VISUAL, topoDoPainel);
    return mascaras;
  }
  const esquerdaToast = Math.max(0, Math.floor(caixaToast.x) - 6);
  const direitaToast = Math.min(LARGURA_VISUAL, Math.ceil(caixaToast.x + caixaToast.width + 6));
  const topoToast = Math.max(0, Math.floor(caixaToast.y) - 6);
  const baseToast = Math.min(ALTURA_VISUAL, Math.ceil(caixaToast.y + caixaToast.height + 6));
  adicionar(0, 0, LARGURA_VISUAL, topoToast);
  adicionar(0, baseToast, LARGURA_VISUAL, topoDoPainel - baseToast);
  adicionar(0, topoToast, esquerdaToast, baseToast - topoToast);
  adicionar(direitaToast, topoToast, LARGURA_VISUAL - direitaToast, baseToast - topoToast);
  return mascaras;
}

async function medirRecebidoMensal(
  resumo: Locator,
  valorRecebido: Locator,
  valorEmAberto: Locator,
): Promise<MascaraRetangulo[]> {
  const caixaResumo = await resumo.boundingBox();
  const caixaValor = await valorRecebido.boundingBox();
  const caixaEmAberto = await valorEmAberto.boundingBox();
  if (caixaResumo === null || caixaValor === null || caixaEmAberto === null) {
    return [];
  }
  // O valor recebido cresce de largura quando outros casos confirmam
  // comprovantes; a máscara cobre toda a coluna esquerda até antes do
  // valor "Em aberto" (estável), em vez de só a largura da seed.
  const esquerda = Math.max(0, Math.floor(caixaResumo.x + 16));
  const direita = Math.floor(caixaEmAberto.x - 12);
  const topo = Math.max(0, Math.floor(caixaValor.y - 3));
  const base = Math.min(
    ALTURA_VISUAL,
    Math.ceil(caixaValor.y + caixaValor.height + 3),
  );
  if (direita <= esquerda || base <= topo) {
    return [];
  }
  return [
    {
      rotulo: 'valor recebido do resumo mensal relativo às confirmações de outros casos',
      x: esquerda,
      y: topo,
      width: direita - esquerda,
      height: base - topo,
    },
  ];
}

async function finalizarCaptura(
  pagina: Page,
  medir: () => Promise<MascaraRetangulo[]>,
): Promise<MascaraRetangulo[]> {
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return medir();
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
      revisor: 'Pi (lote 5.3)',
      data: new Date().toISOString().slice(0, 10),
      sha256Html: sha256(html),
      revisaoGit: lerRevisaoGit(),
      navegador: browser.version(),
      sha256ReferenciaPng: sha256(stitch),
      sha256AppPng: sha256(app),
      sha256Mascaras: sha256(mascaras.replace(/\r\n/g, '\n')),
      decisao:
        'Registrar como baseline de regressão do lote 5.3; diferenças de fidelidade ao Stitch seguem para o aceite visual de produto.',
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

test('visual 5.3 A11: lista de cobranças em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A11, browser, info, async (pagina, caso) => {
    await prepararPagina(pagina, 'mascCompTitular', caso.rotaApp);
    await expect(pagina.getByRole('heading', { name: 'Cobranças' })).toBeVisible();
    const cobrancas = await listarCobrancasDoAtleta(pagina);
    const emAberto = cobrancas.filter(
      (item) => item.status === 'open' || item.status === 'overdue',
    );
    const totalEmAberto = emAberto.reduce(
      (total, item) => total + Number(item.valor_centavos),
      0,
    );
    const pix = await lerPix(pagina);
    await expect(
      pagina.getByRole('link', { name: 'Abrir O Clube' }).locator('img'),
    ).toBeVisible();
    const resumo = pagina.locator('section').filter({ hasText: 'Total em aberto' });
    await expect(resumo).toBeVisible();
    await expect(resumo).toContainText(formatarReais(totalEmAberto));
    await expect(resumo.getByRole('button', { name: 'Pagar tudo' })).toBeVisible();
    if (pix.codigo_pix === null) {
      await expect(
        pagina.getByText('Código PIX indisponível: o clube ainda não configurou o PIX.'),
      ).toBeVisible();
    } else {
      await expect(pagina.getByRole('textbox', { name: 'Código PIX do clube' })).toHaveValue(pix.codigo_pix);
      await expect(pagina.getByRole('button', { name: 'Copiar código PIX do clube' })).toBeVisible();
    }
    const lista = pagina.getByRole('list', { name: 'Suas cobranças' });
    await expect(lista).toBeVisible();
    await expect(lista.locator('li')).toHaveCount(2);
    await expect(lista.getByText('Mensalidade E2E', { exact: true })).toBeVisible();
    await expect(lista).toContainText('Em análise');
    return finalizarCaptura(pagina, async () => [
      ...(await medirTodosSeVisiveis(
        lista.getByText(/^(Vence|Venceu|Vencimento) em /),
        'linhas de vencimento relativas ao instante da seed',
      )),
    ]);
  });
  registrarRevisaoSePedida(CASO_A11, browser);
});

test('visual 5.3 A12: pagamento com PIX e cópia em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A12, browser, info, async (pagina, caso) => {
    await entrarComConta(pagina, 'mascCompSegundo');
    await pagina.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (texto: string) => {
            (window as Window & { __pixCopiado?: string }).__pixCopiado = texto;
          },
        },
      });
    });
    await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
    await pagina.goto(caso.rotaApp);
    await expect(pagina.getByRole('heading', { name: 'Cobranças' })).toBeVisible();
    const gatilho = pagina.locator(`a[href="/cobrancas/${COBRANCAS[1].id}"]`);
    await gatilho.focus();
    await gatilho.press('Enter');
    const folha = pagina.getByRole('dialog', { name: 'Pagar com PIX' });
    await expect(folha).toBeVisible();
    await expect(pagina).toHaveURL(/\/cobrancas$/);
    await expect(folha.getByRole('heading', { name: 'Pagar com PIX' })).toBeVisible();
    const qr = folha.locator('[aria-label="QR Code PIX"]');
    await expect(qr).toBeVisible();
    await expect(qr.locator('xpath=..').locator('img')).toBeVisible();
    const manual = folha.getByLabel('Código PIX para cópia manual');
    const codigo = await manual.inputValue();
    expect(codigo.length).toBeGreaterThan(0);
    await folha.getByRole('button', { name: 'Copiar código PIX' }).click();
    await expect(pagina.getByText('Código PIX copiado', { exact: true })).toBeVisible();
    await expect(folha.getByRole('button', { name: 'Código PIX copiado!' })).toBeVisible();
    const copiado = await pagina.evaluate(
      () => (window as Window & { __pixCopiado?: string }).__pixCopiado,
    );
    expect(copiado).toBe(codigo);
    return finalizarCaptura(pagina, async () => mascarasDoFundoDaFolha(pagina));
  });
  registrarRevisaoSePedida(CASO_A12, browser);
});

test('visual 5.3 A12: pagamento sem PIX configurado em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  const contextoAdmin = await browser.newContext({ baseURL: baseUrlDaExecucao() });
  const paginaAdmin = await contextoAdmin.newPage();
  let restaurarPix: (() => Promise<void>) | null = null;
  try {
    await entrarComConta(paginaAdmin, 'adminPrincipal');
    restaurarPix = await prepararPixSemCodigoRestauravel(paginaAdmin);
    const adminSemCodigo = await lerPix(paginaAdmin, 'admin');
    expect(adminSemCodigo, 'GET /api/admin/financeiro/pix real sem código').toEqual({
      codigo_pix: null,
      atualizado_por: null,
      atualizado_em: null,
    });

    await executarCasoVisual(CASO_A12_SEM_CODIGO, browser, info, async (pagina, caso) => {
      await entrarComConta(pagina, 'mascCompTitular');
      const respostaPix = pagina.waitForResponse((resposta) => {
        const url = new URL(resposta.url());
        return (
          url.pathname === '/api/atleta/financeiro/pix' &&
          resposta.request().method() === 'GET'
        );
      });
      await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
      await pagina.goto(caso.rotaApp);
      const httpPix = await respostaPix;
      expect(httpPix.status(), 'GET /api/atleta/financeiro/pix real').toBe(200);
      expect(await httpPix.json(), 'PIX nulo vindo do endpoint Go real').toEqual({
        codigo_pix: null,
        atualizado_por: null,
        atualizado_em: null,
      });
      await expect(pagina.getByRole('heading', { name: 'Pagar com PIX' })).toBeVisible();
      await expect(
        pagina.getByText('Código PIX indisponível: o clube ainda não configurou o PIX.'),
      ).toBeVisible();
      await expect(pagina.locator('[aria-label="QR Code PIX"]')).toHaveCount(0);
      await expect(pagina.getByRole('button', { name: 'Copiar código PIX' })).toHaveCount(0);
      return finalizarCaptura(pagina, async () => [
        ...(await medirSeVisivel(
          pagina.getByText(/^(Vence|Venceu|Vencimento) em /),
          'linha de vencimento relativa ao instante da seed',
        )),
      ]);
    });
    registrarRevisaoSePedida(CASO_A12_SEM_CODIGO, browser);
  } finally {
    try {
      if (restaurarPix !== null) {
        await restaurarPix();
      }
    } finally {
      await contextoAdmin.close();
    }
  }
});

test('visual 5.3 B06: revisão de comprovantes em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B06, browser, info, async (pagina, caso) => {
    await entrarComConta(pagina, 'adminPrincipal');
    const linhas = await lerPainelApi(pagina);
    const fila = await listarFilaDaCategoria(pagina, CATEGORIA_DO_FINANCEIRO);
    const administrativa = await listarCobrancasAdministrativas(
      pagina,
      CATEGORIA_DO_FINANCEIRO,
    );
    expect(administrativa.resumo_mensal.em_aberto_centavos).toBe(27000);
    expect(administrativa.resumo_mensal.pendentes_revisao_quantidade).toBe(fila.length);
    expect(fila, 'fila real de masc_comp da seed').toHaveLength(1);
    expect(fila[0]).toMatchObject({
      cobranca_id: COBRANCAS[2].id,
      atleta_id: CONTAS.mascCompTitular.id,
      titulo: COBRANCAS[2].titulo,
      estado: 'receipt_under_review',
    });
    expect(linhaDoPainel(linhas, CATEGORIA_DO_FINANCEIRO).comprovantesPendentes).toBe(
      fila.length,
    );
    await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
    await pagina.goto(caso.rotaApp);
    await expect(pagina.getByRole('heading', { name: 'Financeiro' })).toBeVisible();
    await conferirSeletorComPainel(pagina, linhas);
    await selecionarCategoria(pagina, CATEGORIA_DO_FINANCEIRO);
    const resumo = pagina.getByRole('region', { name: 'Resumo mensal' });
    await expect(resumo).toBeVisible();
    await expect(resumo).toContainText(
      formatarReais(administrativa.resumo_mensal.recebido_centavos),
    );
    await expect(resumo).toContainText(
      formatarReais(administrativa.resumo_mensal.em_aberto_centavos),
    );
    const pendentes = resumo
      .getByText('Pendentes de revisão', { exact: true })
      .locator('xpath=following-sibling::span');
    await expect(pendentes).toHaveText(
      String(administrativa.resumo_mensal.pendentes_revisao_quantidade),
    );
    const pix = pagina.getByLabel('PIX copia e cola');
    await expect(pix).toBeVisible();
    const caixaResumo = await resumo.boundingBox();
    const caixaPix = await pix.boundingBox();
    expect(
      caixaResumo !== null && caixaPix !== null && caixaResumo.y < caixaPix.y,
      'resumo mensal acima da configuração do PIX',
    ).toBe(true);
    const lista = pagina.getByRole('list', { name: 'Fila de revisão' });
    await expect(lista).toBeVisible();
    await expect(lista.locator('li')).toHaveCount(fila.length);
    await expect(lista).toContainText(fila[0].titulo);
    await expect(lista).toContainText(fila[0].atleta_nome);
    return finalizarCaptura(pagina, async () => [
      ...(await medirRecebidoMensal(
        resumo,
        resumo.getByText('Recebido', { exact: true }).locator('xpath=following-sibling::span'),
        resumo.getByText('Em aberto', { exact: true }).locator('xpath=following-sibling::span'),
      )),
      ...(await medirSeVisivel(
        pagina.getByText(/^Atualizado em /),
        'atualização do PIX relativa ao instante da seed',
      )),
      ...(await medirTodosSeVisiveis(
        lista.locator('li span.tabular-nums').filter({ hasText: 'Enviado em' }),
        'datas de vencimento e envio dos comprovantes relativas à seed',
      )),
      ...(await mascarasDoSeletor(pagina)),
    ]);
  });
  registrarRevisaoSePedida(CASO_B06, browser);
});

test('visual 5.3 B07: nova cobrança em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B07, browser, info, async (pagina, caso) => {
    await entrarComConta(pagina, 'adminPrincipal');
    const linhas = await lerPainelApi(pagina);
    const linha = linhaDoPainel(linhas, CATEGORIA_DO_FINANCEIRO);
    const destinatarios = await lerDestinatarios(pagina, CATEGORIA_DO_FINANCEIRO);
    expect(destinatarios, 'destinatários reais de masc_comp').toHaveLength(
      linha.atletasAtivos,
    );
    const ids = new Set(destinatarios.map((atleta) => atleta.id));
    for (const chave of ['mascCompTitular', 'mascCompSegundo', 'mascCompTelefone']) {
      expect(ids.has(CONTAS[chave].id), `atleta da seed ${chave} entre destinatários`).toBe(
        true,
      );
    }
    await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
    await pagina.goto(caso.rotaApp);
    await expect(pagina.getByRole('heading', { name: 'Nova cobrança' })).toBeVisible();
    await conferirSeletorComPainel(pagina, linhas);
    await selecionarCategoria(pagina, CATEGORIA_DO_FINANCEIRO);
    const repetir = pagina.getByLabel('Repetir');
    await expect(repetir).toBeVisible();
    await expect(repetir).toHaveValue('unica');
    const previa = pagina.getByRole('region', { name: 'Prévia no app do atleta' });
    await expect(previa).toBeVisible();
    await pagina.getByLabel('Título da cobrança').fill('Mensalidade dez.');
    await pagina.getByLabel('Valor por atleta').fill('90,00');
    const vencimento = pagina.getByLabel('Vencimento');
    await expect(vencimento).toHaveAttribute('placeholder', 'dd/mm/aaaa');
    await vencimento.fill('10/12/2030');
    await expect(vencimento).toHaveValue('10/12/2030');
    await repetir.selectOption('mensal');
    await expect(previa).toContainText('Mensalidade dez.');
    await expect(previa).toContainText('R$ 90,00');
    await expect(previa).toContainText('Vence em 10/12/2030 · PIX');
    await expect(previa).toContainText(
      'Repetição mensal selecionada: a recorrência automática ainda não está ativa e este envio publica apenas a cobrança do vencimento informado.',
    );
    const atletasTexto =
      linha.atletasAtivos === 1
        ? '1 atleta ativo'
        : `${linha.atletasAtivos} atletas ativos`;
    const rotuloDoEnvio =
      linha.atletasAtivos === 1
        ? 'Lançar para 1 atleta'
        : `Lançar para ${linha.atletasAtivos} atletas`;
    await expect(pagina.getByRole('button', { name: rotuloDoEnvio })).toBeVisible();
    const categoriaInteira = pagina.locator('label').filter({ hasText: 'Toda a categoria' });
    await expect(categoriaInteira).toContainText('Toda a categoria ·');
    await expect(categoriaInteira).toContainText(atletasTexto);
    return finalizarCaptura(pagina, async () => [
      ...(await mascarasDoSeletor(pagina)),
      ...(await medirSeVisivel(
        categoriaInteira.locator('span.tabular-nums'),
        'contagem de atletas ativos da categoria selecionada (dados mutáveis por contas descartáveis)',
      )),
    ]);
  });
  registrarRevisaoSePedida(CASO_B07, browser);
});
