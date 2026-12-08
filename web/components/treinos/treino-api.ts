// Contrato HTTP de A13/A14 (D2). O próximo treino é devolvido direto pela API
// ou como null; listas chegam em { treinos: [] }; o detalhe traz a sessão, o
// prazo, a distribuição e a resposta do próprio atleta. A tela nunca completa
// campos ausentes com dados de exemplo: valor fora do contrato vira erro de
// leitura e a tela oferece nova tentativa.

export const ESTADOS_DA_RESPOSTA = ['pending', 'going', 'absent'] as const;

export type EstadoDaResposta = (typeof ESTADOS_DA_RESPOSTA)[number];

export const MOTIVOS_DA_AUSENCIA = [
  { valor: 'trabalho', rotulo: 'Trabalho' },
  { valor: 'estudos', rotulo: 'Estudos' },
  { valor: 'saude', rotulo: 'Saúde' },
  { valor: 'viagem', rotulo: 'Viagem' },
  { valor: 'lesao', rotulo: 'Lesão' },
  { valor: 'outro', rotulo: 'Outro' },
] as const;

export type MotivoDaAusencia = (typeof MOTIVOS_DA_AUSENCIA)[number]['valor'];

export type ProximoTreino = {
  id: string;
  inicio: string;
  fim: string | null;
  local: string;
  resposta: EstadoDaResposta;
};

export type TreinoDaSemana = {
  id: string;
  inicio: string;
  fim: string | null;
};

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

export type RespostaDoTreino = {
  estado: EstadoDaResposta;
  revisao: number;
  motivo: MotivoDaAusencia | null;
  observacao: string | null;
};

export type TotaisDoTreino = {
  going: number;
  absent: number;
  pending: number;
  total: number;
};

export type ConfirmadoNoTreino = {
  nome: string;
  posicao: string | null;
};

export type DetalheDoTreino = {
  sessao: SessaoDeTreino;
  prazoResposta: string;
  respostaAberta: boolean;
  totais: TotaisDoTreino;
  confirmados: ConfirmadoNoTreino[];
  resposta: RespostaDoTreino;
};

export type PedidoDeResposta = {
  estado: EstadoDaResposta;
  revisao: number;
  motivo?: MotivoDaAusencia;
  observacao?: string;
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

export function rotuloDoMotivo(motivo: MotivoDaAusencia): string {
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

function lerResposta(valor: unknown): RespostaDoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const estado = valor.estado;
  if (
    estado !== 'pending' &&
    estado !== 'going' &&
    estado !== 'absent'
  ) {
    throw new ContratoInvalido();
  }

  const revisao = inteiroNaoNegativo(valor.revisao);
  if (revisao === null) {
    throw new ContratoInvalido();
  }

  // A API só mantém justificativa em absent; ao voltar para going ou pending o
  // cliente reflete o mesmo recorte, sem guardar texto de uma resposta antiga.
  if (estado !== 'absent') {
    return { estado, revisao, motivo: null, observacao: null };
  }

  let motivo: MotivoDaAusencia | null = null;
  if (valor.motivo !== null && valor.motivo !== undefined) {
    motivo = motivoValido(valor.motivo);
    if (motivo === null) {
      throw new ContratoInvalido();
    }
  }

  const observacao = textoOpcional(valor.observacao);

  return { estado, revisao, motivo, observacao };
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

  // A distribuição usa o elenco ativo como denominador; os três estados
  // precisam fechar com o total. Fora disso a leitura é inconsistente e a tela
  // não desenha proporções inventadas.
  if (going + absent + pending !== total) {
    throw new ContratoInvalido();
  }

  return { going, absent, pending, total };
}

function lerConfirmado(valor: unknown): ConfirmadoNoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const nome = texto(valor.nome) ?? texto(valor.name);
  if (nome === null) {
    throw new ContratoInvalido();
  }

  const posicao = texto(valor.posicao) ?? texto(valor.position);

  return { nome, posicao };
}

