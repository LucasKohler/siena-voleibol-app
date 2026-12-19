// Datas de A13/A14 no fuso do clube (D2). A API persiste e devolve instantes em
// UTC; a faixa semanal e o prazo são apresentados na semana civil de São Paulo.
// O prazo só fecha antes de `início − 3h`, sempre confirmado no servidor.

import {
  horaIsoParaHoraBR,
  isoParaDataBR,
} from '@/lib/formato-data-hora';

export const FUSO_DO_CLUBE = 'America/Sao_Paulo';

const ROTULOS_CURTOS = [
  'SEG',
  'TER',
  'QUA',
  'QUI',
  'SEX',
  'SÁB',
  'DOM',
] as const;

const ROTULOS_LONGOS = [
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
  'domingo',
] as const;

const partesDaData = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: FUSO_DO_CLUBE,
});

const hora = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: FUSO_DO_CLUBE,
});

const diaDaSemanaLongo = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: FUSO_DO_CLUBE,
});

const mesPorExtenso = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  timeZone: 'UTC',
});

export type DiaDaSemanaCivil = {
  /** Data civil no formato YYYY-MM-DD. */
  data: string;
  /** Rótulo de três letras da faixa, como "QUI". */
  rotulo: string;
  /** Nome por extenso usado no nome acessível do botão. */
  rotuloLongo: string;
  /** Dia do mês, sem zero à esquerda. */
  dia: string;
};

export type SemanaCivil = {
  de: string;
  ate: string;
  dias: DiaDaSemanaCivil[];
};

function comoData(instante: string): Date | null {
  const data = new Date(instante);
  return Number.isNaN(data.getTime()) ? null : data;
}

function obterParte(
  partes: Intl.DateTimeFormatPart[],
  tipo: Intl.DateTimeFormatPartTypes,
): string {
  return partes.find((parte) => parte.type === tipo)?.value ?? '';
}

function dataCivilDoUtc(data: Date): string {
  const ano = String(data.getUTCFullYear()).padStart(4, '0');
  const mes = String(data.getUTCMonth() + 1).padStart(2, '0');
  const dia = String(data.getUTCDate()).padStart(2, '0');
  return `${ano}-${mes}-${dia}`;
}

function utcDaDataCivil(dataCivil: string): Date | null {
  const correspondencia = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataCivil);
  if (correspondencia === null) {
    return null;
  }
  const [, ano, mes, dia] = correspondencia;
  const data = new Date(
    Date.UTC(Number(ano), Number(mes) - 1, Number(dia)),
  );
  return Number.isNaN(data.getTime()) ? null : data;
}

