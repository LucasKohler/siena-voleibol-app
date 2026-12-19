import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Botao } from '../botao';

function classes(elemento: HTMLElement): string[] {
  return elemento.className.split(' ').filter(Boolean);
}

describe('Botão', () => {
  it('variante primária usa formato bloco por padrão', () => {
    render(<Botao variante="primario">Eu vou</Botao>);

    const botao = screen.getByRole('button', { name: 'Eu vou' });

    expect(classes(botao)).toEqual(
      expect.arrayContaining(['bg-carmim-600', 'text-on-primary', 'min-h-[44px]', 'siena-press']),
    );
    expect(classes(botao)).toContain('rounded-md');
    expect(classes(botao)).not.toContain('rounded-full');
  });

  it('formato pílula usa rounded-full', () => {
    render(
      <Botao variante="primario" formato="pilula">
        Eu vou
      </Botao>,
    );

    const botao = screen.getByRole('button', { name: 'Eu vou' });

    expect(classes(botao)).toContain('rounded-full');
    expect(classes(botao)).not.toContain('rounded-md');
    expect(classes(botao)).toEqual(
      expect.arrayContaining(['bg-carmim-600', 'text-on-primary', 'min-h-[44px]', 'siena-press']),
    );
  });

  it('botão desabilitado', async () => {
    const aoClicar = vi.fn();
    const usuario = userEvent.setup();
    render(
      <Botao variante="primario" disabled onClick={aoClicar}>
        Eu vou
      </Botao>,
    );

    const botao = screen.getByRole('button', { name: 'Eu vou' });
    await usuario.click(botao);

    expect(botao).toHaveAttribute('disabled');
    expect(aoClicar).not.toHaveBeenCalled();
  });

  it('botão carregando', async () => {
    const aoClicar = vi.fn();
    const usuario = userEvent.setup();
    render(
      <Botao variante="primario" carregando onClick={aoClicar}>
        Eu vou
      </Botao>,
    );

    const botao = screen.getByRole('button', { name: 'Eu vou' });
    await usuario.click(botao);

    expect(botao).toHaveAttribute('aria-busy', 'true');
    expect(botao).toHaveAttribute('disabled');
    expect(aoClicar).not.toHaveBeenCalled();
  });

  it('variantes secundária e fantasma, com ícone antes do rótulo', () => {
    const { rerender } = render(
      <Botao variante="secundario" icone="check">
        Vou treinar
      </Botao>,
    );

    const secundario = screen.getByRole('button', { name: 'Vou treinar' });
    expect(classes(secundario)).toEqual(
      expect.arrayContaining(['bg-surface-container', 'border', 'border-outline', 'rounded-md']),
    );
    expect(screen.getByText('check')).toHaveClass('material-symbols-outlined');

    rerender(<Botao variante="fantasma">Não vou</Botao>);

    const fantasma = screen.getByRole('button', { name: 'Não vou' });
    expect(classes(fantasma)).toContain('siena-press');
    expect(classes(fantasma)).toContain('rounded-md');
    expect(classes(fantasma).some((classe) => classe.startsWith('bg-'))).toBe(false);
  });
});
