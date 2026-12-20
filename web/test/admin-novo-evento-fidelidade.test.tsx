import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminAgenda from '../app/admin/agenda/page';
import PaginaAdminNovoEvento from '../app/admin/agenda/novo-evento/page';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { ToastProvider } from '../components/ui/toast';

// B08 · fidelidade visual do Admin Novo evento (screens/b08-admin-evento/):
// a criação mora na rota dedicada /admin/agenda/novo-evento em página inteira,
// com cabeçalho de retorno a /admin/agenda, seção clara do formulário e botão
// de publicação visível; a agenda aponta para ela pelo link "Novo evento".
// O formulário preserva os quatro tipos vigentes da API, o select explícito
// de audiência e a descrição opcional, e usa CampoDataBR/CampoHoraBR
// (dd/mm/aaaa e HHhMM) convertendo para as strings ISO civis do payload.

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
  {
    category_id: 'masc_comp',
    name: 'Masculino Competição',
    active_athletes: 18,
    pending_registrations: 0,
    pending_total: 0,
  },
  {
    category_id: 'masc_base',
    name: 'Masculino Base',
    active_athletes: 12,
    pending_registrations: 0,
    pending_total: 0,
  },
  {
    category_id: 'fem_comp',
    name: 'Feminino Competição',
    active_athletes: 15,
    pending_registrations: 0,
    pending_total: 0,
  },
  {
    category_id: 'fem_base',
    name: 'Feminino Base',
    active_athletes: 9,
    pending_registrations: 0,
    pending_total: 0,
  },
];

const navegacao = vi.hoisted(() => ({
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
    usePathname: () => '/admin/agenda/novo-evento',
    useSearchParams: () => new URLSearchParams(),
  };
});

type Cenario = {
  eventos: EventoBruto[];
  chamadas: Chamada[];
  proximoId: number;
  esperaDoPost: Promise<void> | null;
};

function eventoBruto(sobrescrita: Partial<EventoBruto> = {}): EventoBruto {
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

function criarCenario(): Cenario {
  return {
    eventos: [eventoBruto()],
    chamadas: [],
    proximoId: 100,
    esperaDoPost: null,
  };
}

let cenario: Cenario;

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function instanteCivil(data: string, hora: string): string {
  return new Date(`${data}T${hora}:00-03:00`).toISOString();
}

function proximoUuid(): string {
  cenario.proximoId += 1;
  return `00000000-0000-4000-8000-${String(cenario.proximoId).padStart(12, '0')}`;
}

function instalarFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({ url: String(entrada), init });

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
        if (cenario.esperaDoPost !== null) {
          await cenario.esperaDoPost;
        }
        const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >;
        const criado = eventoBruto({
          id: proximoUuid(),
          category_id: String(corpo.category_id ?? ''),
          tipo: String(corpo.tipo ?? ''),
          titulo: String(corpo.titulo ?? ''),
          inicio: instanteCivil(
            String(corpo.data ?? ''),
            String(corpo.hora ?? ''),
          ),
          local: String(corpo.local ?? ''),
          descricao:
            typeof corpo.descricao === 'string' ? corpo.descricao : null,
          revisao: 1,
        });
        cenario.eventos.push(criado);
        return resposta({ eventos: [criado] }, 201);
      }

      throw new Error(`chamada inesperada no novo evento: ${metodo} ${url.pathname}`);
    }),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  navegacao.empurradoPara = undefined;
  navegacao.substituidoPor = undefined;
  cenario = criarCenario();
  instalarFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function definirCategoriaCompartilhada(categoria: string) {
  window.localStorage.setItem(chaveDaCategoriaDoAdmin('admin-a'), categoria);
}

function renderizarNovoEvento() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <PaginaAdminNovoEvento />
    </ProvedorDoAdmin>,
  );
}

function renderizarAgenda() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <PaginaAdminAgenda />
    </ProvedorDoAdmin>,
  );
}

async function abrirFormularioNovoEvento(): Promise<HTMLElement> {
  const campo = await screen.findByLabelText('Título');
  const formulario = campo.closest('form');
  if (formulario === null) {
    throw new Error('formulário de novo evento não encontrado');
  }
  return formulario;
}

function chamadasDePost(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => (chamada.init?.method ?? 'GET').toUpperCase() === 'POST',
  );
}

function corpoDoPost(chamada: Chamada): Record<string, unknown> {
  return JSON.parse(String(chamada.init?.body ?? '{}')) as Record<
    string,
    unknown
  >;
}

