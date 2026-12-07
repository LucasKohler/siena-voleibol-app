import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaCadastroAcesso from '../app/cadastro/acesso/page';
import {
  esperarCriterioAtendido,
  esperarCriterioPendente,
} from './ajuda-senha';

// Testes da tela A03 (spec onboarding-atleta → "Cadastro do atleta em quatro
// etapas", design D1/D7 e screens/a03-cadastro-acesso/CadastroAcesso.html) e do
// contrato esperado de 9.2 em web/app/cadastro/acesso/page.tsx:
//
//   - a página exporta o componente cliente de A03, com "Crie seu acesso",
//     os campos "E-mail ou telefone", "Segundo contato (opcional)", "Criar
//     senha" e "Confirmar senha", a indicação dos quatro critérios da política
//     aprovada (nove caracteres, maiúscula, número e símbolo, todos exigidos) e
//     a ação "Continuar";
//   - "Cadastrar com Google" é submit de um formulário próprio, de mesma
//     origem, com action /api/auth/google/start e method="post", sem
//     identificador ou senha no mesmo formulário;
//   - o envio válido faz POST de mesma origem para /api/cadastro/acesso com
//     JSON {"identifier","secondary_identifier","password"} e segue para
//     /cadastro/dados;
//   - senhas divergentes ou fora da política são barradas no cliente, com
//     orientação em role="alert", sem chamar a API;
//   - 422 da API mantém A03 utilizável com a orientação; 409 de identificador
//     já registrado orienta a entrar em /login sem navegar automaticamente;
//   - cada critério de senha anuncia por texto se está atendido ou não, sem
//     depender da cor.
//
// A conta, a sessão e as respostas abaixo são sintéticas; a API não é chamada
// de verdade.

const CRITERIOS_DA_SENHA = [
  'Pelo menos 9 caracteres',
  'Letra maiúscula',
  'Um número',
  'Um símbolo',
];

