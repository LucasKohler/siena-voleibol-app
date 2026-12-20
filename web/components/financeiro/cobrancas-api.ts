// Cliente web da composição de B07 (change financeiro-pix, D1; tarefa
// 3.1). Concentra os caminhos, os corpos e a leitura estrita das respostas
// da publicação de cobranças (POST /api/admin/cobrancas) e da lista de
// destinatários ativos da categoria (GET
// /api/admin/cobrancas/destinatarios?categoria=<id>) — o formulário só
// decide apresentação, validação local e feedback.
//
// O corpo da criação é fechado: categoria, titulo, valor_centavos inteiro
// e vencimento como data civil YYYY-MM-DD. O campo atleta_ids só existe na
// seleção manual; ausente, a API publica para todos os atletas ativos da
// categoria resolvidos no momento da criação, e uma lista presente —
// vazia inclusive — nunca significa categoria inteira. A categoria do
// corpo é só o alvo pedido: a API revalida sessão, papel e escopo
// financeiro do admin na transação do lote, então nenhum valor daqui
// concede acesso.
//
// Os erros chegam no envelope único da API ({error:{code,message}}); o
// código do 422 (invalid_category, invalid_data,
// no_eligible_recipients) fica disponível para o feedback distinguir
// categoria fora do catálogo, seleção inelegível e categoria sem
// destinatários, sem reler o envelope no componente.

export type AtletaDestinatario = {
  id: string;
  nome: string;
};

export type CobrancaCriada = {
  id: string;
  categoria: string;
  titulo: string;
  valorCentavos: number;
  vencimento: string;
  atletaId: string;
  estado: string;
};

// Escrita de B07 já validada pelo formulário. atletaIds ausente publica
// para a categoria inteira; presente, lista os destinatários escolhidos.
export type EscritaDaCobranca = {
  categoria: string;
  titulo: string;
  valorCentavos: number;
  vencimento: string;
  atletaIds?: readonly string[];
};

// Erro de uma chamada de B07 já traduzido pelo status HTTP e pelo código
// do envelope: o formulário distingue 401 (sessão), 403 (escopo/papel) e
// os 422 do lote sem reler a resposta.
export class ErroDaCobranca extends Error {
  readonly status: number;
  readonly codigo: string | null;

  constructor(
    status: number,
    codigo: string | null = null,
    mensagem = 'operação não concluída',
  ) {
    super(mensagem);
    this.name = 'ErroDaCobranca';
    this.status = status;
    this.codigo = codigo;
  }
}

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

function inteiroNaoNegativo(valor: unknown): number | null {
  return typeof valor === 'number' &&
    Number.isInteger(valor) &&
    valor >= 0
    ? valor
    : null;
}

// Lê o código do envelope único de erro, quando a resposta o traz; corpo
// fora do envelope apenas deixa o código nulo, nunca inventa um código.
function lerCodigoDoErro(valor: unknown): string | null {
  if (!ehRegistro(valor) || !ehRegistro(valor.error)) {
    return null;
  }
  return textoNaoVazio(valor.error.code);
}

// Lê um destinatário da lista de B07 no contrato exato {id, nome}.
export function lerAtletaDestinatario(
  valor: unknown,
): AtletaDestinatario | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const id = textoNaoVazio(valor.id);
  const nome = textoNaoVazio(valor.nome);
  if (id === null || nome === null) {
    return null;
  }
  return { id, nome };
}

// Resumo mensal opcional da listagem administrativa por categoria
// (GET /api/admin/financeiro/cobrancas?categoria=<id>). Os valores em
// centavos aceitam o inteiro JSON da API (e o texto decimal do mesmo
// contrato de valores exatos); a quantidade é inteira não negativa.
// Qualquer campo fora do contrato invalida o bloco inteiro, e o B06
// degrada sem resumo em vez de inventar indicadores.
export type ResumoMensalDoAdmin = {
  recebidoCentavos: number | bigint;
  emAbertoCentavos: number | bigint;
  pendentesRevisaoQuantidade: number;
};

