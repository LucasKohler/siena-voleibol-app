// Apoio da suíte Financeiro 5.1: lê e escreve pela fronteira HTTP real da
// sessão do navegador (mesma origem e cookie), cria massas efêmeras por API e
// concentra os formatos exatos que as telas A11/A12/B06/B07 exibem. Nenhum
// caso altera seed.sql: as cobranças novas nascem pelo B07 e os comprovantes
// pelos arquivos versionados em fixtures/arquivos.ts. O PIX global, quando um
// caso o edita, é restaurado no finally para a verificação da massa continuar
// válida em qualquer ordem. A tarefa 5.2 acrescenta a leitura anônima do
// objeto no bucket privado e o acesso ao canal de relógio/ciclo do modo
// controlado, sem mudar os helpers congelados da 5.1.

import { expect, type Page } from '@playwright/test';

import type { ArquivoSeed } from './arquivos';
import { CONTAS, type ContaSeed } from './dados';

export const CATEGORIA_DO_FINANCEIRO = 'masc_comp';
export const CATEGORIA_DE_PUBLICACAO = 'masc_base';
export const CATEGORIA_DE_SELECAO = 'fem_base';
// A08 fotografa a Home de femBaseTitular e A07 a de mascCompTitular; a
// publicação em lote usa fem_comp para o aviso novo não mexer no sino delas.
export const CATEGORIA_DE_PUBLICACAO_EM_LOTE = 'fem_comp';

export type Leitura<T> = { status: number; corpo: T };

export type CobrancaDaApi = {
  id: string;
  categoria: string;
  titulo: string;
  valor_centavos: string;
  vencimento: string;
  status: string;
};

export type ComprovanteDaApi = {
  id: string;
  enviado_em: string;
  resultado: 'confirmed' | 'rejected' | null;
};

export type DetalheDaApi = CobrancaDaApi & { comprovantes: ComprovanteDaApi[] };

export type CriadaDaApi = {
  id: string;
  categoria: string;
  titulo: string;
  valor_centavos: number;
  vencimento: string;
  atleta_id: string;
  estado: string;
};

export type DestinatarioDaApi = { id: string; nome: string };

export type PixDaApi = {
  codigo_pix: string | null;
  atualizado_por: string | null;
  atualizado_em: string | null;
};

export type ItemDaFilaDaApi = {
  id: string;
  cobranca_id: string;
  categoria: string;
  atleta_id: string;
  atleta_nome: string;
  titulo: string;
  valor_centavos: number | string;
  vencimento: string;
  estado: string;
  enviado_em: string;
};

export type ResumoMensalDaApi = {
  recebido_centavos: number;
  em_aberto_centavos: number;
  pendentes_revisao_quantidade: number;
};

export type CobrancaAdministrativaDaApi = {
  id: string;
  atleta_id: string;
  atleta_nome: string;
  categoria: string;
  titulo: string;
  valor_centavos: string;
  vencimento: string;
  status: string;
};

export type ListaAdministrativaDaApi = {
  cobrancas: CobrancaAdministrativaDaApi[];
  resumo_mensal: ResumoMensalDaApi;
};

export type DecisaoDaApi = {
  id: string;
  cobranca_id: string;
  categoria: string;
  estado: string;
  resultado: 'confirmed' | 'rejected';
  revisado_por: string;
  revisado_em: string;
};

export type CancelamentoDaApi = {
  id: string;
  categoria: string;
  estado: string;
  motivo: string;
  cancelado_por: string;
  cancelado_em: string;
};

export type AcessoDaApi = { url: string; expira_em: string };

export type RelogioDaApi = { agora: string };

export type CicloDaApi = {
  etapas_encerradas: number;
  cobrancas_vencidas: number;
  comprovantes_removidos: number;
  lembretes: {
    fases: number;
    avisos: number;
    entregas: number;
    enviados: number;
    falhas: number;
    indeterminados: number;
  };
};

export async function pedirJson<T>(
  pagina: Page,
  metodo: string,
  caminho: string,
  corpo?: unknown,
): Promise<Leitura<T>> {
  const resultado = await pagina.evaluate(
    async (pedido) => {
      const resposta = await fetch(pedido.caminho, {
        method: pedido.metodo,
        credentials: 'same-origin',
        headers: pedido.temCorpo ? { 'content-type': 'application/json' } : undefined,
        body: pedido.temCorpo ? JSON.stringify(pedido.corpo) : undefined,
      });
      const lido: unknown = await resposta.json().catch(() => null);
      return { status: resposta.status, corpo: lido as never };
    },
    { metodo, caminho, corpo, temCorpo: corpo !== undefined },
  );
  return resultado as Leitura<T>;
}

