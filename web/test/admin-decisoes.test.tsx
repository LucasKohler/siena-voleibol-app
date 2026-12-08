import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminCadastros from '../app/admin/cadastros/page';
import { ToastProvider } from '../components/ui/toast';

// Testes das decisões de B02 (spec gestao-de-cadastros → "Aprovação e
// reclassificação de cadastro pendente"; design D2/D5) e do contrato esperado
// de 12.2 em web/app/admin/cadastros/page.tsx:
//
//   - "Aprovar" abre a revisão já existente e o botão "Confirmar aprovação"
//     envia POST /api/admin/cadastros/{user_id}/aprovar com
//     {"revision"} igual à revisão exibida na ficha, de mesma origem e sem
//     cache. Em 200 a fila é relida e o cadastro aprovado sai da lista.
//   - "Alterar" lê o catálogo em GET /api/cadastro/categorias e oferece as
//     categorias válidas; "Confirmar alteração" envia
//     PUT /api/admin/cadastros/{user_id}/categoria com {"category_id",
//     "revision"}. Em 200 a fila é relida, o cadastro continua pendente, o
//     cartão passa a mostrar a categoria nova e a releitura entrega a revisão
//     nova para a próxima decisão.
//   - Em 409 "revision_conflict" nenhuma decisão é reenviada: a revisão mostra
//     em role="alert" a orientação de atualizar a ficha e o botão
//     "Atualizar ficha", que relê a fila, fecha a revisão e apresenta a ficha
//     atualizada para uma nova tentativa.
//
// A API e o catálogo abaixo são sintéticos; a API não é chamada de verdade.

