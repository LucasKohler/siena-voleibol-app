import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../components/ui/toast';
import {
  esperarCriterioAtendido,
  esperarCriterioPendente,
} from './ajuda-senha';

// Testes do requisito "Recuperação de senha assistida em A20" (spec
// autenticacao → "Recuperação de senha assistida em A20"; design D4 e tela
// A20) e do contrato esperado de 14.2 em
// web/app/recuperar-senha/page.tsx:
//
//   - sem segredo no fragmento, A20 orienta o contato direto com a
//     administração do clube e oferece o retorno a A02 (/login), sem
//     formulário de senha e sem chamar a API;
//   - com "#acesso=<segredo>", A20 mostra o formulário "Nova senha" com os
//     quatro critérios da política (nove caracteres, uma maiúscula, um número
//     e um símbolo), lê o segredo do fragmento e o envia somente no corpo do
//     POST /api/auth/recuperacao, de mesma origem e sem cache, junto da senha;
//   - senha que não atende à política é apontada no cliente, sem POST;
//   - em 200, A20 confirma a troca e oferece "Voltar ao login" para A02;
//   - em 410 "recovery_invalid" (acesso vencido, usado ou substituído), A20
//     orienta a contatar a administração e não apresenta sucesso;
//   - um #acesso recebido por hashchange depois da montagem abre o formulário e
//     sai da URL, e um novo link na mesma aba após 410 troca o segredo sem
//     reutilizar a senha ou o token anterior;
//   - cada critério de senha anuncia por texto se está atendido ou não.
//
// A página muda de estado conforme o fragmento, então o teste ajusta
// window.location antes de renderizar. A API é sintética e não é chamada de
// verdade. O import é dinâmico porque o arquivo só nasce em 14.2; antes disso
// o teste "A20 existe" falha com asserção e os demais cenários ficam
// aguardando a página, sem quebrar a compilação do web.

const CAMINHO_DA_PAGINA_A20 = ['..', 'app', 'recuperar-senha', 'page'].join('/');
const CAMINHO_DO_CONSUMO = '/api/auth/recuperacao';
const TOKEN_SINTETICO = 'segredo-de-recuperacao-sintetico';
const TOKEN_NOVO = 'segredo-de-recuperacao-sintetico-novo';
const CRITERIOS_DA_SENHA = [
  'Pelo menos 9 caracteres',
  'Letra maiúscula',
  'Um número',
  'Um símbolo',
];

let PaginaA20: ComponentType | null = null;
try {
  const modulo = (await import(/* @vite-ignore */ CAMINHO_DA_PAGINA_A20)) as {
    default?: ComponentType;
  };
  PaginaA20 = modulo.default ?? null;
} catch {
  PaginaA20 = null;
}

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  statusDoConsumo: 200,
  codigoDoErro: 'recovery_invalid',
  chamadas: [] as Chamada[],
  substituidoPor: undefined as string | undefined,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: (destino: string) => {
      cenario.substituidoPor = destino;
    },
    replace: (destino: string) => {
      cenario.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/recuperar-senha',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function chamadasDeConsumo(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      (chamada.init?.method ?? 'GET') === 'POST' &&
      urlDaChamada(chamada).pathname === CAMINHO_DO_CONSUMO,
  );
}

function renderA20() {
  if (PaginaA20 === null) {
    throw new Error('web/app/recuperar-senha/page.tsx ainda não existe');
  }
  return render(
    <ToastProvider>
      <PaginaA20 />
    </ToastProvider>,
  );
}

