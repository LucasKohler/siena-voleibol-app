// Helpers da tarefa 3.1 (identidade): contas descartáveis criadas pelos
// fluxos reais de cadastro e leituras/decisões conferidas nas duas sessões.
//
// Cada caso que muta estado cria a sua própria conta sintética (novo
// identificador por execução) em vez de aprovar, recusar ou trocar a senha
// das contas da massa 1.2: a verificação da massa, a responsividade e os
// pilotos visuais leem essas contas em qualquer ordem da suíte. As contas
// descartáveis nascem pelo cadastro A03→A05 (UI ou API de mesma origem) e
// são decididas pelo admin na UI de B02, com a releitura feita pela sessão
// do titular e pela fila real — nunca por escrita direta no banco.

import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';

import { abrirContexto, sessaoAtual } from './papeis';

export const SENHA_IDENTIDADE_E2E = 'E2eIdentidade!2026';
export const SENHA_ERRADA_IDENTIDADE = 'Errada!2026x';
export const TITULO_BOAS_VINDAS = 'Cadastro aprovado';

export interface IdentidadeDescartavel {
  rotulo: string;
  email: string;
  telefone: string;
  senha: string;
  nome: string;
  nascimento: string;
  posicaoPrincipal: string;
  posicaoSecundaria: string;
  numeroDaCamisa: string;
}

let contadorIdentidade = 0;

/** Identidade sintética nova e única na execução, com e-mail e telefone. */
export function novaIdentidade(rotulo: string): IdentidadeDescartavel {
  contadorIdentidade += 1;
  const limpo = rotulo.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const sufixo = `${Date.now().toString(36)}${contadorIdentidade.toString(36)}`;
  const digitos = `${contadorIdentidade * 7919 + Math.floor(Math.random() * 89999)}`.padStart(9, '0').slice(-9);
  return {
    rotulo: limpo,
    email: `e2e-${limpo}-${sufixo}@siena.invalid`,
    telefone: `+55519${digitos}`,
    senha: SENHA_IDENTIDADE_E2E,
    nome: `Atleta E2E ${limpo} ${sufixo}`,
    nascimento: '2002-03-15',
    posicaoPrincipal: 'Ponteiro',
    posicaoSecundaria: 'Líbero',
    numeroDaCamisa: '7',
  };
}

export interface LeituraIdentidade {
  status: number;
  corpo: unknown;
  codigoErro: string;
  retryAfter: number | null;
}

function codigoDoErro(corpo: unknown): string {
  if (typeof corpo !== 'object' || corpo === null) return '';
  const erro = (corpo as { error?: { code?: unknown } }).error;
  return typeof erro?.code === 'string' ? erro.code : '';
}

/** Fetch de mesma origem na sessão do navegador, com o envelope lido sem lançar. */
export async function lerJsonIdentidade(
  pagina: Page,
  metodo: 'GET' | 'POST' | 'PUT',
  caminho: string,
  corpo?: unknown,
): Promise<LeituraIdentidade> {
  const lido = await pagina.evaluate(
    async (pedido) => {
      const resposta = await fetch(pedido.caminho, {
        method: pedido.metodo,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: pedido.corpo === undefined ? undefined : JSON.stringify(pedido.corpo),
      });
      const corpoLido: unknown = await resposta.json().catch(() => null);
      const retry = Number(resposta.headers.get('retry-after'));
      return {
        status: resposta.status,
        corpo: corpoLido,
        retryAfter: Number.isFinite(retry) && retry > 0 ? retry : null,
      };
    },
    { metodo, caminho, corpo },
  );
  return { ...lido, codigoErro: codigoDoErro(lido.corpo) };
}

export function comoRegistro(valor: unknown, contexto: string): Record<string, unknown> {
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) {
    throw new Error(`IDENTIDADE-FORMA: ${contexto} não é um objeto JSON`);
  }
  return valor as Record<string, unknown>;
}

export function textoDe(registro: Record<string, unknown>, chave: string, contexto: string): string {
  const valor = registro[chave];
  if (typeof valor !== 'string' || valor === '') {
    throw new Error(`IDENTIDADE-FORMA: ${contexto} sem texto em "${chave}"`);
  }
  return valor;
}

