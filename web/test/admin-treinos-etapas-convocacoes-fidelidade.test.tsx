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
import PaginaAdminEtapas from '../app/admin/etapas/page';
import PaginaAdminTreinos from '../app/admin/treinos/page';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import {
  converterCivilParaInstante,
  dataCivilDe,
  formatarDataEHoraAbsoluta,
  horaCivilDe,
} from '../components/admin/etapas/formato';
import { horaIsoParaHoraBR, isoParaDataBR } from '../lib/formato-data-hora';
import {
  criarCenario,
  instalarFetch,
  TREINO_DA_SERIE_1,
  type Cenario,
} from './b03-treinos-ajuda';

// Testes de fidelidade visual e de contrato das telas B03, B04 e B05,
// escritos antes da implementação visual da tarefa. Cobrem os cenários do
// spec: faixa horizontal de B03 legível em 390×844 sem corte lateral, campos
// dd/mm/aaaa e HHhMM em B03/B04 enviando ISO à API, e a composição fiel de B05
// com data/hora brasileira e publicação atômica preservada.

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/admin/treinos',
  useSearchParams: () => new URLSearchParams(),
}));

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
    active_athletes: 16,
    pending_registrations: 0,
    pending_total: 0,
  },
];

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(corpo === undefined ? null : JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function dataCivilDaqui(dias: number): string {
  const agora = new Date();
  const base = new Date(
    Date.UTC(
      agora.getUTCFullYear(),
      agora.getUTCMonth(),
      agora.getUTCDate() + dias,
    ),
  );
  return base.toISOString().slice(0, 10);
}

function instanteCivil(data: string, horaComSegundos: string): string {
  return new Date(`${data}T${horaComSegundos}-03:00`).toISOString();
}

function ancestraisAteMain(elemento: HTMLElement): HTMLElement[] {
  const ancestrais: HTMLElement[] = [];
  let atual: HTMLElement | null = elemento;
  while (atual !== null) {
    ancestrais.push(atual);
    if (atual.tagName === 'MAIN') break;
    atual = atual.parentElement;
  }
  return ancestrais;
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(chaveDaCategoriaDoAdmin('admin-a'), 'fem_base');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('B03 · fidelidade visual e campos brasileiros', () => {
  function instalarCenarioB03(cenario: Cenario): void {
    instalarFetch(cenario);
  }

  it('mantém as faixas de controles e presença legíveis em 390px sem corte lateral', async () => {
    const cenario = criarCenario();
    instalarCenarioB03(cenario);
    render(
      <ProvedorDoAdmin adminId="admin-a">
        <PaginaAdminTreinos />
      </ProvedorDoAdmin>,
    );

    await screen.findByText('2 vão · 1 não vai · 1 sem resposta');
    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    const abas = screen.getByRole('group', { name: 'Presença no treino' });
    const faixa = screen.getByRole('group', {
      name: 'Treinos da categoria',
    });

    // A faixa de categorias compartilhada fica dentro de um contêiner que
    // pode encolher até 390px, sem overflow escondido nos ancestrais.
    const contenedorDasCategorias = seletor.parentElement;
    expect(contenedorDasCategorias).not.toBeNull();
    expect(contenedorDasCategorias).toHaveClass('min-w-0', 'max-w-full');
    for (const ancestral of ancestraisAteMain(contenedorDasCategorias!)) {
      expect(ancestral).toHaveClass('min-w-0');
      expect(ancestral).not.toHaveClass('overflow-hidden');
      expect(ancestral).not.toHaveClass('overflow-x-hidden');
      for (const classe of Array.from(ancestral.classList)) {
        const minimo = /^min-w-\[(\d+(?:\.\d+)?)px\]$/.exec(classe);
        if (minimo !== null) {
          expect(Number(minimo[1])).toBeLessThanOrEqual(390);
        }
      }
    }

    // As três abas de presença formam uma grade compacta, sem truncamento.
    expect(abas).toHaveClass('grid', 'grid-cols-3', 'w-full', 'min-w-0');
    expect(abas).not.toHaveClass('overflow-hidden');
    expect(abas).not.toHaveClass('overflow-x-hidden');
    const botoesDasAbas = within(abas).getAllByRole('button');
    expect(botoesDasAbas.map((botao) => botao.textContent)).toEqual([
      'Vão (2)',
      'Não vão (1)',
      'Sem resp. (1)',
    ]);
    for (const botao of botoesDasAbas) {
      expect(botao).toHaveClass('min-w-0');
      expect(botao.className).not.toMatch(/truncate|text-ellipsis|whitespace-nowrap/);
    }

    // A faixa de treinos rola horizontalmente de forma limpa, sem esconder o
    // conteúdo nem cortar os chips.
    expect(faixa).toHaveClass(
      'flex',
      'overflow-x-auto',
      'w-full',
      'min-w-0',
      'max-w-full',
    );
    expect(faixa).not.toHaveClass('overflow-hidden');
    expect(faixa).not.toHaveClass('overflow-x-hidden');
    const chips = within(faixa).getAllByRole('button');
    expect(chips.length).toBeGreaterThanOrEqual(2);
    for (const chip of chips) {
      expect(chip).toHaveClass('shrink-0');
      expect(chip.className).not.toMatch(/truncate|text-ellipsis/);
      expect(chip).toHaveAccessibleName(/Treino/);
    }
  });

  it('usa dd/mm/aaaa e HHhMM no formulário e envia ISO na criação', async () => {
    const cenario = criarCenario();
    cenario.treinos.fem_base = [];
    cenario.responderCriacao = () =>
      respostaJson({ treinos: [TREINO_DA_SERIE_1] }, 201);
    instalarCenarioB03(cenario);
    render(
      <ProvedorDoAdmin adminId="admin-a">
        <PaginaAdminTreinos />
      </ProvedorDoAdmin>,
    );

    await screen.findByText(
      'Nenhum treino cadastrado nesta categoria. Crie o primeiro treino para começar o acompanhamento.',
    );
    const usuario = userEvent.setup();
    await usuario.click(screen.getByRole('button', { name: 'Novo treino' }));
    const formulario = await screen.findByRole('dialog', {
      name: 'Novo treino',
    });

    expect(
      formulario.querySelectorAll('input[type="date"], input[type="time"]'),
    ).toHaveLength(0);

    const campos: Array<[string, string]> = [
      ['Data', 'dd/mm/aaaa'],
      ['Início', 'HHhMM'],
      ['Término (opcional)', 'HHhMM'],
      ['Repetir semanalmente até (opcional)', 'dd/mm/aaaa'],
    ];
    for (const [rotulo, placeholder] of campos) {
      const campo = within(formulario).getByLabelText(rotulo);
      expect(campo).toHaveAttribute('type', 'text');
      expect(campo).toHaveAttribute('inputmode', 'numeric');
      expect(campo).toHaveAttribute('placeholder', placeholder);
    }

    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Treino de quinta',
    );
    fireEvent.change(within(formulario).getByLabelText('Data'), {
      target: { value: '10/12/2026' },
    });
    fireEvent.change(within(formulario).getByLabelText('Início'), {
      target: { value: '19h30' },
    });
    fireEvent.change(
      within(formulario).getByLabelText('Término (opcional)'),
      { target: { value: '21h30' } },
    );
    await usuario.type(
      within(formulario).getByLabelText('Local'),
      'Ginásio Siena',
    );
    fireEvent.change(
      within(formulario).getByLabelText(
        'Repetir semanalmente até (opcional)',
      ),
      { target: { value: '24/12/2026' } },
    );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    await waitFor(() => expect(cenario.corpoDoPost).not.toBeNull());
    expect(cenario.corpoDoPost).toMatchObject({
      data: '2026-12-10',
      hora_inicio: '19:30',
      hora_fim: '21:30',
      repetir_ate: '2026-12-24',
    });
  });

  async function abrirFormularioComObrigatorios() {
    const cenario = criarCenario();
    cenario.treinos.fem_base = [];
    cenario.responderCriacao = () =>
      respostaJson({ treinos: [TREINO_DA_SERIE_1] }, 201);
    instalarCenarioB03(cenario);
    render(
      <ProvedorDoAdmin adminId="admin-a">
        <PaginaAdminTreinos />
      </ProvedorDoAdmin>,
    );

    await screen.findByText(
      'Nenhum treino cadastrado nesta categoria. Crie o primeiro treino para começar o acompanhamento.',
    );
    const usuario = userEvent.setup();
    await usuario.click(screen.getByRole('button', { name: 'Novo treino' }));
    const formulario = await screen.findByRole('dialog', {
      name: 'Novo treino',
    });
    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Treino com campo inválido',
    );
    fireEvent.change(within(formulario).getByLabelText('Data'), {
      target: { value: '10/12/2026' },
    });
    fireEvent.change(within(formulario).getByLabelText('Início'), {
      target: { value: '19h30' },
    });
    await usuario.type(
      within(formulario).getByLabelText('Local'),
      'Ginásio Siena',
    );
    return { cenario, formulario, usuario };
  }

  it('bloqueia o envio quando o término opcional tem hora inválida digitada', async () => {
    const { cenario, formulario, usuario } =
      await abrirFormularioComObrigatorios();
    const campoTermino = within(formulario).getByLabelText(
      'Término (opcional)',
    );
    fireEvent.change(campoTermino, { target: { value: '25h00' } });
    expect((campoTermino as HTMLInputElement).value).toBe('25h00');

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    expect(
      within(formulario).getByText('Informe um horário de término válido.'),
    ).toBeInTheDocument();
    expect(cenario.corpoDoPost).toBeNull();
  });

  it('bloqueia o envio quando a repetição semanal tem data inválida digitada', async () => {
    const { cenario, formulario, usuario } =
      await abrirFormularioComObrigatorios();
    const campoRepeticao = within(formulario).getByLabelText(
      'Repetir semanalmente até (opcional)',
    );
    fireEvent.change(campoRepeticao, { target: { value: '31/02/2027' } });
    expect((campoRepeticao as HTMLInputElement).value).toBe('31/02/2027');

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    expect(
      within(formulario).getByText(
        'Informe uma data final de repetição válida.',
      ),
    ).toBeInTheDocument();
    expect(cenario.corpoDoPost).toBeNull();
  });
});

