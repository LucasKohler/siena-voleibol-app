import { vi } from 'vitest';
import type { SessaoDeTreino } from '../components/admin/treinos/treino-admin-api';

// Fixtures e mock de fetch compartilhados pelos testes de B03. As sessões são
// criadas alguns dias à frente do relógio do teste para a seleção padrão ser
// determinística sem fixar uma data que envelheceria no calendário. O mock
// cobre leitura, criação, edição e o POST manual de lembrete. Cada item das
// listas administrativas leva o id opaco e estável da ficha, que separa
// homônimos e é usado como chave de reconciliação na interface.

export type Chamada = { url: string; init?: RequestInit };

export type LinhaDoPainel = {
  category_id: string;
  name: string;
  active_athletes: number;
  pending_registrations: number;
  pending_total: number;
};

export const PAINEL: LinhaDoPainel[] = [
  {
    category_id: 'masc_comp',
    name: 'Masculino Competição',
    active_athletes: 18,
    pending_registrations: 0,
    pending_total: 0,
  },
  {
    category_id: 'fem_base',
    name: 'Feminino Base',
    active_athletes: 14,
    pending_registrations: 0,
    pending_total: 0,
  },
  {
    category_id: 'masc_base',
    name: 'Masculino Base',
    active_athletes: 16,
    pending_registrations: 0,
    pending_total: 0,
  },
  {
    category_id: 'fem_comp',
    name: 'Feminino Competição',
    active_athletes: 16,
    pending_registrations: 0,
    pending_total: 0,
  },
];

function instanteEmDias(dias: number): string {
  const data = new Date(Date.now() + dias * 24 * 60 * 60 * 1000);
  data.setUTCHours(22, 30, 0, 0);
  return data.toISOString();
}

function prazoDe(inicio: string): string {
  return new Date(Date.parse(inicio) - 3 * 60 * 60 * 1000).toISOString();
}

function fimDe(inicio: string, horas: number): string {
  return new Date(Date.parse(inicio) + horas * 60 * 60 * 1000).toISOString();
}

const INICIO_A = instanteEmDias(3);

export const TREINO_A: SessaoDeTreino = {
  id: 'treino-a',
  categoria: 'fem_base',
  titulo: 'Treino técnico-tático',
  inicio: INICIO_A,
  fim: fimDe(INICIO_A, 2),
  local: 'Ginásio Siena',
  observacoes: null,
  revisao: 3,
};

export const TREINO_B: SessaoDeTreino = {
  id: 'treino-b',
  categoria: 'fem_base',
  titulo: 'Treino de fundamentos',
  inicio: instanteEmDias(5),
  fim: null,
  local: 'Ginásio Siena',
  observacoes: null,
  revisao: 1,
};

export const TREINO_MASC: SessaoDeTreino = {
  id: 'treino-masc',
  categoria: 'masc_comp',
  titulo: 'Treino masculino',
  inicio: instanteEmDias(4),
  fim: null,
  local: 'Ginásio Siena',
  observacoes: null,
  revisao: 1,
};

export const TREINO_DA_SERIE_1: SessaoDeTreino = {
  id: 'treino-serie-1',
  categoria: 'fem_base',
  titulo: 'Treino da série',
  inicio: instanteEmDias(7),
  fim: null,
  local: 'Ginásio Siena',
  observacoes: null,
  revisao: 1,
};

export const TREINO_DA_SERIE_2: SessaoDeTreino = {
  id: 'treino-serie-2',
  categoria: 'fem_base',
  titulo: 'Treino da série',
  inicio: instanteEmDias(14),
  fim: null,
  local: 'Ginásio Siena',
  observacoes: null,
  revisao: 1,
};

export function detalheDoTreinoA(): unknown {
  return {
    id: TREINO_A.id,
    categoria: TREINO_A.categoria,
    titulo: TREINO_A.titulo,
    inicio: TREINO_A.inicio,
    fim: TREINO_A.fim,
    local: TREINO_A.local,
    observacoes: null,
    revisao: TREINO_A.revisao,
    prazo_resposta: prazoDe(TREINO_A.inicio),
    resposta_aberta: true,
    totais: { going: 2, absent: 1, pending: 1, total: 4 },
    confirmados: [
      {
        id: '00000000-0000-4000-8000-000000000101',
        nome: 'Bruno Reis',
        posicao: 'Ponteiro',
      },
      {
        id: '00000000-0000-4000-8000-000000000102',
        nome: 'Tiago Machado',
        posicao: 'Central',
      },
    ],
    ausentes: [
      {
        id: '00000000-0000-4000-8000-000000000103',
        nome: 'Pedro Henrique',
        motivo: 'estudos',
        observacao: 'Prova final da faculdade, saio às 20h30.',
      },
    ],
    pendentes: [
      { id: '00000000-0000-4000-8000-000000000104', nome: 'Rafael Moura' },
    ],
  };
}

