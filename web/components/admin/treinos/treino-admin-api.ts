// Contrato HTTP de B03 (D1/D2). A lista da categoria chega em { treinos: [] }
// com o DTO completo da sessão; o detalhe devolve a sessão, o prazo de resposta,
// os totais e as três listas nominais do acompanhamento administrativo. A tela
// nunca completa campo ausente com dado de exemplo: valor fora do contrato vira
// erro de leitura e a tela oferece nova tentativa. As escritas usam data e hora
// civis de São Paulo, como o formulário coleta.

export const MOTIVOS_DA_AUSENCIA = [
  { valor: 'trabalho', rotulo: 'Trabalho' },
  { valor: 'estudos', rotulo: 'Estudos' },
  { valor: 'saude', rotulo: 'Saúde' },
  { valor: 'viagem', rotulo: 'Viagem' },
  { valor: 'lesao', rotulo: 'Lesão' },
  { valor: 'outro', rotulo: 'Outro' },
] as const;

export type MotivoDaAusencia = (typeof MOTIVOS_DA_AUSENCIA)[number]['valor'];

export type SessaoDeTreino = {
  id: string;
  categoria: string;
  titulo: string;
  inicio: string;
  fim: string | null;
  local: string;
  observacoes: string | null;
  revisao: number;
};

export type TotaisDoTreino = {
  going: number;
  absent: number;
  pending: number;
  total: number;
};

export type ConfirmadoNoTreino = {
  id: string;
  nome: string;
  posicao: string | null;
};

export type AusenteDoTreino = {
  id: string;
  nome: string;
  motivo: MotivoDaAusencia | null;
  observacao: string | null;
};

export type PendenteDoTreino = {
  id: string;
  nome: string;
};

export type DetalheDoTreino = {
  sessao: SessaoDeTreino;
  prazoResposta: string;
  respostaAberta: boolean;
  totais: TotaisDoTreino;
  confirmados: ConfirmadoNoTreino[];
  ausentes: AusenteDoTreino[];
  pendentes: PendenteDoTreino[];
};

// Escrita de criação/edição em data e hora civis. `repetir_ate` é a data final
// inclusiva da série semanal; `revisao` existe só na edição.
export type PedidoDeEscrita = {
  categoria: string;
  titulo: string;
  data: string;
  hora_inicio: string;
  hora_fim?: string;
  local: string;
  observacoes?: string;
  repetir_ate?: string;
  revisao?: number;
};

export class ContratoInvalido extends Error {
  constructor() {
    super('resposta fora do contrato de treinos');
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

// Identificador opaco e estável da ficha. O contrato do projeto usa UUID em
// toda identificação exposta; qualquer outra forma é resposta inválida, porque
// a tela reconcilia os itens pelo id, nunca pelo nome.
const FORMATO_DA_FICHA =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function identificadorDaFicha(valor: unknown): string | null {
  return typeof valor === 'string' && FORMATO_DA_FICHA.test(valor)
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

function motivoValido(valor: unknown): MotivoDaAusencia | null {
  if (typeof valor !== 'string') {
    return null;
  }
  return MOTIVOS_DA_AUSENCIA.some((motivo) => motivo.valor === valor)
    ? (valor as MotivoDaAusencia)
    : null;
}

export function rotuloDoMotivo(motivo: MotivoDaAusencia | null): string {
  if (motivo === null) {
    return 'Ausente';
  }
  return (
    MOTIVOS_DA_AUSENCIA.find((item) => item.valor === motivo)?.rotulo ??
    'Outro'
  );
}

function lerSessao(valor: unknown): SessaoDeTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const id = texto(valor.id);
  const categoria = texto(valor.categoria);
  const titulo = texto(valor.titulo);
  const inicio = instanteRfc3339(valor.inicio);
  const local = texto(valor.local);
  const revisao = inteiroNaoNegativo(valor.revisao);

  let fim: string | null = null;
  if (valor.fim !== null && valor.fim !== undefined) {
    fim = instanteRfc3339(valor.fim);
    if (fim === null) {
      throw new ContratoInvalido();
    }
  }

  if (
    id === null ||
    categoria === null ||
    titulo === null ||
    inicio === null ||
    local === null ||
    revisao === null
  ) {
    throw new ContratoInvalido();
  }

  return {
    id,
    categoria,
    titulo,
    inicio,
    fim,
    local,
    observacoes: textoOpcional(valor.observacoes),
    revisao,
  };
}

function lerTotais(valor: unknown): TotaisDoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const going = inteiroNaoNegativo(valor.going);
  const absent = inteiroNaoNegativo(valor.absent);
  const pending = inteiroNaoNegativo(valor.pending);
  const total = inteiroNaoNegativo(valor.total);

  if (going === null || absent === null || pending === null || total === null) {
    throw new ContratoInvalido();
  }

  // O elenco ativo é o denominador comum dos três estados; fora disso a
  // distribuição estaria inconsistente e a tela não desenha números falsos.
  if (going + absent + pending !== total) {
    throw new ContratoInvalido();
  }

  return { going, absent, pending, total };
}

function lerConfirmado(valor: unknown): ConfirmadoNoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const id = identificadorDaFicha(valor.id);
  const nome = texto(valor.nome) ?? texto(valor.name);
  if (id === null || nome === null) {
    throw new ContratoInvalido();
  }