const VAGAS_B04 = {
  setter: 2,
  outside_hitter: 3,
  middle_blocker: 2,
  opposite: 1,
  libero: 1,
  unassigned: 0,
};

function criarEtapaB04() {
  return {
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
    vagas: { ...VAGAS_B04 },
  };
}

describe('B04 · fidelidade visual e campos brasileiros', () => {
  it('exibe dd/mm/aaaa e HHhMM no formulário e envia ISO convertido', async () => {
    let etapaAtual = criarEtapaB04();
    const original = { ...etapaAtual };
    let corpoDoPatch: Record<string, unknown> | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(entrada), 'http://localhost:3000');
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          return respostaJson({
            notifications: [],
            next_cursor: null,
            latest_id: null,
            unread_count: 0,
          });
        }
        if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
          return respostaJson({ categories: PAINEL });
        }
        if (url.pathname === '/api/admin/etapas' && metodo === 'GET') {
          return respostaJson({ etapas: [etapaAtual] });
        }
        if (
          url.pathname === `/api/admin/etapas/${etapaAtual.id}` &&
          metodo === 'GET'
        ) {
          return respostaJson(etapaAtual);
        }
        if (
          url.pathname === `/api/admin/etapas/${etapaAtual.id}` &&
          metodo === 'PATCH'
        ) {
          const corpo = JSON.parse(
            String(init?.body ?? '{}'),
          ) as Record<string, unknown>;
          corpoDoPatch = corpo;
          etapaAtual = {
            ...etapaAtual,
            liga: String(corpo.liga),
            titulo: String(corpo.titulo),
            inicio: String(corpo.inicio),
            local: String(corpo.local),
            prazo_disponibilidade: String(corpo.prazo_disponibilidade),
            previsao_publicacao: String(corpo.previsao_publicacao),
            vagas: corpo.vagas as typeof etapaAtual.vagas,
            revisao: etapaAtual.revisao + 1,
          };
          return respostaJson(etapaAtual);
        }
        if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
          return new Response(null, { status: 204 });
        }
        throw new Error(`chamada inesperada em B04: ${metodo} ${url.pathname}`);
      }),
    );

    render(
      <ProvedorDoAdmin adminId="admin-a">
        <PaginaAdminEtapas />
      </ProvedorDoAdmin>,
    );

    await screen.findByRole('heading', { name: original.titulo });
    const selos = screen.getAllByText('Disponibilidade aberta');
    expect(selos.length).toBeGreaterThan(0);
    for (const selo of selos) {
      expect(selo).toHaveClass('bg-sucesso-suave', 'text-sucesso');
    }
    const linkConvocacao = screen.getByRole('link', {
      name: 'Montar convocação',
    });
    expect(linkConvocacao).toHaveClass('w-full');
    expect(linkConvocacao).not.toHaveClass('rounded-full');

    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: 'Editar etapa' }),
    );
    const formulario = await screen.findByRole('dialog', {
      name: 'Editar etapa',
    });

    expect(
      formulario.querySelectorAll('input[type="date"], input[type="time"]'),
    ).toHaveLength(0);

    for (const titulo of [
      'Data e hora',
      'Prazo da disponibilidade',
      'Previsão de publicação',
    ]) {
      const grupo = within(formulario).getByRole('group', { name: titulo });
      const campoData = within(grupo).getByLabelText('Data');
      const campoHora = within(grupo).getByLabelText('Hora');
      expect(campoData).toHaveAttribute('type', 'text');
      expect(campoData).toHaveAttribute('placeholder', 'dd/mm/aaaa');
      expect(campoHora).toHaveAttribute('type', 'text');
      expect(campoHora).toHaveAttribute('placeholder', 'HHhMM');
    }

    const grupoInicio = within(formulario).getByRole('group', {
      name: 'Data e hora',
    });
    const dataInicioCivil = dataCivilDe(original.inicio) ?? '';
    const horaInicioCivil = horaCivilDe(original.inicio) ?? '';
    expect(
      (within(grupoInicio).getByLabelText('Data') as HTMLInputElement).value,
    ).toBe(isoParaDataBR(dataInicioCivil));
    expect(
      (within(grupoInicio).getByLabelText('Hora') as HTMLInputElement).value,
    ).toBe(horaIsoParaHoraBR(horaInicioCivil));

    fireEvent.change(within(grupoInicio).getByLabelText('Hora'), {
      target: { value: '20h30' },
    });
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );

    await waitFor(() => expect(corpoDoPatch).not.toBeNull());
    expect(corpoDoPatch).toMatchObject({
      inicio: converterCivilParaInstante(dataInicioCivil, '20:30'),
      prazo_disponibilidade: original.prazo_disponibilidade,
      previsao_publicacao: original.previsao_publicacao,
      local: original.local,
      revisao: original.revisao,
    });
  });
});

