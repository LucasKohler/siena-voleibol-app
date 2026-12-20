// Fixtures do lote 3.4 (painel administrativo B01 e gestão de cadastros B02).
//
// Reaproveita o cadastro descartável e a leitura da fila de fixtures/identidade
// sem alterar a massa 1.2: as contas usadas em decisões e revisões nascem pelo
// fluxo real (A03→A06), são decididas pelo admin e relidas pela API e pela UI.
// Aqui ficam também os helpers do contrato do painel (contagens, chave por
// conta e fila financeira de comprovantes) para os testes dos dois módulos.
// As contas criadas neste módulo entram num registro próprio antes da primeira
// escrita real e são removidas no teardown pelo e-mail sintético exato (com o
// UUID confirmado como defesa adicional quando disponível, nunca por telefone
// isolado); a transação de limpeza confere zero linhas residuais nas tabelas
// relacionadas (inclusive em falha do caso), sem tocar na massa 1.2.

import { spawnSync } from 'node:child_process';

import { expect, type Browser, type Locator, type Page } from '@playwright/test';

import { COMPROVANTE_PNG } from './arquivos';
import {
  CATEGORIAS,
  CONTAS,
  PAINEL_ESPERADO,
  type CategoriaId,
} from './dados';
import { abrirContexto, sessaoAtual } from './papeis';
import {
  abrirSessaoComCredenciais,
  cadastrarDescartavelViaApi,
  cartaoDoCadastro,
  comoRegistro,
  filaDeCadastros,
  lerJsonIdentidade,
  novaIdentidade,
  textoDe,
  type CadastroNaFila,
  type IdentidadeDescartavel,
  type LeituraIdentidade,
  type SessaoComCredenciais,
} from './identidade';

export { cartaoDoCadastro, filaDeCadastros };
export type { CadastroNaFila, IdentidadeDescartavel };

/** Prefixo da preferência de categoria por conta do admin (D2/D6). */
export const PREFIXO_DA_CHAVE_DA_CATEGORIA = 'siena.admin.painel.categoria.' as const;

export function chaveDaCategoriaDoAdmin(adminId: string): string {
  return `${PREFIXO_DA_CHAVE_DA_CATEGORIA}${adminId}`;
}

export async function lerChaveLocal(pagina: Page, chave: string): Promise<string | null> {
  return pagina.evaluate((nome) => window.localStorage.getItem(nome), chave);
}

export async function gravarChaveLocal(pagina: Page, chave: string, valor: string): Promise<void> {
  await pagina.evaluate(({ nome, conteudo }) => {
    window.localStorage.setItem(nome, conteudo);
  }, { nome: chave, conteudo: valor });
}

export async function removerChaveLocal(pagina: Page, chave: string): Promise<void> {
  await pagina.evaluate((nome) => window.localStorage.removeItem(nome), chave);
}

export interface PreferenciaDoAdmin {
  chave: string;
  valor: string | null;
}

/** Captura a preferência de categoria da conta admin antes de uma jornada que a altera. */
export async function capturarPreferenciaDoAdmin(paginaAdmin: Page): Promise<PreferenciaDoAdmin> {
  const sessao = await sessaoAtual(paginaAdmin);
  if (!sessao || sessao.role !== 'admin') {
    throw new Error('limpeza 3.4: sessão admin ausente ao capturar a preferência de categoria');
  }
  const chave = chaveDaCategoriaDoAdmin(sessao.user_id);
  return { chave, valor: await lerChaveLocal(paginaAdmin, chave) };
}

/** Restaura o valor exato (inclusive ausência) e confere que a chave voltou ao inicial. */
export async function restaurarPreferenciaDoAdmin(
  paginaAdmin: Page,
  preferencia: PreferenciaDoAdmin,
): Promise<void> {
  if (preferencia.valor === null) {
    await removerChaveLocal(paginaAdmin, preferencia.chave);
  } else {
    await gravarChaveLocal(paginaAdmin, preferencia.chave, preferencia.valor);
  }
  const atual = await lerChaveLocal(paginaAdmin, preferencia.chave);
  if (atual !== preferencia.valor) {
    throw new Error('limpeza 3.4: preferência de categoria do admin não foi restaurada');
  }
}

export interface LinhaDoPainelApi {
  id: string;
  nome: string;
  atletasAtivos: number;
  cadastrosPendentes: number;
  comprovantesPendentes: number;
  pendingTotal: number;
}

function mapearLinhasDoPainel(corpo: unknown): LinhaDoPainelApi[] {
  const lista = comoRegistro(corpo, 'painel').categories;
  if (!Array.isArray(lista)) {
    throw new Error('CADASTROS-FORMA: painel sem lista categories');
  }
  return lista.map((item) => {
    const registro = comoRegistro(item, 'categoria do painel');
    const numero = (chave: string): number => {
      const valor = registro[chave];
      if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0) {
        throw new Error(`CADASTROS-FORMA: categoria do painel sem número em "${chave}"`);
      }
      return valor;
    };
    return {
      id: textoDe(registro, 'category_id', 'categoria do painel'),
      nome: textoDe(registro, 'name', 'categoria do painel'),
      atletasAtivos: numero('active_athletes'),
      cadastrosPendentes: numero('pending_registrations'),
      comprovantesPendentes: numero('pending_receipts'),
      pendingTotal: numero('pending_total'),
    };
  });
}

/** GET /api/admin/painel na sessão do admin, com a forma estrita do contrato. */
export async function lerPainelApi(paginaAdmin: Page): Promise<LinhaDoPainelApi[]> {
  const { status, corpo } = await lerJsonIdentidade(paginaAdmin, 'GET', '/api/admin/painel');
  expect(status, 'GET /api/admin/painel na sessão do admin').toBe(200);
  return mapearLinhasDoPainel(corpo);
}

export interface CompromissoDoPainelApi {
  tipo: string;
  titulo: string;
  inicio: string;
  local?: string;
  categoriaId: string;
}

