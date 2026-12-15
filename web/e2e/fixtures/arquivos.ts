// Arquivos sinteticos de comprovante (tarefa 1.2) lidos dos arquivos
// versionados em fixtures/arquivos/: PDF real minimo e PNG/JPEG reais de
// 1x1 armazenados em base64 (.b64) para o repositorio seguir em texto puro.
// O semeador Go sobe exatamente estes bytes para as chaves de
// manifesto-objetos.json; a verificacao compara os bytes lidos pela API
// assinada e pelo S3 com os Buffer daqui. `invalido` existe para os casos
// de rejeicao de upload das tarefas seguintes (5.x); a tarefa 5.2 acrescenta
// variantes com extensao/MIME enganosos, assinaturas truncadas, arquivo vazio
// e geradores PNG reais nos limites exatos de tamanho do contrato.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type TipoArquivoSeed = 'pdf' | 'png' | 'jpg';

export interface ArquivoSeed {
  tipo: TipoArquivoSeed;
  nome: string;
  tipoConteudo: string;
  bytes: Buffer;
}

function pastaDosArquivos(): string {
  // O Playwright roda a partir de web/; o fallback por __dirname cobre
  // invocacoes com outro diretorio de trabalho.
  const peloCwd = join(process.cwd(), 'e2e', 'fixtures', 'arquivos');
  if (existsSync(join(peloCwd, 'comprovante.pdf'))) {
    return peloCwd;
  }
  return join(__dirname, 'arquivos');
}

const pasta = pastaDosArquivos();

function lerBytes(nome: string): Buffer {
  return readFileSync(join(pasta, nome));
}

function lerBase64(nome: string): Buffer {
  return Buffer.from(lerBytes(nome).toString('utf8').trim(), 'base64');
}

export const COMPROVANTE_PDF: ArquivoSeed = {
  tipo: 'pdf',
  nome: 'comprovante.pdf',
  tipoConteudo: 'application/pdf',
  bytes: lerBytes('comprovante.pdf'),
};

export const COMPROVANTE_PNG: ArquivoSeed = {
  tipo: 'png',
  nome: 'comprovante.png',
  tipoConteudo: 'image/png',
  bytes: lerBase64('comprovante.png.b64'),
};

export const COMPROVANTE_JPG: ArquivoSeed = {
  tipo: 'jpg',
  nome: 'comprovante.jpg',
  tipoConteudo: 'image/jpeg',
  bytes: lerBase64('comprovante.jpg.b64'),
};

export const ARQUIVO_INVALIDO: ArquivoSeed = {
  tipo: 'pdf',
  nome: 'invalido.txt',
  tipoConteudo: 'text/plain',
  bytes: lerBytes('invalido.txt'),
};

// Extensao e Content-Type de PDF, conteudo sem a assinatura real: a API
// decide pelo magic bytes, nunca pelo nome nem pelo MIME declarado.
export const ARQUIVO_PDF_FALSO: ArquivoSeed = {
  tipo: 'pdf',
  nome: 'invalido.pdf',
  tipoConteudo: 'application/pdf',
  bytes: lerBytes('invalido.pdf'),
};

// Assinaturas truncadas: 4 primeiros bytes do PNG (faltam os 4 finais) e
// apenas o SOI do JPEG (faltam os bytes FF do marcador seguinte).
export const ARQUIVO_PNG_TRUNCADO: ArquivoSeed = {
  tipo: 'png',
  nome: 'invalido.png',
  tipoConteudo: 'image/png',
  bytes: lerBase64('invalido.png.b64'),
};

export const ARQUIVO_JPG_TRUNCADO: ArquivoSeed = {
  tipo: 'jpg',
  nome: 'invalido.jpg',
  tipoConteudo: 'image/jpeg',
  bytes: lerBase64('invalido.jpg.b64'),
};

export const ARQUIVO_VAZIO: ArquivoSeed = {
  tipo: 'pdf',
  nome: 'vazio.bin',
  tipoConteudo: 'application/pdf',
  bytes: lerBytes('vazio.bin'),
};

// LimiteDoArquivo do contrato do servidor (10 MiB): exatamente o limite e'
// aceito, um byte acima responde 413 file_too_large sem gravar objeto.
export const LIMITE_DO_ARQUIVO = 10 << 20;

const ASSINATURA_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TABELA_CRC32 = (() => {
  const tabela = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tabela[n] = c >>> 0;
  }
  return tabela;
})();

function crc32(...partes: Buffer[]): number {
  let crc = 0xffffffff;
  for (const parte of partes) {
    for (const byte of parte) {
      crc = TABELA_CRC32[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Gera um PNG real de 1x1 com exatamente `tamanho` bytes: insere um chunk
 * tEXt valido (tipo, dados e CRC IEEE) antes do IEND, como o teste Go do
 * limite. O padrao do protocolo continua sendo PNG decodificavel, nao so a
 * assinatura; `tamanho` minimo e' o proprio PNG versionado.
 */
function gerarPngSintetico(tamanho: number): Buffer {
  const base = COMPROVANTE_PNG.bytes;
  if (!Number.isInteger(tamanho) || tamanho < base.length) {
    throw new RangeError(`tamanho PNG invalido: ${tamanho} (minimo ${base.length})`);
  }
  if (!base.subarray(0, 8).equals(ASSINATURA_PNG)) {
    throw new Error('fixture comprovante.png.b64 sem assinatura PNG real');
  }
  if (tamanho === base.length) {
    return Buffer.from(base);
  }
  const iend = base.subarray(base.length - 12);
  if (iend.subarray(4, 8).toString('latin1') !== 'IEND') {
    throw new Error('fixture comprovante.png.b64 sem chunk IEND no fim');
  }
  const prefixo = Buffer.from('Comprovante\0', 'latin1');
  const preenchimento = tamanho - base.length - 12 - prefixo.length;
  if (preenchimento < 0) {
    throw new RangeError(`tamanho PNG pequeno demais para o chunk tEXt: ${tamanho}`);
  }
  const dados = Buffer.concat([prefixo, Buffer.alloc(preenchimento, 0x78)]);
  const tipo = Buffer.from('tEXt', 'latin1');
  const cabecalho = Buffer.alloc(4);
  cabecalho.writeUInt32BE(dados.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(tipo, dados), 0);
  const conteudo = Buffer.concat([base.subarray(0, base.length - 12), cabecalho, tipo, dados, crc, iend]);
  if (conteudo.length !== tamanho) {
    throw new Error(`PNG sintetico saiu com ${conteudo.length} bytes, quer ${tamanho}`);
  }
  return conteudo;
}

export function arquivoPngSintetico(tamanho: number, nome = `comprovante-${tamanho}.png`): ArquivoSeed {
  return { tipo: 'png', nome, tipoConteudo: 'image/png', bytes: gerarPngSintetico(tamanho) };
}

export function arquivoNoLimiteDoTamanho(): ArquivoSeed {
  return arquivoPngSintetico(LIMITE_DO_ARQUIVO, 'comprovante-limite.png');
}

export function arquivoAcimaDoLimiteDoTamanho(): ArquivoSeed {
  return arquivoPngSintetico(LIMITE_DO_ARQUIVO + 1, 'comprovante-acima-do-limite.png');
}

const POR_TIPO: Record<TipoArquivoSeed, ArquivoSeed> = {
  pdf: COMPROVANTE_PDF,
  png: COMPROVANTE_PNG,
  jpg: COMPROVANTE_JPG,
};

export function arquivoPorTipo(tipo: TipoArquivoSeed): ArquivoSeed {
  return POR_TIPO[tipo];
}