export function detalheDoTreinoAAtualizado(): unknown {
  return {
    ...(detalheDoTreinoA() as Record<string, unknown>),
    totais: { going: 1, absent: 2, pending: 1, total: 4 },
    confirmados: [
      {
        id: '00000000-0000-4000-8000-000000000101',
        nome: 'Bruno Reis',
        posicao: 'Ponteiro',
      },
    ],
    ausentes: [
      {
        id: '00000000-0000-4000-8000-000000000103',
        nome: 'Pedro Henrique',
        motivo: 'estudos',
        observacao: 'Prova final da faculdade, saio às 20h30.',
      },
      {
        id: '00000000-0000-4000-8000-000000000105',
        nome: 'Lucas Ferreira',
        motivo: 'trabalho',
        observacao: 'Plantão até 21h.',
      },
    ],
  };
}

// Horário civil de São Paulo no formato do PATCH de B03. Usado pela regressão
// do lembrete para converter a edição de volta no instante UTC do detalhe.
export function instanteCivil(data: string, hora: string): string {
  return new Date(`${data}T${hora}:00-03:00`).toISOString();
}

// Mesmo ID e categoria, com o horário deslocado e a revisão seguinte, como a
// API devolve depois de uma edição. O detalhe relido confirma a janela aberta.
export function sessaoReagendadaDoTreinoA(inicio: string): SessaoDeTreino {
  return {
    ...TREINO_A,
    inicio,
    fim: fimDe(inicio, 2),
    revisao: TREINO_A.revisao + 1,
  };
}

export function detalheDoTreinoAReagendado(inicio: string): unknown {
  return {
    ...(detalheDoTreinoA() as Record<string, unknown>),
    inicio,
    fim: fimDe(inicio, 2),
    revisao: TREINO_A.revisao + 1,
    prazo_resposta: prazoDe(inicio),
    resposta_aberta: true,
  };
}

export function detalheDoTreinoB(): unknown {
  return {
    id: TREINO_B.id,
    categoria: TREINO_B.categoria,
    titulo: TREINO_B.titulo,
    inicio: TREINO_B.inicio,
    fim: null,
    local: TREINO_B.local,
    observacoes: null,
    revisao: TREINO_B.revisao,
    prazo_resposta: prazoDe(TREINO_B.inicio),
    resposta_aberta: true,
    totais: { going: 2, absent: 0, pending: 1, total: 3 },
    confirmados: [
      {
        id: '00000000-0000-4000-8000-000000000106',
        nome: 'Lucas Gomes',
        posicao: 'Levantador',
      },
    ],
    ausentes: [],
    pendentes: [
      { id: '00000000-0000-4000-8000-000000000107', nome: 'Vinícius Cunha' },
    ],
  };
}

export function detalheDoTreinoMasc(): unknown {
  return {
    id: TREINO_MASC.id,
    categoria: TREINO_MASC.categoria,
    titulo: TREINO_MASC.titulo,
    inicio: TREINO_MASC.inicio,
    fim: null,
    local: TREINO_MASC.local,
    observacoes: null,
    revisao: TREINO_MASC.revisao,
    prazo_resposta: prazoDe(TREINO_MASC.inicio),
    resposta_aberta: true,
    totais: { going: 0, absent: 0, pending: 0, total: 0 },
    confirmados: [],
    ausentes: [],
    pendentes: [],
  };
}

export type Cenario = {
  painel: LinhaDoPainel[];
  treinos: Record<string, SessaoDeTreino[]>;
  detalhes: Record<string, unknown>;
  criados: SessaoDeTreino[];
  chamadas: Chamada[];
  listasAdiadas: Map<string, (corpo: unknown) => void>;
  detalhesAdiados: Map<string, (corpo: unknown) => void>;
  lembretesAdiados: Map<string, (corpo: unknown, status?: number) => void>;
  falharLista: Set<string>;
  falharDetalhe: Set<string>;
  falharLembrete: Set<string>;
  naoLidas: number;
  falharContagem: boolean;
  corpoDoPost: Record<string, unknown> | null;
  corpoDoPatch: { id: string; corpo: Record<string, unknown> } | null;
  responderCriacao: ((corpo: Record<string, unknown>) => Response) | null;
  responderEdicao:
    | ((id: string, corpo: Record<string, unknown>) => Response)
    | null;
  responderLembrete:
    | ((id: string, corpo: Record<string, unknown>) => Response)
    | null;
};

export function criarCenario(): Cenario {
  return {
    painel: PAINEL.map((linha) => ({ ...linha })),
    treinos: {
      fem_base: [TREINO_A, TREINO_B],
      masc_comp: [TREINO_MASC],
      masc_base: [],
      fem_comp: [],
    },
    detalhes: {
      [TREINO_A.id]: detalheDoTreinoA(),
      [TREINO_B.id]: detalheDoTreinoB(),
      [TREINO_MASC.id]: detalheDoTreinoMasc(),
    },
    criados: [TREINO_DA_SERIE_1, TREINO_DA_SERIE_2],
    chamadas: [],
    listasAdiadas: new Map(),
    detalhesAdiados: new Map(),
    lembretesAdiados: new Map(),
    falharLista: new Set(),
    falharDetalhe: new Set(),
    falharLembrete: new Set(),
    naoLidas: 0,
    falharContagem: false,
    corpoDoPost: null,
    corpoDoPatch: null,
    responderCriacao: null,
    responderEdicao: null,
    responderLembrete: null,
  };
}

