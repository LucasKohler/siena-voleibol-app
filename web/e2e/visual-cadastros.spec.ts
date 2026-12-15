// Capturas comparativas do lote 3.4 (change cobertura-e2e-integral):
// A02–A06, A20 (identidade e recuperação) e B01/B02 (painel e cadastros),
// sempre em 390 × 844 com o relógio fixo e as referências de screens/.
//
// Os casos e roteiros nascem neste arquivo de módulo, como orienta
// visual/casos.ts, sem editar o arquivo comum dos pilotos. As contagens do
// painel e a fila de B02 são dados mutáveis pela execução (contas
// descartáveis de outros lotes): essas regiões entram como máscaras medidas,
// documentadas em mascarasPlanejadas e na revisão de cada baseline. Os casos
// de cadastro usam identidades descartáveis pelas APIs reais de A03/A04/A05.

import { expect, type Locator, type Page } from '@playwright/test';

import { CONTAS, SENHA_ATLETA_E2E } from './fixtures/dados';
import {
  limparContasDescartaveisCriadas,
  registrarContaDescartavel,
} from './fixtures/cadastros';
import {
  cartaoDoCadastro,
  cadastrarDescartavelViaApi,
  filaDeCadastros,
  lerJsonIdentidade,
  novaIdentidade,
  type IdentidadeDescartavel,
} from './fixtures/identidade';
import { testComPapeis } from './fixtures/papeis';
import {
  ALTURA_VISUAL,
  INSTANTE_VISUAL_FIXO,
  LARGURA_VISUAL,
  type CasoVisual,
  type MascaraRetangulo,
} from './visual/casos';
import { entrarComConta, esperarEstavel } from './visual/capturar';
import { executarCasoVisual } from './visual/executar';

const test = testComPapeis;

test.afterEach(() => {
  limparContasDescartaveisCriadas();
});

test.afterAll(() => {
  limparContasDescartaveisCriadas();
});

