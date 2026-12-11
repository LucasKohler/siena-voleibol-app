import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControleDePush } from '../controle-de-push';
import {
  estaInstalado,
  prepararRegistroDoServiceWorker,
} from '../push';

// Testes do opt-in de push do Change 4 (spec web-push → "Consentimento e
// inscrição por instalação" e "Ativação em navegador compatível"; design D3):
//
//   - montar A06/A22 não pede permissão; o pedido acontece só no clique;
//   - o service worker é preparado fora do gesto e o clique só usa o registro
//     existente;
//   - iPhone/iPad só ativa no PWA instalado e 16.4+; na aba recebe orientação;
//   - navegador sem suporte e configuração ausente informam o estado sem
//     bloquear a tela;
//   - permissão negada não declara a inscrição;
//   - a inscrição confirmada envia endpoint e chaves só no PUT, com
//     X-Push-Installation opaco e o consentimento da finalidade;
//   - a desativação usa DELETE antes do unsubscribe; falha no DELETE mantém
//     só a repetição da desativação e permissão negada ainda permite revogar;
//   - erro de leitura local não invalida a conta e a reconciliação só usa
//     DELETE no servidor depois de reler o navegador, com nova verificação;
//   - falha de rede no PUT preserva a inscrição local para repetir o gesto;
//   - o registro ativo é aguardado fora do gesto, com limite de espera.
//
// A API, o provedor e o navegador são sintéticos; nada sai para a rede.

type Chamada = { url: string; init?: RequestInit };

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHAVE_PUBLICA_SINTETICA = 'B'.repeat(80);
const ENDPOINT = 'https://push.example.test/instalacao-sintetica';

let chamadas: Chamada[] = [];
let permissaoAtual: NotificationPermission = 'default';
let resultadoDaPermissao: NotificationPermission = 'granted';
let configuracao: unknown = {
  available: true,
  public_key: CHAVE_PUBLICA_SINTETICA,
};
let inscritoNoServidor = false;
let statusDoPut = 204;
let statusDoDelete = 204;
let falharLeituraLocal = false;
let falharPutComRede = false;
let inscricaoLocal: PushSubscription | null = null;
let desinscrever = vi.fn();
let registrar = vi.fn();
let consultarRegistro = vi.fn();
let inscrever = vi.fn();
let pedidoDePermissao = vi.fn();
let ordem: string[] = [];

let descritorServiceWorker: PropertyDescriptor | undefined;
let descritorUserAgent: PropertyDescriptor | undefined;
let descritorPlataforma: PropertyDescriptor | undefined;
let descritorToque: PropertyDescriptor | undefined;
let descritorStandalone: PropertyDescriptor | undefined;
let instalado = false;

