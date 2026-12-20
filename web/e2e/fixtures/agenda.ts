// Helpers do lote 6.1 (Agenda): contrato HTTP de A09/A10/B08, datas civis de
// America/Sao_Paulo e limpeza dos avisos gerados por edição/cancelamento. A
// massa da seed é lida, nunca reescrita; os casos que publicam eventos usam
// títulos únicos e datas próprias para não disputar com os demais lotes nem
// com os pilotos visuais.

import { expect, type Page } from '@playwright/test';

export interface ItemDaAgendaApi {
  origem: 'evento' | 'treino' | 'liga';
  id: string;
  tipo: string;
  titulo: string;
  inicio: string;
  local: string;
  destino: string;
  convocacao_aberta?: boolean;
}

export interface ItensDoMesApi {
  mes: string;
  itens: ItemDaAgendaApi[];
}

export interface AniversarianteApi {
  nome: string;
  dia: number;
  mes: number;
  categoria_nome?: string;
  posicao_principal?: string;
}

export interface AniversariosApi {
  mes: number;
  hoje: number;
  aniversariantes: AniversarianteApi[];
  mes_seguinte?: AniversarianteApi[];
}

export interface PerfilApiAgenda {
  athlete: {
    name: string;
    birth_date: string;
    primary_position: string;
    secondary_position: string | null;
    jersey_number: number | null;
    contact_phone: string | null;
  };
  preferences: {
    push_training_reminders: boolean;
    push_league_and_billing: boolean;
  };
  revision: number;
}

export interface EventoDoAdminApi {
  id: string;
  category_id: string;
  tipo: 'game' | 'friendly' | 'tryout' | 'social';
  titulo: string;
  inicio: string;
  local: string;
  descricao: string | null;
  revisao: number;
  cancelado_em: string | null;
}

export interface LeituraAgenda<T> {
  status: number;
  corpo: T;
}

export interface PedidoDeCriacaoDeEvento {
  category_id: string;
  tipo: 'game' | 'friendly' | 'tryout' | 'social';
  titulo: string;
  data: string;
  hora: string;
  local: string;
  descricao?: string;
  repetir_ate?: string;
}

export interface PedidoDeEdicaoDeEvento {
  tipo: 'game' | 'friendly' | 'tryout' | 'social';
  titulo: string;
  data: string;
  hora: string;
  local: string;
  descricao: string;
  revisao: number;
}

/** Fetch de mesma origem na sessão do navegador, com JSON lido sem lançar. */
export async function lerJsonAgenda<T>(
  pagina: Page,
  metodo: 'GET' | 'POST' | 'PATCH' | 'PUT',
  caminho: string,
  corpo?: unknown,
  cabecalhos: Record<string, string> = {},
): Promise<LeituraAgenda<T>> {
  return pagina.evaluate(
    async (pedido) => {
      const resposta = await fetch(pedido.caminho, {
        method: pedido.metodo,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', ...pedido.cabecalhos },
        body: pedido.corpo === undefined ? undefined : JSON.stringify(pedido.corpo),
      });
      const lido: unknown = await resposta.json().catch(() => null);
      return { status: resposta.status, corpo: lido as never };
    },
    { metodo, caminho, corpo, cabecalhos },
  );
}

export async function lerItensDoMes(
  pagina: Page,
  mes?: string,
): Promise<ItensDoMesApi> {
  const caminho =
    mes === undefined
      ? '/api/atleta/agenda/itens'
      : `/api/atleta/agenda/itens?mes=${encodeURIComponent(mes)}`;
  const leitura = await lerJsonAgenda<ItensDoMesApi>(pagina, 'GET', caminho);
  expect(leitura.status, `GET ${caminho}`).toBe(200);
  return leitura.corpo;
}

export async function lerAniversarios(pagina: Page): Promise<AniversariosApi> {
  const leitura = await lerJsonAgenda<AniversariosApi>(
    pagina,
    'GET',
    '/api/atleta/agenda/aniversarios',
  );
  expect(leitura.status, 'GET /api/atleta/agenda/aniversarios').toBe(200);
  return leitura.corpo;
}

export async function lerPerfilDoAtleta(pagina: Page): Promise<PerfilApiAgenda> {
  const leitura = await lerJsonAgenda<PerfilApiAgenda>(
    pagina,
    'GET',
    '/api/atleta/meu-perfil',
  );
  expect(leitura.status, 'GET /api/atleta/meu-perfil').toBe(200);
  return leitura.corpo;
}

export async function atualizarNascimentoDoAtleta(
  pagina: Page,
  nascimento: string,
): Promise<void> {
  const perfil = await lerPerfilDoAtleta(pagina);
  const alteracao = await lerJsonAgenda<PerfilApiAgenda>(
    pagina,
    'PATCH',
    '/api/atleta/meu-perfil',
    {
      revision: perfil.revision,
      name: perfil.athlete.name,
      birth_date: nascimento,
      primary_position: perfil.athlete.primary_position,
      secondary_position: perfil.athlete.secondary_position,
      jersey_number: perfil.athlete.jersey_number,
      contact_phone: perfil.athlete.contact_phone,
      push_training_reminders: perfil.preferences.push_training_reminders,
      push_league_and_billing: perfil.preferences.push_league_and_billing,
    },
  );
  expect(alteracao.status, `PATCH /api/atleta/meu-perfil (${nascimento})`).toBe(200);
}

