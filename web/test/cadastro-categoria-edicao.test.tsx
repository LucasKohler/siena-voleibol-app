import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaCadastroCategoria from '../app/cadastro/categoria/page';

// Testes da correção de categoria em A05 aberta por A06 (spec onboarding-atleta
// → "Corrigir a categoria enquanto pendente" e "Edição concorrente com decisão
// do admin"; design D2/D7), com o contrato esperado de 10.2:
//
//   - a mesma página de A05 atende /cadastro/categoria?editar=1 em modo de
//     correção do atleta pendente;
//   - o modo de edição lê GET /api/cadastro/em-analise para carregar a ficha
//     atual, preseleciona a categoria vigente no catálogo e não pede as
//     credenciais de A03;
//   - o envio usa PUT /api/cadastro/categoria com {"category_id"} de mesma
//     origem e, no 200, volta a A06 (/cadastro/em-analise) conservando a mesma
//     solicitação;
//   - 409 "review_closed" mostra o conflito com a decisão administrativa e
//     oferece A06 sem sobrescrever a categoria; 401 pede nova autenticação e
//     encaminha ao login;
//   - 403 ao abrir ou ao salvar a correção não oferece retorno a A06: apresenta
//     o retorno seguro a / e a saída da conta.
//
// A conta, a sessão e as respostas abaixo são sintéticas; a API não é chamada
// de verdade.

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  empurrar: vi.fn(),
  substituir: vi.fn(),
  resumo: {
    user_id: '11111111-1111-1111-1111-111111111111',
    name: 'Atleta Em Análise Sintético',
    status: 'pending_approval',
    category_id: 'fem_comp',
    category_name: 'Feminino Competição',
    revision: 4,
  } as Record<string, unknown>,
  statusDoResumo: 200,
  respostaDoPut: {
    status: 200,
    corpo: {
      user_id: '11111111-1111-1111-1111-111111111111',
      name: 'Atleta Em Análise Sintético',
      status: 'pending_approval',
      category_id: 'fem_comp',
      category_name: 'Feminino Competição',
      revision: 5,
    },
  } as { status: number; corpo?: unknown },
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
  usePathname: () => '/cadastro/categoria',
  useSearchParams: () => new URLSearchParams('editar=1'),
  redirect: vi.fn(),
}));

const categorias = {
  categories: [
    {
      id: 'masc_comp',
      name: 'Masculino Competição',
      gender: 'male',
      level: 'competition',
      sort_order: 1,
    },
    {
      id: 'masc_base',
      name: 'Masculino Base',
      gender: 'male',
      level: 'base',
      sort_order: 2,
    },
    {
      id: 'fem_comp',
      name: 'Feminino Competição',
      gender: 'female',
      level: 'competition',
      sort_order: 3,
    },
    {
      id: 'fem_base',
      name: 'Feminino Base',
      gender: 'female',
      level: 'base',
      sort_order: 4,
    },
  ],
};

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function chamadasComMetodo(metodo: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => (chamada.init?.method ?? 'GET').toUpperCase() === metodo,
  );
}

function orientouPara(destino: string): boolean {
  const navegou = [...cenario.empurrar.mock.calls, ...cenario.substituir.mock.calls]
    .some(([alvo]) => alvo === destino);
  if (navegou) {
    return true;
  }
  return screen
    .queryAllByRole('link')
    .some((link) => link.getAttribute('href') === destino);
}

function linksParaAnalise(): HTMLElement[] {
  return screen
    .queryAllByRole('link')
    .filter((link) => link.getAttribute('href') === '/cadastro/em-analise');
}

function chamadasDeLogout(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      (chamada.init?.method ?? 'GET').toUpperCase() === 'POST' &&
      urlDaChamada(chamada).pathname === '/api/auth/logout',
  );
}

