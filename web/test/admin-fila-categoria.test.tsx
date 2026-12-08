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

type Categoria = {
  id: string;
  name: string;
  gender: string;
  level: string;
  sort_order: number;
};

const CATEGORIAS: Categoria[] = [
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
];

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

const RECUSADO: Cadastro = {
  user_id: 'c1d2e3f4-5678-4901-bcde-f0123456789a',
  name: 'Atleta Recusada',
  birth_date: '2000-05-18',
  primary_position: 'Oposta',
  secondary_position: null,
  jersey_number: null,
  category_id: 'fem_base',
  category_name: 'Feminino Base',
  status: 'rejected',
  revision: 3,
  submitted_at: '2026-12-06T09:00:00Z',
};

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  parametros: new URLSearchParams(),
  chamadas: [] as Chamada[],
  adiadas: new Map<string, (corpo: Fila) => void>(),
  // Falha cuja resposta só é liberada depois: permite observar o estado de
  // carregamento da nova tentativa sem depender do tempo das microtarefas.
  falhasAdiadas: new Map<string, () => void>(),
  falhar: new Set<string>(),
  categoriaDoFem: 'fem_base',
  revisaoDoFem: 1,
  recusados: [] as Cadastro[],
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

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// A ficha de fem_base é mutável porque a reclassificação muda a categoria e a
// revisão no servidor sintético; assim a releitura enxerga o mesmo estado que a
// decisão devolveu.
function cadastroFem(): Cadastro {
  return {
    ...CADASTRO_FEM,
    category_id: cenario.categoriaDoFem,
    category_name:
      cenario.categoriaDoFem === 'masc_comp'
        ? 'Masculino Competição'
        : 'Feminino Base',
    revision: cenario.revisaoDoFem,
  };
}

function filaDaCategoria(categoria: string | null): Fila {
  if (categoria === 'fem_base') {
    return fila(
      ...(cenario.categoriaDoFem === 'fem_base' ? [cadastroFem()] : []),
    );
  }
  if (categoria === 'masc_comp') {
    return fila(
      ...(cenario.categoriaDoFem === 'masc_comp'
        ? [cadastroFem(), CADASTRO_MASC]
        : [CADASTRO_MASC]),
    );
  }
  return fila(cadastroFem(), CADASTRO_MASC);
}

beforeEach(() => {
  window.localStorage.clear();
  cenario.parametros = new URLSearchParams();
  cenario.chamadas.length = 0;
  cenario.adiadas.clear();
  cenario.falhasAdiadas.clear();
  cenario.falhar.clear();
  cenario.categoriaDoFem = 'fem_base';
  cenario.revisaoDoFem = 1;
  cenario.recusados = [];
  cenario.substituidoPor = undefined;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        return resposta({ categories: PAINEL });
      }
      if (url.pathname === '/api/admin/cadastros' && metodo === 'GET') {
        const filtro = url.searchParams.get('status');
        if (filtro === 'rejected') {
          return resposta(fila(...cenario.recusados));
        }
        const categoria = url.searchParams.get('category_id');
        const recorte = categoria ?? '';
        if (cenario.falhasAdiadas.has(recorte)) {
          return await new Promise<Response>((resolver) => {
            cenario.falhasAdiadas.set(recorte, () =>
              resolver(new Response(null, { status: 500 })),
            );
          });
        }
        if (cenario.falhar.has(recorte)) {
          return new Response(null, { status: 500 });
        }
        if (cenario.adiadas.has(recorte)) {
          return await new Promise<Response>((resolver) => {
            cenario.adiadas.set(recorte, (corpo) =>
              resolver(resposta(corpo)),
            );
          });
        }
        return resposta(filaDaCategoria(categoria));
      }
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return resposta({ categories: CATEGORIAS });
      }
      const reclassificacao = url.pathname.match(
        /^\/api\/admin\/cadastros\/([^/]+)\/categoria$/,
      );
      if (reclassificacao !== null && metodo === 'PUT') {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as {
          category_id?: string;
          revision?: number;
        };
        if (
          reclassificacao[1] !== CADASTRO_FEM.user_id ||
          corpo.category_id !== 'masc_comp' ||
          corpo.revision !== cenario.revisaoDoFem
        ) {
          return resposta(
            { error: { code: 'revision_conflict' } },
            409,
          );
        }
        cenario.categoriaDoFem = 'masc_comp';
        cenario.revisaoDoFem += 1;
        return resposta({
          user_id: CADASTRO_FEM.user_id,
          status: 'pending_approval',
          category_id: 'masc_comp',
          category_name: 'Masculino Competição',
          revision: cenario.revisaoDoFem,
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

function consultasPendentes(categoria: string): Chamada[] {
  return cenario.chamadas.filter((item) => {
    const url = urlDaChamada(item);
    return (
      url.pathname === '/api/admin/cadastros' &&
      url.searchParams.get('status') === 'pending_approval' &&
      url.searchParams.get('category_id') === categoria
    );
  });
}

function cartaoDoAtleta(nome: string): HTMLElement {
  const cartao = screen
    .getAllByRole('article')
    .find((elemento) => elemento.textContent?.includes(nome));
  if (cartao === undefined) {
    throw new Error(`cartão de ${nome} não encontrado`);
  }
  return cartao;
}

// Simula a troca de recorte feita em outra aba da mesma conta: o evento
// storage é o mesmo canal que a categoria compartilhada escuta.
function trocarCategoriaEmOutraAba(valor: string, adminId = 'admin-a') {
  const chave = chaveDaCategoriaDoAdmin(adminId);
  window.localStorage.setItem(chave, valor);
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: chave, newValue: valor }),
    );
  });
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

