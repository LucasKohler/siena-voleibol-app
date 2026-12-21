// Par visual do lote 6.2 (A21): a central de notificações nasce neste arquivo,
// com roteiro próprio, sem alterar visual/casos.ts ou visual.spec.ts. A caixa
// vem da API real de uma conta descartável do lote (teardown 3.4), com dois
// avisos preparados somente no PostgreSQL descartável da execução; o relógio
// visual fixo mantém estáveis os rótulos relativos e o login continua sendo o
// real de A02.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Browser, type Page } from '@playwright/test';

import {
  limparContasDescartaveisCriadas,
} from './fixtures/cadastros';
import type { IdentidadeDescartavel } from './fixtures/identidade';
import {
  criarContaAtivaDescartavel,
  prepararAvisosDescartaveis,
  type AvisoPreparadoDescartavel,
} from './fixtures/notificacoes';
import { testComPapeis } from './fixtures/papeis';
import { esperarEstavel, lerRevisaoGit, sha256 } from './visual/capturar';
import {
  DIR_BASELINES,
  INSTANTE_VISUAL_FIXO,
  RAIZ_REPO,
  type CasoVisual,
  type MascaraRetangulo,
} from './visual/casos';
import { executarCasoVisual } from './visual/executar';

const test = testComPapeis;

test.afterEach(() => {
  limparContasDescartaveisCriadas();
});

test.afterAll(() => {
  limparContasDescartaveisCriadas();
});

const AVISOS_DA_CENTRAL: AvisoPreparadoDescartavel[] = [
  {
    id: 'e6200000-0000-4000-8000-00000000a101',
    type: 'charge_created',
    sourceEventKey: 'e2e-6.2-visual-cobranca',
    resourceId: 'e2000000-0000-4000-8000-000000000201',
    title: 'Cobrança E2E criada',
    body: 'Nova cobrança fictícia da massa E2E.',
    createdAgoSeconds: 2 * 60 * 60,
    readAgoSeconds: null,
  },
  {
    id: 'e6200000-0000-4000-8000-00000000a102',
    type: 'training_reminder',
    sourceEventKey: 'e2e-6.2-visual-lembrete',
    resourceId: 'e2000000-0000-4000-8000-000000000402',
    title: 'Lembrete E2E lido',
    body: 'Aviso já lido da massa E2E.',
    createdAgoSeconds: 2 * 24 * 60 * 60,
    readAgoSeconds: 24 * 60 * 60,
  },
];

const CASO_A21: CasoVisual = {
  id: 'a21-notificacoes',
  tela: 'A21',
  estado:
    'central do atleta com avisos reais não lidos e lidos e ação de marcar lidas',
  exportacao: 'screens/a21-notificacoes/Notificacoes.html',
  rotaApp: '/notificacoes',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

async function abrirNotificacoes(
  pagina: Page,
  caso: CasoVisual,
  identidade: IdentidadeDescartavel,
): Promise<MascaraRetangulo[]> {
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(identidade.email);
  await pagina.getByLabel('Senha', { exact: true }).fill(identidade.senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(caso.rotaApp);
  await expect(pagina.getByRole('heading', { name: 'Notificações' })).toBeVisible();
  await expect(pagina.locator('main li[data-aviso]')).toHaveCount(2);
  await expect(pagina.locator('main li[data-aviso]').filter({ hasText: 'Cobrança E2E criada' })).toBeVisible();
  await expect(pagina.locator('main li[data-aviso]').filter({ hasText: 'Lembrete E2E lido' })).toBeVisible();
  const secoesDaCentral = pagina.locator('main section[aria-label]');
  await expect(secoesDaCentral).toHaveCount(1);
  await expect(secoesDaCentral.first()).toHaveAttribute('aria-label', 'Hoje');
  await expect(
    secoesDaCentral.first().getByRole('heading', { name: 'Hoje', exact: true }),
  ).toBeVisible();
  const itemNaoLido = pagina
    .locator('main li[data-aviso]')
    .filter({ hasText: 'Cobrança E2E criada' });
  await expect(itemNaoLido).toHaveAttribute('data-lido', 'false');
  await expect(itemNaoLido.getByTestId('ponto-nao-lida')).toBeVisible();
  const itemLido = pagina
    .locator('main li[data-aviso]')
    .filter({ hasText: 'Lembrete E2E lido' });
  await expect(itemLido).toHaveAttribute('data-lido', 'true');
  await expect(itemLido.getByTestId('ponto-nao-lida')).toHaveCount(0);
  const acaoMarcarLidas = pagina.getByRole('button', { name: 'Marcar lidas' });
  await expect(acaoMarcarLidas).toBeVisible();
  await expect(acaoMarcarLidas).toHaveClass(/rounded-full/);
  await expect(acaoMarcarLidas).toHaveClass(/min-h-\[44px\]/);
  await expect(pagina.locator('main footer')).toBeVisible();
  await expect(pagina.getByText('1 aviso não lido.')).toBeVisible();
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

function registrarRevisaoSePedida(caso: CasoVisual, browser: Browser): void {
  if (process.env.SIENA_E2E_REVISAR !== '1' && process.env.SIENA_E2E_VISUAL_ATUALIZAR !== '1') {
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
      revisor: 'Pi (worker do lote 6.2)',
      data: new Date().toISOString().slice(0, 10),
      sha256Html: sha256(html),
      revisaoGit: lerRevisaoGit(),
      navegador: browser.version(),
      sha256ReferenciaPng: sha256(stitch),
      sha256AppPng: sha256(app),
      sha256Mascaras: sha256(mascaras.replace(/\r\n/g, '\n')),
      decisao:
        'Registrar como baseline de regressão do lote 6.2; diferenças de fidelidade ao Stitch seguem para o aceite visual de produto.',
    },
    mascaras: caso.mascarasPlanejadas,
    divergencias: [
      {
        tipo: 'dados-reais',
        descricao:
          'A captura usa a API real de uma conta descartável do lote 6.2 e dois avisos preparados apenas no PostgreSQL descartável (um não lido de cobrança e um lido de lembrete), sem respostas sintéticas; o texto e os tipos diferem dos dados ilustrativos do protótipo Stitch e ficam registrados para o aceite visual de produto.',
      },
      {
        tipo: 'estado',
        descricao:
          'A captura inclui a barra inferior do atleta e o rodapé "1 aviso não lido.", ausentes no protótipo Stitch; o estado de leitura e a ação "Marcar lidas" estão preservados.',
      },
      {
        tipo: 'regra-vigente',
        descricao:
          'O relógio visual fixo de 6/1/2025 combinado com os avisos reais criados no instante da execução mantém os rótulos relativos em "Agora" e o grupo "Hoje"; o agrupamento Hoje/Esta semana/Anteriores é exercitado com dados preparados no PostgreSQL descartável na suíte funcional 6.2.',
      },
    ],
  };
  writeFileSync(
    join(DIR_BASELINES, `${caso.id}--revisao.json`),
    `${JSON.stringify(revisao, null, 2)}\n`,
  );
}

test('visual 6.2 A21: central de notificações em 390x844 confere com as referências revisadas', async ({
  browser,
  page,
  paginaAdmin,
}, info) => {
  const conta = await criarContaAtivaDescartavel(page, paginaAdmin, 'visual-a21');
  prepararAvisosDescartaveis(conta, AVISOS_DA_CENTRAL);
  await executarCasoVisual(CASO_A21, browser, info, (pagina, caso) =>
    abrirNotificacoes(pagina, caso, conta.identidade),
  );
  registrarRevisaoSePedida(CASO_A21, browser);
});
