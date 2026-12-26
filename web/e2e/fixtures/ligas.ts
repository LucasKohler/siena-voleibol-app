// Fixtures e leitura/escrita da API do módulo ligas-e-convocacao (lote 4.2).
// Toda mutação sai da sessão real do navegador com Origin da mesma origem,
// como o app faz; os casos usam títulos e janelas únicas e cancelam as etapas
// criadas no finally para não deixar projeções na Home/Agenda da massa.

import { expect, type Page } from '@playwright/test';

import { executarCicloControlado } from './financeiro';

export interface Leitura<T> {
  status: number;
  corpo: T;
}

export async function lerJson<T>(
  pagina: Page,
  metodo: string,
  caminho: string,
  corpo?: unknown,
): Promise<Leitura<T>> {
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

export type GrupoDasPosicoes =
  | 'setter'
  | 'outside_hitter'
  | 'middle_blocker'
  | 'opposite'
  | 'libero'
  | 'unassigned';

export interface VagasDaEtapa {
  setter: number;
  outside_hitter: number;
  middle_blocker: number;
  opposite: number;
  libero: number;
  unassigned: number;
}

export interface EtapaLiga {
  id: string;
  categoria: string;
  liga: string;
  titulo: string;
  inicio: string;
  local: string;
  prazo_disponibilidade: string;
  previsao_publicacao: string;
  estado: 'open_availability' | 'closed_waiting_list' | 'published' | 'cancelled';
  revisao: number;
  vagas: VagasDaEtapa;
}

export interface DisponibilidadeLiga {
  disponivel: boolean;
  revisao: number;
}

export interface DetalheDaEtapaDoAtleta extends EtapaLiga {
  disponibilidade_aberta: boolean;
  disponibilidade: DisponibilidadeLiga | null;
}

export interface ConvocadoDaLista {
  id: string;
  nome: string;
  grupo: GrupoDasPosicoes;
}

export interface ListaPublicadaLiga {
  etapa: EtapaLiga;
  convocado: boolean;
  convocados: ConvocadoDaLista[];
}

export interface CandidatoLiga {
  id: string;
  nome: string;
  posicao_principal: string;
  posicao_secundaria: string | null;
  grupo: GrupoDasPosicoes;
}

export interface GrupoDeCandidatosLiga {
  grupo: GrupoDasPosicoes;
  vagas: number;
  candidatos: CandidatoLiga[];
}

export interface MontagemDeConvocacaoLiga {
  categoria: string;
  estado: EtapaLiga['estado'];
  revisao: number;
  grupos: GrupoDeCandidatosLiga[];
}

export interface AvisoDaCaixa {
  id: string;
  type: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
  destination: string | null;
}

export interface CaixaDeAvisos {
  notifications: AvisoDaCaixa[];
  unread_count: number;
  next_cursor: string | null;
  latest_id: string | null;
}

export interface EscritaDeEtapa {
  categoria: string;
  liga: string;
  titulo: string;
  inicio: string;
  local: string;
  prazo_disponibilidade: string;
  previsao_publicacao: string;
  vagas: VagasDaEtapa;
}

export function vagasPadrao(parcial: Partial<VagasDaEtapa> = {}): VagasDaEtapa {
  return {
    setter: 1,
    outside_hitter: 1,
    middle_blocker: 1,
    opposite: 1,
    libero: 1,
    unassigned: 0,
    ...parcial,
  };
}

export function somarHoras(horas: number): string {
  return new Date(Date.now() + horas * 60 * 60 * 1000).toISOString();
}

export function dataCivilSP(horas: number): string {
  const instante = new Date(Date.now() + horas * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instante);
}

export function horaCivilSP(horas: number): string {
  const instante = new Date(Date.now() + horas * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(instante)
    .replace(':', ':');
}

// Formatos mascarados dos campos de B04 (dd/mm/aaaa e HHhMM no fuso do clube).
// A API continua recebendo o instante civil ISO pelas mesmas fixtures.
export function dataCivilBRSP(horas: number): string {
  const [ano, mes, dia] = dataCivilSP(horas).split('-');
  return `${dia}/${mes}/${ano}`;
}

export function horaCivilBRSP(horas: number): string {
  return horaCivilSP(horas).replace(':', 'h');
}

export function tituloDaEtapa(rotulo: string): string {
  return `Etapa 4.2 ${rotulo} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

export function corpoDeEtapa(
  categoria: string,
  titulo: string,
  opcoes: {
    liga?: string;
    local?: string;
    inicio?: string;
    prazo?: string;
    previsao?: string;
    vagas?: Partial<VagasDaEtapa>;
  } = {},
): EscritaDeEtapa {
  return {
    categoria,
    liga: opcoes.liga ?? 'Liga E2E 4.2',
    titulo,
    inicio: opcoes.inicio ?? somarHoras(96),
    local: opcoes.local ?? 'Ginásio 4.2',
    prazo_disponibilidade: opcoes.prazo ?? somarHoras(48),
    previsao_publicacao: opcoes.previsao ?? somarHoras(72),
    vagas: vagasPadrao(opcoes.vagas),
  };
}

export async function criarEtapa(
  pagina: Page,
  escrita: EscritaDeEtapa,
): Promise<EtapaLiga> {
  const leitura = await lerJson<EtapaLiga>(pagina, 'POST', '/api/admin/etapas', escrita);
  expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(201);
  expect(leitura.corpo.titulo).toBe(escrita.titulo);
  return leitura.corpo;
}

export async function listarEtapasDoAdmin(
  pagina: Page,
  categoria: string,
): Promise<EtapaLiga[]> {
  const leitura = await lerJson<{ etapas: EtapaLiga[] }>(
    pagina,
    'GET',
    `/api/admin/etapas?categoria=${encodeURIComponent(categoria)}`,
  );
  expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  return leitura.corpo.etapas;
}

export async function detalharEtapaDoAdmin(
  pagina: Page,
  etapaId: string,
): Promise<EtapaLiga> {
  const leitura = await lerJson<EtapaLiga>(pagina, 'GET', `/api/admin/etapas/${etapaId}`);
  expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  return leitura.corpo;
}

/**
 * Espera o servidor fechar a etapa cujo prazo passou. O fechamento sobe a
 * revisão, então publicar antes dele seria recusado como conflito.
 */
export async function aguardarEncerramentoDaDisponibilidade(
  paginaAdmin: Page,
  etapaId: string,
  revisao: number,
): Promise<EtapaLiga> {
  // No modo controlado não há tarefas de fundo: o ciclo é explícito.
  if (process.env.SIENA_E2E_CONTRATO_TEMPO === '1') {
    await executarCicloControlado();
  }
  // As tarefas de fundo persistem o fechamento segundos após o prazo.
  await expect
    .poll(async () => {
      const etapa = await detalharEtapaDoAdmin(paginaAdmin, etapaId);
      return { estado: etapa.estado, revisao: etapa.revisao };
    }, { timeout: 15_000, intervals: [250, 500, 1000, 2000] })
    .toEqual({ estado: 'closed_waiting_list', revisao });
  return detalharEtapaDoAdmin(paginaAdmin, etapaId);
}

export async function editarEtapa(
  pagina: Page,
  etapa: EtapaLiga,
  alteracoes: Partial<Omit<EscritaDeEtapa, 'categoria' | 'titulo'>> & { titulo?: string },
): Promise<EtapaLiga> {
  const corpo: EscritaDeEtapa & { revisao: number } = {
    categoria: etapa.categoria,
    liga: alteracoes.liga ?? etapa.liga,
    titulo: alteracoes.titulo ?? etapa.titulo,
    inicio: alteracoes.inicio ?? etapa.inicio,
    local: alteracoes.local ?? etapa.local,
    prazo_disponibilidade: alteracoes.prazo_disponibilidade ?? etapa.prazo_disponibilidade,
    previsao_publicacao: alteracoes.previsao_publicacao ?? etapa.previsao_publicacao,
    vagas: alteracoes.vagas ?? etapa.vagas,
    revisao: etapa.revisao,
  };
  const leitura = await lerJson<EtapaLiga>(pagina, 'PATCH', `/api/admin/etapas/${etapa.id}`, corpo);
  expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  return leitura.corpo;
}

export async function cancelarEtapa(
  pagina: Page,
  etapaId: string,
  revisao: number,
): Promise<Leitura<EtapaLiga>> {
  return lerJson<EtapaLiga>(pagina, 'POST', `/api/admin/etapas/${etapaId}/cancelamento`, {
    revisao,
  });
}

export async function cancelarSeAtiva(pagina: Page, etapaId: string): Promise<void> {
  const leitura = await lerJson<EtapaLiga>(pagina, 'GET', `/api/admin/etapas/${etapaId}`);
  if (leitura.status !== 200 || leitura.corpo.estado === 'cancelled') {
    return;
  }
  await cancelarEtapa(pagina, etapaId, leitura.corpo.revisao);
}

export async function detalharEtapaDoAtleta(
  pagina: Page,
  etapaId: string,
): Promise<Leitura<DetalheDaEtapaDoAtleta>> {
  return lerJson<DetalheDaEtapaDoAtleta>(pagina, 'GET', `/api/atleta/etapas/${etapaId}`);
}

export async function responderDisponibilidade(
  pagina: Page,
  etapaId: string,
  disponivel: boolean,
  revisao: number,
): Promise<Leitura<DisponibilidadeLiga>> {
  return lerJson<DisponibilidadeLiga>(
    pagina,
    'PUT',
    `/api/atleta/etapas/${etapaId}/disponibilidade`,
    { disponivel, revisao },
  );
}

export async function listarEtapasDoAtleta(pagina: Page): Promise<EtapaLiga[]> {
  const leitura = await lerJson<{ etapas: EtapaLiga[] }>(pagina, 'GET', '/api/atleta/etapas');
  expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  return leitura.corpo.etapas;
}

export async function lerListaPublicada(
  pagina: Page,
  etapaId: string,
): Promise<Leitura<ListaPublicadaLiga>> {
  return lerJson<ListaPublicadaLiga>(pagina, 'GET', `/api/atleta/etapas/${etapaId}/lista`);
}

export async function lerMontagemDeConvocacao(
  pagina: Page,
  etapaId: string,
): Promise<Leitura<MontagemDeConvocacaoLiga>> {
  return lerJson<MontagemDeConvocacaoLiga>(
    pagina,
    'GET',
    `/api/admin/etapas/${etapaId}/candidatos`,
  );
}

export async function publicarEtapa(
  pagina: Page,
  etapaId: string,
  revisao: number,
  convocados: Array<{ atleta_id: string; grupo: GrupoDasPosicoes }>,
): Promise<Leitura<ListaPublicadaLiga>> {
  return lerJson<ListaPublicadaLiga>(
    pagina,
    'POST',
    `/api/admin/etapas/${etapaId}/publicacao`,
    { revisao, convocados },
  );
}

export async function lerAgendaNoIntervalo(
  pagina: Page,
  inicio: string,
  fim: string,
): Promise<Array<{ id: string; titulo: string }>> {
  const parametros = new URLSearchParams({ inicio, fim });
  const leitura = await lerJson<{ etapas: Array<{ id: string; titulo: string }> }>(
    pagina,
    'GET',
    `/api/atleta/agenda?${parametros.toString()}`,
  );
  expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  return leitura.corpo.etapas;
}

export async function lerCaixa(pagina: Page): Promise<CaixaDeAvisos> {
  const leitura = await lerJson<CaixaDeAvisos>(pagina, 'GET', '/api/notificacoes?limit=50');
  expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
  return leitura.corpo;
}

export async function marcarAvisosDaEtapaComoLidos(
  pagina: Page,
  etapaId: string,
): Promise<void> {
  const caixa = await lerCaixa(pagina);
  for (const aviso of caixa.notifications) {
    if (aviso.read_at === null && aviso.destination?.includes(etapaId)) {
      const leitura = await lerJson<{ unread_count: number }>(
        pagina,
        'PATCH',
        `/api/notificacoes/${aviso.id}/ler`,
      );
      expect(leitura.status, JSON.stringify(leitura.corpo)).toBe(200);
    }
  }
  const restante = await lerCaixa(pagina);
  expect(
    restante.unread_count,
    JSON.stringify(restante.notifications.filter((aviso) => aviso.read_at === null)),
  ).toBe(0);
}

export function avisosDaEtapa(
  caixa: CaixaDeAvisos,
  etapaId: string,
  tipo?: string,
): AvisoDaCaixa[] {
  const destino = `/convocacoes?etapa=${etapaId}`;
  return caixa.notifications.filter(
    (aviso) =>
      aviso.destination === destino && (tipo === undefined || aviso.type === tipo),
  );
}
