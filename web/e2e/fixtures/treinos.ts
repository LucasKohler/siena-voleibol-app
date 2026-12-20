// Fixtures do módulo treinos-e-presenca (lote 4.1).
//
// As sessões novas nascem pelas APIs reais de B03/A13; a massa de 1.2 não é
// mutada. O relógio controlado usa o mesmo canal de loopback da tarefa 1.4
// (`SIENA_E2E_CONTROLE_URL`, disponível só com -RelogioControlado); nenhum
// caso chama esses helpers sem a flag.

import { expect, type Page } from '@playwright/test';

export interface LeituraDaApi {
  status: number;
  corpo: unknown;
  codigo: string;
  retryAfter: string | null;
}

export interface SessaoDaApi {
  id: string;
  categoria: string;
  titulo: string;
  inicio: string;
  fim: string | null;
  local: string;
  revisao: number;
}

export interface PedidoDeTreino {
  categoria: string;
  titulo: string;
  data: string;
  hora_inicio: string;
  hora_fim?: string;
  local: string;
  observacoes?: string;
  repetir_ate?: string;
  revisao?: number;
}

export interface ResumoDoCiclo {
  fases: number;
  avisos: number;
  entregas: number;
  enviados: number;
  falhas: number;
  indeterminados: number;
}

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

function numero(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : null;
}

export function codigoDoErro(corpo: unknown): string {
  if (!ehRegistro(corpo) || !ehRegistro(corpo.error)) {
    return '';
  }
  return texto(corpo.error.code) ?? '';
}

