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
import { abrirContexto } from './papeis';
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

export interface LinhaDoPainelApi {
  id: string;
  nome: string;
  atletasAtivos: number;
  cadastrosPendentes: number;
  comprovantesPendentes: number;
  pendingTotal: number;
}

/** GET /api/admin/painel na sessão do admin, com a forma estrita do contrato. */
export async function lerPainelApi(paginaAdmin: Page): Promise<LinhaDoPainelApi[]> {
  const { status, corpo } = await lerJsonIdentidade(paginaAdmin, 'GET', '/api/admin/painel');
  expect(status, 'GET /api/admin/painel na sessão do admin').toBe(200);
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

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function executarDocker(args: string[], entrada?: string): string {
  const resultado = spawnSync('docker', args, {
    encoding: 'utf8',
    input: entrada,
    timeout: 30_000,
    windowsHide: true,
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
 * Localiza o contêiner da execução descartável pelo mapeamento exato de porta
 * e pelos labels Compose de serviço PostgreSQL e projeto siena-e2e do runner.
 * Exige um único candidato: banco externo ou colisão recusam antes do psql.
 */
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
      throw new Error('limpeza 3.4: saída inesperada ao inspecionar contêineres do Docker');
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
      throw new Error('limpeza 3.4: contêiner PostgreSQL descartável com ID inválido');
    }
    candidatos.push(id);
  }
  if (candidatos.length !== 1) {
    const motivo =
      candidatos.length === 0
        ? `nenhum contêiner PostgreSQL do projeto descartável siena-e2e publica exatamente ${publicacaoEsperada}`
        : `mais de um contêiner PostgreSQL do projeto descartável siena-e2e publica exatamente ${publicacaoEsperada} (${candidatos.length} candidatos)`;
    throw new Error(`limpeza 3.4: ${motivo}; recusando executar psql`);
  }
  return candidatos[0];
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

/**
 * Remove as contas criadas por este módulo e seus dependentes (perfis, decisões,
 * notificações, cobranças e comprovantes), conferindo em seguida que nenhuma
 * linha dessas tabelas ficou associada às identidades registradas.
 */
export function limparContasDescartaveisCriadas(): void {
  const contas = [...contasDescartaveisCriadas.values()];
  if (contas.length === 0) {
    return;
  }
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
  const sql = `
BEGIN;
CREATE TEMP TABLE alvos_cadastros_34 (
  email text NOT NULL PRIMARY KEY,
  usuario_id text
) ON COMMIT DROP;
INSERT INTO alvos_cadastros_34 (email, usuario_id) VALUES
    ${valores};
CREATE TEMP TABLE contas_cadastros_34 ON COMMIT DROP AS
  SELECT DISTINCT u.id
  FROM users u
  JOIN alvos_cadastros_34 a
    ON u.email = a.email
   AND (a.usuario_id IS NULL OR u.id::text = a.usuario_id);
CREATE TEMP TABLE cobrancas_cadastros_34 ON COMMIT DROP AS
  SELECT c.id FROM charges c
  WHERE c.athlete_id IN (SELECT id FROM contas_cadastros_34);
DELETE FROM charge_receipts
  WHERE charge_id IN (SELECT id FROM cobrancas_cadastros_34)
     OR sender_id IN (SELECT id FROM contas_cadastros_34);
DELETE FROM charges WHERE id IN (SELECT id FROM cobrancas_cadastros_34);
DELETE FROM users WHERE id IN (SELECT id FROM contas_cadastros_34);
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
    (SELECT count(*) FROM charge_receipts WHERE charge_id IN (SELECT id FROM cobrancas_cadastros_34) OR sender_id IN (SELECT id FROM contas_cadastros_34)) AS comprovantes_de_cobranca;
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
    RAISE EXCEPTION 'limpeza 3.4: resíduo após excluir contas descartáveis: %', v_contagens;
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
  comprovantes_de_cobranca
)
FROM verificacao_cadastros_34;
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
  const prefixo = 'LIMPEZA_CADASTROS_34=';
  const linha = saida.split(/\r?\n/).find((item) => item.startsWith(prefixo));
  if (!linha) {
    throw new Error(`limpeza 3.4: psql não devolveu a verificação; saída: ${saida.trim()}`);
  }
  const contagens = linha.slice(prefixo.length).split('|');
  if (contagens.length !== 13 || contagens.some((valor) => valor !== '0')) {
    throw new Error(`limpeza 3.4: resíduo após excluir contas descartáveis: ${linha}`);
  }
  contasDescartaveisCriadas.clear();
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
