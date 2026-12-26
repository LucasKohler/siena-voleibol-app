import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ICONES_USADOS } from '@/components/ui/icones-usados';

// O npm test roda com o diretório atual em web/.
const fontes = join(process.cwd(), 'assets', 'fontes');

describe('Fonte de ícones reduzida', () => {
  it('foi gerada com a lista atual', () => {
    const gerados: unknown = JSON.parse(readFileSync(join(fontes, 'icones.json'), 'utf8'));
    expect(gerados, 'a lista mudou: rode `npm run fonte-icones` em web/').toEqual(
      [...ICONES_USADOS].sort(),
    );
  });

  it('tem no máximo 60 KB', () => {
    expect(statSync(join(fontes, 'icones.woff2')).size).toBeLessThanOrEqual(60 * 1024);
  });

  it('é a única fonte de ícones do CSS do app', () => {
    const globals = readFileSync(join(process.cwd(), 'app', 'globals.css'), 'utf8');
    const icones = readFileSync(join(process.cwd(), 'app', 'icones.css'), 'utf8');
    expect(globals).toContain('@import "./icones.css" layer(base);');
    expect(globals).not.toContain('material-symbols/');
    expect(icones).toContain('url("../assets/fontes/icones.woff2")');
  });
});
