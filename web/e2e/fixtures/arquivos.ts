// Arquivos sinteticos de comprovante (tarefa 1.2) lidos dos arquivos
// versionados em fixtures/arquivos/: PDF real minimo e PNG/JPEG reais de
// 1x1 armazenados em base64 (.b64) para o repositorio seguir em texto puro.
// O semeador Go sobe exatamente estes bytes para as chaves de
// manifesto-objetos.json; a verificacao compara os bytes lidos pela API
// assinada e pelo S3 com os Buffer daqui. `invalido` existe para os casos
// de rejeicao de upload das tarefas seguintes (5.x).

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

const POR_TIPO: Record<TipoArquivoSeed, ArquivoSeed> = {
  pdf: COMPROVANTE_PDF,
  png: COMPROVANTE_PNG,
  jpg: COMPROVANTE_JPG,
};

export function arquivoPorTipo(tipo: TipoArquivoSeed): ArquivoSeed {
  return POR_TIPO[tipo];
}
