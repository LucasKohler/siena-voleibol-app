import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminAgenda from '../app/admin/agenda/page';
import PaginaAdminNovoEvento from '../app/admin/agenda/novo-evento/page';
import { PaginaAdminPainel } from '../components/admin/pagina-admin-painel';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';

// Testes de B08 (tarefa 4.3): a gestão usa a categoria compartilhada com B01,
// lista os eventos da categoria e os gerais marcando os cancelados, publica
// para a categoria selecionada ou explicitamente para todas, preserva a
// chave de idempotência no reenvio incerto, edita uma ocorrência com a
// revisão capturada e confirma o cancelamento, com recuperação de conflito
// nos dois fluxos. O fetch é sintético e guarda o contrato HTTP combinado:
// POST com Idempotency-Key devolve { eventos: [...] } (201 nova, 200 no
// reenvio), PATCH e cancelamento devolvem o objeto, revisão velha é 409.

const navegacao = vi.hoisted(() => ({
  search: '',
  empurradoPara: undefined as string | undefined,
  substituidoPor: undefined as string | undefined,
}));

vi.mock('next/navigation', () => {
  const roteador = {
    push: (destino: string) => {
      navegacao.empurradoPara = destino;
    },
    replace: (destino: string) => {
      navegacao.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  };
  return {
    useRouter: () => roteador,
    usePathname: () => '/admin/agenda',
    useSearchParams: () => new URLSearchParams(navegacao.search),
  };
});

type EventoBruto = {
  id: string;
  category_id: string;
  tipo: string;
  titulo: string;
  inicio: string;
  local: string;
  descricao: string | null;
  revisao: number;
  cancelado_em: string | null;
};

type Chamada = { url: string; init?: RequestInit };

const PAINEL = [
  { category_id: 'masc_comp', name: 'Masculino Competição', active_athletes: 18, pending_registrations: 0, pending_total: 0 },
  { category_id: 'masc_base', name: 'Masculino Base', active_athletes: 12, pending_registrations: 0, pending_total: 0 },
  { category_id: 'fem_comp', name: 'Feminino Competição', active_athletes: 15, pending_registrations: 0, pending_total: 0 },
  { category_id: 'fem_base', name: 'Feminino Base', active_athletes: 9, pending_registrations: 0, pending_total: 0 },
];

function eventoBruto(sobrescrita: Partial<EventoBruto>): EventoBruto {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    category_id: 'masc_base',
    tipo: 'friendly',
    titulo: 'Amistoso contra o rival',
    inicio: '2030-01-10T22:00:00.000Z',
    local: 'Ginásio Siena',
    descricao: 'Chegar 30 min antes',
    revisao: 3,
    cancelado_em: null,
    ...sobrescrita,
  };
}

const EVENTO_DA_CATEGORIA = eventoBruto({});
const EVENTO_GERAL = eventoBruto({
  id: '00000000-0000-4000-8000-000000000002',
  category_id: 'all',
  tipo: 'social',
  titulo: 'Confraternização do clube',
  inicio: '2030-01-12T22:00:00.000Z',
  local: 'Sede do clube',
  descricao: null,
  revisao: 1,
});
const EVENTO_CANCELADO = eventoBruto({
  id: '00000000-0000-4000-8000-000000000003',
  tipo: 'game',
  titulo: 'Jogo antigo cancelado',
  inicio: '2030-01-05T22:00:00.000Z',
  local: 'Ginásio Siena',
  descricao: null,
  revisao: 2,
  cancelado_em: '2029-12-01T12:00:00.000Z',
});
const EVENTO_DE_OUTRA = eventoBruto({
  id: '00000000-0000-4000-8000-000000000004',
  category_id: 'masc_comp',
  titulo: 'Treino fechado da Competição',
  inicio: '2030-01-11T22:00:00.000Z',
});

type Cenario = {
  eventos: EventoBruto[];
  chamadas: Chamada[];
  falharLista: Set<string>;
  rejeitarCriacao: boolean;
  falharPrimeiraCriacaoComRede: boolean;
  conflitarEdicao: boolean;
  conflitarCancelamento: boolean;
  chaves: Map<string, { corpo: string; eventos: EventoBruto[] }>;
  proximoId: number;
};

