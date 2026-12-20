// Home, Clube e Perfil (tarefa 3.3, change cobertura-e2e-integral): A07/A08,
// A18, A19 e A22 contra a stack descartável real e a massa sintética 1.2.
//
// Leitura somente da massa nas quatro categorias (titulares), diretório e
// ficha recortados pela sessão, destino de WhatsApp observado sem seguir o
// redirect externo nem enviar mensagem, e edição do próprio perfil somente
// em contas descartáveis aprovadas pelo fluxo real (fixtures/identidade.ts):
// nenhum caso muta a conta da massa, para a verificação 1.2 e os pilotos
// visuais continuarem válidos em qualquer ordem da suíte. As contas
// descartáveis da 3.3 são removidas após cada teste. Os cenários de
// empate de treino/etapa, retorno após A13, última cobrança resolvida e
// publicação de agenda dependem dos lotes de Treinos, Ligas, Financeiro e
// Agenda e ficam parciais na matriz (ver web/e2e/matriz/cobertura/).

import { spawnSync } from 'node:child_process';

import { expect, type Page, type Route } from '@playwright/test';

import { limparContasDescartaveisCriadas, registrarContaDescartavel } from './fixtures/cadastros';
import { CONTAS, ETAPAS, TREINO_DISTRIBUICAO } from './fixtures/dados';
import {
  abrirSessaoComCredenciais,
  cadastrarDescartavelNaUi,
  filaDeCadastros,
  lerJsonIdentidade,
  novaIdentidade,
  type IdentidadeDescartavel,
} from './fixtures/identidade';
import { baseUrlDaExecucao, sessaoAtual, testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

test.afterEach(limparContasDescartaveisCriadas);

// ---------------------------------------------------------------------------
// Helpers locais da suíte 3.3
// ---------------------------------------------------------------------------

interface Leitura<T> {
  status: number;
  corpo: T;
}

/** Fetch de mesma origem na sessão do navegador, sem lançar (suporta PATCH). */
async function lerJson<T>(
  pagina: Page,
  metodo: string,
  caminho: string,
  corpo?: unknown,
): Promise<Leitura<T>> {
  return pagina.evaluate(
    async (pedido) => {
      const resposta = await fetch(pedido.caminho, {
        method: pedido.metodo,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: pedido.corpo === undefined ? undefined : JSON.stringify(pedido.corpo),
      });
      const corpoLido: unknown = await resposta.json().catch(() => null);
      return { status: resposta.status, corpo: corpoLido as never };
    },
    { metodo, caminho, corpo },
  );
}

interface PerfilApi {
  athlete: {
    name: string;
    birth_date: string;
    primary_position: string;
    secondary_position: string | null;
    jersey_number: number | null;
    contact_phone: string | null;
  };
  category: { id: string; name: string; gender: string; level: string };
  preferences: { push_training_reminders: boolean; push_league_and_billing: boolean };
  revision: number;
}

async function lerMeuPerfil(pagina: Page): Promise<PerfilApi> {
  const leitura = await lerJson<PerfilApi>(pagina, 'GET', '/api/atleta/meu-perfil');
  expect(leitura.status, 'GET /api/atleta/meu-perfil').toBe(200);
  return leitura.corpo;
}

/** Corpo PATCH válido a partir da ficha atual, com extras quando o caso pede. */
function corpoDeEdicao(perfil: PerfilApi, extras: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    revision: perfil.revision,
    name: perfil.athlete.name,
    birth_date: perfil.athlete.birth_date,
    primary_position: perfil.athlete.primary_position,
    secondary_position: perfil.athlete.secondary_position,
    jersey_number: perfil.athlete.jersey_number,
    contact_phone: perfil.athlete.contact_phone,
    push_training_reminders: perfil.preferences.push_training_reminders,
    push_league_and_billing: perfil.preferences.push_league_and_billing,
    ...extras,
  };
}

/** Vai a /inicio e espera o resumo e os cards da variante fora do carregamento. */
async function irParaInicio(pagina: Page, quantidadeDeCards = 4): Promise<void> {
  await pagina.goto('/inicio');
  await expect(pagina.locator('section[data-variante]')).toBeVisible();
  await pagina.waitForFunction(
    (esperados) => {
      const cards = [...document.querySelectorAll('[data-card]')];
      return cards.length === esperados && cards.every((c) => !(c.textContent ?? '').includes('Carregando'));
    },
    quantidadeDeCards,
    { timeout: 20_000 },
  );
}

/** Mesmo período que formatarPeriodo da Home (dd/MM/aaaa · HHhMM – HHhMM em SP). */
function formatarPeriodoTeste(inicio: string, fim: string | null): string {
  const dia = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'America/Sao_Paulo',
  });
  const hora = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'America/Sao_Paulo',
  });
  const quando = (iso: string) => `${dia.format(new Date(iso))} · ${hora.format(new Date(iso)).replace(':', 'h')}`;
  return fim === null ? quando(inicio) : `${quando(inicio)} – ${hora.format(new Date(fim)).replace(':', 'h')}`;
}

interface ItemProximoApi {
  id: string;
  tipo: string;
  titulo: string;
  inicio: string;
  destino: string;
}

/** O card Agenda mostra exatamente os itens da API, na mesma ordem. */
async function conferirAgendaContraApi(pagina: Page): Promise<ItemProximoApi[]> {
  const leitura = await lerJson<{ itens: ItemProximoApi[] }>(pagina, 'GET', '/api/atleta/agenda/proximos');
  expect(leitura.status, 'GET /api/atleta/agenda/proximos').toBe(200);
  const itens = leitura.corpo.itens;
  expect(itens.length).toBeLessThanOrEqual(3);
  const card = pagina.locator('[data-card="agenda"]');
  if (itens.length === 0) {
    await expect(card).toContainText('Nenhum evento para mostrar.');
  } else {
    await expect(card.locator('li')).toHaveCount(itens.length);
    const ordem = await pagina.evaluate((titulos: string[]) => {
      const textos = [...document.querySelectorAll('[data-card="agenda"] li')].map((e) => e.textContent ?? '');
      return titulos.map((t) => textos.findIndex((x) => x.includes(t)));
    }, itens.map((i) => i.titulo));
    expect(ordem.every((i) => i >= 0), 'todos os títulos da API estão no card').toBe(true);
    expect(ordem, 'ordem do card é a ordem da API').toEqual([...ordem].sort((a, b) => a - b));
  }
  await expect(card.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute('href', '/agenda');
  return itens;
}

// Faixa sintética reservada aos quatro cadastros descartáveis da 3.3, fora
// das usadas pela massa (+5551999990xxx), pelas fixtures
// (+5551998124407, +5551988887777), pelos contatos editados
// (+5551988880777) e pelos telefones aleatórios de novaIdentidade (14
// dígitos sob +55519). Cada rótulo tem um número distinto e determinístico
// nesta execução, então os cadastros não disputam o mesmo identificador.
const CATEGORIA_DESCARTAVEIS_33 = 'fem_comp';

const TELEFONES_DESCARTAVEIS_33: Record<string, string> = {
  'edicao-valida': '+5551960000001',
  validacao: '+5551960000002',
  concorrente: '+5551960000003',
  preferencias: '+5551960000004',
  'heroi-frequencia': '+5551960000005',
  'presenca-card': '+5551960000006',
  'layout-perfil': '+5551960000007',
  'ficha-indicadores': '+5551960000008',
};

const UUID_DESCARTAVEL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Executa SQL apenas no PostgreSQL descartável da execução (mesma trava do preparo 6.2). */
function executarSqlDescartavel(sql: string): void {
  const bruto = process.env.DATABASE_URL;
  if (!bruto) {
    throw new Error('preparo 3.3: DATABASE_URL ausente; rode pelo scripts/testar-e2e.ps1');
  }
  const url = new URL(bruto);
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) || !url.port) {
    throw new Error('preparo 3.3: DATABASE_URL precisa apontar para o PostgreSQL descartável de loopback');
  }
  const usuario = decodeURIComponent(url.username);
  const banco = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/^[A-Za-z0-9_]+$/.test(usuario) || !/^[A-Za-z0-9_]+$/.test(banco)) {
    throw new Error('preparo 3.3: usuário ou banco inesperado em DATABASE_URL');
  }
  const publicacao = `127.0.0.1:${url.port}->5432/tcp`;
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
    throw new Error(`preparo 3.3: falha ao inspecionar contêineres (${listagem.error?.message ?? listagem.stderr})`);
  }
  const candidatos: string[] = [];
  for (const linha of listagem.stdout.split(/\r?\n/)) {
    if (linha.trim() === '') continue;
    const campos = linha.split('\t').map((campo) => campo.trim());
    if (campos.length !== 4) throw new Error('preparo 3.3: saída inesperada do Docker');
    const [id, projeto, servico, portas] = campos;
    if (servico !== 'postgres' || !/^siena-e2e-\d+-[0-9a-f]{8}$/.test(projeto)) continue;
    if (!portas.split(',').map((item) => item.trim()).includes(publicacao)) continue;
    if (!/^[0-9a-f]+$/i.test(id)) {
      throw new Error('preparo 3.3: contêiner PostgreSQL descartável com ID inválido');
    }
    candidatos.push(id);
  }
  if (candidatos.length !== 1) {
    throw new Error(`preparo 3.3: esperado um PostgreSQL descartável em ${publicacao}, achados ${candidatos.length}`);
  }
  const resultado = spawnSync(
    'docker',
    ['exec', '-i', candidatos[0], 'psql', '-X', '-q', '-At', '-U', usuario, '-d', banco, '--no-password', '-v', 'ON_ERROR_STOP=1'],
    { encoding: 'utf8', input: sql, timeout: 30_000, windowsHide: true },
  );
  if (resultado.error || resultado.status !== 0) {
    const detalhe = (resultado.stderr || resultado.stdout || resultado.error?.message || '').trim();
    throw new Error(`preparo 3.3: psql falhou (${String(resultado.status)}): ${detalhe}`);
  }
}