export interface PainelCompletoApi {
  categorias: LinhaDoPainelApi[];
  presencaMediaPercentual: number | null;
  valorEmAbertoCentavos: number;
  proximosCompromissos: CompromissoDoPainelApi[];
}

/** GET /api/admin/painel incluindo os indicadores e os próximos compromissos do B01. */
export async function lerPainelCompletoApi(paginaAdmin: Page): Promise<PainelCompletoApi> {
  const { status, corpo } = await lerJsonIdentidade(paginaAdmin, 'GET', '/api/admin/painel');
  expect(status, 'GET /api/admin/painel na sessão do admin').toBe(200);
  const registro = comoRegistro(corpo, 'painel');
  const categorias = mapearLinhasDoPainel(registro);

  let presencaMediaPercentual: number | null = null;
  const presencaBruta = registro.presenca_media_percentual;
  if (presencaBruta !== null && presencaBruta !== undefined) {
    if (typeof presencaBruta !== 'number' || !Number.isFinite(presencaBruta)) {
      throw new Error('CADASTROS-FORMA: presença média do painel inválida');
    }
    presencaMediaPercentual = presencaBruta;
  }

  let valorEmAbertoCentavos = 0;
  const valorBruto = registro.valor_em_aberto_centavos;
  if (valorBruto !== null && valorBruto !== undefined) {
    if (typeof valorBruto !== 'number' || !Number.isFinite(valorBruto)) {
      throw new Error('CADASTROS-FORMA: valor em aberto do painel inválido');
    }
    valorEmAbertoCentavos = valorBruto;
  }

  let proximosCompromissos: CompromissoDoPainelApi[] = [];
  const brutos = registro.proximos_compromissos;
  if (brutos !== null && brutos !== undefined) {
    if (!Array.isArray(brutos)) {
      throw new Error('CADASTROS-FORMA: próximos compromissos do painel inválidos');
    }
    proximosCompromissos = brutos.map((item) => {
      const compromisso = comoRegistro(item, 'compromisso do painel');
      const tipo = textoDe(compromisso, 'tipo', 'compromisso do painel');
      const titulo = textoDe(compromisso, 'titulo', 'compromisso do painel');
      const inicio = textoDe(compromisso, 'inicio', 'compromisso do painel');
      const categoriaId = textoDe(compromisso, 'categoria_id', 'compromisso do painel');
      if (Number.isNaN(Date.parse(inicio))) {
        throw new Error('CADASTROS-FORMA: compromisso do painel com início inválido');
      }
      const localBruto = compromisso.local;
      let local: string | undefined;
      if (localBruto !== null && localBruto !== undefined) {
        if (typeof localBruto !== 'string') {
          throw new Error('CADASTROS-FORMA: compromisso do painel com local inválido');
        }
        if (localBruto !== '') {
          local = localBruto;
        }
      }
      return {
        tipo,
        titulo,
        inicio,
        ...(local === undefined ? {} : { local }),
        categoriaId,
      };
    });
  }

  return {
    categorias,
    presencaMediaPercentual,
    valorEmAbertoCentavos,
    proximosCompromissos,
  };
}

export function linhaDoPainel(
  linhas: readonly LinhaDoPainelApi[],
  categoriaId: string,
): LinhaDoPainelApi {
  const linha = linhas.find((item) => item.id === categoriaId);
  if (!linha) {
    throw new Error(`CADASTROS-FORMA: categoria ${categoriaId} ausente no painel`);
  }
  return linha;
}

/** Contagem esperada da massa 1.2 (o painel real inclui a fixture zerada ao final). */
export function idsDasCategoriasDoPainel(): string[] {
  return [...CATEGORIAS, 'e2e_sem_elegiveis'];
}

export function contagemDaMassa(categoria: CategoriaId) {
  return PAINEL_ESPERADO[categoria];
}

export async function lerFilaApi(
  paginaAdmin: Page,
  categoriaId?: string,
  status = 'pending_approval',
): Promise<CadastroNaFila[]> {
  return filaDeCadastros(paginaAdmin, status, categoriaId);
}

export function cadastroPorUsuario(
  fila: readonly CadastroNaFila[],
  usuarioId: string,
): CadastroNaFila {
  const achado = fila.find((item) => item.user_id === usuarioId);
  if (!achado) {
    throw new Error(`CADASTROS-FORMA: cadastro ${usuarioId} ausente da fila`);
  }
  return achado;
}

export type AcaoNaB02 = 'aprovar' | 'alterar' | 'recusar' | 'liberar';

const ROTULOS_DA_ACAO: Record<
  AcaoNaB02,
  { cartao: string; confirmar: string; dialogo: string }
> = {
  aprovar: {
    cartao: 'Aprovar',
    confirmar: 'Confirmar aprovação',
    dialogo: 'Aprovar cadastro',
  },
  alterar: {
    cartao: 'Alterar',
    confirmar: 'Confirmar alteração',
    dialogo: 'Alterar categoria',
  },
  recusar: {
    cartao: 'Recusar',
    confirmar: 'Confirmar recusa',
    dialogo: 'Recusar cadastro',
  },
  liberar: {
    cartao: 'Liberar',
    confirmar: 'Confirmar liberação',
    dialogo: 'Liberar conta',
  },
};

export interface DecisaoNaB02 {
  status: number;
  corpo: unknown;
  codigoErro: string;
}

