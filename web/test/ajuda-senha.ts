import { screen } from '@testing-library/react';
import { expect } from 'vitest';

// Contrato de acessibilidade compartilhado por A03 e A20: cada critério da
// política de senha precisa anunciar, em texto, se está atendido ou não. A cor
// e o ícone decorativo não bastam para quem usa leitor de tela.
export function textoDoCriterioDeSenha(rotulo: string): string {
  const rotuloNaTela = screen.getByText(rotulo, { selector: 'span' });
  const item = rotuloNaTela.closest('li');
  if (item === null) {
    throw new Error(`o critério "${rotulo}" precisa ser um item de lista`);
  }
  return item.textContent ?? '';
}

export function esperarCriterioPendente(rotulo: string): void {
  expect(
    textoDoCriterioDeSenha(rotulo),
    `o critério "${rotulo}" precisa anunciar que não foi atendido`,
  ).toMatch(/não atendido/i);
}

export function esperarCriterioAtendido(rotulo: string): void {
  const texto = textoDoCriterioDeSenha(rotulo);
  expect(
    texto,
    `o critério "${rotulo}" não pode anunciar pendência quando atendido`,
  ).not.toMatch(/não atendido/i);
  expect(
    texto,
    `o critério "${rotulo}" precisa anunciar que foi atendido`,
  ).toMatch(/atendido/i);
}
