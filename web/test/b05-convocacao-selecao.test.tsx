import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminConvocacoes from '../app/admin/convocacoes/page';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';

// Regressões de B05: a seleção respeita as vagas do grupo determinado pelo
// servidor (sem pelo grupo cheio) e a troca de recorte limpa os marcados,
// inclusive com resposta tardia numa volta A-B-A — a montagem antiga de A
// não aparece em B, não ressuscita a seleção ao voltar e não substitui a
// montagem nova de A. A falha na revalidação suspende a seleção até uma
// leitura válida, e quem perde elegibilidade na mesma revisão sai do estado
// guardado sem voltar sozinho quando a disponibilidade retorna. A
// publicação só acontece em aguardando lista (prazo atingido inclusive com
// o job atrasado), com o payload exato da seleção confirmada, trava contra
// envio duplo e nova confirmação depois de conflito, mudança da montagem,
// recusa de estado ou resultado incerto — sem repetição automática.
// Dispensar (Voltar/Escape/backdrop) após incerteza ou recusa relê etapa
// e montagem com o CTA bloqueado até assentar, e a falha de revalidação
// com a confirmação aberta se distingue da leitura em andamento.

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/admin/convocacoes',
  useSearchParams: () => new URLSearchParams(),
}));

type EtapaBruta = {
  id: string;
  categoria: string;
  liga: string;
  titulo: string;
  inicio: string;
  local: string;
  prazo_disponibilidade: string;
  previsao_publicacao: string;
  estado: string;
  revisao: number;
  vagas: Record<string, number>;
};

type CandidatoBruto = {
  id: string;
  nome: string;
  posicao_principal: string;
  posicao_secundaria: string | null;
  grupo: string;
};

const GRUPOS = [
  'setter',
  'outside_hitter',
  'middle_blocker',
  'opposite',
  'libero',
  'unassigned',
] as const;

type ComportamentoDaPublicacao =
  | 'sucesso'
  | 'conflito'
  | 'alteracao'
  | 'elegibilidade'
  | 'interno'
  | '503-publicada'
  | 'rede'
  | '401'
  | '403-papel';

type PublicacaoRegistrada = {
  etapaId: string;
  corpo: {
    revisao: number;
    convocados: Array<{ atleta_id: string; grupo: string }>;
  };
};

type Cenario = {
  etapas: Record<string, EtapaBruta[]>;
  adiarPrimeiroDeA: boolean;
  resolverAntigo: (() => void) | null;
  chamadasDeCandidatos: Record<string, number>;
  falharLista: boolean;
  segurarProximaLista: boolean;
  resolverLista: (() => void) | null;
  falharMontagemDeA: boolean;
  semAnaMontagemDeA: boolean;
  publicacoes: PublicacaoRegistrada[];
  comportamentoPublicacao: ComportamentoDaPublicacao;
  adiarPublicacao: boolean;
  resolverPublicacao: (() => void) | null;
};

const PAINEL = [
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
    active_athletes: 20,
    pending_registrations: 0,
    pending_total: 0,
  },
];

function dataCivilDaqui(dias: number): string {
  const agora = new Date();
  const base = new Date(
    Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate() + dias),
  );
  return base.toISOString().slice(0, 10);
}

function instanteCivil(data: string, horaComSegundos: string): string {
  return new Date(`${data}T${horaComSegundos}-03:00`).toISOString();
}

const VAGAS_ZERADAS = {
  setter: 0,
  outside_hitter: 0,
  middle_blocker: 0,
  opposite: 0,
  libero: 0,
  unassigned: 0,
};

// A etapa A está `open_availability` no banco, mas o prazo já passou: a
// situação efetiva é "aguardando lista" e a seleção pode ser preparada.
const ETAPA_A: EtapaBruta = {
  id: '00000000-0000-4000-8000-000000000201',
  categoria: 'fem_base',
  liga: 'Liga Gaúcha 2026',
  titulo: 'Etapa A · Final',
  inicio: instanteCivil(dataCivilDaqui(10), '19:30:00'),
  local: 'Ginásio La Salle · Canoas',
  prazo_disponibilidade: instanteCivil(dataCivilDaqui(-1), '12:00:00'),
  previsao_publicacao: instanteCivil(dataCivilDaqui(2), '08:00:00'),
  estado: 'open_availability',
  revisao: 2,
  vagas: { ...VAGAS_ZERADAS, setter: 1, outside_hitter: 1, unassigned: 1 },
};

const ETAPA_B: EtapaBruta = {
  ...ETAPA_A,
  id: '00000000-0000-4000-8000-000000000202',
  titulo: 'Etapa B · Semifinal',
  inicio: instanteCivil(dataCivilDaqui(12), '09:00:00'),
  estado: 'closed_waiting_list',
  revisao: 1,
  vagas: { ...VAGAS_ZERADAS, setter: 1 },
};

// Disponibilidade ainda aberta: a seleção pode ser preparada, mas publicar
// não é oferecido até o prazo ser atingido.
const ETAPA_ABERTA: EtapaBruta = {
  ...ETAPA_A,
  id: '00000000-0000-4000-8000-000000000204',
  titulo: 'Etapa Aberta · Quartas',
  inicio: instanteCivil(dataCivilDaqui(11), '19:30:00'),
  prazo_disponibilidade: instanteCivil(dataCivilDaqui(1), '12:00:00'),
  previsao_publicacao: instanteCivil(dataCivilDaqui(2), '08:00:00'),
  estado: 'open_availability',
  revisao: 1,
  vagas: { ...VAGAS_ZERADAS, setter: 1 },
};

