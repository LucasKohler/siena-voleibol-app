import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Card } from '../card';

function classes(elemento: HTMLElement): string[] {
  return elemento.className.split(' ').filter(Boolean);
}

describe('Card', () => {
  it('card padrão usa raio Stitch, superfície e borda', () => {
    render(<Card>Próximo treino</Card>);

    const card = screen.getByText('Próximo treino');

    expect(classes(card)).toEqual(
      expect.arrayContaining(['bg-surface-container', 'border', 'border-outline', 'rounded-lg']),
    );
    expect(classes(card)).not.toContain('rounded-full');
    expect(classes(card).some((classe) => classe.startsWith('shadow'))).toBe(false);
  });

  it('card de destaque', () => {
    render(<Card variante="destaque">Próximo treino</Card>);

    const card = screen.getByText('Próximo treino');

    expect(classes(card)).toEqual(
      expect.arrayContaining(['bg-noite', 'text-on-secondary', 'rounded-lg']),
    );
  });

  it('renderiza com o elemento pedido', () => {
    render(<Card as="section">Próximo treino</Card>);

    expect(screen.getByText('Próximo treino').tagName).toBe('SECTION');
  });
});
