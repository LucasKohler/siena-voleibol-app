import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { metadata } from '../app/layout';
import manifest from '../app/manifest';

// O npm test roda com o diretório atual em web/.
const raizPublica = join(process.cwd(), 'public');

function dimensoesDoPng(caminho: string): { largura: number; altura: number } {
  const png = readFileSync(caminho);
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return { largura: png.readUInt32BE(16), altura: png.readUInt32BE(20) };
}

describe('Manifest do PWA', () => {
  it('conteúdo do manifest', () => {
    const conteudo = manifest();

    expect(conteudo).toMatchObject({
      name: 'A.E. Siena Voleibol',
      short_name: 'Siena',
      lang: 'pt-BR',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#F7F3EF',
      theme_color: '#F7F3EF',
    });

    const icones = conteudo.icons ?? [];
    expect(icones).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sizes: '192x192', type: 'image/png' }),
        expect.objectContaining({ sizes: '512x512', type: 'image/png' }),
      ]),
    );
    expect(
      icones.some((icone) => icone.sizes === '512x512' && icone.purpose?.includes('maskable')),
    ).toBe(true);
  });

  it('ícones servidos no tamanho declarado', () => {
    const icones = manifest().icons ?? [];
    expect(icones.length).toBeGreaterThan(0);

    for (const icone of icones) {
      expect(icone.type).toBe('image/png');
      const [largura, altura] = (icone.sizes ?? '').split('x').map(Number);
      expect(dimensoesDoPng(join(raizPublica, icone.src))).toEqual({ largura, altura });
    }
  });

  it('ícone para iOS', () => {
    const icones = metadata.icons as { apple?: string } | undefined;
    const caminho = icones?.apple;
    if (!caminho) throw new Error('Ícone para iOS não declarado');

    expect(caminho).toBe('/icons/icon-180.png');
    expect(dimensoesDoPng(join(raizPublica, caminho))).toEqual({
      largura: 180,
      altura: 180,
    });
  });
});