describe('B08 · fidelidade do Admin Novo evento', () => {
  it('abre a rota dedicada em página inteira com retorno à agenda, seção do formulário e publicação visível', async () => {
    definirCategoriaCompartilhada('masc_base');
    renderizarNovoEvento();
    const formulario = await abrirFormularioNovoEvento();

    expect(
      screen.getByRole('heading', { level: 1, name: 'Novo evento' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Voltar para a agenda' }),
    ).toHaveAttribute('href', '/admin/agenda');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    const secao = screen.getByRole('region', {
      name: 'Formulário de novo evento',
    });
    expect(secao).toContainElement(formulario);
    const publicar = within(secao).getByRole('button', {
      name: 'Publicar na agenda',
    });
    expect(publicar).toBeVisible();
    expect(publicar).toHaveClass('rounded-md');
    expect(screen.getByRole('main')).toHaveClass('pb-space-8');
  });

  it('exibe em /admin/agenda o link Novo evento apontando para a rota dedicada', async () => {
    definirCategoriaCompartilhada('masc_base');
    renderizarAgenda();

    await screen.findByRole('heading', { name: 'Amistoso contra o rival' });
    const link = screen.getByRole('link', { name: 'Novo evento' });
    expect(link).toHaveAttribute('href', '/admin/agenda/novo-evento');
    expect(
      screen.queryByRole('button', { name: 'Novo evento' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('preserva os quatro tipos vigentes, o select explícito de audiência e a descrição opcional', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarNovoEvento();
    const formulario = await abrirFormularioNovoEvento();

    for (const rotulo of ['Jogo', 'Amistoso', 'Seletiva', 'Confraternização']) {
      expect(
        within(formulario).getByRole('button', { name: rotulo }),
      ).toBeInTheDocument();
    }
    expect(
      within(formulario).getByRole('button', { name: 'Jogo' }),
    ).toHaveAttribute('aria-pressed', 'true');

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Seletiva' }),
    );
    expect(
      within(formulario).getByRole('button', { name: 'Seletiva' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(formulario).getByRole('button', { name: 'Jogo' }),
    ).toHaveAttribute('aria-pressed', 'false');

    const audiencia = within(formulario).getByLabelText(
      'Mostrar para',
    ) as HTMLSelectElement;
    expect(audiencia.value).toBe('masc_base');
    expect(
      within(formulario).getByRole('option', { name: 'Masculino Base' }),
    ).toBeInTheDocument();
    expect(
      within(formulario).getByRole('option', { name: 'Todas as categorias' }),
    ).toBeInTheDocument();

    const descricao = within(formulario).getByLabelText(
      'Descrição (opcional)',
    );
    expect(descricao).toBeInTheDocument();
    expect(descricao).not.toBeRequired();
  });

  it('usa dd/mm/aaaa e HHhMM nos campos e envia o payload ISO para a categoria selecionada', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarNovoEvento();
    const formulario = await abrirFormularioNovoEvento();

    const data = within(formulario).getByLabelText('Data');
    const hora = within(formulario).getByLabelText('Horário');
    expect(data).toHaveAttribute('type', 'text');
    expect(data).toHaveAttribute('placeholder', 'dd/mm/aaaa');
    expect(data).toHaveAttribute('inputmode', 'numeric');
    expect(hora).toHaveAttribute('type', 'text');
    expect(hora).toHaveAttribute('placeholder', 'HHhMM');
    expect(hora).toHaveAttribute('inputmode', 'numeric');

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Amistoso' }),
    );
    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Amistoso de sábado',
    );
    fireEvent.change(data, { target: { value: '01/02/2030' } });
    fireEvent.change(hora, { target: { value: '19h30' } });
    await usuario.type(
      within(formulario).getByLabelText('Local'),
      'Ginásio Siena',
    );

    expect(data).toHaveValue('01/02/2030');
    expect(hora).toHaveValue('19h30');

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    await screen.findByText('Evento publicado na agenda.');
    const posts = chamadasDePost();
    expect(posts).toHaveLength(1);
    const corpo = corpoDoPost(posts[0]!);
    expect(corpo).toEqual({
      category_id: 'masc_base',
      tipo: 'friendly',
      titulo: 'Amistoso de sábado',
      data: '2030-02-01',
      hora: '19:30',
      local: 'Ginásio Siena',
    });
    expect(corpo).not.toHaveProperty('descricao');
    await waitFor(() =>
      expect(navegacao.empurradoPara).toBe('/admin/agenda'),
    );
  });

  it('publica para todas as categorias com repetição semanal e descrição opcional', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarNovoEvento();
    const formulario = await abrirFormularioNovoEvento();

    fireEvent.change(within(formulario).getByLabelText('Mostrar para'), {
      target: { value: 'all' },
    });
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Confraternização' }),
    );
    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Encontro do clube',
    );
    fireEvent.change(within(formulario).getByLabelText('Data'), {
      target: { value: '01/02/2030' },
    });
    fireEvent.change(within(formulario).getByLabelText('Horário'), {
      target: { value: '19h00' },
    });
    await usuario.type(
      within(formulario).getByLabelText('Local'),
      'Sede do clube',
    );
    await usuario.type(
      within(formulario).getByLabelText('Descrição (opcional)'),
      'Traga a família',
    );
    fireEvent.change(
      within(formulario).getByLabelText('Repetir semanalmente até (opcional)'),
      { target: { value: '15/02/2030' } },
    );

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    await screen.findByText('Evento publicado na agenda.');
    const posts = chamadasDePost();
    expect(posts).toHaveLength(1);
    expect(corpoDoPost(posts[0]!)).toEqual({
      category_id: 'all',
      tipo: 'social',
      titulo: 'Encontro do clube',
      data: '2030-02-01',
      hora: '19:00',
      local: 'Sede do clube',
      descricao: 'Traga a família',
      repetir_ate: '2030-02-15',
    });
    await waitFor(() =>
      expect(navegacao.empurradoPara).toBe('/admin/agenda'),
    );
  });

  it('recusa data final de repetição impossível sem chamar a API', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarNovoEvento();
    const formulario = await abrirFormularioNovoEvento();

    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Série com data impossível',
    );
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
    const repeticao = within(formulario).getByLabelText(
      'Repetir semanalmente até (opcional)',
    );
    fireEvent.change(repeticao, { target: { value: '31/02/2030' } });
    expect(repeticao).toHaveValue('31/02/2030');

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    expect(
      within(formulario).getByText(
        'Informe uma data final de repetição válida.',
      ),
    ).toBeInTheDocument();
    expect(chamadasDePost()).toHaveLength(0);
    expect(navegacao.empurradoPara).toBeUndefined();
  });

  it('ignora publicação resolvida depois da desmontagem sem chamar router.push', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    let liberarPost: (() => void) | undefined;
    cenario.esperaDoPost = new Promise<void>((resolve) => {
      liberarPost = resolve;
    });
    const vista = renderizarNovoEvento();
    const formulario = await abrirFormularioNovoEvento();

    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Evento resolvido tarde',
    );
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
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );
    await waitFor(() => expect(chamadasDePost()).toHaveLength(1));

    vista.unmount();
    await act(async () => {
      liberarPost?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(navegacao.empurradoPara).toBeUndefined();
    expect(navegacao.substituidoPor).toBeUndefined();
  });

  it('confirma a publicação com toast persistente quando há ToastProvider', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    render(
      <ProvedorDoAdmin adminId="admin-a">
        <ToastProvider>
          <PaginaAdminNovoEvento />
        </ToastProvider>
      </ProvedorDoAdmin>,
    );
    const formulario = await abrirFormularioNovoEvento();

    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Evento com toast',
    );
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
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    await waitFor(() =>
      expect(navegacao.empurradoPara).toBe('/admin/agenda'),
    );
    const toast = document.querySelector<HTMLElement>('.siena-toast');
    expect(toast).not.toBeNull();
    expect(toast).toHaveTextContent('Evento publicado na agenda.');
  });

  it('recusa data impossível no campo brasileiro sem chamar a API', async () => {
    definirCategoriaCompartilhada('masc_base');
    const usuario = userEvent.setup();
    renderizarNovoEvento();
    const formulario = await abrirFormularioNovoEvento();

    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Data impossível',
    );
    fireEvent.change(within(formulario).getByLabelText('Data'), {
      target: { value: '31/02/2030' },
    });
    fireEvent.change(within(formulario).getByLabelText('Horário'), {
      target: { value: '19h00' },
    });
    await usuario.type(
      within(formulario).getByLabelText('Local'),
      'Ginásio Siena',
    );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Publicar na agenda' }),
    );

    expect(
      within(formulario).getByText('Informe a data do evento.'),
    ).toBeInTheDocument();
    expect(chamadasDePost()).toHaveLength(0);
    expect(navegacao.empurradoPara).toBeUndefined();
  });

  it('exibe na agenda a data e a hora no padrão brasileiro dd/mm/aaaa e HHhMM', async () => {
    definirCategoriaCompartilhada('masc_base');
    renderizarAgenda();

    const cartao = await screen.findByRole('article', {
      name: 'Amistoso contra o rival',
    });
    expect(
      within(cartao).getByText('10/01/2030 · 19h00'),
    ).toBeInTheDocument();
  });
});