export async function lerEventosDoAdmin(
  pagina: Page,
  categoria: string,
): Promise<EventoDoAdminApi[]> {
  const leitura = await lerJsonAgenda<{ eventos: EventoDoAdminApi[] }>(
    pagina,
    'GET',
    `/api/admin/agenda/eventos?category_id=${encodeURIComponent(categoria)}`,
  );
  expect(leitura.status, `GET /api/admin/agenda/eventos?category_id=${categoria}`).toBe(200);
  return leitura.corpo.eventos;
}

export async function criarEventoDoAdmin(
  pagina: Page,
  chave: string,
  pedido: PedidoDeCriacaoDeEvento,
): Promise<LeituraAgenda<{ eventos?: EventoDoAdminApi[] }>> {
  return lerJsonAgenda(
    pagina,
    'POST',
    '/api/admin/agenda/eventos',
    pedido,
    { 'Idempotency-Key': chave },
  );
}

export async function editarEventoDoAdmin(
  pagina: Page,
  eventoId: string,
  pedido: PedidoDeEdicaoDeEvento,
): Promise<LeituraAgenda<EventoDoAdminApi>> {
  return lerJsonAgenda(
    pagina,
    'PATCH',
    `/api/admin/agenda/eventos/${encodeURIComponent(eventoId)}`,
    pedido,
  );
}

export async function cancelarEventoDoAdmin(
  pagina: Page,
  eventoId: string,
  revisao: number,
): Promise<LeituraAgenda<EventoDoAdminApi>> {
  return lerJsonAgenda(
    pagina,
    'POST',
    `/api/admin/agenda/eventos/${encodeURIComponent(eventoId)}/cancelamento`,
    { revisao },
  );
}

const NOMES_DOS_MESES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;

export function nomeDoMes(numero: number): string {
  return NOMES_DOS_MESES[numero - 1] ?? String(numero);
}

export function rotuloDoMes(mes: string): string {
  const [ano, numero] = mes.split('-');
  const nome = nomeDoMes(Number(numero));
  return `${nome.charAt(0).toUpperCase()}${nome.slice(1)} de ${ano}`;
}

/** Desloca um mês civil AAAA-MM preservando a virada de ano. */
export function deslocarMes(mes: string, delta: number): string {
  const [ano, numero] = mes.split('-').map(Number);
  const data = new Date(Date.UTC(ano, numero - 1 + delta, 1));
  return `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function mesSeguinte(mes: string): string {
  return deslocarMes(mes, 1);
}

export function mesAnterior(mes: string): string {
  return deslocarMes(mes, -1);
}

export function dataDoMes(mes: string, dia: number): string {
  return `${mes}-${String(dia).padStart(2, '0')}`;
}

/** Data civil YYYY-MM-DD de um instante no fuso do clube. */
export function dataCivilNoFuso(instante: string): string {
  const partes = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instante));
  const valor = (tipo: string): string =>
    partes.find((parte) => parte.type === tipo)?.value ?? '';
  return `${valor('year')}-${valor('month')}-${valor('day')}`;
}

/** Hora civil HH:MM de um instante no fuso do clube. */
export function horaCivilNoFuso(instante: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(instante));
}

/** Mês civil corrente confirmado pela própria API (sessão de atleta). */
export async function mesCorrenteDoServidor(pagina: Page): Promise<string> {
  const paginaAtual = await lerItensDoMes(pagina);
  return paginaAtual.mes;
}

/** Mês civil corrente do navegador no fuso do clube (também para B08). */
export async function mesCorrenteNoNavegador(pagina: Page): Promise<string> {
  return pagina.evaluate(() => {
    const partes = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(new Date());
    const valor = (tipo: string): string =>
      partes.find((parte) => parte.type === tipo)?.value ?? '';
    return `${valor('year')}-${valor('month')}`;
  });
}

let contadorDeTitulo = 0;

/** Título sintético único na execução, para localizar o próprio evento. */
export function tituloUnico(prefixo: string): string {
  contadorDeTitulo += 1;
  return `${prefixo} ${Date.now().toString(36)}-${contadorDeTitulo}`;
}

interface AvisoDaCaixaApi {
  id: string;
  title: string;
  body: string;
  read_at: string | null;
}

/**
 * Marca como lidas somente as notificações de alteração/cancelamento dos
 * eventos criados pelo próprio caso, devolvendo a caixa da conta ao estado
 * anterior para a verificação da massa e os pilotos seguintes.
 */
export async function marcarAvisosDaAgendaComoLidos(
  pagina: Page,
  titulos: string[],
): Promise<void> {
  const leitura = await lerJsonAgenda<{ notifications: AvisoDaCaixaApi[] }>(
    pagina,
    'GET',
    '/api/notificacoes?limit=50',
  );
  expect(leitura.status, 'GET /api/notificacoes').toBe(200);
  for (const aviso of leitura.corpo.notifications) {
    const eDaAgenda =
      aviso.title === 'Evento alterado' || aviso.title === 'Evento cancelado';
    const menciona = titulos.some((titulo) => aviso.body.includes(titulo));
    if (aviso.read_at !== null || !eDaAgenda || !menciona) {
      continue;
    }
    const marcado = await lerJsonAgenda(
      pagina,
      'PATCH',
      `/api/notificacoes/${encodeURIComponent(aviso.id)}/ler`,
    );
    expect(marcado.status, `PATCH /api/notificacoes/${aviso.id}/ler`).toBe(200);
  }
}

export async function esperarAgendaCarregada(pagina: Page): Promise<void> {
  await expect(
    pagina.getByRole('region', { name: 'Calendário do mês' }),
  ).toBeVisible();
}

export async function esperarB08Pronta(pagina: Page): Promise<void> {
  await expect(pagina.getByRole('link', { name: 'Novo evento' })).toBeVisible();
}