async function exigirOk<T>(
  pagina: Page,
  metodo: string,
  caminho: string,
  corpo?: unknown,
): Promise<T> {
  const leitura = await pedirJson<T>(pagina, metodo, caminho, corpo);
  expect(leitura.status, `${metodo} ${caminho}`).toBe(200);
  return leitura.corpo;
}

export async function listarCobrancasDoAtleta(pagina: Page): Promise<CobrancaDaApi[]> {
  const corpo = await exigirOk<{ cobrancas: CobrancaDaApi[] }>(
    pagina,
    'GET',
    '/api/atleta/cobrancas',
  );
  expect(Array.isArray(corpo.cobrancas)).toBe(true);
  return corpo.cobrancas;
}

export async function consultarCobrancaDoAtleta(
  pagina: Page,
  cobrancaId: string,
): Promise<DetalheDaApi> {
  return exigirOk<DetalheDaApi>(
    pagina,
    'GET',
    `/api/atleta/cobrancas/${encodeURIComponent(cobrancaId)}`,
  );
}

export async function lerDestinatarios(
  pagina: Page,
  categoria: string,
): Promise<DestinatarioDaApi[]> {
  const corpo = await exigirOk<{ atletas: DestinatarioDaApi[] }>(
    pagina,
    'GET',
    `/api/admin/cobrancas/destinatarios?categoria=${encodeURIComponent(categoria)}`,
  );
  return corpo.atletas;
}

export async function criarCobrancaApi(
  paginaAdmin: Page,
  escrita: {
    categoria: string;
    titulo: string;
    valorCentavos: number;
    vencimento: string;
    atletaIds?: string[];
  },
): Promise<CriadaDaApi[]> {
  const pedido: Record<string, unknown> = {
    categoria: escrita.categoria,
    titulo: escrita.titulo,
    valor_centavos: escrita.valorCentavos,
    vencimento: escrita.vencimento,
  };
  if (escrita.atletaIds !== undefined) {
    pedido.atleta_ids = escrita.atletaIds;
  }
  const leitura = await pedirJson<{ cobrancas: CriadaDaApi[] }>(
    paginaAdmin,
    'POST',
    '/api/admin/cobrancas',
    pedido,
  );
  expect(leitura.status, 'POST /api/admin/cobrancas').toBe(201);
  expect(leitura.corpo.cobrancas.length).toBeGreaterThan(0);
  return leitura.corpo.cobrancas;
}

export async function lerPix(
  pagina: Page,
  papel: 'admin' | 'atleta' = 'atleta',
): Promise<PixDaApi> {
  const caminho = papel === 'admin' ? '/api/admin/financeiro/pix' : '/api/atleta/financeiro/pix';
  return exigirOk<PixDaApi>(pagina, 'GET', caminho);
}

export async function salvarPixApi(
  paginaAdmin: Page,
  codigo: string,
): Promise<Leitura<PixDaApi>> {
  return pedirJson<PixDaApi>(paginaAdmin, 'PUT', '/api/admin/financeiro/pix', {
    codigo_pix: codigo,
  });
}

export async function listarFilaDaCategoria(
  paginaAdmin: Page,
  categoria: string,
): Promise<ItemDaFilaDaApi[]> {
  const corpo = await exigirOk<{ comprovantes: ItemDaFilaDaApi[] }>(
    paginaAdmin,
    'GET',
    `/api/admin/financeiro/comprovantes?categoria=${encodeURIComponent(categoria)}`,
  );
  return corpo.comprovantes;
}

export async function listarCobrancasAdministrativas(
  paginaAdmin: Page,
  categoria: string,
): Promise<ListaAdministrativaDaApi> {
  const corpo = await exigirOk<ListaAdministrativaDaApi>(
    paginaAdmin,
    'GET',
    `/api/admin/financeiro/cobrancas?categoria=${encodeURIComponent(categoria)}`,
  );
  expect(Array.isArray(corpo.cobrancas)).toBe(true);
  expect(corpo.resumo_mensal, 'resumo_mensal da listagem administrativa').toBeTruthy();
  return corpo;
}

export async function decidirComprovanteApi(
  paginaAdmin: Page,
  cobrancaId: string,
  envioId: string,
  acao: 'confirmar' | 'recusar',
): Promise<Leitura<DecisaoDaApi>> {
  return pedirJson<DecisaoDaApi>(
    paginaAdmin,
    'POST',
    `/api/admin/cobrancas/${encodeURIComponent(cobrancaId)}/comprovantes/${encodeURIComponent(envioId)}/${acao}`,
    {},
  );
}

