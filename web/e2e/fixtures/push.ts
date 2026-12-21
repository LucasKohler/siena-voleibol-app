// Fixtures da tarefa 6.3 (web-push): consentimento e inscricao por
// instalacao, preferencias de conta, entrega VAPID real pelo binario
// dedicado do runner (-ProvedorPushLocal), destino expirado/incerto e
// eventos de teste do service worker.
//
// O navegador de teste nao fala com o servico de push do Google/Mozilla:
// cada contexto recebe um PushManager/Notification sinteticos que geram um
// par P-256 real por inscricao e guardam a chave privada apenas no
// localStorage desse contexto, para o teste decifrar o corpo aes128gcm que
// a API real enviou ao receptor de loopback. A chave publica VAPID e lida da
// API (/api/push/config); as variaveis privadas da execucao ficam somente no
// processo da API. Os eventos de push/click no service worker real sao
// explicitamente eventos de teste (dispatch manual no Worker), nunca uma
// entrega de servico de push externo.

import { registrarContaDescartavel } from './cadastros';

import {
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  verify as verificarAssinatura,
} from 'node:crypto';
import {
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
  type Worker,
} from '@playwright/test';

import {
  filaDeCadastros,
  lerJsonIdentidade,
  loginViaApi,
  novaIdentidade,
  cadastrarDescartavelViaApi,
  type IdentidadeDescartavel,
} from './identidade';
import { abrirContexto, baseUrlDaExecucao } from './papeis';

export const CHAVE_ESTADO_MOCK_PUSH = 'siena.push.e2e.estado';
export const CHAVE_INSTALACAO_PUSH = 'siena.push.installation';
export const CABECALHO_INSTALACAO_PUSH = 'X-Push-Installation';
export const ORIGEM_SINTETICA_PUSH = 'https://push.e2e.invalid';
export const CONTATO_VAPID_E2E = 'mailto:siena-e2e@siena.invalid';

export type PermissaoPush = 'default' | 'granted' | 'denied';

export interface OpcoesMockPush {
  endpoint?: string;
  permissaoInicial?: PermissaoPush;
  respostaPermissao?: PermissaoPush;
  falhaAssinatura?: boolean;
  instalado?: boolean;
  userAgent?: string;
  plataforma?: string;
  pontosDeToque?: number;
  semSuporte?: boolean;
}

export interface ChavePrivadaJwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  d: string;
}

export interface AssinaturaMockPush {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  privadaJwk: ChavePrivadaJwk;
  criadaEm: string;
}

export interface EstadoMockPush {
  permissao: PermissaoPush;
  assinatura: AssinaturaMockPush | null;
  pedidosPermissao: number;
  tentativasAssinatura: number;
  cancelamentos: number;
  ultimaOpcaoAssinatura: {
    userVisibleOnly: boolean;
    applicationServerKey: string;
  } | null;
}

export interface ContextoPush {
  contexto: BrowserContext;
  pagina: Page;
  endpoint: string;
}

export interface ContaPush {
  userId: string;
  identidade: IdentidadeDescartavel;
  contexto: BrowserContext;
  pagina: Page;
}

export interface EntregaPush {
  metodo: string;
  caminho: string;
  host: string;
  ttl: string;
  authorization: string;
  content_encoding: string;
  content_type: string;
  corpo_base64: string;
  resposta: number;
  cortada: boolean;
  recebido_em: string;
}

export interface ComportamentoPush {
  padrao?: number;
  respostas?: Record<string, number>;
  cortar?: string[];
}

export interface LeituraPush<T = unknown> {
  status: number;
  corpo: T | null;
  texto: string;
  codigoErro: string;
}

export interface PerfilPushApi {
  athlete: {
    name: string;
    birth_date: string;
    primary_position: string;
    secondary_position: string | null;
    jersey_number: number | null;
    contact_phone: string | null;
  };
  category: { id: string; name: string; gender: string; level: string };
  preferences: {
    push_training_reminders: boolean;
    push_league_and_billing: boolean;
  };
  revision: number;
}

let contadorEndpoint = 0;

export function novoEndpointPush(rotulo: string): string {
  contadorEndpoint += 1;
  const limpo =
    rotulo
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'dispositivo';
  return `${ORIGEM_SINTETICA_PUSH}/push/${limpo}-${Date.now().toString(36)}-${contadorEndpoint}`;
}

function urlDeLoopbackPush(nome: string, crua: string, orientacao: string): string {
  if (crua === '') {
    throw new Error(`WEBPUSH-PRECONDICAO-AUSENTE: ${nome} não definida; ${orientacao}`);
  }
  let url: URL;
  try {
    url = new URL(crua);
  } catch {
    throw new Error(`WEBPUSH-PRECONDICAO-AUSENTE: ${nome} inválida.`);
  }
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '::1'].includes(url.hostname)
  ) {
    throw new Error(`WEBPUSH-PRECONDICAO-AUSENTE: ${nome} fora do loopback.`);
  }
  return url.origin;
}

export function urlDoReceptorPush(): string {
  return urlDeLoopbackPush(
    'SIENA_E2E_PUSH_RECEBEDOR_URL',
    process.env.SIENA_E2E_PUSH_RECEBEDOR_URL ?? '',
    'rode com scripts/testar-e2e.ps1 -ProvedorPushLocal.',
  );
}

