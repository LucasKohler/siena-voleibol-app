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
import PaginaAdminEtapas from '../app/admin/etapas/page';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import {
  converterCivilParaInstante,
  dataCivilDe,
  horaCivilDe,
} from '../components/admin/etapas/formato';
import { horaIsoParaHoraBR, isoParaDataBR } from '../lib/formato-data-hora';

// Regressões do formulário de B04: revisão capturada na abertura (conflito
// 409 sem regravação sozinho), conversão civil de São Paulo independente do
// fuso do navegador com preservação dos instantes não editados no PATCH,
// criação com a lista vazia, cancelamento confirmado com registro preservado
// e descarte da resposta quando a categoria muda durante a mutação. Também:
// dois envios síncronos no mesmo tick fazem um único POST; a criação em
// categoria cuja releitura falha ou está pendente aparece selecionada na
// sua lista sem itens da categoria anterior; e fechar edição, criação ou
// confirmação de cancelamento após conflito ou resultado incerto — pelo
// caminho compartilhado de fechar (botão, Escape ou backdrop) — relê na
// hora sem reenviar a mutação, preservando a saída normal sem pendência.

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/admin/etapas',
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

type Chamada = { url: string; init?: RequestInit };

type Cenario = {
  etapas: Record<string, EtapaBruta[]>;
  detalhes: Record<string, EtapaBruta>;
  chamadas: Chamada[];
  corpoDoPost: Record<string, unknown> | null;
  corpoDoPatch: { id: string; corpo: Record<string, unknown> } | null;
  corpoDoCancelamento: { id: string; corpo: Record<string, unknown> } | null;
  responderCriacao: ((corpo: Record<string, unknown>) => Response) | null;
  responderEdicao:
    | ((
        id: string,
        corpo: Record<string, unknown>,
      ) => Response | Promise<Response>)
    | null;
  responderCancelamento:
    | ((id: string, corpo: Record<string, unknown>) => Response)
    | null;
  criacoesAdiadas: Map<string, () => void>;
  listasComFalha: Set<string>;
  listasAdiadas: Map<string, () => void>;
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

// Instante de São Paulo do civil informado (UTC-3), para montar as fixtures
// relativas ao relógio do teste sem fixar datas que envelheceriam.
function instanteCivil(data: string, horaComSegundos: string): string {
  return new Date(`${data}T${horaComSegundos}-03:00`).toISOString();
}

const VAGAS_A = {
  setter: 2,
  outside_hitter: 3,
  middle_blocker: 2,
  opposite: 1,
  libero: 1,
  unassigned: 0,
};

const ETAPA_A: EtapaBruta = {
  id: '00000000-0000-4000-8000-000000000101',
  categoria: 'fem_base',
  liga: 'Liga Gaúcha 2026',
  titulo: 'Etapa 3 · Final',
  inicio: instanteCivil(dataCivilDaqui(10), '19:30:45'),
  local: 'Ginásio La Salle · Canoas',
  prazo_disponibilidade: instanteCivil(dataCivilDaqui(7), '12:00:30'),
  previsao_publicacao: instanteCivil(dataCivilDaqui(8), '08:00:15'),
  estado: 'open_availability',
  revisao: 3,
  vagas: { ...VAGAS_A },
};

const ETAPA_B: EtapaBruta = {
  ...ETAPA_A,
  id: '00000000-0000-4000-8000-000000000102',
  titulo: 'Etapa 4 · Semifinal',
  inicio: instanteCivil(dataCivilDaqui(12), '09:00:00'),
  prazo_disponibilidade: instanteCivil(dataCivilDaqui(-1), '08:00:00'),
  previsao_publicacao: instanteCivil(dataCivilDaqui(2), '08:00:00'),
  revisao: 1,
};

const ETAPA_PUBLICADA: EtapaBruta = {
  ...ETAPA_A,
  id: '00000000-0000-4000-8000-000000000103',
  titulo: 'Etapa 2 · Rodada',
  inicio: instanteCivil(dataCivilDaqui(20), '16:00:00'),
  prazo_disponibilidade: instanteCivil(dataCivilDaqui(-2), '08:00:00'),
  previsao_publicacao: instanteCivil(dataCivilDaqui(-1), '08:00:00'),
  estado: 'published',
  revisao: 5,
};

const ETAPA_MASC: EtapaBruta = {
  ...ETAPA_A,
  id: '00000000-0000-4000-8000-000000000104',
  categoria: 'masc_comp',
  titulo: 'Etapa masculina',
  revisao: 1,
};

const ID_DA_CRIADA = '00000000-0000-4000-8000-000000000109';

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function criarCenario(): Cenario {
  return {
    etapas: {
      fem_base: [ETAPA_PUBLICADA, ETAPA_A, ETAPA_B],
      masc_comp: [ETAPA_MASC],
      masc_base: [],
      fem_comp: [],
    },
    detalhes: {
      [ETAPA_A.id]: ETAPA_A,
      [ETAPA_B.id]: ETAPA_B,
      [ETAPA_PUBLICADA.id]: ETAPA_PUBLICADA,
      [ETAPA_MASC.id]: ETAPA_MASC,
    },
    chamadas: [],
    corpoDoPost: null,
    corpoDoPatch: null,
    corpoDoCancelamento: null,
    responderCriacao: null,
    responderEdicao: null,
    responderCancelamento: null,
    criacoesAdiadas: new Map(),
    listasComFalha: new Set(),
    listasAdiadas: new Map(),
  };
}

let cenario: Cenario;

function sincronizar(etapa: EtapaBruta) {
  const lista = cenario.etapas[etapa.categoria] ?? [];
  cenario.etapas[etapa.categoria] = lista.some((item) => item.id === etapa.id)
    ? lista.map((item) => (item.id === etapa.id ? etapa : item))
    : [...lista, etapa];
  cenario.detalhes[etapa.id] = etapa;
}

function instalarFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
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
        if (cenario.listasAdiadas.has(categoria)) {
          await new Promise<void>((resolver) => {
            cenario.listasAdiadas.set(categoria, resolver);
          });
          cenario.listasAdiadas.delete(categoria);
        }
        if (cenario.listasComFalha.has(categoria)) {
          return resposta(
            { error: { code: 'internal', message: 'falha ao listar etapas' } },
            500,
          );
        }
        const etapas = [...(cenario.etapas[categoria] ?? [])].sort((a, b) => {
          const porInicio = Date.parse(a.inicio) - Date.parse(b.inicio);
          return porInicio !== 0 ? porInicio : a.id.localeCompare(b.id);
        });
        return resposta({ etapas });
      }

      if (url.pathname === '/api/admin/etapas' && metodo === 'POST') {
        const corpo = JSON.parse(
          String(init?.body ?? '{}'),
        ) as Record<string, unknown>;
        cenario.corpoDoPost = corpo;
        const criar = (): EtapaBruta => ({
          id: ID_DA_CRIADA,
          categoria: String(corpo.categoria),
          liga: String(corpo.liga),
          titulo: String(corpo.titulo),
          inicio: String(corpo.inicio),
          local: String(corpo.local),
          prazo_disponibilidade: String(corpo.prazo_disponibilidade),
          previsao_publicacao: String(corpo.previsao_publicacao),
          estado: 'open_availability',
          revisao: 1,
          vagas: corpo.vagas as EtapaBruta['vagas'],
        });
        if (cenario.criacoesAdiadas.has(String(corpo.categoria))) {
          return await new Promise<Response>((resolver) => {
            cenario.criacoesAdiadas.set(String(corpo.categoria), () => {
              const criada = criar();
              sincronizar(criada);
              resolver(resposta(criada, 201));
            });
          });
        }
        if (cenario.responderCriacao !== null) {
          return cenario.responderCriacao(corpo);
        }
        const criada = criar();
        sincronizar(criada);
        return resposta(criada, 201);
      }

      const cancelamento = /^\/api\/admin\/etapas\/([^/]+)\/cancelamento$/.exec(
        url.pathname,
      );
      if (cancelamento !== null && metodo === 'POST') {
        const id = decodeURIComponent(cancelamento[1] ?? '');
        const corpo = JSON.parse(
          String(init?.body ?? '{}'),
        ) as Record<string, unknown>;
        cenario.corpoDoCancelamento = { id, corpo };
        if (cenario.responderCancelamento !== null) {
          return cenario.responderCancelamento(id, corpo);
        }
        const atual = cenario.detalhes[id];
        if (atual === undefined) {
          return resposta(
            { error: { code: 'not_found', message: 'etapa não encontrada' } },
            404,
          );
        }
        const cancelada: EtapaBruta = {
          ...atual,
          estado: 'cancelled',
          revisao: atual.revisao + 1,
        };
        sincronizar(cancelada);
        return resposta(cancelada);
      }

      const detalhe = /^\/api\/admin\/etapas\/([^/]+)$/.exec(url.pathname);
      if (detalhe !== null) {
        const id = decodeURIComponent(detalhe[1] ?? '');
        if (metodo === 'GET') {
          const etapa = cenario.detalhes[id];
          if (etapa === undefined) {
            return resposta(
              { error: { code: 'not_found', message: 'etapa não encontrada' } },
              404,
            );
          }
          return resposta(etapa);
        }
        if (metodo === 'PATCH') {
          const corpo = JSON.parse(
            String(init?.body ?? '{}'),
          ) as Record<string, unknown>;
          cenario.corpoDoPatch = { id, corpo };
          if (cenario.responderEdicao !== null) {
            return cenario.responderEdicao(id, corpo);
          }
          const atual = cenario.detalhes[id];
          if (atual === undefined) {
            return resposta(
              { error: { code: 'not_found', message: 'etapa não encontrada' } },
              404,
            );
          }
          const atualizada: EtapaBruta = {
            ...atual,
            liga: String(corpo.liga),
            titulo: String(corpo.titulo),
            inicio: String(corpo.inicio),
            local: String(corpo.local),
            prazo_disponibilidade: String(corpo.prazo_disponibilidade),
            previsao_publicacao: String(corpo.previsao_publicacao),
            revisao: Number(corpo.revisao) + 1,
            vagas: corpo.vagas as EtapaBruta['vagas'],
          };
          sincronizar(atualizada);
          return resposta(atualizada);
        }
      }

      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }

      throw new Error(
        `chamada inesperada nas etapas: ${metodo} ${url.pathname}`,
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
  cenario = criarCenario();
  instalarFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizar() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <PaginaAdminEtapas />
    </ProvedorDoAdmin>,
  );
}

