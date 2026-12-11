// Datas e horas civis de B03. A API persiste instantes UTC e devolve RFC3339;
// o clube lê e escreve na data civil de America/Sao_Paulo. Toda apresentação
// recebe o "agora" quando precisa de "hoje"/"amanhã" para o teste ser
// determinístico, e o formulário envia as strings civis exatamente como foram
// digitadas (YYYY-MM-DD e HH:mm), sem conversão no cliente.

import type { TotaisDoTreino } from './treino-admin-api';

export const FUSO_DO_CLUBE = 'America/Sao_Paulo';

const partesDaData = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: FUSO_DO_CLUBE,
});

const partesDaHora = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: FUSO_DO_CLUBE,
});

const diaDaSemanaCurto = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'short',
  timeZone: 'UTC',
});

function comoData(instante: string | Date): Date | null {
  const data = typeof instante === 'string' ? new Date(instante) : instante;
  return Number.isNaN(data.getTime()) ? null : data;
}

function obterParte(
  partes: Intl.DateTimeFormatPart[],
  tipo: Intl.DateTimeFormatPartTypes,
): string {
  return partes.find((parte) => parte.type === tipo)?.value ?? '';
}

/** Data civil de São Paulo no formato YYYY-MM-DD. */
export function dataCivilDe(instante: string | Date): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const partes = partesDaData.formatToParts(data);
  const ano = obterParte(partes, 'year');
  const mes = obterParte(partes, 'month');
  const dia = obterParte(partes, 'day');
  if (ano === '' || mes === '' || dia === '') {
    return null;
  }
  return `${ano}-${mes}-${dia}`;
}

/** Hora civil de São Paulo no formato HH:mm, usada no preenchimento do form. */
export function horaCivilDe(instante: string | Date): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const hora = obterParte(partesDaHora.formatToParts(data), 'hour');
  const minuto = obterParte(partesDaHora.formatToParts(data), 'minute');
  if (hora === '' || minuto === '') {
    return null;
  }
  return `${hora}:${minuto}`;
}

export function dataCivilValida(valor: string): boolean {
  const correspondencia = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (correspondencia === null) {
    return false;
  }
  const [, ano, mes, dia] = correspondencia;
  const data = new Date(
    Date.UTC(Number(ano), Number(mes) - 1, Number(dia)),
  );
  return (
    !Number.isNaN(data.getTime()) &&
    data.getUTCFullYear() === Number(ano) &&
    data.getUTCMonth() === Number(mes) - 1 &&
    data.getUTCDate() === Number(dia)
  );
}

export function horaCivilValida(valor: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(valor);
}

function utcDaDataCivil(dataCivil: string): Date | null {
  if (!dataCivilValida(dataCivil)) {
    return null;
  }
  const data = new Date(
    `${dataCivil}T12:00:00.000Z`,
  );
  return Number.isNaN(data.getTime()) ? null : data;
}

function dataCivilDoUtc(data: Date): string {
  const ano = String(data.getUTCFullYear()).padStart(4, '0');
  const mes = String(data.getUTCMonth() + 1).padStart(2, '0');
  const dia = String(data.getUTCDate()).padStart(2, '0');
  return `${ano}-${mes}-${dia}`;
}

export function adicionarDiasCivis(
  dataCivil: string,
  dias: number,
): string | null {
  const data = utcDaDataCivil(dataCivil);
  if (data === null) {
    return null;
  }
  data.setUTCDate(data.getUTCDate() + dias);
  return dataCivilDoUtc(data);
}

/** "HOJE · QUI 12/11", "AMANHÃ · SEX 13/11" ou "QUI 10/12". */
export function formatarDataDoTreino(
  instante: string,
  agora: Date,
): string | null {
  const civil = dataCivilDe(instante);
  const hoje = dataCivilDe(agora);
  if (civil === null || hoje === null) {
    return null;
  }

  const data = utcDaDataCivil(civil);
  if (data === null) {
    return null;
  }
  const rotulo = diaDaSemanaCurto
    .format(data)
    .replace('.', '')
    .toUpperCase();
  const diaMes = `${civil.slice(8, 10)}/${civil.slice(5, 7)}`;
  const amanha = adicionarDiasCivis(hoje, 1);

  if (civil === hoje) {
    return `HOJE · ${rotulo} ${diaMes}`;
  }
  if (amanha !== null && civil === amanha) {
    return `AMANHÃ · ${rotulo} ${diaMes}`;
  }
  return `${rotulo} ${diaMes}`;
}

/** "19h30" no fuso do clube. */
export function formatarHora(instante: string): string | null {
  const hora = horaCivilDe(instante);
  return hora === null ? null : hora.replace(':', 'h');
}

/** "19h30 – 21h30", com o término opcional. */
export function formatarHorario(
  inicio: string,
  fim: string | null,
): string | null {
  const inicioFormatado = formatarHora(inicio);
  if (inicioFormatado === null) {
    return null;
  }
  if (fim === null) {
    return inicioFormatado;
  }
  const fimFormatado = formatarHora(fim);
  return fimFormatado === null
    ? inicioFormatado
    : `${inicioFormatado} – ${fimFormatado}`;
}

/**
 * Prazo do acompanhamento na visão administrativa. O servidor é a autoridade
 * sobre `resposta_aberta`; o relógio local só antecipa o texto de encerrado
 * quando o limite já passou, nunca reabre a resposta.
 */
export function formatarTextoDoPrazo(
  prazo: string,
  abertaNoServidor: boolean,
  agora: Date,
): string {
  if (!abertaNoServidor) {
    return 'Respostas encerradas';
  }

  const limite = Date.parse(prazo);
  if (!Number.isFinite(limite) || agora.getTime() >= limite) {
    return 'Respostas encerradas';
  }

  const hora = formatarHora(prazo);
  const diaDoPrazo = dataCivilDe(prazo);
  const hoje = dataCivilDe(agora);
  if (hora === null || diaDoPrazo === null || hoje === null) {
    return 'Prazo de resposta a confirmar';
  }
  if (diaDoPrazo === hoje) {
    return `Respostas até ${hora} de hoje`;
  }
  const amanha = adicionarDiasCivis(hoje, 1);
  if (amanha !== null && diaDoPrazo === amanha) {
    return `Respostas até ${hora} de amanhã`;
  }
  return `Respostas até ${hora} de ${diaDoPrazo.slice(8, 10)}/${diaDoPrazo.slice(5, 7)}`;
}

/** "14 vão · 3 não vão · 5 sem resposta". */
export function textoDosContadores(totais: TotaisDoTreino): string {
  const vao = totais.going === 1 ? '1 vai' : `${totais.going} vão`;
  const naoVao =
    totais.absent === 1 ? '1 não vai' : `${totais.absent} não vão`;
  const semResposta =
    totais.pending === 1 ? '1 sem resposta' : `${totais.pending} sem resposta`;
  return `${vao} · ${naoVao} · ${semResposta}`;
}

/** Iniciais decorativas; o nome sempre acompanha como texto. */
export function iniciaisDoNome(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) {
    return '?';
  }
  if (partes.length === 1) {
    return (partes[0] ?? '').slice(0, 2).toUpperCase();
  }
  return `${partes[0]?.[0] ?? ''}${partes[partes.length - 1]?.[0] ?? ''}`.toUpperCase();
}
