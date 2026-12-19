// Contrato HTTP de A15/A17 (API 2.2 da Change 5, decisões 2 e 4 do design):
// GET /api/atleta/etapas devolve { etapas: [...] } da categoria da sessão —
// nunca uma categoria pedida pelo cliente — e GET /api/atleta/etapas/{id}
// devolve os campos da etapa no nível superior, `disponibilidade_aberta`
// efetiva pelo relógio oficial da API e `disponibilidade` somente do titular
// (null quando ainda não respondeu; a revisão implícita é zero). O PUT em
// /disponibilidade recebe o corpo fechado { disponivel, revisao } com a
// revisão capturada na leitura; campo fora disso é recusado pelo servidor.
// A lista de A16 (API 3.2) é leitura própria, GET .../etapas/{id}/lista:
// devolve a etapa envelopada em `etapa`, o indicador pessoal `convocado`
// somente do titular e os `convocados` oficiais com nome e grupo congelado
// da publicação. Etapa não publicada, cancelada ou de outra categoria
// responde 404 pela API, sem nenhum nome.
//
// A etapa em si é o mesmo DTO de B04, lido pelas funções de
// etapa-admin-api (decisão 1): este módulo só acrescenta a resposta do
// titular e a derivação da tela. Valor fora do contrato vira
// ContratoInvalido e a tela oferece nova tentativa — nada é completado com
// dado de exemplo.

import {
  ContratoInvalido,
  GRUPOS_DAS_POSICOES,
  lerEtapa,
  lerListaDeEtapas,
  ordenarEtapas,
  estadoEfetivoDaEtapa,
  type EtapaDoAdmin,
  type GrupoDasPosicoes,
} from '../admin/etapas/etapa-admin-api';

export { lerRespostaDeErro } from '../admin/etapas/etapa-admin-api';
export type { EtapaDoAdmin } from '../admin/etapas/etapa-admin-api';

export type DisponibilidadeDoAtleta = {
  disponivel: boolean;
  revisao: number;
};

// Campos visuais de A16 que a API de etapas ainda não expõe no DTO fechado.
// Quando presentes no JSON (taxa_centavos, horario_apresentacao/apresentacao,
// horario_inicio, publicada_em/publicado_em) são aproveitados sem inventar
// dado; na ausência, a lista usa o início como "Início" e a previsão como
// "Previsão", nunca rotulando um como o outro, e o cartão de taxa leva para
// Cobranças em vez de preencher um valor fictício.
export type DadosVisuaisDaEtapa = {
  taxaCentavos?: string;
  horarioApresentacao?: string;
  horarioInicio?: string;
  publicadaEm?: string;
};

export type EtapaDaConvocacao = EtapaDoAdmin & DadosVisuaisDaEtapa;

export type DetalheDaEtapaDoAtleta = {
  etapa: EtapaDaConvocacao;
  disponibilidadeAberta: boolean;
  disponibilidade: DisponibilidadeDoAtleta | null;
};

// Tela derivada do estado efetivo e da resposta do titular (decisão 4):
// `disponibilidade` é A15 (aberta, sem resposta); `em_breve` é A17 (com
// resposta dentro do prazo ou prazo encerrado, inclusive com o job
// atrasado); `publicada` é A16, cuja lista é lida do endpoint próprio de
// 3.2 (nunca deduzida da disponibilidade do titular); `cancelada` é o
// estado explícito que preserva a resposta registrada, sem lista.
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

function lerCentavosOpcionais(valor: unknown): string | null {
  if (typeof valor === 'string' && /^\d+$/.test(valor.trim())) {
    return valor.trim();
  }
  if (typeof valor === 'number' && Number.isSafeInteger(valor) && valor >= 0) {
    return String(valor);
  }
  return null;
}

function lerDadosVisuaisDaEtapa(valor: unknown): DadosVisuaisDaEtapa {
  if (!ehRegistro(valor)) {
    return {};
  }
  const dados: DadosVisuaisDaEtapa = {};
  const taxa = lerCentavosOpcionais(
    valor.taxa_centavos ?? valor.valor_centavos ?? valor.taxa ?? valor.valor,
  );
  if (taxa !== null) {
    dados.taxaCentavos = taxa;
  }
  const apresentacao = textoNaoVazio(
    valor.horario_apresentacao ??
      valor.horarioApresentacao ??
      valor.apresentacao,
  );
  if (apresentacao !== null) {
    dados.horarioApresentacao = apresentacao;
  }
  const horarioInicio = textoNaoVazio(
    valor.horario_inicio ?? valor.horarioInicio,
  );
  if (horarioInicio !== null) {
    dados.horarioInicio = horarioInicio;
  }
  const publicacao = textoNaoVazio(
    valor.publicada_em ??
      valor.publicado_em ??
      valor.publicadaEm ??
      valor.publicadoEm ??
      valor.data_publicacao,
  );
  if (publicacao !== null) {
    dados.publicadaEm = publicacao;
  }
  return dados;
}