/** Chamada same-origin na página já autenticada, sem cookies de terceiros. */
export async function chamarApi(
  pagina: Page,
  metodo: string,
  caminho: string,
  corpo?: unknown,
  cabecalhos: Record<string, string> = {},
): Promise<LeituraDaApi> {
  return pagina.evaluate(
    async ({ metodo: metodoPedido, caminho: caminhoPedido, corpo: corpoPedido, cabecalhos: extras }) => {
      const headers: Record<string, string> = { ...extras };
      if (corpoPedido !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      const resposta = await fetch(caminhoPedido, {
        method: metodoPedido,
        headers,
        body: corpoPedido === undefined ? undefined : JSON.stringify(corpoPedido),
        cache: 'no-store',
        credentials: 'same-origin',
      });
      let corpoLido: unknown = null;
      try {
        corpoLido = await resposta.json();
      } catch {
        corpoLido = null;
      }
      return {
        status: resposta.status,
        corpo: corpoLido,
        codigo:
          typeof corpoLido === 'object' && corpoLido !== null
            ? ((corpoLido as { error?: { code?: string } }).error?.code ?? '')
            : '',
        retryAfter: resposta.headers.get('retry-after'),
      };
    },
    { metodo, caminho, corpo, cabecalhos },
  );
}

export function treinosDoCorpo(corpo: unknown): SessaoDaApi[] {
  if (!ehRegistro(corpo) || !Array.isArray(corpo.treinos)) {
    throw new Error(`TREINOS-CONTRATO: resposta sem {treinos: []}: ${JSON.stringify(corpo)}`);
  }
  return corpo.treinos.map((item) => {
    if (!ehRegistro(item)) {
      throw new Error('TREINOS-CONTRATO: sessão fora do contrato');
    }
    const id = texto(item.id);
    const categoria = texto(item.categoria);
    const titulo = texto(item.titulo);
    const inicio = texto(item.inicio);
    const local = texto(item.local);
    const revisao = numero(item.revisao);
    if (id === null || categoria === null || titulo === null || inicio === null || local === null || revisao === null) {
      throw new Error(`TREINOS-CONTRATO: sessão incompleta: ${JSON.stringify(item)}`);
    }
    return {
      id,
      categoria,
      titulo,
      inicio,
      fim: texto(item.fim),
      local,
      revisao,
    };
  });
}

export function idDoTreinoPorTitulo(corpo: unknown, titulo: string): string {
  const encontrado = treinosDoCorpo(corpo).find((treino) => treino.titulo === titulo);
  if (!encontrado) {
    throw new Error(`TREINOS-CONTRATO: treino "${titulo}" ausente de ${JSON.stringify(corpo)}`);
  }
  return encontrado.id;
}

export async function criarTreino(
  pagina: Page,
  pedido: PedidoDeTreino,
  chave: string,
): Promise<SessaoDaApi[]> {
  const leitura = await chamarApi(pagina, 'POST', '/api/admin/treinos', pedido, {
    'Idempotency-Key': chave,
  });
  expect([200, 201], `criação de treino: ${JSON.stringify(leitura.corpo)}`).toContain(leitura.status);
  return treinosDoCorpo(leitura.corpo);
}

export async function editarTreino(
  pagina: Page,
  id: string,
  pedido: PedidoDeTreino,
): Promise<LeituraDaApi> {
  return chamarApi(pagina, 'PATCH', `/api/admin/treinos/${encodeURIComponent(id)}`, pedido);
}

export async function detalheDoAdmin(pagina: Page, id: string): Promise<Record<string, unknown>> {
  const leitura = await chamarApi(pagina, 'GET', `/api/admin/treinos/${encodeURIComponent(id)}`);
  expect(leitura.status, `detalhe admin ${id}: ${JSON.stringify(leitura.corpo)}`).toBe(200);
  if (!ehRegistro(leitura.corpo)) {
    throw new Error(`TREINOS-CONTRATO: detalhe admin de ${id} não é objeto`);
  }
  return leitura.corpo;
}

export async function detalheDoAtleta(pagina: Page, id: string): Promise<Record<string, unknown>> {
  const leitura = await chamarApi(pagina, 'GET', `/api/atleta/treinos/${encodeURIComponent(id)}`);
  expect(leitura.status, `detalhe atleta ${id}: ${JSON.stringify(leitura.corpo)}`).toBe(200);
  if (!ehRegistro(leitura.corpo)) {
    throw new Error(`TREINOS-CONTRATO: detalhe atleta de ${id} não é objeto`);
  }
  return leitura.corpo;
}

export async function responderTreino(
  pagina: Page,
  id: string,
  pedido: { estado: 'pending' | 'going' | 'absent'; revisao: number; motivo?: string; observacao?: string },
): Promise<LeituraDaApi> {
  return chamarApi(pagina, 'PUT', `/api/atleta/treinos/${encodeURIComponent(id)}/resposta`, pedido);
}

export async function agendarLembreteManual(
  pagina: Page,
  id: string,
  categoria: string,
): Promise<LeituraDaApi> {
  return chamarApi(pagina, 'POST', `/api/admin/treinos/${encodeURIComponent(id)}/lembrete`, {
    categoria,
  });
}

export async function listarTreinosDoAdmin(
  pagina: Page,
  categoria: string,
): Promise<SessaoDaApi[]> {
  const leitura = await chamarApi(
    pagina,
    'GET',
    `/api/admin/treinos?categoria=${encodeURIComponent(categoria)}`,
  );
  expect(leitura.status, `lista admin ${categoria}: ${JSON.stringify(leitura.corpo)}`).toBe(200);
  return treinosDoCorpo(leitura.corpo);
}

export async function contarAvisosPorTitulo(pagina: Page, titulo: string): Promise<number> {
  const leitura = await chamarApi(pagina, 'GET', '/api/notificacoes');
  expect(leitura.status, `notificações: ${JSON.stringify(leitura.corpo)}`).toBe(200);
  if (!ehRegistro(leitura.corpo)) {
    throw new Error('NOTIFICACOES-CONTRATO: resposta não é objeto');
  }
  const lista = leitura.corpo.notifications ?? leitura.corpo.notificacoes;
  if (!Array.isArray(lista)) {
    throw new Error('NOTIFICACOES-CONTRATO: resposta sem lista');
  }
  return lista.filter(
    (item) => ehRegistro(item) && (item.title === titulo || item.titulo === titulo),
  ).length;
}

function urlDeControleTreinos(): string {
  const crua = process.env.SIENA_E2E_CONTROLE_URL ?? '';
  if (crua === '') {
    throw new Error(
      'TREINOS-PRECONDICAO-AUSENTE: SIENA_E2E_CONTROLE_URL não definida; rode com scripts/testar-e2e.ps1 -RelogioControlado.',
    );
  }
  const url = new URL(crua);
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
  if (!loopback) {
    throw new Error('TREINOS-PRECONDICAO-AUSENTE: canal de controle fora do loopback.');
  }
  return url.toString().replace(/\/$/, '');
}

async function chamarControleTreinos(
  metodo: 'GET' | 'PUT' | 'POST',
  caminho: string,
  corpo?: unknown,
): Promise<unknown> {
  const url = `${urlDeControleTreinos()}${caminho}`;
  const resposta = await fetch(url, {
    method: metodo,
    headers: corpo === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(10_000),
  });
  if (!resposta.ok) {
    throw new Error(`TREINOS-CONTROLE: ${metodo} ${caminho} respondeu ${resposta.status}`);
  }
  return resposta.json();
}

export async function verificarCanalDeControleTreinos(): Promise<string> {
  const corpo = await chamarControleTreinos('GET', '/relogio');
  if (!ehRegistro(corpo) || texto(corpo.agora) === null) {
    throw new Error('TREINOS-CONTROLE: GET /relogio sem campo agora');
  }
  return String(corpo.agora);
}

export async function fixarRelogioTreinos(iso: string): Promise<void> {
  const corpo = await chamarControleTreinos('PUT', '/relogio', { agora: iso });
  if (!ehRegistro(corpo) || typeof corpo.agora !== 'string') {
    throw new Error('TREINOS-CONTROLE: PUT /relogio sem campo agora');
  }
  const lido = await verificarCanalDeControleTreinos();
  expect(Date.parse(lido), `relógio controlado não fixou ${iso}`).toBe(Date.parse(iso));
}

export async function restaurarRelogioRealTreinos(): Promise<void> {
  if ((process.env.SIENA_E2E_CONTROLE_URL ?? '') === '') {
    return;
  }
  await chamarControleTreinos('PUT', '/relogio', { agora: new Date().toISOString() });
}

export async function executarCicloTreinos(): Promise<ResumoDoCiclo> {
  const corpo = await chamarControleTreinos('POST', '/ciclo', {});
  if (!ehRegistro(corpo) || !ehRegistro(corpo.lembretes)) {
    throw new Error('TREINOS-CONTROLE: POST /ciclo sem resumo de lembretes');
  }
  const lembretes = corpo.lembretes;
  const campo = (chave: string): number => {
    const valor = lembretes[chave];
    if (typeof valor !== 'number') {
      throw new Error(`TREINOS-CONTROLE: ciclo.lembretes.${chave} inválido`);
    }
    return valor;
  };
  return {
    fases: campo('fases'),
    avisos: campo('avisos'),
    entregas: campo('entregas'),
    enviados: campo('enviados'),
    falhas: campo('falhas'),
    indeterminados: campo('indeterminados'),
  };
}

/** Soma dias a uma data civil YYYY-MM-DD, sem depender do fuso da máquina. */
export function somarDiasCivis(dataCivil: string, dias: number): string {
  const [ano, mes, dia] = dataCivil.split('-').map(Number);
  const data = new Date(Date.UTC(ano, mes - 1, dia + dias));
  return data.toISOString().slice(0, 10);
}
