// Cliente web da revisão manual de comprovantes de B06 (change
// financeiro-pix, D4/D5; tarefa 2.10). Concentra os caminhos, os corpos e a
// leitura estrita das respostas da fila por categoria, do acesso temporário
// ao arquivo (leitura de 2.8) e das decisões de confirmar/recusar — o
// componente só decide apresentação e feedback. Nenhuma resposta aqui
// carrega object_key, URL de storage ou assinatura além da URL temporária
// do acesso autorizado, que vive só dentro da resposta do acesso.
//
// A fila nunca devolve o arquivo: cada item é um envio pendente, e abrir o
// comprovante passa sempre pela emissão assinada de 2.8 a cada abertura.
// As decisões enviam o corpo fechado vazio {} — a autoria (revisado_por)
// nasce da sessão no servidor, jamais do cliente.

export type ComprovanteDaFila = {
  id: string;
  cobrancaId: string;
  categoria: string;
  atletaId: string;
  atletaNome: string;
  titulo: string;
  // Centavos exatos como a API transporta: number para inteiros seguros
  // e bigint para o texto decimal acima de MAX_SAFE_INTEGER — os dois
  // são aceitos por formatarMoeda sem perder o último centavo.
  valorCentavos: number | bigint;
  vencimento: string;
  estado: string;
  enviadoEm: string;
};

export type DecisaoDaRevisao = {
  id: string;
  cobrancaId: string;
  categoria: string;
  estado: string;
  resultado: 'confirmed' | 'rejected';
  revisadoPor: string;
  revisadoEm: string;
};

export type AcessoAoComprovante = {
  url: string;
  expiraEm: string;
};

// Erro de uma chamada da revisão já traduzido pelo status HTTP: o
// componente distingue 401 (sessão), 403 (escopo/papel), 404 e 409
// (conflito de estado) sem reler o envelope único da API.
export class ErroDaRevisao extends Error {
  readonly status: number;

  constructor(status: number, mensagem = 'operação não concluída') {
    super(mensagem);
    this.name = 'ErroDaRevisao';
    this.status = status;
  }
}

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

// Lê valor_centavos no valor exato. Número JSON só vale como inteiro
// seguro não-negativo: acima de MAX_SAFE_INTEGER o parse já perdeu
// precisão e o valor não é recuperável, então a leitura fecha em null
// em vez de apresentar um centavo arredondado. Texto segue a lógica
// exata de A11/A12 (só dígitos, até o int64 máximo do banco) e vira
// bigint, que formatarMoeda apresenta intacto.
function lerValorCentavosExato(valor: unknown): number | bigint | null {
  if (typeof valor === 'number') {
    return Number.isSafeInteger(valor) && valor >= 0 ? valor : null;
  }
  if (typeof valor !== 'string' || !/^\d+$/.test(valor)) {
    return null;
  }
  try {
    const convertido = BigInt(valor);
    return convertido <= BigInt('9223372036854775807') ? convertido : null;
  } catch {
    return null;
  }
}

// Lê um item da fila no contrato exato de dez campos; qualquer campo fora
// do esperado torna a resposta inválida (null), nunca um item completado
// com valor inventado.
export function lerComprovanteDaFila(
  valor: unknown,
): ComprovanteDaFila | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const id = textoNaoVazio(valor.id);
  const cobrancaId = textoNaoVazio(valor.cobranca_id);
  const categoria = textoNaoVazio(valor.categoria);
  const atletaId = textoNaoVazio(valor.atleta_id);
  const atletaNome = textoNaoVazio(valor.atleta_nome);
  const titulo = textoNaoVazio(valor.titulo);
  const valorCentavos = lerValorCentavosExato(valor.valor_centavos);
  const vencimento = textoNaoVazio(valor.vencimento);
  const estado = textoNaoVazio(valor.estado);
  const enviadoEm = textoNaoVazio(valor.enviado_em);
  if (
    id === null ||
    cobrancaId === null ||
    categoria === null ||
    atletaId === null ||
    atletaNome === null ||
    titulo === null ||
    valorCentavos === null ||
    vencimento === null ||
    estado === null ||
    enviadoEm === null
  ) {
    return null;
  }
  return {
    id,
    cobrancaId,
    categoria,
    atletaId,
    atletaNome,
    titulo,
    valorCentavos,
    vencimento,
    estado,
    enviadoEm,
  };
}

// Lê o envelope {"comprovantes": [...]} da fila. A lista vazia é válida;
// null ou item fora do contrato invalidam a leitura inteira.
export function lerFilaDeRevisao(valor: unknown): ComprovanteDaFila[] | null {
  if (!ehRegistro(valor) || !Array.isArray(valor.comprovantes)) {
    return null;
  }
  const itens: ComprovanteDaFila[] = [];
  for (const item of valor.comprovantes) {
    const lido = lerComprovanteDaFila(item);
    if (lido === null) {
      return null;
    }
    itens.push(lido);
  }
  return itens;
}

