import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminCadastros from '../app/admin/cadastros/page';
import { ToastProvider } from '../components/ui/toast';

// Testes da emissão assistida de A20 pela área de gestão de B02 (spec
// autenticacao → "Recuperação de senha assistida em A20"; design D4/D7) e do
// contrato esperado de 14.2 em web/app/admin/cadastros/page.tsx:
//
//   - cada conta listada em B02 (pendente ou recusada) oferece
//     "Recuperar acesso", que abre a revisão do atendimento;
//   - a revisão explica que o link vale por 30 minutos, é de uso único e deve
//     ser entregue manualmente ao titular, sem envio automático de e-mail ou
//     WhatsApp;
//   - "Gerar link de recuperação" envia
//     POST /api/admin/cadastros/{user_id}/recuperacao de mesma origem e sem
//     cache e apresenta a URL devolvida em um campo somente leitura
//     "Link de recuperação";
//   - a emissão não dispara nenhuma outra mutação: o único POST/PUT/DELETE da
//     página é o da recuperação;
//   - as contas e a API abaixo são sintéticas; a API não é chamada de verdade.
//
// Antes de 14.2 a página não tem a ação "Recuperar acesso" e o teste falha na
// asserção do botão, sem quebrar a compilação.

type CadastroNaFila = {
  user_id: string;
  name: string;
  birth_date: string;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  category_id: string;
  category_name: string;
  status: string;
  revision: number;
  submitted_at: string;
  rejection_reason?: string | null;
};

type Chamada = { url: string; init?: RequestInit };

const ID_PENDENTE = '5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11';
const ID_RECUSADO = 'a0c1d2e3-4567-4890-abcd-ef0123456789';
const URL_DE_RECUPERACAO =
  'http://localhost:3000/recuperar-senha#acesso=segredo-sintetico-de-recuperacao';

const cenario = vi.hoisted(() => ({
  pendentes: [] as CadastroNaFila[],
  recusados: [] as CadastroNaFila[],
  statusDaEmissao: 201,
  urlDeRecuperacao: 'http://localhost:3000/recuperar-senha#acesso=segredo',
  chamadas: [] as Chamada[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/admin/cadastros',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

function cadastro(sobrescritas: Partial<CadastroNaFila> = {}): CadastroNaFila {
  return {
    user_id: ID_PENDENTE,
    name: 'Atleta Recém-Enviado',
    birth_date: '1999-08-22',
    primary_position: 'Levantador',
    secondary_position: 'Central',
    jersey_number: 7,
    category_id: 'fem_comp',
    category_name: 'Feminino Competição',
    status: 'pending_approval',
    revision: 1,
    submitted_at: '2026-12-07T10:00:00Z',
    rejection_reason: null,
    ...sobrescritas,
  };
}

function recusado(sobrescritas: Partial<CadastroNaFila> = {}): CadastroNaFila {
  return cadastro({
    user_id: ID_RECUSADO,
    name: 'Atleta Recusado',
    status: 'rejected',
    rejection_reason: 'documento ilegível',
    ...sobrescritas,
  });
}

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function chamadasDeRecuperacao(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      (chamada.init?.method ?? 'GET').toUpperCase() === 'POST' &&
      /^\/api\/admin\/cadastros\/[^/]+\/recuperacao$/.test(
        urlDaChamada(chamada).pathname,
      ),
  );
}

function mutacoes(): Chamada[] {
  return cenario.chamadas.filter((chamada) =>
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(
      (chamada.init?.method ?? 'GET').toUpperCase(),
    ),
  );
}

async function cartaoDoAtleta(nome: string): Promise<HTMLElement> {
  const rotulo = await screen.findByText(nome);
  const cartao = rotulo.closest('article');
  if (cartao === null) {
    throw new Error(`cartão de ${nome} não encontrado`);
  }
  return cartao;
}

beforeEach(() => {
  cenario.pendentes = [cadastro()];
  cenario.recusados = [];
  cenario.statusDaEmissao = 201;
  cenario.urlDeRecuperacao = URL_DE_RECUPERACAO;
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const chamada = { url: String(entrada), init };
      cenario.chamadas.push(chamada);
      const url = urlDaChamada(chamada);
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/cadastros' && metodo === 'GET') {
        const filtro = url.searchParams.get('status') ?? 'pending_approval';
        const registros =
          filtro === 'rejected' ? cenario.recusados : cenario.pendentes;
        return resposta({
          filter: filtro,
          total: registros.length,
          registrations: registros,
        });
      }

      const recuperacao = url.pathname.match(
        /^\/api\/admin\/cadastros\/([^/]+)\/recuperacao$/,
      );
      if (recuperacao !== null && metodo === 'POST') {
        if (cenario.statusDaEmissao !== 201) {
          return resposta(
            {
              error: {
                code: 'not_found',
                message: 'cadastro não encontrado',
              },
            },
            cenario.statusDaEmissao,
          );
        }
        return resposta(
          {
            user_id: recuperacao[1],
            expires_at: '2026-12-07T10:30:00Z',
            url: cenario.urlDeRecuperacao,
          },
          201,
        );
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

describe('B02 · Recuperação assistida de A20', () => {
  it('emite o link de uso único para uma conta pendente', async () => {
    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );

    const cartao = await cartaoDoAtleta('Atleta Recém-Enviado');
    const usuario = userEvent.setup();
    await usuario.click(
      within(cartao).getByRole('button', { name: 'Recuperar acesso' }),
    );

    const revisao = await screen.findByRole('dialog');
    expect(
      within(revisao).getAllByText(/30 minutos/i).length,
    ).toBeGreaterThan(0);
    expect(
      within(revisao).getAllByText(/manual/i).length,
    ).toBeGreaterThan(0);

    await usuario.click(
      within(revisao).getByRole('button', {
        name: 'Gerar link de recuperação',
      }),
    );

    await waitFor(() => {
      expect(chamadasDeRecuperacao()).toHaveLength(1);
    });
    const chamada = chamadasDeRecuperacao()[0];
    const url = urlDaChamada(chamada);

    expect(url.pathname).toBe(
      `/api/admin/cadastros/${ID_PENDENTE}/recuperacao`,
    );
    expect(chamada.init?.method).toBe('POST');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials).toBe('same-origin');

    const link = await screen.findByLabelText('Link de recuperação');
    expect(link).toHaveValue(URL_DE_RECUPERACAO);
    expect(
      within(revisao).getAllByText(/30 minutos/i).length,
    ).toBeGreaterThan(0);
    expect(mutacoes()).toHaveLength(1);
  });

  it('emite o link também para uma conta recusada', async () => {
    cenario.recusados = [recusado()];
    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );

    const usuario = userEvent.setup();
    await usuario.click(
      await screen.findByRole('button', { name: 'Contas recusadas' }),
    );

    const cartao = await cartaoDoAtleta('Atleta Recusado');
    await usuario.click(
      within(cartao).getByRole('button', { name: 'Recuperar acesso' }),
    );

    const revisao = await screen.findByRole('dialog');
    await usuario.click(
      within(revisao).getByRole('button', {
        name: 'Gerar link de recuperação',
      }),
    );

    await waitFor(() => {
      expect(chamadasDeRecuperacao()).toHaveLength(1);
    });
    expect(urlDaChamada(chamadasDeRecuperacao()[0]).pathname).toBe(
      `/api/admin/cadastros/${ID_RECUSADO}/recuperacao`,
    );
    expect(await screen.findByLabelText('Link de recuperação')).toHaveValue(
      URL_DE_RECUPERACAO,
    );
  });
});
