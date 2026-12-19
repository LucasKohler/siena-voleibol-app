const FORMATO_DATA_BR = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const FORMATO_ISO_DATA = /^(\d{4})-(\d{2})-(\d{2})$/;
const FORMATO_HORA_BR = /^(\d{2})h(\d{2})$/;
const FORMATO_ISO_HORA = /^(\d{2}):(\d{2})$/;
const FORMATO_HORA_12H = /^\s*(\d{1,2})(?::|h)?(\d{0,2})\s*([ap])\.?m\.?\s*$/i;

function ehBissexto(ano: number): boolean {
  return (ano % 4 === 0 && ano % 100 !== 0) || ano % 400 === 0;
}

function diasNoMes(mes: number, ano: number): number {
  switch (mes) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return ehBissexto(ano) ? 29 : 28;
    default:
      return 0;
  }
}

function dataValida(dia: number, mes: number, ano: number): boolean {
  if (ano < 1 || mes < 1 || mes > 12) return false;
  if (dia < 1 || dia > diasNoMes(mes, ano)) return false;
  return true;
}

function horaValida(hora: number, minuto: number): boolean {
  return hora >= 0 && hora < 24 && minuto >= 0 && minuto < 60;
}

/** Converte `YYYY-MM-DD` para `dd/mm/aaaa`; retorna vazio se a data não existir. */
export function isoParaDataBR(iso: string): string {
  const partes = FORMATO_ISO_DATA.exec(iso.trim());
  if (!partes) return '';

  const [, ano, mes, dia] = partes;
  if (!dataValida(Number(dia), Number(mes), Number(ano))) return '';
  return `${dia}/${mes}/${ano}`;
}

/** Converte `dd/mm/aaaa` para `YYYY-MM-DD`; retorna vazio se a data não existir. */
export function dataBRParaIso(dataBR: string): string {
  const partes = FORMATO_DATA_BR.exec(dataBR.trim());
  if (!partes) return '';

  const [, dia, mes, ano] = partes;
  if (!dataValida(Number(dia), Number(mes), Number(ano))) return '';
  return `${ano}-${mes}-${dia}`;
}

/** Confere se `dd/mm/aaaa` representa uma data real do calendário. */
export function ehDataBRValida(dataBR: string): boolean {
  return dataBRParaIso(dataBR) !== '';
}

/** Aplica a máscara progressiva `dd/mm/aaaa` sobre os dígitos digitados. */
export function aplicarMascaraDataBR(valor: string): string {
  const digitos = valor.replace(/\D/g, '').slice(0, 8);
  if (digitos.length <= 2) return digitos;
  if (digitos.length <= 4) return `${digitos.slice(0, 2)}/${digitos.slice(2)}`;
  return `${digitos.slice(0, 2)}/${digitos.slice(2, 4)}/${digitos.slice(4)}`;
}

/** Confere se `HH:MM` representa uma hora válida. */
export function ehHoraIsoValida(horaIso: string): boolean {
  const partes = FORMATO_ISO_HORA.exec(horaIso.trim());
  if (!partes) return false;
  return horaValida(Number(partes[1]), Number(partes[2]));
}

/** Converte `HH:MM` para `HHhMM`; retorna vazio se a hora não existir. */
export function horaIsoParaHoraBR(horaIso: string): string {
  const partes = FORMATO_ISO_HORA.exec(horaIso.trim());
  if (!partes) return '';

  const [, hora, minuto] = partes;
  if (!horaValida(Number(hora), Number(minuto))) return '';
  return `${hora}h${minuto}`;
}

/** Converte `HHhMM` para `HH:MM`; retorna vazio se a hora não existir. */
export function horaBRParaIso(horaBR: string): string {
  const partes = FORMATO_HORA_BR.exec(horaBR.trim());
  if (!partes) return '';

  const [, hora, minuto] = partes;
  if (!horaValida(Number(hora), Number(minuto))) return '';
  return `${hora}:${minuto}`;
}

/** Confere se `HHhMM` representa uma hora válida. */
export function ehHoraBRValida(horaBR: string): boolean {
  return horaBRParaIso(horaBR) !== '';
}

/** Aplica a máscara progressiva `HHhMM` sobre os dígitos digitados. */
export function aplicarMascaraHoraBR(valor: string): string {
  const hora12 = FORMATO_HORA_12H.exec(valor);
  if (hora12) {
    const hora = Number(hora12[1]);
    const minuto = Number(hora12[2] || '0');
    if (hora >= 1 && hora <= 12 && minuto >= 0 && minuto < 60) {
      const periodo = hora12[3].toUpperCase();
      const hora24 = (hora % 12) + (periodo === 'P' ? 12 : 0);
      return `${String(hora24).padStart(2, '0')}h${String(minuto).padStart(2, '0')}`;
    }
  }

  const digitos = valor.replace(/\D/g, '').slice(0, 4);
  if (digitos.length <= 2) return digitos;
  return `${digitos.slice(0, 2)}h${digitos.slice(2)}`;
}