/** Nome de exibição da categoria no catálogo real da API. */
export async function nomeDaCategoria(pagina: Page, categoriaId: string): Promise<string> {
  const { status, corpo } = await lerJsonIdentidade(pagina, 'GET', '/api/cadastro/categorias');
  expect(status, 'catálogo de categorias da API').toBe(200);
  const lista = comoRegistro(corpo, 'catálogo').categories;
  if (!Array.isArray(lista)) {
    throw new Error('IDENTIDADE-FORMA: catálogo sem lista categories');
  }
  for (const item of lista) {
    const registro = comoRegistro(item, 'categoria do catálogo');
    if (registro.id === categoriaId && typeof registro.name === 'string') {
      return registro.name;
    }
  }
  throw new Error(`IDENTIDADE-FORMA: categoria ${categoriaId} fora do catálogo`);
}

/** Login local pela API na sessão do navegador (origem do app), sem lançar. */
export async function loginViaApi(
  pagina: Page,
  identificador: string,
  senha: string,
): Promise<LeituraIdentidade> {
  return lerJsonIdentidade(pagina, 'POST', '/api/auth/login', { identifier: identificador, password: senha });
}

export interface SessaoComCredenciais {
  contexto: BrowserContext;
  pagina: Page;
}

/** Contexto novo com login real pela tela A02; volta quando a URL sai de /login. */
export async function abrirSessaoComCredenciais(
  browser: Browser,
  identificador: string,
  senha: string,
): Promise<SessaoComCredenciais> {
  const contexto = await abrirContexto(browser);
  const pagina = await contexto.newPage();
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(identificador);
  await pagina.getByLabel('Senha', { exact: true }).fill(senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
  return { contexto, pagina };
}

/** Preenche A03 (acesso local) e segue para A04. */
export async function preencherAcessoUi(
  pagina: Page,
  identidade: Pick<IdentidadeDescartavel, 'email' | 'telefone' | 'senha'>,
): Promise<void> {
  await pagina.goto('/cadastro/acesso');
  await expect(pagina.getByRole('heading', { name: 'Crie seu acesso' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(identidade.email);
  await pagina.getByLabel('Segundo contato (opcional)').fill(identidade.telefone);
  await pagina.getByLabel('Criar senha').fill(identidade.senha);
  await pagina.getByLabel('Confirmar senha').fill(identidade.senha);
  await pagina.getByRole('button', { name: 'Continuar', exact: true }).click();
  await pagina.waitForURL('**/cadastro/dados');
}

function dataIsoParaCampoBR(iso: string): string {
  const [ano, mes, dia] = iso.split('-');
  if (!ano || !mes || !dia) {
    throw new Error(`IDENTIDADE: data ISO inválida para o campo A04: ${iso}`);
  }
  return `${dia}/${mes}/${ano}`;
}

/** Preenche A04 (dados do atleta) e segue para A05. */
export async function preencherDadosUi(
  pagina: Page,
  identidade: IdentidadeDescartavel,
): Promise<void> {
  await expect(pagina.getByRole('heading', { name: 'Conte quem é você' })).toBeVisible();
  await pagina.getByLabel('Nome completo').fill(identidade.nome);
  await pagina.getByLabel('Data de nascimento').fill(dataIsoParaCampoBR(identidade.nascimento));
  await pagina.getByLabel('Posição principal').selectOption({ label: identidade.posicaoPrincipal });
  await pagina.getByLabel('Posição secundária (opcional)').selectOption({ label: identidade.posicaoSecundaria });
  await pagina.getByLabel('Número da camisa (opcional)').fill(identidade.numeroDaCamisa);
  await pagina.getByRole('button', { name: 'Continuar', exact: true }).click();
  await pagina.waitForURL('**/cadastro/categoria');
}

const NIVEL_E_NAIPE: Record<string, { nivel: string; naipe: string }> = {
  masc_comp: { nivel: 'Competição', naipe: 'Masculino' },
  masc_base: { nivel: 'Base', naipe: 'Masculino' },
  fem_comp: { nivel: 'Competição', naipe: 'Feminino' },
  fem_base: { nivel: 'Base', naipe: 'Feminino' },
};

/** Escolhe nível e naipe em A05 até a confirmação textual da categoria. */
export async function selecionarCategoriaUi(pagina: Page, categoriaId: string): Promise<string> {
  const selecao = NIVEL_E_NAIPE[categoriaId];
  if (!selecao) {
    throw new Error(`IDENTIDADE: categoria fora do mapa de seleção A05: ${categoriaId}`);
  }
  await expect(pagina.getByRole('heading', { name: 'Qual é a sua categoria?' })).toBeVisible();
  await pagina.getByRole('button', { name: selecao.nivel, exact: true }).click();
  await pagina.getByRole('button', { name: selecao.naipe, exact: true }).click();
  const nome = await nomeDaCategoria(pagina, categoriaId);
  await expect(pagina.getByText(`Categoria selecionada: ${nome}`)).toBeVisible();
  return nome;
}

/** Cadastro local completo pela UI (A03→A06); devolve o user_id pendente. */
export async function cadastrarDescartavelNaUi(
  pagina: Page,
  identidade: IdentidadeDescartavel,
  categoriaId: string,
): Promise<string> {
  await preencherAcessoUi(pagina, identidade);
  await preencherDadosUi(pagina, identidade);
  await selecionarCategoriaUi(pagina, categoriaId);
  await pagina.getByRole('button', { name: 'Enviar para aprovação' }).click();
  await pagina.waitForURL('**/cadastro/em-analise');
  await expect(pagina.getByRole('heading', { name: 'Cadastro enviado!' })).toBeVisible();
  const sessao = await sessaoAtual(pagina);
  expect(sessao, 'sessão pendente após concluir o cadastro').not.toBeNull();
  return sessao?.user_id ?? '';
}

/** Mesmo cadastro descartável pelas APIs reais de A03/A04/A05, sem passar pela UI. */
export async function cadastrarDescartavelViaApi(
  pagina: Page,
  identidade: IdentidadeDescartavel,
  categoriaId: string,
): Promise<string> {
  const acesso = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/acesso', {
    identifier: identidade.email,
    secondary_identifier: identidade.telefone,
    password: identidade.senha,
  });
  expect([200, 201], 'POST /api/cadastro/acesso da conta descartável').toContain(acesso.status);

  const dados = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/dados', {
    name: identidade.nome,
    birth_date: identidade.nascimento,
    primary_position: identidade.posicaoPrincipal,
    secondary_position: identidade.posicaoSecundaria,
    jersey_number: Number(identidade.numeroDaCamisa),
  });
  expect([200, 201], 'POST /api/cadastro/dados da conta descartável').toContain(dados.status);

  const categoria = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/categoria', {
    category_id: categoriaId,
  });
  expect([200, 201], 'POST /api/cadastro/categoria da conta descartável').toContain(categoria.status);

  const sessao = await sessaoAtual(pagina);
  expect(sessao, 'sessão pendente após confirmar a categoria via API').toMatchObject({
    role: 'athlete',
    status: 'pending_approval',
  });
  return sessao?.user_id ?? '';
}