const ETAPA_C: EtapaBruta = {
  ...ETAPA_B,
  id: '00000000-0000-4000-8000-000000000203',
  categoria: 'masc_comp',
  titulo: 'Etapa C · Masculina',
  inicio: instanteCivil(dataCivilDaqui(9), '16:00:00'),
};

const ANA = '00000000-0000-4000-8000-000000000301';
const BRUNO = '00000000-0000-4000-8000-000000000302';
const CARLA = '00000000-0000-4000-8000-000000000303';
const EVA = '00000000-0000-4000-8000-000000000304';
const ANTIGO = '00000000-0000-4000-8000-000000000309';
const DORA = '00000000-0000-4000-8000-000000000401';
const ELISA = '00000000-0000-4000-8000-000000000501';
const FABIA = '00000000-0000-4000-8000-000000000205';

const NOMES_DE_ATLETA: Record<string, string> = {
  [ANA]: 'Ana Atual',
  [BRUNO]: 'Bruno Atual',
  [CARLA]: 'Carla Ponteira',
  [EVA]: 'Eva Multifunções',
  [ANTIGO]: 'Antigo A',
  [DORA]: 'Dora B',
  [ELISA]: 'Elisa C',
  [FABIA]: 'Fabia Aberta',
};

function corpoDeCandidatos(
  categoria: string,
  estado: string,
  revisao: number,
  grupos: Partial<
    Record<(typeof GRUPOS)[number], { vagas: number; candidatos: CandidatoBruto[] }>
  >,
): unknown {
  return {
    categoria,
    estado,
    revisao,
    grupos: GRUPOS.map((grupo) => ({
      grupo,
      vagas: grupos[grupo]?.vagas ?? 0,
      candidatos: grupos[grupo]?.candidatos ?? [],
    })),
  };
}

function montagemDaEtapa(
  id: string,
  versao: number,
  primeiraAtrasada = false,
  incluirAna = true,
): unknown {
  if (id === ETAPA_A.id) {
    // "Antigo A" é só a resposta represada da corrida A-B-A: sem atraso
    // combinado, a primeira leitura já é a montagem atual.
    if (versao === 1 && primeiraAtrasada) {
      return corpoDeCandidatos('fem_base', 'open_availability', 2, {
        setter: {
          vagas: 1,
          candidatos: [
            {
              id: ANTIGO,
              nome: 'Antigo A',
              posicao_principal: 'Levantadora',
              posicao_secundaria: null,
              grupo: 'setter',
            },
          ],
        },
      });
    }
    return corpoDeCandidatos('fem_base', 'open_availability', 2, {
      setter: {
        vagas: 1,
        candidatos: [
          ...(incluirAna
            ? [
                {
                  id: ANA,
                  nome: 'Ana Atual',
                  posicao_principal: '',
                  posicao_secundaria: 'Levantadora',
                  grupo: 'setter',
                },
              ]
            : []),
          {
            id: BRUNO,
            nome: 'Bruno Atual',
            posicao_principal: 'Levantador',
            posicao_secundaria: null,
            grupo: 'setter',
          },
        ],
      },
      outside_hitter: {
        vagas: 1,
        candidatos: [
          {
            id: CARLA,
            nome: 'Carla Ponteira',
            posicao_principal: 'Ponteira',
            posicao_secundaria: null,
            grupo: 'outside_hitter',
          },
        ],
      },
      unassigned: {
        vagas: 1,
        candidatos: [
          {
            id: EVA,
            nome: 'Eva Multifunções',
            posicao_principal: 'Multifunções',
            posicao_secundaria: 'Ponteira',
            grupo: 'unassigned',
          },
        ],
      },
    });
  }
  if (id === ETAPA_B.id) {
    return corpoDeCandidatos('fem_base', 'closed_waiting_list', 1, {
      setter: {
        vagas: 1,
        candidatos: [
          {
            id: DORA,
            nome: 'Dora B',
            posicao_principal: 'Levantadora',
            posicao_secundaria: null,
            grupo: 'setter',
          },
        ],
      },
    });
  }
  if (id === ETAPA_ABERTA.id) {
    return corpoDeCandidatos('fem_base', 'open_availability', 1, {
      setter: {
        vagas: 1,
        candidatos: [
          {
            id: FABIA,
            nome: 'Fabia Aberta',
            posicao_principal: 'Levantadora',
            posicao_secundaria: null,
            grupo: 'setter',
          },
        ],
      },
    });
  }
  return corpoDeCandidatos('masc_comp', 'closed_waiting_list', 1, {
    setter: {
      vagas: 1,
      candidatos: [
        {
          id: ELISA,
          nome: 'Elisa C',
          posicao_principal: 'Levantadora',
          posicao_secundaria: null,
          grupo: 'setter',
        },
      ],
    },
  });
}