  return {
    id,
    nome,
    posicao: texto(valor.posicao) ?? texto(valor.position),
  };
}

function lerAusente(valor: unknown): AusenteDoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const id = identificadorDaFicha(valor.id);
  const nome = texto(valor.nome) ?? texto(valor.name);
  if (id === null || nome === null) {
    throw new ContratoInvalido();
  }

  return {
    id,
    nome,
    motivo:
      motivoValido(valor.motivo) ??
      motivoValido(valor.motivo_ausencia) ??
      motivoValido(valor.reason),
    observacao:
      textoOpcional(valor.observacao) ?? textoOpcional(valor.observation),
  };
}

function lerPendente(valor: unknown): PendenteDoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const id = identificadorDaFicha(valor.id);
  const nome = texto(valor.nome) ?? texto(valor.name);
  if (id === null || nome === null) {
    throw new ContratoInvalido();
  }

  return { id, nome };
}

function lerLista<T>(valor: unknown, leitor: (item: unknown) => T): T[] {
  if (!Array.isArray(valor)) {
    throw new ContratoInvalido();
  }
  return valor.map(leitor);
}

export function ordenarSessoes(
  sessoes: readonly SessaoDeTreino[],
): SessaoDeTreino[] {
  return [...sessoes].sort((a, b) => {
    const porInicio = Date.parse(a.inicio) - Date.parse(b.inicio);
    return porInicio !== 0 ? porInicio : a.id.localeCompare(b.id);
  });
}

/** Lista de B03: { treinos: [DTO da sessão] }. */
export function lerListaDeTreinos(valor: unknown): SessaoDeTreino[] {
  if (!ehRegistro(valor) || !Array.isArray(valor.treinos)) {
    throw new ContratoInvalido();
  }
  return ordenarSessoes(valor.treinos.map(lerSessao));
}

/** Resposta de criação aceita pelo contrato: { treinos: [] }. */
export function lerTreinosCriados(valor: unknown): SessaoDeTreino[] {
  return lerListaDeTreinos(valor);
}

/**
 * Resposta da edição ainda não fixada no contrato compartilhado. Aceitamos a
 * sessão direta ou envelopada em { treino }, { sessao } ou { treinos: [..] };
 * forma irreconhecível devolve null e a tela relê a lista autoritativa.
 */
export function lerSessaoAtualizada(valor: unknown): SessaoDeTreino | null {
  try {
    if (ehRegistro(valor)) {
      if (Array.isArray(valor.treinos)) {
        const primeiro = valor.treinos[0];
        return primeiro === undefined ? null : lerSessao(primeiro);
      }
      if (ehRegistro(valor.treino)) {
        return lerSessao(valor.treino);
      }
      if (ehRegistro(valor.sessao)) {
        return lerSessao(valor.sessao);
      }
      if (typeof valor.id === 'string') {
        return lerSessao(valor);
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function lerDetalheDoTreino(valor: unknown): DetalheDoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  // D2 descreve o detalhe como "a sessão" mais os campos de acompanhamento.
  // O envelope também é aceito para a integração com a API não quebrar a tela.
  const sessaoBruta = ehRegistro(valor.sessao)
    ? valor.sessao
    : ehRegistro(valor.treino)
      ? valor.treino
      : valor;

  const prazoResposta = instanteRfc3339(valor.prazo_resposta);
  if (prazoResposta === null || typeof valor.resposta_aberta !== 'boolean') {
    throw new ContratoInvalido();
  }

  return {
    sessao: lerSessao(sessaoBruta),
    prazoResposta,
    respostaAberta: valor.resposta_aberta,
    totais: lerTotais(valor.totais),
    confirmados: lerLista(valor.confirmados, lerConfirmado),
    ausentes: lerLista(valor.ausentes, lerAusente),
    pendentes: lerLista(valor.pendentes, lerPendente),
  };
}

/**
 * Treino inicial da categoria: o primeiro cujo início ainda não passou; se a
 * lista já terminou, o último. A escolha não usa dados fictícios e mantém a
 * mesma ordenação por início e ID usada na lista.
 */
export function escolherTreinoPadrao(
  treinos: readonly SessaoDeTreino[],
  agora: Date,
): SessaoDeTreino | null {
  if (treinos.length === 0) {
    return null;
  }
  const limite = agora.getTime();
  const proximo = treinos.find((treino) => {
    const fim = treino.fim === null ? treino.inicio : treino.fim;
    return Date.parse(fim) >= limite;
  });
  return proximo ?? treinos[treinos.length - 1] ?? null;
}

/** Cópia imutável com as sessões recebidas substituídas/adicionadas por ID. */
export function mesclarSessoes(
  atuais: readonly SessaoDeTreino[],
  recebidas: readonly SessaoDeTreino[],
): SessaoDeTreino[] {
  const porId = new Map(atuais.map((sessao) => [sessao.id, sessao]));
  for (const sessao of recebidas) {
    porId.set(sessao.id, sessao);
  }
  return ordenarSessoes(Array.from(porId.values()));
}