function definirCategoria(categoria: string) {
  window.localStorage.setItem(chaveDaCategoriaDoAdmin('admin-a'), categoria);
}

function chamadasDeMetodo(metodo: string, trecho: string) {
  return cenario.chamadas.filter((chamada) => {
    const url = new URL(chamada.url, 'http://localhost:3000');
    return (
      (chamada.init?.method ?? 'GET').toUpperCase() === metodo &&
      url.pathname.includes(trecho)
    );
  });
}

function chamadasDaLista(categoria: string) {
  return cenario.chamadas.filter((chamada) => {
    const url = new URL(chamada.url, 'http://localhost:3000');
    return (
      (chamada.init?.method ?? 'GET').toUpperCase() === 'GET' &&
      url.pathname === '/api/admin/etapas' &&
      url.searchParams.get('categoria') === categoria
    );
  });
}

async function descarregarPromessas(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function abrirLancamento(): Promise<HTMLElement> {
  const usuario = userEvent.setup();
  await screen.findByRole('button', { name: 'Lançar etapa' });
  await usuario.click(screen.getByRole('button', { name: 'Lançar etapa' }));
  return screen.findByRole('dialog', { name: 'Lançar etapa' });
}

async function abrirEdicao(): Promise<HTMLElement> {
  const usuario = userEvent.setup();
  await usuario.click(screen.getByRole('button', { name: 'Editar etapa' }));
  return screen.findByRole('dialog', { name: 'Editar etapa' });
}

function preencherGrupo(
  formulario: HTMLElement,
  titulo: string,
  data: string,
  hora: string,
) {
  const grupo = within(formulario).getByRole('group', { name: titulo });
  fireEvent.change(within(grupo).getByLabelText('Data'), {
    target: { value: isoParaDataBR(data) },
  });
  fireEvent.change(within(grupo).getByLabelText('Hora'), {
    target: { value: horaIsoParaHoraBR(hora) },
  });
}

async function preencherLancamento(
  formulario: HTMLElement,
  usuario: ReturnType<typeof userEvent.setup>,
  tituloEtapa: string,
) {
  await usuario.type(
    within(formulario).getByLabelText('Liga'),
    'Liga Gaúcha 2026',
  );
  await usuario.type(
    within(formulario).getByLabelText('Título'),
    tituloEtapa,
  );
  preencherGrupo(formulario, 'Data e hora', '2027-03-20', '19:30');
  await usuario.type(
    within(formulario).getByLabelText('Local'),
    'Ginásio La Salle · Canoas',
  );
  preencherGrupo(
    formulario,
    'Prazo da disponibilidade',
    '2027-03-10',
    '12:00',
  );
  preencherGrupo(
    formulario,
    'Previsão de publicação',
    '2027-03-15',
    '08:00',
  );
  const vagas: Record<string, string> = {
    Levantadores: '2',
    Ponteiros: '3',
    Centrais: '2',
    Opostos: '1',
    Líberos: '1',
    'Sem posição': '0',
  };
  for (const [rotulo, valor] of Object.entries(vagas)) {
    fireEvent.change(within(formulario).getByLabelText(rotulo), {
      target: { value: valor },
    });
  }
}

describe('B04 · conversão civil de São Paulo', () => {
  it('converte o civil para o instante UTC e volta ao mesmo civil', () => {
    expect(converterCivilParaInstante('2026-11-22', '08:00')).toBe(
      '2026-11-22T11:00:00.000Z',
    );
    expect(converterCivilParaInstante('2026-01-01', '00:30')).toBe(
      '2026-01-01T03:30:00.000Z',
    );
    expect(converterCivilParaInstante('2026-02-30', '08:00')).toBeNull();
    expect(converterCivilParaInstante('2026-11-22', '24:00')).toBeNull();
    expect(dataCivilDe('2026-11-22T11:00:00.000Z')).toBe('2026-11-22');
    expect(horaCivilDe('2026-11-22T11:00:00.000Z')).toBe('08:00');
  });
});

describe('B04 · formulário de etapa', () => {
  it('lança a primeira etapa com a lista vazia, sem revisão no POST', async () => {
    definirCategoria('fem_comp');
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByText('Nenhuma etapa cadastrada nesta categoria.');
    const formulario = await abrirLancamento();
    await preencherLancamento(formulario, usuario, 'Etapa 4 · Semifinal');

    await usuario.click(
      within(formulario).getByRole('button', {
        name: 'Lançar e abrir disponibilidade',
      }),
    );

    await waitFor(() => expect(cenario.corpoDoPost).not.toBeNull());
    expect(cenario.corpoDoPost).toMatchObject({
      categoria: 'fem_comp',
      liga: 'Liga Gaúcha 2026',
      titulo: 'Etapa 4 · Semifinal',
      inicio: '2027-03-20T22:30:00.000Z',
      local: 'Ginásio La Salle · Canoas',
      prazo_disponibilidade: '2027-03-10T15:00:00.000Z',
      previsao_publicacao: '2027-03-15T11:00:00.000Z',
      vagas: { ...VAGAS_A },
    });
    expect(cenario.corpoDoPost).not.toHaveProperty('revisao');

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(
      await screen.findByRole('heading', { name: 'Etapa 4 · Semifinal' }),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1);
  });

  it('na edição preserva os instantes não editados e envia a revisão capturada', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    const formulario = await abrirEdicao();

    const grupoInicio = within(formulario).getByRole('group', {
      name: 'Data e hora',
    });
    expect(
      (within(grupoInicio).getByLabelText('Data') as HTMLInputElement).value,
    ).toBe(isoParaDataBR(dataCivilDe(ETAPA_A.inicio) ?? ''));
    expect(
      (within(grupoInicio).getByLabelText('Hora') as HTMLInputElement).value,
    ).toBe(horaIsoParaHoraBR(horaCivilDe(ETAPA_A.inicio) ?? ''));

    const campoLocal = within(formulario).getByLabelText('Local');
    await usuario.clear(campoLocal);
    await usuario.type(campoLocal, 'Ginásio Siena · Quadra 2');
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );

    await waitFor(() => expect(cenario.corpoDoPatch).not.toBeNull());
    expect(cenario.corpoDoPatch?.id).toBe(ETAPA_A.id);
    expect(cenario.corpoDoPatch?.corpo).toMatchObject({
      categoria: 'fem_base',
      liga: ETAPA_A.liga,
      titulo: ETAPA_A.titulo,
      inicio: ETAPA_A.inicio,
      local: 'Ginásio Siena · Quadra 2',
      prazo_disponibilidade: ETAPA_A.prazo_disponibilidade,
      previsao_publicacao: ETAPA_A.previsao_publicacao,
      vagas: { ...VAGAS_A },
      revisao: ETAPA_A.revisao,
    });

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(
      (await screen.findAllByText('Ginásio Siena · Quadra 2')).length,
    ).toBeGreaterThan(0);
    expect(chamadasDeMetodo('PATCH', '/api/admin/etapas/')).toHaveLength(1);
  });

  it('em conflito de revisão na edição pede a atualização e não regrava sozinho', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    const formulario = await abrirEdicao();

    const campoLocal = within(formulario).getByLabelText('Local');
    await usuario.clear(campoLocal);
    await usuario.type(campoLocal, 'Ginásio Siena · Quadra 3');

    cenario.responderEdicao = () =>
      resposta(
        {
          error: {
            code: 'conflict',
            message: 'a etapa foi alterada por outra operação',
          },
        },
        409,
      );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(
      await within(formulario).findByText(
        'A etapa mudou desde a abertura. Atualize a etapa para ver a revisão atual antes de editar de novo.',
      ),
    ).toBeInTheDocument();
    expect(
      (within(formulario).getByLabelText('Local') as HTMLInputElement).value,
    ).toBe('Ginásio Siena · Quadra 3');
    expect(chamadasDeMetodo('PATCH', '/api/admin/etapas/')).toHaveLength(1);

    sincronizar({
      ...ETAPA_A,
      local: 'Ginásio Siena · Outra edição',
      revisao: ETAPA_A.revisao + 1,
    });
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Atualizar etapa' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(chamadasDeMetodo('PATCH', '/api/admin/etapas/')).toHaveLength(1);
    expect(
      (await screen.findAllByText('Ginásio Siena · Outra edição')).length,
    ).toBeGreaterThan(0);

    const reaberto = await abrirEdicao();
    expect(
      (within(reaberto).getByLabelText('Local') as HTMLInputElement).value,
    ).toBe('Ginásio Siena · Outra edição');
  });

  it('cancela só após a confirmação explícita e mantém o registro cancelado', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    await usuario.click(
      screen.getByRole('button', { name: 'Cancelar etapa' }),
    );
    const confirmacao = await screen.findByRole('dialog', {
      name: 'Cancelar etapa',
    });
    expect(
      within(confirmacao).getByText(/Cancelar a etapa/),
    ).toBeInTheDocument();
    expect(cenario.corpoDoCancelamento).toBeNull();
    expect(chamadasDeMetodo('POST', '/cancelamento')).toHaveLength(0);

    await usuario.click(
      within(confirmacao).getByRole('button', { name: 'Cancelar etapa' }),
    );

    await waitFor(() => expect(cenario.corpoDoCancelamento).not.toBeNull());
    expect(cenario.corpoDoCancelamento?.id).toBe(ETAPA_A.id);
    expect(cenario.corpoDoCancelamento?.corpo).toEqual({
      revisao: ETAPA_A.revisao,
    });

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(
      (await screen.findAllByText('Cancelada')).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole('button', { name: 'Editar etapa' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Cancelar etapa' }),
    ).not.toBeInTheDocument();
    const lista = screen.getByRole('group', {
      name: 'Etapas da categoria',
    });
    expect(within(lista).getAllByRole('button')).toHaveLength(3);
    expect(chamadasDeMetodo('POST', '/cancelamento')).toHaveLength(1);
  });

  it('em conflito no cancelamento pede a atualização sem repetir a mutação', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    cenario.responderCancelamento = () =>
      resposta(
        {
          error: {
            code: 'conflict',
            message: 'a etapa foi alterada por outra operação',
          },
        },
        409,
      );
    await usuario.click(
      screen.getByRole('button', { name: 'Cancelar etapa' }),
    );
    const confirmacao = await screen.findByRole('dialog', {
      name: 'Cancelar etapa',
    });
    await usuario.click(
      within(confirmacao).getByRole('button', { name: 'Cancelar etapa' }),
    );

    expect(
      await within(confirmacao).findByText(
        'A etapa mudou desde a abertura da confirmação. Atualize a etapa para ver a revisão atual antes de cancelar de novo.',
      ),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST', '/cancelamento')).toHaveLength(1);

    await usuario.click(
      within(confirmacao).getByRole('button', { name: 'Atualizar etapa' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(chamadasDeMetodo('POST', '/cancelamento')).toHaveLength(1);
  });

  it('trava vagas e prazo fora da disponibilidade aberta e previsão após publicar', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    await usuario.click(
      screen.getByRole('button', { name: new RegExp(ETAPA_PUBLICADA.titulo) }),
    );
    await screen.findByRole('heading', { name: ETAPA_PUBLICADA.titulo });
    const formularioPublicada = await abrirEdicao();

    const grupoPrazo = within(formularioPublicada).getByRole('group', {
      name: 'Prazo da disponibilidade',
    });
    expect(within(grupoPrazo).getByLabelText('Data')).toBeDisabled();
    const grupoPrevisao = within(formularioPublicada).getByRole('group', {
      name: 'Previsão de publicação',
    });
    expect(within(grupoPrevisao).getByLabelText('Data')).toBeDisabled();
    expect(
      within(formularioPublicada).getByLabelText('Levantadores'),
    ).toBeDisabled();
    expect(
      within(formularioPublicada).getByLabelText('Local'),
    ).not.toBeDisabled();
    expect(
      within(formularioPublicada).getByText(
        'A previsão só pode mudar antes da publicação.',
      ),
    ).toBeInTheDocument();
    await usuario.click(
      within(formularioPublicada).getByRole('button', { name: 'Cancelar' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );

    await usuario.click(
      screen.getByRole('button', { name: new RegExp(ETAPA_B.titulo) }),
    );
    await screen.findByRole('heading', { name: ETAPA_B.titulo });
    const formularioAguardando = await abrirEdicao();
    const grupoPrazoAguardando = within(formularioAguardando).getByRole(
      'group',
      { name: 'Prazo da disponibilidade' },
    );
    expect(within(grupoPrazoAguardando).getByLabelText('Data')).toBeDisabled();
    expect(
      within(formularioAguardando).getByLabelText('Levantadores'),
    ).toBeDisabled();
    const grupoPrevisaoAguardando = within(formularioAguardando).getByRole(
      'group',
      { name: 'Previsão de publicação' },
    );
    expect(
      within(grupoPrevisaoAguardando).getByLabelText('Data'),
    ).not.toBeDisabled();
  });

  it('recusa prazo fora da ordem e vaga negativa antes de qualquer envio', async () => {
    definirCategoria('fem_comp');
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByText('Nenhuma etapa cadastrada nesta categoria.');
    const formulario = await abrirLancamento();
    await preencherLancamento(formulario, usuario, 'Etapa inválida');
    preencherGrupo(
      formulario,
      'Prazo da disponibilidade',
      '2027-03-15',
      '08:00',
    );
    await usuario.click(
      within(formulario).getByRole('button', {
        name: 'Lançar e abrir disponibilidade',
      }),
    );

    expect(
      await within(formulario).findByText(
        'O prazo da disponibilidade precisa ser anterior à previsão de publicação, e a previsão precisa ser anterior ao início.',
      ),
    ).toBeInTheDocument();
    expect(cenario.corpoDoPost).toBeNull();

    preencherGrupo(
      formulario,
      'Prazo da disponibilidade',
      '2027-03-10',
      '12:00',
    );
    fireEvent.change(within(formulario).getByLabelText('Levantadores'), {
      target: { value: '-1' },
    });
    await usuario.click(
      within(formulario).getByRole('button', {
        name: 'Lançar e abrir disponibilidade',
      }),
    );

    expect(
      await within(formulario).findByText(
        'Informe as seis vagas como números inteiros não negativos.',
      ),
    ).toBeInTheDocument();
    expect(cenario.corpoDoPost).toBeNull();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(0);
  });

  it('descarta a resposta da criação quando a categoria muda durante o envio', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    cenario.criacoesAdiadas.set('fem_base', () => undefined);
    const formulario = await abrirLancamento();
    await preencherLancamento(formulario, usuario, 'Etapa adiada');
    await usuario.click(
      within(formulario).getByRole('button', {
        name: 'Lançar e abrir disponibilidade',
      }),
    );
    await waitFor(() => expect(cenario.corpoDoPost).not.toBeNull());

    const chave = chaveDaCategoriaDoAdmin('admin-a');
    act(() => {
      window.localStorage.setItem(chave, 'masc_comp');
      window.dispatchEvent(
        new StorageEvent('storage', { key: chave, newValue: 'masc_comp' }),
      );
    });

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await screen.findByRole('heading', { name: ETAPA_MASC.titulo });

    const resolver = cenario.criacoesAdiadas.get('fem_base');
    act(() => {
      resolver?.();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.queryByText('Etapa adiada')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: ETAPA_MASC.titulo }),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1);

    await usuario.click(
      screen.getByRole('button', { name: 'Feminino Base' }),
    );
    const itemCriado = await screen.findByRole('button', {
      name: /Etapa adiada/,
    });
    expect(itemCriado).toBeInTheDocument();
  });

  it('resposta antiga não fecha o formulário novo aberto em outra categoria', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    cenario.criacoesAdiadas.set('fem_base', () => undefined);
    const formularioAntigo = await abrirLancamento();
    await preencherLancamento(formularioAntigo, usuario, 'Etapa adiada');
    await usuario.click(
      within(formularioAntigo).getByRole('button', {
        name: 'Lançar e abrir disponibilidade',
      }),
    );
    await waitFor(() => expect(cenario.corpoDoPost).not.toBeNull());

    // A categoria muda com o POST em voo e um formulário novo abre em B.
    const chave = chaveDaCategoriaDoAdmin('admin-a');
    act(() => {
      window.localStorage.setItem(chave, 'masc_comp');
      window.dispatchEvent(
        new StorageEvent('storage', { key: chave, newValue: 'masc_comp' }),
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await screen.findByRole('heading', { name: ETAPA_MASC.titulo });

    const formularioNovo = await abrirLancamento();
    await preencherLancamento(formularioNovo, usuario, 'Etapa nova de B');

    // A resposta do POST antigo chega só agora: ela pode ter gravado no
    // servidor, mas não pode fechar nem alterar o formulário novo.
    const resolverAntigo = cenario.criacoesAdiadas.get('fem_base');
    act(() => {
      resolverAntigo?.();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      screen.getByRole('dialog', { name: 'Lançar etapa' }),
    ).toBeInTheDocument();
    expect(
      (within(formularioNovo).getByLabelText('Título') as HTMLInputElement)
        .value,
    ).toBe('Etapa nova de B');
    expect(screen.queryByText('Etapa adiada')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: ETAPA_MASC.titulo }),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1);

    // Voltar à categoria de origem fecha o rascunho de B e mostra a etapa
    // que o POST antigo gravou lá, sem ela ter aparecido em B.
    act(() => {
      window.localStorage.setItem(chave, 'fem_base');
      window.dispatchEvent(
        new StorageEvent('storage', { key: chave, newValue: 'fem_base' }),
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    expect(
      await screen.findByRole('button', { name: /Etapa adiada/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Etapa nova de B')).not.toBeInTheDocument();
  });

  it('403 tardio de formulário descartado não derruba a ação nova', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    const tardio: { resolver: (() => void) | null } = { resolver: null };
    cenario.responderEdicao = () =>
      new Promise<Response>((resolve) => {
        tardio.resolver = () =>
          resolve(
            resposta(
              {
                error: {
                  code: 'forbidden',
                  message: 'operação não permitida',
                },
              },
              403,
            ),
          );
      });

    const formularioAntigo = await abrirEdicao();
    const campoLocal = within(formularioAntigo).getByLabelText('Local');
    await usuario.clear(campoLocal);
    await usuario.type(campoLocal, 'Ginásio Siena · Quadra tardia');
    await usuario.click(
      within(formularioAntigo).getByRole('button', {
        name: 'Salvar alterações',
      }),
    );
    await waitFor(() => expect(cenario.corpoDoPatch).not.toBeNull());

    const chave = chaveDaCategoriaDoAdmin('admin-a');
    act(() => {
      window.localStorage.setItem(chave, 'masc_comp');
      window.dispatchEvent(
        new StorageEvent('storage', { key: chave, newValue: 'masc_comp' }),
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await screen.findByRole('heading', { name: ETAPA_MASC.titulo });

    const formularioNovo = await abrirLancamento();
    await preencherLancamento(formularioNovo, usuario, 'Ação nova intacta');

    tardio.resolver?.();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      screen.getByRole('dialog', { name: 'Lançar etapa' }),
    ).toBeInTheDocument();
    expect(
      (within(formularioNovo).getByLabelText('Título') as HTMLInputElement)
        .value,
    ).toBe('Ação nova intacta');
    expect(
      screen.queryByRole('heading', {
        name: 'Acesso restrito à administração',
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Sua sessão expirou')).not.toBeInTheDocument();
    expect(chamadasDeMetodo('PATCH', '/api/admin/etapas/')).toHaveLength(1);

    await usuario.click(
      within(formularioNovo).getByRole('button', {
        name: 'Lançar e abrir disponibilidade',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(
      await screen.findByRole('heading', { name: 'Ação nova intacta' }),
    ).toBeInTheDocument();
  });

  it('403 de papel na ação vigente continua levando à tela restrita', async () => {
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    cenario.responderEdicao = () =>
      resposta(
        {
          error: { code: 'forbidden', message: 'operação não permitida' },
        },
        403,
      );
    const formulario = await abrirEdicao();
    const usuario = userEvent.setup();
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(
      await screen.findByRole('heading', {
        name: 'Acesso restrito à administração',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(chamadasDeMetodo('PATCH', '/api/admin/etapas/')).toHaveLength(1);
  });

  it('dois envios síncronos no mesmo tick com a criação pendente fazem um único POST', async () => {
    definirCategoria('fem_comp');
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByText('Nenhuma etapa cadastrada nesta categoria.');
    cenario.criacoesAdiadas.set('fem_comp', () => undefined);
    const formulario = await abrirLancamento();
    await preencherLancamento(formulario, usuario, 'Etapa única');

    const elementoFormulario = formulario.querySelector('form');
    if (elementoFormulario === null) {
      throw new Error('formulário de lançamento não encontrado');
    }
    // Dois submits disparados no mesmo tick, antes de qualquer render:
    // o segundo ainda enxerga o estado anterior ao primeiro envio, então
    // só a trava síncrona dele pode impedir o segundo POST.
    act(() => {
      elementoFormulario.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
      elementoFormulario.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });

    await waitFor(() =>
      expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1),
    );
    await descarregarPromessas();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1);

    act(() => {
      cenario.criacoesAdiadas.get('fem_comp')?.();
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(
      await screen.findByRole('heading', { name: 'Etapa única' }),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1);
  });

  it('criação em categoria cuja lista falha aparece selecionada com a releitura pendente e depois em falha, sem itens da categoria anterior', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    cenario.listasComFalha.add('masc_comp');
    await usuario.click(
      screen.getByRole('button', { name: 'Masculino Competição' }),
    );
    expect(
      await screen.findByText(
        'Não foi possível carregar as etapas desta categoria.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(ETAPA_A.titulo)).toBeNull();
    expect(screen.queryByText(ETAPA_MASC.titulo)).toBeNull();

    const formulario = await abrirLancamento();
    await preencherLancamento(formulario, usuario, 'Etapa criada em B');
    // A releitura disparada pela criação fica pendente e, ao voltar,
    // falha de novo: a etapa criada não pode sumir com ela.
    cenario.listasAdiadas.set('masc_comp', () => undefined);
    await usuario.click(
      within(formulario).getByRole('button', {
        name: 'Lançar e abrir disponibilidade',
      }),
    );

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(chamadasDaLista('masc_comp').length).toBeGreaterThanOrEqual(2),
    );

    // Com a releitura ainda em voo, a criada já está na lista de B e
    // selecionada (aria-pressed), sem nenhum item da categoria A.
    const itemCriadoPendente = await screen.findByRole('button', {
      name: /Etapa criada em B/,
    });
    expect(itemCriadoPendente).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('heading', { name: 'Etapa criada em B' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(ETAPA_A.titulo)).toBeNull();
    expect(screen.queryByText(ETAPA_PUBLICADA.titulo)).toBeNull();
    expect(screen.queryByText(ETAPA_B.titulo)).toBeNull();

    act(() => {
      cenario.listasAdiadas.get('masc_comp')?.();
    });
    expect(
      await screen.findByText(
        'Não foi possível carregar as etapas desta categoria.',
      ),
    ).toBeInTheDocument();
    await descarregarPromessas();

    // A releitura voltou a falhar, mas a criada continua listada,
    // selecionada e com o detalhe aberto.
    const itemCriadoEmFalha = await screen.findByRole('button', {
      name: /Etapa criada em B/,
    });
    expect(itemCriadoEmFalha).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('heading', { name: 'Etapa criada em B' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(ETAPA_A.titulo)).toBeNull();
    expect(screen.queryByText(ETAPA_PUBLICADA.titulo)).toBeNull();
    expect(screen.queryByText(ETAPA_B.titulo)).toBeNull();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1);
  });

  it('fechar a edição em conflito pelo Escape relê lista e detalhe sem reenviar o PATCH', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    const formulario = await abrirEdicao();
    const campoLocal = within(formulario).getByLabelText('Local');
    await usuario.clear(campoLocal);
    await usuario.type(campoLocal, 'Ginásio Siena · Quadra em conflito');

    cenario.responderEdicao = () =>
      resposta(
        {
          error: {
            code: 'conflict',
            message: 'a etapa foi alterada por outra operação',
          },
        },
        409,
      );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );
    expect(
      await within(formulario).findByText(
        'A etapa mudou desde a abertura. Atualize a etapa para ver a revisão atual antes de editar de novo.',
      ),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('PATCH', '/api/admin/etapas/')).toHaveLength(1);

    const listasAntes = chamadasDaLista('fem_base').length;
    const detalhesAntes = chamadasDeMetodo(
      'GET',
      `/api/admin/etapas/${ETAPA_A.id}`,
    ).length;
    sincronizar({
      ...ETAPA_A,
      local: 'Ginásio Siena · Revisão canônica',
      revisao: ETAPA_A.revisao + 1,
    });

    // Escape e backdrop passam pelo mesmo fechar do botão Cancelar: sair
    // por ele depois do conflito relê na hora, sem novo PATCH.
    await usuario.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await waitFor(() => {
      expect(chamadasDaLista('fem_base').length).toBeGreaterThan(listasAntes);
      expect(
        chamadasDeMetodo('GET', `/api/admin/etapas/${ETAPA_A.id}`).length,
      ).toBeGreaterThan(detalhesAntes);
    });
    expect(
      (await screen.findAllByText('Ginásio Siena · Revisão canônica')).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText('Ginásio Siena · Quadra em conflito')).toBeNull();
    expect(chamadasDeMetodo('PATCH', '/api/admin/etapas/')).toHaveLength(1);
  });

  it('fechar a criação incerta pelo backdrop relê a lista sem reenviar o POST', async () => {
    definirCategoria('fem_comp');
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByText('Nenhuma etapa cadastrada nesta categoria.');
    const formulario = await abrirLancamento();
    await preencherLancamento(formulario, usuario, 'Etapa incerta');

    cenario.responderCriacao = () =>
      resposta(
        { error: { code: 'internal', message: 'falha ao criar a etapa' } },
        503,
      );
    await usuario.click(
      within(formulario).getByRole('button', {
        name: 'Lançar e abrir disponibilidade',
      }),
    );
    expect(
      await within(formulario).findByText(
        'Não foi possível confirmar a criação da etapa. O rascunho foi preservado; atualize a lista para conferir se ela foi criada antes de enviar de novo.',
      ),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1);

    const listasAntes = chamadasDaLista('fem_comp').length;
    const backdrop =
      document.querySelector<HTMLElement>('.siena-sheet-scrim');
    if (backdrop === null) {
      throw new Error('backdrop do formulário não encontrado');
    }
    fireEvent.click(backdrop);

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(chamadasDaLista('fem_comp').length).toBeGreaterThan(listasAntes),
    );
    expect(
      await screen.findByText('Nenhuma etapa cadastrada nesta categoria.'),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST', '/api/admin/etapas')).toHaveLength(1);
  });

  it('fechar a confirmação de cancelamento em conflito pelo Voltar relê sem reenviar o cancelamento', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    cenario.responderCancelamento = () =>
      resposta(
        {
          error: {
            code: 'conflict',
            message: 'a etapa foi alterada por outra operação',
          },
        },
        409,
      );
    await usuario.click(
      screen.getByRole('button', { name: 'Cancelar etapa' }),
    );
    const confirmacao = await screen.findByRole('dialog', {
      name: 'Cancelar etapa',
    });
    await usuario.click(
      within(confirmacao).getByRole('button', { name: 'Cancelar etapa' }),
    );
    expect(
      await within(confirmacao).findByText(
        'A etapa mudou desde a abertura da confirmação. Atualize a etapa para ver a revisão atual antes de cancelar de novo.',
      ),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST', '/cancelamento')).toHaveLength(1);

    const listasAntes = chamadasDaLista('fem_base').length;
    const detalhesAntes = chamadasDeMetodo(
      'GET',
      `/api/admin/etapas/${ETAPA_A.id}`,
    ).length;
    sincronizar({
      ...ETAPA_A,
      local: 'Ginásio Siena · Cancelamento canônico',
      revisao: ETAPA_A.revisao + 6,
    });

    // O Voltar é o mesmo fechar compartilhado do Escape/backdrop: depois
    // do conflito ele relê lista e detalhe, sem repetir o POST.
    await usuario.click(
      within(confirmacao).getByRole('button', { name: 'Voltar' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await waitFor(() => {
      expect(chamadasDaLista('fem_base').length).toBeGreaterThan(listasAntes);
      expect(
        chamadasDeMetodo('GET', `/api/admin/etapas/${ETAPA_A.id}`).length,
      ).toBeGreaterThan(detalhesAntes);
    });
    expect(
      (await screen.findAllByText('Ginásio Siena · Cancelamento canônico'))
        .length,
    ).toBeGreaterThan(0);
    expect(chamadasDeMetodo('POST', '/cancelamento')).toHaveLength(1);
  });

  it('fechar a edição sem conflito preserva a saída normal, sem releitura nem envio', async () => {
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: ETAPA_A.titulo });
    const formulario = await abrirEdicao();
    const campoLocal = within(formulario).getByLabelText('Local');
    await usuario.clear(campoLocal);
    await usuario.type(campoLocal, 'Ginásio Siena · Rascunho descartado');

    const listasAntes = chamadasDaLista('fem_base').length;
    const detalhesAntes = chamadasDeMetodo(
      'GET',
      `/api/admin/etapas/${ETAPA_A.id}`,
    ).length;

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Cancelar' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await descarregarPromessas();

    // Sem conflito nem resultado incerto, fechar basta: nada é relido e
    // o rascunho não editado simplesmente não aparece.
    expect(chamadasDaLista('fem_base')).toHaveLength(listasAntes);
    expect(
      chamadasDeMetodo('GET', `/api/admin/etapas/${ETAPA_A.id}`),
    ).toHaveLength(detalhesAntes);
    expect(chamadasDeMetodo('PATCH', '/api/admin/etapas/')).toHaveLength(0);
    expect(screen.queryByText('Ginásio Siena · Rascunho descartado')).toBeNull();
    expect(
      (await screen.findAllByText(ETAPA_A.local)).length,
    ).toBeGreaterThan(0);
  });
});
