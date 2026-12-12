// Datas e horas civis de B04. A API persiste instantes UTC e devolve RFC3339;
// o clube lê e escreve na data e na hora civil de America/Sao_Paulo, como em
// B03, sem depender do fuso do navegador: a conversão entre o civil digitado
// e o instante usa Intl com o fuso do clube. O início usa "HOJE"/"AMANHÃ"
// quando cai nesses dias civis; prazo e previsão são datas absolutas, com
// ano, porque a consulta administrativa abrange etapas de outras temporadas.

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

const partesDaDataHora = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: FUSO_DO_CLUBE,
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

/** Hora civil de São Paulo como "19h30". */
export function formatarHora(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const partes = partesDaHora.formatToParts(data);
  const hora = obterParte(partes, 'hour');
  const minuto = obterParte(partes, 'minute');
  if (hora === '' || minuto === '') {
    return null;
  }
  return `${hora}h${minuto}`;
}

/** Data civil de São Paulo válida no formato YYYY-MM-DD. */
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

function utcDaDataCivil(dataCivil: string): Date | null {
  if (!dataCivilValida(dataCivil)) {
    return null;
  }
  const data = new Date(`${dataCivil}T12:00:00.000Z`);
  return Number.isNaN(data.getTime()) ? null : data;
}

function adicionarDiasCivis(dataCivil: string, dias: number): string | null {
  const data = utcDaDataCivil(dataCivil);
  if (data === null) {
    return null;
  }
  data.setUTCDate(data.getUTCDate() + dias);
  return `${String(data.getUTCFullYear()).padStart(4, '0')}-${String(
    data.getUTCMonth() + 1,
  ).padStart(2, '0')}-${String(data.getUTCDate()).padStart(2, '0')}`;
}

/** "HOJE · QUI 12/11 · 19h30", "AMANHÃ · SEX 13/11 · 19h30" ou "QUI 10/12 · 19h30". */
export function formatarInicioDaEtapa(
  instante: string,
  agora: Date,
): string | null {
  const civil = dataCivilDe(instante);
  const hoje = dataCivilDe(agora);
  const hora = formatarHora(instante);
  if (civil === null || hoje === null || hora === null) {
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
    return `HOJE · ${rotulo} ${diaMes} · ${hora}`;
  }
  if (amanha !== null && civil === amanha) {
    return `AMANHÃ · ${rotulo} ${diaMes} · ${hora}`;
  }
  return `${rotulo} ${diaMes} · ${hora}`;
}

/** Hora civil de São Paulo no formato HH:mm, usada no preenchimento do form. */
export function horaCivilDe(instante: string | Date): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const partes = partesDaHora.formatToParts(data);
  const hora = obterParte(partes, 'hour');
  const minuto = obterParte(partes, 'minute');
  if (hora === '' || minuto === '') {
    return null;
  }
  return `${hora}:${minuto}`;
}

/** Hora civil válida no formato HH:mm. */
export function horaCivilValida(valor: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(valor);
}

/**
 * Converte a data e a hora civis de São Paulo digitadas no formulário para o
 * instante RFC3339 esperado pela API. A conversão parte das partes civis
 * lidas em America/Sao_Paulo (nunca do fuso do navegador) e confere o ciclo
 * de volta: instante que não devolve o mesmo civil é recusado.
 */
export function converterCivilParaInstante(
  dataCivil: string,
  horaCivil: string,
): string | null {
  if (!dataCivilValida(dataCivil) || !horaCivilValida(horaCivil)) {
    return null;
  }
  const [, anoTexto, mesTexto, diaTexto] =
    /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataCivil) ?? [];
  const [, horaTexto, minutoTexto] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(
    horaCivil,
  ) ?? [];
  if (
    anoTexto === undefined ||
    mesTexto === undefined ||
    diaTexto === undefined ||
    horaTexto === undefined ||
    minutoTexto === undefined
  ) {
    return null;
  }
  const alvoComoUtc = Date.UTC(
    Number(anoTexto),
    Number(mesTexto) - 1,
    Number(diaTexto),
    Number(horaTexto),
    Number(minutoTexto),
  );
  let utc = alvoComoUtc;
  for (let tentativa = 0; tentativa < 3; tentativa += 1) {
    const partes = partesDaDataHora.formatToParts(new Date(utc));
    const civilComoUtc = Date.UTC(
      Number(obterParte(partes, 'year')),
      Number(obterParte(partes, 'month')) - 1,
      Number(obterParte(partes, 'day')),
      Number(obterParte(partes, 'hour')) % 24,
      Number(obterParte(partes, 'minute')),
    );
    const delta = alvoComoUtc - civilComoUtc;
    if (delta === 0) {
      break;
    }
    utc += delta;
  }
  const resultado = new Date(utc);
  if (Number.isNaN(resultado.getTime())) {
    return null;
  }
  if (dataCivilDe(resultado) !== dataCivil || horaCivilDe(resultado) !== horaCivil) {
    return null;
  }
  return resultado.toISOString();
}

/** "22/11/2026 · 08h00": data absoluta civil de São Paulo, com o ano. */
export function formatarDataEHoraAbsoluta(instante: string): string | null {
  const civil = dataCivilDe(instante);
  const hora = formatarHora(instante);
  if (civil === null || hora === null) {
    return null;
  }
  return `${civil.slice(8, 10)}/${civil.slice(5, 7)}/${civil.slice(0, 4)} · ${hora}`;
}
