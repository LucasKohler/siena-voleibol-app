import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

function lerTexto(caminho: string): string | null {
  try {
    return readFileSync(caminho, 'utf8');
  } catch {
    return null;
  }
}

function shaDaRef(dirGit: string, ref: string): string | null {
  const solta = lerTexto(join(dirGit, ref))?.trim();
  if (solta && /^[0-9a-f]{40}$/.test(solta)) {
    return solta;
  }
  const commondir = lerTexto(join(dirGit, 'commondir'))?.trim();
  const base = commondir ? resolve(dirGit, commondir) : dirGit;
  const daSolta = lerTexto(join(base, ref))?.trim();
  if (daSolta && /^[0-9a-f]{40}$/.test(daSolta)) {
    return daSolta;
  }
  const packed = lerTexto(join(base, 'packed-refs')) ?? '';
  const nomeRef = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^([0-9a-f]{40}) ${nomeRef}$`, 'm').exec(packed)?.[1] ?? null;
}

/**
 * SHA completo do HEAD quando legível (worktree comum ou ligada, com .git
 * em arquivo `gitdir:` absoluto ou relativo). Se a estrutura do .git não
 * resolver, tenta `git rev-parse HEAD`; por fim devolve a frase honesta em
 * vez de chutar.
 */
export function lerRevisaoGitEm(raizRepo: string): string {
  let dirGit: string | null = null;
  let motivo = 'sem .git legível';
  try {
    const entradaGit = join(raizRepo, '.git');
    if (statSync(entradaGit).isDirectory()) {
      dirGit = entradaGit;
    } else if (statSync(entradaGit).isFile()) {
      const conteudo = lerTexto(entradaGit) ?? '';
      const destino = /^gitdir:\s*(.+)$/m.exec(conteudo)?.[1]?.trim();
      if (!destino) {
        motivo = 'worktree sem gitdir legível';
      } else {
        dirGit = isAbsolute(destino) ? destino : resolve(raizRepo, destino);
      }
    }
  } catch {
    dirGit = null;
  }

  if (dirGit !== null) {
    const head = (lerTexto(join(dirGit, 'HEAD')) ?? '').trim();
    if (/^[0-9a-f]{40}$/.test(head)) {
      return head;
    }
    if (head.startsWith('ref:')) {
      const sha = shaDaRef(dirGit, head.slice(4).trim());
      if (sha) {
        return sha;
      }
      motivo = 'ref sem SHA legível';
    } else {
      motivo = 'HEAD ilegível';
    }
  }

  try {
    const saida = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: raizRepo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (/^[0-9a-f]{40}$/.test(saida)) {
      return saida;
    }
  } catch {
    // sem git disponível ou fora de um repositório: cai na frase honesta
  }

  return `não identificada (${motivo})`;
}
