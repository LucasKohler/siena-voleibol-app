import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import LayoutRaiz from '../app/layout';

// O npm test roda com o diretório atual em web/.
const raizWeb = process.cwd();
const caminhoGlobals = join(raizWeb, 'app', 'globals.css');
const pastasIgnoradas = new Set(['node_modules', '.next', 'coverage']);
const extensoesInspecionadas = new Set(['.ts', '.tsx', '.css', '.mjs']);
const urlsDeTerceiros = /fonts\.googleapis\.com|fonts\.gstatic\.com|next\/font\/google/;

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

function listarArquivos(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((entrada) => {
    const caminho = join(pasta, entrada.name);
    if (!entrada.isDirectory()) return [caminho];
    return pastasIgnoradas.has(entrada.name) ? [] : listarArquivos(caminho);
  });
}

const caminhoRelativo = (arquivo: string) => relative(raizWeb, arquivo).replaceAll('\\', '/');

let htmlDoLayout = '';
let cssGerado = '';

beforeAll(async () => {
  htmlDoLayout = renderToStaticMarkup(
    createElement(LayoutRaiz, null, createElement('p', null, 'Conteúdo')),
  );
  const globals = readFileSync(caminhoGlobals, 'utf8');
  // O layout usa a classe, mas o teste a declara na fonte para não depender disso.
  const comClasseDoTeste = `${globals}\n@source inline("font-body");\n`;
  const resultado = await postcss([tailwindcss()]).process(comClasseDoTeste, {
    from: caminhoGlobals,
  });
  cssGerado = resultado.css;
}, 60_000);

describe('Tipografia e ícones servidos pelo próprio app', () => {
  it('fonte aplicada no corpo', () => {
    const documento = new DOMParser().parseFromString(htmlDoLayout, 'text/html');
    expect(documento.body.getAttribute('class')?.split(/\s+/)).toEqual(
      expect.arrayContaining(['font-body']),
    );

    const familia = valorDaUtilidade(cssGerado, 'font-body', 'font-family');
    if (!familia) throw new Error('Utilidade .font-body não encontrada no CSS gerado');
    const familiaNormalizada = familia.replaceAll('"', '').replaceAll("'", '').trim();
    expect(familiaNormalizada.startsWith('Plus Jakarta Sans')).toBe(true);
  });

  it('sem fonte de terceiros', () => {
    expect(htmlDoLayout).not.toContain('fonts.googleapis.com');
    expect(htmlDoLayout).not.toContain('fonts.gstatic.com');

    const arquivos = ['app', 'components', 'lib']
      .flatMap((pasta) => listarArquivos(join(raizWeb, pasta)))
      .filter((arquivo) => extensoesInspecionadas.has(extname(arquivo)));
    const comFonteDeTerceiros = arquivos
      .filter((arquivo) => urlsDeTerceiros.test(readFileSync(arquivo, 'utf8')))
      .map(caminhoRelativo);
    expect(comFonteDeTerceiros).toEqual([]);
  });
});
