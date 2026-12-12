// Contrato HTTP de B04 (decisão 4 do design da Change 5): a lista da
// categoria chega em { etapas: [] }, incluídas as canceladas, e o detalhe
// pelo ID devolve a mesma etapa. A tela nunca completa campo ausente com dado
// de exemplo: valor fora do contrato vira erro de leitura e a tela oferece
// nova tentativa. A escrita (criação, edição e cancelamento) reutiliza este
// DTO: o POST abre a disponibilidade sem revisão, o PATCH envia o corpo
// completo com a revisão capturada ao abrir o formulário e o cancelamento
// envia só a revisão vigente, preservando o registro cancelado.

export const GRUPOS_DAS_POSICOES = [
  { valor: 'setter', rotulo: 'Levantadores' },
  { valor: 'outside_hitter', rotulo: 'Ponteiros' },
  { valor: 'middle_blocker', rotulo: 'Centrais' },
  { valor: 'opposite', rotulo: 'Opostos' },
  { valor: 'libero', rotulo: 'Líberos' },
  { valor: 'unassigned', rotulo: 'Sem posição' },
] as const;

export type GrupoDasPosicoes =
  (typeof GRUPOS_DAS_POSICOES)[number]['valor'];

// Estados persistidos pela API (CHECK da migração de ligas).
export type EstadoPersistidoDaEtapa =
  | 'open_availability'
  | 'closed_waiting_list'
  | 'published'
  | 'cancelled';

// Situação efetiva apresentada ao admin. `aberta` exige prazo futuro: no
// instante do prazo a disponibilidade já encerrou, mesmo com o job atrasado.
export type EstadoEfetivoDaEtapa =
  | 'aberta'
  | 'aguardando_lista'
  | 'publicada'
  | 'cancelada';

export type EtapaDoAdmin = {
  id: string;
  categoria: string;
  liga: string;
  titulo: string;
  inicio: string;
  local: string;
  prazoDisponibilidade: string;
  previsaoPublicacao: string;
  estado: EstadoPersistidoDaEtapa;
  revisao: number;
  vagas: Record<GrupoDasPosicoes, number>;
};

// Corpo fechado de POST/PATCH em /api/admin/etapas. Os instantes são
// RFC3339; `revisao` só acompanha a edição.
export type PedidoDeEscritaDeEtapa = {
  categoria: string;
  liga: string;
  titulo: string;
  inicio: string;
  local: string;
  prazo_disponibilidade: string;
  previsao_publicacao: string;
  vagas: Record<GrupoDasPosicoes, number>;
  revisao?: number;
};

// Resultado de uma mutação aceita, sempre com a categoria e a etapa que a
// originaram, para a página reconciliar lista, detalhe e seleção sem
// apresentar a resposta em outro recorte.
export type ResultadoDaMutacaoDeEtapa = {
  tipo: 'criada' | 'editada' | 'cancelada';
  categoria: string;
  etapa: EtapaDoAdmin;
};

// Corpo de erro da API: { error: { code, message } } (erros.go). Os campos
// ausentes ou malformados viram null e nunca sustentam uma decisão.
export type RespostaDeErro = {
  codigo: string | null;
  mensagem: string | null;
};

export async function lerRespostaDeErro(
  resposta: Response,
): Promise<RespostaDeErro> {
  const dados = (await resposta.json().catch(() => null)) as unknown;
  if (!ehRegistro(dados) || !ehRegistro(dados.error)) {
    return { codigo: null, mensagem: null };
  }
  return {
    codigo: texto(dados.error.code),
    mensagem: texto(dados.error.message),
  };
}

/**
 * 401 sempre encerra a sessão. No 403, só as mensagens de papel negado
 * ("acesso restrito à administração" do guarda e "operação não permitida"
 * do serviço) significam perda de acesso: o 403 de alteração não permitida
 * neste estado é um retorno acionável sobre a etapa, não um bloqueio.
 */
export function ehRespostaDePerdaDeAcesso(
  status: number,
  erro: RespostaDeErro,
): boolean {
  if (status === 401) {
    return true;
  }
  if (status !== 403) {
    return false;
  }
  return (
    erro.mensagem === 'operação não permitida' ||
    erro.mensagem === 'acesso restrito à administração'
  );
}

export class ContratoInvalido extends Error {
  constructor() {
    super('resposta fora do contrato de etapas');
    this.name = 'ContratoInvalido';
  }
}

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

// Identificador opaco e estável da etapa, como nos demais contratos do
// projeto: qualquer outra forma é resposta inválida, porque a tela reconcilia
// os itens pelo id, nunca pelo título.
const FORMATO_DO_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function identificadorDaEtapa(valor: unknown): string | null {
  return typeof valor === 'string' && FORMATO_DO_ID.test(valor)
    ? valor
    : null;
}

function instanteRfc3339(valor: unknown): string | null {
  if (typeof valor !== 'string' || valor === '') {
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(valor)) {
    return null;
  }
  return Number.isNaN(Date.parse(valor)) ? null : valor;
}

function inteiroNaoNegativo(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isInteger(valor) && valor >= 0
    ? valor
    : null;
}

const ESTADOS_PERSISTIDOS: readonly EstadoPersistidoDaEtapa[] = [
  'open_availability',
  'closed_waiting_list',
  'published',
  'cancelled',
];