function urlDoControlePush(): string {
  return urlDeLoopbackPush(
    'SIENA_E2E_CONTROLE_URL',
    process.env.SIENA_E2E_CONTROLE_URL ?? '',
    'rode com scripts/testar-e2e.ps1 -ProvedorPushLocal.',
  );
}

/** Pre-condicao explicita dos casos 6.3: receptor local e canal de controle. */
export async function verificarPrecondicaoPush(): Promise<void> {
  const receptor = urlDoReceptorPush();
  let resposta: Response;
  try {
    resposta = await fetch(`${receptor}/_e2e/push/entregas`, {
      signal: AbortSignal.timeout(10_000),
    });
  } catch (erro) {
    throw new Error(
      `WEBPUSH-PRECONDICAO-AUSENTE: receptor de push local não respondeu em ${receptor}: ${String(erro)}`,
    );
  }
  if (resposta.status !== 200) {
    throw new Error(
      `WEBPUSH-PRECONDICAO-AUSENTE: GET /_e2e/push/entregas respondeu ${resposta.status}; rode com scripts/testar-e2e.ps1 -ProvedorPushLocal.`,
    );
  }
  const corpo = (await resposta.json().catch(() => null)) as { entregas?: unknown } | null;
  if (!corpo || !Array.isArray(corpo.entregas)) {
    throw new Error('WEBPUSH-PRECONDICAO-AUSENTE: receptor de push sem lista entregas.');
  }

  const controle = urlDoControlePush();
  let relogio: Response;
  try {
    relogio = await fetch(`${controle}/relogio`, {
      signal: AbortSignal.timeout(10_000),
    });
  } catch (erro) {
    throw new Error(
      `WEBPUSH-PRECONDICAO-AUSENTE: canal de controle não respondeu em ${controle}: ${String(erro)}`,
    );
  }
  if (relogio.status !== 200) {
    throw new Error(
      `WEBPUSH-PRECONDICAO-AUSENTE: GET /relogio respondeu ${relogio.status}; rode com scripts/testar-e2e.ps1 -ProvedorPushLocal.`,
    );
  }
  const lido = (await relogio.json().catch(() => null)) as { agora?: unknown } | null;
  if (!lido || typeof lido.agora !== 'string' || Number.isNaN(Date.parse(lido.agora))) {
    throw new Error('WEBPUSH-PRECONDICAO-AUSENTE: canal de controle sem relógio legível.');
  }
}

export async function listarEntregasPush(): Promise<EntregaPush[]> {
  const resposta = await fetch(`${urlDoReceptorPush()}/_e2e/push/entregas`, {
    signal: AbortSignal.timeout(10_000),
  });
  expect(resposta.status, 'GET /_e2e/push/entregas').toBe(200);
  const corpo = (await resposta.json()) as { entregas?: EntregaPush[] };
  if (!Array.isArray(corpo.entregas)) {
    throw new Error('Receptor de push respondeu sem lista entregas.');
  }
  return corpo.entregas;
}

export async function limparEntregasPush(): Promise<void> {
  const resposta = await fetch(`${urlDoReceptorPush()}/_e2e/push/entregas`, {
    method: 'DELETE',
    signal: AbortSignal.timeout(10_000),
  });
  expect(resposta.status, 'DELETE /_e2e/push/entregas').toBe(204);
}

export async function definirComportamentoPush(comportamento: ComportamentoPush): Promise<void> {
  const resposta = await fetch(`${urlDoReceptorPush()}/_e2e/push/comportamento`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      padrao: comportamento.padrao ?? 201,
      respostas: comportamento.respostas ?? {},
      cortar: comportamento.cortar ?? [],
    }),
    signal: AbortSignal.timeout(10_000),
  });
  expect(resposta.status, 'PUT /_e2e/push/comportamento').toBe(200);
}

export async function restaurarComportamentoPush(): Promise<void> {
  const resposta = await fetch(`${urlDoReceptorPush()}/_e2e/push/comportamento`, {
    method: 'DELETE',
    signal: AbortSignal.timeout(10_000),
  });
  expect(resposta.status, 'DELETE /_e2e/push/comportamento').toBe(204);
}

