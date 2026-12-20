import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../components/ui/toast';
import PaginaMeuPerfil from '../app/(atleta)/meu-perfil/page';

// Testes de A22 (spec perfil-atleta → "Leitura e edição dos próprios dados em
// A22", "Preferências de push persistidas" e "Saída em A22"; design D4 e
// screens/a22-meu-perfil/MeuPerfil.html):
//
//   - a tela lê GET /api/atleta/meu-perfil de mesma origem e sem cache e
//     apresenta nome, nascimento completo, posições, camisa, contato e
//     categoria do titular, sem o atalho "Modo Admin" da referência;
//   - dados e preferências são enviados em um único PATCH com a revisão lida,
//     feedback "Alterações salvas" e a resposta canônica atualiza a tela; a
//     persistência sobrevive a desmontar e montar A22 de novo;
//   - posição secundária, camisa e contato vazios são enviados como null;
//   - um 422 destaca o campo rejeitado e um 409 oferece "Recarregar dados",
//     que relê a ficha e atualiza a revisão antes do próximo salvamento;
//   - durante o PATCH e a releitura os controles ficam bloqueados, e depois de
//     um 409 nenhum envio usa a revisão antiga; se a releitura falha, o
//     conflito e o rascunho permanecem até uma nova tentativa bem-sucedida;
//   - "Sair da conta" reutiliza o BotaoSair, encerra a sessão na mesma origem e
//     volta a A01 (/);
//   - sessão recusada volta ao login, sessão sem o papel de atleta mostra o
//     bloqueio e uma falha de leitura tem nova tentativa;
//   - salvar preferências não chama Notification.requestPermission nem a
//     inscrição de push do service worker; a inscrição da instalação é uma
//     ação explícita separada, com o vínculo opaco e sem PATCH do formulário.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type Perfil = {
  athlete: {
    name: string;
    birth_date: string;
    primary_position: string;
    secondary_position: string | null;
    jersey_number: number | null;
    contact_phone: string | null;
  };
  category: {
    id: string;
    name: string;
    gender: string;
    level: string;
  };
  preferences: {
    push_training_reminders: boolean;
    push_league_and_billing: boolean;
  };
  revision: number;
};

type PedidoDeEdicao = {
  revision: number;
  name: string;
  birth_date: string;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  contact_phone: string | null;
  push_training_reminders: boolean;
  push_league_and_billing: boolean;
};

type Chamada = { url: string; init?: RequestInit };

const CAMINHO_DO_PERFIL = '/api/atleta/meu-perfil';
const CHAVE_PUBLICA_SINTETICA = 'B'.repeat(80);
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function perfilInicial(): Perfil {
  return {
    athlete: {
      name: 'Rafael Moura',
      birth_date: '1999-05-14',
      primary_position: 'Levantador',
      secondary_position: 'Ponteiro',
      jersey_number: 7,
      contact_phone: '+5551998124407',
    },
    category: {
      id: 'masc_comp',
      name: 'Masculino Competição',
      gender: 'male',
      level: 'competition',
    },
    preferences: {
      push_training_reminders: false,
      push_league_and_billing: false,
    },
    revision: 1,
  };
}

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  statusDaLeitura: 200,
  falhaDaEdicao: null as null | { status: number; corpo: unknown },
  adiarEdicao: false,
  liberarEdicao: null as null | (() => void),
  adiarLeitura: false,
  liberarLeitura: null as null | (() => void),
  perfil: null as Perfil | null,
  pushInscrito: false,
  chamadas: [] as Chamada[],
}));

const push = {
  permissao: vi.fn(),
  registroDoServiceWorker: vi.fn(),
  consultarRegistro: vi.fn(),
  lerInscricaoLocal: vi.fn(),
  inscricaoDePush: vi.fn(),
  cancelarInscricao: vi.fn(),
  exibicao: vi.fn(),
};

let permissaoAtual: NotificationPermission = 'default';