const ANA = '00000000-0000-4000-8000-000000000301';
const BRUNO = '00000000-0000-4000-8000-000000000302';

const GRUPOS = [
  'setter',
  'outside_hitter',
  'middle_blocker',
  'opposite',
  'libero',
  'unassigned',
] as const;

function criarEtapaB05() {
  return {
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
    vagas: {
      setter: 1,
      outside_hitter: 1,
      middle_blocker: 0,
      opposite: 0,
      libero: 0,
      unassigned: 0,
    },
  };
}

function montagemB05(comAna: boolean) {
  const vagasPorGrupo: Record<string, number> = {
    setter: 1,
    outside_hitter: 1,
    middle_blocker: 0,
    opposite: 0,
    libero: 0,
    unassigned: 0,
  };
  return {
    categoria: 'fem_base',
    estado: 'open_availability',
    revisao: 2,
    grupos: GRUPOS.map((grupo) => ({
      grupo,
      vagas: vagasPorGrupo[grupo] ?? 0,
      candidatos: [
        ...(grupo === 'setter' && comAna
          ? [
              {
                id: ANA,
                nome: 'Ana Atual',
                posicao_principal: 'Levantadora',
                posicao_secundaria: null,
                grupo: 'setter',
              },
            ]
          : []),
        ...(grupo === 'outside_hitter'
          ? [
              {
                id: BRUNO,
                nome: 'Bruno Atual',
                posicao_principal: 'Ponteiro',
                posicao_secundaria: null,
                grupo: 'outside_hitter',
              },
            ]
          : []),
      ],
    })),
  };
}

