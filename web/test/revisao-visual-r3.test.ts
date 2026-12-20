import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { lerRevisaoGit } from '../e2e/visual/capturar';
import { restaurarAcumulando } from '../e2e/visual/restauracao';
import { lerRevisaoGitEm } from '../e2e/visual/revisao-git';

const temporarios: string[] = [];

function criarTemporario(): string {
  const dir = mkdtempSync(join(tmpdir(), 'siena-r3-'));
  temporarios.push(dir);
  return dir;
}

afterEach(() => {
  while (temporarios.length > 0) {
    const dir = temporarios.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('revisão Git em worktree', () => {
  it('lê o SHA do HEAD com .git de worktree apontando para gitdir absoluto', () => {
    const shaUnitario = '5bf1d19bd878de63ad9a77da4dfa61f177ed25c0';
    const base = criarTemporario();
    const repo = join(base, 'repo');
    const common = join(repo, '.git');
    const gitdir = join(common, 'worktrees', 'wt');
    const worktree = join(base, 'wt');
    mkdirSync(join(common, 'refs', 'heads'), { recursive: true });
    mkdirSync(gitdir, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(common, 'refs', 'heads', 'main'), `${shaUnitario}\n`);
    writeFileSync(join(gitdir, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(gitdir, 'commondir'), '../..\n');
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitdir.replace(/\\/g, '/')}\n`);

    expect(lerRevisaoGitEm(worktree)).toBe(shaUnitario);
  });

  it('resolve o HEAD real do repositório da execução', () => {
    const revisao = lerRevisaoGit();
    expect(revisao).toMatch(/^[0-9a-f]{40}$/);
    expect(revisao).not.toContain('não identificada');
  });
});

describe('restauração dos nascimentos de A10', () => {
  it('tenta todas as contas e lança os erros acumulados ao final', async () => {
    const chamadas: string[] = [];
    const erro = await restaurarAcumulando(
      [{ chave: 'primeira' }, { chave: 'segunda' }, { chave: 'terceira' }],
      (item) => item.chave,
      async (item) => {
        chamadas.push(item.chave);
        if (item.chave !== 'segunda') {
          throw new Error(`falhou ${item.chave}`);
        }
      },
    ).catch((capturado: unknown) => capturado);

    expect(chamadas).toEqual(['primeira', 'segunda', 'terceira']);
    expect(erro).toBeInstanceOf(AggregateError);
    const agregado = erro as AggregateError;
    expect(agregado.errors).toHaveLength(2);
    expect(String(agregado.errors[0])).toContain('primeira');
    expect(String(agregado.errors[1])).toContain('terceira');
  });
});

describe('baselines visuais da R3', () => {
  const raizWeb = process.cwd();
  const dirBaselines = join(raizWeb, 'e2e', 'visual', 'baselines');

  it('A10 tem máscaras dos nomes de mês e datas voláteis e hash coerente', () => {
    const caminhoMascaras = join(dirBaselines, 'a10-agenda-aniversarios--mascaras.json');
    const conteudoMascaras = readFileSync(caminhoMascaras, 'utf8');
    const arquivo = JSON.parse(conteudoMascaras) as {
      mascaras: Array<{ rotulo: string; x: number; y: number; width: number; height: number }>;
    };
    expect(arquivo.mascaras.length).toBeGreaterThanOrEqual(5);
    expect(
      arquivo.mascaras.some((m) => /mês|mes/i.test(m.rotulo)),
    ).toBe(true);
    expect(
      arquivo.mascaras.some((m) => /dia|data/i.test(m.rotulo)),
    ).toBe(true);
    for (const mascara of arquivo.mascaras) {
      expect(mascara.width).toBeGreaterThan(0);
      expect(mascara.height).toBeGreaterThan(0);
      expect(mascara.x).toBeGreaterThanOrEqual(0);
      expect(mascara.y).toBeGreaterThanOrEqual(0);
      expect(mascara.x + mascara.width).toBeLessThanOrEqual(390);
      expect(mascara.y + mascara.height).toBeLessThanOrEqual(844);
    }

    const revisao = JSON.parse(
      readFileSync(join(dirBaselines, 'a10-agenda-aniversarios--revisao.json'), 'utf8'),
    ) as { revisao: { revisaoGit: string; sha256Mascaras: string } };
    expect(revisao.revisao.revisaoGit).toMatch(/^[0-9a-f]{40}$/);
    expect(revisao.revisao.revisaoGit).not.toContain('HEAD ilegível');
    const hash = createHash('sha256')
      .update(conteudoMascaras.replace(/\r\n/g, '\n'))
      .digest('hex');
    expect(revisao.revisao.sha256Mascaras).toBe(hash);
  });

  it('não sobrou HEAD ilegível nas revisões nem no manifesto', () => {
    const arquivos = readdirSync(dirBaselines).filter(
      (nome) => nome.endsWith('--revisao.json') || nome === 'manifesto.json',
    );
    for (const arquivo of arquivos) {
      const conteudo = readFileSync(join(dirBaselines, arquivo), 'utf8');
      expect(conteudo, arquivo).not.toContain('HEAD ilegível');
    }
    expect(
      arquivos.filter((nome) => nome.endsWith('--revisao.json')),
      'devem existir 31 revisões de baseline',
    ).toHaveLength(31);
  });

  it('cada baseline real tem revisaoGit SHA-1 coerente entre revisão e manifesto', () => {
    const formatoSha1 = /^[0-9a-f]{40}$/;
    const manifesto = JSON.parse(
      readFileSync(join(dirBaselines, 'manifesto.json'), 'utf8'),
    ) as {
      totalBaselines: number;
      baselines: Array<{ id: string; revisao: { revisaoGit: string } }>;
    };
    expect(manifesto.totalBaselines).toBe(31);
    expect(manifesto.baselines).toHaveLength(31);
    const idsDoManifesto = manifesto.baselines.map((item) => item.id).sort();
    const idsDosArquivos = readdirSync(dirBaselines)
      .filter((nome) => nome.endsWith('--revisao.json'))
      .map((nome) => nome.replace(/--revisao\.json$/, ''))
      .sort();
    expect(idsDoManifesto).toEqual(idsDosArquivos);
    for (const baseline of manifesto.baselines) {
      expect(baseline.revisao.revisaoGit, baseline.id).toMatch(formatoSha1);
      const revisao = JSON.parse(
        readFileSync(join(dirBaselines, `${baseline.id}--revisao.json`), 'utf8'),
      ) as { id: string; revisao: { revisaoGit: string } };
      expect(revisao.id, baseline.id).toBe(baseline.id);
      expect(revisao.revisao.revisaoGit, baseline.id).toMatch(formatoSha1);
      expect(revisao.revisao.revisaoGit, baseline.id).toBe(
        baseline.revisao.revisaoGit,
      );
    }
  });
});