let cenario: Cenario;

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function instalarFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
        return resposta({
          notifications: [],
          next_cursor: null,
          latest_id: null,
          unread_count: 0,
        });
      }

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        return resposta({ categories: PAINEL });
      }

      if (url.pathname === '/api/admin/etapas' && metodo === 'GET') {
        if (cenario.segurarProximaLista) {
          cenario.segurarProximaLista = false;
          await new Promise<void>((resolver) => {
            cenario.resolverLista = resolver;
          });
          cenario.resolverLista = null;
        }
        if (cenario.falharLista) {
          return resposta({ message: 'falha simulada' }, 500);
        }
        const categoria = url.searchParams.get('categoria') ?? '';
        const etapas = [...(cenario.etapas[categoria] ?? [])].sort(
          (a, b) => Date.parse(a.inicio) - Date.parse(b.inicio),
        );
        return resposta({ etapas });
      }

      const candidatos = /^\/api\/admin\/etapas\/([^/]+)\/candidatos$/.exec(
        url.pathname,
      );
      if (candidatos !== null && metodo === 'GET') {
        const id = decodeURIComponent(candidatos[1] ?? '');
        const versao = (cenario.chamadasDeCandidatos[id] ?? 0) + 1;
        cenario.chamadasDeCandidatos[id] = versao;
        if (id === ETAPA_A.id && cenario.falharMontagemDeA) {
          return resposta({ message: 'falha simulada' }, 500);
        }
        const corpo = montagemDaEtapa(
          id,
          versao,
          cenario.adiarPrimeiroDeA,
          !(id === ETAPA_A.id && cenario.semAnaMontagemDeA),
        );
        if (id === ETAPA_A.id && versao === 1 && cenario.adiarPrimeiroDeA) {
          return await new Promise<Response>((resolver) => {
            cenario.resolverAntigo = () => resolver(resposta(corpo));
          });
        }
        return resposta(corpo);
      }

      const publicacao = /^\/api\/admin\/etapas\/([^/]+)\/publicacao$/.exec(
        url.pathname,
      );
      if (publicacao !== null && metodo === 'POST') {
        const etapaIdPublicada = decodeURIComponent(publicacao[1] ?? '');
        const corpo = JSON.parse(
          typeof init?.body === 'string' ? init.body : 'null',
        ) as PublicacaoRegistrada['corpo'];
        cenario.publicacoes.push({ etapaId: etapaIdPublicada, corpo });
        let falharDepoisDeGravar = false;
        if (cenario.adiarPublicacao) {
          await new Promise<void>((resolver) => {
            cenario.resolverPublicacao = resolver;
          });
        }
        switch (cenario.comportamentoPublicacao) {
          case 'conflito':
            return resposta(
              {
                error: {
                  code: 'conflict',
                  message: 'a etapa foi alterada por outra operação',
                },
              },
              409,
            );
          case 'alteracao':
            return resposta(
              {
                error: {
                  code: 'forbidden',
                  message: 'alteração não permitida neste estado',
                },
              },
              403,
            );
          case 'elegibilidade':
            return resposta(
              {
                error: {
                  code: 'invalid_request',
                  message: 'dados da etapa inválidos',
                },
              },
              400,
            );
          case 'interno':
            return resposta(
              { error: { code: 'internal', message: 'processar a etapa' } },
              500,
            );
          case '503-publicada':
            // A gravação acontece, mas a resposta é um 503: o resultado é
            // incerto para quem publicou e só a releitura o revela.
            falharDepoisDeGravar = true;
            break;
          case 'rede':
            throw new TypeError('falha de rede simulada');
          case '401':
            return resposta(
              {
                error: {
                  code: 'unauthorized',
                  message: 'sessão ausente ou expirada',
                },
              },
              401,
            );
          case '403-papel':
            return resposta(
              {
                error: { code: 'forbidden', message: 'operação não permitida' },
              },
              403,
            );
          case 'sucesso':
            break;
        }
        let publicada: EtapaBruta | null = null;
        for (const etapasDaCategoria of Object.values(cenario.etapas)) {
          const indice = etapasDaCategoria.findIndex(
            (etapa) => etapa.id === etapaIdPublicada,
          );
          if (indice >= 0) {
            const original = etapasDaCategoria[indice];
            if (original !== undefined) {
              publicada = {
                ...original,
                estado: 'published',
                revisao: original.revisao + 1,
              };
              etapasDaCategoria[indice] = publicada;
            }
            break;
          }
        }
        if (publicada === null) {
          return resposta(
            { error: { code: 'not_found', message: 'etapa não encontrada' } },
            404,
          );
        }
        if (falharDepoisDeGravar) {
          return resposta(
            { error: { code: 'internal', message: 'processar a etapa' } },
            503,
          );
        }
        return resposta({
          etapa: publicada,
          convocado: false,
          convocados: corpo.convocados.map((item) => ({
            id: item.atleta_id,
            nome: NOMES_DE_ATLETA[item.atleta_id] ?? item.atleta_id,
            grupo: item.grupo,
          })),
        });
      }

      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }

      throw new Error(
        `chamada inesperada nas convocações: ${metodo} ${url.pathname}`,
      );
    }),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(
    chaveDaCategoriaDoAdmin('admin-a'),
    'fem_base',
  );
  cenario = {
    etapas: {
      fem_base: [ETAPA_A, ETAPA_B, ETAPA_ABERTA],
      masc_comp: [ETAPA_C],
      masc_base: [],
      fem_comp: [],
    },
    adiarPrimeiroDeA: false,
    resolverAntigo: null,
    chamadasDeCandidatos: {},
    falharLista: false,
    segurarProximaLista: false,
    resolverLista: null,
    falharMontagemDeA: false,
    semAnaMontagemDeA: false,
    publicacoes: [],
    comportamentoPublicacao: 'sucesso',
    adiarPublicacao: false,
    resolverPublicacao: null,
  };
  instalarFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizar() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <PaginaAdminConvocacoes />
    </ProvedorDoAdmin>,
  );
}

async function descarregar() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function revalidar() {
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
}

