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

/**
 * Diz se o seletor existe dentro do bloco `@layer <camada>` do CSS gerado.
 */
function estaNaCamada(css: string, camada: string, seletor: string): boolean {
  let encontrado = false;
  postcss.parse(css).walkAtRules('layer', (atRule) => {
    if (atRule.params.trim() !== camada) return;
    atRule.walkRules((regra) => {
      if (regra.selector === seletor) encontrado = true;
    });
  });
  return encontrado;
}

let cssGerado = '';

beforeAll(async () => {
  const globals = readFileSync(caminhoGlobals, 'utf8');
  // Ainda não há componente usando essas classes: o teste as declara na fonte.
  const comClassesDoTeste = `${globals}
@source inline("bg-carmim-600");
@source inline("rounded");
@source inline("rounded-sm");
@source inline("rounded-md");
@source inline("rounded-lg");
@source inline("rounded-xl");
@source inline("rounded-full");
@source inline("text-[18px]");
`;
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
    expect(valorDaUtilidade(cssGerado, 'rounded-xl', 'border-radius')?.toLowerCase()).toBe('18px');
  });

  it('raios de borda seguem a escala reta do Stitch', () => {
    expect(valorDaUtilidade(cssGerado, 'rounded-sm', 'border-radius')?.toLowerCase()).toBe('8px');
    expect(valorDaUtilidade(cssGerado, 'rounded', 'border-radius')?.toLowerCase()).toBe('10px');
    expect(valorDaUtilidade(cssGerado, 'rounded-md', 'border-radius')?.toLowerCase()).toBe('10px');
    expect(valorDaUtilidade(cssGerado, 'rounded-lg', 'border-radius')?.toLowerCase()).toBe('14px');
    expect(valorDaUtilidade(cssGerado, 'rounded-xl', 'border-radius')?.toLowerCase()).toBe('18px');
    expect(valorDaUtilidade(cssGerado, 'rounded-full', 'border-radius')?.toLowerCase()).toBe(
      '9999px',
    );
  });

  it('classes de motion disponíveis', () => {
    expect(cssGerado).toContain('.siena-press');
    expect(cssGerado).toContain('.siena-sheet-panel');
    expect(cssGerado).toContain('.siena-toast');
    expect(cssGerado).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });

  it('ícones do Material Symbols entram na camada base, abaixo das utilidades', () => {
    // Sem camada, o font-size fixo de 24px venceria text-[18px]/text-[20px].
    expect(estaNaCamada(cssGerado, 'base', '.material-symbols-outlined')).toBe(true);
    expect(estaNaCamada(cssGerado, 'utilities', '.text-\\[18px\\]')).toBe(true);
  });
});
