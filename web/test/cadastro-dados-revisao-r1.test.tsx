import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaCadastroDados from '../app/cadastro/dados/page';

// Revisão R1 do PR #38 — cobertura da data de nascimento em A04.
// Depois de uma data válida já aceita (14/03/1998), apagar o campo ou trocá-lo
// por uma data inexistente (31/02/1998) precisa limpar o estado enviado e
// impedir o POST /api/cadastro/dados. Sem isso, uma regressão que mantivesse o
// ISO anterior passaria despercebida pela suíte original.

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  empurrar: vi.fn(),
  substituir: vi.fn(),
  chamadas: [] as Chamada[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: cenario.empurrar,
    replace: cenario.substituir,
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/cadastro/dados',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

function chamadasDoPost(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => (chamada.init?.method ?? 'GET').toUpperCase() === 'POST',
  );
}

beforeEach(() => {
  cenario.empurrar.mockReset();
  cenario.substituir.mockReset();
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        return new Response(
          JSON.stringify({ stage: 'dados', name: 'Atleta Revisão R1' }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (url.pathname === '/api/cadastro/dados' && metodo === 'POST') {
        return new Response(JSON.stringify({ stage: 'categoria' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`chamada inesperada em A04: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function preencherComDataValida() {
  render(<PaginaCadastroDados />);
  const usuario = userEvent.setup();
  const nome = await screen.findByLabelText('Nome completo');
  expect(nome).toHaveValue('Atleta Revisão R1');
  const campoData = screen.getByLabelText('Data de nascimento');
  await usuario.type(campoData, '14031998');
  expect(campoData).toHaveValue('14/03/1998');
  await usuario.selectOptions(
    screen.getByLabelText('Posição principal'),
    'Levantador',
  );
  return { usuario, campoData };
}

describe('A04 · revisão R1 da data de nascimento', () => {
  it('bloqueia o envio quando a data já aceita é apagada', async () => {
    const { usuario, campoData } = await preencherComDataValida();

    await usuario.clear(campoData);
    expect(campoData).toHaveValue('');

    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/data de nascimento|data válida/i);
    expect(chamadasDoPost()).toHaveLength(0);
    expect(cenario.empurrar).not.toHaveBeenCalled();
  });

  it('bloqueia o envio quando a data já aceita é trocada por 31/02/1998', async () => {
    const { usuario, campoData } = await preencherComDataValida();

    fireEvent.change(campoData, { target: { value: '31/02/1998' } });

    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/data de nascimento|data válida/i);
    expect(chamadasDoPost()).toHaveLength(0);
    expect(cenario.empurrar).not.toHaveBeenCalled();
  });
});
