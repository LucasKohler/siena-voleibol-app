// Fixtures e leituras/escritas da API da central A21 (lote 6.2).
// As chamadas saem da sessão real do navegador, com Origin da mesma origem nas
// mutações, como o app faz. Os casos que produzem avisos usam contas
// descartáveis na categoria fixture e2e_sem_elegiveis, registradas no teardown
// 3.4 (e-mail sintético + UUID) e removidas com seus dependentes ao fim de cada
// caso; a massa 1.2 permanece somente leitura. A preparação de avisos antigos
// para paginação/agrupamento grava apenas no PostgreSQL descartável da execução
// e somente para a conta descartável registrada.

import { spawnSync } from 'node:child_process';

import { expect, type Page } from '@playwright/test';

import { registrarContaDescartavel } from './cadastros';
import {
  cadastrarDescartavelViaApi,
  filaDeCadastros,
  lerJsonIdentidade,
  novaIdentidade,
  type IdentidadeDescartavel,
} from './identidade';

export interface AvisoDaCentralApi {
  id: string;
  type: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
  destination: string | null;
}

export interface CaixaDaCentralApi {
  notifications: AvisoDaCentralApi[];
  unread_count: number;
  next_cursor: string | null;
  latest_id: string | null;
}

export interface RespostaDaContagem {
  unread_count: number;
}

export interface LeituraHttp<T> {
  status: number;
  corpo: T;
}

export interface ContaAtivaDescartavel {
  identidade: IdentidadeDescartavel;
  usuarioID: string;
  categoriaId: string;
}

export interface AvisoPreparadoDescartavel {
  id: string;
  type: string;
  sourceEventKey: string;
  resourceId: string | null;
  title: string;
  body: string;
  createdAgoSeconds: number;
  readAgoSeconds: number | null;
}

/** Fetch de mesma origem na sessão do navegador, com JSON lido sem lançar. */
export async function pedirCentral<T>(
  pagina: Page,
  metodo: 'GET' | 'PATCH' | 'POST' | 'PUT',
  caminho: string,
  corpo?: unknown,
): Promise<LeituraHttp<T>> {
  return pagina.evaluate(
    async (pedido) => {
      const cabecalhos: Record<string, string> = {
        'content-type': 'application/json',
      };
      if (pedido.metodo !== 'GET') {
        cabecalhos.Origin = window.location.origin;
      }
      const resposta = await fetch(pedido.caminho, {
        method: pedido.metodo,
        credentials: 'same-origin',
        headers: cabecalhos,
        body: pedido.corpo === undefined ? undefined : JSON.stringify(pedido.corpo),
      });
      const lido: unknown = await resposta.json().catch(() => null);
      return { status: resposta.status, corpo: lido as never };
    },
    { metodo, caminho, corpo },
  );
}

function validarCaixa(caixa: CaixaDaCentralApi, contexto: string): CaixaDaCentralApi {
  if (typeof caixa !== 'object' || caixa === null || !Array.isArray(caixa.notifications)) {
    throw new Error(`NOTIFICACOES-FORMA: ${contexto} sem lista notifications`);
  }
  for (const aviso of caixa.notifications) {
    if (
      typeof aviso?.id !== 'string' ||
      typeof aviso.type !== 'string' ||
      typeof aviso.title !== 'string' ||
      typeof aviso.body !== 'string' ||
      typeof aviso.created_at !== 'string' ||
      !(aviso.read_at === null || typeof aviso.read_at === 'string') ||
      !(aviso.destination === null || typeof aviso.destination === 'string')
    ) {
      throw new Error(`NOTIFICACOES-FORMA: aviso inválido em ${contexto}`);
    }
  }
  if (typeof caixa.unread_count !== 'number') {
    throw new Error(`NOTIFICACOES-FORMA: ${contexto} sem unread_count numérico`);
  }
  return caixa;
}

export async function lerCaixaDeNotificacoes(
  pagina: Page,
  limite = 50,
): Promise<CaixaDaCentralApi> {
  const leitura = await pedirCentral<CaixaDaCentralApi>(
    pagina,
    'GET',
    `/api/notificacoes?limit=${limite}`,
  );
  expect(leitura.status, `GET /api/notificacoes?limit=${limite}`).toBe(200);
  return validarCaixa(leitura.corpo, 'GET /api/notificacoes');
}

export async function pedirMarcarAvisoComoLido(
  pagina: Page,
  avisoID: string,
): Promise<LeituraHttp<RespostaDaContagem>> {
  return pedirCentral<RespostaDaContagem>(
    pagina,
    'PATCH',
    `/api/notificacoes/${encodeURIComponent(avisoID)}/ler`,
  );
}

export async function marcarAvisoComoLido(
  pagina: Page,
  avisoID: string,
): Promise<RespostaDaContagem> {
  const leitura = await pedirMarcarAvisoComoLido(pagina, avisoID);
  expect(leitura.status, `PATCH /api/notificacoes/${avisoID}/ler`).toBe(200);
  return leitura.corpo;
}

