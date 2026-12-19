import { render, screen } from '@testing-library/react';
import { notFound } from 'next/navigation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PaginaCatalogo from '../app/catalogo/page';
import { ToastProvider } from '../components/ui/toast';

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  usePathname: vi.fn(() => '/catalogo'),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('Catálogo de componentes', () => {
  it('Catálogo em produção', () => {
    vi.stubEnv('NODE_ENV', 'production');

    expect(() => PaginaCatalogo()).toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it('renderiza em desenvolvimento', () => {
    vi.stubEnv('NODE_ENV', 'development');

    render(
      <ToastProvider>
        <PaginaCatalogo />
      </ToastProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Catálogo de componentes' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Normal' })).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: 'Pílula' })).toHaveLength(3);
    expect(screen.getByText('Próximo treino')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pagar com PIX' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disparar toast' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Cobranças, com pendência' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Financeiro, com pendência' })).toBeInTheDocument();

    const data = screen.getByLabelText('Data');
    expect(data).toHaveAttribute('type', 'text');
    expect(data).toHaveAttribute('placeholder', 'dd/mm/aaaa');
    const hora = screen.getByLabelText('Hora');
    expect(hora).toHaveAttribute('type', 'text');
    expect(hora).toHaveAttribute('placeholder', 'HHhMM');
  });
});