/** Prepara uma sessão encerrada recente com presença confirmada só na conta descartável. */
function prepararFrequenciaDeTreinos(usuarioID: string, email: string): void {
  if (!UUID_DESCARTAVEL.test(usuarioID)) {
    throw new Error('preparo 3.3: usuarioID descartável inválido');
  }
  if (email.includes('\u0000') || email.includes("'")) {
    throw new Error('preparo 3.3: e-mail descartável inválido');
  }
  executarSqlDescartavel(`
DO $$
DECLARE v_id uuid;
BEGIN
  SELECT u.id INTO v_id
    FROM users u
    JOIN athlete_profiles p ON p.user_id = u.id
   WHERE u.id = '${usuarioID}'::uuid
     AND u.email = '${email}'
     AND u.role = 'athlete'
     AND u.status = 'active'
     AND p.category_id = 'fem_comp';
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'conta descartável 3.3 não elegível para frequência';
  END IF;
  UPDATE users SET created_at = now() - interval '30 days' WHERE id = v_id;
  INSERT INTO training_attendance (training_id, athlete_id, status, reason, note, revision)
  VALUES ('e2000000-0000-4000-8000-000000000407'::uuid, v_id, 'going', NULL, NULL, 1)
  ON CONFLICT (training_id, athlete_id) DO UPDATE
     SET status = 'going', reason = NULL, note = NULL,
         revision = training_attendance.revision + 1, updated_at = now();
END $$;
`);
}

function identidadeDa33(rotulo: string): IdentidadeDescartavel {
  const telefone = TELEFONES_DESCARTAVEIS_33[rotulo];
  if (!telefone) {
    throw new Error(`3.3: rótulo sem telefone sintético reservado: ${rotulo}`);
  }
  // O A04 pós-Stitch usa data mascarada dd/mm/aaaa; a fixture central ainda
  // entrega ISO para APIs, então o cadastro pela UI recebe a forma BR.
  return { ...novaIdentidade(rotulo), telefone, nascimento: '15/03/2002' };
}

/**
 * Conta descartável aprovada pelo fluxo real de cadastro + B02. A página do
 * titular continua com a sessão emitida no cadastro, já ativa após a decisão.
 */
async function criarAtletaAprovado(
  page: Page,
  paginaAdmin: Page,
  rotulo: string,
  categoriaId: string,
): Promise<{ identidade: IdentidadeDescartavel; usuarioID: string }> {
  const identidade = identidadeDa33(rotulo);
  registrarContaDescartavel(identidade);
  const usuarioID = await cadastrarDescartavelNaUi(page, identidade, categoriaId);
  registrarContaDescartavel(identidade, usuarioID);
  const fila = await filaDeCadastros(paginaAdmin);
  const cadastro = fila.find((c) => c.user_id === usuarioID);
  expect(cadastro, 'cadastro descartável na fila de B02').toBeTruthy();
  const decisao = await lerJsonIdentidade(
    paginaAdmin,
    'POST',
    `/api/admin/cadastros/${usuarioID}/aprovar`,
    { revision: cadastro?.revision },
  );
  expect(decisao.status, 'aprovação do cadastro descartável').toBe(200);
  await page.goto('/meu-perfil');
  await expect(page.locator('#perfil-nome')).toBeVisible();
  return { identidade, usuarioID };
}

const TITULARES = [
  {
    chave: 'mascCompTitular',
    nome: 'José María Fernández de los Ángeles Júnior',
    posicoes: 'Ponta · Líbero · #7',
    categoriaId: 'masc_comp',
    rotulo: 'Competição · Masculino',
    variante: 'competicao',
  },
  {
    chave: 'mascBaseTitular',
    nome: 'Base Titular Masc',
    posicoes: 'Levantador · Ponta · #1',
    categoriaId: 'masc_base',
    rotulo: 'Base · Masculino',
    variante: 'base',
  },
  {
    chave: 'femCompTitular',
    nome: 'María Clara Rodrigues de Almeida Santos',
    posicoes: 'Oposta · Ponta · #10',
    categoriaId: 'fem_comp',
    rotulo: 'Competição · Feminino',
    variante: 'competicao',
  },
  {
    chave: 'femBaseTitular',
    nome: 'Base Titular Fem',
    posicoes: 'Central · Oposta · #5',
    categoriaId: 'fem_base',
    rotulo: 'Base · Feminino',
    variante: 'base',
  },
] as const;