export interface CadastroNaFila {
  user_id: string;
  name: string;
  category_id: string;
  category_name: string;
  status: string;
  revision: number;
}

/** Lê a fila real de B02 na sessão do admin e devolve os cadastros do recorte. */
export async function filaDeCadastros(
  paginaAdmin: Page,
  status = 'pending_approval',
  categoriaId?: string,
): Promise<CadastroNaFila[]> {
  const consulta = categoriaId ? `?status=${status}&category_id=${categoriaId}` : `?status=${status}`;
  const { status: http, corpo } = await lerJsonIdentidade(paginaAdmin, 'GET', `/api/admin/cadastros${consulta}`);
  expect(http, 'GET /api/admin/cadastros na sessão do admin').toBe(200);
  const lista = comoRegistro(corpo, 'fila de cadastros').registrations;
  if (!Array.isArray(lista)) {
    throw new Error('IDENTIDADE-FORMA: fila sem lista registrations');
  }
  return lista.map((item) => {
    const registro = comoRegistro(item, 'cadastro da fila');
    return {
      user_id: textoDe(registro, 'user_id', 'cadastro da fila'),
      name: textoDe(registro, 'name', 'cadastro da fila'),
      category_id: textoDe(registro, 'category_id', 'cadastro da fila'),
      category_name: textoDe(registro, 'category_name', 'cadastro da fila'),
      status: textoDe(registro, 'status', 'cadastro da fila'),
      revision: typeof registro.revision === 'number' ? registro.revision : -1,
    };
  });
}

/** Cartão de B02 do cadastro identificado pelo nome único da massa descartável. */
export function cartaoDoCadastro(pagina: Page, nome: string): Locator {
  return pagina.locator('article').filter({ hasText: nome });
}

/**
 * Alertas escopados por região — nunca `page.getByRole('alert')` solto: o
 * announcer de rotas do Next é um `role=alert` vazio fora do `main` e
 * disputa o seletor (strict mode / leitura prematura). Cada helper congela
 * o contêiner que renderiza a mensagem na tela correspondente.
 */

