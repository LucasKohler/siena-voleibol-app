// Chamado pelo OpenNext (open-next.config.ts) no lugar de `next build`.
//
// O Next usa a raiz do repositório como base, porque web/ importa ../assets e
// ../styles, e por isso grava a saída em .next/standalone/web. O OpenNext toma
// como base a pasta do package-lock.json, que é web/, e procura a saída direto
// em .next/standalone. Aqui ela sobe um nível.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const web = path.resolve(import.meta.dirname, '..');
const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
// Sem as chaves do Google na API, o botão levaria a um erro. Para ligar, ver
// docs/hospedagem-cloudflare.md.
const env = { NEXT_PUBLIC_LOGIN_GOOGLE: 'desligado', ...process.env };
const { status } = spawnSync(process.execPath, [next, 'build'], { cwd: web, env, stdio: 'inherit' });
if (status !== 0) {
  process.exit(status ?? 1);
}

const saida = path.join(web, '.next', 'standalone');
const pasta = path.join(saida, path.basename(web));
const outras = readdirSync(saida).filter((nome) => nome !== path.basename(web));
if (!existsSync(pasta) || outras.length > 0) {
  console.error(`Saída inesperada do Next em ${saida}: ${outras.join(', ') || 'sem a pasta do site'}`);
  process.exit(1);
}
cpSync(pasta, saida, { recursive: true });
rmSync(pasta, { recursive: true });
