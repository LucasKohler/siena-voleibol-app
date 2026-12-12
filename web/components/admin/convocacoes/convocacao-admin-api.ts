// Contrato HTTP de B05 (design da Change 5): GET
// /api/admin/etapas/{id}/candidatos devolve categoria, estado persistido e
// revisão da etapa no nível superior e os seis grupos com vagas e
// candidatos. O grupo de cada candidato é o efetivo calculado pelo servidor
// a partir da ficha; a tela o respeita como veio, sem recalcular nada das
// posições exibidas. Valor fora do contrato vira ContratoInvalido, como em
// B04, e a tela oferece nova tentativa em vez de completar dado ausente.

import {
  ContratoInvalido,
  GRUPOS_DAS_POSICOES,
  lerEtapa,
  type EstadoEfetivoDaEtapa,
  type EstadoPersistidoDaEtapa,
  type EtapaDoAdmin,
  type GrupoDasPosicoes,
} from '../etapas/etapa-admin-api';

export { ContratoInvalido };

export type CandidatoDaConvocacao = {
  id: string;
  nome: string;
  posicaoPrincipal: string;
  posicaoSecundaria: string | null;
  grupo: GrupoDasPosicoes;
};

export type GrupoDeCandidatos = {
  grupo: GrupoDasPosicoes;
  vagas: number;
  candidatos: CandidatoDaConvocacao[];
};

export type MontagemDeConvocacao = {
  categoria: string;
  estado: EstadoPersistidoDaEtapa;
  revisao: number;
  grupos: GrupoDeCandidatos[];
};

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

// Identificador opaco e estável do atleta, como nos demais contratos do
// projeto: a seleção reconcilia pelo id, nunca pelo nome.
const FORMATO_DO_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ESTADOS_PERSISTIDOS: readonly EstadoPersistidoDaEtapa[] = [
  'open_availability',
  'closed_waiting_list',
  'published',
  'cancelled',
];

function estadoPersistido(
  valor: unknown,
): EstadoPersistidoDaEtapa | null {
  if (typeof valor !== 'string') {
    return null;
  }
  return (ESTADOS_PERSISTIDOS as readonly string[]).includes(valor)
    ? (valor as EstadoPersistidoDaEtapa)
    : null;
}

function grupoDasPosicoes(valor: unknown): GrupoDasPosicoes | null {
  if (typeof valor !== 'string') {
    return null;
  }
  return GRUPOS_DAS_POSICOES.some((grupo) => grupo.valor === valor)
    ? (valor as GrupoDasPosicoes)
    : null;
}

function inteiroNaoNegativo(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isInteger(valor) && valor >= 0
    ? valor
    : null;
}

function lerCandidato(
  valor: unknown,
  grupoDaSecao: GrupoDasPosicoes,
): CandidatoDaConvocacao {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const id =
    typeof valor.id === 'string' && FORMATO_DO_ID.test(valor.id)
      ? valor.id
      : null;
  const nome = textoNaoVazio(valor.nome);
  // A principal pode vir vazia (o grupo efetivo saiu da secundária) e a
  // secundária pode ser null; qualquer outro tipo está fora do contrato.
  const posicaoPrincipal =
    typeof valor.posicao_principal === 'string'
      ? valor.posicao_principal
      : null;
  const posicaoSecundaria =
    valor.posicao_secundaria === null ||
    typeof valor.posicao_secundaria === 'string'
      ? valor.posicao_secundaria
      : undefined;
  const grupo = grupoDasPosicoes(valor.grupo);

  if (
    id === null ||
    nome === null ||
    posicaoPrincipal === null ||
    posicaoSecundaria === undefined ||
    // O grupo exibido é o determinado pelo servidor: candidato fora da
    // seção do seu grupo não é reagrupado aqui, é resposta inválida.
    grupo === null ||
    grupo !== grupoDaSecao
  ) {
    throw new ContratoInvalido();
  }

  return { id, nome, posicaoPrincipal, posicaoSecundaria, grupo };
}

