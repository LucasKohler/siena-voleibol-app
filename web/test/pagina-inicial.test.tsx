import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import PaginaInicial from '../app/page';

describe('Página inicial', () => {
  it('mostra o escudo e o nome do clube', () => {
    render(<PaginaInicial />);

    expect(screen.getByAltText('Escudo do A.E. Siena Voleibol')).toBeInTheDocument();
    expect(screen.getByText('A.E. Siena Voleibol')).toBeInTheDocument();
  });
});
