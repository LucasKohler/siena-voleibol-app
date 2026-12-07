import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaLogin from '../app/login/page';

// Testes da tela A02 durante a pausa do "Limite de tentativas com recuperação
// automática" (spec autenticacao, design D3/D7). O contrato esperado de 5.2 é:
//
//   - a página real de A02 continua exibindo identificador, senha, "Entrar" e a
//     recuperação de senha em /recuperar-senha (A20 acessível);
//   - quando POST /api/auth/login responde 429 com Retry-After inteiro em
//     segundos, A02 mostra a espera com esse número (por exemplo, "37
//     segundos") em um alerta, em vez da mensagem genérica de credenciais;
//   - a tela segue utilizável e o link para A20 continua visível.
//
// A conta, a sessão e as respostas abaixo são sintéticas; a API não é chamada
// de verdade.

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  }),
  usePathname: () => '/login',
  useSearchParams: () => new URLSearchParams(),
}));

const mensagemGenerica = 'E-mail, telefone ou senha incorretos.';

type Chamada = { url: string; init?: RequestInit };

const chamadas: Chamada[] = [];

function responderPausa(segundos: number) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      chamadas.push({ url: String(entrada), init });
      return new Response(
        JSON.stringify({
          error: { code: 'too_many_attempts', message: 'muitas tentativas' },
        }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': String(segundos),
          },
        },
      );
    }),
  );
}

async function preencherEEnviar() {
  const usuario = userEvent.setup();
  await usuario.type(
    screen.getByLabelText('E-mail ou telefone'),
    'atleta.teste@siena.invalid',
  );
  await usuario.type(screen.getByLabelText('Senha'), 'Siena@2026');
  await usuario.click(screen.getByRole('button', { name: 'Entrar' }));
}

beforeEach(() => {
  chamadas.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('a API não deveria ser chamada neste cenário');
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('A02 durante a pausa do limite de tentativas', () => {
  it('mostra a espera do 429 com o Retry-After em vez da falha genérica', async () => {
    responderPausa(37);

    render(<PaginaLogin />);
    await preencherEEnviar();

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/37\s*segundos/i);
    expect(alerta).toHaveTextContent(/muitas tentativas|tente novamente|aguarde/i);
    expect(alerta).not.toHaveTextContent(mensagemGenerica);

    // A tela segue utilizável depois da pausa.
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument();

    await waitFor(() => expect(chamadas).toHaveLength(1));
    const url = new URL(chamadas[0].url, window.location.origin);
    expect(url.pathname).toBe('/api/auth/login');
    expect(chamadas[0].init?.method).toBe('POST');
  });

  it('mantém a recuperação de senha (A20) acessível durante a espera', async () => {
    responderPausa(37);

    render(<PaginaLogin />);
    await preencherEEnviar();

    await screen.findByText((conteudo: string) => /37\s*segundos/i.test(conteudo));

    const recuperar = screen.getByRole('link', { name: 'Esqueci minha senha' });
    expect(recuperar).toHaveAttribute('href', '/recuperar-senha');
    expect(recuperar).toBeVisible();
  });
});