const CASO_A02: CasoVisual = {
  id: 'a02-login',
  tela: 'A02',
  estado: 'login local com telefone e senha preenchidos',
  exportacao: 'screens/a02-login/Login.html',
  rotaApp: '/login',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A03: CasoVisual = {
  id: 'a03-cadastro-acesso',
  tela: 'A03',
  estado: 'etapa 1 de 4 com identificador, senha e confirmação preenchidos',
  exportacao: 'screens/a03-cadastro-acesso/CadastroAcesso.html',
  rotaApp: '/cadastro/acesso',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A04: CasoVisual = {
  id: 'a04-cadastro-dados',
  tela: 'A04',
  estado: 'etapa 2 de 4 com nome, nascimento e posições preenchidos',
  exportacao: 'screens/a04-cadastro-dados/CadastroDados.html',
  rotaApp: '/cadastro/dados',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A05: CasoVisual = {
  id: 'a05-cadastro-categoria',
  tela: 'A05',
  estado: 'etapa 3 de 4 com Competição Masculino selecionada',
  exportacao: 'screens/a05-cadastro-categoria/CadastroCategoria.html',
  rotaApp: '/cadastro/categoria',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A06: CasoVisual = {
  id: 'a06-cadastro-em-analise',
  tela: 'A06',
  estado: 'etapa 4 de 4 com cadastro enviado em análise',
  exportacao: 'screens/a06-cadastro-analise/CadastroAnalise.html',
  rotaApp: '/cadastro/em-analise',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A20: CasoVisual = {
  id: 'a20-recuperar-senha',
  tela: 'A20',
  estado: 'recuperação assistida de senha sem link na URL',
  exportacao: 'screens/a20-recuperar-senha/RecuperarSenha.html',
  rotaApp: '/recuperar-senha',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B01: CasoVisual = {
  id: 'b01-admin-painel',
  tela: 'B01',
  estado: 'painel do admin na primeira categoria publicada, com seletor fixo',
  exportacao: 'screens/b01-admin-painel/AdminPainel.html',
  rotaApp: '/admin',
  mascarasPlanejadas: [
    'contagens de atletas e badges de pendências do seletor de categoria (dados mutáveis por contas descartáveis)',
    'números do resumo de atletas ativos e cadastros pendentes',
    'texto do atalho de cadastros pendentes (quantidade de cadastros aguardando)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B02: CasoVisual = {
  id: 'b02-admin-cadastros',
  tela: 'B02',
  estado: 'fila de cadastros pendentes no recorte de Masculino Competição',
  exportacao: 'screens/b02-admin-cadastros/AdminCadastros.html',
  rotaApp: '/admin/cadastros?category_id=masc_comp',
  mascarasPlanejadas: [
    'contagens de atletas e badges de pendências do seletor de categoria (dados mutáveis por contas descartáveis)',
    'título com contagem de aguardando aprovação e lista de cartões da fila (contas descartáveis de outros lotes)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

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

async function medirCaixa(
  alvo: Locator,
  rotulo: string,
  expandirX = 4,
  expandirY = 4,
): Promise<MascaraRetangulo[]> {
  if ((await alvo.count()) === 0) {
    return [];
  }
  const caixa = await alvo.first().boundingBox().catch(() => null);
  if (caixa === null) {
    return [];
  }
  const mascara = retanguloDaCaixa(caixa, rotulo, expandirX, expandirY);
  return mascara === null ? [] : [mascara];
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
        // O badge é alinhado à direita e cresce para a esquerda com mais dígitos.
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

async function abrirLoginVisual(pagina: Page): Promise<MascaraRetangulo[]> {
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill('+5551999990113');
  await pagina.getByLabel('Senha', { exact: true }).fill(SENHA_ATLETA_E2E);
  await pagina.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function abrirCadastroAcessoVisual(pagina: Page): Promise<MascaraRetangulo[]> {
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto('/cadastro/acesso');
  await expect(pagina.getByRole('heading', { name: 'Crie seu acesso' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone', { exact: true }).fill('(51) 99812-4407');
  await pagina.getByLabel('Criar senha', { exact: true }).fill('Siena2026');
  await pagina.getByLabel('Confirmar senha', { exact: true }).fill('Siena2026');
  await pagina.getByLabel('Confirmar senha', { exact: true }).focus();
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function criarRascunhoVisual(
  pagina: Page,
  identidade: IdentidadeDescartavel,
  dados: {
    nome: string;
    nascimento: string;
    posicaoPrincipal: string;
    posicaoSecundaria: string;
    numeroDaCamisa: string;
  },
): Promise<void> {
  registrarContaDescartavel(identidade);
  await pagina.goto('/cadastro/acesso');
  const acesso = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/acesso', {
    identifier: identidade.email,
    secondary_identifier: identidade.telefone,
    password: identidade.senha,
  });
  expect([200, 201], 'POST /api/cadastro/acesso do rascunho visual').toContain(acesso.status);
  const dadosResposta = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/dados', {
    name: dados.nome,
    birth_date: dados.nascimento,
    primary_position: dados.posicaoPrincipal,
    secondary_position: dados.posicaoSecundaria,
    jersey_number: Number(dados.numeroDaCamisa),
  });
  expect([200, 201], 'POST /api/cadastro/dados do rascunho visual').toContain(dadosResposta.status);
}

async function abrirCadastroDadosVisual(pagina: Page): Promise<MascaraRetangulo[]> {
  const identidade = novaIdentidade('visual-a04');
  await criarRascunhoVisual(pagina, identidade, {
    nome: 'Rafael Moura da Silva',
    nascimento: '1998-03-14',
    posicaoPrincipal: 'Levantador',
    posicaoSecundaria: 'Ponteiro',
    numeroDaCamisa: '7',
  });
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto('/cadastro/dados');
  await expect(pagina.getByRole('heading', { name: 'Conte quem é você' })).toBeVisible();
  await expect(pagina.getByLabel('Nome completo')).toHaveValue('Rafael Moura da Silva');
  await pagina.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function abrirCadastroCategoriaVisual(pagina: Page): Promise<MascaraRetangulo[]> {
  const identidade = novaIdentidade('visual-a05');
  await criarRascunhoVisual(pagina, identidade, {
    nome: 'Rafael Moura da Silva',
    nascimento: '1998-03-14',
    posicaoPrincipal: 'Levantador',
    posicaoSecundaria: 'Ponteiro',
    numeroDaCamisa: '7',
  });
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto('/cadastro/categoria');
  await expect(pagina.getByRole('heading', { name: 'Qual é a sua categoria?' })).toBeVisible();
  await expect(pagina.getByText('Categoria selecionada: Masculino Competição')).toBeVisible();
  await pagina.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function abrirCadastroAnaliseVisual(pagina: Page): Promise<MascaraRetangulo[]> {
  const identidade = {
    ...novaIdentidade('visual-a06'),
    nome: 'Rafael Moura da Silva',
    nascimento: '1998-03-14',
    posicaoPrincipal: 'Levantador',
    posicaoSecundaria: 'Ponteiro',
    numeroDaCamisa: '7',
  };
  registrarContaDescartavel(identidade);
  await pagina.goto('/cadastro/acesso');
  await cadastrarDescartavelViaApi(pagina, identidade, 'masc_comp');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto('/cadastro/em-analise');
  await expect(pagina.getByRole('heading', { name: 'Cadastro enviado!' })).toBeVisible();
  await expect(pagina.getByText('Masculino Competição').first()).toBeVisible();
  await pagina.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function abrirRecuperarSenhaVisual(pagina: Page): Promise<MascaraRetangulo[]> {
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto('/recuperar-senha');
  await expect(pagina.getByRole('heading', { name: 'Recuperar senha' })).toBeVisible();
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

async function abrirPainelVisual(pagina: Page): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'adminPrincipal');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto('/admin');
  await expect(pagina.getByRole('heading', { name: 'Painel' })).toBeVisible();
  await expect(pagina.getByRole('group', { name: 'Categorias' })).toBeVisible();
  await expect(pagina.locator('section[aria-label^="Resumo de "]')).toBeVisible();
  await expect(pagina.getByTestId('seletor-sticky')).toBeVisible();
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);

  const mascaras: MascaraRetangulo[] = [];
  mascaras.push(...(await mascarasDoSeletor(pagina)));
  const numeros = pagina.locator('section[aria-label^="Resumo de "] span.font-headline');
  const totalNumeros = await numeros.count();
  for (let indice = 0; indice < totalNumeros; indice += 1) {
    mascaras.push(
      ...(await medirCaixa(
        numeros.nth(indice),
        `número do resumo do painel (${indice + 1})`,
        100,
        4,
      )),
    );
  }
  mascaras.push(
    ...(await medirCaixa(
      pagina.locator('a[href^="/admin/cadastros?category_id="] span.font-bold'),
      'texto do atalho de cadastros pendentes (quantidade)',
      80,
      4,
    )),
  );
  return mascaras;
}

async function abrirCadastrosVisual(pagina: Page): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'adminPrincipal');
  const fila = await filaDeCadastros(pagina, 'pending_approval', 'masc_comp');
  const pendente = fila.find((item) => item.user_id === CONTAS.mascCompPendente.id);
  if (!pendente) {
    throw new Error('B02 visual: cadastro pendente da massa ausente em Masculino Competição');
  }
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto('/admin/cadastros?category_id=masc_comp');
  await expect(pagina.getByRole('heading', { name: 'Cadastros', exact: true })).toBeVisible();
  await expect(pagina.getByText('Fila de Masculino Competição').first()).toBeVisible();
  await expect(cartaoDoCadastro(pagina, pendente.name)).toBeVisible();
  await expect(pagina.getByRole('group', { name: 'Categorias' })).toBeVisible();
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);

  const mascaras: MascaraRetangulo[] = [];
  mascaras.push(...(await mascarasDoSeletor(pagina)));
  const cabecalho = pagina
    .locator('h2')
    .filter({ hasText: /aguardando aprovação/ })
    .first();
  await expect(cabecalho).toBeVisible();
  const caixaCabecalho = await cabecalho.boundingBox().catch(() => null);
  if (caixaCabecalho !== null) {
    const y = Math.max(0, Math.floor(caixaCabecalho.y - 4));
    const height = Math.max(0, ALTURA_VISUAL - y);
    if (height > 0) {
      mascaras.push({
        rotulo:
          'título de aguardando aprovação e fila de cartões (contagens e contas descartáveis mutáveis)',
        x: 0,
        y,
        width: LARGURA_VISUAL,
        height,
      });
    }
  }
  return mascaras;
}

test('visual 3.4 A02: login em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A02, browser, info, abrirLoginVisual);
});

test('visual 3.4 A03: cadastro de acesso em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A03, browser, info, abrirCadastroAcessoVisual);
});

test('visual 3.4 A04: cadastro de dados em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A04, browser, info, abrirCadastroDadosVisual);
});

test('visual 3.4 A05: cadastro de categoria em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A05, browser, info, abrirCadastroCategoriaVisual);
});

test('visual 3.4 A20: recuperar senha em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A20, browser, info, abrirRecuperarSenhaVisual);
});

test('visual 3.4 B01: painel administrativo em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B01, browser, info, abrirPainelVisual);
});

test('visual 3.4 B02: fila de cadastros em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B02, browser, info, abrirCadastrosVisual);
});

test('visual 3.4 A06: cadastro em análise em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A06, browser, info, abrirCadastroAnaliseVisual);
});
