import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const raizWeb = process.cwd();

describe('gate visual local das telas', () => {
  it('o script telas:captura está no package.json e o arquivo existe', () => {
    const pacote = JSON.parse(readFileSync(join(raizWeb, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pacote.scripts['telas:captura']).toBe('node scripts/capturar-telas.mjs');
    const script = readFileSync(join(raizWeb, 'scripts', 'capturar-telas.mjs'), 'utf8');
    expect(script).toContain('manifesto.json');
    expect(script).toContain('--somente-publicas');
  });

  it('as suítes de A12 e A20 não pulam quando o componente não importa', () => {
    const pix = readFileSync(join(raizWeb, 'test', 'pix.test.tsx'), 'utf8');
    const recuperacao = readFileSync(join(raizWeb, 'test', 'recuperacao-senha.test.tsx'), 'utf8');
    expect(pix).not.toMatch(/describe\.skipIf/);
    expect(recuperacao).not.toMatch(/describe\.skipIf/);
    expect(pix).toContain("describe('A12 · Pagar com PIX'");
    expect(recuperacao).toContain("describe('A20 · Recuperar senha'");
  });

  it('o manifesto visual continua com 31 baselines para o gate', () => {
    const manifesto = JSON.parse(
      readFileSync(join(raizWeb, 'e2e', 'visual', 'baselines', 'manifesto.json'), 'utf8'),
    ) as { totalBaselines: number; baselines: unknown[] };
    expect(manifesto.totalBaselines).toBe(31);
    expect(manifesto.baselines).toHaveLength(31);
  });
});
