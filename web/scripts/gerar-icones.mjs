// Gera os ícones do PWA a partir do escudo da raiz (design D9).
// Uso: npm run icones, na pasta web/.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const FUNDO = '#F7F3EF';
const PROPORCAO_ESCUDO = 0.6;
const TAMANHOS = [180, 192, 512];

const raizWeb = fileURLToPath(new URL('..', import.meta.url));
const origem = path.join(raizWeb, '..', 'assets', 'images', 'escudo_ae_siena.png');
const destino = path.join(raizWeb, 'public', 'icons');

await mkdir(destino, { recursive: true });

for (const lado of TAMANHOS) {
  const ladoEscudo = Math.round(lado * PROPORCAO_ESCUDO);
  const deslocamento = Math.round((lado - ladoEscudo) / 2);

  const escudo = await sharp(origem)
    .resize(ladoEscudo, ladoEscudo, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();

  await sharp({
    create: {
      width: lado,
      height: lado,
      channels: 3,
      background: FUNDO,
    },
  })
    .composite([{ input: escudo, top: deslocamento, left: deslocamento }])
    .png()
    .toFile(path.join(destino, `icon-${lado}.png`));
}

console.log('Ícones gerados em public/icons.');
