// Apresentação de A09/A10 sobre as conversões civis de São Paulo já usadas
// em A13: a API devolve instantes UTC e o mês selecionado, os dias da grade
// e o rótulo de cada item são lidos na data civil de America/Sao_Paulo, sem
// depender do fuso do aparelho. O mês civil (AAAA-MM) é a unidade de
// navegação do calendário; a virada de mês é aritmética de calendário em
// UTC sobre esse texto, como na faixa semanal dos treinos.

import { dataCivilDe, formatarHora } from '@/components/treinos/formato';
import type { ItemDaAgenda } from './agenda-do-atleta-api';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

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

const ROTULOS_DA_SEMANA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'] as const;

const diaDaSemanaCurto = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'short',
  timeZone: 'America/Sao_Paulo',
});

export type DiaDoCalendario = {
  /** Data civil YYYY-MM-DD. */
  data: string;
  /** Dia do mês, sem zero à esquerda. */
  dia: number;
  /** Deslocamento de domingo (0) a sábado (6), na grade D..S. */
  deslocamento: number;
};

function partesDoMes(mes: string): { ano: number; mesIndice: number } | null {
  const correspondencia = /^(\d{4})-(\d{2})$/.exec(mes);
  if (correspondencia === null) {
    return null;
  }
  const ano = Number(correspondencia[1]);
  const mesIndice = Number(correspondencia[2]) - 1;
  if (mesIndice < 0 || mesIndice > 11) {
    return null;
  }
  return { ano, mesIndice };
}

function textoDoMes(ano: number, mesIndice: number): string {
  return `${String(ano).padStart(4, '0')}-${String(mesIndice + 1).padStart(2, '0')}`;
}

/** Mês civil corrente (AAAA-MM) no relógio informado, em São Paulo. */
export function mesAtualCivil(agora: Date = new Date()): string {
  const civil = dataCivilDe(agora);
  return civil === null ? '1970-01' : civil.slice(0, 7);
}

/** Data civil corrente (AAAA-MM-DD) no relógio informado, em São Paulo. */
export function hojeCivil(agora: Date = new Date()): string {
  return dataCivilDe(agora) ?? '1970-01-01';
}

/** Mês civil (AAAA-MM) de um instante da API, em São Paulo. */
export function mesCivilDe(instante: string): string | null {
  const civil = dataCivilDe(instante);
  return civil === null ? null : civil.slice(0, 7);
}

/** Data civil (AAAA-MM-DD) de um instante da API, em São Paulo. */
export function dataCivilDoInstante(instante: string): string | null {
  return dataCivilDe(instante);
}

/** Avança ou recua o mês civil selecionado, com a virada de ano inclusa. */
export function deslocarMes(mes: string, delta: number): string {
  const partes = partesDoMes(mes);
  if (partes === null) {
    return mes;
  }
  const data = new Date(Date.UTC(partes.ano, partes.mesIndice + delta, 1));
  return textoDoMes(data.getUTCFullYear(), data.getUTCMonth());
}

/** "Novembro de 2026" para o mês civil selecionado. */
export function rotuloDoMes(mes: string): string {
  const partes = partesDoMes(mes);
  if (partes === null) {
    return mes;
  }
  const nome = NOMES_DOS_MESES[partes.mesIndice] ?? mes;
  return `${nome.charAt(0).toUpperCase()}${nome.slice(1)} de ${partes.ano}`;
}

/** Nome do mês por extenso para um número de mês civil (1–12). */
export function nomeDoMes(numero: number): string {
  return NOMES_DOS_MESES[numero - 1] ?? String(numero);
}

/**
 * Dias do mês civil na grade de domingo a sábado (D S T Q Q S S): o
 * deslocamento do primeiro dia fixa as células em branco antes dele, e o
 * calendário civil corre em UTC sobre o texto AAAA-MM — fevereiro tem 28
 * ou 29 dias conforme o ano, sem atalho de 30 dias.
 */
