import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminCadastros from '../app/admin/cadastros/page';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaAdminPainel } from '../components/admin/pagina-admin-painel';

// Testes da categoria compartilhada entre B01 e B02 (spec
// gestao-de-cadastros, D6). No contexto do painel, B02 mostra o mesmo seletor,
// consulta a fila com category_id, acompanha a troca feita em outra aba pelo
// evento storage e descarta a resposta atrasada da categoria anterior. Sem o
// parâmetro, a fila sem filtro e a área de recusadas continuam como antes.
// As respostas da API são sintéticas.

type Cadastro = {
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
};

type Fila = {
  filter: string;
  total: number;
  registrations: Cadastro[];
};

type Linha = {
  category_id: string;
  name: string;
  active_athletes: number;
  pending_registrations: number;
  pending_total: number;
};

const PAINEL: Linha[] = [
  {
    category_id: 'masc_comp',
    name: 'Masculino Competição',
    active_athletes: 4,
    pending_registrations: 1,
    pending_total: 1,
  },
  {
    category_id: 'masc_base',
    name: 'Masculino Base',
    active_athletes: 3,
    pending_registrations: 0,
    pending_total: 0,
  },
  {
    category_id: 'fem_comp',
    name: 'Feminino Competição',
    active_athletes: 5,
    pending_registrations: 0,
    pending_total: 0,
  },
  {
    category_id: 'fem_base',
    name: 'Feminino Base',
    active_athletes: 2,
    pending_registrations: 1,
    pending_total: 1,
  },
];

const CADASTRO_FEM: Cadastro = {
  user_id: '5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11',
  name: 'Atleta Fem Base',
  birth_date: '2001-03-12',
  primary_position: 'Central',
  secondary_position: null,
  jersey_number: 4,
  category_id: 'fem_base',
  category_name: 'Feminino Base',
  status: 'pending_approval',
  revision: 1,
  submitted_at: '2026-12-07T10:00:00Z',
};

