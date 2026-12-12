import {
  act,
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
// guardado sem voltar sozinho quando a disponibilidade retorna.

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

type Cenario = {
  etapas: Record<string, EtapaBruta[]>;
  adiarPrimeiroDeA: boolean;
  resolverAntigo: (() => void) | null;
  chamadasDeCandidatos: Record<string, number>;
  falharMontagemDeA: boolean;
  semAnaMontagemDeA: boolean;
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
      fem_base: [ETAPA_A, ETAPA_B],
      masc_comp: [ETAPA_C],
      masc_base: [],
      fem_comp: [],
    },
    adiarPrimeiroDeA: false,
    resolverAntigo: null,
    chamadasDeCandidatos: {},
    falharMontagemDeA: false,
    semAnaMontagemDeA: false,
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
    cenario.semAnaMontagemDeA = false;
    revalidar();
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