export function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

export function instalarFetch(cenario: Cenario): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      // O sino de B03 compartilha a contagem de B01 e o mesmo contrato enxuto
      // de GET /api/notificacoes?limit=1.
      if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
        if (cenario.falharContagem) {
          return new Response(null, { status: 500 });
        }
        return resposta({
          notifications: [],
          next_cursor: null,
          latest_id: null,
          unread_count: cenario.naoLidas,
        });
      }

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        return resposta({ categories: cenario.painel });
      }

      if (url.pathname === '/api/admin/treinos' && metodo === 'GET') {
        const categoria = url.searchParams.get('categoria') ?? '';
        if (cenario.listasAdiadas.has(categoria)) {
          return await new Promise<Response>((resolver) => {
            cenario.listasAdiadas.set(categoria, (corpo) =>
              resolver(resposta(corpo)),
            );
          });
        }
        if (cenario.falharLista.has(categoria)) {
          return new Response(null, { status: 500 });
        }
        return resposta({ treinos: cenario.treinos[categoria] ?? [] });
      }

      if (url.pathname === '/api/admin/treinos' && metodo === 'POST') {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >;
        cenario.corpoDoPost = corpo;
        if (cenario.responderCriacao !== null) {
          return cenario.responderCriacao(corpo);
        }
        return resposta({ treinos: cenario.criados });
      }

      const lembrete = /^\/api\/admin\/treinos\/([^/]+)\/lembrete$/.exec(
        url.pathname,
      );
      if (lembrete !== null && metodo === 'POST') {
        const id = decodeURIComponent(lembrete[1] ?? '');
        const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >;
        if (cenario.lembretesAdiados.has(id)) {
          return await new Promise<Response>((resolver) => {
            cenario.lembretesAdiados.set(id, (corpoDaResposta, status = 200) =>
              resolver(resposta(corpoDaResposta, status)),
            );
          });
        }
        if (cenario.falharLembrete.has(id)) {
          throw new TypeError('falha de rede simulada no lembrete');
        }
        if (cenario.responderLembrete !== null) {
          return cenario.responderLembrete(id, corpo);
        }
        return resposta({ agendados: 1 });
      }

      const detalhe = /^\/api\/admin\/treinos\/([^/]+)$/.exec(url.pathname);
      if (detalhe !== null) {
        const id = decodeURIComponent(detalhe[1] ?? '');
        if (metodo === 'GET') {
          if (cenario.detalhesAdiados.has(id)) {
            return await new Promise<Response>((resolver) => {
              cenario.detalhesAdiados.set(id, (corpo) =>
                resolver(resposta(corpo)),
              );
            });
          }
          if (cenario.falharDetalhe.has(id)) {
            return new Response(null, { status: 500 });
          }
          return resposta(cenario.detalhes[id] ?? {});
        }
        if (metodo === 'PATCH') {
          const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<
            string,
            unknown
          >;
          cenario.corpoDoPatch = { id, corpo };
          if (cenario.responderEdicao !== null) {
            return cenario.responderEdicao(id, corpo);
          }
          return resposta({
            treinos: [
              {
                ...TREINO_A,
                local: corpo.local,
                revisao: TREINO_A.revisao + 1,
              },
            ],
          });
        }
      }

      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }

      throw new Error(
        `chamada inesperada nos treinos: ${metodo} ${url.pathname}`,
      );
    }),
  );
}

export function consultasDaLista(cenario: Cenario): Chamada[] {
  return cenario.chamadas.filter((chamada) => {
    const url = urlDaChamada(chamada);
    return (
      url.pathname === '/api/admin/treinos' &&
      (chamada.init?.method ?? 'GET').toUpperCase() === 'GET'
    );
  });
}

export function consultasDoDetalhe(cenario: Cenario): Chamada[] {
  return cenario.chamadas.filter((chamada) => {
    const url = urlDaChamada(chamada);
    return (
      /^\/api\/admin\/treinos\/[^/]+$/.test(url.pathname) &&
      (chamada.init?.method ?? 'GET').toUpperCase() === 'GET'
    );
  });
}

export function chamadasDeLembrete(cenario: Cenario): Chamada[] {
  return cenario.chamadas.filter((chamada) => {
    const url = urlDaChamada(chamada);
    return (
      /^\/api\/admin\/treinos\/[^/]+\/lembrete$/.test(url.pathname) &&
      (chamada.init?.method ?? 'GET').toUpperCase() === 'POST'
    );
  });
}

export function idsConsultadosNoDetalhe(cenario: Cenario): string[] {
  return consultasDoDetalhe(cenario).map((chamada) =>
    decodeURIComponent(urlDaChamada(chamada).pathname.split('/').pop() ?? ''),
  );
}