function estadoPersistido(valor: unknown): EstadoPersistidoDaEtapa | null {
  if (typeof valor !== 'string') {
    return null;
  }
  return (ESTADOS_PERSISTIDOS as readonly string[]).includes(valor)
    ? (valor as EstadoPersistidoDaEtapa)
    : null;
}

// Cada etapa define as vagas dos seis grupos (decisão 1); grupo ausente ou
// negativo é resposta fora do contrato, não vaga zero inventada.
function lerVagas(valor: unknown): Record<GrupoDasPosicoes, number> {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const vagas = {} as Record<GrupoDasPosicoes, number>;
  for (const grupo of GRUPOS_DAS_POSICOES) {
    const quantidade = inteiroNaoNegativo(valor[grupo.valor]);
    if (quantidade === null) {
      throw new ContratoInvalido();
    }
    vagas[grupo.valor] = quantidade;
  }
  return vagas;
}

export function lerEtapa(valor: unknown): EtapaDoAdmin {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const id = identificadorDaEtapa(valor.id);
  const categoria = texto(valor.categoria);
  const liga = texto(valor.liga);
  const titulo = texto(valor.titulo);
  const inicio = instanteRfc3339(valor.inicio);
  const local = texto(valor.local);
  const prazoDisponibilidade = instanteRfc3339(valor.prazo_disponibilidade);
  const previsaoPublicacao = instanteRfc3339(valor.previsao_publicacao);
  const estado = estadoPersistido(valor.estado);
  const revisao = inteiroNaoNegativo(valor.revisao);

  if (
    id === null ||
    categoria === null ||
    liga === null ||
    titulo === null ||
    inicio === null ||
    local === null ||
    prazoDisponibilidade === null ||
    previsaoPublicacao === null ||
    estado === null ||
    revisao === null ||
    revisao === 0
  ) {
    throw new ContratoInvalido();
  }

  return {
    id,
    categoria,
    liga,
    titulo,
    inicio,
    local,
    prazoDisponibilidade,
    previsaoPublicacao,
    estado,
    revisao,
    vagas: lerVagas(valor.vagas),
  };
}

/** Lista de B04: { etapas: [DTO da etapa] }, na ordem devolvida pela API. */
export function lerListaDeEtapas(valor: unknown): EtapaDoAdmin[] {
  if (!ehRegistro(valor) || !Array.isArray(valor.etapas)) {
    throw new ContratoInvalido();
  }
  return valor.etapas.map(lerEtapa);
}

/**
 * Situação efetiva da etapa no instante informado. O estado persistido
 * `open_availability` com o prazo já atingido está aguardando a lista, como
 * a disponibilidade do atleta na API decide pelo relógio oficial.
 */
export function estadoEfetivoDaEtapa(
  etapa: EtapaDoAdmin,
  agora: Date,
): EstadoEfetivoDaEtapa {
  if (etapa.estado === 'cancelled') {
    return 'cancelada';
  }
  if (etapa.estado === 'published') {
    return 'publicada';
  }
  if (etapa.estado === 'closed_waiting_list') {
    return 'aguardando_lista';
  }

  const prazo = Date.parse(etapa.prazoDisponibilidade);
  return Number.isFinite(prazo) && agora.getTime() < prazo
    ? 'aberta'
    : 'aguardando_lista';
}

const ROTULOS_DO_ESTADO_EFETIVO: Record<EstadoEfetivoDaEtapa, string> = {
  aberta: 'Disponibilidade aberta',
  aguardando_lista: 'Aguardando lista',
  publicada: 'Lista publicada',
  cancelada: 'Cancelada',
};

export function rotuloDoEstadoEfetivo(estado: EstadoEfetivoDaEtapa): string {
  return ROTULOS_DO_ESTADO_EFETIVO[estado];
}

/**
 * Etapa inicial da categoria: a próxima não cancelada; se nenhuma está por
 * vir, a última não cancelada; se todas foram canceladas, a primeira. A
 * lista chega ordenada por início e ID da API e essa ordem é preservada.
 */
export function escolherEtapaPadrao(
  etapas: readonly EtapaDoAdmin[],
  agora: Date,
): EtapaDoAdmin | null {
  if (etapas.length === 0) {
    return null;
  }

  const limite = agora.getTime();
  const naoCanceladas = etapas.filter(
    (etapa) => etapa.estado !== 'cancelled',
  );
  const proxima = naoCanceladas.find(
    (etapa) => Date.parse(etapa.inicio) >= limite,
  );
  if (proxima !== undefined) {
    return proxima;
  }
  return naoCanceladas[naoCanceladas.length - 1] ?? etapas[0] ?? null;
}

/** Ordem da lista da API: início e, no empate, ID. */
export function ordenarEtapas(
  etapas: readonly EtapaDoAdmin[],
): EtapaDoAdmin[] {
  return [...etapas].sort((a, b) => {
    const porInicio = Date.parse(a.inicio) - Date.parse(b.inicio);
    return porInicio !== 0 ? porInicio : a.id.localeCompare(b.id);
  });
}

/** Cópia imutável com as etapas recebidas substituídas/adicionadas por ID. */
export function mesclarEtapas(
  atuais: readonly EtapaDoAdmin[],
  recebidas: readonly EtapaDoAdmin[],
): EtapaDoAdmin[] {
  const porId = new Map(atuais.map((etapa) => [etapa.id, etapa]));
  for (const etapa of recebidas) {
    porId.set(etapa.id, etapa);
  }
  return ordenarEtapas(Array.from(porId.values()));
}