function dialogoDePublicacao() {
  return screen.getByRole('dialog', { name: 'Publicar convocação' });
}

async function abrirConfirmacao(
  usuario: ReturnType<typeof userEvent.setup>,
  contagem: number,
) {
  const botao = await screen.findByRole('button', {
    name: `Publicar (${contagem})`,
  });
  await waitFor(() => expect(botao).not.toBeDisabled());
  await usuario.click(botao);
  return dialogoDePublicacao();
}

describe('B05 · seleção por grupo e cotas', () => {
  it('respeita o grupo do servidor e trava o grupo cheio', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByText('Ana Atual');
    // O prazo já passou mesmo com o estado persistido aberto no banco.
    expect(
      (await screen.findAllByText('Aguardando lista')).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByText(/Disponibilidade encerrada\. Monte a seleção/),
    ).toBeInTheDocument();

    const grupoLevantadores = screen.getByRole('region', {
      name: 'Grupo Levantadores',
    });
    const grupoSemPosicao = screen.getByRole('region', {
      name: 'Grupo Sem posição',
    });
    const grupoPonteiros = screen.getByRole('region', {
      name: 'Grupo Ponteiros',
    });

    // A principal vazia usa a secundária como texto, mas quem decide a
    // seção é o grupo da API; Eva está em "Sem posição" porque o servidor
    // assim a classificou, embora a secundária seja reconhecida.
    expect(within(grupoLevantadores).getByText('Ana Atual')).toBeInTheDocument();
    expect(within(grupoLevantadores).getByText('Levantadora')).toBeInTheDocument();
    expect(within(grupoSemPosicao).getByText('Eva Multifunções')).toBeInTheDocument();
    expect(
      within(grupoPonteiros).queryByText('Eva Multifunções'),
    ).not.toBeInTheDocument();

    const caixaAna = within(grupoLevantadores).getByRole('checkbox', {
      name: /Ana Atual/,
    });
    const caixaBruno = within(grupoLevantadores).getByRole('checkbox', {
      name: /Bruno Atual/,
    });

    await usuario.click(caixaAna);
    expect(caixaAna).toBeChecked();
    expect(within(grupoLevantadores).getByText('1 de 1 vaga')).toBeInTheDocument();
    expect(
      within(grupoLevantadores).getByText(/1 selecionado neste grupo · vagas preenchidas/),
    ).toBeInTheDocument();
    expect(caixaBruno).toBeDisabled();
    expect(screen.getByText('1 / 3')).toBeInTheDocument();

    await usuario.click(caixaAna);
    expect(caixaAna).not.toBeChecked();
    expect(caixaBruno).not.toBeDisabled();
    expect(screen.getByText('0 / 3')).toBeInTheDocument();
  });
});

describe('B05 · troca de recorte', () => {
  it('descarta a resposta tardia na volta A-B-A e limpa a seleção', async () => {
    const usuario = userEvent.setup();
    cenario.adiarPrimeiroDeA = true;
    renderizar();

    await screen.findByRole('heading', { name: 'Etapa A · Final' });
    expect(
      await screen.findByText('Carregando os candidatos da etapa…'),
    ).toBeInTheDocument();

    // A -> B: a montagem antiga de A não aparece em B.
    await usuario.click(
      screen.getByRole('button', { name: /Etapa B · Semifinal/ }),
    );
    const caixaDora = await screen.findByRole('checkbox', { name: /Dora B/ });
    await usuario.click(caixaDora);
    expect(caixaDora).toBeChecked();
    expect(screen.queryByText('Antigo A')).not.toBeInTheDocument();
    expect(screen.queryByText('Ana Atual')).not.toBeInTheDocument();

    // B -> A: a leitura nova de A vale, sem ressuscitar marcados.
    await usuario.click(
      screen.getByRole('button', { name: /Etapa A · Final/ }),
    );
    const caixaAna = await screen.findByRole('checkbox', {
      name: /Ana Atual/,
    });
    expect(caixaAna).not.toBeChecked();
    expect(screen.queryByText('Dora B')).not.toBeInTheDocument();

    await usuario.click(caixaAna);
    expect(caixaAna).toBeChecked();

    // A resposta da primeira leitura de A chega só agora: ela não troca os
    // candidatos atuais nem desfaz a seleção nova.
    act(() => {
      cenario.resolverAntigo?.();
    });
    await descarregar();
    await descarregar();

    expect(screen.getByText('Ana Atual')).toBeInTheDocument();
    expect(screen.queryByText('Antigo A')).not.toBeInTheDocument();
    expect(caixaAna).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: /Bruno Atual/ }),
    ).toBeDisabled();

    // A-B-A pela categoria também limpa: voltar não ressuscita os marcados.
    await usuario.click(
      screen.getByRole('button', { name: 'Masculino Competição' }),
    );
    const caixaElisa = await screen.findByRole('checkbox', {
      name: /Elisa C/,
    });
    await usuario.click(caixaElisa);
    expect(caixaElisa).toBeChecked();
    expect(screen.queryByText('Ana Atual')).not.toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));
    const caixaAnaVoltando = await screen.findByRole('checkbox', {
      name: /Ana Atual/,
    });
    expect(caixaAnaVoltando).not.toBeChecked();
    expect(screen.queryByText('Elisa C')).not.toBeInTheDocument();

    await waitFor(() =>
      expect(cenario.chamadasDeCandidatos[ETAPA_A.id]).toBeGreaterThanOrEqual(3),
    );
  });
});

