// Cliente web das consultas do atleta (change financeiro-pix; tarefa
// 3.2): lista de A11 (GET /api/atleta/cobrancas), detalhe de A12
// (GET /api/atleta/cobrancas/{id}, com o histórico de envios só em
// metadados), o código PIX global do clube (GET
// /api/atleta/financeiro/pix), o envio do comprovante (POST
// /api/atleta/cobrancas/{id}/comprovante, multipart com o campo
// "arquivo") e a emissão temporária de leitura do arquivo enviado
// (GET /api/atleta/cobrancas/{id}/comprovantes/{envio}) — aqui o
// componente decide apresentação, validação local do arquivo e
// feedback, e a API revalida sessão, posse e estado a cada pedido.
//
// valor_centavos viaja como STRING decimal exata nos dois endpoints de
// cobrança, porque amount_cents é bigint no banco e precisa sobreviver
// intacto além de MAX_SAFE_INTEGER do JavaScript: nenhum parse para
// number acontece na leitura. Quem apresenta converte o texto para
// bigint na formatação. O detalhe nunca carrega chave de objeto nem URL
// assinada: "comprovantes" é só {id, enviado_em, resultado}, com
// resultado null enquanto o envio aguarda decisão e "confirmed" ou
// "rejected" depois dela, exatamente como gravado.
//
// Os erros chegam no envelope único da API ({error:{code,message}}); a
// classe abaixo guarda status HTTP e código para a tela distinguir
// 401 (sessão), 403 (papel), 404 (cobrança ou envio alheio/inexistente),
// 409 (estado incompatível com um novo envio), 413 (arquivo acima do
// limite) e 400 (arquivo inválido) sem reler a resposta.

import { dataCivilValida } from './cobrancas-api';
import { lerConfiguracaoDoPix } from './pix-api';
import { lerAcessoAoComprovante, type AcessoAoComprovante } from './revisao-api';

export type CobrancaDoAtleta = {
  id: string;
  categoria: string;
  titulo: string;
  // Centavos como texto decimal exato, como a API transporta: nunca um
  // number, que perderia precisão além de MAX_SAFE_INTEGER.
  valorCentavos: string;
  vencimento: string;
  status: string;
};

export type ComprovanteConsultado = {
  id: string;
  enviadoEm: string;
  resultado: 'confirmed' | 'rejected' | null;
};

export type DetalheDaCobrancaDoAtleta = CobrancaDoAtleta & {
  comprovantes: ComprovanteConsultado[];
};

// Resposta exata do envio aceito (201): o envio criado, a cobrança
// vinculada e o novo estado. Nunca carrega chave de storage nem URL.
export type EnvioAceito = {
  id: string;
  cobrancaId: string;
  estado: string;
};

// Limite do CONTEÚDO do arquivo enviado, em bytes (10 MiB exatos, como a
// API mede): o que passa disto nem começa a viagem.
export const LIMITE_DO_ARQUIVO_BYTES = 10 << 20;

export class ErroDaConsultaDoAtleta extends Error {
  readonly status: number;
  readonly codigo: string | null;

  constructor(status: number, codigo: string | null = null, mensagem = 'operação não concluída') {
    super(mensagem);
    this.name = 'ErroDaConsultaDoAtleta';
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

// Lê valor_centavos como texto decimal exato: só dígitos, dentro do
// bigint do banco. Qualquer outra forma (número JSON, sinal, decimal)
// invalida a leitura inteira — nunca um valor arredondado por parse.
export function lerValorCentavosTexto(valor: unknown): string | null {
  if (typeof valor !== 'string' || !/^\d+$/.test(valor)) {
    return null;
  }
  try {
    if (BigInt(valor) > BigInt('9223372036854775807')) {
      return null;
    }
  } catch {
    return null;
  }
  return valor;
}

// Lê uma cobrança de A11 no contrato exato de seis campos, com o valor
// em texto decimal e o vencimento como data civil YYYY-MM-DD real.
export function lerCobrancaDoAtleta(valor: unknown): CobrancaDoAtleta | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const id = textoNaoVazio(valor.id);
  const categoria = textoNaoVazio(valor.categoria);
  const titulo = textoNaoVazio(valor.titulo);
  const valorCentavos = lerValorCentavosTexto(valor.valor_centavos);
  const vencimento = textoNaoVazio(valor.vencimento);
  const status = textoNaoVazio(valor.status);
  if (
    id === null ||
    categoria === null ||
    titulo === null ||
    valorCentavos === null ||
    vencimento === null ||
    !dataCivilValida(vencimento) ||
    status === null
  ) {
    return null;
  }
  return { id, categoria, titulo, valorCentavos, vencimento, status };
}

// Lê o envelope {"cobrancas": [...]} de A11. A lista vazia é válida
// (atleta ainda sem cobrança); item fora do contrato invalida a
// leitura inteira, nunca um item completado.
export function lerListaDeCobrancasDoAtleta(
  valor: unknown,
): CobrancaDoAtleta[] | null {
  if (!ehRegistro(valor) || !Array.isArray(valor.cobrancas)) {
    return null;
  }
  const cobrancas: CobrancaDoAtleta[] = [];
  for (const item of valor.cobrancas) {
    const lida = lerCobrancaDoAtleta(item);
    if (lida === null) {
      return null;
    }
    cobrancas.push(lida);
  }
  return cobrancas;
}

// Lê um envio do histórico de A12 no contrato exato {id,enviado_em,
// resultado}: instante RFC3339 e resultado null/confirmed/rejected.
export function lerComprovanteConsultado(
  valor: unknown,
): ComprovanteConsultado | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const id = textoNaoVazio(valor.id);
  const enviadoEm = textoNaoVazio(valor.enviado_em);
  const resultado =
    valor.resultado === null || valor.resultado === 'confirmed' || valor.resultado === 'rejected'
      ? valor.resultado
      : undefined;
  if (
    id === null ||
    enviadoEm === null ||
    Number.isNaN(Date.parse(enviadoEm)) ||
    resultado === undefined
  ) {
    return null;
  }
  return { id, enviadoEm, resultado };
}