type CadastroDaFila = {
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

type Categoria = {
  id: string;
  name: string;
  gender: string;
  level: string;
  sort_order: number;
};

type Chamada = { url: string; init?: RequestInit };

const ID_RECENTE = '5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11';
const ID_ANTIGO = 'a0c1d2e3-4567-4890-abcd-ef0123456789';

const CATEGORIAS: Categoria[] = [
  { id: 'masc_comp', name: 'Masculino Competição', gender: 'male', level: 'competition', sort_order: 1 },
  { id: 'masc_base', name: 'Masculino Base', gender: 'male', level: 'base', sort_order: 2 },
  { id: 'fem_comp', name: 'Feminino Competição', gender: 'female', level: 'competition', sort_order: 3 },
  { id: 'fem_base', name: 'Feminino Base', gender: 'female', level: 'base', sort_order: 4 },
];

const cenario = vi.hoisted(() => ({
  registros: [] as CadastroDaFila[],
  statusDaDecisao: 200,
  codigoDoErro: 'revision_conflict',
  substituidoPor: undefined as string | undefined,
  chamadas: [] as Chamada[],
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
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

function cadastro(sobrescritas: Partial<CadastroDaFila> = {}): CadastroDaFila {
  return {
    user_id: ID_RECENTE,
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
    ...sobrescritas,
  };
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

function chamadasDaFila(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      (chamada.init?.method ?? 'GET') === 'GET' &&
      urlDaChamada(chamada).pathname === '/api/admin/cadastros',
  );
}

function chamadasDeDecisao(): Chamada[] {
  return cenario.chamadas.filter((chamada) =>
    ['POST', 'PUT'].includes((chamada.init?.method ?? '').toUpperCase()),
  );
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

async function abrirRevisao(nome: string, acao: RegExp) {
  const usuario = userEvent.setup();
  await usuario.click(
    within(cartaoDoAtleta(nome)).getByRole('button', { name: acao }),
  );
  return usuario;
}

beforeEach(() => {
  cenario.registros = [];
  cenario.statusDaDecisao = 200;
  cenario.codigoDoErro = 'revision_conflict';
  cenario.substituidoPor = undefined;
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const chamada = { url: String(entrada), init };
      cenario.chamadas.push(chamada);
      const url = urlDaChamada(chamada);
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/cadastros' && metodo === 'GET') {
        return resposta({
          filter: 'pending_approval',
          total: cenario.registros.length,
          registrations: cenario.registros,
        });
      }
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return resposta({ categories: CATEGORIAS });
      }

      const decisao = url.pathname.match(
        /^\/api\/admin\/cadastros\/([^/]+)\/(aprovar|categoria)$/,
      );
      if (
        decisao !== null &&
        ((decisao[2] === 'aprovar' && metodo === 'POST') ||
          (decisao[2] === 'categoria' && metodo === 'PUT'))
      ) {
        if (cenario.statusDaDecisao !== 200) {
          return resposta(
            {
              error: {
                code: cenario.codigoDoErro,
                message: 'A ficha do cadastro mudou desde a abertura.',
              },
            },
            cenario.statusDaDecisao,
          );
        }

        const [, usuarioID, acao] = decisao;
        const corpo = JSON.parse(String(init?.body ?? '{}')) as {
          revision?: number;
          category_id?: string;
        };
        const indice = cenario.registros.findIndex(
          (registro) => registro.user_id === usuarioID,
        );
        if (indice < 0) {
          throw new Error(`decisão para cadastro desconhecido: ${usuarioID}`);
        }
        const registro = cenario.registros[indice];
        if (corpo.revision !== registro.revision) {
          return resposta(
            {
              error: {
                code: 'revision_conflict',
                message: 'A ficha do cadastro mudou desde a abertura.',
              },
            },
            409,
          );
        }

        if (acao === 'aprovar') {
          cenario.registros.splice(indice, 1);
          return resposta({
            user_id: usuarioID,
            status: 'active',
            category_id: registro.category_id,
            category_name: registro.category_name,
            revision: registro.revision + 1,
          });
        }

        const categoria = CATEGORIAS.find(
          (item) => item.id === corpo.category_id,
        );
        if (categoria === undefined) {
          return resposta(
            { error: { code: 'invalid_category', message: 'categoria inválida' } },
            422,
          );
        }
        registro.category_id = categoria.id;
        registro.category_name = categoria.name;
        registro.revision += 1;
        return resposta({
          user_id: usuarioID,
          status: 'pending_approval',
          category_id: registro.category_id,
          category_name: registro.category_name,
          revision: registro.revision,
        });
      }

      throw new Error(`chamada inesperada em B02: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('B02 · decisões de cadastro', () => {
  it('aprova com a revisão exibida e retira o cadastro da fila', async () => {
    cenario.registros = [
      cadastro(),
      cadastro({
        user_id: ID_ANTIGO,
        name: 'Atleta Pendente Antigo',
        primary_position: 'Oposta',
        category_id: 'fem_base',
        category_name: 'Feminino Base',
      }),
    ];

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/2 aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = await abrirRevisao('Atleta Recém-Enviado', /aprovar/i);
    const revisao = await screen.findByRole('dialog');
    expect(
      within(revisao).getByRole('heading', { name: /aprovar cadastro/i }),
    ).toBeInTheDocument();

    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar aprovação/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const chamada = cenario.chamadas.find(
      (item) =>
        item.init?.method === 'POST' &&
        urlDaChamada(item).pathname === `/api/admin/cadastros/${ID_RECENTE}/aprovar`,
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('B02 não enviou a aprovação');
    }
    expect(JSON.parse(String(chamada.init?.body))).toEqual({ revision: 1 });
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
    expect(chamadasDeDecisao()).toHaveLength(1);

    expect(
      await screen.findByText(/1 aguardando aprovação/i),
    ).toBeInTheDocument();
    expect(
      screen
        .getAllByRole('article')
        .some((cartao) => cartao.textContent?.includes('Atleta Recém-Enviado')),
    ).toBe(false);
    expect(screen.getByText('Atleta Pendente Antigo')).toBeInTheDocument();
    expect(chamadasDaFila().length).toBeGreaterThan(1);
  });

  it('reclassifica mantendo a pendência com a categoria e a revisão novas', async () => {
    cenario.registros = [
      cadastro(),
      cadastro({
        user_id: ID_ANTIGO,
        name: 'Atleta Pendente Antigo',
        primary_position: 'Oposta',
        category_id: 'fem_base',
        category_name: 'Feminino Base',
      }),
    ];

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/2 aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = await abrirRevisao('Atleta Recém-Enviado', /alterar/i);
    const revisao = await screen.findByRole('dialog');
    expect(
      within(revisao).getByRole('heading', { name: /alterar categoria/i }),
    ).toBeInTheDocument();
    expect(
      cenario.chamadas.some(
        (item) => urlDaChamada(item).pathname === '/api/cadastro/categorias',
      ),
    ).toBe(true);

    await usuario.click(
      await within(revisao).findByRole('button', {
        name: /(base.*feminino|feminino.*base)/i,
      }),
    );
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar alteração/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const chamada = cenario.chamadas.find(
      (item) =>
        item.init?.method === 'PUT' &&
        urlDaChamada(item).pathname === `/api/admin/cadastros/${ID_RECENTE}/categoria`,
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('B02 não enviou a reclassificação');
    }
    expect(JSON.parse(String(chamada.init?.body))).toEqual({
      category_id: 'fem_base',
      revision: 1,
    });
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamadasDeDecisao()).toHaveLength(1);

    // A pendência continua na fila, agora com a categoria nova.
    expect(
      await screen.findByText(/2 aguardando aprovação/i),
    ).toBeInTheDocument();
    const cartao = cartaoDoAtleta('Atleta Recém-Enviado');
    expect(within(cartao).getByText(/feminino base/i)).toBeInTheDocument();
    expect(chamadasDaFila().length).toBeGreaterThan(1);

    // A ficha relida leva a revisão nova para a próxima decisão.
    await usuario.click(within(cartao).getByRole('button', { name: /aprovar/i }));
    const revisaoAtualizada = await screen.findByRole('dialog');
    expect(
      within(revisaoAtualizada).getByText(/revisão 2/i),
    ).toBeInTheDocument();
  });

  it('conflito de revisão orienta atualizar a ficha sem repetir a decisão', async () => {
    cenario.registros = [cadastro()];
    cenario.statusDaDecisao = 409;
    cenario.codigoDoErro = 'revision_conflict';

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/1 aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = await abrirRevisao('Atleta Recém-Enviado', /aprovar/i);
    const revisao = await screen.findByRole('dialog');
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar aprovação/i }),
    );

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/atualiz|recarreg|revis/i);
    expect(chamadasDeDecisao()).toHaveLength(1);

    // Outra tela decidiu no intervalo: a releitura traz a revisão atual.
    cenario.registros[0] = cadastro({
      category_id: 'fem_base',
      category_name: 'Feminino Base',
      revision: 2,
    });
    const leiturasAntes = chamadasDaFila().length;

    await usuario.click(
      screen.getByRole('button', { name: /atualizar ficha/i }),
    );

    await waitFor(() => {
      expect(chamadasDaFila().length).toBeGreaterThan(leiturasAntes);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const cartao = cartaoDoAtleta('Atleta Recém-Enviado');
    expect(within(cartao).getByText(/feminino base/i)).toBeInTheDocument();
    expect(chamadasDeDecisao()).toHaveLength(1);
  });
});