describe('B02 · correções da revisão web', () => {
  it('mostra o erro do novo recorte sem vazio falso e sem vazar para recusadas', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    renderizarFila();

    await screen.findByText('Atleta Fem Base');
    cenario.falhar.add('masc_comp');

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Masculino Competição' }));

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar os cadastros',
      }),
    ).toBeInTheDocument();
    // O título da aba não pode anunciar um vazio que a API ainda não confirmou.
    expect(
      screen.getByRole('heading', { name: 'Cadastros pendentes' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Nenhum cadastro aguardando aprovação'),
    ).toBeNull();
    expect(
      screen.queryByText(/todos os cadastros enviados já foram revisados/i),
    ).toBeNull();

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Contas recusadas' }));

    expect(
      await screen.findByText(/contas recusadas aparecem aqui/i),
    ).toBeInTheDocument();
    // A falha da fila de pendentes pertence à aba de pendentes.
    expect(
      screen.queryByText('Não foi possível carregar os cadastros'),
    ).toBeNull();
  });

  it('mantém a liberação de recusadas aberta quando o recorte muda', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    cenario.recusados = [RECUSADO];
    renderizarFila();

    await screen.findByText('Atleta Fem Base');
    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: 'Contas recusadas' }),
    );
    expect(await screen.findByText('Atleta Recusada')).toBeInTheDocument();

    await usuario.click(
      within(cartaoDoAtleta('Atleta Recusada')).getByRole('button', {
        name: /liberar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    expect(
      within(revisao).getByRole('heading', { name: /liberar conta/i }),
    ).toBeInTheDocument();

    // A categoria compartilhada muda em outra aba; a liberação não depende do
    // recorte da fila de pendentes e não pode fechar.
    trocarCategoriaEmOutraAba('masc_comp');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(
      within(screen.getByRole('dialog')).getByRole('heading', {
        name: /liberar conta/i,
      }),
    ).toBeInTheDocument();

    // Confirma que a seleção realmente acompanhou a outra aba: ao voltar para
    // pendentes, o seletor já mostra a categoria nova.
    await usuario.click(
      within(revisao).getAllByRole('button', { name: 'Fechar' })[0],
    );
    await usuario.click(screen.getByRole('button', { name: 'Pendentes' }));
    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    expect(
      within(seletor).getByRole('button', {
        name: 'Masculino Competição',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('invalida a ficha pendente após A → B → A e não reabre a revisão antiga', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    renderizarFila();

    await screen.findByText('Atleta Fem Base');
    const usuario = userEvent.setup();
    await usuario.click(
      within(cartaoDoAtleta('Atleta Fem Base')).getByRole('button', {
        name: /alterar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    expect(
      within(revisao).getByRole('heading', { name: /alterar categoria/i }),
    ).toBeInTheDocument();

    trocarCategoriaEmOutraAba('masc_comp');
    expect(await screen.findByText('Atleta Masc Comp')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();

    // Voltar à categoria de origem não pode ressuscitar a ficha com a revisão
    // anterior: a ação foi invalidada na primeira troca de recorte.
    trocarCategoriaEmOutraAba('fem_base');
    expect(await screen.findByText('Atleta Fem Base')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('remove a ficha do recorte de origem antes do refetch da reclassificação', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    renderizarFila();

    await screen.findByText('Atleta Fem Base');
    // A releitura da categoria de origem fica pendente: a remoção não pode
    // depender dela para esconder a ficha reclassificada.
    cenario.adiadas.set('fem_base', () => {});

    const usuario = userEvent.setup();
    await usuario.click(
      within(cartaoDoAtleta('Atleta Fem Base')).getByRole('button', {
        name: /alterar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    await usuario.click(
      await within(revisao).findByRole('button', {
        name: 'Masculino Competição',
      }),
    );
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar alteração/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.queryByText('Atleta Fem Base')).toBeNull();

    await waitFor(() => {
      const consultas = cenario.chamadas.filter((item) => {
        const url = urlDaChamada(item);
        return (
          url.pathname === '/api/admin/cadastros' &&
          url.searchParams.get('category_id') === 'fem_base'
        );
      });
      expect(consultas.length).toBeGreaterThan(1);
    });
    const resolver = cenario.adiadas.get('fem_base');
    await act(async () => {
      resolver?.(fila());
    });

    expect(screen.queryByText('Atleta Fem Base')).toBeNull();
    expect(
      await screen.findByText(/todos os cadastros enviados já foram revisados/i),
    ).toBeInTheDocument();
  });

  it('não devolve a ficha removida quando o refetch do recorte falha', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    renderizarFila();

    await screen.findByText('Atleta Fem Base');
    cenario.falhar.add('fem_base');

    const usuario = userEvent.setup();
    await usuario.click(
      within(cartaoDoAtleta('Atleta Fem Base')).getByRole('button', {
        name: /alterar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    await usuario.click(
      await within(revisao).findByRole('button', {
        name: 'Masculino Competição',
      }),
    );
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar alteração/i }),
    );

    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar os cadastros',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Atleta Fem Base')).toBeNull();
  });

  it('mantém a ficha atualizada na fila sem filtro após reclassificar', async () => {
    // Sem category_id não há recorte: o item continua na fila, com a categoria
    // nova, em vez de ser removido como no recorte filtrado.
    renderizarFila();

    await screen.findByText('Atleta Fem Base');
    cenario.adiadas.set('', () => {});

    const usuario = userEvent.setup();
    await usuario.click(
      within(cartaoDoAtleta('Atleta Fem Base')).getByRole('button', {
        name: /alterar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    await usuario.click(
      await within(revisao).findByRole('button', {
        name: 'Masculino Competição',
      }),
    );
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar alteração/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const cartao = cartaoDoAtleta('Atleta Fem Base');
    expect(
      within(cartao).getByText('Masculino Competição'),
    ).toBeInTheDocument();
    expect(within(cartao).queryByText('Feminino Base')).toBeNull();
  });
});

describe('B02 · achados residuais da rodada 2', () => {
  // Achado residual da revisão web da rodada 2: ao falhar o GET de pendentes
  // de uma categoria ativa (lista visível vazia), abrir Contas recusadas e
  // voltar a Pendentes iniciava uma nova leitura sem limpar erroDaFila. O erro
  // antigo ocupava o lugar do carregamento e, se a nova tentativa falhasse, a
  // tela ficava presa em "carregando": as abas, Buscar conta e a recuperação
  // desapareciam. A regressão abaixo fixa o comportamento esperado sem mexer
  // nos casos já aceitos de isolamento de categoria e recusadas.
  it('mostra o carregamento e mantém abas e busca após falhar de novo ao voltar para Pendentes', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    renderizarFila();

    await screen.findByText('Atleta Fem Base');

    // A fila de Masculino Competição falha e a lista visível fica vazia.
    cenario.falhar.add('masc_comp');
    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: 'Masculino Competição' }),
    );
    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar os cadastros',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Atleta Fem Base')).toBeNull();

    // Abrir Contas recusadas não herda a falha da fila de pendentes.
    await usuario.click(
      screen.getByRole('button', { name: 'Contas recusadas' }),
    );
    expect(
      await screen.findByText(/contas recusadas aparecem aqui/i),
    ).toBeInTheDocument();

    // Voltar a Pendentes começa uma nova leitura. Enquanto ela corre, o erro
    // anterior precisa sumir e dar lugar ao carregamento.
    cenario.falhar.delete('masc_comp');
    cenario.falhasAdiadas.set('masc_comp', () => undefined);
    await usuario.click(screen.getByRole('button', { name: 'Pendentes' }));

    expect(
      screen.queryByRole('heading', {
        name: 'Não foi possível carregar os cadastros',
      }),
    ).toBeNull();
    expect(screen.getByText('Carregando os cadastros…')).toBeInTheDocument();
    // Uma única leitura nova, com o recorte e o filtro controlados.
    expect(consultasPendentes('masc_comp')).toHaveLength(2);

    await act(async () => {
      cenario.falhasAdiadas.get('masc_comp')?.();
    });

    // A falha atual aparece, mas a tela continua navegável.
    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar os cadastros',
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Tente novamente em instantes.',
    );
    expect(
      screen.getByRole('button', { name: 'Pendentes' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('button', { name: 'Contas recusadas' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Buscar conta' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail ou telefone')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buscar' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    ).toBeInTheDocument();
    // O vazio não pode ser anunciado sem uma leitura bem-sucedida.
    expect(
      screen.queryByText('Nenhum cadastro aguardando aprovação'),
    ).toBeNull();
  });

  it('mostra a lista correta quando a nova tentativa ao voltar para Pendentes recupera', async () => {
    cenario.parametros = new URLSearchParams({ category_id: 'fem_base' });
    renderizarFila();

    await screen.findByText('Atleta Fem Base');
    cenario.falhar.add('masc_comp');
    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: 'Masculino Competição' }),
    );
    expect(
      await screen.findByRole('heading', {
        name: 'Não foi possível carregar os cadastros',
      }),
    ).toBeInTheDocument();

    await usuario.click(
      screen.getByRole('button', { name: 'Contas recusadas' }),
    );
    await screen.findByText(/contas recusadas aparecem aqui/i);

    // A nova tentativa devolve a fila da categoria atual; a lista anterior de
    // Feminino Base não pode vazar para o recorte novo.
    cenario.falhar.delete('masc_comp');
    cenario.adiadas.set('masc_comp', () => {});
    await usuario.click(screen.getByRole('button', { name: 'Pendentes' }));

    expect(
      screen.queryByRole('heading', {
        name: 'Não foi possível carregar os cadastros',
      }),
    ).toBeNull();
    expect(screen.getByText('Carregando os cadastros…')).toBeInTheDocument();
    expect(consultasPendentes('masc_comp')).toHaveLength(2);

    await act(async () => {
      cenario.adiadas.get('masc_comp')?.(fila(CADASTRO_MASC));
    });

    expect(await screen.findByText('Atleta Masc Comp')).toBeInTheDocument();
    expect(screen.queryByText('Atleta Fem Base')).toBeNull();
    expect(screen.getByText(/1 aguardando aprovação/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        name: 'Não foi possível carregar os cadastros',
      }),
    ).toBeNull();
  });
});