// Lê o detalhe de A12: a cobrança de A11 acrescida do histórico de
// envios, sempre uma lista (vazia quando nunca houve envio).
export function lerDetalheDaCobrancaDoAtleta(
  valor: unknown,
): DetalheDaCobrancaDoAtleta | null {
  const base = lerCobrancaDoAtleta(valor);
  if (base === null || !ehRegistro(valor) || !Array.isArray(valor.comprovantes)) {
    return null;
  }
  const comprovantes: ComprovanteConsultado[] = [];
  for (const item of valor.comprovantes) {
    const lido = lerComprovanteConsultado(item);
    if (lido === null) {
      return null;
    }
    comprovantes.push(lido);
  }
  return { ...base, comprovantes };
}

// Lê a resposta do envio aceito no contrato exato de três campos.
export function lerEnvioAceito(valor: unknown): EnvioAceito | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const id = textoNaoVazio(valor.id);
  const cobrancaId = textoNaoVazio(valor.cobranca_id);
  const estado = textoNaoVazio(valor.estado);
  if (id === null || cobrancaId === null || estado === null) {
    return null;
  }
  return { id, cobrancaId, estado };
}

function lerCodigoDoErro(valor: unknown): string | null {
  if (!ehRegistro(valor) || !ehRegistro(valor.error)) {
    return null;
  }
  return textoNaoVazio(valor.error.code);
}

async function lerCorpoDaResposta(resposta: Response): Promise<unknown> {
  return (await resposta.json().catch(() => null)) as unknown;
}

// Resposta não-2xx vira ErroDaConsultaDoAtleta com status e código do
// envelope; o corpo só é lido uma vez, no caminho do erro.
async function lancarSeErro(resposta: Response): Promise<void> {
  if (resposta.ok) {
    return;
  }
  const dados = await lerCorpoDaResposta(resposta);
  throw new ErroDaConsultaDoAtleta(resposta.status, lerCodigoDoErro(dados));
}