describe('B05 · revalidação de candidatos', () => {
  it('exibe o erro e suspende a seleção quando a revalidação falha após um sucesso', async () => {
    const usuario = userEvent.setup();
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', {
      name: /Ana Atual/,
    });
    await usuario.click(caixaAna);
    expect(caixaAna).toBeChecked();

    cenario.falharMontagemDeA = true;
    revalidar();

    expect(
      await screen.findByText(
        'Não foi possível carregar os candidatos desta etapa.',
      ),
    ).toBeInTheDocument();
    // O snapshot com falha não oferece seleção até a leitura válida.
    expect(
      screen.queryByRole('checkbox', { name: /Ana Atual/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Selecione os convocados'),
    ).not.toBeInTheDocument();

    cenario.falharMontagemDeA = false;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    const caixaAnaDepois = await screen.findByRole('checkbox', {
      name: /Ana Atual/,
    });
    expect(caixaAnaDepois).toBeChecked();
  });

  it('remove do estado guardado quem perde elegibilidade na mesma revisão, sem remarcar ao voltar', async () => {
    const usuario = userEvent.setup();
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', {
      name: /Ana Atual/,
    });
    const caixaCarla = await screen.findByRole('checkbox', {
      name: /Carla Ponteira/,
    });
    await usuario.click(caixaAna);
    await usuario.click(caixaCarla);
    expect(screen.getByText('2 / 3')).toBeInTheDocument();

    // Mesma revisão, sem Ana nas listas: ela sai do estado guardado e a
    // Carla, ainda válida, é preservada.
    cenario.semAnaMontagemDeA = true;
    revalidar();
    await waitFor(() =>
      expect(
        screen.queryByRole('checkbox', { name: /Ana Atual/ }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole('checkbox', { name: /Carla Ponteira/ }),
    ).toBeChecked();
    expect(screen.getByText('1 / 3')).toBeInTheDocument();

    // A disponibilidade volta na mesma revisão: Ana reaparece desmarcada.
    // É outra volta ao app, mais de 1 segundo depois da primeira.
    cenario.semAnaMontagemDeA = false;
    const relogio = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1_001);
    revalidar();
    relogio.mockRestore();
    const caixaAnaVoltando = await screen.findByRole('checkbox', {
      name: /Ana Atual/,
    });
    expect(caixaAnaVoltando).not.toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: /Carla Ponteira/ }),
    ).toBeChecked();
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
  });
});