function scriptMockPush(cfg: {
  endpoint: string;
  permissaoInicial: PermissaoPush;
  respostaPermissao: PermissaoPush;
  falhaAssinatura: boolean;
  instalado: boolean | null;
  userAgent: string | null;
  plataforma: string | null;
  pontosDeToque: number | null;
  semSuporte: boolean;
}): void {
  const CHAVE = 'siena.push.e2e.estado';

  type Estado = {
    permissao: PermissaoPush;
    assinatura: {
      endpoint: string;
      keys: { p256dh: string; auth: string };
      privadaJwk: JsonWebKey;
      criadaEm: string;
    } | null;
    pedidosPermissao: number;
    tentativasAssinatura: number;
    cancelamentos: number;
    ultimaOpcaoAssinatura: {
      userVisibleOnly: boolean;
      applicationServerKey: string;
    } | null;
  };

  const estadoInicial = (): Estado => ({
    permissao: cfg.permissaoInicial,
    assinatura: null,
    pedidosPermissao: 0,
    tentativasAssinatura: 0,
    cancelamentos: 0,
    ultimaOpcaoAssinatura: null,
  });

  const lerEstado = (): Estado => {
    try {
      const cru = window.localStorage.getItem(CHAVE);
      if (cru !== null) {
        const lido = JSON.parse(cru) as Partial<Estado> | null;
        if (lido && typeof lido === 'object') {
          return { ...estadoInicial(), ...lido };
        }
      }
    } catch {
      // Sem localStorage, o estado vive so nesta pagina.
    }
    return estadoInicial();
  };

  const gravarEstado = (estado: Estado): void => {
    try {
      window.localStorage.setItem(CHAVE, JSON.stringify(estado));
    } catch {
      // Melhor esforco em modo privado.
    }
  };

  const base64UrlDeBytes = (bytes: ArrayBuffer | Uint8Array): string => {
    const visao = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binario = '';
    for (let indice = 0; indice < visao.length; indice += 1) {
      binario += String.fromCharCode(visao[indice] ?? 0);
    }
    return window
      .btoa(binario)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
  };

  const bytesDeBase64Url = (texto: string): Uint8Array => {
    const normal = texto.replace(/-/g, '+').replace(/_/g, '/');
    const completo = normal + '='.repeat((4 - (normal.length % 4)) % 4);
    const binario = window.atob(completo);
    const bytes = new Uint8Array(binario.length);
    for (let indice = 0; indice < binario.length; indice += 1) {
      bytes[indice] = binario.charCodeAt(indice);
    }
    return bytes;
  };

  const objetoInscricao = (dados: NonNullable<Estado['assinatura']>) => ({
    endpoint: dados.endpoint,
    expirationTime: null,
    toJSON() {
      return {
        endpoint: dados.endpoint,
        expirationTime: null,
        keys: { p256dh: dados.keys.p256dh, auth: dados.keys.auth },
      };
    },
    getKey(nome: string) {
      const valor = nome === 'auth' ? dados.keys.auth : dados.keys.p256dh; // gitleaks:allow
      return bytesDeBase64Url(valor);
    },
    async unsubscribe() {
      const atual = lerEstado();
      if (atual.assinatura && atual.assinatura.endpoint === dados.endpoint) {
        atual.assinatura = null;
        atual.cancelamentos += 1;
        gravarEstado(atual);
        return true;
      }
      return false;
    },
  });

  const registro = {
    active: { state: 'activated' },
    installing: null,
    waiting: null,
    scope: new URL('/', window.location.origin).href,
    pushManager: {
      async getSubscription() {
        const atual = lerEstado();
        return atual.assinatura ? objetoInscricao(atual.assinatura) : null;
      },
      async subscribe(opcoes: {
        userVisibleOnly?: boolean;
        applicationServerKey?: BufferSource | null;
      }) {
        const atual = lerEstado();
        atual.tentativasAssinatura += 1;
        const chaveAplicacao = opcoes?.applicationServerKey
          ? base64UrlDeBytes(new Uint8Array(opcoes.applicationServerKey as ArrayBuffer))
          : '';
        atual.ultimaOpcaoAssinatura = {
          userVisibleOnly: Boolean(opcoes?.userVisibleOnly),
          applicationServerKey: chaveAplicacao,
        };
        if (cfg.falhaAssinatura) {
          gravarEstado(atual);
          throw new Error('falha sintetica de inscricao push');
        }
        if (!atual.assinatura) {
          const par = (await window.crypto.subtle.generateKey(
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            ['deriveBits'],
          )) as CryptoKeyPair;
          const publica = await window.crypto.subtle.exportKey('raw', par.publicKey);
          const privada = await window.crypto.subtle.exportKey('jwk', par.privateKey);
          const segredoAuth = window.crypto.getRandomValues(new Uint8Array(16));
          atual.assinatura = {
            endpoint: cfg.endpoint,
            keys: {
              p256dh: base64UrlDeBytes(publica),
              auth: base64UrlDeBytes(segredoAuth),
            },
            privadaJwk: privada,
            criadaEm: new Date().toISOString(),
          };
        }
        gravarEstado(atual);
        return objetoInscricao(atual.assinatura);
      },
    },
  };

  const servicoSintetico = {
    getRegistration: async () => registro,
    register: async () => registro,
    get ready() {
      return Promise.resolve(registro);
    },
    controller: registro.active,
    addEventListener() {},
    removeEventListener() {},
  };

  if (cfg.userAgent !== null) {
    try {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        get: () => cfg.userAgent,
      });
    } catch {
      // Ignorado: plataforma/pontos de toque ainda podem simular o aparelho.
    }
  }
  if (cfg.plataforma !== null) {
    try {
      Object.defineProperty(navigator, 'platform', {
        configurable: true,
        get: () => cfg.plataforma,
      });
    } catch {
      // Ignorado.
    }
  }
  if (cfg.pontosDeToque !== null) {
    try {
      Object.defineProperty(navigator, 'maxTouchPoints', {
        configurable: true,
        get: () => cfg.pontosDeToque,
      });
    } catch {
      // Ignorado.
    }
  }

  if (cfg.semSuporte) {
    // Simula um navegador sem Push API: Notification e PushManager ausentes.
    // O serviceWorker real continua disponível (como em navegadores que têm
    // service worker mas não Push API); apagá-lo com valor undefined deixaria
    // `'serviceWorker' in navigator` verdadeiro e quebraria o registro.
    for (const [alvo, nome, valor] of [
      [window, 'Notification', undefined],
      [window, 'PushManager', undefined],
    ] as const) {
      try {
        Object.defineProperty(alvo, nome, {
          configurable: true,
          writable: true,
          value: valor,
        });
      } catch {
        // Ignorado: o teste falha explicitamente se o suporte residual ativar.
      }
    }
  } else {
    try {
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        get: () => servicoSintetico,
      });
    } catch {
      // Se a propriedade nao for configuravel, o teste falha ao ativar.
    }

    const FakeNotification = function NotificationSintetica() {
      throw new Error('Notification constructor nao usada neste teste');
    } as unknown as typeof Notification;
    Object.defineProperty(FakeNotification, 'permission', {
      configurable: true,
      get: () => lerEstado().permissao,
    });
    (FakeNotification as unknown as { requestPermission: () => Promise<PermissaoPush> }).requestPermission =
      async () => {
        const atual = lerEstado();
        atual.pedidosPermissao += 1;
        atual.permissao = cfg.respostaPermissao;
        gravarEstado(atual);
        return cfg.respostaPermissao;
      };
    try {
      Object.defineProperty(window, 'Notification', {
        configurable: true,
        writable: true,
        value: FakeNotification,
      });
    } catch {
      // Sem Notification substituivel, o fluxo de ativacao falha explicitamente.
    }

    try {
      Object.defineProperty(window, 'PushManager', {
        configurable: true,
        writable: true,
        value: function PushManagerSintetico() {},
      });
    } catch {
      // Chromium ja expoe PushManager.
    }
  }

  if (typeof cfg.instalado === 'boolean') {
    try {
      Object.defineProperty(navigator, 'standalone', {
        configurable: true,
        get: () => cfg.instalado === true,
      });
    } catch {
      // Ignorado: matchMedia abaixo cobre display-mode.
    }
    const mediaOriginal =
      typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null;
    window.matchMedia = ((consulta: string) => {
      if (String(consulta).includes('display-mode: standalone')) {
        return {
          matches: cfg.instalado === true,
          media: String(consulta),
          onchange: null,
          addListener() {},
          removeListener() {},
          addEventListener() {},
          removeEventListener() {},
          dispatchEvent() {
            return false;
          },
        } as MediaQueryList;
      }
      if (mediaOriginal) {
        return mediaOriginal(consulta);
      }
      return {
        matches: false,
        media: String(consulta),
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      } as MediaQueryList;
    }) as typeof window.matchMedia;
  }

  gravarEstado(lerEstado());
}