/** Executa uma ação real de B02 pelo cartão da fila e pelo BottomSheet. */
export async function decidirCadastroNaB02(
  paginaAdmin: Page,
  cadastro: Pick<CadastroNaFila, 'user_id' | 'name'>,
  acao: AcaoNaB02,
  opcoes: { categoriaNome?: string; motivo?: string } = {},
): Promise<DecisaoNaB02> {
  const rotulos = ROTULOS_DA_ACAO[acao];
  const cartao = cartaoDoCadastro(paginaAdmin, cadastro.name);
  await expect(cartao, `cartão de ${cadastro.name} visível em B02`).toBeVisible();
  await cartao.getByRole('button', { name: rotulos.cartao, exact: true }).click();

  const dialogo = paginaAdmin.getByRole('dialog', { name: rotulos.dialogo });
  await expect(dialogo).toBeVisible();
  if (opcoes.categoriaNome !== undefined) {
    const botaoCategoria = dialogo.getByRole('button', {
      name: opcoes.categoriaNome,
      exact: true,
    });
    await expect(botaoCategoria).toBeVisible();
    await botaoCategoria.click();
  }
  if (opcoes.motivo !== undefined) {
    await dialogo.getByLabel('Motivo (opcional)').fill(opcoes.motivo);
  }

  const resposta = paginaAdmin.waitForResponse(
    (r) =>
      r.url().includes(`/api/admin/cadastros/${cadastro.user_id}/`) &&
      r.request().method() !== 'GET',
  );
  await dialogo.getByRole('button', { name: rotulos.confirmar, exact: true }).click();
  const bruto = await resposta;
  const corpo: unknown = await bruto.json().catch(() => null);
  const codigoErro =
    typeof corpo === 'object' &&
    corpo !== null &&
    typeof (corpo as { error?: { code?: unknown } }).error?.code === 'string'
      ? ((corpo as { error: { code: string } }).error.code)
      : '';
  return { status: bruto.status(), corpo, codigoErro };
}

export async function aprovarCadastroViaApi(
  paginaAdmin: Page,
  usuarioId: string,
  revisao: number,
): Promise<LeituraIdentidade> {
  const resposta = await lerJsonIdentidade(
    paginaAdmin,
    'POST',
    `/api/admin/cadastros/${usuarioId}/aprovar`,
    { revision: revisao },
  );
  expect(resposta.status, 'POST aprovar cadastro descartável').toBe(200);
  return resposta;
}

export async function reclassificarCadastroViaApi(
  paginaAdmin: Page,
  usuarioId: string,
  categoriaId: string,
  revisao: number,
): Promise<LeituraIdentidade> {
  const resposta = await lerJsonIdentidade(
    paginaAdmin,
    'PUT',
    `/api/admin/cadastros/${usuarioId}/categoria`,
    { revision: revisao, category_id: categoriaId },
  );
  expect(resposta.status, 'POST reclassificar cadastro').toBe(200);
  return resposta;
}

/** Cadastro descartável pendente, criado pelas APIs reais em contexto próprio. */
type ContaDescartavelRegistrada = { email: string; usuarioId?: string };

const contasDescartaveisCriadas = new Map<string, ContaDescartavelRegistrada>();
const treinosDescartaveisCriados = new Set<string>();
const etapasDescartaveisCriadas = new Set<string>();
const eventosDescartaveisCriados = new Set<string>();
const objetosS3Descartaveis = new Set<string>();

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PADRAO_CHAVE_S3 =
  /^cobrancas\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:pdf|jpg|png)$/;

/** Registra a identidade para a limpeza verificável do teardown. */
export function registrarContaDescartavel(
  identidade: Pick<IdentidadeDescartavel, 'email'>,
  usuarioId?: string,
): void {
  const anterior = contasDescartaveisCriadas.get(identidade.email);
  const confirmado = usuarioId ?? anterior?.usuarioId;
  if (confirmado !== undefined && !PADRAO_UUID.test(confirmado)) {
    throw new Error('limpeza 3.4: UUID confirmado com formato inesperado');
  }
  contasDescartaveisCriadas.set(identidade.email, {
    email: identidade.email,
    usuarioId: confirmado,
  });
}

function registrarUuidDescartavel(conjunto: Set<string>, id: string, rotulo: string): void {
  if (!PADRAO_UUID.test(id)) {
    throw new Error(`limpeza 3.4: UUID de ${rotulo} criado pelo teste com formato inesperado`);
  }
  conjunto.add(id.toLowerCase());
}

/** Registra a sessão de treino criada pelo teste para exclusão física no teardown. */
export function registrarTreinoDescartavel(id: string): void {
  registrarUuidDescartavel(treinosDescartaveisCriados, id, 'treino');
}

/** Registra a etapa de liga criada pelo teste para exclusão física no teardown. */
export function registrarEtapaDescartavel(id: string): void {
  registrarUuidDescartavel(etapasDescartaveisCriadas, id, 'etapa');
}

/** Registra o evento de clube criado pelo teste para exclusão física no teardown. */
export function registrarEventoDescartavel(id: string): void {
  registrarUuidDescartavel(eventosDescartaveisCriados, id, 'evento');
}

function executarDocker(args: string[], entrada?: string, ambiente?: NodeJS.ProcessEnv): string {
  const resultado = spawnSync('docker', args, {
    encoding: 'utf8',
    input: entrada,
    timeout: 30_000,
    windowsHide: true,
    env: ambiente ?? process.env,
  });
  if (resultado.error) {
    throw new Error(`limpeza 3.4: falha ao chamar docker (${resultado.error.message})`);
  }
  if (resultado.status !== 0) {
    const detalhe = (resultado.stderr ?? resultado.stdout ?? '').trim();
    throw new Error(
      `limpeza 3.4: docker ${args[0] ?? ''} saiu com código ${String(resultado.status)}: ${detalhe}`,
    );
  }
  return resultado.stdout ?? '';
}

function bancoDaExecucao(): { porta: string; usuario: string; banco: string } {
  const bruto = process.env.DATABASE_URL;
  if (!bruto) {
    throw new Error('limpeza 3.4: DATABASE_URL ausente; rode pelo scripts/testar-e2e.ps1');
  }
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    throw new Error('limpeza 3.4: DATABASE_URL inválida');
  }
  if (
    !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) ||
    !url.port
  ) {
    throw new Error('limpeza 3.4: DATABASE_URL precisa apontar para o PostgreSQL de loopback da execução');
  }
  const usuario = decodeURIComponent(url.username);
  const banco = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/^[A-Za-z0-9_]+$/.test(usuario) || !/^[A-Za-z0-9_]+$/.test(banco)) {
    throw new Error('limpeza 3.4: usuário ou banco inesperado em DATABASE_URL');
  }
  return { porta: url.port, usuario, banco };
}

