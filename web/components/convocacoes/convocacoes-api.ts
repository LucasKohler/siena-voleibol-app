// Contrato HTTP de A15/A17 (API 2.2 da Change 5, decisões 2 e 4 do design):
// GET /api/atleta/etapas devolve { etapas: [...] } da categoria da sessão —
// nunca uma categoria pedida pelo cliente — e GET /api/atleta/etapas/{id}
// devolve os campos da etapa no nível superior, `disponibilidade_aberta`
// efetiva pelo relógio oficial da API e `disponibilidade` somente do titular
// (null quando ainda não respondeu; a revisão implícita é zero). O PUT em
// /disponibilidade recebe o corpo fechado { disponivel, revisao } com a
// revisão capturada na leitura; campo fora disso é recusado pelo servidor.
//
// A etapa em si é o mesmo DTO de B04, lido pelas funções de
// etapa-admin-api (decisão 1): este módulo só acrescenta a resposta do
// titular e a derivação da tela. Valor fora do contrato vira
// ContratoInvalido e a tela oferece nova tentativa — nada é completado com
// dado de exemplo.

import {
  ContratoInvalido,
  lerEtapa,
  lerListaDeEtapas,
  ordenarEtapas,
  estadoEfetivoDaEtapa,
  type EtapaDoAdmin,
} from '../admin/etapas/etapa-admin-api';

export { lerRespostaDeErro } from '../admin/etapas/etapa-admin-api';
export type { EtapaDoAdmin } from '../admin/etapas/etapa-admin-api';

export type DisponibilidadeDoAtleta = {
  disponivel: boolean;
  revisao: number;
};

export type DetalheDaEtapaDoAtleta = {
  etapa: EtapaDoAdmin;
  disponibilidadeAberta: boolean;
  disponibilidade: DisponibilidadeDoAtleta | null;
};

// Tela derivada do estado efetivo e da resposta do titular (decisão 4):
// `disponibilidade` é A15 (aberta, sem resposta); `em_breve` é A17 (com
// resposta dentro do prazo ou prazo encerrado, inclusive com o job
// atrasado); `publicada` e `cancelada` já têm a renderização própria
// preparada para A16 e para o estado explícito de cancelamento na 5.4 —
// sem lista, nomes ou qualquer dado além do que esta leitura devolveu.
export type TelaDaEtapa =
  | 'disponibilidade'
  | 'em_breve'
  | 'publicada'
  | 'cancelada';

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function inteiroPeloMenosUm(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isInteger(valor) && valor >= 1
    ? valor
    : null;
}

function lerDisponibilidade(valor: unknown): DisponibilidadeDoAtleta {
  if (!ehRegistro(valor) || typeof valor.disponivel !== 'boolean') {
    throw new ContratoInvalido();
  }
  const revisao = inteiroPeloMenosUm(valor.revisao);
  if (revisao === null) {
    throw new ContratoInvalido();
  }
  return { disponivel: valor.disponivel, revisao };
}

/** Lista das etapas elegíveis da própria categoria: { etapas: [...] }. */
export function lerListaDeEtapasDoAtleta(valor: unknown): EtapaDoAdmin[] {
  return lerListaDeEtapas(valor);
}

/**
 * Detalhe lido pelo ID: a etapa (mesmo DTO da lista) mais a disponibilidade
 * efetiva e a resposta somente do titular. `disponibilidade` ausente é
 * resposta fora do contrato: a API sempre a emite, nula ou preenchida.
 */
export function lerDetalheDoAtleta(
  valor: unknown,
): DetalheDaEtapaDoAtleta {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }
  const etapa = lerEtapa(valor);
  if (typeof valor.disponibilidade_aberta !== 'boolean') {
    throw new ContratoInvalido();
  }
  if (!('disponibilidade' in valor)) {
    throw new ContratoInvalido();
  }

  const disponibilidade =
    valor.disponibilidade === null
      ? null
      : lerDisponibilidade(valor.disponibilidade);

  return {
    etapa,
    disponibilidadeAberta: valor.disponibilidade_aberta,
    disponibilidade,
  };
}

/** Corpo devolvido pelo PUT aceito: a resposta gravada, com a nova revisão. */
export function lerDisponibilidadeDoAtleta(
  valor: unknown,
): DisponibilidadeDoAtleta {
  return lerDisponibilidade(valor);
}

/**
 * Janela de resposta conferida nos dois relógios, como em A13: o servidor
 * precisa dizer que está aberta e o relógio local ainda não pode ter
 * atingido o prazo. No instante exato do prazo a janela já fechou, mesmo
 * que o job ainda não tenha persistido `closed_waiting_list`.
 */
export function disponibilidadeEstaAberta(
  detalhe: DetalheDaEtapaDoAtleta,
  agora: Date,
): boolean {
  if (detalhe.etapa.estado !== 'open_availability') {
    return false;
  }
  if (!detalhe.disponibilidadeAberta) {
    return false;
  }
  const prazo = Date.parse(detalhe.etapa.prazoDisponibilidade);
  return Number.isFinite(prazo) && agora.getTime() < prazo;
}

export function telaDaEtapa(
  detalhe: DetalheDaEtapaDoAtleta,
  agora: Date,
): TelaDaEtapa {
  if (detalhe.etapa.estado === 'cancelled') {
    return 'cancelada';
  }
  if (detalhe.etapa.estado === 'published') {
    return 'publicada';
  }
  if (!disponibilidadeEstaAberta(detalhe, agora)) {
    return 'em_breve';
  }
  return detalhe.disponibilidade === null ? 'disponibilidade' : 'em_breve';
}

/**
 * Etapa aberta na hora, sem `?etapa=` na URL: a primeira não cancelada com
 * disponibilidade efetivamente aberta; sem ela, a próxima não cancelada; se
 * nenhuma está por vir, a última não cancelada; por fim, a primeira da
 * lista (só canceladas). A lista chega ordenada por início e ID da API.
 */
export function escolherEtapaInicial(
  etapas: readonly EtapaDoAdmin[],
  agora: Date,
): EtapaDoAdmin | null {
  if (etapas.length === 0) {
    return null;
  }
  const ordenadas = ordenarEtapas(etapas);
  const naoCanceladas = ordenadas.filter(
    (etapa) => etapa.estado !== 'cancelled',
  );

  const aberta = naoCanceladas.find(
    (etapa) => estadoEfetivoDaEtapa(etapa, agora) === 'aberta',
  );
  if (aberta !== undefined) {
    return aberta;
  }

  const limite = agora.getTime();
  const proxima = naoCanceladas.find(
    (etapa) => Date.parse(etapa.inicio) >= limite,
  );
  if (proxima !== undefined) {
    return proxima;
  }
  return naoCanceladas[naoCanceladas.length - 1] ?? ordenadas[0] ?? null;
}