export async function cancelarCobrancaApi(
  paginaAdmin: Page,
  cobrancaId: string,
  motivo: string,
): Promise<Leitura<CancelamentoDaApi>> {
  return pedirJson<CancelamentoDaApi>(
    paginaAdmin,
    'POST',
    `/api/admin/cobrancas/${encodeURIComponent(cobrancaId)}/cancelar`,
    { motivo },
  );
}

export async function enviarComprovanteApi(
  pagina: Page,
  cobrancaId: string,
  arquivo: ArquivoSeed,
): Promise<Leitura<unknown>> {
  return pagina.evaluate(
    async (pedido) => {
      const formulario = new FormData();
      formulario.append(
        'arquivo',
        new File([new Uint8Array(pedido.bytes)], pedido.nome, { type: pedido.tipo }),
      );
      const resposta = await fetch(pedido.caminho, {
        method: 'POST',
        credentials: 'same-origin',
        body: formulario,
      });
      const lido: unknown = await resposta.json().catch(() => null);
      return { status: resposta.status, corpo: lido as never };
    },
    {
      caminho: `/api/atleta/cobrancas/${encodeURIComponent(cobrancaId)}/comprovante`,
      bytes: [...arquivo.bytes],
      nome: arquivo.nome,
      tipo: arquivo.tipoConteudo,
    },
  );
}

export async function acessarComprovanteApi(
  pagina: Page,
  papel: 'atleta' | 'admin',
  cobrancaId: string,
  envioId: string,
): Promise<Leitura<AcessoDaApi>> {
  const prefixo = papel === 'atleta' ? '/api/atleta/cobrancas' : '/api/admin/cobrancas';
  return pedirJson<AcessoDaApi>(
    pagina,
    'GET',
    `${prefixo}/${encodeURIComponent(cobrancaId)}/comprovantes/${encodeURIComponent(envioId)}`,
  );
}

export async function baixarBytesDaUrl(pagina: Page, url: string): Promise<Buffer> {
  const resposta = await pagina.context().request.get(url);
  expect(resposta.status(), 'GET da URL assinada do comprovante').toBe(200);
  return Buffer.from(await resposta.body());
}

/** Endpoint e bucket S3 privados da execução corrente (definidos pelo runner). */
export function endpointDoS3DaExecucao(): { endpoint: string; bucket: string } {
  const endpoint = process.env.SIENA_E2E_S3_ENDPOINT ?? process.env.S3_ENDPOINT;
  if (!endpoint) {
    throw new Error(
      'Endpoint S3 da execução ausente: rode pelo scripts/testar-e2e.ps1 (SIENA_E2E_S3_ENDPOINT).',
    );
  }
  const bucket = process.env.SIENA_E2E_S3_BUCKET ?? process.env.S3_BUCKET ?? 'comprovantes';
  return { endpoint: endpoint.replace(/\/$/, ''), bucket };
}

/** URL do objeto sem credencial alguma — deve ser negada pelo bucket privado. */
export function urlAnonimaDoObjetoNoBucket(chave: string): string {
  const { endpoint, bucket } = endpointDoS3DaExecucao();
  const caminho = chave
    .split('/')
    .filter((segmento) => segmento.length > 0)
    .map((segmento) => encodeURIComponent(segmento))
    .join('/');
  return `${endpoint}/${encodeURIComponent(bucket)}/${caminho}`;
}

export async function statusAnonimoDoObjetoNoBucket(chave: string): Promise<number> {
  const resposta = await fetch(urlAnonimaDoObjetoNoBucket(chave));
  await resposta.arrayBuffer().catch(() => undefined);
  return resposta.status;
}

/** Prova que o objeto existe no bucket, mas sem assinatura responde 403. */
export async function exigirObjetoPrivadoNoBucket(chave: string): Promise<void> {
  const status = await statusAnonimoDoObjetoNoBucket(chave);
  expect(status, `GET anônimo de ${chave} no bucket privado`).toBe(403);
}

function urlDoControleDaExecucao(): string {
  const base = process.env.SIENA_E2E_CONTROLE_URL;
  if (!base) {
    throw new Error(
      'Canal de controle ausente: rode com -RelogioControlado (SIENA_E2E_CONTROLE_URL).',
    );
  }
  return base.replace(/\/$/, '');
}

