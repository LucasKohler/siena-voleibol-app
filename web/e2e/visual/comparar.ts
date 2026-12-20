// Comparação de pixels e par lado a lado dos pilotos visuais (tarefa 2.1).
//
// O diff é próprio (em vez do snapshot embutido do Playwright) por dois
// motivos documentados no design da change: as máscaras precisam ser
// retângulos medidos na baseline revisada (fundo de A13 e subtítulo de A14),
// não elementos vivos no momento da comparação; e referência do Stitch e
// baseline do app são arquivos separados, comparados cada um com a sua
// captura nova. Pixel diferente = algum canal a mais de 8 do valor da
// baseline; pixels dentro de máscara não contam nem entram no diff.

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import sharp from 'sharp';

import { ALTURA_VISUAL, LARGURA_VISUAL, type MascaraRetangulo } from './casos';

export interface ResultadoComparacao {
  fracaoDiferente: number;
  pixelsDiferentes: number;
  totalPixels: number;
  mascaras: MascaraRetangulo[];
  /** PNG com os pixels diferentes pintados de vermelho sobre a captura. */
  diffPng: Buffer;
}

interface ImagemBruta {
  dados: Buffer;
  largura: number;
  altura: number;
}

async function lerBruta(png: Buffer, rotulo: string): Promise<ImagemBruta> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width !== LARGURA_VISUAL || info.height !== ALTURA_VISUAL) {
    throw new Error(
      `${rotulo}: captura fora do viewport fixo ${LARGURA_VISUAL}x${ALTURA_VISUAL} ` +
        `(veio ${info.width}x${info.height}); confira o contexto da captura em capturar.ts.`,
    );
  }
  return { dados: data, largura: info.width, altura: info.height };
}

function dentroDeMascara(x: number, y: number, mascaras: MascaraRetangulo[]): boolean {
  return mascaras.some(
    (m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height,
  );
}

/**
 * Compara `atual` com a imagem esperada (baseline revisada). Lança erro com
 * as dimensões se qualquer lado sair de 390 × 844 — dimensão diferente já
 * é divergência de layout, não variação de renderização.
 */
export async function compararCaptura(
  esperada: Buffer,
  atual: Buffer,
  mascaras: MascaraRetangulo[],
): Promise<ResultadoComparacao> {
  const imagemEsperada = await lerBruta(esperada, 'imagem esperada (baseline)');
  const imagemAtual = await lerBruta(atual, 'imagem atual (captura)');
  const totalPixels = LARGURA_VISUAL * ALTURA_VISUAL;
  const diff = Buffer.from(imagemAtual.dados);
  let pixelsDiferentes = 0;

  for (let y = 0; y < ALTURA_VISUAL; y += 1) {
    for (let x = 0; x < LARGURA_VISUAL; x += 1) {
      if (mascaras.length > 0 && dentroDeMascara(x, y, mascaras)) {
        continue;
      }
      const indice = (y * LARGURA_VISUAL + x) * 4;
      const maiorDelta = Math.max(
        Math.abs(imagemAtual.dados[indice] - imagemEsperada.dados[indice]),
        Math.abs(imagemAtual.dados[indice + 1] - imagemEsperada.dados[indice + 1]),
        Math.abs(imagemAtual.dados[indice + 2] - imagemEsperada.dados[indice + 2]),
      );
      if (maiorDelta > 8) {
        pixelsDiferentes += 1;
        diff[indice] = 255;
        diff[indice + 1] = 0;
        diff[indice + 2] = 0;
        diff[indice + 3] = 255;
      }
    }
  }

  const diffPng = await sharp(diff, {
    raw: { width: LARGURA_VISUAL, height: ALTURA_VISUAL, channels: 4 },
  })
    .png()
    .toBuffer();

  return {
    fracaoDiferente: pixelsDiferentes / totalPixels,
    pixelsDiferentes,
    totalPixels,
    mascaras,
    diffPng,
  };
}

/**
 * Par lado a lado para revisão humana e evidência: referência do Stitch à
 * esquerda, app à direita, faixa cinza de 16 px entre elas.
 */
export async function montarLadoALado(referencia: Buffer, app: Buffer): Promise<Buffer> {
  await lerBruta(referencia, 'referência do Stitch');
  await lerBruta(app, 'app');
  return sharp({
    create: {
      width: LARGURA_VISUAL * 2 + 16,
      height: ALTURA_VISUAL,
      channels: 4,
      background: '#666666',
    },
  })
    .composite([
      { input: referencia, left: 0, top: 0 },
      { input: app, left: LARGURA_VISUAL + 16, top: 0 },
    ])
    .png()
    .toBuffer();
}

export async function salvarArtefato(
  diretorio: string,
  nome: string,
  conteudo: Buffer | string,
): Promise<string> {
  await mkdir(diretorio, { recursive: true });
  const caminho = join(diretorio, nome);
  await writeFile(caminho, conteudo);
  return caminho;
}
