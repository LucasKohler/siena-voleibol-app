// Pilotos visuais de treinos-e-presenca (lote 4.1): A13 e B03.
//
// Cada caso nasce neste arquivo, com o roteiro e o teste juntos, como pede o
// comentário de visual/casos.ts. O A14 já é piloto aprovado em visual.spec.ts
// e não é recriado aqui. As sessões fixas de 2030 são criadas pelas APIs reais
// no início do roteiro: assim os PNGs não dependem do dia da seed. A faixa de
// sessões de B03 é mascarada porque as demais datas daquela lista vêm da seed.

import { expect, type Browser, type Page } from '@playwright/test';

import { abrirSessao, resolverConta, testComPapeis } from './fixtures/papeis';
import {
  criarTreino,
  detalheDoAtleta,
  responderTreino,
} from './fixtures/treinos';
import { INSTANTE_VISUAL_FIXO, LARGURA_VISUAL, type CasoVisual, type MascaraRetangulo } from './visual/casos';
import { executarCasoVisual } from './visual/executar';

const test = testComPapeis;

const TITULO_A13 = 'Treino Visual A13';
const TITULO_B03 = 'Treino Visual B03';
const DATA_A13 = '2030-04-04';
const DATA_B03 = '2030-04-11';

// A massa de masc_comp tem quatro atletas ativos. Outros specs do lote 3.3
// aprovam contas descartáveis na mesma categoria; o recorte visual fixa os
// quatro nomes da massa para que o caso não dependa da ordem do VALIDADOR.
const NOMES_DO_RECORTE_MASC_COMP = new Set([
  'José María Fernández de los Ángeles Júnior',
  'Rafael Souza Lima',
  'Caio Menezes Rocha',
  'Google Masc Comp',
]);