function criarInscricao(): PushSubscription {
  return {
    endpoint: 'https://push.example.test/instalacao-sintetica',
    toJSON: () => ({
      endpoint: 'https://push.example.test/instalacao-sintetica',
      keys: { p256dh: 'p256dh-sintetico', auth: 'auth-sintetico' },
    }),
    unsubscribe: push.cancelarInscricao,
  } as unknown as PushSubscription;
}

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
  usePathname: () => '/meu-perfil',
}));

function resposta(corpo: unknown, status = 200): Response {
  return new Response(corpo === undefined ? null : JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function chamadasDe(metodo: string, caminho: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) =>
      (chamada.init?.method ?? 'GET').toUpperCase() === metodo &&
      urlDaChamada(chamada).pathname === caminho,
  );
}

function corpoDoPatch(chamada: Chamada): PedidoDeEdicao {
  return JSON.parse(String(chamada.init?.body)) as PedidoDeEdicao;
}

function montar() {
  return render(
    <ToastProvider>
      <PaginaMeuPerfil />
    </ToastProvider>,
  );
}

let descritorDoServiceWorker: PropertyDescriptor | undefined;

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.statusDaLeitura = 200;
  cenario.falhaDaEdicao = null;
  cenario.adiarEdicao = false;
  cenario.liberarEdicao = null;
  cenario.adiarLeitura = false;
  cenario.liberarLeitura = null;
  cenario.perfil = perfilInicial();
  cenario.pushInscrito = false;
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
  push.lerInscricaoLocal.mockReset();
  push.lerInscricaoLocal.mockResolvedValue(null);
  push.inscricaoDePush.mockReset();
  push.inscricaoDePush.mockImplementation(async () => criarInscricao());
  push.cancelarInscricao.mockReset();
  push.cancelarInscricao.mockResolvedValue(true);
  push.exibicao.mockReset();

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

  const registro = {
    active: {},
    pushManager: {
      getSubscription: push.lerInscricaoLocal,
      subscribe: push.inscricaoDePush,
    },
    showNotification: push.exibicao,
  };
  push.consultarRegistro.mockResolvedValue(registro);

  descritorDoServiceWorker = Object.getOwnPropertyDescriptor(
    navigator,
    'serviceWorker',
  );
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: push.registroDoServiceWorker,
      getRegistration: push.consultarRegistro,
      ready: Promise.resolve(registro),
    },
  });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === CAMINHO_DO_PERFIL && metodo === 'GET') {
        if (cenario.adiarLeitura) {
          cenario.adiarLeitura = false;
          await new Promise<void>((resolver) => {
            cenario.liberarLeitura = () => resolver();
          });
        }
        return cenario.statusDaLeitura === 200
          ? resposta(cenario.perfil)
          : resposta(null, cenario.statusDaLeitura);
      }

      if (url.pathname === CAMINHO_DO_PERFIL && metodo === 'PATCH') {
        if (cenario.adiarEdicao) {
          cenario.adiarEdicao = false;
          await new Promise<void>((resolver) => {
            cenario.liberarEdicao = () => resolver();
          });
        }
        if (cenario.falhaDaEdicao !== null) {
          return resposta(
            cenario.falhaDaEdicao.corpo,
            cenario.falhaDaEdicao.status,
          );
        }
        const pedido = corpoDoPatch({ url: String(entrada), init });
        const anterior = cenario.perfil ?? perfilInicial();
        cenario.perfil = {
          athlete: {
            name: pedido.name,
            birth_date: pedido.birth_date,
            primary_position: pedido.primary_position,
            secondary_position: pedido.secondary_position,
            jersey_number: pedido.jersey_number,
            contact_phone: pedido.contact_phone,
          },
          category: anterior.category,
          preferences: {
            push_training_reminders: pedido.push_training_reminders,
            push_league_and_billing: pedido.push_league_and_billing,
          },
          revision: pedido.revision + 1,
        };
        return resposta(cenario.perfil);
      }

      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }

      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return resposta({
          available: true,
          public_key: CHAVE_PUBLICA_SINTETICA,
        });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'GET') {
        return resposta({ subscribed: cenario.pushInscrito });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'PUT') {
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'DELETE') {
        cenario.pushInscrito = false;
        return new Response(null, { status: 204 });
      }

      throw new Error(`chamada inesperada em A22: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (descritorDoServiceWorker === undefined) {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  } else {
    Object.defineProperty(
      navigator,
      'serviceWorker',
      descritorDoServiceWorker,
    );
  }
});

describe('A22 · Meu Perfil', () => {
  it('mostra os dados do titular, as preferências iniciais e o retorno à Home', async () => {
    montar();

    expect(
      await screen.findByRole('heading', { name: 'Rafael Moura' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Meu Perfil' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Levantador · #7 · 14/05/1999'),
    ).toBeInTheDocument();
    expect(screen.getByText('Competição · Masculino')).toBeInTheDocument();

    expect(screen.getByLabelText('Nome completo')).toHaveValue('Rafael Moura');
    const dataDeNascimento = screen.getByLabelText('Data de nascimento');
    expect(dataDeNascimento).toHaveValue('14/05/1999');
    expect(dataDeNascimento).toHaveAttribute('type', 'text');
    expect(dataDeNascimento).toHaveAttribute('placeholder', 'dd/mm/aaaa');
    expect(document.querySelector('input[type="date"]')).toBeNull();
    expect(screen.getByLabelText('Celular / WhatsApp')).toHaveValue(
      '(51) 99812-4407',
    );
    expect(screen.getByLabelText('Posição principal')).toHaveValue(
      'Levantador',
    );
    expect(screen.getByLabelText('Posição secundária')).toHaveValue(
      'Ponteiro',
    );
    expect(screen.getByLabelText('Camisa')).toHaveValue(7);

    expect(
      screen.getByRole('checkbox', { name: /lembretes de treino/i }),
    ).not.toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: /liga e cobranças/i }),
    ).not.toBeChecked();
    // A antecedência dos lembretes é 24h e 5h; 3h é o prazo de resposta.
    expect(
      screen.getByText(/avisos 24h e 5h antes do treino/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/24h e 3h/i)).toBeNull();
    expect(
      screen.getByText(/ativar as notificações neste dispositivo é uma ação separada/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('link', { name: 'Voltar para Início' }),
    ).toHaveAttribute('href', '/inicio');
    // O atalho "Modo Admin" da referência fica fora da experiência do atleta.
    expect(screen.queryByText('Modo Admin')).toBeNull();

    const leituras = chamadasDe('GET', CAMINHO_DO_PERFIL);
    expect(leituras).toHaveLength(1);
    expect(leituras[0].init?.cache).toBe('no-store');
    expect(leituras[0].init?.credentials).toBe('same-origin');

    expect(push.permissao).not.toHaveBeenCalled();
    expect(push.registroDoServiceWorker).not.toHaveBeenCalled();
    expect(push.inscricaoDePush).not.toHaveBeenCalled();
  });

  it('edita a data de nascimento em dd/mm/aaaa e envia ISO no PATCH', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    const data = screen.getByLabelText('Data de nascimento');
    await usuario.clear(data);
    await usuario.type(data, '15052000');

    expect(data).toHaveValue('15/05/2000');
    expect(document.querySelector('input[type="date"]')).toBeNull();

    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );
    expect(await screen.findByText('Alterações salvas')).toBeInTheDocument();

    const pedidos = chamadasDe('PATCH', CAMINHO_DO_PERFIL);
    expect(pedidos).toHaveLength(1);
    expect(corpoDoPatch(pedidos[0]).birth_date).toBe('2000-05-15');
    expect(
      screen.getByText('Levantador · #7 · 15/05/2000'),
    ).toBeInTheDocument();
  });

  it('reserva espaçamento inferior para a barra de navegação não cobrir preferências e saída', async () => {
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    const main = document.querySelector('main');
    if (main === null) throw new Error('Conteúdo do perfil ausente');
    const classes = main.getAttribute('class')?.split(/\s+/) ?? [];
    expect(
      classes.some((classe) => classe === 'pb-28' || classe === 'pb-32'),
    ).toBe(true);

    const preferencias = screen.getByRole('checkbox', {
      name: /lembretes de treino/i,
    });
    const sair = screen.getByRole('button', { name: 'Sair da conta' });
    expect(main).toContainElement(preferencias);
    expect(main).toContainElement(sair);
  });

  it('salva dados e preferências em um só PATCH, confirma e não pede push', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    const nome = screen.getByLabelText('Nome completo');
    await usuario.clear(nome);
    await usuario.type(nome, '  Rafael Moura Editado  ');

    await usuario.selectOptions(
      screen.getByLabelText('Posição principal'),
      'Central',
    );
    await usuario.selectOptions(
      screen.getByLabelText('Posição secundária'),
      '',
    );

    const camisa = screen.getByLabelText('Camisa');
    await usuario.clear(camisa);
    await usuario.type(camisa, '12');

    const telefone = screen.getByLabelText('Celular / WhatsApp');
    await usuario.clear(telefone);
    await usuario.type(telefone, '(51) 98888-7777');

    await usuario.click(
      screen.getByRole('checkbox', { name: /lembretes de treino/i }),
    );

    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(await screen.findByText('Alterações salvas')).toBeInTheDocument();

    const pedidos = chamadasDe('PATCH', CAMINHO_DO_PERFIL);
    expect(pedidos).toHaveLength(1);
    expect(corpoDoPatch(pedidos[0])).toEqual({
      revision: 1,
      name: 'Rafael Moura Editado',
      birth_date: '1999-05-14',
      primary_position: 'Central',
      secondary_position: null,
      jersey_number: 12,
      contact_phone: '(51) 98888-7777',
      push_training_reminders: true,
      push_league_and_billing: false,
    });
    expect(
      new Headers(pedidos[0].init?.headers).get('content-type'),
    ).toBe('application/json');

    expect(
      screen.getByRole('heading', { name: 'Rafael Moura Editado' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Celular / WhatsApp')).toHaveValue(
      '(51) 98888-7777',
    );
    expect(
      screen.getByRole('checkbox', { name: /lembretes de treino/i }),
    ).toBeChecked();

    expect(push.permissao).not.toHaveBeenCalled();
    expect(push.registroDoServiceWorker).not.toHaveBeenCalled();
    expect(push.inscricaoDePush).not.toHaveBeenCalled();
  });

  it('salva a preferência sem inscrever e ativa o dispositivo só em ação separada', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    await usuario.click(
      screen.getByRole('checkbox', { name: /lembretes de treino/i }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );
    expect(await screen.findByText('Alterações salvas')).toBeInTheDocument();

    // Salvar A22 persiste a preferência da conta e não toca no dispositivo.
    expect(chamadasDe('PATCH', CAMINHO_DO_PERFIL)).toHaveLength(1);
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
    expect(push.permissao).not.toHaveBeenCalled();
    expect(push.inscricaoDePush).not.toHaveBeenCalled();

    const ativar = await screen.findByRole('button', {
      name: 'Ativar notificações',
    });
    await usuario.click(ativar);

    expect(
      await screen.findByText(
        'Notificações ativadas neste dispositivo para os lembretes de treino.',
      ),
    ).toBeInTheDocument();
    expect(push.permissao).toHaveBeenCalledTimes(1);
    expect(push.inscricaoDePush).toHaveBeenCalledTimes(1);

    const envios = chamadasDe('PUT', '/api/push/subscription');
    expect(envios).toHaveLength(1);
    const corpo = JSON.parse(String(envios[0].init?.body)) as {
      endpoint: string;
      keys: { p256dh: string; auth: string };
      approval: boolean;
    };
    expect(corpo).toEqual({
      endpoint: 'https://push.example.test/instalacao-sintetica',
      keys: { p256dh: 'p256dh-sintetico', auth: 'auth-sintetico' },
      approval: false,
    });
    expect(
      new Headers(envios[0].init?.headers).get('X-Push-Installation'),
    ).toMatch(UUID);
    // A ativação não reenvia o formulário nem muda a preferência salva.
    expect(chamadasDe('PATCH', CAMINHO_DO_PERFIL)).toHaveLength(1);
    expect(
      screen.getByRole('checkbox', { name: /lembretes de treino/i }),
    ).toBeChecked();
  });

  it('fechar o prompt nativo em A22 não inscreve e mantém o gesto disponível', async () => {
    // Fechar o prompt sem escolher resolve requestPermission com "default":
    // não é consentimento nem bloqueio.
    push.permissao.mockResolvedValueOnce('default');
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    await usuario.click(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    );

    await waitFor(() => expect(push.permissao).toHaveBeenCalledTimes(1));
    expect(push.inscricaoDePush).not.toHaveBeenCalled();
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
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
        'Notificações ativadas neste dispositivo para os lembretes de treino.',
      ),
    ).toBeInTheDocument();
    expect(push.permissao).toHaveBeenCalledTimes(2);
    expect(push.inscricaoDePush).toHaveBeenCalledTimes(1);
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(1);
  });

  it('desativa neste dispositivo sem alterar a preferência da conta', async () => {
    cenario.pushInscrito = true;
    push.lerInscricaoLocal.mockResolvedValue(criarInscricao());
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    await usuario.click(
      await screen.findByRole('button', { name: 'Desativar neste dispositivo' }),
    );

    expect(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    ).toBeInTheDocument();
    expect(chamadasDe('DELETE', '/api/push/subscription')).toHaveLength(1);
    expect(push.cancelarInscricao).toHaveBeenCalledTimes(1);
    expect(chamadasDe('PATCH', CAMINHO_DO_PERFIL)).toHaveLength(0);
    expect(
      screen.getByRole('checkbox', { name: /lembretes de treino/i }),
    ).not.toBeChecked();
    expect(push.permissao).not.toHaveBeenCalled();
  });

  it('mantém os dados gravados depois de recarregar a tela', async () => {
    const usuario = userEvent.setup();
    const { unmount } = montar();
    await screen.findByDisplayValue('Rafael Moura');

    const nome = screen.getByLabelText('Nome completo');
    await usuario.clear(nome);
    await usuario.type(nome, 'Nome Persistido');
    await usuario.click(
      screen.getByRole('checkbox', { name: /liga e cobranças/i }),
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );
    await screen.findByText('Alterações salvas');

    unmount();
    montar();

    expect(
      await screen.findByDisplayValue('Nome Persistido'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: /liga e cobranças/i }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: /lembretes de treino/i }),
    ).not.toBeChecked();
    expect(chamadasDe('GET', CAMINHO_DO_PERFIL)).toHaveLength(2);
  });

  it('envia null ao limpar posição secundária, camisa e contato', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    await usuario.selectOptions(
      screen.getByLabelText('Posição secundária'),
      '',
    );
    await usuario.clear(screen.getByLabelText('Camisa'));
    await usuario.clear(screen.getByLabelText('Celular / WhatsApp'));

    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );
    expect(await screen.findByText('Alterações salvas')).toBeInTheDocument();

    const pedidos = chamadasDe('PATCH', CAMINHO_DO_PERFIL);
    expect(pedidos).toHaveLength(1);
    const corpo = corpoDoPatch(pedidos[0]);
    expect(corpo.secondary_position).toBeNull();
    expect(corpo.jersey_number).toBeNull();
    expect(corpo.contact_phone).toBeNull();

    expect(
      screen.getByText('Levantador · 14/05/1999'),
    ).toBeInTheDocument();
    expect(
      (screen.getByLabelText('Camisa') as HTMLInputElement).value,
    ).toBe('');
    expect(screen.getByLabelText('Celular / WhatsApp')).toHaveValue('');
  });

  it('valida o formulário antes de enviar e limpa o erro ao corrigir', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    const nome = screen.getByLabelText('Nome completo');
    await usuario.clear(nome);
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(await screen.findByText('Informe o nome completo.')).toBeInTheDocument();
    expect(nome).toHaveAttribute('aria-invalid', 'true');
    expect(chamadasDe('PATCH', CAMINHO_DO_PERFIL)).toHaveLength(0);

    await usuario.type(nome, 'Rafael');
    expect(screen.queryByText('Informe o nome completo.')).toBeNull();
  });

  it('destaca o campo rejeitado pela API em um 422', async () => {
    cenario.falhaDaEdicao = {
      status: 422,
      corpo: {
        error: {
          code: 'invalid_data',
          message: 'dados do perfil inválidos',
          field: 'contact_phone',
        },
      },
    };
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(
      await screen.findByText('Informe um celular válido com DDD.'),
    ).toBeInTheDocument();
    const telefone = screen.getByLabelText('Celular / WhatsApp');
    expect(telefone).toHaveAttribute('aria-invalid', 'true');
    expect(telefone).toHaveAttribute(
      'aria-describedby',
      'erro-perfil-contato',
    );
    expect(screen.queryByText('Alterações salvas')).toBeNull();
  });

  it('em conflito, oferece recarregar e usa a revisão nova no próximo salvamento', async () => {
    cenario.falhaDaEdicao = {
      status: 409,
      corpo: {
        error: {
          code: 'revision_conflict',
          message: 'o perfil mudou desde a abertura',
        },
      },
    };
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(
      await screen.findByText(/alterado em outro dispositivo/i),
    ).toBeInTheDocument();

    const maisNovo = perfilInicial();
    maisNovo.athlete.name = 'Rafael Atualizado';
    maisNovo.revision = 2;
    cenario.perfil = maisNovo;
    cenario.falhaDaEdicao = null;

    await usuario.click(
      screen.getByRole('button', { name: 'Recarregar dados' }),
    );

    expect(
      await screen.findByDisplayValue('Rafael Atualizado'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/alterado em outro dispositivo/i)).toBeNull();
    expect(chamadasDe('GET', CAMINHO_DO_PERFIL)).toHaveLength(2);

    const nome = screen.getByLabelText('Nome completo');
    await usuario.clear(nome);
    await usuario.type(nome, 'Depois do recarregar');
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );
    await screen.findByText('Alterações salvas');

    const pedidos = chamadasDe('PATCH', CAMINHO_DO_PERFIL);
    expect(pedidos).toHaveLength(2);
    expect(corpoDoPatch(pedidos[1]).revision).toBe(2);
  });

  it('bloqueia a edição e o envio enquanto o PATCH está pendente', async () => {
    cenario.adiarEdicao = true;
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );

    await waitFor(() => {
      expect(cenario.liberarEdicao).not.toBeNull();
    });
    expect(chamadasDe('PATCH', CAMINHO_DO_PERFIL)).toHaveLength(1);

    expect(screen.getByLabelText('Nome completo')).toBeDisabled();
    expect(screen.getByLabelText('Data de nascimento')).toBeDisabled();
    expect(screen.getByLabelText('Celular / WhatsApp')).toBeDisabled();
    expect(screen.getByLabelText('Posição principal')).toBeDisabled();
    expect(screen.getByLabelText('Posição secundária')).toBeDisabled();
    expect(screen.getByLabelText('Camisa')).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: /lembretes de treino/i }),
    ).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: /liga e cobranças/i }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    ).toBeDisabled();

    await act(async () => {
      cenario.liberarEdicao?.();
    });

    expect(await screen.findByText('Alterações salvas')).toBeInTheDocument();
    expect(screen.getByLabelText('Nome completo')).not.toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    ).not.toBeDisabled();
  });

  it('mantém conflito e rascunho quando a releitura falha e recupera na tentativa seguinte', async () => {
    cenario.falhaDaEdicao = {
      status: 409,
      corpo: {
        error: {
          code: 'revision_conflict',
          message: 'o perfil mudou desde a abertura',
        },
      },
    };
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    const nome = screen.getByLabelText('Nome completo');
    await usuario.clear(nome);
    await usuario.type(nome, 'Rascunho preservado');
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(
      await screen.findByText(/alterado em outro dispositivo/i),
    ).toBeInTheDocument();
    const botaoSalvar = () =>
      screen.getByRole('button', { name: 'Salvar alterações' });
    expect(botaoSalvar()).toBeDisabled();
    expect(chamadasDe('PATCH', CAMINHO_DO_PERFIL)).toHaveLength(1);

    // Nem a submissão direta do formulário reenvia com a revisão velha.
    const formularioDoPerfil = botaoSalvar().closest('form');
    if (formularioDoPerfil === null) {
      throw new Error(
        'o botão "Salvar alterações" precisa estar dentro do formulário',
      );
    }
    fireEvent.submit(formularioDoPerfil);
    expect(chamadasDe('PATCH', CAMINHO_DO_PERFIL)).toHaveLength(1);

    cenario.statusDaLeitura = 500;
    cenario.adiarLeitura = true;
    await usuario.click(
      screen.getByRole('button', { name: 'Recarregar dados' }),
    );

    await waitFor(() => {
      expect(cenario.liberarLeitura).not.toBeNull();
    });
    expect(screen.getByLabelText('Nome completo')).toBeDisabled();
    expect(botaoSalvar()).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Recarregar dados' }),
    ).toBeDisabled();

    await act(async () => {
      cenario.liberarLeitura?.();
    });

    expect(
      await screen.findByText(/não foi possível recarregar o perfil/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/alterado em outro dispositivo/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nome completo')).toHaveValue(
      'Rascunho preservado',
    );
    expect(botaoSalvar()).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Recarregar dados' }),
    ).toBeEnabled();
    expect(chamadasDe('GET', CAMINHO_DO_PERFIL)).toHaveLength(2);

    const maisNovo = perfilInicial();
    maisNovo.athlete.name = 'Rafael Atualizado';
    maisNovo.revision = 2;
    cenario.perfil = maisNovo;
    cenario.statusDaLeitura = 200;

    await usuario.click(
      screen.getByRole('button', { name: 'Recarregar dados' }),
    );

    expect(
      await screen.findByDisplayValue('Rafael Atualizado'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/alterado em outro dispositivo/i)).toBeNull();
    expect(
      screen.queryByText(/não foi possível recarregar o perfil/i),
    ).toBeNull();
    expect(botaoSalvar()).toBeEnabled();
    expect(chamadasDe('GET', CAMINHO_DO_PERFIL)).toHaveLength(3);

    cenario.falhaDaEdicao = null;
    await usuario.click(botaoSalvar());
    await screen.findByText('Alterações salvas');

    const pedidos = chamadasDe('PATCH', CAMINHO_DO_PERFIL);
    expect(pedidos).toHaveLength(2);
    expect(corpoDoPatch(pedidos[1]).revision).toBe(2);
  });

  it('sai da conta pela mesma origem e volta a A01', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByDisplayValue('Rafael Moura');

    await usuario.click(screen.getByRole('button', { name: 'Sair da conta' }));

    await waitFor(() => {
      expect(cenario.substituidoPor).toBe('/');
    });
    const saidas = chamadasDe('POST', '/api/auth/logout');
    expect(saidas).toHaveLength(1);
    expect(urlDaChamada(saidas[0]).origin).toBe('http://localhost:3000');
  });

  it('sessão recusada volta ao login sem renderizar a ficha', async () => {
    cenario.statusDaLeitura = 401;
    montar();

    await waitFor(() => {
      expect(cenario.substituidoPor).toBe('/login');
    });
    expect(screen.queryByDisplayValue('Rafael Moura')).toBeNull();
  });

  it('sessão sem o papel de atleta mostra o bloqueio', async () => {
    cenario.statusDaLeitura = 403;
    montar();

    expect(
      await screen.findByText('Acesso restrito ao perfil'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Salvar alterações' }),
    ).toBeNull();
  });

  it('falha de leitura oferece uma nova tentativa', async () => {
    cenario.statusDaLeitura = 500;
    const usuario = userEvent.setup();
    montar();

    expect(
      await screen.findByText('Não foi possível carregar o seu perfil'),
    ).toBeInTheDocument();

    cenario.statusDaLeitura = 200;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(await screen.findByDisplayValue('Rafael Moura')).toBeInTheDocument();
    expect(chamadasDe('GET', CAMINHO_DO_PERFIL)).toHaveLength(2);
  });
});
