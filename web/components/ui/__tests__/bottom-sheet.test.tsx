import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BottomSheet } from '../bottom-sheet';

function Exemplo({ aoFechar }: { aoFechar?: () => void }) {
  const [aberto, setAberto] = useState(false);

  function fechar() {
    aoFechar?.();
    setAberto(false);
  }

  return (
    <>
      <button type="button" onClick={() => setAberto(true)}>
        Abrir sheet
      </button>
      <BottomSheet aberto={aberto} titulo="Pagar com PIX" aoFechar={fechar}>
        <p>Mensalidade · Novembro</p>
        <button type="button">Confirmar</button>
      </BottomSheet>
    </>
  );
}

async function abrir(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Abrir sheet' }));
}

function scrim() {
  const elemento = document.querySelector<HTMLElement>('.siena-sheet-scrim');
  if (!elemento) throw new Error('Scrim não encontrado');
  return elemento;
}

describe('BottomSheet', () => {
  it('abertura acessível', async () => {
    const user = userEvent.setup();
    render(<Exemplo />);

    await abrir(user);

    const dialogo = screen.getByRole('dialog', { name: 'Pagar com PIX' });
    expect(dialogo).toHaveAttribute('aria-modal', 'true');
    expect(dialogo).toHaveAccessibleName('Pagar com PIX');
    expect(dialogo.contains(document.activeElement)).toBe(true);
  });

  it('fechar pelo botão, pelo scrim e pelo Esc', async () => {
    const user = userEvent.setup();
    const aoFechar = vi.fn();
    render(<Exemplo aoFechar={aoFechar} />);

    await abrir(user);
    await user.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(aoFechar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    aoFechar.mockClear();
    await abrir(user);
    await user.click(scrim());
    expect(aoFechar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    aoFechar.mockClear();
    await abrir(user);
    await user.keyboard('{Escape}');
    expect(aoFechar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('prende o foco no painel e o devolve ao abridor', async () => {
    const user = userEvent.setup();
    render(<Exemplo />);
    const abridor = screen.getByRole('button', { name: 'Abrir sheet' });

    await user.click(abridor);

    const fechar = screen.getByRole('button', { name: 'Fechar' });
    expect(fechar).toHaveFocus();

    screen.getByRole('button', { name: 'Confirmar' }).focus();
    await user.tab();
    expect(fechar).toHaveFocus();

    await user.click(fechar);
    expect(abridor).toHaveFocus();
  });

  it('trava a rolagem do body enquanto aberto', async () => {
    const user = userEvent.setup();
    render(<Exemplo />);

    expect(document.body.style.overflow).toBe('');
    await abrir(user);
    expect(document.body.style.overflow).toBe('hidden');

    await user.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(document.body.style.overflow).toBe('');
  });

  it('fecha com Esc quando o foco está no body', async () => {
    const user = userEvent.setup();
    const aoFechar = vi.fn();
    render(<Exemplo aoFechar={aoFechar} />);

    await abrir(user);
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);

    await user.keyboard('{Escape}');

    expect(aoFechar).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Tab com foco no body vai para o primeiro focável do painel', async () => {
    const user = userEvent.setup();
    render(<Exemplo />);

    await abrir(user);
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);

    await user.tab();

    expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus();
  });
});