function abrirComSegredo(segredo = TOKEN_SINTETICO) {
  window.history.replaceState(
    null,
    '',
    `/recuperar-senha#acesso=${segredo}`,
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/recuperar-senha');
  cenario.statusDoConsumo = 200;
  cenario.codigoDoErro = 'recovery_invalid';
  cenario.chamadas.length = 0;
  cenario.substituidoPor = undefined;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const chamada = { url: String(entrada), init };
      cenario.chamadas.push(chamada);
      const url = urlDaChamada(chamada);
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === CAMINHO_DO_CONSUMO && metodo === 'POST') {
        if (cenario.statusDoConsumo !== 200) {
          return resposta(
            {
              error: {
                code: cenario.codigoDoErro,
                message:
                  'Link vencido, já usado ou substituído. Procure a administração do clube.',
              },
            },
            cenario.statusDoConsumo,
          );
        }
        return resposta({ status: 'ok' });
      }

      return resposta(
        { error: { code: 'not_found', message: 'rota sintética desconhecida' } },
        404,
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('A20 existe no app', () => {
  it('web/app/recuperar-senha/page.tsx é uma página cliente', () => {
    expect(
      PaginaA20,
      'a tela A20 deve existir em web/app/recuperar-senha/page.tsx',
    ).not.toBeNull();
  });
});

describe.skipIf(PaginaA20 === null)('A20 · Recuperar senha', () => {
  it('sem segredo orienta o contato com a administração e volta ao login', () => {
    renderA20();

    expect(
      screen.getByRole('heading', { name: 'Recuperar senha' }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/administração do clube/i).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Nova senha')).not.toBeInTheDocument();

    const voltar = screen
      .getAllByRole('link', { name: /voltar ao login/i })
      .map((link) => link.getAttribute('href'));
    expect(voltar).toContain('/login');
    expect(cenario.chamadas).toHaveLength(0);
  });

  it('com segredo pede a nova senha e envia o token só no corpo do POST', async () => {
    abrirComSegredo();
    renderA20();

    expect(
      await screen.findByLabelText('Nova senha'),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/9 caracteres|nove caracteres/i).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/maiúscula/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/número/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/símbolo/i).length).toBeGreaterThan(0);

    const usuario = userEvent.setup();
    await usuario.type(screen.getByLabelText('Nova senha'), 'Siena@2027');
    await usuario.click(
      screen.getByRole('button', { name: /salvar nova senha/i }),
    );

    await waitFor(() => {
      expect(chamadasDeConsumo()).toHaveLength(1);
    });
    const chamada = chamadasDeConsumo()[0];
    const url = urlDaChamada(chamada);

    expect(url.pathname).toBe(CAMINHO_DO_CONSUMO);
    expect(url.search).toBe('');
    expect(chamada.init?.method).toBe('POST');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials).toBe('same-origin');
    expect(new Headers(chamada.init?.headers).get('Content-Type')).toBe(
      'application/json',
    );
    expect(JSON.parse(String(chamada.init?.body))).toEqual({
      token: TOKEN_SINTETICO,
      password: 'Siena@2027',
    });
    expect(String(chamada.init?.body)).not.toContain('?token');
    expect(url.href).not.toContain(TOKEN_SINTETICO);

    expect(
      await screen.findByText(/senha.*(alterada|atualizada|salva)/i),
    ).toBeInTheDocument();
    const voltar = screen
      .getAllByRole('link', { name: /voltar ao login/i })
      .map((link) => link.getAttribute('href'));
    expect(voltar).toContain('/login');
  });

  it('aponta o critério faltante antes de enviar', async () => {
    abrirComSegredo();
    renderA20();

    const usuario = userEvent.setup();
    await usuario.type(await screen.findByLabelText('Nova senha'), 'Siena@20');
    await usuario.click(
      screen.getByRole('button', { name: /salvar nova senha/i }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /9 caracteres|nove caracteres/i,
    );
    expect(chamadasDeConsumo()).toHaveLength(0);
  });

  it('acesso vencido, usado ou substituído orienta a contatar a administração', async () => {
    cenario.statusDoConsumo = 410;
    abrirComSegredo();
    renderA20();

    const usuario = userEvent.setup();
    await usuario.type(
      await screen.findByLabelText('Nova senha'),
      'Siena@2027',
    );
    await usuario.click(
      screen.getByRole('button', { name: /salvar nova senha/i }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /administração|admin/i,
    );
    expect(
      screen.queryByText(/senha.*(alterada|atualizada|salva)/i),
    ).not.toBeInTheDocument();
    const voltar = screen
      .getAllByRole('link', { name: /voltar ao login/i })
      .map((link) => link.getAttribute('href'));
    expect(voltar).toContain('/login');
  });

  it('anuncia por texto cada critério de senha atendido ou pendente', async () => {
    abrirComSegredo();
    renderA20();

    const campo = await screen.findByLabelText('Nova senha');
    for (const criterio of CRITERIOS_DA_SENHA) {
      esperarCriterioPendente(criterio);
    }

    const usuario = userEvent.setup();
    await usuario.type(campo, 'Siena');

    esperarCriterioPendente('Pelo menos 9 caracteres');
    esperarCriterioAtendido('Letra maiúscula');
    esperarCriterioPendente('Um número');
    esperarCriterioPendente('Um símbolo');

    await usuario.type(campo, '@2027');

    for (const criterio of CRITERIOS_DA_SENHA) {
      esperarCriterioAtendido(criterio);
    }
  });

  it('recebe um acesso por hashchange já montada e limpa o fragmento', async () => {
    renderA20();

    expect(screen.queryByLabelText('Nova senha')).not.toBeInTheDocument();

    await act(async () => {
      window.history.replaceState(
        null,
        '',
        `/recuperar-senha#acesso=${TOKEN_SINTETICO}`,
      );
      window.dispatchEvent(new Event('hashchange'));
    });

    expect(await screen.findByLabelText('Nova senha')).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe(''));
  });

  it('aceita outro link depois de 410 sem reutilizar senha ou token', async () => {
    abrirComSegredo(TOKEN_SINTETICO);
    renderA20();

    const usuario = userEvent.setup();
    const campo = await screen.findByLabelText('Nova senha');
    await usuario.type(campo, 'Siena@2027');

    cenario.statusDoConsumo = 410;
    await usuario.click(
      screen.getByRole('button', { name: /salvar nova senha/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /administração|admin/i,
    );

    cenario.statusDoConsumo = 200;
    await act(async () => {
      window.history.replaceState(
        null,
        '',
        `/recuperar-senha#acesso=${TOKEN_NOVO}`,
      );
      window.dispatchEvent(new Event('hashchange'));
    });

    const campoNovo = await screen.findByLabelText('Nova senha');
    expect(campoNovo).toHaveValue('');

    await usuario.type(campoNovo, 'Siena@2028');
    await usuario.click(
      screen.getByRole('button', { name: /salvar nova senha/i }),
    );

    await waitFor(() => expect(chamadasDeConsumo()).toHaveLength(2));
    const segunda = chamadasDeConsumo()[1];
    const corpo = JSON.parse(String(segunda.init?.body)) as {
      token: string;
      password: string;
    };
    expect(corpo).toEqual({
      token: TOKEN_NOVO,
      password: 'Siena@2028',
    });
    expect(corpo.token).not.toBe(TOKEN_SINTETICO);
    await waitFor(() => expect(window.location.hash).toBe(''));
  });
});
