import { render, screen, within } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BarraInferior } from '../barra-inferior';

vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/'),
}));

beforeEach(() => {
  vi.mocked(usePathname).mockReturnValue('/');
});

describe('Barra inferior', () => {
  it('itens do atleta', () => {
    render(<BarraInferior variante="atleta" />);

    expect(screen.getByRole('navigation', { name: 'Navegação principal' })).toBeInTheDocument();

    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/inicio',
      '/agenda',
      '/treino',
      '/convocacoes',
      '/cobrancas',
    ]);

    ['Início', 'Agenda', 'Treino', 'Convocações', 'Cobranças'].forEach((nome, indice) => {
      expect(within(links[indice]).getByText(nome)).toBeInTheDocument();
    });
  });

  it('itens do admin', () => {
    render(<BarraInferior variante="admin" />);

    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/admin',
      '/admin/agenda',
      '/admin/treinos',
      '/admin/convocacoes',
      '/admin/financeiro',
    ]);

    ['Painel', 'Agenda', 'Treinos', 'Convocações', 'Financeiro'].forEach((nome, indice) => {
      expect(within(links[indice]).getByText(nome)).toBeInTheDocument();
    });
  });

  it('item ativo', () => {
    vi.mocked(usePathname).mockReturnValue('/agenda');
    const { rerender } = render(<BarraInferior variante="atleta" />);

    const agenda = screen.getByRole('link', { name: 'Agenda' });
    expect(agenda).toHaveAttribute('aria-current', 'page');
    expect(agenda).toHaveClass('text-carmim-600');

    const ativos = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page');
    expect(ativos).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Início' })).toHaveClass('text-on-surface-variant');

    // O Painel só ativa na rota exata: /admin/treinos marca só Treinos.
    vi.mocked(usePathname).mockReturnValue('/admin/treinos');
    rerender(<BarraInferior variante="admin" />);

    const treinos = screen.getByRole('link', { name: 'Treinos' });
    const painel = screen.getByRole('link', { name: 'Painel' });
    expect(treinos).toHaveAttribute('aria-current', 'page');
    expect(treinos).toHaveClass('text-carmim-600');
    expect(painel).not.toHaveAttribute('aria-current');
    expect(painel).toHaveClass('text-on-surface-variant');
  });

  it('indicador de pendência', () => {
    render(<BarraInferior variante="atleta" pendencias={{ '/cobrancas': true }} />);

    const cobrancas = screen.getByRole('link', { name: 'Cobranças, com pendência' });
    expect(cobrancas).toHaveAttribute('href', '/cobrancas');

    const pontos = cobrancas.querySelectorAll('.bg-carmim-600');
    expect(pontos).toHaveLength(1);
    expect(pontos[0]).toHaveClass('rounded-full');

    expect(screen.getByRole('link', { name: 'Início' }).querySelector('.bg-carmim-600')).toBeNull();
  });
});