function centavosDoResumo(valor: unknown): number | bigint | null {
  if (typeof valor === 'number') {
    return Number.isSafeInteger(valor) && valor >= 0 ? valor : null;
  }
  if (typeof valor === 'string' && /^\d+$/.test(valor)) {
    try {
      const inteiro = BigInt(valor);
      return inteiro <= BigInt('9223372036854775807') ? inteiro : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function lerResumoMensal(valor: unknown): ResumoMensalDoAdmin | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const recebido = centavosDoResumo(valor.recebido_centavos);
  const emAberto = centavosDoResumo(valor.em_aberto_centavos);
  const pendentes = inteiroNaoNegativo(valor.pendentes_revisao_quantidade);
  if (recebido === null || emAberto === null || pendentes === null) {
    return null;
  }
  return {
    recebidoCentavos: recebido,
    emAbertoCentavos: emAberto,
    pendentesRevisaoQuantidade: pendentes,
  };
}

// Busca o envelope administrativo da categoria selecionada e devolve só o
// resumo mensal. 404, erro de rede ou o campo ausente/nulo são degradação
// segura: o B06 continua com a fila e o PIX, sem alerta bloqueante.
export async function buscarResumoMensalDaCategoria(
  categoria: string,
): Promise<ResumoMensalDoAdmin | null> {
  try {
    const resposta = await fetch(
      `/api/admin/financeiro/cobrancas?categoria=${encodeURIComponent(categoria)}`,
      { cache: 'no-store', credentials: 'same-origin' },
    );
    if (!resposta.ok) {
      return null;
    }
    const dados = await lerCorpoDaResposta(resposta);
    if (!ehRegistro(dados)) {
      return null;
    }
    return lerResumoMensal(dados.resumo_mensal);
  } catch {
    return null;
  }
}

// Lê o envelope {"atletas": [...]} dos destinatários ativos da categoria.
// A lista vazia é válida (categoria sem atleta ativo); um item fora do
// contrato invalida a leitura inteira, nunca um atleta completado.
export function lerAtletasDestinatarios(
  valor: unknown,
): AtletaDestinatario[] | null {
  if (!ehRegistro(valor) || !Array.isArray(valor.atletas)) {
    return null;
  }
  const atletas: AtletaDestinatario[] = [];
  for (const item of valor.atletas) {
    const lido = lerAtletaDestinatario(item);
    if (lido === null) {
      return null;
    }
    atletas.push(lido);
  }
  return atletas;
}

// Lê uma cobrança criada no contrato exato de sete campos do lote.
export function lerCobrancaCriada(valor: unknown): CobrancaCriada | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const id = textoNaoVazio(valor.id);
  const categoria = textoNaoVazio(valor.categoria);
  const titulo = textoNaoVazio(valor.titulo);
  const valorCentavos = inteiroNaoNegativo(valor.valor_centavos);
  const vencimento = textoNaoVazio(valor.vencimento);
  const atletaId = textoNaoVazio(valor.atleta_id);
  const estado = textoNaoVazio(valor.estado);
  if (
    id === null ||
    categoria === null ||
    titulo === null ||
    valorCentavos === null ||
    vencimento === null ||
    atletaId === null ||
    estado === null
  ) {
    return null;
  }
  return {
    id,
    categoria,
    titulo,
    valorCentavos,
    vencimento,
    atletaId,
    estado,
  };
}

// Lê o envelope {"cobrancas": [...]} da criação aceita. A lista vazia é
// inválida aqui: um lote publicado sempre tem ao menos um destinatário.
export function lerListaDeCobrancas(valor: unknown): CobrancaCriada[] | null {
  if (!ehRegistro(valor) || !Array.isArray(valor.cobrancas)) {
    return null;
  }
  if (valor.cobrancas.length === 0) {
    return null;
  }
  const cobrancas: CobrancaCriada[] = [];
  for (const item of valor.cobrancas) {
    const lida = lerCobrancaCriada(item);
    if (lida === null) {
      return null;
    }
    cobrancas.push(lida);
  }
  return cobrancas;
}

// Monta o corpo fechado de POST /api/admin/cobrancas. Sem seleção o campo
// atleta_ids é omitido por completo (categoria inteira); com seleção ele
// viaja como a lista escolhida, na ordem recebida.
export function corpoDaCobranca(
  escrita: EscritaDaCobranca,
): Record<string, unknown> {
  const corpo: Record<string, unknown> = {
    categoria: escrita.categoria,
    titulo: escrita.titulo,
    valor_centavos: escrita.valorCentavos,
    vencimento: escrita.vencimento,
  };
  if (escrita.atletaIds !== undefined) {
    corpo.atleta_ids = [...escrita.atletaIds];
  }
  return corpo;
}

// Converte o valor digitado em reais (formato pt-BR) para centavos
// inteiros, sem ponto flutuante: aceita "90", "90,5", "90,00", "1.234,56"
// e o prefixo "R$"; rejeita sinal, letras, espaços internos, ponto como
// separador decimal e mais de duas casas decimais. Devolve null quando o
// texto não é um valor nessa escrita; zero e negativos são rejeitados
// pelo formulário, que conhece a mensagem de cada campo.
export function converterValorParaCentavos(texto: string): number | null {
  const semPrefixo = texto.trim().replace(/^R\$\s*/i, '');
  if (!/^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/.test(semPrefixo)) {
    return null;
  }
  const [inteiroBruto, decimaisBrutos] = semPrefixo.split(',');
  const reais = Number((inteiroBruto ?? '').replaceAll('.', ''));
  const centavosDecimais =
    decimaisBrutos === undefined ? 0 : Number(decimaisBrutos.padEnd(2, '0'));
  const centavos = reais * 100 + centavosDecimais;
  return Number.isSafeInteger(centavos) ? centavos : null;
}

// Confere a data civil estrita YYYY-MM-DD com dia e mês reais de
// calendário, como a API exige (formato e existência, não antiguidade).
export function dataCivilValida(valor: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
    return false;
  }
  const [ano, mes, dia] = valor.split('-').map((parte) => Number(parte));
  if (
    ano === undefined ||
    mes === undefined ||
    dia === undefined ||
    ano < 1 ||
    mes < 1 ||
    mes > 12 ||
    dia < 1 ||
    dia > 31
  ) {
    return false;
  }
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  return (
    data.getUTCFullYear() === ano &&
    data.getUTCMonth() === mes - 1 &&
    data.getUTCDate() === dia
  );
}