export async function abrirContextoPush(
  browser: Browser,
  opcoesMock: OpcoesMockPush,
  contextoExtra: BrowserContextOptions = {},
): Promise<ContextoPush> {
  const endpoint = opcoesMock.endpoint ?? novoEndpointPush('dispositivo');
  const contexto = await browser.newContext({
    baseURL: baseUrlDaExecucao(),
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    ...contextoExtra,
  });
  await contexto.addInitScript(scriptMockPush, {
    endpoint,
    permissaoInicial: opcoesMock.permissaoInicial ?? 'default',
    respostaPermissao: opcoesMock.respostaPermissao ?? 'granted',
    falhaAssinatura: opcoesMock.falhaAssinatura === true,
    instalado: opcoesMock.instalado ?? null,
    userAgent: opcoesMock.userAgent ?? null,
    plataforma: opcoesMock.plataforma ?? null,
    pontosDeToque: opcoesMock.pontosDeToque ?? null,
    semSuporte: opcoesMock.semSuporte === true,
  });
  const pagina = await contexto.newPage();
  return { contexto, pagina, endpoint };
}

export async function lerEstadoMockPush(pagina: Page): Promise<EstadoMockPush> {
  const bruto = await pagina.evaluate(
    (chave) => window.localStorage.getItem(chave),
    CHAVE_ESTADO_MOCK_PUSH,
  );
  if (bruto === null) {
    throw new Error('WEBPUSH-MOCK: estado sintetico ausente no localStorage.');
  }
  return JSON.parse(bruto) as EstadoMockPush;
}

export async function limparInscricaoLocalMock(pagina: Page): Promise<void> {
  await pagina.evaluate((chave) => {
    const cru = window.localStorage.getItem(chave);
    if (cru === null) return;
    const estado = JSON.parse(cru) as Record<string, unknown>;
    estado.assinatura = null;
    window.localStorage.setItem(chave, JSON.stringify(estado));
  }, CHAVE_ESTADO_MOCK_PUSH);
}

