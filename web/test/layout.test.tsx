import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import LayoutRaiz, { metadata, viewport } from '../app/layout';

describe('Layout raiz', () => {
  it('atributos do documento', () => {
    expect(viewport.width).toBe('device-width');
    expect(viewport.initialScale).toBe(1);
    expect(viewport.themeColor).toBe('#F7F3EF');
    expect(metadata.title).toBe('A.E. Siena Voleibol');
  });

  it('coluna mobile', () => {
    const html = renderToStaticMarkup(
      <LayoutRaiz>
        <p>Conteúdo</p>
      </LayoutRaiz>,
    );
    const documento = new DOMParser().parseFromString(html, 'text/html');

    expect(documento.documentElement.lang).toBe('pt-BR');

    const coluna = documento.querySelector('body > div');
    if (!coluna) throw new Error('Coluna do layout não encontrada');
    expect(coluna.getAttribute('class')?.split(' ')).toEqual(
      expect.arrayContaining(['min-h-dvh', 'w-full', 'max-w-[390px]', 'mx-auto', 'bg-surface']),
    );
  });
});
