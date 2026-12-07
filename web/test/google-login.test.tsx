import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaLogin from '../app/login/page';

// Testes da "Entrada com Google" em A02 (spec autenticacao → Entrada com
// Google, design D1/D7) e do contrato esperado de 6.2 em web/app/login/:
//
//   - o botão "Continuar com Google" fica habilitado e é o submit de um
//     formulário próprio, de mesma origem, com action /api/auth/google/start e
//     method="post"; a navegação é do formulário, sem fetch que siga o redirect
//     entre origens nem senha/identificador no mesmo formulário;
//   - o retorno do callback em erro chega como /login?erro=google e A02 mostra
//     uma orientação para voltar ao login, em um elemento role="alert", sem
//     repetir code, state, token ou qualquer detalhe do retorno;
//   - a tela segue utilizável, com identificador, senha, "Entrar" e a
//     recuperação de senha visíveis.
//
// A sessão, a conta e o provedor abaixo são sintéticos; a API não é chamada de
// verdade.

const estadoDaUrl = vi.hoisted(() => ({
  params: new URLSearchParams(),
}));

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
  useSearchParams: () => estadoDaUrl.params,
}));

type Chamada = { url: string; init?: RequestInit };

const chamadas: Chamada[] = [];

function botaoDoGoogle() {
  return screen.getByRole('button', { name: 'Continuar com Google' });
}

function formularioDoGoogle() {
  const formulario = botaoDoGoogle().closest('form');
  if (!formulario) {
    throw new Error(
      'o botão "Continuar com Google" precisa ser submit de um formulário próprio',
    );
  }
  return formulario;
}

beforeEach(() => {
  estadoDaUrl.params = new URLSearchParams();
  window.history.replaceState({}, '', '/login');
  chamadas.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      chamadas.push({ url: String(entrada), init });
      throw new Error('o fluxo Google não pode ser iniciado por fetch');
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Entrada com Google em A02', () => {
  it('oferece o botão habilitado no formulário de mesma origem', () => {
    render(<PaginaLogin />);

    const botao = botaoDoGoogle();
    expect(botao).toBeEnabled();
    expect(botao).toHaveAttribute('type', 'submit');

    const formulario = formularioDoGoogle();
    expect(formulario).toHaveAttribute('action', '/api/auth/google/start');
    expect(formulario).toHaveAttribute('method', 'post');

    // A senha e o identificador ficam no formulário de login por senha; o
    // formulário do Google não envia credenciais locais.
    expect(formulario.querySelector('input[name="password"]')).toBeNull();
    expect(formulario.querySelector('input[name="identifier"]')).toBeNull();
  });

  it('navega pelo formulário, sem fetch que siga o redirect entre origens', async () => {
    const usuario = userEvent.setup();
    render(<PaginaLogin />);

    // A submissão real sairia da página; o listener só evita a navegação do
    // jsdom e permite verificar que nenhum fetch foi feito.
    formularioDoGoogle().addEventListener('submit', (evento) => {
      evento.preventDefault();
    });

    await usuario.click(botaoDoGoogle());

    expect(chamadas).toHaveLength(0);
  });

  it('orienta a voltar ao login quando o retorno traz erro=google', async () => {
    estadoDaUrl.params = new URLSearchParams({
      erro: 'google',
      code: 'codigo-secreto-sintetico',
      state: 'estado-secreto-sintetico',
    });
    // A tela pode ler o retorno pelo hook do Next ou pela URL do navegador;
    // os dois caminhos veem o mesmo erro.
    window.history.replaceState(
      {},
      '',
      '/login?erro=google&code=codigo-secreto-sintetico&state=estado-secreto-sintetico',
    );

    render(<PaginaLogin />);

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/google/i);
    expect(alerta).toHaveTextContent(/não foi possível|volte ao login|tente novamente/i);

    // Os valores do retorno não podem ser repetidos na tela.
    expect(alerta).not.toHaveTextContent('codigo-secreto-sintetico');
    expect(alerta).not.toHaveTextContent('estado-secreto-sintetico');

    // A02 continua utilizável depois do erro.
    expect(screen.getByLabelText('E-mail ou telefone')).toBeVisible();
    expect(screen.getByLabelText('Senha')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Esqueci minha senha' }),
    ).toHaveAttribute('href', '/recuperar-senha');
  });

  it('não mostra o alerta de Google quando o retorno não traz erro', () => {
    render(<PaginaLogin />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
