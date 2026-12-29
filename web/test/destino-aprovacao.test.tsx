import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminCadastros from '../app/admin/cadastros/page';
import PaginaEmAnalise from '../app/cadastro/em-analise/page';
import PaginaLogin from '../app/login/page';
import { ToastProvider } from '../components/ui/toast';

// Testes do destino pós-aprovação (spec onboarding-atleta → "Destino após a
// aprovação"; design D7; tasks 15.1/15.2):
//
//   - o atleta ativo entra por A02 e o app o encaminha a /inicio, qualquer que
//     seja a sua categoria entre as quatro do catálogo;
//   - A06 consulta GET /api/cadastro/em-analise com a sessão ainda válida,
//     constata o status "active" e o navegador vai para /inicio, nas quatro
//     categorias;
//   - a aprovação fica visível apenas pelo estado das telas (B02 retira o
//     cadastro da fila e A06/A02 navegam), sem emissão automática de mensagens:
//     nenhum pedido de permissão de notificação, inscrição de push, exibição de
//     notificação ou chamada a um caminho de envio.
//
// A conta, a sessão, a ficha e as respostas abaixo são sintéticas; a API não é
// chamada de verdade e o banco é o descartável do run.

type Categoria = {
  id: string;
  name: string;
  gender: 'male' | 'female';
  level: 'competition' | 'base';
  sort_order: number;
};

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

type Chamada = { url: string; init?: RequestInit };

// As quatro categorias do catálogo, cada uma com uma conta aprovada própria.
function categoria(
  id: string,
  name: string,
  gender: Categoria['gender'],
  level: Categoria['level'],
  sort_order: number,
): Categoria {
  return { id, name, gender, level, sort_order };
}

const CONTAS_APROVADAS: Array<
  Categoria & { user_id: string; identificador: string }
> = [
  {
    ...categoria('masc_comp', 'Masculino Competição', 'male', 'competition', 1),
    user_id: '1a000000-0000-4000-8000-000000000001',
    identificador: 'aprovado.masculino.competicao@siena.invalid',
  },
  {
    ...categoria('masc_base', 'Masculino Base', 'male', 'base', 2),
    user_id: '1a000000-0000-4000-8000-000000000002',
    identificador: 'aprovado.masculino.base@siena.invalid',
  },
  {
    ...categoria('fem_comp', 'Feminino Competição', 'female', 'competition', 3),
    user_id: '1a000000-0000-4000-8000-000000000003',
    identificador: 'aprovado.feminino.competicao@siena.invalid',
  },
  {
    ...categoria('fem_base', 'Feminino Base', 'female', 'base', 4),
    user_id: '1a000000-0000-4000-8000-000000000004',
    identificador: 'aprovado.feminino.base@siena.invalid',
  },
];

const cenario = vi.hoisted(() => ({
  substituir: vi.fn(),
  empurrar: vi.fn(),
  atualizar: vi.fn(),
  chamadas: [] as Chamada[],
  statusDoLogin: 200,
  estadoDoLogin: null as Record<string, unknown> | null,
  statusDoResumo: 200,
  resumo: null as Record<string, unknown> | null,
  fila: [] as CadastroDaFila[],
}));