describe('B05 · fidelidade visual e publicação atômica', () => {
  function instalarCenarioB05(estado: {
    etapaAtual: ReturnType<typeof criarEtapaB05>;
    comAna: boolean;
    publicacoes: Array<{ url: string; corpo: Record<string, unknown> }>;
  }): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(entrada), 'http://localhost:3000');
        const metodo = (init?.method ?? 'GET').toUpperCase();

        if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
          return respostaJson({
            notifications: [],
            next_cursor: null,
            latest_id: null,
            unread_count: 0,
          });
        }
        if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
          return respostaJson({ categories: PAINEL });
        }
        if (url.pathname === '/api/admin/etapas' && metodo === 'GET') {
          return respostaJson({ etapas: [estado.etapaAtual] });
        }
        if (
          url.pathname ===
            `/api/admin/etapas/${estado.etapaAtual.id}/candidatos` &&
          metodo === 'GET'
        ) {
          return respostaJson(montagemB05(estado.comAna));
        }
        if (
          url.pathname ===
            `/api/admin/etapas/${estado.etapaAtual.id}/publicacao` &&
          metodo === 'POST'
        ) {
          const corpo = JSON.parse(
            String(init?.body ?? '{}'),
          ) as {
            revisao: number;
            convocados: Array<{ atleta_id: string; grupo: string }>;
          };
          estado.publicacoes.push({ url: url.pathname, corpo });
          estado.etapaAtual = {
            ...estado.etapaAtual,
            estado: 'published',
            revisao: estado.etapaAtual.revisao + 1,
          };
          return respostaJson({
            etapa: estado.etapaAtual,
            convocado: false,
            convocados: corpo.convocados.map((item) => ({
              id: item.atleta_id,
              nome: item.atleta_id === ANA ? 'Ana Atual' : 'Bruno Atual',
              grupo: item.grupo,
            })),
          });
        }
        if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
          return new Response(null, { status: 204 });
        }
        throw new Error(`chamada inesperada em B05: ${metodo} ${url.pathname}`);
      }),
    );
  }

  function renderizarB05() {
    return render(
      <ProvedorDoAdmin adminId="admin-a">
        <PaginaAdminConvocacoes />
      </ProvedorDoAdmin>,
    );
  }

  it('compõe o contexto com data brasileira, grupos acessíveis e ação de bloco', async () => {
    const estado = {
      etapaAtual: criarEtapaB05(),
      comAna: true,
      publicacoes: [] as Array<{ url: string; corpo: Record<string, unknown> }>,
    };
    instalarCenarioB05(estado);
    renderizarB05();

    await screen.findByText('Ana Atual');
    expect(
      screen.getByRole('heading', { name: 'Convocações' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveClass('siena-stagger');

    const contexto = screen.getByRole('region', {
      name: 'Contexto da etapa',
    });
    const inicioAbsoluto = formatarDataEHoraAbsoluta(estado.etapaAtual.inicio);
    expect(inicioAbsoluto).toMatch(/^\d{2}\/\d{2}\/\d{4} · \d{2}h\d{2}$/);
    expect(within(contexto).getByText(inicioAbsoluto!)).toBeInTheDocument();
    expect(within(contexto).getByText('Aguardando lista')).toHaveClass(
      'bg-atencao-suave',
      'text-atencao',
    );
    expect(within(contexto).getByText(/Disponibilidade encerrada/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: new RegExp(
          `${estado.etapaAtual.titulo}.*\\d{2}\\/\\d{2}\\/\\d{4}.*\\d{2}h\\d{2}`,
        ),
      }),
    ).toBeInTheDocument();

    const grupoLevantadores = screen.getByRole('region', {
      name: 'Grupo Levantadores',
    });
    const nomeAna = within(grupoLevantadores).getByText('Ana Atual');
    expect(nomeAna.className).not.toMatch(/truncate|text-ellipsis/);
    expect(within(grupoLevantadores).getByText('Disponível')).toHaveClass(
      'bg-sucesso-suave',
      'text-sucesso',
    );

    const usuario = userEvent.setup();
    await usuario.click(
      within(grupoLevantadores).getByRole('checkbox', { name: /Ana Atual/ }),
    );
    const botaoPublicar = await screen.findByRole('button', {
      name: 'Publicar (1)',
    });
    expect(botaoPublicar).toHaveClass('w-full', 'min-h-[52px]');
  });

  it('preserva o payload atômico da confirmação e o estado publicado', async () => {
    const estado = {
      etapaAtual: criarEtapaB05(),
      comAna: true,
      publicacoes: [] as Array<{ url: string; corpo: Record<string, unknown> }>,
    };
    instalarCenarioB05(estado);
    renderizarB05();

    await screen.findByText('Ana Atual');
    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('checkbox', { name: /Ana Atual/ }),
    );
    const publicar = await screen.findByRole('button', {
      name: 'Publicar (1)',
    });
    await waitFor(() => expect(publicar).not.toBeDisabled());
    await usuario.click(publicar);
    const dialogo = await screen.findByRole('dialog', {
      name: 'Publicar convocação',
    });
    expect(within(dialogo).getByText('Ana Atual')).toBeInTheDocument();
    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Publicar convocação' }),
    );

    await waitFor(() => expect(estado.publicacoes).toHaveLength(1));
    expect(estado.publicacoes[0]?.url).toBe(
      `/api/admin/etapas/${estado.etapaAtual.id}/publicacao`,
    );
    expect(estado.publicacoes[0]?.corpo).toEqual({
      revisao: 2,
      convocados: [{ atleta_id: ANA, grupo: 'setter' }],
    });
    expect(
      (await screen.findAllByText('Lista publicada')).length,
    ).toBeGreaterThan(0);
  });

  it('bloqueia o envio quando a montagem muda com a confirmação aberta', async () => {
    const estado = {
      etapaAtual: criarEtapaB05(),
      comAna: true,
      publicacoes: [] as Array<{ url: string; corpo: Record<string, unknown> }>,
    };
    instalarCenarioB05(estado);
    renderizarB05();

    await screen.findByText('Ana Atual');
    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('checkbox', { name: /Ana Atual/ }),
    );
    const publicar = await screen.findByRole('button', {
      name: 'Publicar (1)',
    });
    await waitFor(() => expect(publicar).not.toBeDisabled());
    await usuario.click(publicar);
    const dialogo = await screen.findByRole('dialog', {
      name: 'Publicar convocação',
    });
    expect(within(dialogo).getByText('Ana Atual')).toBeInTheDocument();

    estado.comAna = false;
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(
      await within(dialogo).findByText(
        /mudaram desde a abertura da confirmação/,
      ),
    ).toBeInTheDocument();
    expect(
      within(dialogo).getByRole('button', { name: 'Atualizar montagem' }),
    ).toBeInTheDocument();
    expect(estado.publicacoes).toHaveLength(0);
  });
});
