// Datas de A15/A17 no fuso do clube (America/Sao_Paulo), como em A13 e B04:
// a API devolve instantes em UTC e a tela nunca depende do fuso do
// navegador para apresentar dia, hora ou a contagem de dias até o prazo.

export const FUSO_DO_CLUBE = 'America/Sao_Paulo';

const diaDaSemanaCurto = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'short',
  timeZone: FUSO_DO_CLUBE,
});

const partesDaData = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: FUSO_DO_CLUBE,
});

const mesCurto = new Intl.DateTimeFormat('pt-BR', {
  month: 'short',
  timeZone: FUSO_DO_CLUBE,
});

const hora = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: FUSO_DO_CLUBE,
});

const moedaInteira = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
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

/** "sex" a partir do Intl ("sex."), sem ponto final. */
function diaDaSemanaDe(data: Date): string {
  return diaDaSemanaCurto.format(data).replace(/\.$/, '').toLowerCase();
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

function numeroDoDiaMes(data: Date): string {
  const partes = partesDaData.formatToParts(data);
  const mes = obterParte(partes, 'month');
  const dia = obterParte(partes, 'day');
  return mes === '' || dia === '' ? '' : `${dia}/${mes}`;
}

/** "16/11" no fuso do clube, para o prazo de alteração de A17. */
export function formatarDiaMes(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const texto = numeroDoDiaMes(data);
  return texto === '' ? null : texto;
}

/** "sex, 16/11" no fuso do clube, como o prazo do protótipo de A15. */
export function formatarDiaSemanaDiaMes(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const diaMes = numeroDoDiaMes(data);
  if (diaMes === '') {
    return null;
  }
  return `${diaDaSemanaDe(data)}, ${diaMes}`;
}

/** Hora civil de São Paulo como "12h00". */
export function formatarHora(instante: string): string | null {
  const data = comoData(instante);
  return data === null ? null : hora.format(data).replace(':', 'h');
}

/**
 * Horário de apresentação em HHhMM. Aceita um instante RFC3339 (o início
 * da etapa, enquanto a API não expõe o horário próprio) ou um relógio já
 * formatado como "06:45"/"06h45".
 */
export function formatarHorarioDaApresentacao(valor: string): string | null {
  const texto = valor.trim();
  const relogio = /^(\d{1,2})(?::|h)(\d{2})$/.exec(texto);
  if (relogio !== null) {
    const horas = Number(relogio[1]);
    const minutos = Number(relogio[2]);
    if (horas > 23 || minutos > 59) {
      return null;
    }
    return `${String(horas).padStart(2, '0')}h${relogio[2]}`;
  }
  return formatarHora(texto);
}

/** Data completa no fuso do clube, como "17/11/2026". */
export function formatarDataCompleta(instante: string): string | null {
  const texto = instante.trim();
  const dataCivil = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto);
  if (dataCivil !== null) {
    return `${dataCivil[3]}/${dataCivil[2]}/${dataCivil[1]}`;
  }
  const civil = dataCivilDe(texto);
  if (civil === null) {
    return null;
  }
  const partes = civil.split('-');
  return partes.length === 3
    ? `${partes[2]}/${partes[1]}/${partes[0]}`
    : null;
}

/** Valor em centavos exibido como moeda brasileira, sem perder centavos. */
export function formatarMoedaEmCentavos(valor: string | number): string | null {
  let total: bigint;
  if (typeof valor === 'number') {
    if (!Number.isSafeInteger(valor)) {
      return null;
    }
    total = BigInt(valor);
  } else {
    const texto = valor.trim();
    if (!/^-?\d+$/.test(texto)) {
      return null;
    }
    total = BigInt(texto);
  }
  const negativo = total < BigInt(0);
  const absoluto = negativo ? -total : total;
  const reais = absoluto / BigInt(100);
  const resto = absoluto % BigInt(100);
  return `${negativo ? '-' : ''}${moedaInteira.format(reais)},${String(resto).padStart(2, '0')}`;
}

/** "sex, 16/11 · 12h00": dia e hora para prazo e previsão. */
export function formatarDataEHora(instante: string): string | null {
  const dia = formatarDiaSemanaDiaMes(instante);
  const horario = formatarHora(instante);
  if (dia === null || horario === null) {
    return null;
  }
  return `${dia} · ${horario}`;
}

/** "Dom, 22 nov · 08h00", como a linha do evento no cartão de A15. */
export function formatarResumoDaEtapa(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const dia = obterParte(partesDaData.formatToParts(data), 'day');
  const mes = mesCurto.format(data).replace(/\.$/, '').toLowerCase();
  const horario = formatarHora(instante);
  if (dia === '' || mes === '' || horario === null) {
    return null;
  }
  const semana = diaDaSemanaDe(data);
  const semanaCapital = semana.charAt(0).toUpperCase() + semana.slice(1);
  return `${semanaCapital}, ${dia} ${mes} · ${horario}`;
}

function diasCivisEntre(de: string, ate: string): number | null {
  const inicio = Date.parse(`${de}T12:00:00.000Z`);
  const fim = Date.parse(`${ate}T12:00:00.000Z`);
  if (!Number.isFinite(inicio) || !Number.isFinite(fim)) {
    return null;
  }
  return Math.round((fim - inicio) / 86_400_000);
}

/**
 * Linha do prazo de A15: "Responda até sex, 16/11 · faltam 4 dias". No dia
 * do prazo vira "encerra hoje"; no dia seguinte, "falta 1 dia". Com o prazo
 * já passado o retorno é só a data, sem contagem inventada.
 */
export function formatarTextoDoPrazo(prazo: string, agora: Date): string | null {
  const dia = formatarDiaSemanaDiaMes(prazo);
  if (dia === null) {
    return null;
  }
  const base = `Responda até ${dia}`;
  const civilDoPrazo = dataCivilDe(prazo);
  const civilDeAgora = dataCivilDe(agora);
  if (civilDoPrazo === null || civilDeAgora === null) {
    return base;
  }
  const dias = diasCivisEntre(civilDeAgora, civilDoPrazo);
  if (dias === null || dias < 0) {
    return base;
  }
  if (dias === 0) {
    return `${base} · encerra hoje`;
  }
  if (dias === 1) {
    return `${base} · falta 1 dia`;
  }
  return `${base} · faltam ${dias} dias`;
}

/** "Publicação prevista para sex, 21/11 · 08h00" da A17. */
export function formatarPrevisaoPublicacao(instante: string): string | null {
  const dataEHora = formatarDataEHora(instante);
  return dataEHora === null
    ? null
    : `Publicação prevista para ${dataEHora}`;
}
