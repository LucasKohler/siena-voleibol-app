import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaEmAnalise from '../app/cadastro/em-analise/page';

// Testes da tela A06 (spec onboarding-atleta → "Acesso durante a análise e
// saída de A06"; design D2/D7 e screens/a06-cadastro-analise/CadastroAnalise.html)
// e do contrato esperado de 10.2 em web/app/cadastro/em-analise/page.tsx:
//
//   - a página exporta o componente cliente de A06, com "Cadastro enviado!",
//     o resumo da própria conta (categoria e status "Em análise") e as ações
//     "Errei minha categoria · editar" para /cadastro/categoria?editar=1 e
//     "Sair da conta";
//   - o resumo vem de GET /api/cadastro/em-analise, de mesma origem e sem
//     cache; a resposta traz user_id, name, status, category_id,
//     category_name e revision;
//   - "Sair da conta" faz POST para /api/auth/logout e volta a A01 (/);
//   - sessão recusada (401) pede nova autenticação, sem renderizar dados de
//     outra conta;
//   - o opt-in de push de A06 só pede permissão no gesto explícito, manda o
//     consentimento de aprovação com o vínculo opaco da instalação e não
//     altera as preferências da conta.
//
// A conta, a sessão e as respostas abaixo são sintéticas; a API não é chamada
// de verdade.

type Chamada = { url: string; init?: RequestInit };

const CHAVE_PUBLICA_SINTETICA = 'B'.repeat(80);
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cenario = vi.hoisted(() => ({
  empurrar: vi.fn(),
  substituir: vi.fn(),
  atualizar: vi.fn(),
  statusDoResumo: 200,
  resumo: {
    user_id: '11111111-1111-1111-1111-111111111111',
    name: 'Atleta Em Análise Sintético',
    status: 'pending_approval',
    category_id: 'masc_comp',
    category_name: 'Masculino Competição',
    revision: 3,
  } as Record<string, unknown> | null,
  statusDoLogout: 204,
  chamadas: [] as Chamada[],
}));

const push = {
  permissao: vi.fn(),
  registroDoServiceWorker: vi.fn(),
  consultarRegistro: vi.fn(),
  inscrever: vi.fn(),
  desinscrever: vi.fn(),
};

let permissaoAtual: NotificationPermission = 'default';
let descritorDoServiceWorker: PropertyDescriptor | undefined;

function criarInscricao(): PushSubscription {
  push.desinscrever = vi.fn(async () => true);
  return {
    endpoint: 'https://push.example.test/instalacao-sintetica',
    toJSON: () => ({
      endpoint: 'https://push.example.test/instalacao-sintetica',
      keys: { p256dh: 'p256dh-sintetico', auth: 'auth-sintetico' },
    }),
    unsubscribe: push.desinscrever,
  } as unknown as PushSubscription;
}

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: cenario.empurrar,
    replace: cenario.substituir,
    refresh: cenario.atualizar,
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/cadastro/em-analise',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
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

