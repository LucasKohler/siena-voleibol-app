// Gera a fonte de ícones só com os nomes de components/ui/icones-usados.ts
// (change servidor-sob-demanda, D8). Uso: npm run fonte-icones, na pasta web/.
// Precisa de rede; o build e o app usam o arquivo versionado.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ICONES_USADOS } from '../components/ui/icones-usados.ts';

const destino = fileURLToPath(new URL('../assets/fontes', import.meta.url));
// O Google Fonts só entrega .woff2 a um navegador que o aceite.
const NAVEGADOR =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

async function baixar(url) {
  const resposta = await fetch(url, { headers: { 'User-Agent': NAVEGADOR } });
  if (!resposta.ok) throw new Error(`${resposta.status} em ${url}`);
  return resposta;
}

// O serviço exige os nomes em ordem alfabética.
const icones = [...ICONES_USADOS].sort();
const css = await (
  await baixar(
    'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,400,0,0' +
      `&icon_names=${icones.join(',')}`,
  )
).text();
const arquivo = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\) format\('woff2'\)/.exec(css)?.[1];
if (!arquivo) throw new Error('o Google Fonts não devolveu um .woff2');
const fonte = Buffer.from(await (await baixar(arquivo)).arrayBuffer());
if (fonte.toString('latin1', 0, 4) !== 'wOF2') throw new Error('o arquivo baixado não é .woff2');

await mkdir(destino, { recursive: true });
await writeFile(path.join(destino, 'icones.woff2'), fonte);
await writeFile(path.join(destino, 'icones.json'), `${JSON.stringify(icones, null, 2)}\n`);
console.log(`Fonte com ${icones.length} ícones gerada em assets/fontes (${fonte.length} bytes).`);
