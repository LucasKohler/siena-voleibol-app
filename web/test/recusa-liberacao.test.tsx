import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminCadastros from '../app/admin/cadastros/page';
import PaginaLogin from '../app/login/page';
import { ToastProvider } from '../components/ui/toast';

// Testes do requisito "Recusa e liberação de conta" (spec gestao-de-cadastros →
// "Recusa e liberação de conta"; design D2/D5) e do contrato esperado de 13.2
// em web/app/login/page.tsx e web/app/admin/cadastros/page.tsx:
//
//   - A02, ao receber 403 "account_rejected" para credenciais válidas de uma
//     conta recusada, mostra em role="alert" a orientação de procurar a
//     administração do clube, distinta da falha genérica de credenciais, sem
//     emitir sessão e mantendo o formulário utilizável;
//   - o retorno do Google de uma conta recusada chega como
//     /login?erro=recusado e mostra a mesma orientação, sem chamar a API;
//   - depois da liberação, o login volta a responder 200 e A02 não exibe mais
//     a orientação de recusa; o destino por papel/status continua em 15.2;
//   - B02 oferece "Recusar" com um campo "Motivo (opcional)" e
//     "Confirmar recusa", que envia POST /api/admin/cadastros/{user_id}/recusar
//     com {"revision","reason"} (reason só quando preenchido), de mesma origem
//     e sem cache; em 200 o cadastro sai da fila de pendências e aparece na
//     área de contas recusadas;
//   - B02 tem a área "Contas recusadas", que lê
//     GET /api/admin/cadastros?status=rejected e lista a conta com o motivo
//     gravado; "Liberar" abre a confirmação da categoria pelo catálogo real e
//     "Confirmar liberação" envia POST /api/admin/cadastros/{user_id}/liberar
//     com {"category_id","revision"}. Em 200 a conta sai da lista de recusadas;
//   - o vazio de recusadas só aparece depois de GET 200 sem contas, nunca
//     durante o carregamento ou o erro;
//   - um 409 em uma aba não desabilita as ações nem reutiliza o aviso de
//     conflito da outra aba recém-carregada.
//
// A API e as contas abaixo são sintéticas; a API não é chamada de verdade.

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

type Categoria = {
  id: string;
  name: string;
  gender: string;
  level: string;
  sort_order: number;
};

type Chamada = { url: string; init?: RequestInit };

const ID_PENDENTE = '5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11';
const ID_RECUSADO = 'a0c1d2e3-4567-4890-abcd-ef0123456789';

const CATEGORIAS: Categoria[] = [
  { id: 'masc_comp', name: 'Masculino Competição', gender: 'male', level: 'competition', sort_order: 1 },
  { id: 'masc_base', name: 'Masculino Base', gender: 'male', level: 'base', sort_order: 2 },
  { id: 'fem_comp', name: 'Feminino Competição', gender: 'female', level: 'competition', sort_order: 3 },
  { id: 'fem_base', name: 'Feminino Base', gender: 'female', level: 'base', sort_order: 4 },
];