const cenario = vi.hoisted(() => ({
  empurrar: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: cenario.empurrar,
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/cadastro/acesso',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

type Chamada = { url: string; init?: RequestInit };

const chamadas: Chamada[] = [];

function responder(status: number, corpo?: unknown) {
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

async function preencher(
  identificador = 'atleta.cadastro@siena.invalid',
  senha = 'Siena@2026',
  confirmacao = senha,
) {
  const usuario = userEvent.setup();
  await usuario.type(
    screen.getByLabelText('E-mail ou telefone'),
    identificador,
  );
  await usuario.type(screen.getByLabelText('Criar senha'), senha);
  await usuario.type(screen.getByLabelText('Confirmar senha'), confirmacao);
}

beforeEach(() => {
  cenario.empurrar.mockReset();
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

describe('Cadastro A03 · acesso', () => {
  it('mostra os campos, a política aprovada e a alternativa Google', () => {
    render(<PaginaCadastroAcesso />);

    expect(
      screen.getByRole('heading', { name: 'Crie seu acesso' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail ou telefone')).toBeInTheDocument();
    expect(
      screen.getByLabelText('Segundo contato (opcional)'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Criar senha')).toBeInTheDocument();
    expect(screen.getByLabelText('Confirmar senha')).toBeInTheDocument();

    expect(screen.getByText(/9.*caracteres/i)).toBeVisible();
    expect(screen.getByText('Letra maiúscula')).toBeVisible();
    expect(screen.getByText('Um número')).toBeVisible();
    const simbolo = screen.getByText(/símbolo/i);
    expect(simbolo).toBeVisible();
    expect(simbolo).not.toHaveTextContent(/opcional/i);

    expect(
      screen.getByRole('button', { name: 'Continuar' }),
    ).toBeInTheDocument();

    const google = screen.getByRole('button', {
      name: 'Cadastrar com Google',
    });
    const formulario = google.closest('form');
    if (!formulario) {
      throw new Error(
        'o botão "Cadastrar com Google" precisa ser submit de um formulário próprio',
      );
    }
    expect(formulario).toHaveAttribute('action', '/api/auth/google/start');
    expect(formulario).toHaveAttribute('method', 'post');
    expect(formulario.querySelector('input[name="password"]')).toBeNull();
    expect(formulario.querySelector('input[name="identifier"]')).toBeNull();
  });

  it('anuncia por texto cada critério de senha atendido ou pendente', async () => {
    render(<PaginaCadastroAcesso />);

    for (const criterio of CRITERIOS_DA_SENHA) {
      esperarCriterioPendente(criterio);
    }

    const usuario = userEvent.setup();
    const senha = screen.getByLabelText('Criar senha');
    await usuario.type(senha, 'Siena');

    esperarCriterioPendente('Pelo menos 9 caracteres');
    esperarCriterioAtendido('Letra maiúscula');
    esperarCriterioPendente('Um número');
    esperarCriterioPendente('Um símbolo');

    await usuario.type(senha, '@2026');

    for (const criterio of CRITERIOS_DA_SENHA) {
      esperarCriterioAtendido(criterio);
    }
  });

  it('envia o acesso local pela mesma origem e segue para A04', async () => {
    responder(200, { stage: 'dados' });

    render(<PaginaCadastroAcesso />);
    const usuario = userEvent.setup();
    await usuario.type(
      screen.getByLabelText('E-mail ou telefone'),
      'atleta.cadastro@siena.invalid',
    );
    await usuario.type(
      screen.getByLabelText('Segundo contato (opcional)'),
      '(51) 99812-4407',
    );
    await usuario.type(screen.getByLabelText('Criar senha'), 'Siena@2026');
    await usuario.type(
      screen.getByLabelText('Confirmar senha'),
      'Siena@2026',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

    await waitFor(() => expect(chamadas).toHaveLength(1));
    const chamada = chamadas[0];
    const url = new URL(chamada.url, window.location.origin);
    expect(url.pathname).toBe('/api/cadastro/acesso');
    expect(url.origin).toBe(window.location.origin);
    expect(chamada.init?.method).toBe('POST');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');

    const cabecalhos = new Headers(chamada.init?.headers);
    expect(cabecalhos.get('content-type')).toContain('application/json');
    const corpo = JSON.parse(String(chamada.init?.body)) as {
      identifier: string;
      secondary_identifier?: string;
      password: string;
    };
    expect(corpo.identifier).toBe('atleta.cadastro@siena.invalid');
    // A tela pode enviar o telefone formatado; a API normaliza para E.164.
    expect(corpo.secondary_identifier?.replace(/\D/g, '')).toMatch(
      /^(55)?51998124407$/,
    );
    expect(corpo.password).toBe('Siena@2026');

    expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/dados');
  });

  it('não chama a API quando as senhas não coincidem', async () => {
    render(<PaginaCadastroAcesso />);
    await preencher(
      'atleta.cadastro@siena.invalid',
      'Siena@2026',
      'Siena@2027',
    );
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Continuar' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/não coincidem/i);
    expect(chamadas).toHaveLength(0);
    expect(cenario.empurrar).not.toHaveBeenCalled();
  });

  it('barra a senha fora da política antes de chamar a API', async () => {
    render(<PaginaCadastroAcesso />);
    await preencher('atleta.cadastro@siena.invalid', 'Siena2026', 'Siena2026');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Continuar' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/senha|símbolo|maiúscula|número|9/i);
    expect(chamadas).toHaveLength(0);
    expect(cenario.empurrar).not.toHaveBeenCalled();
  });

  it('mantém A03 utilizável quando a API recusa a senha', async () => {
    responder(422, {
      error: { code: 'invalid_password', message: 'senha fora da política' },
    });

    render(<PaginaCadastroAcesso />);
    await preencher();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Continuar' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/senha|política|critério/i);
    expect(cenario.empurrar).not.toHaveBeenCalled();
    expect(screen.getByLabelText('E-mail ou telefone')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeVisible();
  });

  it('orienta a entrar quando o identificador já está registrado', async () => {
    responder(409, {
      error: {
        code: 'identifier_in_use',
        message: 'identificador já registrado',
      },
    });

    render(<PaginaCadastroAcesso />);
    await preencher();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Continuar' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/já|existe|em uso|cadastrad/i);
    expect(cenario.empurrar).not.toHaveBeenCalled();

    const entrar = screen.getByRole('link', { name: 'Entrar' });
    expect(entrar).toHaveAttribute('href', '/login');
  });

  it('inicia o Google pelo formulário, sem fetch', async () => {
    render(<PaginaCadastroAcesso />);

    const botao = screen.getByRole('button', {
      name: 'Cadastrar com Google',
    });
    const formulario = botao.closest('form');
    if (!formulario) {
      throw new Error(
        'o botão "Cadastrar com Google" precisa ser submit de um formulário próprio',
      );
    }
    formulario.addEventListener('submit', (evento) => {
      evento.preventDefault();
    });

    await userEvent.setup().click(botao);

    expect(chamadas).toHaveLength(0);
    expect(cenario.empurrar).not.toHaveBeenCalled();
  });
});