// Lista as cobranças do titular da sessão, em qualquer estado
// persistido — inclusive cancelled, que permanece no histórico. O
// recorte é sempre o athlete_id da sessão na API, nunca um valor daqui.
export async function listarCobrancasDoAtleta(): Promise<CobrancaDoAtleta[]> {
  const resposta = await fetch('/api/atleta/cobrancas', {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  await lancarSeErro(resposta);
  const lidas = lerListaDeCobrancasDoAtleta(await lerCorpoDaResposta(resposta));
  if (lidas === null) {
    throw new ErroDaConsultaDoAtleta(
      resposta.status,
      null,
      'resposta das cobranças fora do contrato',
    );
  }
  return lidas;
}

// Consulta a própria cobrança com o histórico de envios (só
// metadados). Id de outro titular, inexistente ou malformado é o mesmo
// 404 uniforme da API; o arquivo continua na rota de acesso assinado.
export async function consultarCobrancaDoAtleta(
  cobrancaId: string,
): Promise<DetalheDaCobrancaDoAtleta> {
  const resposta = await fetch(
    `/api/atleta/cobrancas/${encodeURIComponent(cobrancaId)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  );
  await lancarSeErro(resposta);
  const lido = lerDetalheDaCobrancaDoAtleta(await lerCorpoDaResposta(resposta));
  if (lido === null) {
    throw new ErroDaConsultaDoAtleta(
      resposta.status,
      null,
      'resposta do detalhe da cobrança fora do contrato',
    );
  }
  return lido;
}

// Lê o código PIX global do clube para A12: o mesmo para todas as
// cobranças aptas. null é "clube ainda sem PIX configurado", não erro.
export async function consultarCodigoPixDoAtleta(): Promise<string | null> {
  const resposta = await fetch('/api/atleta/financeiro/pix', {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  await lancarSeErro(resposta);
  const lida = lerConfiguracaoDoPix(await lerCorpoDaResposta(resposta));
  if (lida === null) {
    throw new ErroDaConsultaDoAtleta(
      resposta.status,
      null,
      'resposta do código PIX fora do contrato',
    );
  }
  return lida.codigoPix;
}

// Envia exatamente um arquivo no campo multipart "arquivo". Nenhum
// Content-Type é fixado à mão: o navegador monta o multipart com a
// fronteira dele a partir do FormData. O sucesso (201) devolve o envio
// criado já vinculado, com a cobrança em receipt_under_review.
export async function enviarComprovanteDoAtleta(
  cobrancaId: string,
  arquivo: File,
): Promise<EnvioAceito> {
  const corpo = new FormData();
  corpo.append('arquivo', arquivo);
  const resposta = await fetch(
    `/api/atleta/cobrancas/${encodeURIComponent(cobrancaId)}/comprovante`,
    {
      method: 'POST',
      body: corpo,
      cache: 'no-store',
      credentials: 'same-origin',
    },
  );
  await lancarSeErro(resposta);
  const lido = lerEnvioAceito(await lerCorpoDaResposta(resposta));
  if (lido === null) {
    throw new ErroDaConsultaDoAtleta(
      resposta.status,
      null,
      'resposta do envio do comprovante fora do contrato',
    );
  }
  return lido;
}

// Emite a leitura temporária do arquivo que a própria atleta enviou.
// A URL assinada vale por minutos e não é reutilizada entre aberturas:
// cada clique emite uma nova, como na fila de B06.
export async function acessarComprovanteDoAtleta(
  cobrancaId: string,
  envioId: string,
): Promise<AcessoAoComprovante> {
  const resposta = await fetch(
    `/api/atleta/cobrancas/${encodeURIComponent(cobrancaId)}/comprovantes/${encodeURIComponent(envioId)}`,
    { cache: 'no-store', credentials: 'same-origin' },
  );
  await lancarSeErro(resposta);
  const lido = lerAcessoAoComprovante(await lerCorpoDaResposta(resposta));
  if (lido === null) {
    throw new ErroDaConsultaDoAtleta(
      resposta.status,
      null,
      'resposta do acesso ao comprovante fora do contrato',
    );
  }
  return lido;
}

// --- Apresentação compartilhada de A11/A12 ------------------------------

// Só Em aberto e Atrasada aceitam pagamento/envio. Em análise a
// cobrança já tem um envio em revisão; paga e cancelada são finais.
// Uma recusa devolve a cobrança a open/overdue, que voltam a aceitar.
export function cobrancaAceitaEnvio(status: string): boolean {
  return status === 'open' || status === 'overdue';
}

export function ehCobrancaPaga(status: string): boolean {
  return status === 'paid';
}

export function rotuloDoEstadoDaCobranca(status: string): string {
  switch (status) {
    case 'open':
      return 'Em aberto';
    case 'overdue':
      return 'Atrasada';
    case 'receipt_under_review':
      return 'Em análise';
    case 'paid':
      return 'Paga';
    case 'cancelled':
      return 'Cancelada';
    default:
      return status;
  }
}

// O vencimento chega como data civil YYYY-MM-DD: formatar por partes
// evita que um parse em UTC desloque o dia no fuso do clube.
export function formatarVencimentoCivil(dataCivil: string): string {
  const partes = dataCivil.split('-');
  if (partes.length !== 3 || partes.some((parte) => parte === '')) {
    return dataCivil;
  }
  return `${partes[2]}/${partes[1]}/${partes[0]}`;
}

// Converte o texto decimal exato de valor_centavos para bigint, sem
// passar por number: é o valor que formatarMoeda apresenta sem perder
// o último centavo. Texto fora do contrato vira null.
export function centavosTextoParaBigInt(texto: string): bigint | null {
  return lerValorCentavosTexto(texto) === null ? null : BigInt(texto);
}
