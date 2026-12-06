import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import { beforeAll, describe, expect, it } from 'vitest';

// O npm test roda com o diretório atual em web/.
const caminhoGlobals = join(process.cwd(), 'app', 'globals.css');

/**
 * Lê o valor de uma declaração da utilidade, resolvendo `var(--token)` no tema
 * gerado. O Tailwind v4 pode emitir o valor direto ou por variável CSS.
 */
function valorDaUtilidade(css: string, classe: string, propriedade: string): string | undefined {
  const regra = new RegExp(`\\.${classe}\\s*\\{([^}]*)\\}`).exec(css);
  if (!regra) return undefined;
  const declaracao = new RegExp(`${propriedade}:\\s*([^;]+);`).exec(regra[1]);
  if (!declaracao) return undefined;
  const valor = declaracao[1].trim();
  const referencia = /^var\((--[\w-]+)\)$/.exec(valor);
  if (!referencia) return valor;
  const token = new RegExp(`${referencia[1]}:\\s*([^;]+);`).exec(css);
  return token?.[1].trim() ?? valor;
}

let cssGerado = '';

beforeAll(async () => {
  const globals = readFileSync(caminhoGlobals, 'utf8');
  // Ainda não há componente usando essas classes: o teste as declara na fonte.
  const comClassesDoTeste = `${globals}\n@source inline("bg-carmim-600");\n@source inline("rounded-xl");\n`;
  const resultado = await postcss([tailwindcss()]).process(comClassesDoTeste, {
    from: caminhoGlobals,
  });
  cssGerado = resultado.css;
}, 60_000);

describe('Fonte única de tokens e motion', () => {
  it('token da raiz chega ao CSS gerado', () => {
    expect(valorDaUtilidade(cssGerado, 'bg-carmim-600', 'background-color')?.toLowerCase()).toBe(
      '#b3122e',
    );
    expect(valorDaUtilidade(cssGerado, 'rounded-xl', 'border-radius')?.toLowerCase()).toBe('24px');
  });

  it('classes de motion disponíveis', () => {
    expect(cssGerado).toContain('.siena-press');
    expect(cssGerado).toContain('.siena-sheet-panel');
    expect(cssGerado).toContain('.siena-toast');
    expect(cssGerado).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
});