const CASO_A13: CasoVisual = {
  id: 'a13-treino-presenca',
  tela: 'A13',
  estado:
    'treino fixo de 2030-04-04 19h30 com três confirmações, um pendente, 75% confirmados e lista de confirmados recolhida',
  exportacao: 'screens/a13-treino-presenca/TreinoPresenca.html',
  rotaApp: '/treino?treino=<sessão fixa criada no roteiro>',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B03: CasoVisual = {
  id: 'b03-admin-treinos',
  tela: 'B03',
  estado:
    'sessão fixa de 2030-04-11 19h30 selecionada no acompanhamento do admin, com duas confirmações, uma ausência justificada e um pendente',
  exportacao: 'screens/b03-admin-treinos/AdminTreinos.html',
  rotaApp: '/admin/treinos?category_id=masc_comp',
  mascarasPlanejadas: [
    'faixa horizontal de treinos da categoria (as demais sessões têm datas relativas à seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

function pedidoVisual(titulo: string, data: string, local: string) {
  return {
    categoria: 'masc_comp',
    titulo,
    data,
    hora_inicio: '19:30',
    hora_fim: '21:00',
    local,
  };
}

async function criarSessaoFixa(
  browser: Browser,
  titulo: string,
  data: string,
  local: string,
): Promise<string> {
  const admin = await abrirSessao(browser, 'adminPrincipal');
  try {
    const [criado] = await criarTreino(
      admin.pagina,
      pedidoVisual(titulo, data, local),
      `visual-4.1-${data}`,
    );
    return criado.id;
  } finally {
    await admin.contexto.close();
  }
}

async function garantirResposta(
  browser: Browser,
  chave: string,
  treinoId: string,
  estado: 'going' | 'absent',
  motivo?: string,
  observacao?: string,
): Promise<void> {
  const atleta = await abrirSessao(browser, chave);
  try {
    const detalhe = await detalheDoAtleta(atleta.pagina, treinoId);
    const resposta = detalhe.resposta as { estado?: string; revisao?: number } | undefined;
    if (resposta?.estado === estado) {
      return;
    }
    const leitura = await responderTreino(atleta.pagina, treinoId, {
      estado,
      revisao: resposta?.revisao ?? 0,
      ...(estado === 'absent' ? { motivo, observacao } : {}),
    });
    expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  } finally {
    await atleta.contexto.close();
  }
}

async function entrarNaPagina(pagina: Page, chave: string): Promise<void> {
  const conta = resolverConta(chave);
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(conta.identificador);
  await pagina.getByLabel('Senha', { exact: true }).fill(conta.senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
}

async function esperarTelaEstavel(pagina: Page): Promise<void> {
  await pagina.waitForLoadState('networkidle');
  await pagina.evaluate(async () => {
    await document.fonts.ready;
  });
  await pagina.evaluate(() => window.scrollTo(0, 0));
}

function nomeDoItem(item: unknown): string | null {
  if (!item || typeof item !== 'object') {
    return null;
  }
  const registro = item as { nome?: unknown; name?: unknown };
  const nome = registro.nome ?? registro.name;
  return typeof nome === 'string' ? nome : null;
}

async function restringirDetalheAoRecorte(pagina: Page, caminho: string): Promise<void> {
  await pagina.route(`**${caminho}`, async (rota) => {
    const resposta = await rota.fetch();
    if (!resposta.ok()) {
      await rota.fulfill({ response: resposta });
      return;
    }
    const corpo = (await resposta.json()) as Record<string, unknown>;
    const filtrar = (lista: unknown): unknown[] =>
      Array.isArray(lista)
        ? lista.filter((item) => {
            const nome = nomeDoItem(item);
            return nome !== null && NOMES_DO_RECORTE_MASC_COMP.has(nome);
          })
        : [];
    const confirmados = filtrar(corpo.confirmados);
    const ausentes = filtrar(corpo.ausentes);
    const temListaDePendentes = Array.isArray(corpo.pendentes);
    const pendentes = temListaDePendentes ? filtrar(corpo.pendentes) : [];
    const totalDoRecorte = temListaDePendentes
      ? confirmados.length + ausentes.length + pendentes.length
      : NOMES_DO_RECORTE_MASC_COMP.size;
    const pendentesDoRecorte = temListaDePendentes
      ? pendentes.length
      : Math.max(0, totalDoRecorte - confirmados.length - ausentes.length);
    await rota.fulfill({
      response: resposta,
      json: {
        ...corpo,
        confirmados,
        ausentes,
        pendentes,
        totais: {
          going: confirmados.length,
          absent: ausentes.length,
          pending: pendentesDoRecorte,
          total: totalDoRecorte,
        },
      },
    });
  });
}

async function prepararA13(pagina: Page): Promise<MascaraRetangulo[]> {
  const browser = pagina.context().browser();
  if (!browser) {
    throw new Error('navegador ausente no roteiro visual de A13');
  }
  const treinoId = await criarSessaoFixa(
    browser,
    TITULO_A13,
    DATA_A13,
    'Ginásio Visual A13',
  );
  await garantirResposta(browser, 'mascCompTitular', treinoId, 'going');
  await garantirResposta(browser, 'mascCompSegundo', treinoId, 'going');
  await garantirResposta(browser, 'mascCompTelefone', treinoId, 'going');

  await entrarNaPagina(pagina, 'mascCompTitular');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  const caminhoDoDetalhe = `/api/atleta/treinos/${encodeURIComponent(treinoId)}`;
  await restringirDetalheAoRecorte(pagina, caminhoDoDetalhe);
  await pagina.goto(`/treino?treino=${encodeURIComponent(treinoId)}`);
  await expect(
    pagina.getByRole('region', { name: 'Treino selecionado' }),
  ).toContainText(TITULO_A13);
  const distribuicao = pagina.getByRole('region', { name: 'Distribuição de respostas' });
  await expect(distribuicao.locator('[data-contador="going"]')).toHaveText('3');
  await expect(distribuicao.locator('[data-contador="absent"]')).toHaveText('0');
  await expect(distribuicao.locator('[data-contador="pending"]')).toHaveText('1');
  await expect(distribuicao.getByRole('img')).toHaveAccessibleName(
    '75% confirmados, 0% ausentes, 25% sem resposta.',
  );
  await expect(pagina.getByRole('button', { name: 'Ver lista' })).toBeVisible();
  await esperarTelaEstavel(pagina);
  return [];
}

async function prepararB03(pagina: Page): Promise<MascaraRetangulo[]> {
  const browser = pagina.context().browser();
  if (!browser) {
    throw new Error('navegador ausente no roteiro visual de B03');
  }
  const treinoId = await criarSessaoFixa(
    browser,
    TITULO_B03,
    DATA_B03,
    'Ginásio Visual B03',
  );
  await garantirResposta(
    browser,
    'mascCompTitular',
    treinoId,
    'absent',
    'estudos',
    'Prova final da faculdade, saio às 20h30.',
  );
  await garantirResposta(browser, 'mascCompSegundo', treinoId, 'going');
  await garantirResposta(browser, 'mascCompTelefone', treinoId, 'going');

  await entrarNaPagina(pagina, 'adminPrincipal');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  const caminhoDoDetalhe = `/api/admin/treinos/${encodeURIComponent(treinoId)}`;
  await restringirDetalheAoRecorte(pagina, caminhoDoDetalhe);
  await pagina.goto('/admin/treinos?category_id=masc_comp');
  await expect(pagina.getByRole('button', { name: 'Novo treino' })).toBeVisible();
  const chip = pagina.getByRole('button', { name: new RegExp(TITULO_B03) });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(
    pagina.getByRole('region', { name: 'Resumo do treino' }),
  ).toContainText(TITULO_B03);
  await expect(pagina.getByRole('region', { name: 'Resumo do treino' })).toContainText(
    '2 vão',
  );
  await expect(pagina.getByRole('region', { name: 'Resumo do treino' })).toContainText(
    '1 sem resposta',
  );
  await esperarTelaEstavel(pagina);

  const faixa = pagina.getByRole('group', { name: 'Treinos da categoria' });
  const caixa = await faixa.boundingBox();
  if (!caixa) {
    throw new Error('faixa de treinos de B03 sem retângulo para mascarar');
  }
  const margem = 2;
  const x = Math.max(0, Math.floor(caixa.x) - margem);
  const y = Math.max(0, Math.floor(caixa.y) - margem);
  return [
    {
      rotulo: 'faixa horizontal de treinos da categoria (datas relativas à seed)',
      x,
      y,
      width: Math.min(LARGURA_VISUAL - x, Math.ceil(caixa.width) + margem * 2),
      height: Math.min(844 - y, Math.ceil(caixa.height) + margem * 2),
    },
  ];
}

test('visual 4.1 A13: presença do treino em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A13, browser, info, prepararA13);
});

test('visual 4.1 B03: acompanhamento de treinos em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B03, browser, info, prepararB03);
});