export async function alterarPermissaoMock(
  pagina: Page,
  atual: PermissaoPush,
  resposta: PermissaoPush = atual,
): Promise<void> {
  await pagina.evaluate(
    ({ chave, permissaoAtual, permissaoResposta }) => {
      const cru = window.localStorage.getItem(chave);
      const estado = cru === null ? {} : (JSON.parse(cru) as Record<string, unknown>);
      estado.permissao = permissaoAtual;
      window.localStorage.setItem(chave, JSON.stringify(estado));
      const notificacao = window.Notification as unknown as {
        requestPermission: () => Promise<PermissaoPush>;
      };
      notificacao.requestPermission = async () => {
        const lido = JSON.parse(window.localStorage.getItem(chave) ?? '{}') as Record<string, unknown>;
        lido.pedidosPermissao =
          (typeof lido.pedidosPermissao === 'number' ? lido.pedidosPermissao : 0) + 1;
        lido.permissao = permissaoResposta;
        window.localStorage.setItem(chave, JSON.stringify(lido));
        return permissaoResposta;
      };
    },
    { chave: CHAVE_ESTADO_MOCK_PUSH, permissaoAtual: atual, permissaoResposta: resposta },
  );
}

export async function entrarNaPaginaPush(
  pagina: Page,
  identidade: Pick<IdentidadeDescartavel, 'email' | 'senha'>,
  rota?: string,
): Promise<void> {
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(identidade.email);
  await pagina.getByLabel('Senha', { exact: true }).fill(identidade.senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
  if (rota) {
    await pagina.goto(rota);
  }
}

export async function instalacaoDaPagina(pagina: Page): Promise<string> {
  await expect
    .poll(
      () =>
        pagina.evaluate((chave) => {
          const valor = window.localStorage.getItem(chave);
          return typeof valor === 'string' ? valor : '';
        }, CHAVE_INSTALACAO_PUSH),
      { timeout: 10_000 },
    )
    .toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  return pagina.evaluate((chave) => window.localStorage.getItem(chave) ?? '', CHAVE_INSTALACAO_PUSH);
}

async function lerJsonPush<T>(
  pagina: Page,
  metodo: string,
  caminho: string,
  corpo?: unknown,
  cabecalhos: Record<string, string> = {},
): Promise<LeituraPush<T>> {
  const lida = await pagina.evaluate(
    async (pedido) => {
      const headers: Record<string, string> = { ...pedido.cabecalhos };
      if (pedido.corpo !== undefined) {
        headers['content-type'] = 'application/json';
      }
      if (pedido.metodo !== 'GET') {
        headers.Origin = window.location.origin;
      }
      const resposta = await fetch(pedido.caminho, {
        method: pedido.metodo,
        credentials: 'same-origin',
        headers,
        body: pedido.corpo === undefined ? undefined : JSON.stringify(pedido.corpo),
      });
      const texto = await resposta.text();
      let lido: unknown = null;
      try {
        lido = texto === '' ? null : (JSON.parse(texto) as unknown);
      } catch {
        lido = null;
      }
      return { status: resposta.status, corpo: lido as T | null, texto };
    },
    { metodo, caminho, corpo, cabecalhos },
  );
  let codigoErro = '';
  if (typeof lida.corpo === 'object' && lida.corpo !== null) {
    const erro = (lida.corpo as { error?: { code?: unknown } }).error;
    if (typeof erro?.code === 'string') {
      codigoErro = erro.code;
    }
  }
  return { ...lida, codigoErro };
}

export async function lerConfiguracaoPushApi(pagina: Page): Promise<{
  status: number;
  disponivel: boolean;
  chavePublica: string;
  texto: string;
}> {
  const leitura = await lerJsonPush<{ available?: unknown; public_key?: unknown }>(
    pagina,
    'GET',
    '/api/push/config',
  );
  return {
    status: leitura.status,
    disponivel: leitura.corpo?.available === true,
    chavePublica:
      typeof leitura.corpo?.public_key === 'string' ? leitura.corpo.public_key.trim() : '',
    texto: leitura.texto,
  };
}

export async function lerStatusPushApi(
  pagina: Page,
  instalacao: string,
): Promise<{ status: number; inscrito: boolean; texto: string }> {
  const leitura = await lerJsonPush<{ subscribed?: unknown }>(
    pagina,
    'GET',
    '/api/push/subscription',
    undefined,
    { [CABECALHO_INSTALACAO_PUSH]: instalacao },
  );
  return {
    status: leitura.status,
    inscrito: leitura.corpo?.subscribed === true,
    texto: leitura.texto,
  };
}

export async function inscreverPushApi(
  pagina: Page,
  dados: {
    instalacao: string;
    endpoint: string;
    keys: { p256dh: string; auth: string };
    approval?: boolean;
  },
): Promise<LeituraPush<{ subscribed?: unknown }>> {
  return lerJsonPush<{ subscribed?: unknown }>(
    pagina,
    'PUT',
    '/api/push/subscription',
    {
      endpoint: dados.endpoint,
      keys: dados.keys,
      approval: dados.approval === true,
    },
    { [CABECALHO_INSTALACAO_PUSH]: dados.instalacao },
  );
}

export async function desinscreverPushApi(
  pagina: Page,
  instalacao: string,
): Promise<LeituraPush> {
  return lerJsonPush(pagina, 'DELETE', '/api/push/subscription', undefined, {
    [CABECALHO_INSTALACAO_PUSH]: instalacao,
  });
}

export async function lerMeuPerfilPush(pagina: Page): Promise<PerfilPushApi> {
  const leitura = await lerJsonPush<PerfilPushApi>(pagina, 'GET', '/api/atleta/meu-perfil');
  expect(leitura.status, leitura.texto).toBe(200);
  if (leitura.corpo === null) {
    throw new Error('GET /api/atleta/meu-perfil sem corpo JSON');
  }
  return leitura.corpo;
}

export async function atualizarPreferenciasPush(
  pagina: Page,
  alteracoes: { treinos?: boolean; liga?: boolean },
): Promise<PerfilPushApi> {
  const perfil = await lerMeuPerfilPush(pagina);
  const leitura = await lerJsonPush(pagina, 'PATCH', '/api/atleta/meu-perfil', {
    revision: perfil.revision,
    name: perfil.athlete.name,
    birth_date: perfil.athlete.birth_date,
    primary_position: perfil.athlete.primary_position,
    secondary_position: perfil.athlete.secondary_position,
    jersey_number: perfil.athlete.jersey_number,
    contact_phone: perfil.athlete.contact_phone,
    push_training_reminders:
      alteracoes.treinos ?? perfil.preferences.push_training_reminders,
    push_league_and_billing:
      alteracoes.liga ?? perfil.preferences.push_league_and_billing,
  });
  expect(leitura.status, leitura.texto).toBe(200);
  return lerMeuPerfilPush(pagina);
}

export async function logoutPush(pagina: Page): Promise<number> {
  return pagina.evaluate(async () => {
    const resposta = await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Origin: window.location.origin },
    });
    return resposta.status;
  });
}

