// Apresentação das datas de B08 sobre as conversões civis de São Paulo já
// usadas em B03: a API devolve instantes UTC em RFC3339 e o clube lê e
// escreve na data civil de America/Sao_Paulo.

export {
  dataCivilDe,
  dataCivilValida,
  horaCivilDe,
  horaCivilValida,
} from '@/components/admin/treinos/formato';

import { dataCivilDe, horaCivilDe } from '@/components/admin/treinos/formato';
import {
  horaIsoParaHoraBR,
  isoParaDataBR,
} from '@/lib/formato-data-hora';

/** "22/11/2026 · 19h00" no padrão brasileiro e no horário civil do clube. */
export function formatarDataEHoraDoEvento(instante: string): string | null {
  const data = isoParaDataBR(dataCivilDe(instante) ?? '');
  const hora = horaIsoParaHoraBR(horaCivilDe(instante) ?? '');
  if (data === '' || hora === '') {
    return null;
  }
  return `${data} · ${hora}`;
}
