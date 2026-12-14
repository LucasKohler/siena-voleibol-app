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

/** "22/11/2026 · 19h00" no horário civil do clube. */
export function formatarDataEHoraDoEvento(instante: string): string | null {
  const civil = dataCivilDe(instante);
  const hora = horaCivilDe(instante);
  if (civil === null || hora === null) {
    return null;
  }
  return `${civil.slice(8, 10)}/${civil.slice(5, 7)}/${civil.slice(0, 4)} · ${hora.replace(':', 'h')}`;
}