export async function pedirMarcarLidasAte(
  pagina: Page,
  limiteID: string,
): Promise<LeituraHttp<RespostaDaContagem>> {
  return pedirCentral<RespostaDaContagem>(pagina, 'PATCH', '/api/notificacoes/ler-ate', {
    id: limiteID,
  });
}

export async function marcarLidasAte(
  pagina: Page,
  limiteID: string,
): Promise<RespostaDaContagem> {
  const leitura = await pedirMarcarLidasAte(pagina, limiteID);
  expect(leitura.status, 'PATCH /api/notificacoes/ler-ate').toBe(200);
  return leitura.corpo;
}

/**
 * Deixa a caixa da própria conta com todos os avisos já lidos. Usada só em
 * contas descartáveis e para limpar avisos de mutações do próprio caso; a
 * caixa da massa 1.2 nunca é alterada.
 */
export async function limparCaixaDeAvisos(pagina: Page): Promise<void> {
  const caixa = await lerCaixaDeNotificacoes(pagina);
  for (const aviso of caixa.notifications) {
    if (aviso.read_at === null) {
      await marcarAvisoComoLido(pagina, aviso.id);
    }
  }
  const restante = await lerCaixaDeNotificacoes(pagina);
  expect(
    restante.unread_count,
    JSON.stringify(restante.notifications.filter((aviso) => aviso.read_at === null)),
  ).toBe(0);
}

/**
 * Marca como lidas apenas os avisos da própria conta que citam o marcador
 * único do caso (título, corpo ou destino). É usada nas contas da massa
 * atingidas por mutações de categoria para devolver o sino ao estado anterior
 * sem tocar nas notificações da seed.
 */
export async function marcarAvisosComMarcadorComoLidos(
  pagina: Page,
  marcador: string,
): Promise<void> {
  const caixa = await lerCaixaDeNotificacoes(pagina);
  for (const aviso of caixa.notifications) {
    const combina =
      aviso.title.includes(marcador) ||
      aviso.body.includes(marcador) ||
      (aviso.destination ?? '').includes(marcador);
    if (aviso.read_at === null && combina) {
      await marcarAvisoComoLido(pagina, aviso.id);
    }
  }
}

/**
 * Cria uma conta descartável ativa pelo fluxo real de cadastro (API A03/A04/A05)
 * e decisão de B02 (API de aprovação). A sessão da página do titular continua
 * válida e termina em /inicio já com a conta ativa.
 */
export async function criarContaAtivaDescartavel(
  pagina: Page,
  paginaAdmin: Page,
  rotulo: string,
  categoriaId = 'e2e_sem_elegiveis',
): Promise<ContaAtivaDescartavel> {
  const identidade = novaIdentidade(`6.2-${rotulo}`);
  registrarContaDescartavel(identidade);
  await pagina.goto('/login');
  const usuarioID = await cadastrarDescartavelViaApi(pagina, identidade, categoriaId);
  registrarContaDescartavel(identidade, usuarioID);
  const fila = await filaDeCadastros(paginaAdmin, 'pending_approval', categoriaId);
  const cadastro = fila.find((item) => item.user_id === usuarioID);
  expect(cadastro, `cadastro descartável ${rotulo} na fila de B02`).toBeTruthy();
  const decisao = await lerJsonIdentidade(
    paginaAdmin,
    'POST',
    `/api/admin/cadastros/${usuarioID}/aprovar`,
    { revision: cadastro?.revision },
  );
  expect(decisao.status, `aprovação do cadastro descartável ${rotulo}`).toBe(200);
  await pagina.goto('/cadastro/em-analise');
  await pagina.waitForURL('**/inicio');
  return { identidade, usuarioID, categoriaId };
}

const UUID_STRITO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJETO_DESCARTÁVEL = /^siena-e2e-\d+-[0-9a-f]{8}$/;

function textoPsql(valor: string, rotulo: string): string {
  if (valor.includes('\u0000')) {
    throw new Error(`preparo 6.2: ${rotulo} contém caractere nulo`);
  }
  return `'${valor.replace(/'/g, "''")}'`;
}

