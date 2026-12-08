import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaCadastroCategoria from '../app/cadastro/categoria/page';

// Testes da tela A05 (spec onboarding-atleta → "Cadastro do atleta em quatro
// etapas", design D1/D7 e screens/a05-cadastro-categoria/CadastroCategoria.html)
// e do contrato esperado de 9.2 em web/app/cadastro/categoria/page.tsx:
//
//   - a página exporta o componente cliente de A05, com "Qual é a sua
//     categoria?", os controles "Nível" (Competição/Base) e "Naipe"
//     (Feminino/Masculino) e a ação "Enviar para aprovação";
//   - o catálogo vem de GET /api/cadastro/categorias, sem lista fixa no
//     componente; a combinação escolhida vira o category_id real do banco
//     (fem_base no cenário Base + Feminino);
//   - o envio faz POST de mesma origem para /api/cadastro/categoria com JSON
//     {"category_id"} e, tanto no 201 da primeira confirmação quanto no 200 do
//     reenvio, segue para /cadastro/em-analise;
//   - 422 de categoria fora do catálogo e 409 de etapa omitida mostram a
//     orientação em role="alert" e não avançam;
//   - rascunho já concluído segue a A06 sem reabrir o envio, e 401 do rascunho
//     encaminha ao login;
//   - "Competição" e "Base" preservam o nome acessível e anunciam a descrição,
//     e o controle de naipe é um grupo "Naipe".
//
// A conta, a sessão e as respostas abaixo são sintéticas; a API não é chamada
// de verdade.

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  empurrar: vi.fn(),
  substituir: vi.fn(),
  rascunho: { stage: 'categoria' } as Record<string, unknown>,
  statusDoRascunho: 200,
  respostaDoPost: {
    status: 201,
    corpo: {
      stage: 'concluido',
      user_id: '11111111-1111-1111-1111-111111111111',
      role: 'athlete',
      status: 'pending_approval',
      revision: 1,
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
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

const categorias = {
  categories: [
    { id: 'masc_comp', name: 'Masculino Competição', gender: 'male', level: 'competition', sort_order: 1 },
    { id: 'masc_base', name: 'Masculino Base', gender: 'male', level: 'base', sort_order: 2 },
    { id: 'fem_comp', name: 'Feminino Competição', gender: 'female', level: 'competition', sort_order: 3 },
    { id: 'fem_base', name: 'Feminino Base', gender: 'female', level: 'base', sort_order: 4 },
  ],
};

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, window.location.origin);
}