export function lerMontagemDeConvocacao(
  valor: unknown,
): MontagemDeConvocacao {
  if (!ehRegistro(valor) || !Array.isArray(valor.grupos)) {
    throw new ContratoInvalido();
  }

  const categoria = textoNaoVazio(valor.categoria);
  const estado = estadoPersistido(valor.estado);
  const revisao = inteiroNaoNegativo(valor.revisao);
  if (categoria === null || estado === null || revisao === null || revisao === 0) {
    throw new ContratoInvalido();
  }

  const porGrupo = new Map<GrupoDasPosicoes, GrupoDeCandidatos>();
  const atletasVistos = new Set<string>();
  for (const item of valor.grupos) {
    if (!ehRegistro(item)) {
      throw new ContratoInvalido();
    }
    const grupo = grupoDasPosicoes(item.grupo);
    const vagas = inteiroNaoNegativo(item.vagas);
    if (grupo === null || vagas === null || !Array.isArray(item.candidatos)) {
      throw new ContratoInvalido();
    }
    if (porGrupo.has(grupo)) {
      throw new ContratoInvalido();
    }
    const candidatos = item.candidatos.map((candidato) => {
      const lido = lerCandidato(candidato, grupo);
      if (atletasVistos.has(lido.id)) {
        throw new ContratoInvalido();
      }
      atletasVistos.add(lido.id);
      return lido;
    });
    porGrupo.set(grupo, { grupo, vagas, candidatos });
  }

  // Os seis grupos do catálogo, sempre completos e na ordem publicada; a
  // ordem de uma resposta fora dela é normalizada pela mesma ordem.
  const grupos = GRUPOS_DAS_POSICOES.map((grupo) => {
    const completo = porGrupo.get(grupo.valor);
    if (completo === undefined) {
      throw new ContratoInvalido();
    }
    return completo;
  });

  return { categoria, estado, revisao, grupos };
}

/**
 * Situações em que B05 monta (localmente) a seleção. Publicada e cancelada
 * conservam o estado explícito e não oferecem seleção para publicação; a
 * publicação em si, reservada à etapa encerrada, chega na próxima entrega.
 */
export function permiteSelecao(
  estadoEfetivo: EstadoEfetivoDaEtapa,
): boolean {
  return estadoEfetivo === 'aberta' || estadoEfetivo === 'aguardando_lista';
}

/**
 * Seleção efetiva sobre a montagem vigente: só atletas presentes nas
 * listas, na ordem dos grupos, e nunca acima das vagas do próprio grupo —
 * mesmo quando uma releitura na mesma revisão mudou os disponíveis.
 */
export function selecionadosEfetivosDaMontagem(
  montagem: MontagemDeConvocacao,
  selecionados: readonly string[],
): string[] {
  const marcados = new Set(selecionados);
  const efetivos: string[] = [];
  for (const grupo of montagem.grupos) {
    let noGrupo = 0;
    for (const candidato of grupo.candidatos) {
      if (marcados.has(candidato.id) && noGrupo < grupo.vagas) {
        efetivos.push(candidato.id);
        noGrupo += 1;
      }
    }
  }
  return efetivos;
}

/**
 * Alterna um candidato respeitando o grupo já determinado pelo servidor e
 * as vagas desse grupo. Desmarcar é sempre permitido; marcar com o grupo
 * cheio devolve a seleção como estava.
 */
export function alternarSelecao(
  montagem: MontagemDeConvocacao,
  selecionados: readonly string[],
  candidato: CandidatoDaConvocacao,
): string[] {
  const efetivos = selecionadosEfetivosDaMontagem(montagem, selecionados);
  if (efetivos.includes(candidato.id)) {
    return efetivos.filter((id) => id !== candidato.id);
  }

  const grupo = montagem.grupos.find(
    (item) => item.grupo === candidato.grupo,
  );
  if (grupo === undefined) {
    return efetivos;
  }
  const noGrupo = grupo.candidatos.filter((item) =>
    efetivos.includes(item.id),
  ).length;
  if (noGrupo >= grupo.vagas) {
    return efetivos;
  }
  return [...efetivos, candidato.id];
}

/** Contagem de marcados por grupo sobre a montagem vigente. */
export function contarSelecionadosPorGrupo(
  montagem: MontagemDeConvocacao,
  selecionados: readonly string[],
): Record<GrupoDasPosicoes, number> {
  const marcados = new Set(
    selecionadosEfetivosDaMontagem(montagem, selecionados),
  );
  const contagem = {} as Record<GrupoDasPosicoes, number>;
  for (const grupo of montagem.grupos) {
    contagem[grupo.grupo] = grupo.candidatos.filter((candidato) =>
      marcados.has(candidato.id),
    ).length;
  }
  return contagem;
}

export function totalDeVagas(montagem: MontagemDeConvocacao): number {
  return montagem.grupos.reduce((total, grupo) => total + grupo.vagas, 0);
}