describe('B05 · publicação após o prazo', () => {
  it('publica o payload exato uma única vez, inclusive com clique duplo', async () => {
    const usuario = userEvent.setup();
    cenario.adiarPublicacao = true;
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
    const caixaCarla = await screen.findByRole('checkbox', {
      name: /Carla Ponteira/,
    });
    await usuario.click(caixaAna);
    await usuario.click(caixaCarla);

    // A etapa A está open_availability no banco, mas o prazo já passou:
    // o estado efetivo aguardando lista oferece publicar (job atrasado).
    expect(
      (await screen.findAllByText('Aguardando lista')).length,
    ).toBeGreaterThan(0);
    const dialogo = await abrirConfirmacao(usuario, 2);
    expect(within(dialogo).getByText('2 convocados selecionados')).toBeInTheDocument();
    expect(within(dialogo).getByText('Ana Atual')).toBeInTheDocument();
    expect(within(dialogo).getByText('Carla Ponteira')).toBeInTheDocument();

    const confirmar = within(dialogo).getByRole('button', {
      name: /Publicar convocação/,
    });
    await usuario.click(confirmar);
    await waitFor(() => expect(cenario.publicacoes).toHaveLength(1));
    // Clique duplo sobre o envio em andamento não cria segundo POST.
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);
    expect(cenario.publicacoes).toHaveLength(1);

    act(() => {
      cenario.resolverPublicacao?.();
    });

    expect((await screen.findAllByText('Lista publicada')).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(cenario.publicacoes).toEqual([
      {
        etapaId: ETAPA_A.id,
        corpo: {
          revisao: 2,
          convocados: [
            { atleta_id: ANA, grupo: 'setter' },
            { atleta_id: CARLA, grupo: 'outside_hitter' },
          ],
        },
      },
    ]);
    // Sucesso esconde a seleção e a releitura não reabre a etapa.
    expect(
      screen.queryByRole('checkbox', { name: /Ana Atual/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Selecione os convocados')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Publicar \(/ }),
    ).not.toBeInTheDocument();
    await descarregar();
    await descarregar();
    expect(
      (await screen.findAllByText('Lista publicada')).length,
    ).toBeGreaterThan(0);
    expect(cenario.publicacoes).toHaveLength(1);
  });

  it('confirma a lista vazia sem cota mínima e publica convocados vazios', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('checkbox', { name: /Ana Atual/ });
    const dialogo = await abrirConfirmacao(usuario, 0);
    expect(
      within(dialogo).getByText('Nenhum convocado selecionado'),
    ).toBeInTheDocument();
    expect(
      within(dialogo).getByText(/publicada vazia/),
    ).toBeInTheDocument();

    await usuario.click(
      within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
    );

    expect((await screen.findAllByText('Lista publicada')).length).toBeGreaterThan(0);
    expect(cenario.publicacoes).toEqual([
      { etapaId: ETAPA_A.id, corpo: { revisao: 2, convocados: [] } },
    ]);
    expect(screen.queryByText('Selecione os convocados')).not.toBeInTheDocument();
  });

  it('prepara a seleção com a disponibilidade aberta, sem oferecer publicar', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('checkbox', { name: /Ana Atual/ });
    await usuario.click(
      screen.getByRole('button', { name: /Etapa Aberta · Quartas/ }),
    );
    const caixaFabia = await screen.findByRole('checkbox', {
      name: /Fabia Aberta/,
    });
    await usuario.click(caixaFabia);
    expect(caixaFabia).toBeChecked();
    expect(screen.getByText(/Disponibilidade aberta até/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Publicar \(/ }),
    ).not.toBeInTheDocument();
    expect(cenario.publicacoes).toHaveLength(0);
  });

  it('não oferece publicar enquanto a montagem está em erro e volta após leitura válida', async () => {
    const usuario = userEvent.setup();
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
    await usuario.click(caixaAna);
    expect(
      screen.getByRole('button', { name: /Publicar \(1\)/ }),
    ).toBeInTheDocument();

    cenario.falharMontagemDeA = true;
    revalidar();
    expect(
      await screen.findByText(
        'Não foi possível carregar os candidatos desta etapa.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Publicar \(/ }),
    ).not.toBeInTheDocument();

    cenario.falharMontagemDeA = false;
    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(
      await screen.findByRole('button', { name: /Publicar \(1\)/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: /Ana Atual/ }),
    ).toBeChecked();
  });
});

describe('B05 · publicação com retorno acionável', () => {
  it('no conflito, atualiza a montagem e exige nova confirmação sem repetir sozinho', async () => {
    const usuario = userEvent.setup();
    cenario.comportamentoPublicacao = 'conflito';
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
    await usuario.click(caixaAna);
    const dialogo = await abrirConfirmacao(usuario, 1);
    await usuario.click(
      within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
    );

    expect(
      await within(dialogo).findByText(/mudou desde a abertura da confirmação/),
    ).toBeInTheDocument();
    const atualizar = within(dialogo).getByRole('button', {
      name: 'Atualizar montagem',
    });
    expect(
      within(dialogo).queryByRole('button', { name: /Publicar convocação/ }),
    ).not.toBeInTheDocument();
    expect(cenario.publicacoes).toHaveLength(1);

    await usuario.click(atualizar);
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    // Nada foi reenviado sozinho: continua um único POST.
    expect(cenario.publicacoes).toHaveLength(1);
    expect(
      screen.getByRole('checkbox', { name: /Ana Atual/ }),
    ).toBeChecked();

    // A nova tentativa exige abrir e confirmar de novo.
    cenario.comportamentoPublicacao = 'sucesso';
    const dialogoNovo = await abrirConfirmacao(usuario, 1);
    await usuario.click(
      within(dialogoNovo).getByRole('button', { name: /Publicar convocação/ }),
    );
    expect((await screen.findAllByText('Lista publicada')).length).toBeGreaterThan(0);
    expect(cenario.publicacoes).toHaveLength(2);
    expect(cenario.publicacoes[1]).toEqual({
      etapaId: ETAPA_A.id,
      corpo: {
        revisao: 2,
        convocados: [{ atleta_id: ANA, grupo: 'setter' }],
      },
    });
  });

  it('na recusa por estado da API, mostra atualizar a montagem sem novo envio automático', async () => {
    const usuario = userEvent.setup();
    cenario.comportamentoPublicacao = 'alteracao';
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
    await usuario.click(caixaAna);
    const dialogo = await abrirConfirmacao(usuario, 1);
    await usuario.click(
      within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
    );

    expect(
      await within(dialogo).findByText(/não está aguardando a lista/),
    ).toBeInTheDocument();
    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Atualizar montagem' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(cenario.publicacoes).toHaveLength(1);
  });

  it('na elegibilidade alterada recusada pela API, mostra atualizar a montagem', async () => {
    const usuario = userEvent.setup();
    cenario.comportamentoPublicacao = 'elegibilidade';
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
    await usuario.click(caixaAna);
    const dialogo = await abrirConfirmacao(usuario, 1);
    await usuario.click(
      within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
    );

    expect(
      await within(dialogo).findByText(
        /elegibilidade dos convocados ou as vagas mudaram/,
      ),
    ).toBeInTheDocument();
    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Atualizar montagem' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(cenario.publicacoes).toHaveLength(1);
  });

  it('se os convocados mudam com a confirmação aberta, não envia a seleção antiga', async () => {
    const usuario = userEvent.setup();
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
    await usuario.click(caixaAna);
    const dialogo = await abrirConfirmacao(usuario, 1);
    expect(
      within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
    ).toBeInTheDocument();

    cenario.semAnaMontagemDeA = true;
    revalidar();

    expect(
      await within(dialogo).findByText(/mudaram desde a abertura da confirmação/),
    ).toBeInTheDocument();
    expect(
      within(dialogo).getByRole('button', { name: 'Atualizar montagem' }),
    ).toBeInTheDocument();
    expect(
      within(dialogo).queryByRole('button', { name: /Publicar convocação/ }),
    ).not.toBeInTheDocument();
    expect(cenario.publicacoes).toHaveLength(0);

    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Atualizar montagem' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('checkbox', { name: /Ana Atual/ }),
      ).not.toBeInTheDocument(),
    );
    const caixaCarla = await screen.findByRole('checkbox', {
      name: /Carla Ponteira/,
    });
    expect(caixaCarla).not.toBeChecked();
    await usuario.click(caixaCarla);
    const dialogoNovo = await abrirConfirmacao(usuario, 1);
    expect(within(dialogoNovo).getByText('Carla Ponteira')).toBeInTheDocument();
    expect(within(dialogoNovo).queryByText('Ana Atual')).not.toBeInTheDocument();

    await usuario.click(
      within(dialogoNovo).getByRole('button', { name: /Publicar convocação/ }),
    );
    expect((await screen.findAllByText('Lista publicada')).length).toBeGreaterThan(0);
    expect(cenario.publicacoes).toEqual([
      {
        etapaId: ETAPA_A.id,
        corpo: {
          revisao: 2,
          convocados: [{ atleta_id: CARLA, grupo: 'outside_hitter' }],
        },
      },
    ]);
  });
});