/** Data civil de São Paulo para um instante da API. */
export function dataCivilDe(instante: string | Date): string | null {
  const data = typeof instante === 'string' ? comoData(instante) : instante;
  if (data === null || Number.isNaN(data.getTime())) {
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

/** Semana de segunda a domingo que contém a data civil informada. */
export function criarSemanaDeDataCivil(
  dataCivil: string,
): SemanaCivil | null {
  const data = utcDaDataCivil(dataCivil);
  if (data === null) {
    return null;
  }

  const deslocamentoAteSegunda = (data.getUTCDay() + 6) % 7;
  const de = adicionarDiasCivis(dataCivil, -deslocamentoAteSegunda);
  if (de === null) {
    return null;
  }

  const dias: DiaDaSemanaCivil[] = [];
  for (let indice = 0; indice < 7; indice += 1) {
    const diaCivil = adicionarDiasCivis(de, indice);
    if (diaCivil === null) {
      return null;
    }
    // A semana civil é construída em UTC; o índice já fixa segunda..domingo.
    dias.push({
      data: diaCivil,
      rotulo: ROTULOS_CURTOS[indice],
      rotuloLongo: ROTULOS_LONGOS[indice],
      dia: String(Number(diaCivil.slice(8, 10))),
    });
  }

  const ate = adicionarDiasCivis(de, 6);
  if (ate === null) {
    return null;
  }

  return { de, ate, dias };
}

export function semanaAtual(agora: Date): SemanaCivil {
  const hoje = dataCivilDe(agora) ?? '1970-01-01';
  const semana = criarSemanaDeDataCivil(hoje);
  if (semana === null) {
    throw new Error('data civil inválida para a semana atual');
  }
  return semana;
}

export function semanaDeInstante(instante: string): SemanaCivil | null {
  const dia = dataCivilDe(instante);
  return dia === null ? null : criarSemanaDeDataCivil(dia);
}

export function deslocarSemana(
  semana: SemanaCivil,
  delta: number,
): SemanaCivil {
  const alvo = adicionarDiasCivis(semana.de, delta * 7);
  const deslocada = alvo === null ? null : criarSemanaDeDataCivil(alvo);
  return deslocada ?? semana;
}

function mesDaDataCivil(dataCivil: string): string {
  const data = utcDaDataCivil(dataCivil);
  return data === null ? '' : mesPorExtenso.format(data);
}

export function formatarRotuloDaSemana(semana: SemanaCivil): string {
  const primeiroDia = String(Number(semana.de.slice(8, 10)));
  const ultimoDia = String(Number(semana.ate.slice(8, 10)));
  const mesInicial = mesDaDataCivil(semana.de);
  const mesFinal = mesDaDataCivil(semana.ate);

  if (mesFinal === '' || mesInicial === mesFinal) {
    return `${primeiroDia} a ${ultimoDia} de ${mesInicial}`;
  }
  return `${primeiroDia} de ${mesInicial} a ${ultimoDia} de ${mesFinal}`;
}

/** "QUINTA · 12 DE NOVEMBRO", como o cabeçalho do cartão de A13. */
export function formatarDataLonga(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const partes = diaDaSemanaLongo.formatToParts(data);
  const semana = obterParte(partes, 'weekday').replace('-feira', '');
  const dia = obterParte(partes, 'day');
  const mes = obterParte(partes, 'month');
  if (semana === '' || dia === '' || mes === '') {
    return null;
  }
  return `${semana} · ${dia} de ${mes}`.toUpperCase();
}

export function formatarDiaMes(instante: string): string | null {
  const dia = dataCivilDe(instante);
  if (dia === null) {
    return null;
  }
  const completa = isoParaDataBR(dia);
  return completa === '' ? null : completa.slice(0, 5);
}

export function formatarHora(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const formatada = horaIsoParaHoraBR(hora.format(data));
  return formatada === '' ? null : formatada;
}

/** "19h30 – 21h30", com o fim opcional. */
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

/** "Treino de qui, 12/11 · 19h30" no subtítulo de A14. */
export function formatarResumoDoTreino(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const semana = diaDaSemanaLongo
    .formatToParts(data)
    .find((parte) => parte.type === 'weekday')
    ?.value.replace('-feira', '');
  const diaMes = formatarDiaMes(instante);
  const horario = formatarHora(instante);
  if (semana === undefined || diaMes === null || horario === null) {
    return null;
  }
  return `Treino de ${semana}, ${diaMes} · ${horario}`;
}

export function formatarDiaDoPrazo(
  prazo: string,
  agora: Date,
): string | null {
  const diaDoPrazo = dataCivilDe(prazo);
  const hoje = dataCivilDe(agora);
  if (diaDoPrazo === null || hoje === null) {
    return null;
  }
  if (diaDoPrazo === hoje) {
    return 'hoje';
  }
  const amanha = adicionarDiasCivis(hoje, 1);
  if (diaDoPrazo === amanha) {
    return 'amanhã';
  }
  const completa = isoParaDataBR(diaDoPrazo);
  return completa === '' ? null : completa;
}

/** "Responda até 16h30 de hoje", com o prazo já no fuso do clube. */
export function formatarTextoDoPrazo(
  prazo: string,
  agora: Date,
): string {
  const horario = formatarHora(prazo);
  const dia = formatarDiaDoPrazo(prazo, agora);
  if (horario === null || dia === null) {
    return 'Prazo a confirmar';
  }
  return `Responda até ${horario} de ${dia}`;
}

export function respostaEstaAberta(
  prazo: string,
  abertaNoServidor: boolean,
  agora: Date,
): boolean {
  if (!abertaNoServidor) {
    return false;
  }
  const limite = Date.parse(prazo);
  return Number.isFinite(limite) && agora.getTime() < limite;
}

/** Iniciais decorativas dos confirmados; o nome sempre acompanha como texto. */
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