function criarCenario(): Cenario {
  return {
    eventos: [
      { ...EVENTO_CANCELADO },
      { ...EVENTO_DA_CATEGORIA },
      { ...EVENTO_GERAL },
      { ...EVENTO_DE_OUTRA },
    ],
    chamadas: [],
    falharLista: new Set(),
    rejeitarCriacao: false,
    falharPrimeiraCriacaoComRede: false,
    conflitarEdicao: false,
    conflitarCancelamento: false,
    chaves: new Map(),
    proximoId: 100,
  };
}

let cenario: Cenario;

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function instanteCivil(data: string, hora: string): string {
  return new Date(`${data}T${hora}:00-03:00`).toISOString();
}

function proximoUuid(): string {
  cenario.proximoId += 1;
  return `00000000-0000-4000-8000-${String(cenario.proximoId).padStart(12, '0')}`;
}

function datasDaSerie(corpo: Record<string, unknown>): string[] {
  const inicio = String(corpo.data ?? '');
  const limite = typeof corpo.repetir_ate === 'string' ? corpo.repetir_ate : '';
  const datas = [inicio];
  if (limite !== '') {
    let atual = new Date(`${inicio}T12:00:00.000Z`);
    const fim = new Date(`${limite}T12:00:00.000Z`);
    while (atual.getTime() < fim.getTime()) {
      atual = new Date(atual.getTime() + 7 * 24 * 60 * 60 * 1000);
      if (atual.getTime() > fim.getTime()) {
        break;
      }
      datas.push(atual.toISOString().slice(0, 10));
    }
  }
  return datas;
}

function instalarFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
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

      if (url.pathname === '/api/admin/agenda/eventos' && metodo === 'GET') {
        const categoria = url.searchParams.get('category_id') ?? '';
        if (cenario.falharLista.has(categoria)) {
          return new Response(null, { status: 500 });
        }
        const filtrados = cenario.eventos
          .filter(
            (evento) =>
              categoria === 'all' ||
              evento.category_id === categoria ||
              evento.category_id === 'all',
          )
          .sort((a, b) => a.inicio.localeCompare(b.inicio));
        return resposta({ eventos: filtrados.map((evento) => ({ ...evento })) });
      }

      if (url.pathname === '/api/admin/agenda/eventos' && metodo === 'POST') {
        const corpoTexto = String(init?.body ?? '{}');
        const corpo = JSON.parse(corpoTexto) as Record<string, unknown>;
        if (cenario.rejeitarCriacao) {
          return resposta(
            { error: { code: 'invalid_request', message: 'dados do evento inválidos' } },
            400,
          );
        }
        const chave = new Headers(init?.headers).get('Idempotency-Key') ?? '';
        if (chave === '') {
          return resposta(
            { error: { code: 'invalid_request', message: 'chave obrigatória' } },
            400,
          );
        }
        const existente = cenario.chaves.get(chave);
        if (existente !== undefined) {
          if (existente.corpo !== corpoTexto) {
            return resposta(
              { error: { code: 'conflict', message: 'chave reutilizada com outro conteúdo' } },
              409,
            );
          }
          return resposta({ eventos: existente.eventos }, 200);
        }
        const criados = datasDaSerie(corpo).map((data) => ({
          id: proximoUuid(),
          category_id: String(corpo.category_id ?? ''),
          tipo: String(corpo.tipo ?? ''),
          titulo: String(corpo.titulo ?? ''),
          inicio: instanteCivil(data, String(corpo.hora ?? '')),
          local: String(corpo.local ?? ''),
          descricao: typeof corpo.descricao === 'string' ? corpo.descricao : null,
          revisao: 1,
          cancelado_em: null,
        }));
        cenario.eventos.push(...criados);
        cenario.chaves.set(chave, { corpo: corpoTexto, eventos: criados });
        if (cenario.falharPrimeiraCriacaoComRede) {
          cenario.falharPrimeiraCriacaoComRede = false;
          throw new TypeError('falha de rede simulada na publicação');
        }
        return resposta({ eventos: criados }, 201);
      }

      const cancelamento = /^\/api\/admin\/agenda\/eventos\/([^/]+)\/cancelamento$/.exec(url.pathname);
      if (cancelamento !== null && metodo === 'POST') {
        const id = decodeURIComponent(cancelamento[1] ?? '');
        const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const evento = cenario.eventos.find((item) => item.id === id);
        if (evento === undefined) {
          return resposta({ error: { code: 'not_found', message: 'evento não encontrado' } }, 404);
        }
        if (cenario.conflitarCancelamento) {
          evento.revisao += 1;
          return resposta({ error: { code: 'conflict', message: 'revisão desatualizada' } }, 409);
        }
        if (corpo.revisao !== evento.revisao) {
          return resposta({ error: { code: 'conflict', message: 'revisão desatualizada' } }, 409);
        }
        evento.revisao += 1;
        evento.cancelado_em = '2030-01-01T12:00:00.000Z';
        return resposta({ ...evento });
      }

      const detalhe = /^\/api\/admin\/agenda\/eventos\/([^/]+)$/.exec(url.pathname);
      if (detalhe !== null) {
        const id = decodeURIComponent(detalhe[1] ?? '');
        const evento = cenario.eventos.find((item) => item.id === id);
        if (evento === undefined) {
          return resposta({ error: { code: 'not_found', message: 'evento não encontrado' } }, 404);
        }
        if (metodo === 'GET') {
          return resposta({ ...evento });
        }
        if (metodo === 'PATCH') {
          const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          if (cenario.conflitarEdicao) {
            evento.titulo = 'Amistoso remarcado pelo rival';
            evento.local = 'Ginásio rival';
            evento.revisao += 1;
            return resposta({ error: { code: 'conflict', message: 'revisão desatualizada' } }, 409);
          }
          if (corpo.revisao !== evento.revisao) {
            return resposta({ error: { code: 'conflict', message: 'revisão desatualizada' } }, 409);
          }
          evento.tipo = String(corpo.tipo ?? evento.tipo);
          evento.titulo = String(corpo.titulo ?? evento.titulo);
          evento.inicio = instanteCivil(String(corpo.data ?? ''), String(corpo.hora ?? ''));
          evento.local = String(corpo.local ?? evento.local);
          evento.descricao =
            typeof corpo.descricao === 'string' && corpo.descricao !== ''
              ? corpo.descricao
              : null;
          evento.revisao += 1;
          return resposta({ ...evento });
        }
      }

      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }

      throw new Error(`chamada inesperada na agenda: ${metodo} ${url.pathname}`);
    }),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  navegacao.search = '';
  navegacao.empurradoPara = undefined;
  navegacao.substituidoPor = undefined;
  cenario = criarCenario();
  instalarFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizarAgenda() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <PaginaAdminAgenda />
    </ProvedorDoAdmin>,
  );
}