/** Alerta dentro do formulário que contém o botão de envio nomeado (A02/A03/A20). */
export function alertaNoFormulario(pagina: Page, rotuloDoBotaoDeEnvio: string): Locator {
  return pagina
    .locator('form', {
      has: pagina.getByRole('button', { name: rotuloDoBotaoDeEnvio, exact: true }),
    })
    .getByRole('alert');
}

/** Alerta dentro do diálogo/BottomSheet de B02 identificado pelo título. */
export function alertaNoDialogo(pagina: Page, tituloDoDialogo: string): Locator {
  return pagina.getByRole('dialog', { name: tituloDoDialogo }).getByRole('alert');
}

/** Alerta direto no `main` da página (orientações fora de formulário, ex.: A20 consumido). */
export function alertaNoPrincipal(pagina: Page): Locator {
  return pagina.locator('main').getByRole('alert');
}

/**
 * Resultado da busca de conta em B02: o menor contêiner da conta localizada,
 * irmão seguinte ao formulário "Buscar" no cartão "Buscar conta". Ele traz
 * nome, status e a única ação "Recuperar acesso" — sem capturar a lista da
 * fila (vários artigos/botões) como um `div` genérico faria.
 */
export function resultadoDaBuscaDeConta(pagina: Page): Locator {
  const formularioDeBusca = pagina.locator('form', {
    has: pagina.getByRole('button', { name: 'Buscar', exact: true }),
  });
  return formularioDeBusca.locator('xpath=./following-sibling::div[1]');
}

/** Quantidade de avisos de boas-vindas na caixa do titular (tipo fechado da decisão). */
export async function contarAvisosDeBoasVindas(pagina: Page): Promise<number> {
  const { status, corpo } = await lerJsonIdentidade(pagina, 'GET', '/api/notificacoes');
  expect(status, 'GET /api/notificacoes do titular').toBe(200);
  const lista = comoRegistro(corpo, 'caixa de avisos').notifications;
  if (!Array.isArray(lista)) {
    throw new Error('IDENTIDADE-FORMA: caixa de avisos sem lista notifications');
  }
  return lista.filter((item) => {
    const registro = comoRegistro(item, 'aviso da caixa');
    return registro.title === TITULO_BOAS_VINDAS || registro.type === 'registration_approved';
  }).length;
}

// ---------------------------------------------------------------------------
// Canal de controle de relógio (suporte 1.4), só nas seleções com TEMPO=1.
// ---------------------------------------------------------------------------

function urlDeControleIdentidade(): string {
  const crua = process.env.SIENA_E2E_CONTROLE_URL ?? '';
  if (crua === '') {
    throw new Error(
      'IDENTIDADE-PRECONDICAO-AUSENTE: SIENA_E2E_CONTROLE_URL não definida; ' +
        'rode com scripts/testar-e2e.ps1 -RelogioControlado.',
    );
  }
  const url = new URL(crua);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error('IDENTIDADE-PRECONDICAO-AUSENTE: canal de controle fora do loopback.');
  }
  return url.origin;
}

async function chamarControleIdentidade(
  metodo: 'GET' | 'PUT',
  caminho: string,
  corpo?: unknown,
): Promise<unknown> {
  const resposta = await fetch(`${urlDeControleIdentidade()}${caminho}`, {
    method: metodo,
    headers: { 'content-type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(10_000),
  });
  const lido: unknown = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    throw new Error(`IDENTIDADE-CONTROLE: ${metodo} ${caminho} respondeu ${resposta.status}`);
  }
  return lido;
}

/** Fixa e relê o relógio do servidor no canal de controle da execução. */
export async function fixarRelogioIdentidade(iso: string): Promise<void> {
  await chamarControleIdentidade('PUT', '/relogio', { agora: iso });
  const relogio = comoRegistro(await chamarControleIdentidade('GET', '/relogio'), 'GET /relogio');
  const agora = textoDe(relogio, 'agora', 'resposta do controle');
  expect(Date.parse(agora), 'relógio relido difere do fixado').toBe(Date.parse(iso));
}

/** Devolve o relógio do servidor ao instante real (limpeza dos casos de limite). */
export async function restaurarRelogioRealIdentidade(): Promise<void> {
  await chamarControleIdentidade('PUT', '/relogio', { agora: new Date().toISOString() });
}

/** Pré-condição explícita dos casos de limite com relógio controlado. */
export async function verificarCanalDeControleIdentidade(): Promise<void> {
  const relogio = comoRegistro(await chamarControleIdentidade('GET', '/relogio'), 'GET /relogio');
  textoDe(relogio, 'agora', 'resposta do controle');
}
