import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaLogin from '../app/login/page';

// Testes da tela A02 (spec autenticacao → "Credenciais locais e política de
// senha", design D1/D7) e do contrato esperado de 4.2 em web/app/login/:
//
//   - web/app/login/page.tsx exporta o componente cliente que renderiza A02
//     conforme a referência screens/a02-login/Login.html;
//   - a tela tem um único campo identificador, rotulado "E-mail ou telefone",
//     o campo "Senha", o botão "Entrar", o botão "Continuar com Google" e o
//     link "Esqueci minha senha" para /recuperar-senha;
//   - o envio faz POST de mesma origem para /api/auth/login com JSON
//     {"identifier", "password"} e Content-Type: application/json, sem
//     credentials: 'omit'; o Next encaminha /api/* para a API;
//   - 401 mostra UMA mensagem genérica, em um elemento com role="alert",
//     igual para identificador desconhecido e senha incorreta
//     ("E-mail, telefone ou senha incorretos.") e mantém A02 utilizável;
//   - 200 não mostra a falha genérica; o destino por papel/status fica para
//     15.2.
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

type Papel = 'athlete' | 'coach' | 'admin';
type StatusDaConta = 'pending_approval' | 'active' | 'rejected';

type EstadoDaSessao = {
  user_id: string;
  role: Papel;
  status: StatusDaConta;
};

type CorpoDeErro = {
  error: {
    code: string;
    message: string;
  };
};

type Chamada = { url: string; init?: RequestInit };

const chamadas: Chamada[] = [];

const mensagemGenerica = 'E-mail, telefone ou senha incorretos.';

function responder(status: number, corpo?: EstadoDaSessao | CorpoDeErro) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      chamadas.push({ url: String(entrada), init });
      return new Response(corpo === undefined ? null : JSON.stringify(corpo), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

function falhaDeCredenciais() {
  responder(401, {
    error: { code: 'invalid_credentials', message: 'credenciais inválidas' },
  });
}

async function preencherEEnviar(identificador: string, senha: string) {
  const usuario = userEvent.setup();
  await usuario.type(screen.getByLabelText('E-mail ou telefone'), identificador);
  await usuario.type(screen.getByLabelText('Senha'), senha);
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

describe('Tela de login A02', () => {
  it('mostra identificador, senha, entrada com Google e recuperação', () => {
    render(<PaginaLogin />);

    expect(
      screen.getByRole('heading', { name: 'Entrar no Siena' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail ou telefone')).toBeInTheDocument();
    expect(screen.getByLabelText('Senha')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Continuar com Google' }),
    ).toBeInTheDocument();

    const recuperar = screen.getByRole('link', { name: 'Esqueci minha senha' });
    expect(recuperar).toHaveAttribute('href', '/recuperar-senha');
  });

  it.each([
    { tipo: 'e-mail', identificador: 'atleta.teste@siena.invalid' },
    { tipo: 'telefone', identificador: '(51) 99812-4407' },
  ])('envia $tipo para o login de mesma origem', async ({ identificador }) => {
    responder(200, {
      user_id: '11111111-1111-1111-1111-111111111111',
      role: 'athlete',
      status: 'active',
    });

    render(<PaginaLogin />);
    await preencherEEnviar(identificador, 'Siena@2026');

    await waitFor(() => expect(chamadas).toHaveLength(1));
    const chamada = chamadas[0];

    const url = new URL(chamada.url, window.location.origin);
    expect(url.pathname).toBe('/api/auth/login');
    expect(url.origin).toBe(window.location.origin);
    expect(chamada.init?.method).toBe('POST');
    // O padrão do fetch já envia cookies na mesma origem; 'include' também
    // serve. Só 'omit' impediria a sessão emitida pela API.
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');

    const cabecalhos = new Headers(chamada.init?.headers);
    expect(cabecalhos.get('content-type')).toContain('application/json');
    const corpo = JSON.parse(String(chamada.init?.body)) as {
      identifier: string;
      password: string;
    };
    expect(corpo.password).toBe('Siena@2026');
    if (identificador.includes('@')) {
      expect(corpo.identifier).toBe(identificador);
    } else {
      // A tela pode enviar o telefone formatado; o servidor normaliza para
      // E.164. Os dígitos precisam ser os mesmos.
      expect(corpo.identifier.replace(/\D/g, '')).toBe(
        identificador.replace(/\D/g, ''),
      );
    }

    // O destino por papel/status chega em 15.2; aqui só a falha genérica não
    // pode aparecer quando a API aceita as credenciais.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    {
      caso: 'identificador desconhecido',
      identificador: 'nao.existe@siena.invalid',
      senha: 'Siena@2026',
    },
    {
      caso: 'senha incorreta',
      identificador: 'atleta.teste@siena.invalid',
      senha: 'Siena@2027',
    },
  ])('mostra a mesma falha genérica em $caso', async ({ identificador, senha }) => {
    falhaDeCredenciais();

    render(<PaginaLogin />);
    await preencherEEnviar(identificador, senha);

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(mensagemGenerica);
    expect(alerta).not.toHaveTextContent(identificador);
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument();
  });
});
