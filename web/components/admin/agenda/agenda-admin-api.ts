// Contrato HTTP da gestão de eventos de B08. A listagem e a publicação
// chegam em { eventos: [...] }; o detalhe, a edição e o cancelamento
// devolvem o objeto da ocorrência. Categoria "all" é a audiência geral
// explícita; qualquer outro valor é o slug do catálogo publicado. A tela
// nunca completa campo ausente com dado de exemplo: valor fora do contrato
// vira erro de leitura e a tela oferece nova tentativa.

export const TIPOS_DO_EVENTO = [
  { valor: 'game', rotulo: 'Jogo' },
  { valor: 'friendly', rotulo: 'Amistoso' },
  { valor: 'tryout', rotulo: 'Seletiva' },
  { valor: 'social', rotulo: 'Confraternização' },
] as const;

export type TipoDoEvento = (typeof TIPOS_DO_EVENTO)[number]['valor'];

export const AUDIENCIA_GERAL = 'all';

export type EventoDoAdmin = {
  id: string;
  /** Slug do catálogo ou "all" para a audiência geral. */
  categoriaId: string;
  tipo: TipoDoEvento;
  titulo: string;
  inicio: string;
  local: string;
  descricao: string | null;
  revisao: number;
  canceladoEm: string | null;
};

// Corpo fechado do POST de B08: data e hora civis de São Paulo, como o
// formulário coleta; `descricao` e `repetir_ate` são opcionais.
export type PedidoDeCriacaoDeEvento = {
  category_id: string;
  tipo: TipoDoEvento;
  titulo: string;
  data: string;
  hora: string;
  local: string;
  descricao?: string;
  repetir_ate?: string;
};

// Corpo fechado do PATCH de uma ocorrência: só os campos editáveis e a
// revisão exibida no formulário — sem category_id e sem repetir_ate. A
// audiência da ocorrência é preservada pela API.
export type PedidoDeEdicaoDeEvento = {
  tipo: TipoDoEvento;
  titulo: string;
  data: string;
  hora: string;
  local: string;
  descricao: string;
  revisao: number;
};

// Resultado de uma mutação aceita, para a página reconciliar a lista sem
// apresentar a resposta em outro recorte.
export type ResultadoDaMutacaoDeEvento =
  | { tipo: 'criado'; audiencia: string; eventos: EventoDoAdmin[] }
  | { tipo: 'editado'; evento: EventoDoAdmin }
  | { tipo: 'cancelado'; evento: EventoDoAdmin };

export class ContratoInvalido extends Error {
  constructor() {
    super('resposta fora do contrato da agenda');
    this.name = 'ContratoInvalido';
  }
}

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

function textoOpcional(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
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

function tipoValido(valor: unknown): TipoDoEvento | null {
  if (typeof valor !== 'string') {
    return null;
  }
  return TIPOS_DO_EVENTO.some((tipo) => tipo.valor === valor)
    ? (valor as TipoDoEvento)
    : null;
}

export function rotuloDoTipo(tipo: TipoDoEvento): string {
  return TIPOS_DO_EVENTO.find((item) => item.valor === tipo)?.rotulo ?? tipo;
}

export function lerEvento(valor: unknown): EventoDoAdmin {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const id = texto(valor.id);
  const categoriaId = texto(valor.category_id);
  const tipo = tipoValido(valor.tipo);
  const titulo = texto(valor.titulo);
  const inicio = instanteRfc3339(valor.inicio);
  const local = texto(valor.local);
  const revisao = inteiroNaoNegativo(valor.revisao);

  let canceladoEm: string | null = null;
  if (valor.cancelado_em !== null && valor.cancelado_em !== undefined) {
    canceladoEm = instanteRfc3339(valor.cancelado_em);
    if (canceladoEm === null) {
      throw new ContratoInvalido();
    }
  }

  if (
    id === null ||
    categoriaId === null ||
    tipo === null ||
    titulo === null ||
    inicio === null ||
    local === null ||
    revisao === null
  ) {
    throw new ContratoInvalido();
  }

  return {
    id,
    categoriaId,
    tipo,
    titulo,
    inicio,
    local,
    descricao: textoOpcional(valor.descricao),
    revisao,
    canceladoEm,
  };
}

/** Lista de B08: { eventos: [DTO da ocorrência] }. */
export function lerListaDeEventos(valor: unknown): EventoDoAdmin[] {
  if (!ehRegistro(valor) || !Array.isArray(valor.eventos)) {
    throw new ContratoInvalido();
  }
  return valor.eventos.map(lerEvento);
}

/** Resposta da publicação (201 nova, 200 no reenvio idempotente). */
export function lerEventosCriados(valor: unknown): EventoDoAdmin[] {
  return lerListaDeEventos(valor);
}

// Corpo de erro da API: { error: { code, message } }. Os campos ausentes ou
// malformados viram null e nunca sustentam uma decisão.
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
 * do serviço) significam perda de acesso; os demais 403 são um retorno
 * acionável sobre o pedido, não um bloqueio da tela.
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

/** Ordem da lista da API: início e, no empate, ID. */
export function ordenarEventos(
  eventos: readonly EventoDoAdmin[],
): EventoDoAdmin[] {
  return [...eventos].sort((a, b) => {
    const porInicio = Date.parse(a.inicio) - Date.parse(b.inicio);
    return porInicio !== 0 ? porInicio : a.id.localeCompare(b.id);
  });
}

/** Cópia imutável com as ocorrências recebidas substituídas/adicionadas por ID. */
export function mesclarEventos(
  atuais: readonly EventoDoAdmin[],
  recebidas: readonly EventoDoAdmin[],
): EventoDoAdmin[] {
  const porId = new Map(atuais.map((evento) => [evento.id, evento]));
  for (const evento of recebidas) {
    porId.set(evento.id, evento);
  }
  return ordenarEventos(Array.from(porId.values()));
}