test.describe('home, clube e perfil 3.3', () => {
  test('3.3 A01 fidelidade da primeira dobra: escudo, apresentação e ações em 390x844', async ({
    paginaVisitante,
  }) => {
    const pagina = paginaVisitante;
    await pagina.setViewportSize({ width: 390, height: 844 });
    await pagina.goto('/');
    const titulo = pagina.getByRole('heading', { name: 'Seu time inteiro na palma da mão.' });
    await expect(titulo).toBeVisible();

    const escudo = pagina.getByRole('img', { name: 'Escudo do A.E. Siena Voleibol' });
    await expect(escudo).toBeVisible();
    const dadosEscudo = await escudo.evaluate((img) => {
      const elemento = img as HTMLImageElement;
      const caixa = elemento.getBoundingClientRect();
      return {
        completo: elemento.complete,
        naturalWidth: elemento.naturalWidth,
        naturalHeight: elemento.naturalHeight,
        largura: caixa.width,
        altura: caixa.height,
        topo: caixa.top,
        base: caixa.bottom,
        centroX: caixa.left + caixa.width / 2,
      };
    });
    expect(dadosEscudo.completo).toBe(true);
    expect(dadosEscudo.naturalWidth).toBeGreaterThanOrEqual(64);
    expect(dadosEscudo.naturalWidth / dadosEscudo.naturalHeight).toBeCloseTo(1, 1);
    expect(dadosEscudo.largura).toBeGreaterThanOrEqual(128);
    expect(Math.abs(dadosEscudo.largura - dadosEscudo.altura)).toBeLessThanOrEqual(1);
    expect(Math.abs(dadosEscudo.centroX - 195)).toBeLessThanOrEqual(12);
    expect(dadosEscudo.topo).toBeGreaterThanOrEqual(0);
    expect(dadosEscudo.base).toBeLessThanOrEqual(844);

    const apresentacao = pagina.getByText('A.E. Siena · desde 2000', { exact: true });
    const chamada = pagina.getByText(
      'Treinos, convocações, agenda e cobranças do Siena Voleibol em um só lugar.',
      { exact: true },
    );
    await expect(apresentacao).toBeVisible();
    await expect(chamada).toBeVisible();

    const entrar = pagina.getByRole('link', { name: 'Entrar', exact: true });
    const google = pagina.getByRole('button', { name: 'Continuar com Google', exact: true });
    const criar = pagina.getByRole('link', { name: 'Criar conta', exact: true });
    await expect(entrar).toHaveAttribute('href', '/login');
    await expect(criar).toHaveAttribute('href', '/cadastro/acesso');
    await expect(google).toBeVisible();
    expect(
      await google.evaluate((botao) => {
        const formulario = botao.closest('form');
        return { action: formulario?.getAttribute('action') ?? null, method: formulario?.getAttribute('method') ?? null };
      }),
    ).toEqual({ action: '/api/auth/google/start', method: 'post' });

    const posicoes: Record<string, { topo: number; base: number; esquerda: number; direita: number; altura: number }> = {};
    for (const [nome, alvo] of [
      ['escudo', escudo],
      ['apresentacao', apresentacao],
      ['titulo', titulo],
      ['chamada', chamada],
      ['entrar', entrar],
      ['google', google],
      ['criar', criar],
    ] as const) {
      const caixa = await alvo.boundingBox();
      expect(caixa, `${nome} com caixa visível`).not.toBeNull();
      if (caixa === null) continue;
      posicoes[nome] = {
        topo: caixa.y,
        base: caixa.y + caixa.height,
        esquerda: caixa.x,
        direita: caixa.x + caixa.width,
        altura: caixa.height,
      };
      expect(caixa.x, `${nome} dentro da largura`).toBeGreaterThanOrEqual(-0.5);
      expect(caixa.x + caixa.width, `${nome} dentro da largura`).toBeLessThanOrEqual(390.5);
      expect(caixa.y, `${nome} na primeira dobra`).toBeGreaterThanOrEqual(0);
      expect(caixa.y + caixa.height, `${nome} na primeira dobra`).toBeLessThanOrEqual(844.5);
      if (nome !== 'escudo' && nome !== 'titulo' && nome !== 'chamada' && nome !== 'apresentacao') {
        expect(caixa.width, `${nome} em formato bloco`).toBeGreaterThanOrEqual(300);
        expect(caixa.height).toBeGreaterThanOrEqual(44);
        const raio = await alvo.evaluate((el) => {
          const cs = getComputedStyle(el);
          return Number.parseFloat(cs.borderTopLeftRadius);
        });
        expect(raio, `${nome} com raio moderado`).toBeGreaterThanOrEqual(8);
        expect(raio, `${nome} com raio moderado`).toBeLessThanOrEqual(20);
      }
    }
    expect(posicoes.apresentacao.topo).toBeGreaterThanOrEqual(posicoes.escudo.base - 1);
    expect(posicoes.titulo.topo).toBeGreaterThanOrEqual(posicoes.apresentacao.base - 1);
    expect(posicoes.chamada.topo).toBeGreaterThanOrEqual(posicoes.titulo.base - 1);
    expect(posicoes.entrar.topo).toBeGreaterThanOrEqual(posicoes.chamada.base - 1);
    expect(posicoes.google.topo).toBeGreaterThanOrEqual(posicoes.entrar.base + 4);
    expect(posicoes.criar.topo).toBeGreaterThanOrEqual(posicoes.google.base + 4);

    const iconeGoogle = google.locator('svg');
    await expect(iconeGoogle).toBeVisible();
    const caixaIcone = await iconeGoogle.boundingBox();
    expect(caixaIcone).not.toBeNull();
    if (caixaIcone !== null) {
      expect(caixaIcone.width).toBeGreaterThanOrEqual(18);
      expect(caixaIcone.width).toBeLessThanOrEqual(24);
      expect(Math.abs(caixaIcone.width - caixaIcone.height)).toBeLessThanOrEqual(1);
    }
  });

  test('3.3 A07 herói: frequência de treinos aparece com barra e percentual', async ({
    page,
    paginaAdmin,
  }) => {
    const { identidade, usuarioID } = await criarAtletaAprovado(
      page,
      paginaAdmin,
      'heroi-frequencia',
      CATEGORIA_DESCARTAVEIS_33,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await irParaInicio(page);
    const semFrequencia = page.locator('section[data-variante]');
    await expect(semFrequencia).toHaveClass(/bg-noite/);
    await expect(semFrequencia).toContainText(identidade.nome);
    await expect(semFrequencia).toContainText('Ponteiro · Líbero · #7');
    await expect(semFrequencia).toContainText('Competição · Feminino');
    await expect(semFrequencia.getByRole('progressbar', { name: 'Frequência em treinos' })).toHaveCount(0);
    await expect(semFrequencia.getByText('Frequência em treinos')).toHaveCount(0);

    prepararFrequenciaDeTreinos(usuarioID, identidade.email);
    await irParaInicio(page);
    const heroi = page.locator('section[data-variante]');
    await expect(heroi).toHaveClass(/bg-noite/);
    await expect(heroi).toContainText(identidade.nome);
    await expect(heroi).toContainText('Ponteiro · Líbero · #7');
    await expect(heroi).toContainText('Competição · Feminino');
    await expect(heroi.getByText('Frequência em treinos', { exact: true })).toBeVisible();
    const barra = heroi.getByRole('progressbar', { name: 'Frequência em treinos' });
    await expect(barra).toBeVisible();
    await expect(barra).toHaveAttribute('aria-valuenow', '100');
    await expect(barra).toHaveAttribute('aria-valuetext', '100%');
    await expect(heroi.getByText('100%', { exact: true })).toBeVisible();
    expect(
      await barra.locator('div').evaluate((el) => getComputedStyle(el).width),
    ).not.toBe('0px');
    const inicio = await lerJson<{ frequencia_treinos_percentual: number }>(page, 'GET', '/api/atleta/inicio');
    expect(inicio.status).toBe(200);
    expect(inicio.corpo.frequencia_treinos_percentual).toBe(100);
  });

  test('3.3 A07 cobrança em aberto: faixa colorida com resumo e link direto a /cobrancas', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;
    await pagina.setViewportSize({ width: 390, height: 844 });
    await irParaInicio(pagina);
    const cobrancas = pagina.locator('[data-card="cobrancas"]');
    await expect(cobrancas).toHaveClass(/bg-carmim-100/);
    await expect(cobrancas).toHaveClass(/border-carmim-200/);
    await expect(cobrancas).toHaveAttribute('href', '/cobrancas');
    await expect(cobrancas).toContainText('Há pendências em seu nome');
    await expect(cobrancas).toContainText('1 cobrança em aberto');
    await expect(cobrancas).toContainText('150,00');
    const estilo = await cobrancas.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { fundo: cs.backgroundColor, borda: cs.borderTopColor };
    });
    expect(estilo.fundo).not.toBe('rgba(0, 0, 0, 0)');
    expect(estilo.fundo).not.toBe(estilo.borda);
  });

  test('3.3 A07 presença: Eu vou e Não vou respondem direto no card do próximo treino', async ({
    page,
    paginaAdmin,
    browser,
  }) => {
    const { identidade } = await criarAtletaAprovado(
      page,
      paginaAdmin,
      'presenca-card',
      CATEGORIA_DESCARTAVEIS_33,
    );
    await irParaInicio(page);
    const treino = page.locator('[data-card="proximo-treino"]');
    await expect(treino).toContainText('Ginásio E2E');
    await expect(treino).toContainText('Aguardando resposta');
    await expect(treino.getByRole('button', { name: 'Eu vou', exact: true })).toBeVisible();
    const naoVou = treino.getByRole('button', { name: 'Não vou', exact: true });
    await expect(naoVou).toBeVisible();
    await naoVou.click();
    const folha = page.getByRole('dialog', { name: 'Justificar ausência' });
    await expect(folha).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(folha).toHaveCount(0);

    await treino.getByRole('button', { name: 'Eu vou', exact: true }).click();
    await expect(page.getByText('Presença confirmada', { exact: true })).toBeVisible();
    await expect(treino).toContainText('Confirmado');
    await expect(treino.getByRole('button', { name: 'Eu vou', exact: true })).toHaveCount(0);
    await expect(treino.getByRole('link', { name: 'Alterar' })).toBeVisible();
    const leitura = await lerJson<{ id: string; resposta: string }>(page, 'GET', '/api/atleta/treinos/proximo');
    expect(leitura.status).toBe(200);
    expect(leitura.corpo.resposta).toBe('going');

    const novaSessao = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
    try {
      await irParaInicio(novaSessao.pagina);
      const treinoNovo = novaSessao.pagina.locator('[data-card="proximo-treino"]');
      await expect(treinoNovo).toContainText('Confirmado');
      await expect(treinoNovo.getByRole('button', { name: 'Eu vou', exact: true })).toHaveCount(0);
    } finally {
      await novaSessao.contexto.close();
    }
  });

  test('3.3 A08 base: Home omite o bloco de etapa de liga e mantém os demais cards', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascBaseTitular');
    const pagina = sessao.pagina;
    await irParaInicio(pagina, 3);
    const resumo = pagina.locator('section[data-variante]');
    await expect(resumo).toHaveAttribute('data-variante', 'base');
    await expect(resumo).toContainText('Base · Masculino');
    const cartoes = await pagina.locator('[data-card]').evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-card')),
    );
    expect(cartoes).toEqual(['cobrancas', 'proximo-treino', 'agenda']);
    await expect(pagina.locator('[data-card="etapa-aberta"]')).toHaveCount(0);
    await expect(pagina.getByRole('heading', { name: 'Etapa aberta' })).toHaveCount(0);
    const texto = await pagina.evaluate(() => document.body.innerText);
    expect(texto).not.toContain('Etapa aberta');
    expect(texto).not.toContain('Etapa E2E');
  });
  test('3.3 Home nas quatro categorias: resumo próprio, categoria da sessão e variante visual', async ({
    abrirPaginaDe,
  }) => {
    for (const titular of TITULARES) {
      const sessao = await abrirPaginaDe(titular.chave);
      const ehBase = titular.variante === 'base';
      await irParaInicio(sessao.pagina, ehBase ? 3 : 4);

      const resumo = sessao.pagina.locator('section[data-variante]');
      await expect(resumo).toHaveAttribute('data-variante', titular.variante);
      await expect(resumo).toContainText(titular.nome);
      await expect(resumo).toContainText(titular.posicoes);
      await expect(resumo).toContainText(titular.rotulo);

      const titulosEsperados = ehBase
        ? ['Cobranças', 'Próximo treino', 'Agenda']
        : ['Cobranças', 'Próximo treino', 'Etapa aberta', 'Agenda'];
      for (const titulo of titulosEsperados) {
        await expect(sessao.pagina.getByRole('heading', { name: titulo })).toBeVisible();
      }
      if (ehBase) {
        await expect(sessao.pagina.getByRole('heading', { name: 'Etapa aberta' })).toHaveCount(0);
        await expect(sessao.pagina.locator('[data-card="etapa-aberta"]')).toHaveCount(0);
      }

      const inicio = await lerJson<{
        athlete: { name: string };
        category: { id: string };
      }>(sessao.pagina, 'GET', '/api/atleta/inicio');
      expect(inicio.status).toBe(200);
      expect(inicio.corpo.category.id).toBe(titular.categoriaId);
      expect(inicio.corpo.athlete.name).toBe(titular.nome);

      const texto = await sessao.pagina.evaluate(() => document.body.innerText);
      for (const outra of TITULARES) {
        if (outra.chave !== titular.chave) {
          expect(texto, `${titular.chave} não vê ${outra.chave}`).not.toContain(outra.nome);
        }
      }
    }
  });

  test('3.3 Home: trocar a categoria no cliente não muda o recorte da sessão', async ({ abrirPaginaDe }) => {
    const sessao = await abrirPaginaDe('femBaseTitular');
    const pagina = sessao.pagina;

    await pagina.goto('/inicio?categoria=masc_comp&category_id=masc_comp');
    await expect(pagina.locator('section[data-variante]')).toHaveAttribute('data-variante', 'base');
    await expect(pagina.locator('section[data-variante]')).toContainText('Base · Feminino');
    await pagina.waitForFunction(
      () => ![...document.querySelectorAll('[data-card]')].some((c) => (c.textContent ?? '').includes('Carregando')),
      undefined,
      { timeout: 20_000 },
    );

    const inicio = await lerJson<{ category: { id: string } }>(
      pagina,
      'GET',
      '/api/atleta/inicio?categoria=masc_comp&category_id=masc_comp',
    );
    expect(inicio.corpo.category.id).toBe('fem_base');

    const clube = await lerJson<{
      category: { id: string };
      athletes: Array<{ name: string }>;
    }>(pagina, 'GET', '/api/atleta/clube/membros?category_id=masc_comp');
    expect(clube.corpo.category.id).toBe('fem_base');
    expect(clube.corpo.athletes.map((a) => a.name)).toContain('Base Titular Fem');
    expect(clube.corpo.athletes.map((a) => a.name)).not.toContain('José María Fernández de los Ángeles Júnior');

    // O próximo treino segue o da própria categoria, não o pedido na URL.
    const proximo = await lerJson<{ id: string } | null>(
      pagina,
      'GET',
      '/api/atleta/treinos/proximo?categoria=masc_comp',
    );
    expect(proximo.corpo).not.toBeNull();
    expect([TREINO_DISTRIBUICAO.distribuicaoId, ...TREINO_DISTRIBUICAO.serieIds]).not.toContain(proximo.corpo?.id);
    await expect(
      pagina.locator('[data-card="proximo-treino"]').getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute(
      'href',
      `/treino?treino=${proximo.corpo?.id}`,
    );
  });

  test('3.3 Home e Clube sem aprovação: pendente vai a A06, visitante ao login e API nega', async ({
    abrirPaginaDe,
    paginaVisitante,
  }) => {
    const pendente = await abrirPaginaDe('mascCompPendente');
    for (const rota of ['/inicio', '/clube', '/notificacoes', '/meu-perfil']) {
      await pendente.pagina.goto(rota);
      await pendente.pagina.waitForURL('**/cadastro/em-analise');
    }
    for (const caminho of ['/api/atleta/inicio', '/api/atleta/clube/membros', '/api/atleta/meu-perfil']) {
      const leitura = await lerJson(pendente.pagina, 'GET', caminho);
      expect(leitura.status, `pendente em ${caminho}`).toBe(403);
    }

    await paginaVisitante.goto('/inicio');
    await paginaVisitante.waitForURL('**/login');
    for (const caminho of ['/api/atleta/inicio', '/api/atleta/meu-perfil']) {
      const leitura = await lerJson(paginaVisitante, 'GET', caminho);
      expect(leitura.status, `visitante em ${caminho}`).toBe(401);
    }
  });

  test('3.3 atalhos da Home: escudo, sino e resumo abrem Clube, Notificações e Meu Perfil', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;
    await irParaInicio(pagina);

    const escudo = pagina.getByRole('link', { name: 'Abrir O Clube' });
    await expect(escudo).toHaveAttribute('href', '/clube');
    await escudo.click();
    await pagina.waitForURL('**/clube');
    await expect(pagina.getByText('Comissão técnica')).toBeVisible();

    await irParaInicio(pagina);
    const sino = pagina.getByRole('link', { name: 'Notificações, 1 não lida' });
    await expect(sino).toHaveAttribute('href', '/notificacoes');
    await sino.click();
    await pagina.waitForURL('**/notificacoes');
    await expect(pagina.getByRole('heading', { name: 'Notificações' })).toBeVisible();

    await irParaInicio(pagina);
    const resumo = pagina.getByRole('link', { name: 'Abrir Meu Perfil' });
    await expect(resumo).toHaveAttribute('href', '/meu-perfil');
    await resumo.click();
    await pagina.waitForURL('**/meu-perfil');
    await expect(pagina.getByRole('heading', { name: 'Meu Perfil' })).toBeVisible();
  });

  test('3.3 Home cards do recorte: cobranças, próximo treino, etapa aberta e agenda conferem com a API', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;

    const inicio = await lerJson<{
      charges: { open: { count: number; total_cents: number }; overdue: { count: number; total_cents: number } };
    }>(pagina, 'GET', '/api/atleta/inicio');
    expect(inicio.corpo.charges).toEqual({
      open: { count: 1, total_cents: 15000 },
      overdue: { count: 0, total_cents: 0 },
    });

    await irParaInicio(pagina);

    // Cobranças: somente a pendência acionável do titular, com destino a A11.
    const cobrancas = pagina.locator('[data-card="cobrancas"]');
    await expect(cobrancas).toHaveAttribute('href', '/cobrancas');
    await expect(cobrancas).toContainText('1 cobrança em aberto');
    await expect(cobrancas).toContainText('150,00');

    // Próximo treino: primeiro futuro elegível da categoria, com a própria resposta.
    const proximo = await lerJson<{ id: string; inicio: string; fim: string | null; local: string; resposta: string }>(
      pagina,
      'GET',
      '/api/atleta/treinos/proximo',
    );
    expect(proximo.status).toBe(200);
    expect([TREINO_DISTRIBUICAO.distribuicaoId, TREINO_DISTRIBUICAO.serieIds[0]]).toContain(proximo.corpo.id);
    expect(proximo.corpo).toMatchObject({ local: 'Ginásio E2E', resposta: 'going' });
    const treino = pagina.locator('[data-card="proximo-treino"]');
    await expect(treino.getByRole('link', { name: 'Próximo treino' })).toHaveAttribute(
      'href',
      `/treino?treino=${proximo.corpo.id}`,
    );
    await expect(treino).toContainText(formatarPeriodoTeste(proximo.corpo.inicio, proximo.corpo.fim));
    await expect(treino).toContainText('Ginásio E2E');
    await expect(treino).toContainText('Confirmado');

    // Etapa aberta: a da categoria com disponibilidade aberta, com a própria resposta.
    const detalhe = await lerJson<{
      titulo: string;
      local: string;
      prazo_disponibilidade: string;
      disponibilidade_aberta: boolean;
      disponibilidade: { disponivel: boolean } | null;
    }>(pagina, 'GET', `/api/atleta/etapas/${ETAPAS.abertaMascComp}`);
    expect(detalhe.status).toBe(200);
    expect(detalhe.corpo).toMatchObject({
      titulo: 'Etapa E2E Aberta Masc Comp',
      local: 'Arena E2E',
      disponibilidade_aberta: true,
      disponibilidade: { disponivel: true },
    });
    const etapa = pagina.locator('[data-card="etapa-aberta"]');
    await expect(etapa).toHaveAttribute('href', `/convocacoes?etapa=${ETAPAS.abertaMascComp}`);
    await expect(etapa).toContainText('Etapa E2E Aberta Masc Comp');
    await expect(etapa).toContainText('Arena E2E');
    await expect(etapa).toContainText(`Responda até ${formatarPeriodoTeste(detalhe.corpo.prazo_disponibilidade, null)}`);
    await expect(etapa).toContainText('Disponível');

    // Agenda: até três itens futuros do recorte, com os destinos da API.
    const itens = await conferirAgendaContraApi(pagina);
    expect(itens.length).toBeGreaterThan(0);
    const hrefs = await pagina.locator('[data-card="agenda"] li a').evaluateAll((els) =>
      els.map((e) => e.getAttribute('href')),
    );
    expect(hrefs).toEqual(itens.map((i) => i.destino));

    // O banner de cobranças abre A11.
    await cobrancas.click();
    await pagina.waitForURL('**/cobrancas');
    await expect(pagina.getByRole('heading', { name: 'Cobranças' })).toBeVisible();
  });

  test('3.3 Home cards vazios: treino e etapa sem dados mostram o estado próprio por categoria', async ({
    abrirPaginaDe,
  }) => {
    const mascBase = await abrirPaginaDe('mascBaseTitular');
    await irParaInicio(mascBase.pagina, 3);
    const proximo = await lerJson<unknown>(mascBase.pagina, 'GET', '/api/atleta/treinos/proximo');
    expect(proximo.corpo).toBeNull();
    await expect(mascBase.pagina.locator('[data-card="proximo-treino"]')).toContainText(
      'Nenhum treino para mostrar.',
    );
    await expect(mascBase.pagina.locator('[data-card="etapa-aberta"]')).toHaveCount(0);
    await expect(mascBase.pagina.getByRole('heading', { name: 'Etapa aberta' })).toHaveCount(0);
    await expect(mascBase.pagina.locator('[data-card="cobrancas"]')).toContainText('Tudo em dia');
    await conferirAgendaContraApi(mascBase.pagina);

    const femBase = await abrirPaginaDe('femBaseTitular');
    await irParaInicio(femBase.pagina, 3);
    await expect(femBase.pagina.locator('[data-card="etapa-aberta"]')).toHaveCount(0);
    await expect(femBase.pagina.getByRole('heading', { name: 'Etapa aberta' })).toHaveCount(0);
    const proximoFem = await lerJson<{ id: string }>(femBase.pagina, 'GET', '/api/atleta/treinos/proximo');
    expect(proximoFem.corpo.id).toBeTruthy();
    await expect(
      femBase.pagina
        .locator('[data-card="proximo-treino"]')
        .getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute(
      'href',
      `/treino?treino=${proximoFem.corpo.id}`,
    );
    await expect(femBase.pagina.locator('[data-card="proximo-treino"]')).toContainText('Confirmado');
    await conferirAgendaContraApi(femBase.pagina);

    // Fora da Base (A07), o card da etapa continua existindo e mostra o vazio próprio.
    const femComp = await abrirPaginaDe('femCompTitular');
    await irParaInicio(femComp.pagina);
    await expect(femComp.pagina.locator('[data-card="etapa-aberta"]')).toContainText(
      'Nenhuma etapa aberta para mostrar.',
    );
  });

  test('3.3 Home falha por card: indisponibilidade com nova tentativa não vira vazio', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;

    const abortar = async (route: Route) => route.abort('failed');
    await pagina.route('**/api/atleta/treinos/proximo', abortar);
    await pagina.route('**/api/atleta/etapas', abortar);
    await pagina.route('**/api/atleta/agenda/proximos', abortar);
    try {
      await pagina.goto('/inicio');
      await expect(pagina.locator('section[data-variante]')).toBeVisible();
      for (const cartao of ['proximo-treino', 'etapa-aberta', 'agenda']) {
        const card = pagina.locator(`[data-card="${cartao}"]`);
        await expect(card).toContainText('Não foi possível carregar este card agora.');
        await expect(card.getByRole('button', { name: 'Tentar novamente' })).toBeVisible();
      }
      // O resumo e o card de cobranças não são derrubados pela falha alheia.
      await expect(pagina.locator('[data-card="cobrancas"]')).toContainText('1 cobrança em aberto');
      await expect(pagina.locator('[data-card="agenda"]').getByRole('link', { name: 'Ver agenda' })).toHaveCount(0);
    } finally {
      await pagina.unroute('**/api/atleta/treinos/proximo', abortar);
      await pagina.unroute('**/api/atleta/etapas', abortar);
      await pagina.unroute('**/api/atleta/agenda/proximos', abortar);
    }

    await pagina.locator('[data-card="proximo-treino"]').getByRole('button', { name: 'Tentar novamente' }).click();
    const proximo = await lerJson<{ id: string }>(pagina, 'GET', '/api/atleta/treinos/proximo');
    expect(proximo.status).toBe(200);
    await expect(
      pagina
        .locator('[data-card="proximo-treino"]')
        .getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute(
      'href',
      `/treino?treino=${proximo.corpo.id}`,
    );
    await pagina.locator('[data-card="etapa-aberta"]').getByRole('button', { name: 'Tentar novamente' }).click();
    await expect(pagina.locator('[data-card="etapa-aberta"]')).toContainText('Etapa E2E Aberta Masc Comp');
    await pagina.locator('[data-card="agenda"]').getByRole('button', { name: 'Tentar novamente' }).click();
    await expect(pagina.locator('[data-card="agenda"]')).not.toContainText('Não foi possível carregar este card agora.');
    await conferirAgendaContraApi(pagina);
  });

  test('3.3 Home falha no resumo: indisponibilidade inicial com nova tentativa, sem dados simulados', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascBaseTitular');
    const pagina = sessao.pagina;
    const abortar = async (route: Route) => route.abort('failed');
    await pagina.route('**/api/atleta/inicio', abortar);
    try {
      await pagina.goto('/inicio');
      await expect(pagina.getByRole('heading', { name: 'Não foi possível carregar sua Home' })).toBeVisible();
      await expect(pagina.locator('main').getByRole('alert')).toHaveText('Tente novamente em instantes.');
      const texto = await pagina.evaluate(() => document.body.innerText);
      expect(texto).not.toContain('Base Titular Masc');
      expect(texto).not.toContain('Tudo em dia');
    } finally {
      await pagina.unroute('**/api/atleta/inicio', abortar);
    }

    await pagina.locator('main').getByRole('button', { name: 'Tentar novamente' }).click();
    await expect(pagina.locator('section[data-variante]')).toContainText('Base Titular Masc');
  });

  test('3.3 A18 diretório: busca por nome, filtro por posição secundária e comissão separada', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;
    await pagina.goto('/clube');
    await expect(pagina.getByText('Comissão técnica')).toBeVisible();
    const comissao = pagina.locator('section[aria-labelledby="titulo-comissao"]');
    await expect(comissao).toContainText('Comissão E2E Compartilhada');
    await expect(comissao).toContainText('Auxiliar técnico');
    await expect(comissao).toContainText('Auxiliar E2E Masc Comp');
    await expect(comissao).not.toContainText('Comissão E2E Fem Base');

    await expect(pagina.getByText('Categoria atual ·')).toBeVisible();
    await expect(pagina.locator('header')).toContainText('Masculino Competição');
    for (const nome of ['Rafael Souza Lima', 'Caio Menezes Rocha', 'Google Masc Comp']) {
      await expect(pagina.getByRole('link', { name: new RegExp(nome) })).toBeVisible();
    }
    await expect(pagina.getByText('4 de 4')).toBeVisible();
    const texto = await pagina.evaluate(() => document.body.innerText);
    expect(texto).not.toContain('María Clara Rodrigues de Almeida Santos');
    expect(texto).not.toContain('Pedro Pendente Masc Comp');
    expect(texto).not.toContain('Rui Recusado Masc Comp');
    expect(texto).not.toContain('999990111');

    const busca = pagina.getByLabel('Buscar atleta');
    await busca.fill('rafael');
    await expect(pagina.getByRole('link', { name: /Rafael Souza Lima/ })).toBeVisible();
    await expect(pagina.getByRole('link', { name: /Caio Menezes Rocha/ })).toBeHidden();
    await expect(pagina.getByText('1 de 4')).toBeVisible();
    await expect(comissao).toContainText('Auxiliar E2E Masc Comp');

    await busca.fill('');
    const grupo = pagina.getByRole('group', { name: 'Filtrar por posição' });
    // Líbero é a posição secundária do titular em masc_comp: o filtro acha o vínculo secundário.
    await grupo.getByRole('button', { name: 'Líbero', exact: true }).click();
    await expect(pagina.getByRole('link', { name: /José María Fernández/ })).toBeVisible();
    await expect(pagina.getByRole('link', { name: /Rafael Souza Lima/ })).toBeHidden();
    await expect(pagina.getByText('1 de 4')).toBeVisible();

    await busca.fill('caio');
    await expect(pagina.getByText('Nenhum atleta encontrado para esta busca.')).toBeVisible();
    await expect(comissao).toContainText('Comissão E2E Compartilhada');
    await pagina.getByRole('button', { name: 'Limpar busca e filtro' }).click();
    await expect(busca).toHaveValue('');
    await expect(grupo.getByRole('button', { name: 'Todas' })).toHaveAttribute('aria-pressed', 'true');
    await expect(pagina.getByText('4 de 4')).toBeVisible();
  });

  test('3.3 A18 cabeçalho institucional e nomes completos legíveis em 390x844', async ({ abrirPaginaDe }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;
    await pagina.setViewportSize({ width: 390, height: 844 });
    await pagina.goto('/clube');
    await expect(pagina.getByText('Comissão técnica')).toBeVisible();

    const leitura = await lerJson<{
      cidade: string;
      ano_fundacao: number;
      total_membros_clube: number;
      athletes: Array<{ name: string }>;
      staff: Array<{ name: string }>;
    }>(pagina, 'GET', '/api/atleta/clube/membros');
    expect(leitura.status).toBe(200);
    expect(leitura.corpo.cidade).toBe('Porto Alegre');
    expect(leitura.corpo.ano_fundacao).toBe(2000);
    const total = leitura.corpo.total_membros_clube;
    expect(total).toBeGreaterThan(0);
    const textoInstitucional = `${leitura.corpo.cidade} · desde ${leitura.corpo.ano_fundacao} · ${total} ${
      total === 1 ? 'membro' : 'membros'
    }`;
    await expect(pagina.locator('header')).toContainText(textoInstitucional);
    await expect(pagina.locator('header').getByRole('heading', { name: 'A.E. Siena Voleibol' })).toBeVisible();
    await expect(pagina.locator('header')).toContainText('Categoria atual · Masculino Competição');

    const secoes = [
      {
        nome: 'atletas',
        secao: pagina.locator('section[aria-labelledby="titulo-atletas"]'),
        nomes: leitura.corpo.athletes.map((membro) => membro.name),
      },
      {
        nome: 'comissão',
        secao: pagina.locator('section[aria-labelledby="titulo-comissao"]'),
        nomes: leitura.corpo.staff.map((membro) => membro.name),
      },
    ];
    for (const grupo of secoes) {
      expect(grupo.nomes.length, `${grupo.nome} com membros na API`).toBeGreaterThan(0);
      for (const nome of grupo.nomes) {
        const alvo = grupo.secao.getByText(nome, { exact: true }).first();
        await expect(alvo, `${nome} visível em ${grupo.nome}`).toBeVisible();
        const medidas = await alvo.evaluate((el) => {
          const cs = getComputedStyle(el);
          const caixa = el.getBoundingClientRect();
          const intervalo = document.createRange();
          intervalo.selectNodeContents(el);
          const retangulos = [...intervalo.getClientRects()]
            .filter((r) => r.width > 0 && r.height > 0)
            .map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
          return {
            texto: el.textContent,
            whiteSpace: cs.whiteSpace,
            textOverflow: cs.textOverflow,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            caixa: { left: caixa.left, right: caixa.right, top: caixa.top, bottom: caixa.bottom },
            retangulos,
          };
        });
        expect(medidas.texto, `${nome} completo no DOM`).toBe(nome);
        expect(medidas.whiteSpace, `${nome} sem nowrap`).not.toBe('nowrap');
        expect(medidas.textOverflow, `${nome} sem elipse`).not.toBe('ellipsis');
        expect(medidas.scrollWidth, `${nome} sem corte horizontal`).toBeLessThanOrEqual(medidas.clientWidth + 1);
        expect(medidas.scrollHeight, `${nome} sem corte vertical`).toBeLessThanOrEqual(medidas.clientHeight + 1);
        expect(medidas.caixa.left, `${nome} dentro da tela`).toBeGreaterThanOrEqual(-0.5);
        expect(medidas.caixa.right, `${nome} dentro da tela`).toBeLessThanOrEqual(390.5);
        expect(medidas.retangulos.length, `${nome} com glifos medidos`).toBeGreaterThan(0);
        for (const retangulo of medidas.retangulos) {
          expect(retangulo.left, `${nome} sem corte à esquerda`).toBeGreaterThanOrEqual(-0.5);
          expect(retangulo.right, `${nome} sem corte à direita`).toBeLessThanOrEqual(390.5);
          expect(retangulo.right, `${nome} dentro do bloco`).toBeLessThanOrEqual(medidas.caixa.right + 1);
          expect(retangulo.bottom, `${nome} dentro do bloco`).toBeLessThanOrEqual(medidas.caixa.bottom + 1);
        }
        if (nome === 'José María Fernández de los Ángeles Júnior') {
          const linhas = new Set(medidas.retangulos.map((r) => Math.round(r.top)));
          expect(linhas.size, 'nome longo quebra em linhas em vez de truncar').toBeGreaterThan(1);
        }
      }
    }
  });

  test('3.3 A19 ficha: campos limitados por tipo e 404 uniforme fora do recorte', async ({ abrirPaginaDe }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;
    await pagina.goto('/clube');
    await expect(pagina.getByText('Comissão técnica')).toBeVisible();

    const gatilhoCaio = pagina.getByRole('link', { name: /Caio Menezes Rocha/ });
    await gatilhoCaio.focus();
    await gatilhoCaio.click();
    const dialogoCaio = pagina.getByRole('dialog', { name: 'Ficha do membro' });
    await expect(dialogoCaio).toBeVisible();
    await expect(pagina).toHaveURL(/\/clube$/);
    await expect(dialogoCaio.getByRole('heading', { name: 'Caio Menezes Rocha' })).toBeVisible();
    await expect(dialogoCaio).toContainText('Masculino Competição');
    await expect(dialogoCaio).toContainText('Central · Oposto');
    await expect(dialogoCaio.getByText('Camisa')).toBeVisible();
    await expect(dialogoCaio.getByText('12', { exact: true })).toBeVisible();
    await expect(dialogoCaio.getByText('Aniversário em 02/11')).toBeVisible();

    const ficha = await lerJson<{ member: Record<string, unknown> }>(
      pagina,
      'GET',
      `/api/atleta/clube/membros/atleta/${CONTAS.mascCompTelefone.id}`,
    );
    expect(ficha.status).toBe(200);
    expect(Object.keys(ficha.corpo.member).sort()).toEqual(
      [
        'birth_day',
        'birth_month',
        'category',
        'has_whatsapp_contact',
        'id',
        'jersey_number',
        'name',
        'primary_position',
        'secondary_position',
        'frequencia_treinos_percentual',
        'total_convocacoes',
        'ano_entrada',
      ].sort(),
    );
    const bruto = JSON.stringify(ficha.corpo);
    expect(bruto).not.toContain('contact_phone');
    expect(bruto).not.toContain('@siena.invalid');
    expect(bruto).not.toContain('2001');
    expect(bruto).not.toContain('999990113');
    expect(bruto).not.toContain('wa.me');

    await pagina.keyboard.press('Escape');
    await expect(dialogoCaio).toHaveCount(0);
    await expect(gatilhoCaio).toBeFocused();
    await expect(pagina.getByText('Comissão técnica')).toBeVisible();

    const gatilhoComissao = pagina.getByRole('link', { name: /Comissão E2E Compartilhada/ });
    await gatilhoComissao.click();
    const dialogoComissao = pagina.getByRole('dialog', { name: 'Ficha do membro' });
    await expect(dialogoComissao).toBeVisible();
    await expect(dialogoComissao).toContainText('Função');
    await expect(dialogoComissao).toContainText('Técnico');
    await expect(dialogoComissao.getByText(/Aniversário em/)).toHaveCount(0);
    await expect(dialogoComissao.getByRole('link', { name: /WhatsApp/ })).toHaveCount(0);
    await pagina.keyboard.press('Escape');
    await expect(dialogoComissao).toHaveCount(0);

    await pagina.goto(`/clube/membros/atleta/${CONTAS.mascCompSegundo.id}`);
    await expect(pagina.locator('main')).not.toContainText('Camisa');

    // Fora do recorte: outra categoria, pendente, recusado e inexistente têm o mesmo 404.
    const idsFora = [
      CONTAS.femCompTitular.id,
      CONTAS.mascCompPendente.id,
      CONTAS.mascCompRecusado.id,
      'e2000000-0000-4000-8000-000000000999',
    ];
    const corpos: unknown[] = [];
    for (const id of idsFora) {
      const leitura = await lerJson(pagina, 'GET', `/api/atleta/clube/membros/atleta/${id}`);
      expect(leitura.status, `ficha fora do recorte ${id}`).toBe(404);
      corpos.push(leitura.corpo);
    }
    for (const corpo of corpos) {
      expect(corpo).toEqual(corpos[0]);
    }

    await pagina.goto(`/clube/membros/atleta/${CONTAS.femCompTitular.id}`);
    await expect(pagina.getByRole('heading', { name: 'Membro não encontrado' })).toBeVisible();
    await expect(pagina.getByText('Essa ficha não está disponível na sua categoria.')).toBeVisible();
    await pagina.getByRole('link', { name: 'Voltar ao diretório' }).click();
    await pagina.waitForURL('**/clube');
  });

  test('3.3 A19 WhatsApp: destino observado sem envio com contato e botão ausente sem contato', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;
    const contexto = sessao.contexto;
    const caminhoWhatsapp = `/api/atleta/clube/membros/atleta/${CONTAS.mascCompTelefone.id}/whatsapp`;

    await pagina.goto(`/clube/membros/atleta/${CONTAS.mascCompTelefone.id}`);
    const botao = pagina.getByRole('link', { name: 'Mandar mensagem no WhatsApp' });
    await expect(botao).toBeVisible();
    await expect(botao).toHaveAttribute('href', caminhoWhatsapp);
    const html = await pagina.evaluate(() => document.documentElement.innerHTML);
    expect(html).not.toContain('999990113');
    expect(html).not.toContain('wa.me/551');

    const destino = await contexto.request.get(caminhoWhatsapp, { maxRedirects: 0 });
    expect(destino.status()).toBe(302);
    expect(destino.headers()['location']).toBe('https://wa.me/5551999990113');
    expect(destino.headers()['referrer-policy']).toBe('no-referrer');

    // Sem contato cadastrado, o botão não existe e o destino direto é o 404 uniforme.
    await pagina.goto(`/clube/membros/atleta/${CONTAS.mascCompSegundo.id}`);
    await expect(pagina.getByRole('heading', { name: 'Rafael Souza Lima' })).toBeVisible();
    await expect(pagina.getByRole('link', { name: /WhatsApp/ })).toHaveCount(0);
    const semContato = await contexto.request.get(
      `/api/atleta/clube/membros/atleta/${CONTAS.mascCompSegundo.id}/whatsapp`,
      { maxRedirects: 0 },
    );
    expect(semContato.status()).toBe(404);
    const inacessivel = await contexto.request.get(
      `/api/atleta/clube/membros/atleta/${CONTAS.femCompTitular.id}/whatsapp`,
      { maxRedirects: 0 },
    );
    expect(inacessivel.status()).toBe(404);

    // Clique real: a navegação externa é observada e abortada localmente, sem envio.
    await pagina.goto(`/clube/membros/atleta/${CONTAS.mascCompTelefone.id}`);
    await expect(pagina.getByRole('link', { name: 'Mandar mensagem no WhatsApp' })).toBeVisible();
    await contexto.route('https://wa.me/**', async (route) => route.abort('blockedbyclient'));
    try {
      const observada = contexto.waitForEvent('request', {
        predicate: (requisicao) => new URL(requisicao.url()).hostname === 'wa.me',
        timeout: 15_000,
      });
      await pagina.getByRole('link', { name: 'Mandar mensagem no WhatsApp' }).click();
      const requisicao = await observada;
      expect(requisicao.url()).toBe('https://wa.me/5551999990113');
    } finally {
      await contexto.unroute('https://wa.me/**');
    }
  });

  test('3.3 A19 folha: ficha abre em bottom sheet sobre o diretório com foco preso e Escape devolve ao card', async ({
    abrirPaginaDe,
  }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;
    await pagina.setViewportSize({ width: 390, height: 844 });
    await pagina.goto('/clube');
    await expect(pagina.getByText('Comissão técnica')).toBeVisible();
    const gatilho = pagina.getByRole('link', { name: /Caio Menezes Rocha/ });
    await expect(gatilho).toBeVisible();
    await gatilho.focus();
    await gatilho.click();

    const dialogo = pagina.getByRole('dialog', { name: 'Ficha do membro' });
    await expect(dialogo).toBeVisible();
    await expect(pagina).toHaveURL(/\/clube$/);
    await expect(dialogo.getByRole('heading', { name: 'Caio Menezes Rocha' })).toBeVisible();
    await expect(pagina.locator('section[aria-labelledby="titulo-atletas"]')).toBeVisible();
    await expect
      .poll(
        async () => {
          const caixa = await dialogo.boundingBox();
          return caixa === null ? Number.POSITIVE_INFINITY : caixa.y + caixa.height;
        },
        { message: 'folha assentada na base da viewport' },
      )
      .toBeLessThanOrEqual(844.5);
    const caixa = await dialogo.boundingBox();
    expect(caixa, 'folha com caixa visível').not.toBeNull();
    if (caixa !== null) {
      expect(caixa.width, 'folha ocupa a largura mobile').toBeGreaterThanOrEqual(380);
      expect(caixa.y + caixa.height, 'folha encostada na base').toBeGreaterThanOrEqual(843);
      expect(caixa.y + caixa.height, 'folha dentro da viewport').toBeLessThanOrEqual(844.5);
      expect(caixa.y, 'folha cobre a parte inferior').toBeGreaterThan(0);
    }
    expect(await pagina.evaluate(() => document.body.style.overflow)).toBe('hidden');

    const focoDentroDoDialogo = () =>
      pagina.evaluate(() => {
        const painel = document.querySelector('[role="dialog"]');
        const ativo = document.activeElement;
        return painel !== null && ativo !== null && painel.contains(ativo);
      });
    await expect.poll(focoDentroDoDialogo).toBe(true);
    await expect(dialogo.getByRole('button', { name: 'Fechar' })).toBeFocused();
    await pagina.keyboard.press('Shift+Tab');
    await expect(dialogo.getByRole('button', { name: 'Voltar ao diretório' })).toBeFocused();
    expect(await focoDentroDoDialogo()).toBe(true);
    await pagina.keyboard.press('Tab');
    await expect(dialogo.getByRole('button', { name: 'Fechar' })).toBeFocused();

    await pagina.keyboard.press('Escape');
    await expect(dialogo).toHaveCount(0);
    await expect(pagina).toHaveURL(/\/clube$/);
    await expect(gatilho).toBeFocused();
    expect(await pagina.evaluate(() => document.body.style.overflow)).not.toBe('hidden');

    await pagina.goto(`/clube/membros/atleta/${CONTAS.mascCompTelefone.id}`);
    await expect(pagina.getByRole('heading', { name: 'Caio Menezes Rocha' })).toBeVisible();
    await expect(pagina.getByRole('dialog')).toHaveCount(0);
    await expect(pagina.getByRole('link', { name: 'Voltar ao diretório' })).toHaveAttribute('href', '/clube');
  });

  test('3.3 A19 indicadores: frequência, convocações e ano de entrada aparecem sem expor nascimento ou contato', async ({
    page,
    paginaAdmin,
  }) => {
    const { identidade, usuarioID } = await criarAtletaAprovado(
      page,
      paginaAdmin,
      'ficha-indicadores',
      CATEGORIA_DESCARTAVEIS_33,
    );
    prepararFrequenciaDeTreinos(usuarioID, identidade.email);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/clube');
    await expect(page.getByText('Comissão técnica')).toBeVisible();
    const link = page.getByRole('link').filter({ hasText: identidade.nome }).first();
    await expect(link).toBeVisible();
    await link.click();

    const dialogo = page.getByRole('dialog', { name: 'Ficha do membro' });
    await expect(dialogo).toBeVisible();
    await expect(dialogo.getByRole('heading', { name: identidade.nome })).toBeVisible();
    const leitura = await lerJson<{
      member: {
        name: string;
        category: { name: string };
        primary_position: string;
        secondary_position: string | null;
        jersey_number: number | null;
        birth_day: number;
        birth_month: number;
        has_whatsapp_contact: boolean;
        frequencia_treinos_percentual: number | null;
        total_convocacoes: number | null;
        ano_entrada: number | null;
      };
    }>(page, 'GET', `/api/atleta/clube/membros/atleta/${usuarioID}`);
    expect(leitura.status).toBe(200);
    const membro = leitura.corpo.member;
    expect(membro).toMatchObject({
      name: identidade.nome,
      primary_position: 'Ponteiro',
      secondary_position: 'Líbero',
      jersey_number: 7,
      birth_day: 15,
      birth_month: 3,
      has_whatsapp_contact: true,
      frequencia_treinos_percentual: 100,
      total_convocacoes: 0,
    });
    expect(membro.ano_entrada).toEqual(expect.any(Number));
    expect(membro.ano_entrada).toBeGreaterThanOrEqual(2025);

    await expect(dialogo).toContainText(membro.category.name);
    await expect(dialogo).toContainText('Ponteiro · Líbero');
    await expect(dialogo.getByText('Camisa', { exact: true })).toBeVisible();
    await expect(dialogo.getByText('7', { exact: true })).toBeVisible();
    await expect(dialogo.getByText('Aniversário em 15/03', { exact: true })).toBeVisible();
    await expect(dialogo.getByText('100%', { exact: true })).toBeVisible();
    await expect(dialogo.getByText('Frequência', { exact: true })).toBeVisible();
    await expect(dialogo.getByText('Convocações', { exact: true })).toBeVisible();
    await expect(dialogo.getByText('0', { exact: true })).toBeVisible();
    await expect(dialogo.getByText(String(membro.ano_entrada), { exact: true })).toBeVisible();
    await expect(dialogo.getByText('No Siena desde', { exact: true })).toBeVisible();
    await expect(dialogo.getByRole('link', { name: 'Mandar mensagem no WhatsApp' })).toBeVisible();

    const texto = await dialogo.innerText();
    expect(texto).not.toContain('2002');
    expect(texto).not.toContain('15/03/2002');
    expect(texto).not.toContain(identidade.email);
    expect(texto).not.toContain(identidade.telefone);
    const html = await dialogo.evaluate((el) => el.innerHTML);
    const digitosDoTelefone = identidade.telefone.replace(/\D/g, '');
    expect(html).not.toContain(identidade.telefone);
    expect(html).not.toContain(digitosDoTelefone);
    expect(html).not.toContain(digitosDoTelefone.slice(-9));
    const bruto = JSON.stringify(leitura.corpo);
    expect(bruto).not.toContain('birth_date');
    expect(bruto).not.toContain('2002-03-15');
    expect(bruto).not.toContain('email');
    expect(bruto).not.toContain(identidade.telefone);
    expect(bruto).not.toContain('@siena.invalid');
  });

  test('3.3 A22 edição válida: persiste em nova sessão e projeta na Home e na ficha do Clube', async ({
    page,
    paginaAdmin,
    browser,
    abrirPaginaDe,
  }) => {
    const { identidade, usuarioID } = await criarAtletaAprovado(
      page,
      paginaAdmin,
      'edicao-valida',
      CATEGORIA_DESCARTAVEIS_33,
    );
    const antes = await lerMeuPerfil(page);
    expect(antes.athlete).toMatchObject({
      name: identidade.nome,
      birth_date: '2002-03-15',
      primary_position: 'Ponteiro',
      secondary_position: 'Líbero',
      jersey_number: 7,
      contact_phone: identidade.telefone,
    });
    expect(antes.athlete.contact_phone, 'contato inicial copiado do telefone do cadastro').toBe(
      identidade.telefone,
    );
    await expect(page.locator('#perfil-nascimento')).toHaveValue('15/03/2002');
    await expect(page.locator('#perfil-nascimento')).toHaveAttribute('placeholder', 'dd/mm/aaaa');

    const novoNome = `${identidade.nome} Editado`;
    await page.locator('#perfil-nome').fill(novoNome);
    await page.locator('#perfil-nascimento').fill('20/07/2001');
    await page.locator('#perfil-contato').fill('(51) 98888-0777');
    await page.locator('#perfil-posicao-principal').selectOption({ label: 'Central' });
    await page.locator('#perfil-posicao-secundaria').selectOption({ label: 'Oposto' });
    await page.locator('#perfil-camisa').fill('21');
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Alterações salvas')).toBeVisible();

    const depois = await lerMeuPerfil(page);
    expect(depois.revision).toBe(antes.revision + 1);
    expect(depois.athlete.contact_phone, 'o contato editado realmente substituiu o inicial').not.toBe(
      antes.athlete.contact_phone,
    );
    expect(depois.athlete).toEqual({
      name: novoNome,
      birth_date: '2001-07-20',
      primary_position: 'Central',
      secondary_position: 'Oposto',
      jersey_number: 21,
      contact_phone: '+5551988880777',
    });

    // Nova sessão com o mesmo identificador de login: o contato editado não o troca.
    const novaSessao = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
    try {
      await novaSessao.pagina.goto('/meu-perfil');
      await expect(novaSessao.pagina.locator('#perfil-nome')).toHaveValue(novoNome);
      await expect(novaSessao.pagina.locator('#perfil-nascimento')).toHaveValue('20/07/2001');
      await expect(novaSessao.pagina.locator('#perfil-contato')).toHaveValue('(51) 98888-0777');
      await expect(novaSessao.pagina.locator('#perfil-camisa')).toHaveValue('21');

      await irParaInicio(novaSessao.pagina);
      const resumo = novaSessao.pagina.locator('section[data-variante]');
      await expect(resumo).toContainText(novoNome);
      await expect(resumo).toContainText('Central · Oposto · #21');
      await expect(resumo).toContainText('Competição · Feminino');
    } finally {
      await novaSessao.contexto.close();
    }

    const outra = await abrirPaginaDe('femCompTitular');
    await outra.pagina.goto(`/clube/membros/atleta/${usuarioID}`);
    await expect(outra.pagina.getByRole('heading', { name: novoNome })).toBeVisible();
    await expect(outra.pagina.locator('main')).toContainText('Central · Oposto');
    await expect(outra.pagina.locator('main').getByText('21', { exact: true })).toBeVisible();
    await expect(outra.pagina.getByText('Aniversário em 20/07')).toBeVisible();
    const destino = await outra.contexto.request.get(
      `/api/atleta/clube/membros/atleta/${usuarioID}/whatsapp`,
      { maxRedirects: 0 },
    );
    expect(destino.status()).toBe(302);
    expect(destino.headers()['location']).toBe('https://wa.me/5551988880777');
  });

  test('3.3 A22 validação e proteção: dados inválidos, outra conta e campos protegidos não gravam', async ({
    page,
    paginaAdmin,
    abrirPaginaDe,
  }) => {
    const { usuarioID } = await criarAtletaAprovado(
      page,
      paginaAdmin,
      'validacao',
      CATEGORIA_DESCARTAVEIS_33,
    );
    const original = await lerMeuPerfil(page);

    await page.locator('#perfil-camisa').fill('123');
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.locator('#erro-perfil-camisa')).toContainText('Informe um número de camisa entre 0 e 99.');

    await page.locator('#perfil-camisa').fill('7');
    await page.locator('#perfil-nascimento').fill('31/02/2000');
    await page.locator('#perfil-nome').fill('Nome Não Deve Gravar E2E');
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.locator('#perfil-nascimento-erro')).toContainText(
      'Informe uma data de nascimento válida.',
    );
    await expect(page.locator('#perfil-nascimento')).toHaveAttribute('aria-invalid', 'true');
    const preservadoData = await lerMeuPerfil(page);
    expect(preservadoData.athlete.birth_date).toBe(original.athlete.birth_date);
    expect(preservadoData.athlete.name).toBe(original.athlete.name);
    expect(preservadoData.revision).toBe(original.revision);

    await page.locator('#perfil-nascimento').fill('15/03/2002');
    await page.locator('#perfil-contato').fill('123');
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.locator('#erro-perfil-contato')).toContainText('Informe um celular válido com DDD.');
    await expect(page.locator('#perfil-contato')).toHaveAttribute('aria-invalid', 'true');

    const preservado = await lerMeuPerfil(page);
    expect(preservado.athlete.name).toBe(original.athlete.name);
    expect(preservado.athlete.contact_phone).toBe(original.athlete.contact_phone);
    expect(preservado.revision).toBe(original.revision);

    // Campos fora da lista fechada (outra conta, categoria, papel) são recusados pelo corpo.
    const protegidos = await lerJson(
      page,
      'PATCH',
      '/api/atleta/meu-perfil',
      corpoDeEdicao(original, {
        user_id: CONTAS.mascCompTitular.id,
        category_id: 'masc_comp',
        category: 'masc_comp',
        role: 'admin',
        status: 'active',
        email: 'outra-conta@siena.invalid',
      }),
    );
    expect(protegidos.status).toBe(400);

    // A troca direta por outra conta não tem rota: mesmo 404 de recurso inexistente.
    const porOutraConta = await lerJson(
      page,
      'PATCH',
      `/api/atleta/meu-perfil/${CONTAS.mascCompTitular.id}`,
      corpoDeEdicao(original),
    );
    expect(porOutraConta.status).toBe(404);

    // Origem alheia não altera a ficha, como nas demais mutações.
    const base = baseUrlDaExecucao();
    const origemAlheia = await page.context().request.patch(`${base}/api/atleta/meu-perfil`, {
      data: corpoDeEdicao(original, { name: 'Nome Via Origem Alheia' }),
      headers: { Origin: 'https://fora-do-app.invalid' },
    });
    expect(origemAlheia.status()).toBe(403);

    const intacto = await lerMeuPerfil(page);
    expect(intacto).toEqual(original);
    expect(await sessaoAtual(page)).toMatchObject({ user_id: usuarioID, status: 'active' });

    // A conta alheia citada nas tentativas segue com a própria ficha intacta.
    const titular = await abrirPaginaDe('mascCompTitular');
    const dela = await lerMeuPerfil(titular.pagina);
    expect(dela.athlete.name).toBe('José María Fernández de los Ángeles Júnior');
    expect(dela.category.id).toBe('masc_comp');
  });

  test('3.3 A22 edição concorrente: revisão vencida pede recarga e preserva o último salvamento válido', async ({
    page,
    paginaAdmin,
    browser,
  }) => {
    const { identidade } = await criarAtletaAprovado(
      page,
      paginaAdmin,
      'concorrente',
      CATEGORIA_DESCARTAVEIS_33,
    );

    const sessaoA = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
    const sessaoB = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
    try {
      await sessaoA.pagina.goto('/meu-perfil');
      await expect(sessaoA.pagina.locator('#perfil-nome')).toBeVisible();
      await sessaoB.pagina.goto('/meu-perfil');
      await expect(sessaoB.pagina.locator('#perfil-nome')).toBeVisible();

      const nomeVencedor = `${identidade.nome} Vencedor`;
      await sessaoA.pagina.locator('#perfil-nome').fill(nomeVencedor);
      await sessaoA.pagina.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(sessaoA.pagina.getByText('Alterações salvas')).toBeVisible();

      await sessaoB.pagina.locator('#perfil-nome').fill(`${identidade.nome} Perdedor`);
      await sessaoB.pagina.locator('#perfil-camisa').fill('33');
      await sessaoB.pagina.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(sessaoB.pagina.getByText(/Este perfil foi alterado em outro dispositivo/)).toBeVisible();
      await expect(sessaoB.pagina.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled();

      const vencedor = await lerMeuPerfil(sessaoB.pagina);
      expect(vencedor.athlete.name).toBe(nomeVencedor);
      expect(vencedor.athlete.jersey_number).toBe(7);

      await sessaoB.pagina.getByRole('button', { name: 'Recarregar dados' }).click();
      await expect(sessaoB.pagina.locator('#perfil-nome')).toHaveValue(nomeVencedor);
      await expect(sessaoB.pagina.locator('#perfil-camisa')).toHaveValue('7');

      await sessaoB.pagina.locator('#perfil-camisa').fill('44');
      await sessaoB.pagina.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(sessaoB.pagina.getByText('Alterações salvas')).toBeVisible();
      const final = await lerMeuPerfil(sessaoA.pagina);
      expect(final.athlete).toMatchObject({ name: nomeVencedor, jersey_number: 44 });
    } finally {
      await sessaoA.contexto.close();
      await sessaoB.contexto.close();
    }
  });

  test('3.3 A22 layout: preferências e Sair da conta ficam acima da barra inferior em 390x844', async ({
    page,
    paginaAdmin,
  }) => {
    await criarAtletaAprovado(page, paginaAdmin, 'layout-perfil', CATEGORIA_DESCARTAVEIS_33);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#perfil-nome')).toBeVisible();
    await expect(page.locator('#perfil-nascimento')).toHaveValue('15/03/2002');
    await expect(page.locator('#perfil-nascimento')).toHaveAttribute('placeholder', 'dd/mm/aaaa');

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() =>
      page.evaluate(
        () => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1,
      ),
    ).toBe(true);
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    await expect(nav).toBeVisible();
    const caixaNav = await nav.boundingBox();
    expect(caixaNav, 'barra inferior visível').not.toBeNull();
    if (caixaNav === null) return;
    expect(caixaNav.y + caixaNav.height, 'barra inferior no rodapé da viewport').toBeGreaterThanOrEqual(842);
    expect(caixaNav.y + caixaNav.height, 'barra inferior dentro da viewport').toBeLessThanOrEqual(844.5);

    const controles = [
      ['Lembretes de treino', page.locator('#perfil-lembrete-treino')],
      ['Liga e cobranças', page.locator('#perfil-liga-cobranca')],
      ['Sair da conta', page.getByRole('button', { name: 'Sair da conta' })],
    ] as const;
    for (const [nome, controle] of controles) {
      await expect(controle, `${nome} visível`).toBeVisible();
      const caixa = await controle.boundingBox();
      expect(caixa, `${nome} com caixa`).not.toBeNull();
      if (caixa === null) continue;
      expect(caixa.y, `${nome} dentro da viewport`).toBeGreaterThanOrEqual(0);
      expect(caixa.y + caixa.height, `${nome} acima da barra inferior`).toBeLessThanOrEqual(caixaNav.y + 0.5);
      const recebeClique = await controle.evaluate((el) => {
        const caixaEl = el.getBoundingClientRect();
        const alvo = document.elementFromPoint(
          caixaEl.left + caixaEl.width / 2,
          caixaEl.top + caixaEl.height / 2,
        );
        return alvo === el || (alvo !== null && (el.contains(alvo) || alvo.contains(el)));
      });
      expect(recebeClique, `${nome} recebe toque acima da barra`).toBe(true);
    }
    await expect(page.locator('label[for="perfil-lembrete-treino"]')).toContainText('Lembretes de treino');
    await expect(page.locator('label[for="perfil-liga-cobranca"]')).toContainText('Liga e cobranças');
    await expect(page.getByRole('button', { name: 'Sair da conta' })).toBeEnabled();

    const lembrete = page.locator('#perfil-lembrete-treino');
    await expect(lembrete).not.toBeChecked();
    await lembrete.click();
    await expect(lembrete).toBeChecked();
    await lembrete.click();
    await expect(lembrete).not.toBeChecked();
  });

  test('3.3 A22 preferências: lembretes de treino e liga persistem em outra sessão sem inscrever o dispositivo', async ({
    page,
    paginaAdmin,
    browser,
  }) => {
    const { identidade } = await criarAtletaAprovado(
      page,
      paginaAdmin,
      'preferencias',
      CATEGORIA_DESCARTAVEIS_33,
    );
    const permissaoDe = async (pagina: Page) =>
      pagina.evaluate(() => ('Notification' in window ? Notification.permission : 'unsupported'));

    await expect(page.locator('#perfil-lembrete-treino')).not.toBeChecked();
    await expect(page.locator('#perfil-liga-cobranca')).not.toBeChecked();
    const permissaoAntes = await permissaoDe(page);

    await page.locator('#perfil-lembrete-treino').check();
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Alterações salvas')).toBeVisible();
    expect(await permissaoDe(page), 'salvar preferências não pede permissão de push').toBe(permissaoAntes);
    expect(await lerMeuPerfil(page)).toMatchObject({
      preferences: { push_training_reminders: true, push_league_and_billing: false },
    });

    const novaSessao = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
    try {
      await novaSessao.pagina.goto('/meu-perfil');
      await expect(novaSessao.pagina.locator('#perfil-lembrete-treino')).toBeChecked();
      await expect(novaSessao.pagina.locator('#perfil-liga-cobranca')).not.toBeChecked();
      expect(await permissaoDe(novaSessao.pagina)).toBe(permissaoAntes);

      await expect(novaSessao.pagina.getByText('Convocações publicadas e cobranças PIX.')).toBeVisible();
      await novaSessao.pagina.locator('#perfil-liga-cobranca').check();
      await novaSessao.pagina.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(novaSessao.pagina.getByText('Alterações salvas')).toBeVisible();
    } finally {
      await novaSessao.contexto.close();
    }

    const recarregada = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
    try {
      await recarregada.pagina.goto('/meu-perfil');
      await expect(recarregada.pagina.locator('#perfil-lembrete-treino')).toBeChecked();
      await expect(recarregada.pagina.locator('#perfil-liga-cobranca')).toBeChecked();
      expect((await lerMeuPerfil(recarregada.pagina)).preferences).toEqual({
        push_training_reminders: true,
        push_league_and_billing: true,
      });
    } finally {
      await recarregada.contexto.close();
    }
  });

  test('3.3 A22 saída: Sair da conta volta a A01 e o cookie anterior é revogado', async ({
    abrirPaginaDe,
    browser,
  }) => {
    const sessao = await abrirPaginaDe('mascCompTitular');
    const pagina = sessao.pagina;
    const cookies = await sessao.contexto.cookies();
    const cookieAntigo = cookies.find((c) => c.name === 'siena_sessao')?.value;
    expect(cookieAntigo, 'cookie de sessão antes da saída').toBeTruthy();

    await pagina.goto('/meu-perfil');
    await expect(pagina.locator('#perfil-nome')).toBeVisible();
    await pagina.getByRole('button', { name: 'Sair da conta' }).click();
    await pagina.waitForURL((url) => url.pathname === '/');
    await expect(pagina.getByRole('heading', { name: 'Seu time inteiro na palma da mão.' })).toBeVisible();
    expect(await sessaoAtual(pagina)).toBeNull();
    expect((await lerJson(pagina, 'GET', '/api/atleta/meu-perfil')).status).toBe(401);
    expect((await lerJson(pagina, 'GET', '/api/atleta/inicio')).status).toBe(401);

    await pagina.goto('/meu-perfil');
    await pagina.waitForURL('**/login');

    // O valor anterior do cookie, recolocado num contexto novo, não autoriza mais nada.
    const contextoReplay = await browser.newContext({ baseURL: baseUrlDaExecucao() });
    try {
      await contextoReplay.addCookies([
        {
          name: 'siena_sessao',
          value: cookieAntigo ?? '',
          domain: new URL(baseUrlDaExecucao()).hostname,
          path: '/',
        },
      ]);
      const paginaReplay = await contextoReplay.newPage();
      await paginaReplay.goto('/login');
      expect((await lerJson(paginaReplay, 'GET', '/api/atleta/meu-perfil')).status).toBe(401);
      expect((await lerJson(paginaReplay, 'GET', '/api/atleta/inicio')).status).toBe(401);
    } finally {
      await contextoReplay.close();
    }
  });
});
