import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast, type OpcoesToast } from '../toast';

function Disparador({ opcoes, rotulo }: { opcoes: OpcoesToast; rotulo: string }) {
  const { mostrar } = useToast();
  return (
    <button type="button" onClick={() => mostrar(opcoes)}>
      {rotulo}
    </button>
  );
}

function montar(opcoes: OpcoesToast, rotulo = 'Disparar toast') {
  return render(
    <ToastProvider>
      <Disparador opcoes={opcoes} rotulo={rotulo} />
    </ToastProvider>,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Toast', () => {
  it('Toast anunciado', () => {
    montar({ mensagem: 'Código PIX copiado' });
    fireEvent.click(screen.getByRole('button', { name: 'Disparar toast' }));

    const regiao = screen.getByRole('status');
    expect(regiao).toHaveAttribute('aria-live', 'polite');
    expect(regiao).toHaveTextContent('Código PIX copiado');
    expect(regiao).toHaveClass('siena-toast', 'bg-noite', 'text-on-primary');
  });

  it('Sumiço automático', () => {
    vi.useFakeTimers();
    montar({ mensagem: 'Código PIX copiado' });
    fireEvent.click(screen.getByRole('button', { name: 'Disparar toast' }));

    act(() => {
      vi.advanceTimersByTime(2399);
    });
    expect(screen.getByText('Código PIX copiado')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('Ação do toast', () => {
    const aoAcionar = vi.fn();
    montar({
      mensagem: 'Presença confirmada',
      acao: { rotulo: 'Alterar', aoAcionar },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Disparar toast' }));

    fireEvent.click(screen.getByRole('button', { name: 'Alterar' }));

    expect(aoAcionar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('Um toast por vez', () => {
    render(
      <ToastProvider>
        <Disparador opcoes={{ mensagem: 'Primeiro toast' }} rotulo="Disparar primeiro" />
        <Disparador opcoes={{ mensagem: 'Segundo toast' }} rotulo="Disparar segundo" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Disparar primeiro' }));
    expect(screen.getByText('Primeiro toast')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Disparar segundo' }));

    expect(screen.queryByText('Primeiro toast')).not.toBeInTheDocument();
    expect(screen.getByText('Segundo toast')).toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});