export function diasDoMes(mes: string): DiaDoCalendario[] {
  const partes = partesDoMes(mes);
  if (partes === null) {
    return [];
  }
  const primeiro = new Date(Date.UTC(partes.ano, partes.mesIndice, 1));
  const deslocamentoInicial = primeiro.getUTCDay();
  const diasNoMes = new Date(
    Date.UTC(partes.ano, partes.mesIndice + 1, 0),
  ).getUTCDate();

  const dias: DiaDoCalendario[] = [];
  for (let dia = 1; dia <= diasNoMes; dia += 1) {
    dias.push({
      data: `${textoDoMes(partes.ano, partes.mesIndice)}-${String(dia).padStart(2, '0')}`,
      dia,
      deslocamento: (deslocamentoInicial + dia - 1) % 7,
    });
  }
  return dias;
}

/** Rótulos D..S da grade, na ordem das colunas a partir de domingo. */
export function rotulosDaSemana(): readonly string[] {
  return ROTULOS_DA_SEMANA;
}

/** "12 de novembro de 2026" para uma data civil YYYY-MM-DD. */
export function rotuloDaDataCivil(data: string): string {
  const ano = data.slice(0, 4);
  const mesIndice = Number(data.slice(5, 7)) - 1;
  const dia = Number(data.slice(8, 10));
  const nome = NOMES_DOS_MESES[mesIndice] ?? data.slice(5, 7);
  return `${dia} de ${nome} de ${ano}`;
}

/** Dia do mês (sem zero à esquerda) de um instante, no fuso do clube. */
export function diaDoInstante(instante: string): string {
  const civil = dataCivilDe(instante);
  return civil === null ? '' : String(Number(civil.slice(8, 10)));
}

/** Rótulo curto do dia da semana ("SEG", "TER"…) de um instante no clube. */
export function rotuloCurtoDoDia(instante: string): string {
  const data = new Date(instante);
  if (Number.isNaN(data.getTime())) {
    return '';
  }
  return diaDaSemanaCurto
    .format(data)
    .replace('.', '')
    .slice(0, 3)
    .toUpperCase();
}

// Rótulos e ícones por tipo, nos mesmos moldes do card Agenda da Home: o
// slug de B08 vira o rótulo do evento, treino e liga têm os seus.
const ROTULO_DO_SLUG: Record<string, string> = {
  game: 'Jogo',
  friendly: 'Amistoso',
  tryout: 'Seletiva',
  social: 'Confraternização',
};

const ICONE_DO_SLUG: Record<string, NomeDeIcone> = {
  game: 'emoji_events',
  friendly: 'sports_volleyball',
  tryout: 'person_search',
  social: 'groups',
};

export function rotuloDoItem(item: Pick<ItemDaAgenda, 'origem' | 'tipo'>): string {
  if (item.origem === 'treino') {
    return 'Treino';
  }
  if (item.origem === 'liga') {
    return 'Competição';
  }
  return ROTULO_DO_SLUG[item.tipo] ?? 'Evento';
}

export function iconeDoItem(item: Pick<ItemDaAgenda, 'origem' | 'tipo'>): NomeDeIcone {
  if (item.origem === 'treino') {
    return 'assignment';
  }
  if (item.origem === 'liga') {
    return 'emoji_events';
  }
  return ICONE_DO_SLUG[item.tipo] ?? 'event';
}

/** Rótulo do evento do clube a partir do slug de B08, para o detalhe. */
export function rotuloDoEvento(tipo: string): string {
  return ROTULO_DO_SLUG[tipo] ?? 'Evento';
}

/** "19h30" de um instante no fuso do clube; null quando inválido. */
export function horaDoInstante(instante: string): string | null {
  return formatarHora(instante);
}

// O destino chega resolvido pela API, mas ainda é dado de fora: só vira
// link depois de o parser de URL confirmar que ele permanece na origem
// interna, como no card Agenda da Home. Sem confirmação, o item continua
// legível, apenas sem link.
const ORIGEM_INTERNA = 'http://interno.siena.invalid';

export function destinoSeguro(destino: string): string | null {
  if (!destino.startsWith('/') || destino.startsWith('//')) {
    return null;
  }
  for (const caractere of destino) {
    const codigo = caractere.charCodeAt(0);
    if (codigo < 0x20 || codigo === 0x7f) {
      return null;
    }
  }
  if (destino.includes('\\')) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(destino, ORIGEM_INTERNA);
  } catch {
    return null;
  }
  if (url.origin !== ORIGEM_INTERNA || url.pathname.startsWith('//')) {
    return null;
  }
  if (/%2f|%5c/i.test(url.pathname)) {
    return null;
  }

  return `${url.pathname}${url.search}${url.hash}`;
}