export async function aprovarCadastroPush(paginaAdmin: Page, userId: string): Promise<void> {
  const fila = await filaDeCadastros(paginaAdmin, 'pending_approval');
  const cadastro = fila.find((item) => item.user_id === userId);
  expect(cadastro, `cadastro ${userId} na fila de B02`).toBeTruthy();
  const decisao = await lerJsonIdentidade(
    paginaAdmin,
    'POST',
    `/api/admin/cadastros/${userId}/aprovar`,
    { revision: cadastro?.revision },
  );
  expect(decisao.status, JSON.stringify(decisao.corpo)).toBe(200);
}

export async function criarContaPendentePush(
  browser: Browser,
  rotulo: string,
  categoria: string,
  opcoesMock: OpcoesMockPush = {},
): Promise<ContaPush> {
  const identidade = novaIdentidade(`6.3 ${rotulo}`);
  registrarContaDescartavel(identidade);
  const mock = await abrirContextoPush(browser, {
    endpoint: novoEndpointPush(rotulo),
    ...opcoesMock,
  });
  await mock.pagina.goto('/login');
  const userId = await cadastrarDescartavelViaApi(mock.pagina, identidade, categoria);
  registrarContaDescartavel(identidade, userId);
  return { userId, identidade, contexto: mock.contexto, pagina: mock.pagina };
}

export async function criarContaAtivaPush(
  browser: Browser,
  paginaAdmin: Page,
  rotulo: string,
  categoria: string,
  opcoesMock: OpcoesMockPush = {},
): Promise<ContaPush> {
  const conta = await criarContaPendentePush(browser, rotulo, categoria, opcoesMock);
  await aprovarCadastroPush(paginaAdmin, conta.userId);
  return conta;
}

export async function abrirOutroDispositivoPush(
  browser: Browser,
  identidade: Pick<IdentidadeDescartavel, 'email' | 'senha'>,
  rotulo: string,
  opcoesMock: OpcoesMockPush = {},
): Promise<{ contexto: BrowserContext; pagina: Page; endpoint: string }> {
  const mock = await abrirContextoPush(browser, {
    endpoint: novoEndpointPush(rotulo),
    ...opcoesMock,
  });
  await mock.pagina.goto('/login');
  const login = await loginViaApi(mock.pagina, identidade.email, identidade.senha);
  expect(login.status, 'login sintético do segundo dispositivo').toBe(200);
  return mock;
}

export async function criarContaAtivaSemMockPush(
  browser: Browser,
  paginaAdmin: Page,
  rotulo: string,
  categoria: string,
): Promise<ContaPush> {
  const identidade = novaIdentidade(`6.3 ${rotulo}`);
  registrarContaDescartavel(identidade);
  const contexto = await abrirContexto(browser);
  const pagina = await contexto.newPage();
  await pagina.goto('/login');
  const userId = await cadastrarDescartavelViaApi(pagina, identidade, categoria);
  registrarContaDescartavel(identidade, userId);
  await aprovarCadastroPush(paginaAdmin, userId);
  return { userId, identidade, contexto, pagina };
}

function base64UrlParaBuffer(texto: string): Buffer {
  const normal = texto.replace(/-/g, '+').replace(/_/g, '/');
  const completo = normal + '='.repeat((4 - (normal.length % 4)) % 4);
  return Buffer.from(completo, 'base64');
}

function bufferParaBase64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function hmacSha256(chave: Buffer, dado: Buffer): Buffer {
  return createHmac('sha256', chave).update(dado).digest();
}

function hkdfExpandir(prk: Buffer, info: Buffer, tamanho: number): Buffer {
  let bloco: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let saida: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let contador = 1;
  while (saida.length < tamanho) {
    bloco = hmacSha256(prk, Buffer.concat([bloco, info, Buffer.from([contador])]));
    saida = Buffer.concat([saida, bloco]);
    contador += 1;
  }
  return saida.subarray(0, tamanho);
}

