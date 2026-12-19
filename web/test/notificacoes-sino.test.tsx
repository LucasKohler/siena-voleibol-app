import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaAdminPainel } from '../components/admin/pagina-admin-painel';
import { EVENTO_DE_NOTIFICACOES } from '../components/notificacoes/eventos';
import { SinoDeNotificacoes } from '../components/notificacoes/sino-de-notificacoes';

// Testes do indicador do sino (D5): a Home e B01 usam o mesmo componente e a
// mesma contagem de não lidas de GET /api/notificacoes?limit=1. Zero ou falha
// não mostram ponto; a revalidação por foco e pelo aviso de leitura de A21
// atualiza a contagem sem recarregar a página inteira.

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  naoLidas: 2,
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
  usePathname: () => '/admin',
  useSearchParams: () => new URLSearchParams(),
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

beforeEach(() => {
  window.localStorage.clear();
  cenario.naoLidas = 2;
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        return new Response(
          JSON.stringify({
            categories: [
              {
                category_id: 'masc_comp',
                name: 'Masculino Competição',
                active_athletes: 6,
                pending_registrations: 0,
                pending_total: 0,
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
        return new Response(
          JSON.stringify({
            notifications: [],
            next_cursor: null,
            latest_id: null,
            unread_count: cenario.naoLidas,
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      throw new Error(`chamada inesperada no sino: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function consultasDaContagem(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      urlDaChamada(chamada).pathname === '/api/notificacoes' &&
      urlDaChamada(chamada).searchParams.get('limit') === '1',
  );
}

describe('Sino de notificações', () => {
  it.each([
    { naoLidas: 0, rotulo: 'Notificações', ponto: false },
    { naoLidas: 1, rotulo: 'Notificações, 1 não lida', ponto: true },
    { naoLidas: 3, rotulo: 'Notificações, 3 não lidas', ponto: true },
  ])(
    'reflete $naoLidas não lidas em $rotulo',
    ({ naoLidas, rotulo, ponto }) => {
      render(
        <SinoDeNotificacoes
          href="/admin/notificacoes"
          naoLidas={naoLidas}
        />,
      );

      const sino = screen.getByRole('link', { name: rotulo });
      expect(sino).toHaveAttribute('href', '/admin/notificacoes');
      expect(sino.className.split(' ')).toEqual(
        expect.arrayContaining(['h-11', 'w-11']),
      );
      expect(within(sino).queryByText(/^\d+$/)).toBeNull();
      if (ponto) {
        expect(within(sino).getByTestId('ponto-de-nao-lidas')).toBeInTheDocument();
      } else {
        expect(within(sino).queryByTestId('ponto-de-nao-lidas')).toBeNull();
      }
    },
  );

  it('B01 aponta para a central do admin e revalida ao recuperar o foco', async () => {
    render(
      <ProvedorDoAdmin adminId="admin-a">
        <PaginaAdminPainel />
      </ProvedorDoAdmin>,
    );

    const sino = await screen.findByRole('link', {
      name: 'Notificações, 2 não lidas',
    });
    expect(sino).toHaveAttribute('href', '/admin/notificacoes');
    expect(within(sino).getByTestId('ponto-de-nao-lidas')).toBeInTheDocument();
    expect(within(sino).queryByText(/^\d+$/)).toBeNull();
    expect(consultasDaContagem()).toHaveLength(1);

    cenario.naoLidas = 0;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    const semPonto = await screen.findByRole('link', { name: 'Notificações' });
    expect(within(semPonto).queryByTestId('ponto-de-nao-lidas')).toBeNull();
    expect(consultasDaContagem()).toHaveLength(2);
  });

  it('a leitura em A21 avisa o sino para recalcular a contagem', async () => {
    render(
      <ProvedorDoAdmin adminId="admin-a">
        <PaginaAdminPainel />
      </ProvedorDoAdmin>,
    );
    await screen.findByRole('link', {
      name: 'Notificações, 2 não lidas',
    });

    cenario.naoLidas = 5;
    await act(async () => {
      window.dispatchEvent(new Event(EVENTO_DE_NOTIFICACOES));
    });

    const sino = await screen.findByRole('link', {
      name: 'Notificações, 5 não lidas',
    });
    expect(within(sino).getByTestId('ponto-de-nao-lidas')).toBeInTheDocument();
    expect(within(sino).queryByText(/^\d+$/)).toBeNull();
  });
});
