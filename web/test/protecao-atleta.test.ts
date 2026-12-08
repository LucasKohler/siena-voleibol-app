import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Testes da guarda compartilhada das rotas de atleta (spec onboarding-atleta →
// "Acesso durante a análise e saída de A06"; design D2/D7) e do contrato
// esperado de 10.2 em web/proxy.ts:
//
//   - web/proxy.ts exporta a função `proxy` (ou default) e `config.matcher`
//     cobrindo /inicio, /agenda, /treino, /convocacoes e /cobrancas; o Proxy
//     roda antes da resolução de página (file convention proxy.js do Next 16).
//   - a guarda encaminha só o cookie siena_sessao para
//     GET ${API_URL}/api/auth/session com cache: 'no-store'; sem cookie não
//     consulta a API e pede /login.
//   - atleta pending_approval é encaminhado a /cadastro/em-analise em qualquer
//     uma das cinco rotas; atleta ativo segue para a página.
//   - cookie recusado (401), falha de rede ou resposta inválida falham fechado:
//     o visitante vai para /login.
//   - a conta, a sessão e as respostas abaixo são sintéticas e a API não é
//     chamada de verdade.

type Papel = 'athlete' | 'coach' | 'admin';
type StatusDaConta = 'pending_approval' | 'active' | 'rejected';

type EstadoDaSessao = {
  user_id: string;
  role: Papel;
  status: StatusDaConta;
};

type Chamada = { url: string; init?: RequestInit };
type RespostaDaGuarda = Response | undefined | void;

const ORIGEM = 'http://app.siena.invalid';
const ROTAS_PROTEGIDAS = [
  '/inicio',
  '/agenda',
  '/treino',
  '/convocacoes',
  '/cobrancas',
];

const chamadas: Chamada[] = [];
const apiUrlOriginal = process.env.API_URL;

let guarda: (request: NextRequest) => RespostaDaGuarda | Promise<RespostaDaGuarda>;
let configuracao: { matcher?: string | string[] };

beforeAll(async () => {
  process.env.API_URL = 'http://api.interno.invalid:8080';
  vi.resetModules();
  const modulo = (await import('../proxy')) as {
    proxy?: typeof guarda;
    default?: typeof guarda;
    config?: { matcher?: string | string[] };
  };
  const funcao = modulo.proxy ?? modulo.default;
  if (!funcao) {
    throw new Error('web/proxy.ts precisa exportar a função proxy');
  }
  guarda = funcao;
  configuracao = modulo.config ?? {};
});

afterAll(() => {
  if (apiUrlOriginal === undefined) {
    delete process.env.API_URL;
  } else {
    process.env.API_URL = apiUrlOriginal;
  }
});

beforeEach(() => {
  chamadas.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('a API não deveria ser consultada neste cenário');
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function requisicao(
  caminho: string,
  cookies: Record<string, string> = {},
): NextRequest {
  const cabecalhos = new Headers();
  const cookie = Object.entries(cookies)
    .map(([nome, valor]) => `${nome}=${valor}`)
    .join('; ');
  if (cookie !== '') {
    cabecalhos.set('cookie', cookie);
  }
  return new NextRequest(new URL(caminho, ORIGEM), { headers: cabecalhos });
}

function destinoDaResposta(resposta: RespostaDaGuarda): string | null {
  if (!resposta) {
    return null;
  }
  const local = resposta.headers.get('location');
  if (!local) {
    return null;
  }
  const url = new URL(local, ORIGEM);
  return `${url.pathname}${url.search}`;
}

function responderSessao(status: number, estado?: EstadoDaSessao) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      chamadas.push({ url: String(entrada), init });
      return new Response(estado === undefined ? null : JSON.stringify(estado), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

async function executar(
  caminho: string,
  cookies: Record<string, string> = {},
): Promise<string | null> {
  const resposta = await guarda(requisicao(caminho, cookies));
  return destinoDaResposta(resposta);
}

describe('Guarda das rotas de atleta', () => {
  it.each(ROTAS_PROTEGIDAS)(
    'atleta pendente em %s é encaminhado a A06',
    async (rota) => {
      responderSessao(200, {
        user_id: '11111111-1111-1111-1111-111111111111',
        role: 'athlete',
        status: 'pending_approval',
      });

      const destino = await executar(rota, {
        siena_sessao: 'token-sintetico',
        outro_cookie: 'nao-deve-seguir',
      });

      expect(destino).toBe('/cadastro/em-analise');
      expect(chamadas).toHaveLength(1);
      const chamada = chamadas[0];
      expect(chamada.url).toBe(
        'http://api.interno.invalid:8080/api/auth/session',
      );
      expect(chamada.init?.cache).toBe('no-store');
      const cabecalhos = new Headers(chamada.init?.headers);
      expect(cabecalhos.get('cookie')).toBe('siena_sessao=token-sintetico');
    },
  );

  it.each(ROTAS_PROTEGIDAS)(
    'atleta ativo em %s segue para a página',
    async (rota) => {
      responderSessao(200, {
        user_id: '22222222-2222-2222-2222-222222222222',
        role: 'athlete',
        status: 'active',
      });

      const destino = await executar(rota, {
        siena_sessao: 'token-sintetico',
      });

      expect(destino).toBeNull();
      expect(chamadas).toHaveLength(1);
    },
  );

  it('sem cookie pede o login sem consultar a API', async () => {
    for (const rota of ROTAS_PROTEGIDAS) {
      const destino = await executar(rota);
      expect(destino).toBe('/login');
    }
    expect(chamadas).toHaveLength(0);
  });

  it('sessão recusada pela API volta ao login', async () => {
    responderSessao(401);

    for (const rota of ROTAS_PROTEGIDAS) {
      const destino = await executar(rota, {
        siena_sessao: 'token-expirado',
      });
      expect(destino).toBe('/login');
    }
  });

  it('falha de rede da API falha fechado no login', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('falha de rede sintética');
      }),
    );

    for (const rota of ROTAS_PROTEGIDAS) {
      const destino = await executar(rota, {
        siena_sessao: 'token-sintetico',
      });
      expect(destino).toBe('/login');
    }
  });

  it('resposta de sessão sem identidade volta ao login', async () => {
    responderSessao(200);

    for (const rota of ROTAS_PROTEGIDAS) {
      const destino = await executar(rota, {
        siena_sessao: 'token-sintetico',
      });
      expect(destino).toBe('/login');
    }
  });

  it('declara a guarda para as cinco rotas de atleta', () => {
    const fontes = Array.isArray(configuracao.matcher)
      ? configuracao.matcher
      : [configuracao.matcher ?? ''];

    for (const rota of ROTAS_PROTEGIDAS) {
      expect(
        fontes.some((fonte) => String(fonte).includes(rota)),
        `matcher da guarda para ${rota}`,
      ).toBe(true);
    }
  });
});