async function chamarControle<T>(
  metodo: 'GET' | 'PUT' | 'POST',
  caminho: string,
  corpo?: unknown,
): Promise<T> {
  const resposta = await fetch(`${urlDoControleDaExecucao()}${caminho}`, {
    method: metodo,
    headers: { 'content-type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(10_000),
  });
  const lido: unknown = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    throw new Error(`Controle ${metodo} ${caminho} respondeu ${resposta.status}: ${JSON.stringify(lido)}`);
  }
  return lido as T;
}

export async function lerRelogioControlado(): Promise<RelogioDaApi> {
  return chamarControle<RelogioDaApi>('GET', '/relogio');
}

export async function fixarRelogioControlado(agora: string): Promise<RelogioDaApi> {
  await chamarControle<RelogioDaApi>('PUT', '/relogio', { agora });
  const relido = await lerRelogioControlado();
  if (Date.parse(relido.agora) !== Date.parse(agora)) {
    throw new Error(`Relógio relido ${relido.agora} difere do fixado ${agora}`);
  }
  return relido;
}

export async function restaurarRelogioControlado(): Promise<void> {
  await chamarControle<RelogioDaApi>('PUT', '/relogio', { agora: new Date().toISOString() });
}

export async function executarCicloControlado(): Promise<CicloDaApi> {
  return chamarControle<CicloDaApi>('POST', '/ciclo', {});
}

export function contaPorAtletaId(atletaId: string): ContaSeed {
  const conta = Object.values(CONTAS).find((item) => item.id === atletaId);
  if (!conta) {
    throw new Error(`atleta ${atletaId} sem conta na massa E2E`);
  }
  return conta;
}

export function dataCivilDaquiA(dias: number): string {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(Date.now() + dias * 86_400_000));
  const valor = (tipo: string) => partes.find((parte) => parte.type === tipo)?.value ?? '';
  return `${valor('year')}-${valor('month')}-${valor('day')}`;
}

export function formatarDataBR(dataCivil: string): string {
  const [ano, mes, dia] = dataCivil.split('-');
  return `${dia}/${mes}/${ano}`;
}

const MOEDA_INTEIRA = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

export function formatarReais(centavos: number | string | bigint): string {
  const total = BigInt(centavos);
  const negativo = total < BigInt(0);
  const absoluto = negativo ? -total : total;
  const reais = absoluto / BigInt(100);
  const resto = absoluto % BigInt(100);
  return `${negativo ? '-' : ''}${MOEDA_INTEIRA.format(reais)},${String(resto).padStart(2, '0')}`;
}

export function tituloUnico(rotulo: string): string {
  const aleatorio = Math.random().toString(36).slice(2, 8);
  return `E2E 5.1 ${rotulo} ${Date.now()} ${aleatorio}`;
}

export const ROTULO_DO_ESTADO: Record<string, string> = {
  open: 'Em aberto',
  overdue: 'Atrasada',
  receipt_under_review: 'Em análise',
  paid: 'Paga',
  cancelled: 'Cancelada',
};

export async function nomeDaCategoria(pagina: Page, categoriaId: string): Promise<string> {
  const leitura = await pedirJson<unknown>(pagina, 'GET', '/api/admin/painel');
  expect(leitura.status, 'GET /api/admin/painel').toBe(200);
  // O painel devolve `categories` com `category_id/name` (painel-api.ts);
  // o fallback recursivo aceita o mesmo catálogo embutido em {id,nome}.
  const painel = leitura.corpo as { categories?: unknown };
  if (Array.isArray(painel.categories)) {
    for (const item of painel.categories) {
      const linha = item as Record<string, unknown>;
      if (linha.category_id === categoriaId && typeof linha.name === 'string') {
        return linha.name;
      }
    }
  }
  const encontrados: string[] = [];
  const andar = (valor: unknown) => {
    if (Array.isArray(valor)) {
      valor.forEach(andar);
      return;
    }
    if (typeof valor !== 'object' || valor === null) {
      return;
    }
    const registro = valor as Record<string, unknown>;
    if (registro.id === categoriaId && typeof registro.nome === 'string') {
      encontrados.push(registro.nome);
    }
    Object.values(registro).forEach(andar);
  };
  andar(leitura.corpo);
  if (encontrados.length === 0) {
    throw new Error(`categoria ${categoriaId} sem nome no painel do admin`);
  }
  return encontrados[0];
}

export async function selecionarCategoria(
  pagina: Page,
  categoriaId: string,
): Promise<void> {
  const nome = await nomeDaCategoria(pagina, categoriaId);
  await pagina.getByRole('group', { name: 'Categorias' }).getByRole('button', {
    name: nome,
    exact: true,
  }).click();
}