const cenario = vi.hoisted(() => ({
  parametroDaUrl: '',
  statusDoLogin: 200,
  codigoDoLogin: 'account_rejected',
  pendentes: [] as CadastroNaFila[],
  recusados: [] as CadastroNaFila[],
  statusDaDecisao: 200,
  codigoDaDecisao: 'revision_conflict',
  statusDosRecusados: 200,
  esperaDosRecusados: null as Promise<void> | null,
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
  usePathname: () => '/login',
  useSearchParams: () => new URLSearchParams(cenario.parametroDaUrl),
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

function criarEspera(): { promise: Promise<void>; liberar: () => void } {
  let liberar: () => void = () => undefined;
  const promise = new Promise<void>((resolver) => {
    liberar = () => resolver();
  });
  return { promise, liberar };
}

function chamadasDaFila(filtro: 'pending_approval' | 'rejected'): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      (chamada.init?.method ?? 'GET') === 'GET' &&
      urlDaChamada(chamada).pathname === '/api/admin/cadastros' &&
      (urlDaChamada(chamada).searchParams.get('status') ?? 'pending_approval') === filtro,
  );
}

function chamadasDeDecisao(sufixo: 'recusar' | 'liberar'): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      chamada.init?.method === 'POST' &&
      urlDaChamada(chamada).pathname.endsWith(`/${sufixo}`),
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

async function preencherLogin(identificador: string, senha: string) {
  const usuario = userEvent.setup();
  await usuario.type(screen.getByLabelText('E-mail ou telefone'), identificador);
  await usuario.type(screen.getByLabelText('Senha'), senha);
  await usuario.click(screen.getByRole('button', { name: 'Entrar' }));
}

beforeEach(() => {
  cenario.parametroDaUrl = '';
  cenario.statusDoLogin = 200;
  cenario.codigoDoLogin = 'account_rejected';
  cenario.pendentes = [];
  cenario.recusados = [];
  cenario.statusDaDecisao = 200;
  cenario.codigoDaDecisao = 'revision_conflict';
  cenario.statusDosRecusados = 200;
  cenario.esperaDosRecusados = null;
  cenario.chamadas.length = 0;
  cenario.substituidoPor = undefined;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const chamada = { url: String(entrada), init };
      cenario.chamadas.push(chamada);
      const url = urlDaChamada(chamada);
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/auth/login' && metodo === 'POST') {
        if (cenario.statusDoLogin !== 200) {
          return resposta(
            {
              error: {
                code: cenario.codigoDoLogin,
                message: 'Sua conta foi recusada. Procure a administração do clube.',
              },
            },
            cenario.statusDoLogin,
          );
        }
        return resposta({
          user_id: ID_PENDENTE,
          role: 'athlete',
          status: 'active',
        });
      }

      if (url.pathname === '/api/admin/cadastros' && metodo === 'GET') {
        const filtro = url.searchParams.get('status') ?? 'pending_approval';
        if (filtro === 'rejected' && cenario.esperaDosRecusados !== null) {
          await cenario.esperaDosRecusados;
        }
        if (filtro === 'rejected' && cenario.statusDosRecusados !== 200) {
          return resposta(
            {
              error: {
                code: 'internal',
                message: 'não foi possível carregar as contas recusadas',
              },
            },
            cenario.statusDosRecusados,
          );
        }
        const lista = filtro === 'rejected' ? cenario.recusados : cenario.pendentes;
        return resposta({
          filter: filtro === 'rejected' ? 'rejected' : 'pending_approval',
          total: lista.length,
          registrations: lista,
        });
      }

      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return resposta({ categories: CATEGORIAS });
      }

      const recusa = url.pathname.match(
        /^\/api\/admin\/cadastros\/([^/]+)\/recusar$/,
      );
      if (recusa !== null && metodo === 'POST') {
        if (cenario.statusDaDecisao !== 200) {
          return resposta(
            {
              error: {
                code: cenario.codigoDaDecisao,
                message: 'A ficha do cadastro mudou desde a abertura.',
              },
            },
            cenario.statusDaDecisao,
          );
        }
        const [, usuarioID] = recusa;
        const corpo = JSON.parse(String(init?.body ?? '{}')) as {
          revision?: number;
          reason?: string;
        };
        const indice = cenario.pendentes.findIndex(
          (registro) => registro.user_id === usuarioID,
        );
        if (indice < 0) {
          throw new Error(`recusa para cadastro desconhecido: ${usuarioID}`);
        }
        if (corpo.revision !== cenario.pendentes[indice].revision) {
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
        const [registro] = cenario.pendentes.splice(indice, 1);
        const motivo = typeof corpo.reason === 'string' ? corpo.reason.trim() : '';
        cenario.recusados.push({
          ...registro,
          status: 'rejected',
          revision: (corpo.revision ?? registro.revision) + 1,
          rejection_reason: motivo === '' ? null : motivo,
        });
        return resposta({
          user_id: usuarioID,
          status: 'rejected',
          revision: (corpo.revision ?? registro.revision) + 1,
        });
      }

      const liberacao = url.pathname.match(
        /^\/api\/admin\/cadastros\/([^/]+)\/liberar$/,
      );
      if (liberacao !== null && metodo === 'POST') {
        if (cenario.statusDaDecisao !== 200) {
          return resposta(
            {
              error: {
                code: cenario.codigoDaDecisao,
                message: 'A ficha da conta mudou desde a abertura.',
              },
            },
            cenario.statusDaDecisao,
          );
        }
        const [, usuarioID] = liberacao;
        const corpo = JSON.parse(String(init?.body ?? '{}')) as {
          revision?: number;
          category_id?: string;
        };
        const indice = cenario.recusados.findIndex(
          (registro) => registro.user_id === usuarioID,
        );
        if (indice < 0) {
          throw new Error(`liberação para conta desconhecida: ${usuarioID}`);
        }
        const registro = cenario.recusados[indice];
        const categoria = CATEGORIAS.find(
          (item) => item.id === corpo.category_id,
        );
        if (corpo.revision !== registro.revision || categoria === undefined) {
          return resposta(
            {
              error: {
                code: 'revision_conflict',
                message: 'A ficha da conta mudou desde a abertura.',
              },
            },
            409,
          );
        }
        cenario.recusados.splice(indice, 1);
        return resposta({
          user_id: usuarioID,
          status: 'active',
          category_id: categoria.id,
          category_name: categoria.name,
          revision: registro.revision + 1,
        });
      }

      throw new Error(`chamada inesperada: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('A02 · conta recusada', () => {
  it('orienta procurar a administração sem repetir a falha genérica', async () => {
    cenario.statusDoLogin = 403;
    cenario.codigoDoLogin = 'account_rejected';

    render(<PaginaLogin />);
    await preencherLogin('atleta.recusado@siena.invalid', 'Siena@2026');

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/recusad/i);
    expect(alerta).toHaveTextContent(/administra|admin/i);
    expect(alerta).not.toHaveTextContent(/incorretos/i);
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument();
  });

  it('mostra a orientação no retorno do Google de conta recusada', async () => {
    cenario.parametroDaUrl = 'erro=recusado';

    render(<PaginaLogin />);

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/recusad/i);
    expect(alerta).toHaveTextContent(/administra|admin/i);
    expect(cenario.chamadas).toHaveLength(0);
  });

  it('volta a entrar normalmente depois da liberação', async () => {
    cenario.statusDoLogin = 200;

    render(<PaginaLogin />);
    await preencherLogin('atleta.recusado@siena.invalid', 'Siena@2026');

    await waitFor(() => expect(cenario.chamadas).toHaveLength(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('B02 · recusa e liberação', () => {
  it('recusa com motivo opcional e move o cadastro para as contas recusadas', async () => {
    cenario.pendentes = [cadastro()];

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/1 aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = userEvent.setup();
    await usuario.click(
      within(cartaoDoAtleta('Atleta Recém-Enviado')).getByRole('button', {
        name: /recusar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    expect(
      within(revisao).getByRole('heading', { name: /recusar cadastro/i }),
    ).toBeInTheDocument();

    await usuario.type(
      within(revisao).getByLabelText(/motivo/i),
      'documento ilegível',
    );
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar recusa/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const chamada = chamadasDeDecisao('recusar')[0];
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('B02 não enviou a recusa');
    }
    expect(JSON.parse(String(chamada.init?.body))).toEqual({
      revision: 1,
      reason: 'documento ilegível',
    });
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
    expect(urlDaChamada(chamada).pathname).toBe(
      `/api/admin/cadastros/${ID_PENDENTE}/recusar`,
    );

    expect(
      await screen.findByText(/nenhum cadastro aguardando aprovação/i),
    ).toBeInTheDocument();

    // A conta recusada passa a ser localizável na área de gestão, com o motivo.
    await usuario.click(
      screen.getByRole('button', { name: /contas recusadas/i }),
    );
    await waitFor(() => {
      expect(chamadasDaFila('rejected').length).toBeGreaterThan(0);
    });
    const cartaoRecusado = await waitFor(() =>
      cartaoDoAtleta('Atleta Recém-Enviado'),
    );
    expect(
      within(cartaoRecusado).getByText(/documento ilegível/i),
    ).toBeInTheDocument();
  });

  it('recusa sem motivo não inventa um texto de justificativa', async () => {
    cenario.pendentes = [cadastro()];

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/1 aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = userEvent.setup();
    await usuario.click(
      within(cartaoDoAtleta('Atleta Recém-Enviado')).getByRole('button', {
        name: /recusar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar recusa/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const chamada = chamadasDeDecisao('recusar')[0];
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('B02 não enviou a recusa');
    }
    const corpo = JSON.parse(String(chamada.init?.body)) as {
      revision?: number;
      reason?: string;
    };
    expect(corpo.revision).toBe(1);
    expect((corpo.reason ?? '').trim()).toBe('');
  });

  it('libera a conta recusada com a categoria confirmada no catálogo', async () => {
    cenario.recusados = [recusado()];

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/nenhum cadastro aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: /contas recusadas/i }),
    );
    expect(await screen.findByText('Atleta Recusado')).toBeInTheDocument();
    expect(screen.getByText(/documento ilegível/i)).toBeInTheDocument();

    await usuario.click(
      within(cartaoDoAtleta('Atleta Recusado')).getByRole('button', {
        name: /liberar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    expect(
      within(revisao).getByRole('heading', { name: /liberar conta/i }),
    ).toBeInTheDocument();

    await usuario.click(
      await within(revisao).findByRole('button', {
        name: /feminino base/i,
      }),
    );
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar liberação/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const chamada = chamadasDeDecisao('liberar')[0];
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('B02 não enviou a liberação');
    }
    expect(JSON.parse(String(chamada.init?.body))).toEqual({
      category_id: 'fem_base',
      revision: 1,
    });
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
    expect(urlDaChamada(chamada).pathname).toBe(
      `/api/admin/cadastros/${ID_RECUSADO}/liberar`,
    );

    await waitFor(() => {
      expect(screen.queryByText('Atleta Recusado')).toBeNull();
    });
  });

  it('esconde o vazio de recusadas durante o carregamento e o erro', async () => {
    cenario.statusDosRecusados = 500;
    const espera = criarEspera();
    cenario.esperaDosRecusados = espera.promise;

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/nenhum cadastro aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: /contas recusadas/i }),
    );

    expect(
      await screen.findByText(/carregando as contas recusadas/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/contas recusadas aparecem aqui/i),
    ).not.toBeInTheDocument();

    await act(async () => {
      espera.liberar();
    });

    expect(
      await screen.findByText(/não foi possível carregar as contas recusadas/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/contas recusadas aparecem aqui/i),
    ).not.toBeInTheDocument();
  });

  it('mostra o vazio de recusadas depois de GET 200 sem contas', async () => {
    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/nenhum cadastro aguardando aprovação/i),
    ).toBeInTheDocument();

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /contas recusadas/i }));

    expect(
      await screen.findByText(/contas recusadas aparecem aqui/i),
    ).toBeInTheDocument();
    expect(chamadasDaFila('rejected')).toHaveLength(1);
  });

  it('conflito em pendentes não trava a aba recusadas recém-carregada', async () => {
    cenario.pendentes = [cadastro()];
    cenario.recusados = [recusado()];
    cenario.statusDaDecisao = 409;

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/1 aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = userEvent.setup();
    await usuario.click(
      within(cartaoDoAtleta('Atleta Recém-Enviado')).getByRole('button', {
        name: /recusar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar recusa/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /atualiz|mudou desde a abertura/i,
    );

    await usuario.click(
      screen.getByRole('button', { name: /contas recusadas/i }),
    );
    expect(await screen.findByText('Atleta Recusado')).toBeInTheDocument();

    expect(
      screen.queryByText(/A ficha .* mudou desde a abertura/i),
    ).not.toBeInTheDocument();
    expect(
      within(cartaoDoAtleta('Atleta Recusado')).getByRole('button', {
        name: /liberar/i,
      }),
    ).toBeEnabled();
  });

  it('conflito em recusadas não trava a aba de pendentes', async () => {
    cenario.pendentes = [cadastro()];
    cenario.recusados = [recusado()];

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/1 aguardando aprovação/i),
    ).toBeInTheDocument();

    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: /contas recusadas/i }),
    );
    expect(await screen.findByText('Atleta Recusado')).toBeInTheDocument();

    cenario.statusDaDecisao = 409;
    await usuario.click(
      within(cartaoDoAtleta('Atleta Recusado')).getByRole('button', {
        name: /liberar/i,
      }),
    );
    const revisao = await screen.findByRole('dialog');
    await usuario.click(
      await within(revisao).findByRole('button', { name: /feminino base/i }),
    );
    await usuario.click(
      within(revisao).getByRole('button', { name: /confirmar liberação/i }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /atualiz|mudou desde a abertura/i,
    );

    await usuario.click(screen.getByRole('button', { name: /pendentes/i }));
    expect(
      await screen.findByText('Atleta Recém-Enviado'),
    ).toBeInTheDocument();

    expect(
      screen.queryByText(/A ficha .* mudou desde a abertura/i),
    ).not.toBeInTheDocument();
    expect(
      within(cartaoDoAtleta('Atleta Recém-Enviado')).getByRole('button', {
        name: /aprovar/i,
      }),
    ).toBeEnabled();
  });
});
