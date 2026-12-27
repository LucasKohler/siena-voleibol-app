import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// O npm test roda com o diretório atual em web/.
const raizWeb = process.cwd();
const pastasIgnoradas = new Set(['node_modules', '.next', '.open-next', '.wrangler', 'coverage']);

function listarArquivos(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((entrada) => {
    const caminho = join(pasta, entrada.name);
    if (!entrada.isDirectory()) return [caminho];
    return pastasIgnoradas.has(entrada.name) ? [] : listarArquivos(caminho);
  });
}

const arquivos = listarArquivos(raizWeb);
const caminhoRelativo = (arquivo: string) => relative(raizWeb, arquivo).replaceAll('\\', '/');

describe('Fonte única de tokens e motion', () => {
  it('não há configuração do Tailwind dentro de web/', () => {
    const configuracoes = arquivos
      .filter((arquivo) => /^tailwind\.config\.(js|cjs|mjs|ts)$/.test(basename(arquivo)))
      .map(caminhoRelativo);
    expect(configuracoes).toEqual([]);
  });

  it('não há cópia da paleta Siena nem das regras siena-*', () => {
    const copias = arquivos
      .filter((arquivo) => arquivo.endsWith('.css'))
      .filter((arquivo) => {
        const conteudo = readFileSync(arquivo, 'utf8');
        return conteudo.includes('#B3122E') || /\.siena-(press|sheet-panel|toast)\b/.test(conteudo);
      })
      .map(caminhoRelativo);
    expect(copias).toEqual([]);
  });
});