function renderizarNovoEvento() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <PaginaAdminNovoEvento />
    </ProvedorDoAdmin>,
  );
}

async function abrirNovoEvento(): Promise<HTMLElement> {
  const campo = await screen.findByLabelText('Título');
  const formulario = campo.closest('form');
  if (formulario === null) {
    throw new Error('formulário de novo evento não encontrado');
  }
  return formulario;
}

function definirCategoriaCompartilhada(categoria: string) {
  window.localStorage.setItem(chaveDaCategoriaDoAdmin('admin-a'), categoria);
}

function chamadasDeMetodo(metodo: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => (chamada.init?.method ?? 'GET').toUpperCase() === metodo,
  );
}

function chamadasDeCancelamento(): Chamada[] {
  return cenario.chamadas.filter((chamada) =>
    urlDaChamada(chamada).pathname.endsWith('/cancelamento'),
  );
}

function corpoDaChamada(chamada: Chamada): Record<string, unknown> {
  return JSON.parse(String(chamada.init?.body ?? '{}')) as Record<string, unknown>;
}

function consultasDaLista(): string[] {
  return chamadasDeMetodo('GET')
    .filter((chamada) => urlDaChamada(chamada).pathname === '/api/admin/agenda/eventos')
    .map((chamada) => urlDaChamada(chamada).searchParams.get('category_id') ?? '');
}

async function abrirFormulario(
  tituloDoDialogo: string,
): Promise<HTMLElement> {
  return screen.findByRole('dialog', { name: tituloDoDialogo });
}