const PROJETO_COMPOSE_DESCARTÁVEL = /^siena-e2e-\d+-[0-9a-f]{8}$/;

/**
 * Localiza um contêiner da execução descartável pelo mapeamento exato de porta
 * e pelos labels Compose de serviço e projeto siena-e2e do runner. Exige um
 * único candidato: ambiente externo ou colisão recusam antes de qualquer ação.
 */
function containerDoCompose(
  porta: string,
  servico: string,
  portaInterna: number,
  descricao: string,
): string {
  const publicacaoEsperada = `127.0.0.1:${porta}->${portaInterna}/tcp`;
  const saida = executarDocker([
    'ps',
    '--filter',
    `label=com.docker.compose.service=${servico}`,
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
      throw new Error('limpeza 3.4: saída inesperada ao inspecionar contêineres do Docker');
    }
    const [brutoId, brutoProjeto, brutoServico, brutoPortas] = campos;
    const id = brutoId.trim();
    const projeto = brutoProjeto.trim();
    const servicoVisto = brutoServico.trim();
    if (servicoVisto !== servico || !PROJETO_COMPOSE_DESCARTÁVEL.test(projeto)) {
      continue;
    }
    const publicacoes = brutoPortas.split(',').map((item) => item.trim());
    if (!publicacoes.includes(publicacaoEsperada)) {
      continue;
    }
    if (!/^[0-9a-f]+$/i.test(id)) {
      throw new Error(`limpeza 3.4: contêiner ${descricao} descartável com ID inválido`);
    }
    candidatos.push(id);
  }
  if (candidatos.length !== 1) {
    const motivo =
      candidatos.length === 0
        ? `nenhum contêiner ${descricao} do projeto descartável siena-e2e publica exatamente ${publicacaoEsperada}`
        : `mais de um contêiner ${descricao} do projeto descartável siena-e2e publica exatamente ${publicacaoEsperada} (${candidatos.length} candidatos)`;
    throw new Error(`limpeza 3.4: ${motivo}; recusando continuar`);
  }
  return candidatos[0];
}

function containerDoPostgres(porta: string): string {
  return containerDoCompose(porta, 'postgres', 5432, 'PostgreSQL');
}

function literalSql(valor: string, rotulo: string): string {
  if (!/^[A-Za-z0-9@._+-]+$/.test(valor)) {
    throw new Error(`limpeza 3.4: ${rotulo} com caracteres inesperados`);
  }
  return `'${valor}'`;
}

function literalEmailSintetico(email: string): string {
  if (!/^e2e-[a-z0-9-]+@siena\.invalid$/.test(email)) {
    throw new Error('limpeza 3.4: alvo fora do padrão de e-mail sintético do cenário');
  }
  return literalSql(email, 'e-mail');
}

function configuracaoS3DaExecucao(): {
  container: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
} {
  const endpointBruto = process.env.SIENA_E2E_S3_ENDPOINT ?? process.env.S3_ENDPOINT;
  if (!endpointBruto) {
    throw new Error('limpeza 3.4: endpoint S3 da execução ausente; rode pelo scripts/testar-e2e.ps1');
  }
  let url: URL;
  try {
    url = new URL(endpointBruto);
  } catch {
    throw new Error('limpeza 3.4: endpoint S3 da execução inválido');
  }
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) ||
    !url.port ||
    (url.pathname !== '/' && url.pathname !== '') ||
    url.search !== '' ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new Error('limpeza 3.4: endpoint S3 precisa ser o loopback HTTP da execução');
  }
  const bucket = process.env.SIENA_E2E_S3_BUCKET ?? process.env.S3_BUCKET ?? 'comprovantes';
  if (bucket !== 'comprovantes') {
    throw new Error('limpeza 3.4: bucket S3 da execução inesperado (esperado comprovantes)');
  }
  const accessKey = process.env.SIENA_E2E_S3_ACCESS_KEY ?? process.env.S3_ACCESS_KEY;
  const secretKey = process.env.SIENA_E2E_S3_SECRET_KEY ?? process.env.S3_SECRET_KEY;
  if (!accessKey || !secretKey) {
    throw new Error('limpeza 3.4: credenciais S3 da execução ausentes; rode pelo scripts/testar-e2e.ps1');
  }
  const container = containerDoCompose(url.port, 's3', 8333, 'SeaweedFS');
  return { container, bucket, accessKey, secretKey };
}

// Imagem já usada pelo serviço s3-init do docker-compose.e2e.yml; roda na mesma
// rede do contêiner SeaweedFS descoberto pelo projeto descartável. As
// credenciais chegam ao contêiner por variáveis herdadas do processo docker, sem
// aparecerem na linha de comando.
const IMAGEM_AWS_CLI = 'amazon/aws-cli:2.15.30';

function executarAwsCliS3(config: ReturnType<typeof configuracaoS3DaExecucao>, args: string[]): string {
  return executarDocker(
    [
      'run',
      '--rm',
      '--network',
      `container:${config.container}`,
      '-e',
      'AWS_ACCESS_KEY_ID',
      '-e',
      'AWS_SECRET_ACCESS_KEY',
      '-e',
      'AWS_DEFAULT_REGION',
      '-e',
      'AWS_EC2_METADATA_DISABLED',
      IMAGEM_AWS_CLI,
      '--endpoint-url',
      'http://127.0.0.1:8333',
      ...args,
    ],
    undefined,
    {
      ...process.env,
      AWS_ACCESS_KEY_ID: config.accessKey,
      AWS_SECRET_ACCESS_KEY: config.secretKey,
      AWS_DEFAULT_REGION: 'us-east-1',
      AWS_EC2_METADATA_DISABLED: 'true',
    },
  );
}