export function lerProximoTreino(valor: unknown): ProximoTreino | null {
  if (valor === null) {
    return null;
  }
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  const id = texto(valor.id);
  const inicio = instanteRfc3339(valor.inicio);
  const local = texto(valor.local);
  const resposta = valor.resposta;

  let fim: string | null = null;
  if (valor.fim !== null && valor.fim !== undefined) {
    fim = instanteRfc3339(valor.fim);
    if (fim === null) {
      throw new ContratoInvalido();
    }
  }

  if (
    id === null ||
    inicio === null ||
    local === null ||
    (resposta !== 'pending' && resposta !== 'going' && resposta !== 'absent')
  ) {
    throw new ContratoInvalido();
  }

  return { id, inicio, fim, local, resposta };
}

export function lerListaDeTreinos(valor: unknown): TreinoDaSemana[] {
  if (!ehRegistro(valor) || !Array.isArray(valor.treinos)) {
    throw new ContratoInvalido();
  }

  const treinos = valor.treinos.map((item) => {
    if (!ehRegistro(item)) {
      throw new ContratoInvalido();
    }
    const id = texto(item.id);
    const inicio = instanteRfc3339(item.inicio);
    let fim: string | null = null;
    if (item.fim !== null && item.fim !== undefined) {
      fim = instanteRfc3339(item.fim);
      if (fim === null) {
        throw new ContratoInvalido();
      }
    }
    if (id === null || inicio === null) {
      throw new ContratoInvalido();
    }
    return { id, inicio, fim };
  });

  return treinos.sort((a, b) => {
    const porInicio = Date.parse(a.inicio) - Date.parse(b.inicio);
    return porInicio !== 0 ? porInicio : a.id.localeCompare(b.id);
  });
}

export function lerDetalheDoTreino(valor: unknown): DetalheDoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  // O DTO é a sessão; aceitamos também o envelope `sessao` (forma documentada)
  // ou `treino`, para a leitura continuar válida durante a integração.
  const sessaoBruta = ehRegistro(valor.sessao)
    ? valor.sessao
    : ehRegistro(valor.treino)
      ? valor.treino
      : valor;

  const prazoResposta = instanteRfc3339(valor.prazo_resposta);
  if (prazoResposta === null || typeof valor.resposta_aberta !== 'boolean') {
    throw new ContratoInvalido();
  }

  if (!Array.isArray(valor.confirmados)) {
    throw new ContratoInvalido();
  }

  return {
    sessao: lerSessao(sessaoBruta),
    prazoResposta,
    respostaAberta: valor.resposta_aberta,
    totais: lerTotais(valor.totais),
    confirmados: valor.confirmados.map(lerConfirmado),
    resposta: lerResposta(valor.resposta),
  };
}

export function lerRespostaDoTreino(valor: unknown): RespostaDoTreino {
  if (!ehRegistro(valor)) {
    throw new ContratoInvalido();
  }

  // A mutação devolve a resposta atualizada; a forma envelopada é aceita para
  // que a mesma leitura sirva ao corpo direto documentado.
  const bruta = ehRegistro(valor.resposta) ? valor.resposta : valor;
  return lerResposta(bruta);
}

/**
 * Escolha de A13 dentro da semana: o próximo treino ainda não iniciado ou, se
 * a semana já passou, o último. Sem sessões, devolve null sem inventar nada.
 */
export function escolherTreinoDaSemana(
  treinos: TreinoDaSemana[],
  agora: Date,
): TreinoDaSemana | null {
  if (treinos.length === 0) {
    return null;
  }
  const ordenados = [...treinos].sort((a, b) => {
    const porInicio = Date.parse(a.inicio) - Date.parse(b.inicio);
    return porInicio !== 0 ? porInicio : a.id.localeCompare(b.id);
  });
  const limite = agora.getTime();
  const proximo = ordenados.find(
    (treino) => Date.parse(treino.inicio) >= limite,
  );
  return proximo ?? ordenados[ordenados.length - 1];
}
