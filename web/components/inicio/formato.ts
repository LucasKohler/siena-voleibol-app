// Formatação de apresentação da Home. Os instantes chegam em UTC da API e são
// mostrados no fuso do clube, como em D2; datas completas usam dd/mm/aaaa e
// horários usam HHhMM. Nome, nível e naipe viram os rótulos de A07/A08 sem
// repetir a regra em cada card.

import { respostaEstaAberta } from '../treinos/formato';

const FUSO_DO_CLUBE = 'America/Sao_Paulo';

const dia = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: FUSO_DO_CLUBE,
});

const mesLongo = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  timeZone: FUSO_DO_CLUBE,
});

const MESES_CURTOS = [
  'JAN',
  'FEV',
  'MAR',
  'ABR',
  'MAI',
  'JUN',
  'JUL',
  'AGO',
  'SET',
  'OUT',
  'NOV',
  'DEZ',
] as const;

const hora = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: FUSO_DO_CLUBE,
});

const horaCheia = new Intl.DateTimeFormat('pt-BR', {
  hour: 'numeric',
  hourCycle: 'h23',
  timeZone: FUSO_DO_CLUBE,
});

const moeda = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});

const moedaInteira = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

function comoData(instante: string): Date | null {
  const data = new Date(instante);
  return Number.isNaN(data.getTime()) ? null : data;
}

export function formatarDia(instante: string): string {
  const data = comoData(instante);
  return data === null ? 'Data a confirmar' : dia.format(data);
}

export function formatarDiaDoMes(
  instante: string,
): { dia: string; mes: string } | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const partes = dia.formatToParts(data);
  const valorDia = partes.find((parte) => parte.type === 'day')?.value;
  const valorMes = partes.find((parte) => parte.type === 'month')?.value;
  if (valorDia === undefined || valorMes === undefined) {
    return null;
  }
  return {
    dia: valorDia,
    mes: MESES_CURTOS[Number(valorMes) - 1] ?? '',
  };
}

/** "Novembro no Siena" no fuso do clube. */
export function formatarMesNoSiena(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const nome = mesLongo.format(data);
  return `${nome.charAt(0).toUpperCase()}${nome.slice(1)} no Siena`;
}

function chaveDoMesNoClube(instante: string): string | null {
  const data = comoData(instante);
  if (data === null) {
    return null;
  }
  const partes = dia.formatToParts(data);
  const ano = partes.find((parte) => parte.type === 'year')?.value;
  const mes = partes.find((parte) => parte.type === 'month')?.value;
  if (ano === undefined || mes === undefined) {
    return null;
  }
  return `${ano}-${mes}`;
}

/**
 * "Novembro no Siena" só quando todos os itens caem no mesmo mês do clube;
 * quando a lista cruza meses, o título vira "Próximos no Siena".
 */
export function formatarTituloDaAgendaNoSiena(instantes: string[]): string {
  const primeiro = instantes[0];
  if (primeiro === undefined) {
    return 'Agenda';
  }
  const chave = chaveDoMesNoClube(primeiro);
  if (chave === null) {
    return 'Próximos no Siena';
  }
  const todosNoMesmoMes = instantes.every(
    (instante) => chaveDoMesNoClube(instante) === chave,
  );
  if (!todosNoMesmoMes) {
    return 'Próximos no Siena';
  }
  return formatarMesNoSiena(primeiro) ?? 'Próximos no Siena';
}

const TRES_HORAS_EM_MS = 3 * 60 * 60 * 1000;

/**
 * Prazo efetivo de resposta: o `prazo_resposta` explícito quando vier válido;
 * sem ele, a mesma regra da API e de A13, início menos três horas. Assim como
 * no detalhe do treino, o relógio local bloqueia a ação um pouco antes de o
 * servidor recusar o envio atrasado.
 */
export function prazoDaRespostaDoTreino(treino: {
  inicio?: string;
  prazoResposta?: string | null;
}): string | null {
  if (
    typeof treino.prazoResposta === 'string' &&
    !Number.isNaN(Date.parse(treino.prazoResposta))
  ) {
    return treino.prazoResposta;
  }
  if (typeof treino.inicio !== 'string') {
    return null;
  }
  const inicio = Date.parse(treino.inicio);
  if (Number.isNaN(inicio)) {
    return null;
  }
  return new Date(inicio - TRES_HORAS_EM_MS).toISOString();
}

export function respostaDoTreinoEstaAberta(
  treino: {
    inicio?: string;
    prazoResposta?: string | null;
    respostaAberta?: boolean;
  },
  agora: Date,
): boolean {
  if (treino.respostaAberta === false) {
    return false;
  }
  const prazo = prazoDaRespostaDoTreino(treino);
  if (prazo === null) {
    return true;
  }
  return respostaEstaAberta(prazo, true, agora);
}

export function formatarHora(instante: string): string {
  const data = comoData(instante);
  return data === null ? 'Horário a confirmar' : hora.format(data).replace(':', 'h');
}

/** "18/11/2026 · 19h30 – 21h30", com o fim opcional. */
export function formatarPeriodo(inicio: string, fim: string | null): string {
  const inicioFormatado = `${formatarDia(inicio)} · ${formatarHora(inicio)}`;
  if (fim === null) {
    return inicioFormatado;
  }
  return `${inicioFormatado} – ${formatarHora(fim)}`;
}

// Converte centavos inteiros para reais em pt-BR sem arredondar na divisão.
export function formatarMoeda(centavos: number | bigint): string {
  if (
    typeof centavos === 'number' &&
    (!Number.isSafeInteger(centavos) || Object.is(centavos, -0))
  ) {
    return moeda.format(centavos / 100);
  }
  const total = BigInt(centavos);
  const negativo = total < BigInt(0);
  const absoluto = negativo ? -total : total;
  const reais = absoluto / BigInt(100);
  const resto = absoluto % BigInt(100);
  return `${negativo ? '-' : ''}${moedaInteira.format(reais)},${String(resto).padStart(2, '0')}`;
}

export function iniciaisDoNome(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter((parte) => parte !== '');
  if (partes.length === 0) {
    return '?';
  }
  if (partes.length === 1) {
    return partes[0].slice(0, 2).toUpperCase();
  }
  return `${partes[0][0]}${partes[partes.length - 1][0]}`.toUpperCase();
}

export function primeiroNome(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter((parte) => parte !== '');
  return partes[0] ?? '';
}

export function saudacaoDoDia(agora: Date = new Date()): string {
  const horaAtual = Number(horaCheia.format(agora));
  if (horaAtual < 12) {
    return 'Bom dia,';
  }
  if (horaAtual < 18) {
    return 'Boa tarde,';
  }
  return 'Boa noite,';
}

export function rotuloDaCategoria(categoria: {
  name: string;
  gender: string;
  level: string;
}): string {
  const nivel =
    categoria.level === 'competition'
      ? 'Competição'
      : categoria.level === 'base'
        ? 'Base'
        : categoria.name;
  const genero =
    categoria.gender === 'male'
      ? 'Masculino'
      : categoria.gender === 'female'
        ? 'Feminino'
        : '';
  return genero === '' ? nivel : `${nivel} · ${genero}`;
}