function resposta(corpo: unknown, status = 200): Response {
  return new Response(corpo === undefined ? null : JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function criarInscricao(): PushSubscription {
  desinscrever = vi.fn(async () => {
    ordem.push('navegador');
    return true;
  });
  return {
    endpoint: ENDPOINT,
    toJSON: () => ({
      endpoint: ENDPOINT,
      keys: { p256dh: 'p256dh-sintetico', auth: 'auth-sintetico' },
    }),
    unsubscribe: desinscrever,
  } as unknown as PushSubscription;
}

function definirPropriedade(
  alvo: object,
  propriedade: string,
  valor: unknown,
): PropertyDescriptor | undefined {
  const anterior = Object.getOwnPropertyDescriptor(alvo, propriedade);
  Object.defineProperty(alvo, propriedade, {
    configurable: true,
    get: () => valor,
  });
  return anterior;
}

function restaurarPropriedade(
  alvo: object,
  propriedade: string,
  descritor: PropertyDescriptor | undefined,
): void {
  if (descritor === undefined) {
    Reflect.deleteProperty(alvo, propriedade);
    return;
  }
  Object.defineProperty(alvo, propriedade, descritor);
}

function chamadasDe(metodo: string, caminho: string): Chamada[] {
  return chamadas.filter(
    (chamada) =>
      (chamada.init?.method ?? 'GET').toUpperCase() === metodo &&
      new URL(chamada.url, 'http://localhost').pathname === caminho,
  );
}

function cabecalhoDaInstalacao(chamada: Chamada): string | null {
  return new Headers(chamada.init?.headers).get('X-Push-Installation');
}

beforeEach(() => {
  chamadas = [];
  ordem = [];
  permissaoAtual = 'default';
  resultadoDaPermissao = 'granted';
  configuracao = { available: true, public_key: CHAVE_PUBLICA_SINTETICA };
  inscritoNoServidor = false;
  statusDoPut = 204;
  statusDoDelete = 204;
  falharLeituraLocal = false;
  falharPutComRede = false;
  instalado = false;
  inscricaoLocal = null;
  desinscrever = vi.fn();
  window.localStorage.clear();

  consultarRegistro = vi.fn();
  pedidoDePermissao = vi.fn(async () => {
    permissaoAtual = resultadoDaPermissao;
    return resultadoDaPermissao;
  });
  inscrever = vi.fn(async () => {
    inscricaoLocal = criarInscricao();
    return inscricaoLocal;
  });
  const registroAtual = {
    active: {} as unknown as ServiceWorker,
    pushManager: {
      getSubscription: async () => {
        if (falharLeituraLocal) {
          throw new Error('falha transitória de leitura');
        }
        return inscricaoLocal;
      },
      subscribe: inscrever,
    },
  } as unknown as ServiceWorkerRegistration;
  registrar = vi.fn(async () => registroAtual);
  consultarRegistro.mockResolvedValue(registroAtual);

  descritorServiceWorker = definirPropriedade(navigator, 'serviceWorker', {
    getRegistration: consultarRegistro,
    register: registrar,
    ready: Promise.resolve(registroAtual),
  });
  descritorUserAgent = definirPropriedade(
    navigator,
    'userAgent',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0',
  );
  descritorPlataforma = definirPropriedade(navigator, 'platform', 'Win32');
  descritorToque = definirPropriedade(navigator, 'maxTouchPoints', 0);
  descritorStandalone = definirPropriedade(navigator, 'standalone', false);

  vi.stubGlobal('Notification', {
    get permission() {
      return permissaoAtual;
    },
    requestPermission: pedidoDePermissao,
  });
  vi.stubGlobal('PushManager', function PushManager() {});
  vi.stubGlobal('matchMedia', (consulta: string) => ({
    matches: instalado,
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
      chamadas.push({ url: String(entrada), init });
      const url = new URL(String(entrada), 'http://localhost');
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return resposta(configuracao);
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'GET') {
        return resposta({ subscribed: inscritoNoServidor });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'PUT') {
        ordem.push('servidor');
        if (falharPutComRede) {
          throw new Error('falha de rede sintética');
        }
        return new Response(null, { status: statusDoPut });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'DELETE') {
        ordem.push('servidor');
        return new Response(null, { status: statusDoDelete });
      }
      throw new Error(`chamada inesperada: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  restaurarPropriedade(navigator, 'serviceWorker', descritorServiceWorker);
  restaurarPropriedade(navigator, 'userAgent', descritorUserAgent);
  restaurarPropriedade(navigator, 'platform', descritorPlataforma);
  restaurarPropriedade(navigator, 'maxTouchPoints', descritorToque);
  restaurarPropriedade(navigator, 'standalone', descritorStandalone);
});

describe('Opt-in de push por instalação', () => {
  it('não pede permissão ao montar e ativa só no gesto explícito', async () => {
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="aprovacao" />);

    const ativar = await screen.findByRole('button', {
      name: 'Ativar notificações',
    });
    expect(
      pedidoDePermissao,
    ).not.toHaveBeenCalled();
    expect(inscrever).not.toHaveBeenCalled();
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);

    await usuario.click(ativar);

    expect(
      await screen.findByText(
        'Notificações ativadas neste dispositivo para o aviso de aprovação.',
      ),
    ).toBeInTheDocument();
    expect(
      pedidoDePermissao,
    ).toHaveBeenCalledTimes(1);
    expect(inscrever).toHaveBeenCalledTimes(1);

    const envios = chamadasDe('PUT', '/api/push/subscription');
    expect(envios).toHaveLength(1);
    const corpo = JSON.parse(String(envios[0].init?.body)) as {
      endpoint: string;
      keys: { p256dh: string; auth: string };
      approval: boolean;
    };
    expect(corpo).toEqual({
      endpoint: ENDPOINT,
      keys: { p256dh: 'p256dh-sintetico', auth: 'auth-sintetico' },
      approval: true,
    });
    expect(new Headers(envios[0].init?.headers).get('content-type')).toBe(
      'application/json',
    );

    // O vínculo opaco é o mesmo em todas as rotas da inscrição e é um UUID.
    const leituras = chamadasDe('GET', '/api/push/subscription');
    expect(leituras).toHaveLength(1);
    const instalacao = cabecalhoDaInstalacao(envios[0]);
    expect(instalacao).toMatch(UUID);
    expect(cabecalhoDaInstalacao(leituras[0])).toBe(instalacao);
    // A configuração é pública e não leva o vínculo; leituras não têm corpo.
    expect(
      chamadasDe('GET', '/api/push/config').map(cabecalhoDaInstalacao),
    ).toEqual([null]);
    expect(leituras[0].init?.body).toBeUndefined();
  });

  it('prepara o service worker fora do gesto de ativação', async () => {
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="aprovacao" />);

    const ativar = await screen.findByRole('button', {
      name: 'Ativar notificações',
    });
    expect(consultarRegistro).toHaveBeenCalled();
    expect(registrar).not.toHaveBeenCalled();

    await usuario.click(ativar);
    await screen.findByText(/notificações ativadas neste dispositivo/i);
    expect(registrar).not.toHaveBeenCalled();
  });

  it('no iPhone com o PWA instalado, ativa com o gesto', async () => {
    definirPropriedade(
      navigator,
      'userAgent',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
    );
    // No iOS o PWA instalado expõe navigator.standalone; a consulta de
    // display-mode fica falsa para comprovar o caminho do Safari.
    definirPropriedade(navigator, 'standalone', true);
    instalado = false;
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="aprovacao" />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    );

    expect(
      await screen.findByText(/notificações ativadas neste dispositivo/i),
    ).toBeInTheDocument();
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(1);
  });

  it('no iPhone aberto na aba, orienta instalar sem pedir permissão', async () => {
    definirPropriedade(
      navigator,
      'userAgent',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
    );
    instalado = false;

    render(<ControleDePush finalidade="aprovacao" />);

    expect(
      await screen.findByText(/instale o app na tela de início/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Ativar notificações' }),
    ).toBeNull();
    expect(
      pedidoDePermissao,
    ).not.toHaveBeenCalled();
    expect(inscrever).not.toHaveBeenCalled();
  });

  it('sem suporte no navegador, informa o estado e mantém a tela utilizável', async () => {
    Reflect.deleteProperty(navigator, 'serviceWorker');

    render(<ControleDePush finalidade="treinos" />);

    expect(
      await screen.findByText(/não oferece notificações push/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Ativar notificações' }),
    ).toBeNull();
    expect(
      pedidoDePermissao,
    ).not.toHaveBeenCalled();
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
  });

  it('permissão negada não declara a inscrição', async () => {
    resultadoDaPermissao = 'denied';
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="aprovacao" />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    );

    expect(
      await screen.findByText(/permissão de notificações está bloqueada/i),
    ).toBeInTheDocument();
    expect(inscrever).not.toHaveBeenCalled();
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
    expect(
      screen.queryByRole('button', { name: 'Ativar notificações' }),
    ).toBeNull();
  });

  it('permissão negada mantém a desativação de uma inscrição revogável', async () => {
    permissaoAtual = 'denied';
    inscricaoLocal = criarInscricao();
    inscritoNoServidor = true;

    render(<ControleDePush finalidade="treinos" />);

    expect(
      await screen.findByText(/permissão de notificações está bloqueada/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Desativar neste dispositivo' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Ativar notificações' }),
    ).toBeNull();
  });

  it('mostra a inscrição confirmada e desativa sem alterar a conta', async () => {
    inscricaoLocal = criarInscricao();
    inscritoNoServidor = true;
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="treinos" />);

    expect(
      await screen.findByText(
        'Notificações ativadas neste dispositivo para os lembretes de treino.',
      ),
    ).toBeInTheDocument();
    expect(
      pedidoDePermissao,
    ).not.toHaveBeenCalled();

    await usuario.click(
      screen.getByRole('button', { name: 'Desativar neste dispositivo' }),
    );

    expect(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    ).toBeInTheDocument();
    expect(ordem).toEqual(['servidor', 'navegador']);
    const remocoes = chamadasDe('DELETE', '/api/push/subscription');
    expect(remocoes).toHaveLength(1);
    expect(cabecalhoDaInstalacao(remocoes[0])).toMatch(UUID);
    expect(desinscrever).toHaveBeenCalledTimes(1);
  });

  it('reconcilia o vínculo quando o navegador perdeu a inscrição', async () => {
    inscricaoLocal = null;
    inscritoNoServidor = true;

    render(<ControleDePush finalidade="treinos" />);

    expect(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    ).toBeInTheDocument();
    const remocoes = chamadasDe('DELETE', '/api/push/subscription');
    expect(remocoes).toHaveLength(1);
    expect(cabecalhoDaInstalacao(remocoes[0])).toMatch(UUID);
    expect(
      screen.queryByText(/notificações ativadas neste dispositivo/i),
    ).toBeNull();
  });

  it('falha transitória ao ler a inscrição local não invalida o vínculo', async () => {
    inscricaoLocal = criarInscricao();
    inscritoNoServidor = true;
    falharLeituraLocal = true;
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="aprovacao" />);

    expect(
      await screen.findByText(/não foi possível verificar as notificações/i),
    ).toBeInTheDocument();
    // A falha de leitura interrompe a verificação antes do status do servidor:
    // nem DELETE, nem PUT, nem pedido de permissão.
    expect(chamadasDe('GET', '/api/push/subscription')).toHaveLength(0);
    expect(chamadasDe('DELETE', '/api/push/subscription')).toHaveLength(0);
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
    expect(
      pedidoDePermissao,
    ).not.toHaveBeenCalled();

    falharLeituraLocal = false;
    await usuario.click(
      screen.getByRole('button', { name: 'Verificar novamente' }),
    );

    // A releitura confirma a inscrição existente: nada é apagado no servidor
    // nem no navegador, e o vínculo continua anunciado.
    expect(
      await screen.findByText(/notificações ativadas neste dispositivo/i),
    ).toBeInTheDocument();
    expect(chamadasDe('DELETE', '/api/push/subscription')).toHaveLength(0);
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
    expect(desinscrever).not.toHaveBeenCalled();
  });

  it('falha no DELETE de reconciliação pode ser repetida e não anuncia conta inativa', async () => {
    inscritoNoServidor = true;
    statusDoDelete = 500;
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="treinos" />);

    expect(
      await screen.findByText(/não foi possível verificar as notificações/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/notificações ativadas neste dispositivo/i),
    ).toBeNull();
    expect(chamadasDe('DELETE', '/api/push/subscription')).toHaveLength(1);
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);

    statusDoDelete = 204;
    await usuario.click(
      screen.getByRole('button', { name: 'Verificar novamente' }),
    );

    expect(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    ).toBeInTheDocument();
    expect(chamadasDe('DELETE', '/api/push/subscription')).toHaveLength(2);
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
    expect(desinscrever).not.toHaveBeenCalled();
  });

  it('falha no DELETE explícito permite repetir a desativação sem novo PUT', async () => {
    inscricaoLocal = criarInscricao();
    inscritoNoServidor = true;
    statusDoDelete = 500;
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="treinos" />);

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Desativar neste dispositivo',
      }),
    );

    expect(
      await screen.findByText(/não foi possível desativar as notificações/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Ativar notificações' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
    expect(desinscrever).not.toHaveBeenCalled();

    statusDoDelete = 204;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar desativar novamente' }),
    );

    expect(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    ).toBeInTheDocument();
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(0);
    expect(chamadasDe('DELETE', '/api/push/subscription')).toHaveLength(2);
    expect(desinscrever).toHaveBeenCalledTimes(1);
  });

  it('rejeição definitiva ao gravar desfaz a assinatura criada no clique', async () => {
    statusDoPut = 400;
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="aprovacao" />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    );

    expect(
      await screen.findByText(/não foi possível concluir a ação/i),
    ).toBeInTheDocument();
    expect(desinscrever).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText(/notificações ativadas neste dispositivo/i),
    ).toBeNull();
  });

  it('falha de rede no PUT preserva a inscrição local para repetir o gesto', async () => {
    falharPutComRede = true;
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="aprovacao" />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    );

    expect(
      await screen.findByText(/não foi possível confirmar a inscrição/i),
    ).toBeInTheDocument();
    expect(inscrever).toHaveBeenCalledTimes(1);
    expect(desinscrever).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Desativar neste dispositivo' }),
    ).toBeInTheDocument();

    falharPutComRede = false;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(
      await screen.findByText(/notificações ativadas neste dispositivo/i),
    ).toBeInTheDocument();
    // A inscrição criada no primeiro gesto foi reaproveitada.
    expect(inscrever).toHaveBeenCalledTimes(1);
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(2);
  });

  it('status 5xx no PUT é incerto, preserva a inscrição e permite desativar', async () => {
    statusDoPut = 503;
    const usuario = userEvent.setup();
    render(<ControleDePush finalidade="treinos" />);

    await usuario.click(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    );

    expect(
      await screen.findByText(/não foi possível confirmar a inscrição/i),
    ).toBeInTheDocument();
    expect(desinscrever).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    ).toBeInTheDocument();

    await usuario.click(
      screen.getByRole('button', { name: 'Desativar neste dispositivo' }),
    );

    expect(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    ).toBeInTheDocument();
    expect(chamadasDe('PUT', '/api/push/subscription')).toHaveLength(1);
    expect(chamadasDe('DELETE', '/api/push/subscription')).toHaveLength(1);
    expect(desinscrever).toHaveBeenCalledTimes(1);
  });

  it('configuração VAPID ausente não bloqueia a tela', async () => {
    configuracao = { available: false };

    render(<ControleDePush finalidade="aprovacao" />);

    expect(
      await screen.findByText(/notificações estão indisponíveis no momento/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Ativar notificações' }),
    ).toBeNull();
    expect(
      pedidoDePermissao,
    ).not.toHaveBeenCalled();
  });

  it('espera o registro ativo fora do gesto antes de liberar a ativação', async () => {
    let liberar: (registro: ServiceWorkerRegistration) => void = () => {};
    const pronto = new Promise<ServiceWorkerRegistration>((resolver) => {
      liberar = resolver;
    });
    const pushManager = {
      getSubscription: async () => inscricaoLocal,
      subscribe: inscrever,
    };
    const instalando = {
      active: null,
      pushManager,
    } as unknown as ServiceWorkerRegistration;
    const ativo = {
      active: {} as unknown as ServiceWorker,
      pushManager,
    } as unknown as ServiceWorkerRegistration;

    definirPropriedade(navigator, 'serviceWorker', {
      getRegistration: vi.fn(async () => instalando),
      ready: pronto,
      register: registrar,
    });

    render(<ControleDePush finalidade="aprovacao" />);

    expect(
      await screen.findByText(/verificando as notificações/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Ativar notificações' }),
    ).toBeNull();
    expect(
      pedidoDePermissao,
    ).not.toHaveBeenCalled();
    expect(registrar).not.toHaveBeenCalled();

    await act(async () => {
      liberar(ativo);
    });

    expect(
      await screen.findByRole('button', { name: 'Ativar notificações' }),
    ).toBeInTheDocument();
    expect(
      pedidoDePermissao,
    ).not.toHaveBeenCalled();
    expect(registrar).not.toHaveBeenCalled();
  });

  it('não espera para sempre por um registro que não conclui', async () => {
    vi.useFakeTimers();
    try {
      const instalando = {
        active: null,
      } as unknown as ServiceWorkerRegistration;
      definirPropriedade(navigator, 'serviceWorker', {
        getRegistration: vi.fn(async () => instalando),
        ready: new Promise<ServiceWorkerRegistration>(() => {}),
        register: registrar,
      });

      const espera = prepararRegistroDoServiceWorker();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(10_000);

      await expect(espera).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('consulta o modo instalado com o receiver do global', () => {
    let receptorCorreto = false;
    vi.stubGlobal(
      'matchMedia',
      function (this: unknown, consulta: string) {
        receptorCorreto = this === globalThis;
        return {
          matches: false,
          media: consulta,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(() => false),
        };
      },
    );

    expect(estaInstalado()).toBe(false);
    expect(receptorCorreto).toBe(true);
  });

  it('substitui um vínculo local inválido por um UUID opaco', async () => {
    vi.resetModules();
    const modulo = await import('../push');
    window.localStorage.setItem(modulo.CHAVE_DA_INSTALACAO, 'nao-e-um-uuid');

    const identificador = modulo.identificadorDaInstalacao();

    expect(identificador).toMatch(UUID);
    expect(window.localStorage.getItem(modulo.CHAVE_DA_INSTALACAO)).toBe(
      identificador,
    );
    expect(modulo.identificadorDaInstalacao()).toBe(identificador);
  });
});