function lerEtapaDaConvocacao(valor: unknown): EtapaDaConvocacao {
  return { ...lerEtapa(valor), ...lerDadosVisuaisDaEtapa(valor) };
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
export function lerListaDeEtapasDoAtleta(
  valor: unknown,
): EtapaDaConvocacao[] {
  const etapas = lerListaDeEtapas(valor);
  if (!ehRegistro(valor) || !Array.isArray(valor.etapas)) {
    throw new ContratoInvalido();
  }
  const etapasBrutas = valor.etapas;
  return etapas.map((etapa, indice) => ({
    ...etapa,
    ...lerDadosVisuaisDaEtapa(etapasBrutas[indice]),
  }));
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
  const etapa = lerEtapaDaConvocacao(valor);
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

// --- Lista publicada de A16 (API 3.2) ------------------------------------

// Um convocado oficial: o nome e o grupo congelados no momento da
// publicação, como a API os devolveu — a tela nunca recalcula o grupo das
// posições da ficha nem infere quem está na lista a partir de nada.
export type ConvocadoDaLista = {
  id: string;
  nome: string;
  grupo: GrupoDasPosicoes;
};

// Resposta de GET /api/atleta/etapas/{id}/lista. `convocado` é pessoal —
// somente do titular — e é a única fonte da identidade exibida em A16: a
// disponibilidade registrada não implica convocação em nenhuma direção.
export type ListaPublicadaDoAtleta = {
  etapa: EtapaDaConvocacao;
  convocado: boolean;
  convocados: ConvocadoDaLista[];
};

// Identificador opaco e estável do atleta, como nos demais contratos: cada
// convocado reconcilia pelo id, nunca pelo nome.
const FORMATO_DO_ID_DO_ATLETA =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

function lerConvocadoDaLista(valor: unknown): ConvocadoDaLista {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }
  const id =
    typeof valor.id === 'string' && FORMATO_DO_ID_DO_ATLETA.test(valor.id)
      ? valor.id
      : null;
  const nome = textoNaoVazio(valor.nome);
  const grupo =
    typeof valor.grupo === 'string' &&
    GRUPOS_DAS_POSICOES.some((item) => item.valor === valor.grupo)
      ? (valor.grupo as GrupoDasPosicoes)
      : null;
  if (id === null || nome === null || grupo === null) {
    throw new ContratoInvalido();
  }
  return { id, nome, grupo };
}

/**
 * Lista oficial de A16: a etapa publicada envelopada, o indicador pessoal
 * do titular e os convocados. Etapa fora de `published`, grupo fora do
 * catálogo, atleta repetido ou campo ausente é resposta fora do contrato:
 * a tela oferece nova tentativa em vez de completar nome ou grupo.
 */
export function lerListaPublicadaDoAtleta(
  valor: unknown,
): ListaPublicadaDoAtleta {
  if (!ehRegistro(valor) || !Array.isArray(valor.convocados)) {
    throw new ContratoInvalido();
  }
  const etapa = lerEtapaDaConvocacao(valor.etapa);
  if (etapa.estado !== 'published' || typeof valor.convocado !== 'boolean') {
    throw new ContratoInvalido();
  }
  const vistos = new Set<string>();
  const convocados = valor.convocados.map((item) => {
    const convocado = lerConvocadoDaLista(item);
    if (vistos.has(convocado.id)) {
      throw new ContratoInvalido();
    }
    vistos.add(convocado.id);
    return convocado;
  });
  return { etapa, convocado: valor.convocado, convocados };
}

export type GrupoDaListaPublicada = {
  grupo: GrupoDasPosicoes;
  rotulo: string;
  convocados: ConvocadoDaLista[];
};

/**
 * Agrupamento oficial de A16: os grupos na ordem do catálogo, só os com
 * convocados, e dentro de cada grupo a ordem devolvida pela API. O grupo
 * exibido é o congelado na publicação de cada convocado.
 */
export function agruparConvocadosDaLista(
  convocados: readonly ConvocadoDaLista[],
): GrupoDaListaPublicada[] {
  const grupos: GrupoDaListaPublicada[] = [];
  for (const grupo of GRUPOS_DAS_POSICOES) {
    const doGrupo = convocados.filter((item) => item.grupo === grupo.valor);
    if (doGrupo.length > 0) {
      grupos.push({
        grupo: grupo.valor,
        rotulo: grupo.rotulo,
        convocados: doGrupo,
      });
    }
  }
  return grupos;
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