const CADASTRO_MASC: Cadastro = {
  user_id: 'a0c1d2e3-4567-4890-abcd-ef0123456789',
  name: 'Atleta Masc Comp',
  birth_date: '1999-08-22',
  primary_position: 'Levantador',
  secondary_position: null,
  jersey_number: 7,
  category_id: 'masc_comp',
  category_name: 'Masculino Competição',
  status: 'pending_approval',
  revision: 1,
  submitted_at: '2026-12-07T11:00:00Z',
};

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  parametros: new URLSearchParams(),
  chamadas: [] as Chamada[],
  adiadas: new Map<string, (corpo: Fila) => void>(),
  substituidoPor: undefined as string | undefined,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: (destino: string) => {
      cenario.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/admin/cadastros',
  useSearchParams: () => cenario.parametros,
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function fila(...registros: Cadastro[]): Fila {
  return {
    filter: 'pending_approval',
    total: registros.length,
    registrations: registros,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  cenario.parametros = new URLSearchParams();
  cenario.chamadas.length = 0;
  cenario.adiadas.clear();
  cenario.substituidoPor = undefined;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        return new Response(JSON.stringify({ categories: PAINEL }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/api/admin/cadastros' && metodo === 'GET') {
        const categoria = url.searchParams.get('category_id');
        if (categoria !== null && cenario.adiadas.has(categoria)) {
          return await new Promise<Response>((resolver) => {
            cenario.adiadas.set(categoria, (corpo) =>
              resolver(
                new Response(JSON.stringify(corpo), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              ),
            );
          });
        }
        const corpo =
          categoria === 'fem_base'
            ? fila(CADASTRO_FEM)
            : categoria === 'masc_comp'
              ? fila(CADASTRO_MASC)
              : fila(CADASTRO_FEM, CADASTRO_MASC);
        return new Response(JSON.stringify(corpo), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }
      throw new Error(
        `chamada inesperada na fila por categoria: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizarFila(adminId = 'admin-a') {
  return render(
    <ProvedorDoAdmin adminId={adminId}>
      <PaginaAdminCadastros />
    </ProvedorDoAdmin>,
  );
}

// Simula um navegador em que o localStorage inteiro está indisponível. O
// fallback deve ser a memória por conta da aba.
function tornarLocalStorageIndisponivel(): () => void {
  const acesso = vi
    .spyOn(window, 'localStorage', 'get')
    .mockImplementation(() => {
      throw new Error('localStorage indisponível');
    });
  return () => acesso.mockRestore();
}

function urlDaFila(categoria?: string): URL | undefined {
  const chamada = cenario.chamadas.find((item) => {
    const url = urlDaChamada(item);
    return (
      url.pathname === '/api/admin/cadastros' &&
      (categoria === undefined ||
        url.searchParams.get('category_id') === categoria)
    );
  });
  return chamada === undefined ? undefined : urlDaChamada(chamada);
}

describe('B02 · categoria compartilhada com B01', () => {
  it('abre pelo painel, mostra o seletor e consulta só a categoria pedida', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    renderizarFila();

    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    expect(
      within(seletor).getByRole('button', { name: 'Feminino Base' }),
    ).toHaveAttribute('aria-pressed', 'true');

    expect(await screen.findByText('Atleta Fem Base')).toBeInTheDocument();
    expect(screen.getByText(/1 aguardando aprovação/i)).toBeInTheDocument();
    expect(screen.getByText(/fila de feminino base/i)).toBeInTheDocument();

    const consulta = urlDaFila('fem_base');
    expect(consulta).toBeDefined();
    expect(consulta?.searchParams.get('status')).toBe('pending_approval');
    expect(
      cenario.chamadas.some(
        (item) => urlDaChamada(item).pathname === '/api/admin/cadastros' &&
          urlDaChamada(item).searchParams.get('category_id') === null,
      ),
    ).toBe(false);
  });

  it('descarta a resposta atrasada quando a categoria muda em outra aba', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    cenario.adiadas.set('fem_base', () => {});
    renderizarFila();

    await screen.findByRole('group', { name: 'Categorias' });
    await waitFor(() => expect(urlDaFila('fem_base')).toBeDefined());
    expect(screen.queryByText('Atleta Fem Base')).toBeNull();

    const chave = chaveDaCategoriaDoAdmin('admin-a');
    window.localStorage.setItem(chave, 'masc_comp');
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: chave,
          newValue: 'masc_comp',
        }),
      );
    });

    expect(await screen.findByText('Atleta Masc Comp')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Masculino Competição' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(urlDaFila('masc_comp')).toBeDefined());

    // A resposta antiga chega depois da troca e não pode repintar a fila da
    // categoria anterior.
    const resolverAntiga = cenario.adiadas.get('fem_base');
    expect(resolverAntiga).toBeDefined();
    await act(async () => {
      resolverAntiga?.(fila(CADASTRO_FEM));
    });

    expect(screen.queryByText('Atleta Fem Base')).toBeNull();
    expect(screen.getByText('Atleta Masc Comp')).toBeInTheDocument();
    expect(screen.getByText(/1 aguardando aprovação/i)).toBeInTheDocument();
  });

  it('troca a categoria no seletor da fila e atualiza a consulta e a chave', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    renderizarFila();

    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    await screen.findByText('Atleta Fem Base');

    await userEvent
      .setup()
      .click(
        within(seletor).getByRole('button', { name: 'Masculino Competição' }),
      );

    expect(await screen.findByText('Atleta Masc Comp')).toBeInTheDocument();
    expect(screen.queryByText('Atleta Fem Base')).toBeNull();
    expect(
      window.localStorage.getItem(chaveDaCategoriaDoAdmin('admin-a')),
    ).toBe('masc_comp');
    expect(urlDaFila('masc_comp')).toBeDefined();
  });

  it('sem o parâmetro continua sem seletor e sem recorte de categoria', async () => {
    renderizarFila();

    expect(await screen.findByText('Atleta Fem Base')).toBeInTheDocument();
    expect(screen.getByText('Atleta Masc Comp')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Categorias' })).toBeNull();
    expect(
      cenario.chamadas.some(
        (item) => urlDaChamada(item).pathname === '/api/admin/painel',
      ),
    ).toBe(false);
    const consulta = urlDaFila();
    expect(consulta?.searchParams.get('category_id')).toBeNull();
  });
});

describe('B02 · categoria compartilhada sem localStorage', () => {
  it('mantém a escolha em memória ao navegar de B01 para B02 na mesma aba', async () => {
    const restaurar = tornarLocalStorageIndisponivel();
    // Com o acesso ao localStorage lançando, qualquer chamada ao protótipo de
    // Storage denunciaria um fallback escondido em outro armazenamento.
    const lerArmazenamento = vi.spyOn(Storage.prototype, 'getItem');
    const gravarArmazenamento = vi.spyOn(Storage.prototype, 'setItem');

    try {
      cenario.parametros = new URLSearchParams();
      const { rerender } = render(
        <ProvedorDoAdmin adminId="admin-a">
          <PaginaAdminPainel />
        </ProvedorDoAdmin>,
      );

      const seletor = await screen.findByRole('group', { name: 'Categorias' });
      await userEvent
        .setup()
        .click(
          within(seletor).getByRole('button', { name: 'Feminino Base' }),
        );
      expect(
        await screen.findByRole('link', {
          name: /1 cadastro aguardando você/i,
        }),
      ).toHaveAttribute('href', '/admin/cadastros?category_id=fem_base');

      // A URL do atalho poderia trazer outro recorte; a memória da mesma aba
      // conserva a escolha feita em B01 durante a navegação para B02.
      cenario.parametros = new URLSearchParams({ category_id: 'masc_comp' });
      rerender(
        <ProvedorDoAdmin adminId="admin-a">
          <PaginaAdminCadastros />
        </ProvedorDoAdmin>,
      );

      const seletorDaFila = await screen.findByRole('group', {
        name: 'Categorias',
      });
      expect(
        within(seletorDaFila).getByRole('button', { name: 'Feminino Base' }),
      ).toHaveAttribute('aria-pressed', 'true');
      expect(await screen.findByText('Atleta Fem Base')).toBeInTheDocument();
      expect(urlDaFila('fem_base')).toBeDefined();
      expect(lerArmazenamento).not.toHaveBeenCalled();
      expect(gravarArmazenamento).not.toHaveBeenCalled();
    } finally {
      lerArmazenamento.mockRestore();
      gravarArmazenamento.mockRestore();
      restaurar();
    }
  });

  it('não herda a memória de outra conta quando o localStorage falha', async () => {
    const restaurar = tornarLocalStorageIndisponivel();

    try {
      cenario.parametros = new URLSearchParams();
      const { rerender } = render(
        <ProvedorDoAdmin adminId="admin-a">
          <PaginaAdminPainel />
        </ProvedorDoAdmin>,
      );

      const seletor = await screen.findByRole('group', { name: 'Categorias' });
      await userEvent
        .setup()
        .click(
          within(seletor).getByRole('button', { name: 'Feminino Base' }),
        );
      await screen.findByRole('link', {
        name: /1 cadastro aguardando você/i,
      });

      cenario.parametros = new URLSearchParams({ category_id: 'fem_comp' });
      rerender(
        <ProvedorDoAdmin adminId="admin-b">
          <PaginaAdminCadastros />
        </ProvedorDoAdmin>,
      );

      const seletorDaFila = await screen.findByRole('group', {
        name: 'Categorias',
      });
      expect(
        within(seletorDaFila).getByRole('button', {
          name: 'Feminino Competição',
        }),
      ).toHaveAttribute('aria-pressed', 'true');
      await waitFor(() => expect(urlDaFila('fem_comp')).toBeDefined());
    } finally {
      restaurar();
    }
  });

  it('mantém a nova seleção se o navegador bloquear só a gravação', async () => {
    const adminId = 'admin-gravacao-bloqueada';
    window.localStorage.setItem(chaveDaCategoriaDoAdmin(adminId), 'masc_comp');
    const gravar = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Quota indisponível');
    });

    try {
      cenario.parametros = new URLSearchParams({ category_id: 'masc_comp' });
      renderizarFila(adminId);
      expect(await screen.findByText('Atleta Masc Comp')).toBeInTheDocument();
      await userEvent.setup().click(
        screen.getByRole('button', { name: 'Feminino Base' }),
      );
      expect(await screen.findByText('Atleta Fem Base')).toBeInTheDocument();
      expect(urlDaFila('fem_base')).toBeDefined();
    } finally {
      gravar.mockRestore();
    }
  });
});