/** Decifra o corpo aes128gcm (RFC 8291) produzido pelo TransporteVAPID real. */
export function decifrarPayloadPush(
  entrega: EntregaPush,
  assinatura: AssinaturaMockPush,
): { payload: Record<string, unknown>; texto: string } {
  const corpo = Buffer.from(entrega.corpo_base64, 'base64');
  expect(corpo.length, 'corpo cifrado mínimo').toBeGreaterThan(21 + 65 + 16);
  const salt = corpo.subarray(0, 16);
  const idLen = corpo[20] ?? 0;
  expect(idLen, 'idlen da chave efêmera').toBe(65);
  const publicaEfemera = corpo.subarray(21, 21 + idLen);
  expect(publicaEfemera[0], 'ponto P-256 não comprimido').toBe(0x04);
  const cifrado = corpo.subarray(21 + idLen);

  const privadaJwk = assinatura.privadaJwk;
  expect(typeof privadaJwk.d).toBe('string');
  expect(typeof privadaJwk.x).toBe('string');
  expect(typeof privadaJwk.y).toBe('string');
  const chavePrivada = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: String(privadaJwk.x),
      y: String(privadaJwk.y),
      d: String(privadaJwk.d),
    },
    format: 'jwk',
  });
  const chavePublicaEfemera = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: bufferParaBase64Url(publicaEfemera.subarray(1, 33)),
      y: bufferParaBase64Url(publicaEfemera.subarray(33, 65)),
    },
    format: 'jwk',
  });
  const segredoCompartilhado = diffieHellman({
    privateKey: chavePrivada,
    publicKey: chavePublicaEfemera,
  });
  const auth = base64UrlParaBuffer(assinatura.keys.auth);
  const p256dh = base64UrlParaBuffer(assinatura.keys.p256dh);
  expect(auth.length, 'auth decodificado').toBe(16);
  expect(p256dh.length, 'p256dh decodificado').toBe(65);

  const prkKey = hmacSha256(auth, segredoCompartilhado);
  const info = Buffer.concat([
    Buffer.from('WebPush: info'),
    Buffer.from([0]),
    p256dh,
    publicaEfemera,
  ]);
  const ikm = hkdfExpandir(prkKey, info, 32);
  const prk = hmacSha256(salt, ikm);
  const cek = hkdfExpandir(
    prk,
    Buffer.concat([Buffer.from('Content-Encoding: aes128gcm'), Buffer.from([0])]),
    16,
  );
  const nonce = hkdfExpandir(
    prk,
    Buffer.concat([Buffer.from('Content-Encoding: nonce'), Buffer.from([0])]),
    12,
  );

  const decifrador = createDecipheriv('aes-128-gcm', cek, nonce);
  decifrador.setAuthTag(cifrado.subarray(cifrado.length - 16));
  let claro = Buffer.concat([
    decifrador.update(cifrado.subarray(0, cifrado.length - 16)),
    decifrador.final(),
  ]);
  if (claro[claro.length - 1] === 2) {
    claro = claro.subarray(0, claro.length - 1);
  }
  const texto = claro.toString('utf8');
  let payload: unknown;
  try {
    payload = JSON.parse(texto) as unknown;
  } catch {
    throw new Error('WEBPUSH-CIFRA: payload decifrado não é JSON');
  }
  expect(payload !== null && typeof payload === 'object' && !Array.isArray(payload)).toBe(true);
  return { payload: payload as Record<string, unknown>, texto };
}

export interface VapidVerificado {
  token: string;
  header: { typ?: unknown; alg?: unknown };
  claims: { aud?: unknown; exp?: unknown; sub?: unknown };
}

/** Confere VAPID (RFC 8292) com a chave publica lida de /api/push/config. */
export function verificarAutenticacaoVapid(
  entrega: EntregaPush,
  chavePublica: string,
): VapidVerificado {
  expect(entrega.metodo).toBe('POST');
  expect(entrega.host).toBe('push.e2e.invalid');
  expect(entrega.content_encoding).toBe('aes128gcm');
  expect(entrega.content_type).toBe('application/octet-stream');
  const auth = entrega.authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  expect(auth === null).toBe(false);
  const token = auth?.[1] ?? '';
  const chaveDoCabecalho = (auth?.[2] ?? '').trim();
  expect(base64UrlParaBuffer(chaveDoCabecalho).equals(base64UrlParaBuffer(chavePublica))).toBe(true);

  const partes = token.split('.');
  expect(partes).toHaveLength(3);
  const header = JSON.parse(
    base64UrlParaBuffer(partes[0] ?? '').toString('utf8'),
  ) as { typ?: unknown; alg?: unknown };
  const claims = JSON.parse(
    base64UrlParaBuffer(partes[1] ?? '').toString('utf8'),
  ) as { aud?: unknown; exp?: unknown; sub?: unknown };
  expect(header).toMatchObject({ typ: 'JWT', alg: 'ES256' });
  expect(claims.aud).toBe(ORIGEM_SINTETICA_PUSH);
  expect(claims.sub).toBe(CONTATO_VAPID_E2E);
  expect(typeof claims.exp).toBe('number');
  expect(Number(claims.exp)).toBeGreaterThan(Math.floor(Date.now() / 1000));
  expect(
    Number(entrega.ttl),
    'TTL do envio VAPID deve ser um inteiro positivo em segundos',
  ).toBeGreaterThan(0);
  expect(Number(entrega.ttl)).toBeLessThanOrEqual(86_400);

  const bytesDaChave = base64UrlParaBuffer(chavePublica);
  expect(bytesDaChave.length).toBe(65);
  expect(bytesDaChave[0]).toBe(0x04);
  const chave = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: bufferParaBase64Url(bytesDaChave.subarray(1, 33)),
      y: bufferParaBase64Url(bytesDaChave.subarray(33, 65)),
    },
    format: 'jwk',
  });
  const assinado = Buffer.from(`${partes[0]}.${partes[1]}`, 'utf8');
  const assinatura = base64UrlParaBuffer(partes[2] ?? '');
  expect(
    verificarAssinatura('sha256', assinado, { key: chave, dsaEncoding: 'ieee-p1363' }, assinatura),
    'assinatura ES256 do JWT VAPID',
  ).toBe(true);
  return { token, header, claims };
}