function removerObjetosDoS3(chaves: string[]): void {
  if (chaves.length === 0) return;
  const config = configuracaoS3DaExecucao();
  for (const chave of chaves) {
    if (!PADRAO_CHAVE_S3.test(chave)) {
      throw new Error(`limpeza 3.4: chave S3 fora do padrão de comprovante descartável: ${chave}`);
    }
    executarAwsCliS3(config, [
      's3api',
      'delete-object',
      '--bucket',
      config.bucket,
      '--key',
      chave,
    ]);
  }
  const prefixos = [
    ...new Set(chaves.map((chave) => `cobrancas/${chave.split('/')[1] ?? ''}/`)),
  ];
  for (const prefixo of prefixos) {
    const saida = executarAwsCliS3(config, [
      '--output',
      'json',
      's3api',
      'list-objects-v2',
      '--bucket',
      config.bucket,
      '--prefix',
      prefixo,
    ]);
    let listagem: unknown;
    try {
      listagem = JSON.parse(saida);
    } catch {
      throw new Error('limpeza 3.4: resposta inesperada ao conferir objetos do S3');
    }
    const registros =
      typeof listagem === 'object' &&
      listagem !== null &&
      Array.isArray((listagem as { Contents?: unknown }).Contents)
        ? (listagem as { Contents: unknown[] }).Contents
        : [];
    const presentes = new Set<string>();
    for (const registro of registros) {
      if (typeof registro !== 'object' || registro === null) continue;
      const chave = (registro as { Key?: unknown }).Key;
      if (typeof chave === 'string') presentes.add(chave);
    }
    const restantes = chaves.filter((chave) =>
      chave.startsWith(prefixo) && presentes.has(chave),
    );
    if (restantes.length > 0) {
      throw new Error(
        `limpeza 3.4: objetos do S3 permanecem após DELETE: ${restantes.join(', ')}`,
      );
    }
  }
}

/**
 * Remove as contas e os recursos criados por este módulo (perfis, decisões,
 * notificações, cobranças, comprovantes, treinos, etapas e eventos), apaga os
 * objetos S3 dos comprovantes e confere zero linhas residuais e ausência dos
 * objetos. A seleção usa apenas e-mails sintéticos e UUIDs registrados pelos
 * próprios testes, sem tocar na massa 1.2.
 */
