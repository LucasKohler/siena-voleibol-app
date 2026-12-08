import type { Aviso } from './central-api';

// A21 agrupa os avisos pela data civil e mostra o horário no fuso do clube,
// como a referência. Instantes chegam em UTC da API; toda a apresentação usa
// America/Sao_Paulo.
const FUSO = 'America/Sao_Paulo';

type Partes = {
  ano: string;
  mes: string;
  dia: string;
  hora: string;
  minuto: string;
};

function partesEmSaoPaulo(data: Date): Partes {
  const formato = new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const partes: Record<string, string> = {};
  for (const parte of formato.formatToParts(data)) {
    if (parte.type !== 'literal') {
      partes[parte.type] = parte.value;
    }
  }
  return {
    ano: partes.year ?? '',
    mes: partes.month ?? '',
    dia: partes.day ?? '',
    hora: partes.hour ?? '00',
    minuto: partes.minute ?? '00',
  };
}

function chaveDoDia(data: Date): string {
  const partes = partesEmSaoPaulo(data);
  return `${partes.ano}-${partes.mes}-${partes.dia}`;
}

function diasDeDiferenca(data: Date, agora: Date): number {
  const inicioDoDia = Date.parse(`${chaveDoDia(data)}T00:00:00Z`);
  const inicioDeHoje = Date.parse(`${chaveDoDia(agora)}T00:00:00Z`);
  return Math.round((inicioDeHoje - inicioDoDia) / 86_400_000);
}

export type RotuloDeGrupo = 'Hoje' | 'Esta semana' | 'Anteriores';

export function rotuloDoGrupo(
  data: Date,
  agora: Date = new Date(),
): RotuloDeGrupo {
  const dias = diasDeDiferenca(data, agora);
  if (dias <= 0) {
    return 'Hoje';
  }
  if (dias < 7) {
    return 'Esta semana';
  }
  return 'Anteriores';
}

export type GrupoDeAvisos = {
  rotulo: RotuloDeGrupo;
  avisos: Aviso[];
};

const ORDEM_DOS_GRUPOS: RotuloDeGrupo[] = [
  'Hoje',
  'Esta semana',
  'Anteriores',
];

// Preserva a ordem recebida da API (created_at DESC, id DESC) e só separa os
// grupos visuais da referência. Um aviso antigo continua listado.
export function agruparAvisos(
  avisos: readonly Aviso[],
  agora: Date = new Date(),
): GrupoDeAvisos[] {
  const porGrupo = new Map<RotuloDeGrupo, Aviso[]>();
  for (const aviso of avisos) {
    const rotulo = rotuloDoGrupo(aviso.criadoEm, agora);
    const lista = porGrupo.get(rotulo);
    if (lista === undefined) {
      porGrupo.set(rotulo, [aviso]);
    } else {
      lista.push(aviso);
    }
  }

  return ORDEM_DOS_GRUPOS.flatMap((rotulo) => {
    const lista = porGrupo.get(rotulo);
    return lista === undefined ? [] : [{ rotulo, avisos: lista }];
  });
}

export function rotuloDoInstante(
  data: Date,
  agora: Date = new Date(),
): string {
  const partes = partesEmSaoPaulo(data);
  const horario = `${partes.hora}h${partes.minuto}`;
  const dias = diasDeDiferenca(data, agora);

  if (dias <= 0) {
    const minutos = Math.floor((agora.getTime() - data.getTime()) / 60_000);
    if (minutos < 1) {
      return 'Agora';
    }
    if (minutos < 60) {
      return `Há ${minutos} min`;
    }
    return `Hoje · ${horario}`;
  }

  if (dias === 1) {
    return `Ontem · ${horario}`;
  }

  if (dias < 7) {
    const semana = new Intl.DateTimeFormat('pt-BR', {
      weekday: 'short',
      timeZone: FUSO,
    })
      .format(data)
      .replace('.', '');
    const capitalizada =
      semana.charAt(0).toUpperCase() + semana.slice(1);
    return `${capitalizada} · ${horario}`;
  }

  return `${partes.dia}/${partes.mes}`;
}