async function preencherPublicacao(
  formulario: HTMLElement,
  usuario: ReturnType<typeof userEvent.setup>,
  titulo: string,
) {
  await usuario.type(within(formulario).getByLabelText('Título'), titulo);
  fireEvent.change(within(formulario).getByLabelText('Data'), {
    target: { value: '01/02/2030' },
  });
  fireEvent.change(within(formulario).getByLabelText('Horário'), {
    target: { value: '19h00' },
  });
  await usuario.type(
    within(formulario).getByLabelText('Local'),
    'Ginásio Siena',
  );
}

describe('B08 · gestão de eventos da agenda', () => {
  it('usa a categoria compartilhada e lista a categoria, os gerais e os cancelados marcados', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarAgenda();

    await screen.findByRole('heading', { name: 'Amistoso contra o rival' });
    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    expect(
      within(seletor).getByRole('button', { name: 'Masculino Base' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(consultasDaLista()).toContain('masc_base');

    // A ocorrência geral aparece uma vez, marcada como para todas, e a da
    // outra categoria não entra no recorte.
    const geral = screen.getByRole('article', { name: 'Confraternização do clube' });
    expect(within(geral).getByText('Todas as categorias')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Treino fechado da Competição' }),
    ).not.toBeInTheDocument();

    // A cancelada continua na gestão, marcada e sem ações de edição.
    const cancelado = screen.getByRole('article', { name: 'Jogo antigo cancelado' });
    expect(within(cancelado).getByText('Cancelado')).toBeInTheDocument();
    expect(
      within(cancelado).queryByRole('button', { name: /Editar evento/ }),
    ).not.toBeInTheDocument();

    await usuario.click(
      within(seletor).getByRole('button', { name: 'Masculino Competição' }),
    );
    await screen.findByRole('heading', { name: 'Treino fechado da Competição' });
    expect(consultasDaLista()).toContain('masc_comp');
    expect(
      screen.queryByRole('heading', { name: 'Amistoso contra o rival' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Confraternização do clube')).toBeInTheDocument();
    expect(
      window.localStorage.getItem(chaveDaCategoriaDoAdmin('admin-a')),
    ).toBe('masc_comp');
  });

  it('abre a gestão com a categoria indicada na URL pelo atalho', async () => {
    navegacao.search = 'category_id=masc_comp';
    renderizarAgenda();

    await screen.findByRole('heading', { name: 'Treino fechado da Competição' });
    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    expect(
      within(seletor).getByRole('button', { name: 'Masculino Competição' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(consultasDaLista()).toContain('masc_comp');
  });

  it('o atalho do painel abre a agenda com a categoria selecionada', async () => {
    const usuario = userEvent.setup();
    render(
      <ProvedorDoAdmin adminId="admin-a">
        <PaginaAdminPainel />
      </ProvedorDoAdmin>,
    );

    const atalho = await screen.findByRole('link', { name: /Agenda de eventos/ });
    expect(atalho).toHaveAttribute(
      'href',
      '/admin/agenda?category_id=masc_comp',
    );

    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    await usuario.click(
      within(seletor).getByRole('button', { name: 'Masculino Base' }),
    );

    await waitFor(() =>
      expect(
        screen.getByRole('link', { name: /Agenda de eventos/ }),
      ).toHaveAttribute('href', '/admin/agenda?category_id=masc_base'),
    );
  });

  it('publica para a categoria selecionada, que já vem escolhida no formulário', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarNovoEvento();
    const formulario = await abrirNovoEvento();

    const audiencia = within(formulario).getByLabelText('Mostrar para') as HTMLSelectElement;
    expect(audiencia.value).toBe('masc_base');
    expect(within(formulario).getByRole('option', { name: 'Masculino Base' })).toBeInTheDocument();
    expect(
      within(formulario).getByRole('option', { name: 'Todas as categorias' }),
    ).toBeInTheDocument();

    await usuario.click(within(formulario).getByRole('button', { name: 'Amistoso' }));
    await preencherPublicacao(formulario, usuario, 'Amistoso de sábado');
    await usuario.type(
      within(formulario).getByLabelText('Descrição (opcional)'),
      'Levar coletes',
    );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    await screen.findByText('Evento publicado na agenda.');
    const [post] = chamadasDeMetodo('POST');
    expect(post).toBeDefined();
    expect(new Headers(post?.init?.headers).get('Idempotency-Key')).toBeTruthy();
    expect(corpoDaChamada(post!)).toEqual({
      category_id: 'masc_base',
      tipo: 'friendly',
      titulo: 'Amistoso de sábado',
      data: '2030-02-01',
      hora: '19:00',
      local: 'Ginásio Siena',
      descricao: 'Levar coletes',
    });
    await waitFor(() =>
      expect(navegacao.empurradoPara).toBe('/admin/agenda'),
    );
  });

  it('publica para todas só com a escolha explícita e com a data final da repetição', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    const vista = renderizarNovoEvento();
    const formulario = await abrirNovoEvento();

    fireEvent.change(within(formulario).getByLabelText('Mostrar para'), {
      target: { value: 'all' },
    });
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Confraternização' }),
    );
    await preencherPublicacao(formulario, usuario, 'Encontro quinzenal');
    fireEvent.change(
      within(formulario).getByLabelText('Repetir semanalmente até (opcional)'),
      { target: { value: '15/02/2030' } },
    );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    await screen.findByText('Evento publicado na agenda.');
    const [post] = chamadasDeMetodo('POST');
    expect(corpoDaChamada(post!)).toEqual({
      category_id: 'all',
      tipo: 'social',
      titulo: 'Encontro quinzenal',
      data: '2030-02-01',
      hora: '19:00',
      local: 'Ginásio Siena',
      repetir_ate: '2030-02-15',
    });
    await waitFor(() =>
      expect(navegacao.empurradoPara).toBe('/admin/agenda'),
    );
    // A série semanal inclusiva vira três ocorrências na gestão.
    vista.unmount();
    renderizarAgenda();
    await screen.findAllByRole('heading', { name: 'Encontro quinzenal' });
    expect(
      screen.getAllByRole('heading', { name: 'Encontro quinzenal' }),
    ).toHaveLength(3);
  });

  it('recusa a data final anterior à primeira ocorrência sem chamar a API', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarNovoEvento();
    const formulario = await abrirNovoEvento();
    await preencherPublicacao(formulario, usuario, 'Série inválida');
    fireEvent.change(
      within(formulario).getByLabelText('Repetir semanalmente até (opcional)'),
      { target: { value: '31/01/2030' } },
    );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    expect(
      within(formulario).getByText(
        'A data final da repetição precisa ser igual ou posterior à data do evento.',
      ),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('POST')).toHaveLength(0);
  });

  it('preserva a chave de idempotência e o corpo no reenvio após falha incerta', async () => {
    definirCategoriaCompartilhada('masc_base');
    cenario.falharPrimeiraCriacaoComRede = true;
    const usuario = userEvent.setup();
    const vista = renderizarNovoEvento();
    const formulario = await abrirNovoEvento();
    await preencherPublicacao(formulario, usuario, 'Jogo de reenvio');
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    expect(
      await within(formulario).findByText(
        'Não foi possível confirmar a publicação do evento. O rascunho foi preservado; tente novamente para reenviar a mesma tentativa.',
      ),
    ).toBeInTheDocument();
    // O rascunho fica travado: o retry reenvia a tentativa congelada.
    expect(within(formulario).getByLabelText('Título')).toBeDisabled();

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Tentar novamente' }),
    );

    await screen.findByText('Evento publicado na agenda.');
    const posts = chamadasDeMetodo('POST');
    expect(posts).toHaveLength(2);
    const chaves = posts.map(
      (post) => new Headers(post.init?.headers).get('Idempotency-Key'),
    );
    expect(chaves[0]).toBeTruthy();
    expect(chaves[1]).toBe(chaves[0]);
    expect(String(posts[1]?.init?.body)).toBe(String(posts[0]?.init?.body));
    await waitFor(() =>
      expect(navegacao.empurradoPara).toBe('/admin/agenda'),
    );
    vista.unmount();
    renderizarAgenda();
    expect(
      await screen.findAllByRole('heading', { name: 'Jogo de reenvio' }),
    ).toHaveLength(1);
  });

  it('uma rejeição inequívoca da criação libera um novo envio com nova chave', async () => {
    definirCategoriaCompartilhada('masc_base');
    cenario.rejeitarCriacao = true;
    const usuario = userEvent.setup();
    renderizarNovoEvento();
    const formulario = await abrirNovoEvento();
    await preencherPublicacao(formulario, usuario, 'Tentativa recusada');
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    expect(
      await within(formulario).findByText(
        'Não foi possível publicar o evento. Confira os dados e tente novamente.',
      ),
    ).toBeInTheDocument();
    expect(within(formulario).getByLabelText('Título')).not.toBeDisabled();

    cenario.rejeitarCriacao = false;
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    await screen.findByText('Evento publicado na agenda.');
    const posts = chamadasDeMetodo('POST');
    expect(posts).toHaveLength(2);
    const chaves = posts.map(
      (post) => new Headers(post.init?.headers).get('Idempotency-Key'),
    );
    expect(chaves[0]).toBeTruthy();
    expect(chaves[1]).not.toBe(chaves[0]);
    await waitFor(() =>
      expect(navegacao.empurradoPara).toBe('/admin/agenda'),
    );
  });

  it('edita uma ocorrência preservando a audiência, sem categoria nem repetição no PATCH', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarAgenda();
    await screen.findByRole('heading', { name: 'Amistoso contra o rival' });

    await usuario.click(
      screen.getByRole('button', { name: 'Editar evento Amistoso contra o rival' }),
    );
    const formulario = await abrirFormulario('Editar evento');

    // Audiência aparece como texto fixo; não há seletor nem data final.
    expect(
      within(formulario).queryByLabelText('Mostrar para'),
    ).not.toBeInTheDocument();
    expect(within(formulario).getByText(/Mostrar para:/)).toBeInTheDocument();
    expect(within(formulario).getByText(/Masculino Base/)).toBeInTheDocument();
    expect(
      within(formulario).queryByLabelText('Repetir semanalmente até (opcional)'),
    ).not.toBeInTheDocument();
    expect(
      within(formulario).getByRole('button', { name: 'Amistoso' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(within(formulario).getByLabelText('Data')).toHaveValue('10/01/2030');
    expect(within(formulario).getByLabelText('Horário')).toHaveValue('19h00');

    const local = within(formulario).getByLabelText('Local');
    await usuario.clear(local);
    await usuario.type(local, 'Ginásio novo');
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );

    await screen.findByText('Evento atualizado.');
    const [patch] = chamadasDeMetodo('PATCH');
    expect(patch).toBeDefined();
    expect(urlDaChamada(patch!).pathname).toBe(
      `/api/admin/agenda/eventos/${EVENTO_DA_CATEGORIA.id}`,
    );
    const corpo = corpoDaChamada(patch!);
    expect(corpo).toEqual({
      tipo: 'friendly',
      titulo: 'Amistoso contra o rival',
      data: '2030-01-10',
      hora: '19:00',
      local: 'Ginásio novo',
      descricao: 'Chegar 30 min antes',
      revisao: 3,
    });
    expect(corpo).not.toHaveProperty('category_id');
    expect(corpo).not.toHaveProperty('repetir_ate');

    const cartao = await screen.findByRole('article', {
      name: 'Amistoso contra o rival',
    });
    expect(within(cartao).getByText('Ginásio novo')).toBeInTheDocument();
    expect(within(cartao).getByText('Masculino Base')).toBeInTheDocument();
  });

  it('recupera o conflito de edição atualizando o evento', async () => {
    definirCategoriaCompartilhada('masc_base');
    cenario.conflitarEdicao = true;
    const usuario = userEvent.setup();
    renderizarAgenda();
    await screen.findByRole('heading', { name: 'Amistoso contra o rival' });

    await usuario.click(
      screen.getByRole('button', { name: 'Editar evento Amistoso contra o rival' }),
    );
    const formulario = await abrirFormulario('Editar evento');
    const local = within(formulario).getByLabelText('Local');
    await usuario.clear(local);
    await usuario.type(local, 'Ginásio tentado');
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(
      await within(formulario).findByText(
        'O evento mudou desde a abertura. Atualize o evento para ver a revisão atual antes de editar de novo.',
      ),
    ).toBeInTheDocument();
    expect(
      within(formulario).queryByRole('button', { name: 'Salvar alterações' }),
    ).not.toBeInTheDocument();

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Atualizar evento' }),
    );

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await screen.findByRole('heading', { name: 'Amistoso remarcado pelo rival' });
    const [patch] = chamadasDeMetodo('PATCH');
    expect(corpoDaChamada(patch!).revisao).toBe(3);
  });

  it('só cancela depois da confirmação, com a revisão capturada, e marca a ocorrência', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarAgenda();
    await screen.findByRole('heading', { name: 'Amistoso contra o rival' });

    await usuario.click(
      screen.getByRole('button', { name: 'Cancelar evento Amistoso contra o rival' }),
    );
    const confirmacao = await abrirFormulario('Cancelar evento');
    expect(
      within(confirmacao).getByText(/Cancelar o evento/),
    ).toBeInTheDocument();
    expect(chamadasDeCancelamento()).toHaveLength(0);

    // Voltar fecha sem cancelar nada.
    await usuario.click(within(confirmacao).getByRole('button', { name: 'Voltar' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(chamadasDeCancelamento()).toHaveLength(0);

    await usuario.click(
      screen.getByRole('button', { name: 'Cancelar evento Amistoso contra o rival' }),
    );
    const confirmacaoDeNovo = await abrirFormulario('Cancelar evento');
    await usuario.click(
      within(confirmacaoDeNovo).getByRole('button', { name: 'Cancelar evento' }),
    );

    await screen.findByText('Evento cancelado.');
    const [cancelamento] = chamadasDeCancelamento();
    expect(cancelamento).toBeDefined();
    expect(urlDaChamada(cancelamento!).pathname).toBe(
      `/api/admin/agenda/eventos/${EVENTO_DA_CATEGORIA.id}/cancelamento`,
    );
    expect(corpoDaChamada(cancelamento!)).toEqual({ revisao: 3 });

    const cartao = await screen.findByRole('article', {
      name: 'Amistoso contra o rival',
    });
    expect(within(cartao).getByText('Cancelado')).toBeInTheDocument();
    expect(
      within(cartao).queryByRole('button', { name: /Editar evento/ }),
    ).not.toBeInTheDocument();
    // As demais ocorrências continuam na gestão.
    expect(screen.getByText('Confraternização do clube')).toBeInTheDocument();
  });

  it('recupera o conflito de cancelamento atualizando o evento', async () => {
    definirCategoriaCompartilhada('masc_base');
    cenario.conflitarCancelamento = true;
    const usuario = userEvent.setup();
    renderizarAgenda();
    await screen.findByRole('heading', { name: 'Amistoso contra o rival' });

    await usuario.click(
      screen.getByRole('button', { name: 'Cancelar evento Amistoso contra o rival' }),
    );
    const confirmacao = await abrirFormulario('Cancelar evento');
    await usuario.click(
      within(confirmacao).getByRole('button', { name: 'Cancelar evento' }),
    );

    expect(
      await within(confirmacao).findByText(
        'O evento mudou desde a abertura da confirmação. Atualize o evento para ver a revisão atual antes de cancelar de novo.',
      ),
    ).toBeInTheDocument();

    await usuario.click(
      within(confirmacao).getByRole('button', { name: 'Atualizar evento' }),
    );

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(chamadasDeCancelamento()).toHaveLength(1));
    expect(corpoDaChamada(chamadasDeCancelamento()[0]!)).toEqual({ revisao: 3 });
  });

  it('mostra o estado vazio sem inventar evento', async () => {
    definirCategoriaCompartilhada('masc_base');
    cenario.eventos = [];
    renderizarAgenda();

    await screen.findByText(
      'Nenhum evento nesta categoria. Crie o primeiro evento para publicar na agenda.',
    );
    expect(
      screen.queryByRole('group', { name: 'Eventos da agenda' }),
    ).not.toBeInTheDocument();
  });

  it('oferece nova tentativa quando a lista da categoria falha', async () => {
    definirCategoriaCompartilhada('masc_base');
    cenario.falharLista.add('masc_base');
    const usuario = userEvent.setup();
    renderizarAgenda();

    await screen.findByText(
      'Não foi possível carregar os eventos desta categoria.',
    );
    cenario.falharLista.delete('masc_base');
    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    await screen.findByRole('heading', { name: 'Amistoso contra o rival' });
  });
});