function chamadasDoPost(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => chamada.init?.method === 'POST',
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

async function escolherBaseEFeminino() {
  const usuario = userEvent.setup();
  await usuario.click(await screen.findByRole('button', { name: 'Base' }));
  await usuario.click(screen.getByRole('button', { name: 'Feminino' }));
  return usuario;
}

beforeEach(() => {
  cenario.empurrar.mockReset();
  cenario.substituir.mockReset();
  cenario.rascunho = { stage: 'categoria' };
  cenario.statusDoRascunho = 200;
  cenario.respostaDoPost = {
    status: 201,
    corpo: {
      stage: 'concluido',
      user_id: '11111111-1111-1111-1111-111111111111',
      role: 'athlete',
      status: 'pending_approval',
      revision: 1,
    },
  };
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const caminho = urlDaChamada({ url: String(entrada), init }).pathname;

      if (caminho === '/api/cadastro/categorias') {
        return new Response(JSON.stringify(categorias), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (caminho === '/api/cadastro/rascunho') {
        return new Response(
          cenario.statusDoRascunho === 200
            ? JSON.stringify(cenario.rascunho)
            : null,
          {
            status: cenario.statusDoRascunho,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (caminho === '/api/cadastro/categoria' && init?.method === 'POST') {
        return new Response(
          cenario.respostaDoPost.corpo === undefined
            ? null
            : JSON.stringify(cenario.respostaDoPost.corpo),
          {
            status: cenario.respostaDoPost.status,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      throw new Error(`chamada inesperada em A05: ${caminho}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Cadastro A05 · categoria', () => {
  it('monta nível e naipe a partir do catálogo da API', async () => {
    render(<PaginaCadastroCategoria />);

    expect(
      await screen.findByRole('heading', { name: 'Qual é a sua categoria?' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Competição' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Base' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Feminino' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Masculino' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    ).toBeInTheDocument();

    expect(
      cenario.chamadas.some(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/cadastro/categorias',
      ),
    ).toBe(true);
  });

  it('mantém os nomes acessíveis e anuncia descrições e o grupo Naipe', async () => {
    render(<PaginaCadastroCategoria />);

    expect(
      await screen.findByRole('button', {
        name: 'Competição',
        description: /Disputa a Liga e etapas oficiais/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Base',
        description: /Formação e desenvolvimento/i,
      }),
    ).toBeInTheDocument();

    const grupoDoNaipe = screen.getByRole('group', { name: 'Naipe' });
    expect(
      within(grupoDoNaipe).getByRole('button', { name: 'Feminino' }),
    ).toBeInTheDocument();
    expect(
      within(grupoDoNaipe).getByRole('button', { name: 'Masculino' }),
    ).toBeInTheDocument();
  });

  it.each([
    { nome: 'primeira confirmação', status: 201 },
    { nome: 'reenvio do mesmo rascunho', status: 200 },
  ])('envia a categoria em $nome e segue para A06', async ({ status }) => {
    cenario.respostaDoPost.status = status;

    render(<PaginaCadastroCategoria />);
    const usuario = await escolherBaseEFeminino();
    await usuario.click(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    );

    await waitFor(() => expect(chamadasDoPost()).toHaveLength(1));
    const chamada = chamadasDoPost()[0];
    expect(urlDaChamada(chamada).pathname).toBe('/api/cadastro/categoria');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');

    const cabecalhos = new Headers(chamada.init?.headers);
    expect(cabecalhos.get('content-type')).toContain('application/json');
    const corpo = JSON.parse(String(chamada.init?.body)) as {
      category_id: string;
    };
    expect(corpo.category_id).toBe('fem_base');

    expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/em-analise');
  });

  it('não reabre o envio quando o rascunho já foi concluído', async () => {
    cenario.rascunho = { stage: 'concluido' };

    render(<PaginaCadastroCategoria />);

    await waitFor(() =>
      expect(orientouPara('/cadastro/em-analise')).toBe(true),
    );
    expect(
      screen.queryByRole('button', { name: 'Enviar para aprovação' }),
    ).not.toBeInTheDocument();
    expect(chamadasDoPost()).toHaveLength(0);
  });

  it('encaminha rascunho sem sessão para o login', async () => {
    cenario.statusDoRascunho = 401;

    render(<PaginaCadastroCategoria />);

    await waitFor(() => expect(orientouPara('/login')).toBe(true));
    expect(chamadasDoPost()).toHaveLength(0);
  });

  it('mantém A05 utilizável quando a categoria não está no catálogo', async () => {
    cenario.respostaDoPost = {
      status: 422,
      corpo: {
        error: {
          code: 'invalid_category',
          message: 'categoria fora do catálogo',
        },
      },
    };

    render(<PaginaCadastroCategoria />);
    const usuario = await escolherBaseEFeminino();
    await usuario.click(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    );

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/categoria|catálogo|inválida/i);
    expect(cenario.empurrar).not.toHaveBeenCalledWith(
      '/cadastro/em-analise',
    );
    expect(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    ).toBeVisible();
  });

  it('orienta a corrigir a etapa omitida sem criar a pendência', async () => {
    cenario.respostaDoPost = {
      status: 409,
      corpo: {
        error: { code: 'incomplete_step', message: 'conclua a etapa anterior' },
      },
    };

    render(<PaginaCadastroCategoria />);
    const usuario = await escolherBaseEFeminino();
    await usuario.click(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    );

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/etapa|acesso|dados|conclua/i);
    expect(
      orientouPara('/cadastro/acesso') || orientouPara('/cadastro/dados'),
    ).toBe(true);
    expect(cenario.empurrar).not.toHaveBeenCalledWith(
      '/cadastro/em-analise',
    );
  });
});