beforeEach(() => {
  cenario.empurrar.mockReset();
  cenario.substituir.mockReset();
  cenario.atualizar.mockReset();
  cenario.statusDoResumo = 200;
  cenario.statusDoLogout = 204;
  cenario.resumo = {
    user_id: '11111111-1111-1111-1111-111111111111',
    name: 'Atleta Em Análise Sintético',
    status: 'pending_approval',
    category_id: 'masc_comp',
    category_name: 'Masculino Competição',
    revision: 3,
  };
  cenario.chamadas.length = 0;
  window.localStorage.clear();

  permissaoAtual = 'default';
  push.permissao.mockReset();
  push.permissao.mockImplementation(async () => {
    permissaoAtual = 'granted';
    return 'granted';
  });
  push.registroDoServiceWorker.mockReset();
  push.consultarRegistro.mockReset();
  push.inscrever.mockReset();
  push.inscrever.mockImplementation(async () => criarInscricao());

  const registro = {
    active: {},
    pushManager: {
      getSubscription: async () => null,
      subscribe: push.inscrever,
    },
  };
  push.consultarRegistro.mockResolvedValue(registro);

  descritorDoServiceWorker = Object.getOwnPropertyDescriptor(
    navigator,
    'serviceWorker',
  );
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: push.consultarRegistro,
      register: push.registroDoServiceWorker,
      ready: Promise.resolve(registro),
    },
  });
  vi.stubGlobal('Notification', {
    get permission() {
      return permissaoAtual;
    },
    requestPermission: push.permissao,
  });
  vi.stubGlobal('PushManager', function PushManager() {});
  vi.stubGlobal('matchMedia', (consulta: string) => ({
    matches: false,
    media: consulta,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }));

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return new Response(
          cenario.resumo === null ? null : JSON.stringify(cenario.resumo),
          {
            status: cenario.statusDoResumo,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: cenario.statusDoLogout });
      }
      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return new Response(
          JSON.stringify({
            available: true,
            public_key: CHAVE_PUBLICA_SINTETICA,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'GET') {
        return new Response(JSON.stringify({ subscribed: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'PUT') {
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      throw new Error(`chamada inesperada em A06: ${metodo} ${url.pathname}`);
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

describe('A06 · cadastro em análise', () => {
  it('mostra o resumo da própria conta pendente', async () => {
    render(<PaginaEmAnalise />);

    expect(
      await screen.findByRole('heading', { name: /cadastro enviado/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Masculino Competição'),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/em análise/i).length).toBeGreaterThan(0);

    const chamada = cenario.chamadas.find(
      (item) =>
        urlDaChamada(item).pathname === '/api/cadastro/em-analise' &&
        (item.init?.method ?? 'GET').toUpperCase() === 'GET',
    );
    expect(chamada).toBeDefined();
    expect(chamada?.init?.cache).toBe('no-store');
    expect(chamada?.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('ativa o aviso de aprovação no gesto e não altera a preferência da conta', async () => {
    const usuario = userEvent.setup();
    render(<PaginaEmAnalise />);

    const ativar = await screen.findByRole('button', {
      name: 'Ativar notificações',
    });
    expect(push.permissao).not.toHaveBeenCalled();

    await usuario.click(ativar);

    expect(
      await screen.findByText(
        /notificações ativadas neste dispositivo para o aviso de aprovação/i,
      ),
    ).toBeInTheDocument();
    expect(push.permissao).toHaveBeenCalledTimes(1);
    expect(push.inscrever).toHaveBeenCalledTimes(1);

    const envio = cenario.chamadas.find(
      (chamada) =>
        urlDaChamada(chamada).pathname === '/api/push/subscription' &&
        (chamada.init?.method ?? 'GET').toUpperCase() === 'PUT',
    );
    expect(envio).toBeDefined();
    const corpo = JSON.parse(String(envio?.init?.body)) as {
      endpoint: string;
      keys: { p256dh: string; auth: string };
      approval: boolean;
    };
    expect(corpo).toEqual({
      endpoint: 'https://push.example.test/instalacao-sintetica',
      keys: { p256dh: 'p256dh-sintetico', auth: 'auth-sintetico' },
      approval: true,
    });
    expect(
      new Headers(envio?.init?.headers).get('X-Push-Installation'),
    ).toMatch(UUID);
    // A ativação de A06 é só do dispositivo: não salva preferências da conta.
    expect(
      cenario.chamadas.some(
        (chamada) => urlDaChamada(chamada).pathname === '/api/atleta/meu-perfil',
      ),
    ).toBe(false);
  });

  it('fechar o prompt nativo em A06 não inscreve e mantém o gesto disponível', async () => {
    // Fechar o prompt sem escolher resolve requestPermission com "default":
    // não é consentimento nem bloqueio.
    push.permissao.mockResolvedValueOnce('default');
    const usuario = userEvent.setup();
    render(<PaginaEmAnalise />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    );

    await waitFor(() => expect(push.permissao).toHaveBeenCalledTimes(1));
    expect(push.inscrever).not.toHaveBeenCalled();
    expect(
      cenario.chamadas.some(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/push/subscription' &&
          (chamada.init?.method ?? 'GET').toUpperCase() === 'PUT',
      ),
    ).toBe(false);
    expect(
      screen.queryByText(/permissão de notificações está bloqueada/i),
    ).toBeNull();

    // O controle continua acionável e um novo gesto pode pedir de novo.
    const tentarDeNovo = await screen.findByRole('button', {
      name: /ativar notificações|tentar novamente|tentar de novo/i,
    });
    expect(tentarDeNovo).toBeEnabled();

    await usuario.click(tentarDeNovo);

    expect(
      await screen.findByText(
        /notificações ativadas neste dispositivo para o aviso de aprovação/i,
      ),
    ).toBeInTheDocument();
    expect(push.permissao).toHaveBeenCalledTimes(2);
    expect(push.inscrever).toHaveBeenCalledTimes(1);
  });

  it('permissão negada em A06 informa o estado sem inscrever', async () => {
    push.permissao.mockResolvedValue('denied');
    const usuario = userEvent.setup();
    render(<PaginaEmAnalise />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    );

    expect(
      await screen.findByText(/permissão de notificações está bloqueada/i),
    ).toBeInTheDocument();
    expect(push.inscrever).not.toHaveBeenCalled();
    expect(
      cenario.chamadas.some(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/push/subscription' &&
          (chamada.init?.method ?? 'GET').toUpperCase() === 'PUT',
      ),
    ).toBe(false);
    // Denied é bloqueio: não há gesto de ativação para repetir no app.
    expect(
      screen.queryByRole('button', {
        name: /ativar notificações|tentar novamente|tentar de novo/i,
      }),
    ).toBeNull();
    // A tela principal de A06 continua disponível.
    expect(
      screen.getByRole('heading', { name: /cadastro enviado/i }),
    ).toBeInTheDocument();
  });

  it('oferece a edição da categoria e a saída de A06', async () => {
    render(<PaginaEmAnalise />);

    const editar = await screen.findByRole('link', {
      name: /categoria.*editar|errei minha categoria|alterar categoria/i,
    });
    expect(editar).toHaveAttribute('href', '/cadastro/categoria?editar=1');

    expect(
      screen.getByRole('button', { name: 'Sair da conta' }),
    ).toBeInTheDocument();
  });

  it('sair encerra a sessão e volta a A01', async () => {
    const usuario = userEvent.setup();
    render(<PaginaEmAnalise />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Sair da conta' }),
    );

    await waitFor(() => {
      const logout = cenario.chamadas.find(
        (item) =>
          urlDaChamada(item).pathname === '/api/auth/logout' &&
          (item.init?.method ?? '').toUpperCase() === 'POST',
      );
      expect(logout).toBeDefined();
    });

    expect(orientouPara('/')).toBe(true);
  });

  it('sessão recusada ao carregar A06 pede nova autenticação', async () => {
    cenario.statusDoResumo = 401;
    cenario.resumo = null;

    render(<PaginaEmAnalise />);

    await waitFor(() => expect(orientouPara('/login')).toBe(true));
    expect(screen.queryByText('Masculino Competição')).not.toBeInTheDocument();
  });
});