async function lerCorpoDaResposta(resposta: Response): Promise<unknown> {
  return (await resposta.json().catch(() => null)) as unknown;
}

// Resposta não-2xx vira ErroDaCobranca com o status e o código do
// envelope; o corpo só é lido uma vez, no caminho do erro.
async function lancarSeErro(resposta: Response): Promise<void> {
  if (resposta.ok) {
    return;
  }
  const dados = await lerCorpoDaResposta(resposta);
  throw new ErroDaCobranca(resposta.status, lerCodigoDoErro(dados));
}

// Lista os atletas ativos da categoria pedida para a seleção manual de
// B07. A categoria vai sempre na query; a API revalida o escopo financeiro
// do admin a cada leitura, então a lista nunca é a autoridade de acesso.
export async function listarDestinatarios(
  categoria: string,
): Promise<AtletaDestinatario[]> {
  const resposta = await fetch(
    `/api/admin/cobrancas/destinatarios?categoria=${encodeURIComponent(categoria)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  );
  await lancarSeErro(resposta);
  const lidos = lerAtletasDestinatarios(await lerCorpoDaResposta(resposta));
  if (lidos === null) {
    throw new ErroDaCobranca(
      resposta.status,
      null,
      'resposta dos destinatários fora do contrato',
    );
  }
  return lidos;
}

// Publica o lote de B07: uma cobrança por destinatário, com aviso
// charge_created na mesma transação no servidor. O sucesso devolve a
// lista persistida; push é pós-commit na API e não muda a resposta.
export async function criarCobrancas(
  escrita: EscritaDaCobranca,
): Promise<CobrancaCriada[]> {
  const resposta = await fetch('/api/admin/cobrancas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corpoDaCobranca(escrita)),
    cache: 'no-store',
    credentials: 'same-origin',
  });
  await lancarSeErro(resposta);
  const lidas = lerListaDeCobrancas(await lerCorpoDaResposta(resposta));
  if (lidas === null) {
    throw new ErroDaCobranca(
      resposta.status,
      null,
      'resposta da criação fora do contrato',
    );
  }
  return lidas;
}