describe('B05 · publicação com resultado incerto e sessão', () => {
  it.each([
    { comportamento: 'interno' as const },
    { comportamento: 'rede' as const },
  ])(
    'oferece consultar o estado atual no resultado incerto ($comportamento), sem afirmar que não gravou',
    async ({ comportamento }) => {
      const usuario = userEvent.setup();
      cenario.comportamentoPublicacao = comportamento;
      renderizar();

      const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
      await usuario.click(caixaAna);
      const dialogo = await abrirConfirmacao(usuario, 1);
      await usuario.click(
        within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
      );

      expect(
        await within(dialogo).findByText(
          'Não foi possível confirmar a publicação. A lista pode ter sido gravada; consulte o estado atual antes de tentar de novo.',
        ),
      ).toBeInTheDocument();
      expect(cenario.publicacoes).toHaveLength(1);

      await usuario.click(
        within(dialogo).getByRole('button', { name: 'Consultar estado atual' }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(cenario.publicacoes).toHaveLength(1);
      expect(
        screen.getByRole('checkbox', { name: /Ana Atual/ }),
      ).toBeChecked();
    },
  );

  it.each([
    { comportamento: '401' as const, titulo: 'Sua sessão expirou' },
    {
      comportamento: '403-papel' as const,
      titulo: 'Acesso restrito à administração',
    },
  ])(
    'trata a perda de acesso ($comportamento) como em B04',
    async ({ comportamento, titulo }) => {
      const usuario = userEvent.setup();
      cenario.comportamentoPublicacao = comportamento;
      renderizar();

      const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
      await usuario.click(caixaAna);
      const dialogo = await abrirConfirmacao(usuario, 1);
      await usuario.click(
        within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
      );

      expect(await screen.findByText(titulo)).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(cenario.publicacoes).toHaveLength(1);
    },
  );

  it('descarta o sucesso obsoleto após a troca de etapa na volta ao recorte', async () => {
    const usuario = userEvent.setup();
    cenario.adiarPublicacao = true;
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', { name: /Ana Atual/ });
    await usuario.click(caixaAna);
    const dialogo = await abrirConfirmacao(usuario, 1);
    await usuario.click(
      within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
    );
    await waitFor(() => expect(cenario.publicacoes).toHaveLength(1));

    await usuario.click(
      screen.getByRole('button', { name: /Etapa B · Semifinal/ }),
    );
    const caixaDora = await screen.findByRole('checkbox', { name: /Dora B/ });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await usuario.click(caixaDora);
    expect(caixaDora).toBeChecked();

    act(() => {
      cenario.resolverPublicacao?.();
    });
    await descarregar();
    await descarregar();

    // A resposta da etapa A não toca na etapa B nem reabre diálogo.
    expect(caixaDora).toBeChecked();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Ana Atual')).not.toBeInTheDocument();

    await usuario.click(
      screen.getByRole('button', { name: /Etapa A · Final/ }),
    );
    expect((await screen.findAllByText('Lista publicada')).length).toBeGreaterThan(0);
    expect(
      screen.queryByRole('checkbox', { name: /Ana Atual/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Selecione os convocados')).not.toBeInTheDocument();
    expect(cenario.publicacoes).toHaveLength(1);
  });
});

describe('B05 · dispensar a confirmação após a tentativa', () => {
  it.each([
    {
      comportamento: '503-publicada' as const,
      fecharPor: 'voltar' as const,
      publicada: true,
      mensagem:
        'Não foi possível confirmar a publicação. A lista pode ter sido gravada; consulte o estado atual antes de tentar de novo.',
      acaoImediata: 'Consultar estado atual',
    },
    {
      comportamento: '503-publicada' as const,
      fecharPor: 'escape' as const,
      publicada: true,
      mensagem:
        'Não foi possível confirmar a publicação. A lista pode ter sido gravada; consulte o estado atual antes de tentar de novo.',
      acaoImediata: 'Consultar estado atual',
    },
    {
      comportamento: 'conflito' as const,
      fecharPor: 'backdrop' as const,
      publicada: false,
      mensagem: /mudou desde a abertura da confirmação/,
      acaoImediata: 'Atualizar montagem',
    },
  ])(
    'após $comportamento, fechar por $fecharPor relê etapa e montagem antes de reabrir o CTA',
    async ({
      comportamento,
      fecharPor,
      publicada,
      mensagem,
      acaoImediata,
    }) => {
      const usuario = userEvent.setup();
      cenario.comportamentoPublicacao = comportamento;
      renderizar();

      const caixaAna = await screen.findByRole('checkbox', {
        name: /Ana Atual/,
      });
      await usuario.click(caixaAna);
      const dialogo = await abrirConfirmacao(usuario, 1);
      await usuario.click(
        within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
      );

      expect(
        await within(dialogo).findByText(mensagem),
      ).toBeInTheDocument();
      expect(
        within(dialogo).getByRole('button', { name: acaoImediata }),
      ).toBeInTheDocument();
      expect(cenario.publicacoes).toHaveLength(1);

      // A releitura disparada ao dispensar fica represada: o CTA sobre o
      // retrato anterior ao POST não pode reabrir nem repetir o envio.
      cenario.segurarProximaLista = true;
      if (fecharPor === 'voltar') {
        await usuario.click(
          within(dialogo).getByRole('button', { name: 'Voltar' }),
        );
      } else if (fecharPor === 'escape') {
        await usuario.keyboard('{Escape}');
      } else {
        const backdrop =
          document.querySelector<HTMLElement>('.siena-sheet-scrim');
        if (backdrop === null) {
          throw new Error('backdrop da confirmação não encontrado');
        }
        fireEvent.click(backdrop);
      }
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );

      expect(
        screen.getByRole('button', {
          name: 'Publicar (1)',
        }),
      ).toBeDisabled();
      await descarregar();
      expect(cenario.publicacoes).toHaveLength(1);
      expect(
        screen.getByRole('button', {
          name: 'Publicar (1)',
        }),
      ).toBeDisabled();

      act(() => {
        cenario.resolverLista?.();
      });

      if (publicada) {
        // A releitura revela a gravação do 503: publicada, a etapa sai da
        // seleção e o CTA some em vez de reabrir.
        expect(
          (await screen.findAllByText('Lista publicada')).length,
        ).toBeGreaterThan(0);
        await waitFor(() =>
          expect(
            screen.queryByRole('button', {
              name: 'Publicar (1)',
            }),
          ).not.toBeInTheDocument(),
        );
        expect(
          screen.queryByText('Selecione os convocados'),
        ).not.toBeInTheDocument();
      } else {
        // Ainda elegível na leitura válida, o CTA reabre com a seleção —
        // sem nenhum POST automático entre a dispensa e a releitura.
        const ctaDepois = await screen.findByRole('button', {
          name: 'Publicar (1)',
        });
        await waitFor(() => expect(ctaDepois).not.toBeDisabled());
        expect(
          screen.getByRole('checkbox', { name: /Ana Atual/ }),
        ).toBeChecked();
      }
      expect(cenario.publicacoes).toHaveLength(1);
    },
  );

  it('mantém o CTA bloqueado enquanto a releitura da lista persistir em erro', async () => {
    const usuario = userEvent.setup();
    cenario.comportamentoPublicacao = 'conflito';
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', {
      name: /Ana Atual/,
    });
    await usuario.click(caixaAna);
    const dialogo = await abrirConfirmacao(usuario, 1);
    await usuario.click(
      within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
    );
    expect(
      await within(dialogo).findByText(/mudou desde a abertura da confirmação/),
    ).toBeInTheDocument();

    cenario.falharLista = true;
    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Voltar' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );

    expect(
      await screen.findByText(
        'Não foi possível carregar as etapas desta categoria.',
      ),
    ).toBeInTheDocument();
    const ctaEmErro = screen.getByRole('button', {
      name: 'Publicar (1)',
    });
    expect(ctaEmErro).toBeDisabled();
    expect(cenario.publicacoes).toHaveLength(1);

    cenario.falharLista = false;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );
    await waitFor(() => expect(ctaEmErro).not.toBeDisabled());
    expect(
      screen.getByRole('checkbox', { name: /Ana Atual/ }),
    ).toBeChecked();
    expect(cenario.publicacoes).toHaveLength(1);
  });

  it('diferencia a falha da revalidação com a confirmação aberta e oferece atualizar', async () => {
    const usuario = userEvent.setup();
    renderizar();

    const caixaAna = await screen.findByRole('checkbox', {
      name: /Ana Atual/,
    });
    await usuario.click(caixaAna);
    const dialogo = await abrirConfirmacao(usuario, 1);
    expect(
      within(dialogo).getByRole('button', { name: /Publicar convocação/ }),
    ).toBeInTheDocument();

    cenario.falharMontagemDeA = true;
    revalidar();

    expect(
      await within(dialogo).findByText(
        'Não foi possível reler a etapa e os convocados. Atualize a montagem para conferir a seleção atual antes de publicar.',
      ),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(dialogo).queryByText(
          'Atualizando os convocados… aguarde a leitura atual para publicar.',
        ),
      ).not.toBeInTheDocument(),
    );
    expect(
      within(dialogo).getByRole('button', { name: 'Atualizar montagem' }),
    ).toBeInTheDocument();
    expect(
      within(dialogo).queryByRole('button', {
        name: /Publicar convocação/,
      }),
    ).not.toBeInTheDocument();
    expect(cenario.publicacoes).toHaveLength(0);

    // O atualizar oferecido relê de verdade: sem leitura válida assentada,
    // o CTA não volta por trás da confirmação dispensada.
    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Atualizar montagem' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(
      await screen.findByText(
        'Não foi possível carregar os candidatos desta etapa.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Publicar (1)',
      }),
    ).not.toBeInTheDocument();
    expect(cenario.publicacoes).toHaveLength(0);

    cenario.falharMontagemDeA = false;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );
    const ctaDepois = await screen.findByRole('button', {
      name: 'Publicar (1)',
    });
    await waitFor(() => expect(ctaDepois).not.toBeDisabled());
    expect(
      screen.getByRole('checkbox', { name: /Ana Atual/ }),
    ).toBeChecked();
    expect(cenario.publicacoes).toHaveLength(0);
  });
});