export function caminhoDoEndpoint(endpoint: string): string {
  return new URL(endpoint).pathname;
}

export async function aguardarServiceWorkerPronto(pagina: Page): Promise<void> {
  await pagina.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  if (!(await pagina.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await pagina.reload();
    await pagina.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
  }
  await expect
    .poll(() => pagina.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      timeout: 20_000,
    })
    .toBe(true);
}

export async function obterServiceWorker(contexto: BrowserContext): Promise<Worker> {
  const existentes = contexto.serviceWorkers();
  if (existentes.length > 0) {
    return existentes[0] as Worker;
  }
  return contexto.waitForEvent('serviceworker', { timeout: 15_000 });
}

export async function prepararObservadorServiceWorker(sw: Worker): Promise<void> {
  await sw.evaluate(() => {
    const global = globalThis as unknown as {
      __sienaPushE2E?: {
        notificacoes: Array<{ titulo: string; opcoes: Record<string, unknown> }>;
      };
    };
    global.__sienaPushE2E = { notificacoes: [] };
    const registro = (globalThis as unknown as { registration: object }).registration;
    const proto = Object.getPrototypeOf(registro) as {
      showNotification?: (titulo: string, opcoes: Record<string, unknown>) => Promise<void>;
    };
    Object.defineProperty(proto, 'showNotification', {
      configurable: true,
      writable: true,
      value: async (titulo: string, opcoes: Record<string, unknown>) => {
        global.__sienaPushE2E?.notificacoes.push({ titulo, opcoes });
      },
    });
  });
}

export interface NotificacaoObservadaSW {
  titulo: string;
  opcoes: {
    body?: unknown;
    icon?: unknown;
    lang?: unknown;
    tag?: unknown;
    renotify?: unknown;
    data?: { destino?: unknown };
    [chave: string]: unknown;
  };
}

export async function dispararPushDeTeste(
  sw: Worker,
  payloadTexto: string,
): Promise<NotificacaoObservadaSW> {
  const notificacao = await sw.evaluate(async (texto) => {
    const global = globalThis as unknown as {
      __sienaPushE2E?: {
        notificacoes: Array<{ titulo: string; opcoes: Record<string, unknown> }>;
      };
    };
    if (!global.__sienaPushE2E) {
      throw new Error('observador do service worker não preparado');
    }
    const antes = global.__sienaPushE2E.notificacoes.length;
    const evento = new Event('push') as Event & {
      data?: unknown;
      waitUntil?: (promessa: Promise<unknown>) => void;
    };
    Object.defineProperty(evento, 'data', {
      value: { text: () => texto },
    });
    const esperas: Promise<unknown>[] = [];
    Object.defineProperty(evento, 'waitUntil', {
      value: (promessa: Promise<unknown>) => {
        esperas.push(promessa);
      },
    });
    (globalThis as unknown as EventTarget).dispatchEvent(evento);
    await Promise.all(esperas);
    const registrada = global.__sienaPushE2E.notificacoes[antes];
    if (!registrada) {
      throw new Error('push de teste não exibiu notificação');
    }
    return registrada;
  }, payloadTexto);
  return notificacao as NotificacaoObservadaSW;
}

export async function dispararCliqueDeTeste(
  sw: Worker,
  dadosDaNotificacao: { destino?: unknown } | undefined,
): Promise<{ fechada: boolean }> {
  return sw.evaluate(async (dados) => {
    let fechada = false;
    const evento = new Event('notificationclick') as Event & {
      notification?: unknown;
      waitUntil?: (promessa: Promise<unknown>) => void;
    };
    Object.defineProperty(evento, 'notification', {
      value: {
        data: dados,
        close: () => {
          fechada = true;
        },
      },
    });
    const esperas: Promise<unknown>[] = [];
    Object.defineProperty(evento, 'waitUntil', {
      value: (promessa: Promise<unknown>) => {
        esperas.push(promessa);
      },
    });
    (globalThis as unknown as EventTarget).dispatchEvent(evento);
    await Promise.all(esperas);
    return { fechada };
  }, dadosDaNotificacao);
}
