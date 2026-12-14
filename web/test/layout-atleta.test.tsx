import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import LayoutDoAtleta from '../app/(atleta)/layout';

vi.mock('next/navigation', () => ({
  usePathname: () => '/inicio',
}));

// A barra é sticky, não fixed: ela ocupa o próprio espaço no fim da coluna.
// Assim o último conteúdo rola até ficar visível acima dela e a área segura do
// aparelho é respeitada pelo padding inferior.
describe('Layout do atleta', () => {
  it('mantém a barra no fim da coluna depois do conteúdo', () => {
    const html = renderToStaticMarkup(
      <LayoutDoAtleta>
        <main>
          <p>Conteúdo da Home</p>
        </main>
      </LayoutDoAtleta>,
    );
    const documento = new DOMParser().parseFromString(html, 'text/html');

    const coluna = documento.body.firstElementChild;
    if (coluna === null) throw new Error('Coluna do layout não encontrada');
    const classesDaColuna = coluna.getAttribute('class')?.split(' ') ?? [];
    expect(classesDaColuna).toEqual(
      expect.arrayContaining(['flex', 'min-h-dvh', 'w-full', 'flex-col']),
    );

    const conteudo = coluna.querySelector('main');
    const barra = coluna.querySelector('nav[aria-label="Navegação principal"]');
    if (conteudo === null || barra === null) {
      throw new Error('Conteúdo ou barra inferior ausente');
    }

    expect(conteudo.nextElementSibling).toBe(barra);
    expect(barra.querySelector('main')).toBeNull();

    const classesDaBarra = barra.getAttribute('class')?.split(' ') ?? [];
    expect(classesDaBarra).toEqual(
      expect.arrayContaining(['sticky', 'bottom-0', 'mt-auto']),
    );
    expect(classesDaBarra).toContain(
      'pb-[calc(8px+env(safe-area-inset-bottom))]',
    );
  });

  it('entrega Início, Agenda, Treino, Convocações e Cobranças como links, sem posição futura', () => {
    const html = renderToStaticMarkup(
      <LayoutDoAtleta>
        <main>Conteúdo</main>
      </LayoutDoAtleta>,
    );
    const documento = new DOMParser().parseFromString(html, 'text/html');
    const barra = documento.querySelector(
      'nav[aria-label="Navegação principal"]',
    );
    if (barra === null) throw new Error('Barra inferior ausente');

    const links = Array.from(barra.querySelectorAll('a'));
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/inicio',
      '/agenda',
      '/treino',
      '/convocacoes',
      '/cobrancas',
    ]);
    expect(
      links.find((link) => link.getAttribute('href') === '/convocacoes')
        ?.textContent,
    ).toContain('Convocações');

    const indisponiveis = barra.querySelectorAll('[aria-disabled="true"]');
    expect(indisponiveis).toHaveLength(0);
  });
});