// Corpo de POST /api/admin/etapas/{id}/publicacao. A lista vazia é um
// corpo válido (`convocados: []`): o contrato da API não impõe cota
// mínima, só a revisão vigente e as vagas de cada grupo.
export type ConvocadoParaPublicacao = {
  atleta_id: string;
  grupo: GrupoDasPosicoes;
};

// Selecionado confirmado com o nome exibido, para a revisão da montagem:
// o envio usa só atleta_id e grupo, exatamente como a API espera.
export type SelecionadoConfirmadoDaPublicacao =
  ConvocadoParaPublicacao & { nome: string };

/**
 * Selecionados efetivos como payload de publicação, na ordem dos grupos
 * e dos candidatos da montagem. O grupo é o devolvido pela API para cada
 * candidato, nunca recalculado das posições da ficha.
 */
export function montarSelecionadosDaPublicacao(
  montagem: MontagemDeConvocacao,
  selecionados: readonly string[],
): SelecionadoConfirmadoDaPublicacao[] {
  const marcados = new Set(
    selecionadosEfetivosDaMontagem(montagem, selecionados),
  );
  const confirmados: SelecionadoConfirmadoDaPublicacao[] = [];
  for (const grupo of montagem.grupos) {
    for (const candidato of grupo.candidatos) {
      if (marcados.has(candidato.id)) {
        confirmados.push({
          atleta_id: candidato.id,
          nome: candidato.nome,
          grupo: candidato.grupo,
        });
      }
    }
  }
  return confirmados;
}

export function payloadDePublicacao(
  selecionados: readonly SelecionadoConfirmadoDaPublicacao[],
): ConvocadoParaPublicacao[] {
  return selecionados.map((selecionado) => ({
    atleta_id: selecionado.atleta_id,
    grupo: selecionado.grupo,
  }));
}

/**
 * Mesma seleção enviada e exibida, sem depender da ordem de leitura: a
 * releitura pode reordenar candidatos, e só a entrada ou saída de um
 * convocado (ou a troca do seu grupo) exige nova confirmação.
 */
export function mesmaSelecaoDePublicacao(
  primeira: readonly ConvocadoParaPublicacao[],
  segunda: readonly ConvocadoParaPublicacao[],
): boolean {
  if (primeira.length !== segunda.length) {
    return false;
  }
  const chave = (item: ConvocadoParaPublicacao) =>
    `${item.atleta_id} ${item.grupo}`;
  const chavesPrimeira = primeira.map(chave).sort();
  const chavesSegunda = segunda.map(chave).sort();
  return chavesPrimeira.every(
    (chaveItem, indice) => chaveItem === chavesSegunda[indice],
  );
}

export type ConvocadoPublicado = {
  id: string;
  nome: string;
  grupo: GrupoDasPosicoes;
};

// Resultado de uma publicação aceita, com a categoria e a etapa que a
// originaram, para a página reconciliar a lista sem apresentar a
// resposta em outro recorte.
export type ResultadoDaPublicacao = {
  categoria: string;
  etapa: EtapaDoAdmin;
  convocados: ConvocadoPublicado[];
};

/**
 * Resposta de POST .../publicacao: a etapa publicada e a lista oficial
 * gravada. Valor fora do contrato vira ContratoInvalido; como a gravação
 * pode ter acontecido, a tela trata a leitura impossível como resultado
 * incerto e manda consultar o estado atual, nunca como falha segura.
 */
export function lerListaPublicada(valor: unknown): {
  etapa: EtapaDoAdmin;
  convocados: ConvocadoPublicado[];
} {
  if (!ehRegistro(valor) || !Array.isArray(valor.convocados)) {
    throw new ContratoInvalido();
  }
  const etapa = lerEtapa(valor.etapa);
  if (typeof valor.convocado !== 'boolean') {
    throw new ContratoInvalido();
  }
  const vistos = new Set<string>();
  const convocados = valor.convocados.map((item) => {
    if (!ehRegistro(item)) {
      throw new ContratoInvalido();
    }
    const id =
      typeof item.id === 'string' && FORMATO_DO_ID.test(item.id)
        ? item.id
        : null;
    const nome = textoNaoVazio(item.nome);
    const grupo = grupoDasPosicoes(item.grupo);
    if (id === null || nome === null || grupo === null || vistos.has(id)) {
      throw new ContratoInvalido();
    }
    vistos.add(id);
    return { id, nome, grupo };
  });
  return { etapa, convocados };
}