const notificacoes = vi.hoisted(() => ({
  pedidoDePermissao: vi.fn(),
  inscricaoDePush: vi.fn(),
  exibicao: vi.fn(),
  registroDoServiceWorker: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: cenario.empurrar,
    replace: cenario.substituir,
    refresh: cenario.atualizar,
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/login',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function resposta(corpo: unknown, status = 200): Response {
  return new Response(corpo === null ? null : JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// O destino pode ser alcançado por push ou replace; o que importa para D7 é
// que o navegador vá para /inicio e não permaneça em A02/A06.
function destinosDeNavegacao(): unknown[] {
  return [...cenario.empurrar.mock.calls, ...cenario.substituir.mock.calls].map(
    ([destino]) => destino,
  );
}

const ID_DA_APROVACAO = '2b000000-0000-4000-8000-000000000001';

function cadastroSintetico(): CadastroDaFila {
  return {
    user_id: ID_DA_APROVACAO,
    name: 'Atleta Aprovado Sintético',
    birth_date: '1998-03-14',
    primary_position: 'Levantador',
    secondary_position: null,
    jersey_number: 9,
    category_id: 'fem_base',
    category_name: 'Feminino Base',
    status: 'pending_approval',
    revision: 1,
    submitted_at: '2026-12-07T10:00:00Z',
  };
}

// Emissão automática de mensagens é o que este change não pode ter: nem
// permissão de notificação, nem inscrição de push, nem chamada a um caminho de
// envio (e-mail, WhatsApp, aviso, boas-vindas).
function semEnvioAutomatico() {
  expect(notificacoes.pedidoDePermissao).not.toHaveBeenCalled();
  expect(notificacoes.inscricaoDePush).not.toHaveBeenCalled();
  expect(notificacoes.exibicao).not.toHaveBeenCalled();
  expect(notificacoes.registroDoServiceWorker).not.toHaveBeenCalled();

  // O sino só lê a contagem de avisos (GET); isso não é envio.
  const caminhosDeEnvio = cenario.chamadas
    .filter(
      (chamada) =>
        urlDaChamada(chamada).pathname !== '/api/notificacoes' ||
        (chamada.init?.method ?? 'GET').toUpperCase() !== 'GET',
    )
    .map((chamada) => urlDaChamada(chamada).pathname)
    .filter((caminho) =>
      /notifica|push|mensage|email|whatsapp|aviso|boas-vindas|welcome/i.test(
        caminho,
      ),
    );
  expect(caminhosDeEnvio).toEqual([]);
}

let descritorDoServiceWorker: PropertyDescriptor | undefined;

beforeEach(() => {
  cenario.substituir.mockReset();
  cenario.empurrar.mockReset();
  cenario.atualizar.mockReset();
  cenario.chamadas.length = 0;
  cenario.statusDoLogin = 200;
  cenario.estadoDoLogin = null;
  cenario.statusDoResumo = 200;
  cenario.resumo = null;
  cenario.fila = [];

  notificacoes.pedidoDePermissao.mockReset();
  notificacoes.inscricaoDePush.mockReset();
  notificacoes.exibicao.mockReset();
  notificacoes.registroDoServiceWorker.mockReset();

  vi.stubGlobal('Notification', {
    requestPermission: notificacoes.pedidoDePermissao,
  });

  descritorDoServiceWorker = Object.getOwnPropertyDescriptor(
    navigator,
    'serviceWorker',
  );
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      ready: Promise.resolve({
        pushManager: { subscribe: notificacoes.inscricaoDePush },
        showNotification: notificacoes.exibicao,
      }),
      getRegistration: async () => ({
        pushManager: { subscribe: notificacoes.inscricaoDePush },
        showNotification: notificacoes.exibicao,
      }),
      register: notificacoes.registroDoServiceWorker,
    },
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada), init });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/auth/login' && metodo === 'POST') {
        return resposta(cenario.estadoDoLogin, cenario.statusDoLogin);
      }
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return resposta(cenario.resumo, cenario.statusDoResumo);
      }
      if (url.pathname === '/api/admin/cadastros' && metodo === 'GET') {
        const filtro = url.searchParams.get('status');
        const registros =
          filtro === 'pending_approval' ? cenario.fila : [];
        return resposta({
          filter: filtro,
          total: registros.length,
          registrations: registros,
        });
      }

      const aprovacao = url.pathname.match(
        /^\/api\/admin\/cadastros\/([^/]+)\/aprovar$/,
      );
      if (aprovacao !== null && metodo === 'POST') {
        const [, usuarioID] = aprovacao;
        const registro = cenario.fila.find(
          (item) => item.user_id === usuarioID,
        );
        if (registro === undefined) {
          throw new Error(`aprovação de cadastro desconhecido: ${usuarioID}`);
        }
        cenario.fila = cenario.fila.filter(
          (item) => item.user_id !== usuarioID,
        );
        return resposta({
          user_id: usuarioID,
          status: 'active',
          category_id: registro.category_id,
          category_name: registro.category_name,
          revision: registro.revision + 1,
        });
      }

      throw new Error(`chamada inesperada: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (descritorDoServiceWorker === undefined) {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  } else {
    Object.defineProperty(
      navigator,
      'serviceWorker',
      descritorDoServiceWorker,
    );
  }
});

async function preencherEEnviar(identificador: string, senha: string) {
  const usuario = userEvent.setup();
  await usuario.type(
    screen.getByLabelText('E-mail ou telefone'),
    identificador,
  );
  await usuario.type(screen.getByLabelText('Senha'), senha);
  await usuario.click(screen.getByRole('button', { name: 'Entrar' }));
}

describe('Login A02 · atleta aprovado', () => {
  it.each(CONTAS_APROVADAS)(
    'atleta ativo de $name entra e vai para /inicio',
    async ({ identificador, user_id }) => {
      cenario.estadoDoLogin = {
        user_id,
        role: 'athlete',
        status: 'active',
      };

      render(<PaginaLogin />);
      await preencherEEnviar(identificador, 'Siena@2026');

      await waitFor(() =>
        expect(destinosDeNavegacao()).toContain('/inicio'),
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      semEnvioAutomatico();

      const login = cenario.chamadas.filter(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/auth/login' &&
          (chamada.init?.method ?? '').toUpperCase() === 'POST',
      );
      expect(login).toHaveLength(1);
    },
  );
});

describe('A06 · atualização depois da aprovação', () => {
  it.each(CONTAS_APROVADAS)(
    'A06 atualizada com a aprovação de $name vai para /inicio',
    async ({ id, name, user_id }) => {
      cenario.resumo = {
        user_id,
        name: `Atleta ${name}`,
        status: 'active',
        category_id: id,
        category_name: name,
        revision: 2,
      };

      render(<PaginaEmAnalise />);

      await waitFor(() =>
        expect(destinosDeNavegacao()).toContain('/inicio'),
      );
      expect(
        screen.queryByRole('heading', { name: /cadastro enviado/i }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/em análise/i)).not.toBeInTheDocument();
      semEnvioAutomatico();

      // A atualização de A06 é somente leitura do resumo: nenhum POST de
      // logout, envio ou confirmação deve acompanhar a constatação.
      expect(
        cenario.chamadas.every(
          (chamada) => (chamada.init?.method ?? 'GET') === 'GET',
        ),
      ).toBe(true);
      expect(cenario.chamadas).toHaveLength(1);
      expect(
        urlDaChamada(cenario.chamadas[0]).pathname,
      ).toBe('/api/cadastro/em-analise');
    },
  );
});

describe('Aprovação em B02 · sem envio automático', () => {
  it('aprova e retira o cadastro da fila sem emitir mensagem', async () => {
    cenario.fila = [cadastroSintetico()];

    render(
      <ToastProvider>
        <PaginaAdminCadastros />
      </ToastProvider>,
    );

    expect(
      await screen.findByText(/1 aguardando aprovação/i),
    ).toBeInTheDocument();

    const cartao = screen
      .getAllByRole('article')
      .find((elemento) =>
        elemento.textContent?.includes('Atleta Aprovado Sintético'),
      );
    if (cartao === undefined) {
      throw new Error('cadastro sintético não apareceu na fila de B02');
    }

    const usuario = userEvent.setup();
    await usuario.click(
      within(cartao).getByRole('button', { name: /aprovar/i }),
    );
    const dialogo = await screen.findByRole('dialog');
    await usuario.click(
      within(dialogo).getByRole('button', { name: /confirmar aprovação/i }),
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      await screen.findByText(/nenhum cadastro aguardando aprovação/i),
    ).toBeInTheDocument();

    const decisao = cenario.chamadas.find(
      (chamada) =>
        (chamada.init?.method ?? '').toUpperCase() === 'POST' &&
        urlDaChamada(chamada).pathname ===
          `/api/admin/cadastros/${ID_DA_APROVACAO}/aprovar`,
    );
    expect(decisao).toBeDefined();
    expect(JSON.parse(String(decisao?.init?.body))).toEqual({ revision: 1 });

    // A interface apenas reflete o novo estado; o envio da mensagem de
    // boas-vindas é do Change 4 e não pode acontecer aqui.
    semEnvioAutomatico();
    const caminhos = cenario.chamadas.map(
      (chamada) => urlDaChamada(chamada).pathname,
    );
    expect(
      caminhos.every(
        (caminho) =>
          caminho === '/api/admin/cadastros' ||
          caminho === '/api/notificacoes' ||
          caminho === `/api/admin/cadastros/${ID_DA_APROVACAO}/aprovar`,
      ),
    ).toBe(true);
  });
});
