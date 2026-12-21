import { render, screen, within } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BarraInferior } from '../barra-inferior';

vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/'),
}));

const ROTAS_DO_ATLETA = [
  '/inicio',
  '/agenda',
  '/treino',
  '/convocacoes',
  '/cobrancas',
];

const ROTAS_DO_ADMIN = [
  '/admin',
  '/admin/agenda',
  '/admin/treinos',
  '/admin/convocacoes',
  '/admin/financeiro',
];

function barra() {
  return screen.getByRole('navigation', { name: 'Navegação principal' });
}

// itensIndisponiveis devolve as posições sem link, na ordem em que aparecem.
function itensIndisponiveis(): HTMLElement[] {
  return Array.from(
    barra().querySelectorAll<HTMLElement>('[aria-disabled="true"]'),
  );
}

function rotuloDoItem(item: HTMLElement): string {
  return item.querySelector('.font-label')?.textContent ?? '';
}

beforeEach(() => {
  vi.mocked(usePathname).mockReturnValue('/');
});

describe('Barra inferior', () => {
  it('itens do atleta', () => {
    render(
      <BarraInferior
        variante="atleta"
        modulosDisponiveis={ROTAS_DO_ATLETA}
      />,
    );

    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      ROTAS_DO_ATLETA,
    );

    ['Início', 'Agenda', 'Treino', 'Convocações', 'Cobranças'].forEach(
      (nome, indice) => {
        expect(within(links[indice]).getByText(nome)).toBeInTheDocument();
      },
    );

    expect(itensIndisponiveis()).toHaveLength(0);
  });

  it('itens do admin', () => {
    render(
      <BarraInferior variante="admin" modulosDisponiveis={ROTAS_DO_ADMIN} />,
    );

    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      ROTAS_DO_ADMIN,
    );

    ['Painel', 'Agenda', 'Treinos', 'Convocações', 'Financeiro'].forEach(
      (nome, indice) => {
        expect(within(links[indice]).getByText(nome)).toBeInTheDocument();
      },
    );

    expect(itensIndisponiveis()).toHaveLength(0);
  });

  it('item ativo', () => {
    vi.mocked(usePathname).mockReturnValue('/agenda');
    const { rerender } = render(
      <BarraInferior
        variante="atleta"
        modulosDisponiveis={ROTAS_DO_ATLETA}
      />,
    );

    const agenda = screen.getByRole('link', { name: 'Agenda' });
    expect(agenda).toHaveAttribute('aria-current', 'page');
    expect(agenda).toHaveClass('text-carmim-600');

    const ativos = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page');
    expect(ativos).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Início' })).toHaveClass(
      'text-on-surface-variant',
    );

    // O Painel só ativa na rota exata: /admin/treinos marca só Treinos.
    vi.mocked(usePathname).mockReturnValue('/admin/treinos');
    rerender(
      <BarraInferior variante="admin" modulosDisponiveis={ROTAS_DO_ADMIN} />,
    );

    const treinos = screen.getByRole('link', { name: 'Treinos' });
    const painel = screen.getByRole('link', { name: 'Painel' });
    expect(treinos).toHaveAttribute('aria-current', 'page');
    expect(treinos).toHaveClass('text-carmim-600');
    expect(painel).not.toHaveAttribute('aria-current');
    expect(painel).toHaveClass('text-on-surface-variant');
  });

  it('mantém Início e Painel ativos nas telas auxiliares', () => {
    const { rerender } = render(
      <BarraInferior
        variante="atleta"
        modulosDisponiveis={ROTAS_DO_ATLETA}
      />,
    );

    for (const rota of [
      '/clube',
      '/clube/membros/atleta/11111111-1111-1111-1111-111111111111',
      '/notificacoes',
      '/meu-perfil',
    ]) {
      vi.mocked(usePathname).mockReturnValue(rota);
      rerender(
        <BarraInferior
          variante="atleta"
          modulosDisponiveis={ROTAS_DO_ATLETA}
        />,
      );

      expect(
        screen.getByRole('link', { name: 'Início' }),
        rota,
      ).toHaveAttribute('aria-current', 'page');
      expect(barra().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    }

    for (const rota of ['/admin/cadastros', '/admin/notificacoes']) {
      vi.mocked(usePathname).mockReturnValue(rota);
      rerender(
        <BarraInferior variante="admin" modulosDisponiveis={ROTAS_DO_ADMIN} />,
      );

      expect(
        screen.getByRole('link', { name: 'Painel' }),
        rota,
      ).toHaveAttribute('aria-current', 'page');
      expect(barra().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    }
  });

  it('indicador de pendência', () => {
    render(
      <BarraInferior
        variante="atleta"
        modulosDisponiveis={ROTAS_DO_ATLETA}
        pendencias={{ '/cobrancas': true }}
      />,
    );

    const cobrancas = screen.getByRole('link', {
      name: 'Cobranças, com pendência',
    });
    expect(cobrancas).toHaveAttribute('href', '/cobrancas');

    const pontos = cobrancas.querySelectorAll('.bg-carmim-600');
    expect(pontos).toHaveLength(1);
    expect(pontos[0]).toHaveClass('rounded-full');

    expect(
      screen.getByRole('link', { name: 'Início' }).querySelector(
        '.bg-carmim-600',
      ),
    ).toBeNull();
  });

  it('na Change 3 só Início navega e os outros quatro itens ficam indisponíveis', () => {
    render(<BarraInferior variante="atleta" modulosDisponiveis={['/inicio']} />);

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Início');
    expect(links[0]).toHaveAttribute('href', '/inicio');

    const indisponiveis = itensIndisponiveis();
    expect(indisponiveis.map(rotuloDoItem)).toEqual([
      'Agenda',
      'Treino',
      'Convocações',
      'Cobranças',
    ]);

    for (const item of indisponiveis) {
      expect(item.tagName).toBe('SPAN');
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item.textContent).toMatch(/indisponível nesta versão/i);
      expect(item.querySelector('a')).toBeNull();
    }

    for (const rota of ['/agenda', '/treino', '/convocacoes', '/cobrancas']) {
      expect(barra().querySelector(`a[href="${rota}"]`)).toBeNull();
    }
  });

  it('na Change 3 só Painel navega e os outros quatro itens ficam indisponíveis', () => {
    render(<BarraInferior variante="admin" modulosDisponiveis={['/admin']} />);

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Painel');
    expect(links[0]).toHaveAttribute('href', '/admin');

    const indisponiveis = itensIndisponiveis();
    expect(indisponiveis.map(rotuloDoItem)).toEqual([
      'Agenda',
      'Treinos',
      'Convocações',
      'Financeiro',
    ]);

    for (const item of indisponiveis) {
      expect(item.textContent).toMatch(/indisponível nesta versão/i);
      expect(item.querySelector('a')).toBeNull();
    }

    for (const rota of [
      '/admin/agenda',
      '/admin/treinos',
      '/admin/convocacoes',
      '/admin/financeiro',
    ]) {
      expect(barra().querySelector(`a[href="${rota}"]`)).toBeNull();
    }
  });

  it('não marca item ativo nem pendência em módulo ainda indisponível', () => {
    vi.mocked(usePathname).mockReturnValue('/cobrancas');
    render(
      <BarraInferior
        variante="atleta"
        modulosDisponiveis={['/inicio']}
        pendencias={{ '/cobrancas': true }}
      />,
    );

    expect(barra().querySelectorAll('[aria-current="page"]')).toHaveLength(0);
    expect(barra().querySelector('.bg-carmim-600')).toBeNull();
    expect(screen.queryByText(/com pendência/)).toBeNull();
  });

  it('fixa a barra no fim da coluna com área segura para o conteúdo rolar até o fim', () => {
    render(
      <BarraInferior
        variante="atleta"
        modulosDisponiveis={ROTAS_DO_ATLETA}
      />,
    );

    expect(barra()).toHaveClass('sticky', 'bottom-0', 'mt-auto');
    expect(barra().className).toContain(
      'pb-[calc(8px+env(safe-area-inset-bottom))]',
    );

    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveClass('min-h-[44px]');
    }
  });

  it('mantém tabIndex=0 explícito nos links para foco por teclado no WebKit móvel', () => {
    render(
      <BarraInferior
        variante="atleta"
        modulosDisponiveis={ROTAS_DO_ATLETA}
      />,
    );

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(ROTAS_DO_ATLETA.length);
    for (const link of links) {
      expect(link).toHaveAttribute('tabindex', '0');
    }
  });
});