export function limparContasDescartaveisCriadas(): void {
  const contas = [...contasDescartaveisCriadas.values()];
  const treinos = [...treinosDescartaveisCriados];
  const etapas = [...etapasDescartaveisCriadas];
  const eventos = [...eventosDescartaveisCriados];
  const precisaBanco =
    contas.length > 0 || treinos.length > 0 || etapas.length > 0 || eventos.length > 0;
  if (!precisaBanco && objetosS3Descartaveis.size === 0) {
    return;
  }
  if (precisaBanco) {
    const { porta, usuario, banco } = bancoDaExecucao();
    const container = containerDoPostgres(porta);
    const valores = contas
      .map(
        (conta) =>
          `(${literalEmailSintetico(conta.email)}, ${
            conta.usuarioId === undefined
              ? 'NULL'
              : literalSql(conta.usuarioId, 'UUID confirmado')
          })`,
      )
      .join(',\n    ');
    const inserirUuids = (tabela: string, ids: string[]): string => {
      if (ids.length === 0) return '';
      const linhas = ids
        .map((id) => {
          if (!PADRAO_UUID.test(id)) {
            throw new Error('limpeza 3.4: UUID de recurso descartável com formato inesperado');
          }
          return `(${literalSql(id, 'UUID de recurso descartável')}::uuid)`;
        })
        .join(',\n    ');
      return `INSERT INTO ${tabela} (id) VALUES\n    ${linhas};`;
    };
    const sql = `
BEGIN;
CREATE TEMP TABLE alvos_cadastros_34 (
  email text NOT NULL PRIMARY KEY,
  usuario_id text
) ON COMMIT DROP;
${contas.length === 0 ? '' : `INSERT INTO alvos_cadastros_34 (email, usuario_id) VALUES\n    ${valores};`}
CREATE TEMP TABLE contas_cadastros_34 ON COMMIT DROP AS
  SELECT DISTINCT u.id
  FROM users u
  JOIN alvos_cadastros_34 a
    ON u.email = a.email
   AND (a.usuario_id IS NULL OR u.id::text = a.usuario_id);
CREATE TEMP TABLE cobrancas_cadastros_34 ON COMMIT DROP AS
  SELECT c.id FROM charges c
  WHERE c.athlete_id IN (SELECT id FROM contas_cadastros_34);
CREATE TEMP TABLE objetos_s3_cadastros_34 ON COMMIT DROP AS
  SELECT DISTINCT cr.object_key
  FROM charge_receipts cr
  WHERE cr.charge_id IN (SELECT id FROM cobrancas_cadastros_34)
     OR cr.sender_id IN (SELECT id FROM contas_cadastros_34);
CREATE TEMP TABLE alvos_treinos_cadastros_34 (id uuid NOT NULL PRIMARY KEY) ON COMMIT DROP;
${inserirUuids('alvos_treinos_cadastros_34', treinos)}
CREATE TEMP TABLE alvos_etapas_cadastros_34 (id uuid NOT NULL PRIMARY KEY) ON COMMIT DROP;
${inserirUuids('alvos_etapas_cadastros_34', etapas)}
CREATE TEMP TABLE alvos_eventos_cadastros_34 (id uuid NOT NULL PRIMARY KEY) ON COMMIT DROP;
${inserirUuids('alvos_eventos_cadastros_34', eventos)}
CREATE TEMP TABLE series_treinos_cadastros_34 ON COMMIT DROP AS
  SELECT DISTINCT ts.series_id
  FROM training_sessions ts
  WHERE ts.id IN (SELECT id FROM alvos_treinos_cadastros_34)
    AND ts.series_id IS NOT NULL;
CREATE TEMP TABLE requisicoes_eventos_cadastros_34 ON COMMIT DROP AS
  SELECT DISTINCT ce.creation_request_id
  FROM club_events ce
  WHERE ce.id IN (SELECT id FROM alvos_eventos_cadastros_34);
DELETE FROM charge_receipts
  WHERE charge_id IN (SELECT id FROM cobrancas_cadastros_34)
     OR sender_id IN (SELECT id FROM contas_cadastros_34);
DELETE FROM charges WHERE id IN (SELECT id FROM cobrancas_cadastros_34);
DELETE FROM users WHERE id IN (SELECT id FROM contas_cadastros_34);
DELETE FROM club_events WHERE id IN (SELECT id FROM alvos_eventos_cadastros_34);
DELETE FROM club_event_creation_requests
  WHERE id IN (SELECT creation_request_id FROM requisicoes_eventos_cadastros_34);
DELETE FROM league_stages WHERE id IN (SELECT id FROM alvos_etapas_cadastros_34);
DELETE FROM training_sessions WHERE id IN (SELECT id FROM alvos_treinos_cadastros_34);
DELETE FROM training_creation_requests
  WHERE series_id IN (SELECT series_id FROM series_treinos_cadastros_34);
DELETE FROM notifications
  WHERE recipient_user_id IN (SELECT id FROM contas_cadastros_34)
     OR resource_id IN (
       SELECT id::text FROM alvos_treinos_cadastros_34
       UNION SELECT id::text FROM alvos_etapas_cadastros_34
       UNION SELECT id::text FROM alvos_eventos_cadastros_34
       UNION SELECT id::text FROM cobrancas_cadastros_34
     );
CREATE TEMP TABLE verificacao_cadastros_34 ON COMMIT DROP AS
  SELECT
    (SELECT count(*) FROM users u JOIN alvos_cadastros_34 a
       ON u.email = a.email
       OR (a.usuario_id IS NOT NULL AND u.id::text = a.usuario_id)) AS usuarios_do_alvo,
    (SELECT count(*) FROM users WHERE id IN (SELECT id FROM contas_cadastros_34)) AS usuarios_selecionados,
    (SELECT count(*) FROM athlete_profiles WHERE user_id IN (SELECT id FROM contas_cadastros_34)) AS perfis,
    (SELECT count(*) FROM cadastro_decisions WHERE user_id IN (SELECT id FROM contas_cadastros_34)) AS decisoes,
    (SELECT count(*) FROM cadastro_receipts WHERE user_id IN (SELECT id FROM contas_cadastros_34)) AS comprovantes,
    (SELECT count(*) FROM notifications WHERE recipient_user_id IN (SELECT id FROM contas_cadastros_34)) AS notificacoes,
    (SELECT count(*) FROM push_subscriptions WHERE user_id IN (SELECT id FROM contas_cadastros_34)) AS assinaturas_push,
    (SELECT count(*) FROM password_recovery_accesses WHERE user_id IN (SELECT id FROM contas_cadastros_34)) AS acessos_recuperacao,
    (SELECT count(*) FROM training_attendance WHERE athlete_id IN (SELECT id FROM contas_cadastros_34)) AS presencas,
    (SELECT count(*) FROM stage_availabilities WHERE athlete_id IN (SELECT id FROM contas_cadastros_34)) AS disponibilidades,
    (SELECT count(*) FROM call_ups WHERE athlete_id IN (SELECT id FROM contas_cadastros_34)) AS convocacoes,
    (SELECT count(*) FROM charges WHERE id IN (SELECT id FROM cobrancas_cadastros_34)) AS cobrancas,
    (SELECT count(*) FROM charge_receipts WHERE charge_id IN (SELECT id FROM cobrancas_cadastros_34) OR sender_id IN (SELECT id FROM contas_cadastros_34)) AS comprovantes_de_cobranca,
    (SELECT count(*) FROM training_sessions WHERE id IN (SELECT id FROM alvos_treinos_cadastros_34)) AS sessoes_de_treino,
    (SELECT count(*) FROM training_creation_requests WHERE series_id IN (SELECT series_id FROM series_treinos_cadastros_34)) AS requisicoes_de_treino,
    (SELECT count(*) FROM training_attendance WHERE training_id IN (SELECT id FROM alvos_treinos_cadastros_34)) AS presencas_de_treino,
    (SELECT count(*) FROM training_reminder_phases WHERE training_id IN (SELECT id FROM alvos_treinos_cadastros_34)) AS fases_de_lembrete,
    (SELECT count(*) FROM push_deliveries WHERE training_id IN (SELECT id FROM alvos_treinos_cadastros_34)) AS entregas_push_de_treino,
    (SELECT count(*) FROM league_stages WHERE id IN (SELECT id FROM alvos_etapas_cadastros_34)) AS etapas_de_liga,
    (SELECT count(*) FROM stage_availabilities WHERE stage_id IN (SELECT id FROM alvos_etapas_cadastros_34)) AS disponibilidades_de_etapa,
    (SELECT count(*) FROM league_stage_position_slots WHERE stage_id IN (SELECT id FROM alvos_etapas_cadastros_34)) AS vagas_de_etapa,
    (SELECT count(*) FROM call_ups WHERE stage_id IN (SELECT id FROM alvos_etapas_cadastros_34)) AS convocacoes_de_etapa,
    (SELECT count(*) FROM push_deliveries WHERE league_stage_id IN (SELECT id FROM alvos_etapas_cadastros_34)) AS entregas_push_de_etapa,
    (SELECT count(*) FROM club_events WHERE id IN (SELECT id FROM alvos_eventos_cadastros_34)) AS eventos_de_clube,
    (SELECT count(*) FROM club_event_creation_requests WHERE id IN (SELECT creation_request_id FROM requisicoes_eventos_cadastros_34)) AS requisicoes_de_evento,
    (SELECT count(*) FROM notifications WHERE resource_id IN (
       SELECT id::text FROM alvos_treinos_cadastros_34
       UNION SELECT id::text FROM alvos_etapas_cadastros_34
       UNION SELECT id::text FROM alvos_eventos_cadastros_34
       UNION SELECT id::text FROM cobrancas_cadastros_34
     )) AS notificacoes_de_recursos;
DO $$
DECLARE
  v_contagens jsonb;
BEGIN
  SELECT to_jsonb(v) INTO v_contagens FROM verificacao_cadastros_34 v;
  IF EXISTS (
    SELECT 1
    FROM jsonb_each_text(v_contagens) AS item(chave, valor)
    WHERE item.valor::bigint <> 0
  ) THEN
    RAISE EXCEPTION 'limpeza 3.4: resíduo após excluir dados descartáveis: %', v_contagens;
  END IF;
END
$$;
SELECT 'LIMPEZA_CADASTROS_34=' || concat_ws('|',
  usuarios_do_alvo,
  usuarios_selecionados,
  perfis,
  decisoes,
  comprovantes,
  notificacoes,
  assinaturas_push,
  acessos_recuperacao,
  presencas,
  disponibilidades,
  convocacoes,
  cobrancas,
  comprovantes_de_cobranca,
  sessoes_de_treino,
  requisicoes_de_treino,
  presencas_de_treino,
  fases_de_lembrete,
  entregas_push_de_treino,
  etapas_de_liga,
  disponibilidades_de_etapa,
  vagas_de_etapa,
  convocacoes_de_etapa,
  entregas_push_de_etapa,
  eventos_de_clube,
  requisicoes_de_evento,
  notificacoes_de_recursos
)
FROM verificacao_cadastros_34;
SELECT 'OBJETOS_S3_CADASTROS_34=' || COALESCE(string_agg(object_key, '|' ORDER BY object_key), '')
FROM objetos_s3_cadastros_34;
COMMIT;
`;
    const saida = executarDocker(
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
    const linhas = saida.split(/\r?\n/);
    const prefixo = 'LIMPEZA_CADASTROS_34=';
    const linha = linhas.find((item) => item.startsWith(prefixo));
    if (!linha) {
      throw new Error(`limpeza 3.4: psql não devolveu a verificação; saída: ${saida.trim()}`);
    }
    const contagens = linha.slice(prefixo.length).split('|');
    if (contagens.length !== 26 || contagens.some((valor) => valor !== '0')) {
      throw new Error(`limpeza 3.4: resíduo após excluir dados descartáveis: ${linha}`);
    }
    const prefixoObjetos = 'OBJETOS_S3_CADASTROS_34=';
    const linhaObjetos = linhas.find((item) => item.startsWith(prefixoObjetos));
    if (!linhaObjetos) {
      throw new Error(`limpeza 3.4: psql não devolveu os objetos S3; saída: ${saida.trim()}`);
    }
    const bruto = linhaObjetos.slice(prefixoObjetos.length);
    const chaves = bruto === '' ? [] : bruto.split('|');
    if (chaves.some((chave) => !PADRAO_CHAVE_S3.test(chave))) {
      throw new Error(`limpeza 3.4: psql devolveu chave S3 fora do padrão: ${bruto}`);
    }
    for (const chave of chaves) {
      objetosS3Descartaveis.add(chave);
    }
    contasDescartaveisCriadas.clear();
    treinosDescartaveisCriados.clear();
    etapasDescartaveisCriadas.clear();
    eventosDescartaveisCriados.clear();
  }
  if (objetosS3Descartaveis.size > 0) {
    const chaves = [...objetosS3Descartaveis].sort();
    removerObjetosDoS3(chaves);
    objetosS3Descartaveis.clear();
  }
}

export async function criarCadastroPendente(
  browser: Browser,
  rotulo: string,
  categoriaId: CategoriaId,
): Promise<{ identidade: IdentidadeDescartavel; usuarioId: string }> {
  const identidade = novaIdentidade(rotulo);
  registrarContaDescartavel(identidade);
  const contexto = await abrirContexto(browser);
  try {
    const pagina = await contexto.newPage();
    await pagina.goto('/login');
    const usuarioId = await cadastrarDescartavelViaApi(pagina, identidade, categoriaId);
    registrarContaDescartavel(identidade, usuarioId);
    return { identidade, usuarioId };
  } finally {
    await contexto.close();
  }
}

/** Cadastro descartável aprovado (ativo) para os cenários de cobrança. */
export async function criarAtletaDescartavelAtivo(
  browser: Browser,
  paginaAdmin: Page,
  rotulo: string,
  categoriaId: CategoriaId,
): Promise<{ identidade: IdentidadeDescartavel; usuarioId: string }> {
  const { identidade, usuarioId } = await criarCadastroPendente(browser, rotulo, categoriaId);
  const fila = await filaDeCadastros(paginaAdmin, 'pending_approval', categoriaId);
  const cadastro = cadastroPorUsuario(fila, usuarioId);
  await aprovarCadastroViaApi(paginaAdmin, usuarioId, cadastro.revision);
  return { identidade, usuarioId };
}

export interface CobrancaCriadaNaApi {
  id: string;
  atletaId: string;
  estado: string;
}

export async function criarCobrancaViaApi(
  paginaAdmin: Page,
  pedido: {
    categoria: CategoriaId;
    titulo: string;
    valorCentavos: number;
    atletaIds: string[];
  },
): Promise<CobrancaCriadaNaApi> {
  const vencimento = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const resposta = await lerJsonIdentidade(paginaAdmin, 'POST', '/api/admin/cobrancas', {
    categoria: pedido.categoria,
    titulo: pedido.titulo,
    valor_centavos: pedido.valorCentavos,
    vencimento,
    atleta_ids: pedido.atletaIds,
  });
  expect([200, 201], 'POST /api/admin/cobrancas').toContain(resposta.status);
  const lista = comoRegistro(resposta.corpo, 'criação de cobrança').cobrancas;
  if (!Array.isArray(lista) || lista.length !== 1) {
    throw new Error('CADASTROS-FORMA: criação de cobrança sem exatamente uma cobrança');
  }
  const cobranca = comoRegistro(lista[0], 'cobrança criada');
  return {
    id: textoDe(cobranca, 'id', 'cobrança criada'),
    atletaId: textoDe(cobranca, 'atleta_id', 'cobrança criada'),
    estado: textoDe(cobranca, 'estado', 'cobrança criada'),
  };
}

export interface EnvioDeComprovante {
  id: string;
  cobrancaId: string;
  estado: string;
}

/** Upload multipart real do comprovante pelo titular, como em A12. */
export async function enviarComprovanteViaApi(
  paginaTitular: Page,
  cobrancaId: string,
): Promise<EnvioDeComprovante> {
  const resposta = await paginaTitular.evaluate(
    async (pedido) => {
      const formulario = new FormData();
      formulario.append(
        'arquivo',
        new Blob([new Uint8Array(pedido.bytes)], { type: pedido.tipoConteudo }),
        pedido.nome,
      );
      const retorno = await fetch(`/api/atleta/cobrancas/${pedido.cobrancaId}/comprovante`, {
        method: 'POST',
        credentials: 'same-origin',
        body: formulario,
      });
      const corpo: unknown = await retorno.json().catch(() => null);
      return { status: retorno.status, corpo };
    },
    {
      cobrancaId,
      bytes: Array.from(COMPROVANTE_PNG.bytes),
      nome: COMPROVANTE_PNG.nome,
      tipoConteudo: COMPROVANTE_PNG.tipoConteudo,
    },
  );
  expect(resposta.status, 'POST comprovante do titular').toBe(201);
  const registro = comoRegistro(resposta.corpo, 'envio de comprovante');
  return {
    id: textoDe(registro, 'id', 'envio de comprovante'),
    cobrancaId: textoDe(registro, 'cobranca_id', 'envio de comprovante'),
    estado: textoDe(registro, 'estado', 'envio de comprovante'),
  };
}

export interface ItemDaFilaDaRevisao {
  id: string;
  cobrancaId: string;
  categoria: string;
  atletaId: string;
  estado: string;
}

/** GET /api/admin/financeiro/comprovantes?categoria=<id> (fila de B06). */
export async function lerFilaDaRevisaoApi(
  paginaAdmin: Page,
  categoria: string,
): Promise<ItemDaFilaDaRevisao[]> {
  const { status, corpo } = await lerJsonIdentidade(
    paginaAdmin,
    'GET',
    `/api/admin/financeiro/comprovantes?categoria=${encodeURIComponent(categoria)}`,
  );
  expect(status, 'GET fila de revisão de comprovantes').toBe(200);
  const lista = comoRegistro(corpo, 'fila de revisão').comprovantes;
  if (!Array.isArray(lista)) {
    throw new Error('CADASTROS-FORMA: fila de revisão sem lista comprovantes');
  }
  return lista.map((item) => {
    const registro = comoRegistro(item, 'comprovante da fila de revisão');
    return {
      id: textoDe(registro, 'id', 'comprovante da fila de revisão'),
      cobrancaId: textoDe(registro, 'cobranca_id', 'comprovante da fila de revisão'),
      categoria: textoDe(registro, 'categoria', 'comprovante da fila de revisão'),
      atletaId: textoDe(registro, 'atleta_id', 'comprovante da fila de revisão'),
      estado: textoDe(registro, 'estado', 'comprovante da fila de revisão'),
    };
  });
}

export interface DecisaoDaRevisao {
  id: string;
  cobrancaId: string;
  estado: string;
  resultado: string;
}

async function decidirComprovanteViaApi(
  paginaAdmin: Page,
  cobrancaId: string,
  envioId: string,
  decisao: 'confirmar' | 'recusar',
): Promise<DecisaoDaRevisao> {
  const resposta = await lerJsonIdentidade(
    paginaAdmin,
    'POST',
    `/api/admin/cobrancas/${cobrancaId}/comprovantes/${envioId}/${decisao}`,
    {},
  );
  expect(resposta.status, `${decisao} comprovante em análise`).toBe(200);
  const registro = comoRegistro(resposta.corpo, `decisão ${decisao} do comprovante`);
  return {
    id: textoDe(registro, 'id', `decisão ${decisao}`),
    cobrancaId: textoDe(registro, 'cobranca_id', `decisão ${decisao}`),
    estado: textoDe(registro, 'estado', `decisão ${decisao}`),
    resultado: textoDe(registro, 'resultado', `decisão ${decisao}`),
  };
}

export async function confirmarComprovanteViaApi(
  paginaAdmin: Page,
  cobrancaId: string,
  envioId: string,
): Promise<DecisaoDaRevisao> {
  return decidirComprovanteViaApi(paginaAdmin, cobrancaId, envioId, 'confirmar');
}

export async function recusarComprovanteViaApi(
  paginaAdmin: Page,
  cobrancaId: string,
  envioId: string,
): Promise<DecisaoDaRevisao> {
  return decidirComprovanteViaApi(paginaAdmin, cobrancaId, envioId, 'recusar');
}

/** Abre sessão real do titular descartável (após aprovação) e espera Início. */
export async function abrirSessaoDoTitular(
  browser: Browser,
  identidade: IdentidadeDescartavel,
): Promise<SessaoComCredenciais> {
  const sessao = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
  await sessao.pagina.waitForURL('**/inicio', { timeout: 20_000 });
  return sessao;
}

/** Descrição acessível do seletor de categoria na ordem do catálogo. */
export function descricaoDoSeletor(pagina: Page, categoriaId: string): Locator {
  return pagina.locator(`#seletor-categoria-${categoriaId}-descricao`);
}

export function botaoDaCategoria(pagina: Page, nomeCategoria: string): Locator {
  return pagina
    .getByRole('group', { name: 'Categorias' })
    .getByRole('button', { name: nomeCategoria, exact: true });
}

export function badgeDaCategoria(pagina: Page, nomeCategoria: string): Locator {
  return botaoDaCategoria(pagina, nomeCategoria).locator(
    'span[aria-label$="pendência"], span[aria-label$="pendências"]',
  );
}

export function resumoDaCategoria(pagina: Page, nomeCategoria: string): Locator {
  return pagina.locator(`section[aria-label="Resumo de ${nomeCategoria}"]`);
}

export function quantidadeNoResumo(pagina: Page, nomeCategoria: string): Locator {
  return resumoDaCategoria(pagina, nomeCategoria).locator('.font-headline');
}

export function atalhoDeCadastrosDaCategoria(pagina: Page, categoriaId: string): Locator {
  return pagina.locator(`a[href="/admin/cadastros?category_id=${categoriaId}"]`);
}

export { CONTAS };
