import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Testes da guarda compartilhada das rotas funcionais do atleta (spec
// onboarding-atleta → "Acesso durante a análise e saída de A06"; spec
// inicio-atleta → "Acesso sem aprovação"; design D1/D2/D7) e do contrato
// esperado de 1.4 em web/proxy.ts e web/lib/guarda-atleta.ts:
//
//   - web/proxy.ts exporta a função `proxy` (ou default) e `config.matcher`
//     cobrindo /inicio, /agenda, /treino, /convocacoes, /cobrancas, /clube,
//     /notificacoes e /meu-perfil, inclusive os subcaminhos das rotas
//     funcionais. O Proxy roda antes da resolução de página (file convention
//     proxy.ts do Next 16).
//   - a guarda encaminha só o cookie siena_sessao para
//     GET ${API_URL}/api/auth/session com cache: 'no-store'; sem cookie não
//     consulta a API e pede /login.
//   - atleta pending_approval é encaminhado a /cadastro/em-analise em qualquer
//     uma das rotas; atleta ativo segue para a página.
//   - admin ativo é encaminhado a B01 (/admin), o destino principal do papel na
//     Change 3; coach ativo mantém o destino da Change 2 (/), onde encontra a
//     saída da conta.
//   - cookie recusado (401), falha de rede ou resposta inválida falham fechado:
//     o visitante vai para /login.
//   - a continuação e o redirecionamento são privados (Cache-Control:
//     no-store), pois as telas do atleta não podem ser reutilizadas por cache
//     compartilhado nem por outra conta.
//   - o matcher não cobre /admin: B01, B02 e /admin/notificacoes pertencem ao
//     grupo administrativo, protegido por web/app/admin/layout.tsx, e um
//     redirecionamento do proxy de atleta para /admin criaria laço.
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

// Rotas funcionais já protegidas na Change 2.
const ROTAS_DA_CHANGE_2 = [
  '/inicio',
  '/agenda',
  '/treino',
  '/convocacoes',
  '/cobrancas',
];

// Rotas entregues na Change 3 (A18/A19, A21 e A22). A18 e A19 também chegam
// por endereço direto, então a guarda precisa alcançar os subcaminhos.
const ROTAS_DA_CHANGE_3 = [
  '/clube',
  '/clube/membros/atleta/11111111-1111-1111-1111-111111111111',
  '/clube/membros/comissao/22222222-2222-2222-2222-222222222222',
  '/notificacoes',
  '/meu-perfil',
];

const ROTAS_PROTEGIDAS = [...ROTAS_DA_CHANGE_2, ...ROTAS_DA_CHANGE_3];

const ADMIN_ATIVO: EstadoDaSessao = {
  user_id: '33333333-3333-3333-3333-333333333333',
  role: 'admin',
  status: 'active',
};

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

function respostaDaGuarda(resposta: RespostaDaGuarda): Response {
  if (resposta === undefined || resposta === null) {
    throw new Error('a guarda deveria responder com continuação ou redirecionamento');
  }
  return resposta as Response;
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

async function executarResposta(
  caminho: string,
  cookies: Record<string, string> = {},
): Promise<RespostaDaGuarda> {
  return guarda(requisicao(caminho, cookies));
}

async function executar(
  caminho: string,
  cookies: Record<string, string> = {},
): Promise<string | null> {
  return destinoDaResposta(await executarResposta(caminho, cookies));
}

function fontesDoMatcher(): string[] {
  return Array.isArray(configuracao.matcher)
    ? configuracao.matcher.map(String)
    : [String(configuracao.matcher ?? '')];
}

// cobreRota interpreta o matcher como o Next: um valor literal ou um prefixo
// terminado em /:path*. Assim /clube/:path* cobre /clube e
// /clube/membros/atleta/<id>, mas não /admin.
function cobreRota(fontes: string[], rota: string): boolean {
  return fontes.some((fonte) => {
    const base = fonte.replace(/\/:path\*$/, '');
    return rota === base || rota.startsWith(`${base}/`);
  });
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

  it.each(ROTAS_PROTEGIDAS)(
    'admin ativo em %s é encaminhado a B01',
    async (rota) => {
      responderSessao(200, ADMIN_ATIVO);

      const destino = await executar(rota, {
        siena_sessao: 'token-sintetico',
      });

      // A Change 3 torna B01 o destino principal do admin ativo; B02 continua
      // acessível pelo atalho do painel e por endereço direto.
      expect(destino).toBe('/admin');
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0].init?.cache).toBe('no-store');
    },
  );

  it.each(ROTAS_PROTEGIDAS)(
    'coach ativo em %s mantém o destino da Change 2',
    async (rota) => {
      responderSessao(200, {
        user_id: '44444444-4444-4444-4444-444444444444',
        role: 'coach',
        status: 'active',
      });

      const destino = await executar(rota, {
        siena_sessao: 'token-sintetico',
      });

      // O papel ainda não tem área funcional: A01 apresenta a saída da conta.
      expect(destino).toBe('/');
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

  it('atleta recusado e coach pendente voltam ao login', async () => {
    const semDestino: EstadoDaSessao[] = [
      {
        user_id: '55555555-5555-5555-5555-555555555555',
        role: 'athlete',
        status: 'rejected',
      },
      {
        user_id: '66666666-6666-6666-6666-666666666666',
        role: 'coach',
        status: 'pending_approval',
      },
      {
        user_id: '77777777-7777-7777-7777-777777777777',
        role: 'admin',
        status: 'pending_approval',
      },
    ];

    for (const estado of semDestino) {
      responderSessao(200, estado);
      const destino = await executar('/clube', {
        siena_sessao: 'token-sintetico',
      });
      expect(destino, `${estado.role} ${estado.status}`).toBe('/login');
    }
  });

  it('continuação e redirecionamento são privados (no-store)', async () => {
    responderSessao(200, {
      user_id: '11111111-1111-1111-1111-111111111111',
      role: 'athlete',
      status: 'pending_approval',
    });
    const redirecionamento = respostaDaGuarda(
      await executarResposta('/clube', { siena_sessao: 'token-sintetico' }),
    );
    expect(destinoDaResposta(redirecionamento)).toBe('/cadastro/em-analise');
    expect(redirecionamento.headers.get('cache-control')).toContain('no-store');

    responderSessao(200, {
      user_id: '22222222-2222-2222-2222-222222222222',
      role: 'athlete',
      status: 'active',
    });
    const continuacao = respostaDaGuarda(
      await executarResposta('/meu-perfil', { siena_sessao: 'token-sintetico' }),
    );
    expect(destinoDaResposta(continuacao)).toBeNull();
    expect(continuacao.headers.get('cache-control')).toContain('no-store');
  });

  it('declara a guarda para todas as rotas funcionais do atleta', () => {
    const fontes = fontesDoMatcher();

    for (const rota of ROTAS_PROTEGIDAS) {
      expect(
        cobreRota(fontes, rota),
        `matcher da guarda para ${rota}`,
      ).toBe(true);
    }
  });

  it('não deixa o grupo administrativo sob a guarda do atleta', () => {
    const fontes = fontesDoMatcher();

    // B01, B02 e a central administrativa são decididos pelo layout do grupo
    // administrativo; incluí-los aqui mandaria o admin para a própria rota.
    for (const rota of ['/admin', '/admin/cadastros', '/admin/notificacoes']) {
      expect(
        cobreRota(fontes, rota),
        `matcher do atleta para ${rota}`,
      ).toBe(false);
    }
  });
});