function executarPsqlDescartavel(sql: string): string {
  const bruto = process.env.DATABASE_URL;
  if (!bruto) {
    throw new Error('preparo 6.2: DATABASE_URL ausente; rode pelo scripts/testar-e2e.ps1');
  }
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    throw new Error('preparo 6.2: DATABASE_URL inválida');
  }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) || !url.port) {
    throw new Error('preparo 6.2: DATABASE_URL precisa apontar para o PostgreSQL descartável de loopback');
  }
  const usuario = decodeURIComponent(url.username);
  const banco = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/^[A-Za-z0-9_]+$/.test(usuario) || !/^[A-Za-z0-9_]+$/.test(banco)) {
    throw new Error('preparo 6.2: usuário ou banco inesperado em DATABASE_URL');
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
    throw new Error(`preparo 6.2: falha ao inspecionar contêineres (${listagem.error?.message ?? listagem.stderr})`);
  }
  const candidatos: string[] = [];
  for (const linha of listagem.stdout.split(/\r?\n/)) {
    if (linha.trim() === '') continue;
    const campos = linha.split('\t');
    if (campos.length !== 4) {
      throw new Error('preparo 6.2: saída inesperada do Docker');
    }
    const [id, projeto, servico, portas] = campos.map((campo) => campo.trim());
    if (servico !== 'postgres' || !PROJETO_DESCARTÁVEL.test(projeto)) continue;
    if (!portas.split(',').map((item) => item.trim()).includes(publicacaoEsperada)) continue;
    if (!/^[0-9a-f]+$/i.test(id)) {
      throw new Error('preparo 6.2: contêiner PostgreSQL descartável com ID inválido');
    }
    candidatos.push(id);
  }
  if (candidatos.length !== 1) {
    throw new Error(`preparo 6.2: esperado um PostgreSQL descartável em ${publicacaoEsperada}, achados ${candidatos.length}`);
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
    throw new Error(`preparo 6.2: psql falhou (${String(resultado.status)}): ${detalhe}`);
  }
  return resultado.stdout ?? '';
}

/**
 * Substitui a caixa da conta descartável por avisos preparados no PostgreSQL
 * descartável da execução. O alvo é conferido por UUID, e-mail sintético,
 * papel ativo e categoria antes de qualquer escrita; a massa 1.2 nunca é alvo.
 */
export function prepararAvisosDescartaveis(
  conta: ContaAtivaDescartavel,
  avisos: readonly AvisoPreparadoDescartavel[],
): void {
  if (!UUID_STRITO.test(conta.usuarioID)) {
    throw new Error('preparo 6.2: UUID da conta descartável inválido');
  }
  if (!/^e2e-[a-z0-9-]+@siena\.invalid$/.test(conta.identidade.email)) {
    throw new Error('preparo 6.2: conta fora do padrão sintético');
  }
  if (!/^[a-z0-9_]+$/.test(conta.categoriaId)) {
    throw new Error('preparo 6.2: categoria inesperada');
  }
  const linhas = avisos.map((aviso, indice) => {
    if (!UUID_STRITO.test(aviso.id)) {
      throw new Error(`preparo 6.2: id inválido no aviso ${indice}`);
    }
    if (aviso.resourceId !== null && aviso.resourceId === '') {
      throw new Error(`preparo 6.2: resourceId vazio no aviso ${indice}`);
    }
    if (!Number.isInteger(aviso.createdAgoSeconds) || aviso.createdAgoSeconds < 0) {
      throw new Error(`preparo 6.2: createdAgoSeconds inválido no aviso ${indice}`);
    }
    const criado = `now() - make_interval(secs => ${aviso.createdAgoSeconds})`;
    const lido =
      aviso.readAgoSeconds === null
        ? 'NULL'
        : `now() - make_interval(secs => ${Number(aviso.readAgoSeconds)})`;
    return `(${textoPsql(aviso.id, 'id')}::uuid, v_usuario, v_categoria, ${textoPsql(
      aviso.type,
      'type',
    )}, ${textoPsql(aviso.sourceEventKey, 'source_event_key')}, ${
      aviso.resourceId === null ? 'NULL' : `${textoPsql(aviso.resourceId, 'resource_id')}::text`
    }, ${textoPsql(aviso.title, 'title')}, ${textoPsql(aviso.body, 'body')}, ${criado}, ${lido})`;
  });
  const insercao =
    linhas.length === 0
      ? ''
      : `INSERT INTO notifications (id, recipient_user_id, category_id, type, source_event_key, resource_id, title, body, created_at, read_at) VALUES
    ${linhas.join(',\n    ')};`;
  const sql = `
BEGIN;
DO $$
DECLARE
  v_usuario uuid;
  v_categoria text;
BEGIN
  SELECT u.id, p.category_id INTO v_usuario, v_categoria
  FROM users u
  JOIN athlete_profiles p ON p.user_id = u.id
  WHERE u.id = ${textoPsql(conta.usuarioID, 'usuario')}::uuid
    AND u.email = ${textoPsql(conta.identidade.email, 'email')}
    AND u.role = 'athlete'
    AND u.status = 'active'
    AND p.category_id = ${textoPsql(conta.categoriaId, 'categoria')};
  IF v_usuario IS NULL THEN
    RAISE EXCEPTION 'preparo 6.2: conta descartável não encontrada na categoria esperada';
  END IF;
  DELETE FROM notifications WHERE recipient_user_id = v_usuario;
  ${insercao}
END
$$;
COMMIT;
`;
  executarPsqlDescartavel(sql);
}