// Lê a decisão aceita de confirmar/recusar no objeto direto de sete campos.
export function lerDecisaoDaRevisao(valor: unknown): DecisaoDaRevisao | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const id = textoNaoVazio(valor.id);
  const cobrancaId = textoNaoVazio(valor.cobranca_id);
  const categoria = textoNaoVazio(valor.categoria);
  const estado = textoNaoVazio(valor.estado);
  const revisadoPor = textoNaoVazio(valor.revisado_por);
  const revisadoEm = textoNaoVazio(valor.revisado_em);
  const resultado =
    valor.resultado === 'confirmed' || valor.resultado === 'rejected'
      ? valor.resultado
      : null;
  if (
    id === null ||
    cobrancaId === null ||
    categoria === null ||
    estado === null ||
    revisadoPor === null ||
    revisadoEm === null ||
    resultado === null
  ) {
    return null;
  }
  return {
    id,
    cobrancaId,
    categoria,
    estado,
    resultado,
    revisadoPor,
    revisadoEm,
  };
}

// Lê a emissão temporária do acesso de 2.8: a URL assinada e a expiração.
export function lerAcessoAoComprovante(
  valor: unknown,
): AcessoAoComprovante | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const url = textoNaoVazio(valor.url);
  const expiraEm = textoNaoVazio(valor.expira_em);
  if (url === null || expiraEm === null) {
    return null;
  }
  return { url, expiraEm };
}

async function lerCorpoDaResposta(resposta: Response): Promise<unknown> {
  return (await resposta.json().catch(() => null)) as unknown;
}

function garantirOk(resposta: Response): void {
  if (!resposta.ok) {
    throw new ErroDaRevisao(resposta.status);
  }
}

// Lista os envios pendentes da categoria pedida na fila de B06. A categoria
// vai sempre na query: sem ela a API responde 400, nunca a fila inteira.
export async function listarComprovantesDaFila(
  categoria: string,
): Promise<ComprovanteDaFila[]> {
  const resposta = await fetch(
    `/api/admin/financeiro/comprovantes?categoria=${encodeURIComponent(categoria)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  );
  garantirOk(resposta);
  const lidos = lerFilaDeRevisao(await lerCorpoDaResposta(resposta));
  if (lidos === null) {
    throw new ErroDaRevisao(resposta.status, 'resposta da fila fora do contrato');
  }
  return lidos;
}

// Emite a leitura temporária do arquivo daquele envio pela rota de acesso
// do admin (2.8). A URL assinada vale por 5 minutos e não é reutilizada
// entre aberturas: cada clique emite uma nova.
export async function acessarComprovante(
  cobrancaId: string,
  envioId: string,
): Promise<AcessoAoComprovante> {
  const resposta = await fetch(
    `/api/admin/cobrancas/${encodeURIComponent(cobrancaId)}/comprovantes/${encodeURIComponent(envioId)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  );
  garantirOk(resposta);
  const lido = lerAcessoAoComprovante(await lerCorpoDaResposta(resposta));
  if (lido === null) {
    throw new ErroDaRevisao(resposta.status, 'resposta do acesso fora do contrato');
  }
  return lido;
}

async function decidirComprovante(
  cobrancaId: string,
  envioId: string,
  caminho: 'confirmar' | 'recusar',
): Promise<DecisaoDaRevisao> {
  const resposta = await fetch(
    `/api/admin/cobrancas/${encodeURIComponent(cobrancaId)}/comprovantes/${encodeURIComponent(envioId)}/${caminho}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
      cache: 'no-store',
      credentials: 'same-origin',
    },
  );
  garantirOk(resposta);
  const lido = lerDecisaoDaRevisao(await lerCorpoDaResposta(resposta));
  if (lido === null) {
    throw new ErroDaRevisao(resposta.status, 'resposta da decisão fora do contrato');
  }
  return lido;
}

// Confirma PIX daquele envio: a cobrança passa a paga no servidor e o
// envio sai da fila.
export function confirmarComprovante(
  cobrancaId: string,
  envioId: string,
): Promise<DecisaoDaRevisao> {
  return decidirComprovante(cobrancaId, envioId, 'confirmar');
}

// Recusa aquele envio: a cobrança volta a aberta no servidor, apta a novo
// envio, e a auditoria da recusa fica preservada naquele envio.
export function recusarComprovante(
  cobrancaId: string,
  envioId: string,
): Promise<DecisaoDaRevisao> {
  return decidirComprovante(cobrancaId, envioId, 'recusar');
}