function responderJson(status: number, corpo?: unknown): Response {
  return new Response(corpo === undefined ? null : JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  cenario.empurrar.mockReset();
  cenario.substituir.mockReset();
  cenario.resumo = {
    user_id: '11111111-1111-1111-1111-111111111111',
    name: 'Atleta Em Análise Sintético',
    status: 'pending_approval',
    category_id: 'fem_comp',
    category_name: 'Feminino Competição',
    revision: 4,
  };
  cenario.statusDoResumo = 200;
  cenario.respostaDoPut = {
    status: 200,
    corpo: {
      user_id: '11111111-1111-1111-1111-111111111111',
      name: 'Atleta Em Análise Sintético',
      status: 'pending_approval',
      category_id: 'fem_comp',
      category_name: 'Feminino Competição',
      revision: 5,
    },
  };
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return responderJson(200, categorias);
      }
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return responderJson(
          cenario.statusDoResumo,
          cenario.statusDoResumo === 200 ? cenario.resumo : null,
        );
      }
      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        // O rascunho de A03–A05 já foi consumido na confirmação; a correção
        // não depende dele, mas uma leitura inocente não deve quebrar a tela.
        return responderJson(200, {
          stage: 'concluido',
          user_id: '11111111-1111-1111-1111-111111111111',
        });
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'PUT') {
        return responderJson(
          cenario.respostaDoPut.status,
          cenario.respostaDoPut.corpo,
        );
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'POST') {
        return responderJson(500, {
          error: {
            code: 'internal',
            message: 'a correção de A06 não cria outra pendência',
          },
        });
      }
      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }
      throw new Error(`chamada inesperada em A05 edição: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function abrirEdicao() {
  render(<PaginaCadastroCategoria />);
  expect(
    await screen.findByRole('heading', { name: 'Qual é a sua categoria?' }),
  ).toBeInTheDocument();
  await screen.findByText(/categoria selecionada:/i);
}

function botaoDeEnvio(): HTMLElement {
  return screen.getByRole('button', {
    name: /salvar|atualizar|confirmar|enviar/i,
  });
}

describe('A05 · correção da categoria durante a análise', () => {
  it('carrega a categoria atual e a preseleciona no catálogo', async () => {
    await abrirEdicao();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Feminino' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
    expect(screen.getByRole('button', { name: 'Competição' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      screen.getByText(/categoria selecionada: feminino competição/i),
    ).toBeInTheDocument();

    expect(
      cenario.chamadas.some(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/cadastro/em-analise',
      ),
    ).toBe(true);
  });

  it('salva a correção com PUT e volta a A06', async () => {
    const usuario = userEvent.setup();
    await abrirEdicao();

    await usuario.click(botaoDeEnvio());

    await waitFor(() => expect(chamadasComMetodo('PUT')).toHaveLength(1));
    const chamada = chamadasComMetodo('PUT')[0];
    expect(urlDaChamada(chamada).pathname).toBe('/api/cadastro/categoria');

    const cabecalhos = new Headers(chamada.init?.headers);
    expect(cabecalhos.get('content-type')).toContain('application/json');
    const corpo = JSON.parse(String(chamada.init?.body)) as {
      category_id: string;
    };
    expect(corpo.category_id).toBe('fem_comp');

    await waitFor(() =>
      expect(orientouPara('/cadastro/em-analise')).toBe(true),
    );
    expect(chamadasComMetodo('POST')).toHaveLength(0);
  });

  it('explica o conflito com a decisão do admin e preserva a ficha', async () => {
    cenario.respostaDoPut = {
      status: 409,
      corpo: {
        error: {
          code: 'review_closed',
          message: 'a análise do cadastro já foi encerrada',
        },
      },
    };

    const usuario = userEvent.setup();
    await abrirEdicao();
    await usuario.click(botaoDeEnvio());

    await waitFor(() =>
      expect(orientouPara('/cadastro/em-analise')).toBe(true),
    );
    expect(cenario.empurrar).not.toHaveBeenCalledWith('/inicio');
    expect(chamadasComMetodo('POST')).toHaveLength(0);
  });

  it('pede nova autenticação quando a sessão foi revogada', async () => {
    cenario.respostaDoPut = {
      status: 401,
      corpo: {
        error: {
          code: 'unauthorized',
          message: 'sessão ausente ou expirada',
        },
      },
    };

    const usuario = userEvent.setup();
    await abrirEdicao();
    await usuario.click(botaoDeEnvio());

    await waitFor(() => expect(orientouPara('/login')).toBe(true));
    expect(chamadasComMetodo('POST')).toHaveLength(0);
  });

  it('403 ao abrir a correção oferece retorno seguro e saída sem A06', async () => {
    cenario.statusDoResumo = 403;

    render(<PaginaCadastroCategoria />);

    expect(
      await screen.findByRole('button', { name: 'Sair da conta' }),
    ).toBeInTheDocument();
    expect(orientouPara('/')).toBe(true);
    expect(linksParaAnalise()).toHaveLength(0);

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Sair da conta' }));

    await waitFor(() => {
      expect(chamadasDeLogout()).toHaveLength(1);
      expect(cenario.substituir).toHaveBeenCalledWith('/');
    });
    expect(chamadasComMetodo('POST')).toHaveLength(1);
  });

  it('403 ao salvar a correção também oferece retorno seguro e saída', async () => {
    cenario.respostaDoPut = {
      status: 403,
      corpo: {
        error: {
          code: 'forbidden',
          message: 'correção restrita ao atleta',
        },
      },
    };

    const usuario = userEvent.setup();
    await abrirEdicao();
    await usuario.click(botaoDeEnvio());

    expect(
      await screen.findByRole('button', { name: 'Sair da conta' }),
    ).toBeInTheDocument();
    expect(orientouPara('/')).toBe(true);
    expect(linksParaAnalise()).toHaveLength(0);
    expect(chamadasComMetodo('POST')).toHaveLength(0);
  });
});
