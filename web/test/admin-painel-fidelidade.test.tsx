import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminCadastros from '../app/admin/cadastros/page';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaAdminPainel } from '../components/admin/pagina-admin-painel';
import {
  lerLinhasDoPainel,
  lerPainelDoAdmin,
} from '../components/admin/painel-api';

// Fidelidade visual de B01 e B02 ao protótipo Google Stitch
// (screens/b01-admin-painel e screens/b02-admin-cadastros), preservando as
// regras de negócio de painel-administrativo e gestao-de-cadastros:
//   - seletor de categorias em linha única rolável, sem quebrar rótulos;
//   - leitura opcional dos novos indicadores de GET /api/admin/painel com
//     retrocompatibilidade quando os campos são omitidos;
//   - indicadores da categoria, presença média com fallback quando null e
//     valor em aberto em R$;
//   - grade "Lançar" com os quatro atalhos do fluxo administrativo;
//   - bloco "Próximos" filtrado pela categoria selecionada (ou "all"), com
//     data e hora brasileiras e estado vazio claro;
//   - B02 com busca de recuperação assistida (A20), abas, cartões e selos de
//     status no padrão visual, mantendo os fluxos existentes.

type Linha = {
  category_id: string;
  name: string;
  active_athletes: number;
  pending_registrations: number;
  pending_receipts: number;
  pending_total: number;
};

type Compromisso = {
  tipo: 'treino' | 'evento' | 'etapa';
  titulo: string;
  inicio: string;
  local?: string;
  categoria_id: string;
};

type Cadastro = {
  user_id: string;
  name: string;
  birth_date: string;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  category_id: string;
  category_name: string;
  status: string;
  revision: number;
  submitted_at: string;
  rejection_reason?: string | null;
};

type Chamada = { url: string; init?: RequestInit };

const CATEGORIAS: Linha[] = [
  {
    category_id: 'masc_comp',
    name: 'Masculino Competição',
    active_athletes: 6,
    pending_registrations: 2,
    pending_receipts: 1,
    pending_total: 3,
  },
  {
    category_id: 'masc_base',
    name: 'Masculino Base',
    active_athletes: 3,
    pending_registrations: 0,
    pending_receipts: 0,
    pending_total: 0,
  },
  {
    category_id: 'fem_comp',
    name: 'Feminino Competição',
    active_athletes: 5,
    pending_registrations: 3,
    pending_receipts: 0,
    pending_total: 3,
  },
  {
    category_id: 'fem_base',
    name: 'Feminino Base',
    active_athletes: 2,
    pending_registrations: 0,
    pending_receipts: 0,
    pending_total: 0,
  },
];

const COMPROMISSOS: Compromisso[] = [
  {
    tipo: 'treino',
    titulo: 'Treino da Competição',
    inicio: '2026-12-10T22:30:00Z',
    local: 'Ginásio Siena',
    categoria_id: 'masc_comp',
  },
  {
    tipo: 'evento',
    titulo: 'Confraternização do clube',
    inicio: '2026-12-12T15:00:00Z',
    categoria_id: 'all',
  },
  {
    tipo: 'etapa',
    titulo: 'Etapa de outra categoria',
    inicio: '2026-12-11T22:00:00Z',
    categoria_id: 'fem_comp',
  },
  {
    tipo: 'etapa',
    titulo: 'Etapa da Base',
    inicio: '2026-12-15T21:00:00Z',
    categoria_id: 'masc_base',
  },
];

function cadastro(sobrescritas: Partial<Cadastro> = {}): Cadastro {
  return {
    user_id: '5f7a1d38-1b7e-4a5c-9a06-0b3f8f3f0d11',
    name: 'Atleta Pendente',
    birth_date: '1999-08-22',
    primary_position: 'Levantador',
    secondary_position: 'Central',
    jersey_number: 7,
    category_id: 'fem_comp',
    category_name: 'Feminino Competição',
    status: 'pending_approval',
    revision: 1,
    submitted_at: '2026-12-07T10:00:00Z',
    rejection_reason: null,
    ...sobrescritas,
  };
}

const cenario = vi.hoisted(() => ({
  linhas: [] as Linha[],
  incluirNovosCampos: true,
  presencaMedia: null as number | null,
  valorEmAberto: 0,
  compromissos: [] as Compromisso[],
  parametros: new URLSearchParams(),
  pendentes: [] as Cadastro[],
  recusados: [] as Cadastro[],
  chamadas: [] as Chamada[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/admin',
  useSearchParams: () => cenario.parametros,
  redirect: vi.fn(),
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  window.localStorage.clear();
  cenario.linhas = CATEGORIAS.map((linha) => ({ ...linha }));
  cenario.incluirNovosCampos = true;
  cenario.presencaMedia = 84;
  cenario.valorEmAberto = 42000;
  cenario.compromissos = COMPROMISSOS.map((item) => ({ ...item }));
  cenario.parametros = new URLSearchParams();
  cenario.pendentes = [cadastro()];
  cenario.recusados = [
    cadastro({
      user_id: 'a0c1d2e3-4567-4890-abcd-ef0123456789',
      name: 'Atleta Recusada',
      status: 'rejected',
      rejection_reason: 'documento ilegível',
    }),
  ];
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const chamada = { url: String(entrada), init };
      cenario.chamadas.push(chamada);
      const url = urlDaChamada(chamada);
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        const corpo: Record<string, unknown> = { categories: cenario.linhas };
        if (cenario.incluirNovosCampos) {
          corpo.presenca_media_percentual = cenario.presencaMedia;
          corpo.valor_em_aberto_centavos = cenario.valorEmAberto;
          corpo.proximos_compromissos = cenario.compromissos;
        }
        return resposta(corpo);
      }
      if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
        return resposta({ notifications: [], unread_count: 0 });
      }
      if (url.pathname === '/api/admin/cadastros' && metodo === 'GET') {
        const filtro = url.searchParams.get('status');
        const registros =
          filtro === 'rejected' ? cenario.recusados : cenario.pendentes;
        return resposta({
          filter: filtro ?? 'pending_approval',
          total: registros.length,
          registrations: registros,
        });
      }
      if (url.pathname === '/api/admin/contas/buscar' && metodo === 'POST') {
        return resposta({
          user_id: 'c1d2e3f4-5678-4901-bcde-f0123456789a',
          name: 'Atleta Buscada',
          status: 'active',
        });
      }
      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }
      throw new Error(`chamada inesperada: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizarPainel() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <PaginaAdminPainel />
    </ProvedorDoAdmin>,
  );
}

function renderizarCadastros() {
  return render(<PaginaAdminCadastros />);
}

describe('painel-api · campos opcionais nulos', () => {
  it('aceita valor em aberto e próximos compromissos nulos com fallback seguro', () => {
    const painel = lerPainelDoAdmin({
      categories: CATEGORIAS,
      presenca_media_percentual: 84,
      valor_em_aberto_centavos: null,
      proximos_compromissos: null,
    });
    expect(painel).not.toBeNull();
    expect(painel?.valorEmAbertoCentavos).toBe(0);
    expect(painel?.proximosCompromissos).toEqual([]);

    const comUndefined = lerPainelDoAdmin({
      categories: CATEGORIAS,
      valor_em_aberto_centavos: undefined,
      proximos_compromissos: undefined,
    });
    expect(comUndefined).not.toBeNull();
    expect(comUndefined?.valorEmAbertoCentavos).toBe(0);
    expect(comUndefined?.proximosCompromissos).toEqual([]);
  });

  it('lerLinhasDoPainel lê as categorias sem depender dos campos opcionais de B01', () => {
    expect(
      lerLinhasDoPainel({
        categories: CATEGORIAS,
        valor_em_aberto_centavos: null,
        proximos_compromissos: null,
      }),
    ).toHaveLength(CATEGORIAS.length);

    const linhas = lerLinhasDoPainel({
      categories: CATEGORIAS,
      presenca_media_percentual: 'inválida',
      valor_em_aberto_centavos: 'inválido',
      proximos_compromissos: 'não é lista',
    });
    expect(linhas?.map((linha) => linha.id)).toEqual(
      CATEGORIAS.map((linha) => linha.category_id),
    );
  });
});

describe('B01 · fidelidade visual ao Stitch', () => {
  it('mantém o seletor de categorias em linha única rolável sem quebrar rótulos', async () => {
    renderizarPainel();

    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    expect(seletor.className.split(' ')).toEqual(
      expect.arrayContaining(['flex-nowrap', 'overflow-x-auto']),
    );

    const botoes = within(seletor).getAllByRole('button');
    expect(botoes).toHaveLength(4);
    for (const botao of botoes) {
      expect(botao.className.split(' ')).toEqual(
        expect.arrayContaining(['shrink-0', 'whitespace-nowrap']),
      );
    }
  });

  it('exibe atletas ativos, pendências, presença média e valor em aberto em R$', async () => {
    renderizarPainel();

    const resumo = await screen.findByLabelText(
      'Resumo de Masculino Competição',
    );
    expect(within(resumo).getByText('6')).toBeInTheDocument();
    expect(within(resumo).getByText('Atletas ativos')).toBeInTheDocument();
    expect(within(resumo).getByText('2')).toBeInTheDocument();
    expect(within(resumo).getByText('Cadastros pendentes')).toBeInTheDocument();
    expect(within(resumo).getByText('Presença média')).toBeInTheDocument();
    expect(within(resumo).getByText('84%')).toBeInTheDocument();
    expect(within(resumo).getByText(/Valor em aberto/i)).toBeInTheDocument();
    expect(within(resumo).getByText(/R\$\s*420,00/)).toBeInTheDocument();
  });

  it('indica que presença média e valor em aberto são indicadores gerais do clube', async () => {
    renderizarPainel();

    const resumo = await screen.findByLabelText(
      'Resumo de Masculino Competição',
    );
    expect(within(resumo).getAllByText(/Geral do clube/i)).toHaveLength(2);
    expect(
      within(resumo).getByText(/Geral do clube.*treinos encerrados/i),
    ).toBeInTheDocument();
    expect(
      within(resumo).getByText(/Geral do clube.*Valor em aberto/i),
    ).toBeInTheDocument();
  });

  it('usa fallback seguro quando a presença é null e os campos novos são omitidos', async () => {
    cenario.incluirNovosCampos = false;
    renderizarPainel();

    const resumo = await screen.findByLabelText(
      'Resumo de Masculino Competição',
    );
    expect(within(resumo).getByText('Presença média')).toBeInTheDocument();
    expect(within(resumo).getByText('Sem dados')).toBeInTheDocument();
    expect(within(resumo).queryByText(/NaN|% null/i)).toBeNull();
    expect(within(resumo).getByText(/R\$\s*0,00/)).toBeInTheDocument();
    expect(
      screen.getByText(/nenhum compromisso próximo/i),
    ).toBeInTheDocument();
  });

  it('oferece a grade Lançar com os quatro atalhos e espaçamento inferior seguro', async () => {
    renderizarPainel();
    await screen.findByRole('group', { name: 'Categorias' });

    const main = screen.getByRole('main');
    expect(main.className.split(' ')).toContain('pb-24');

    const titulo = screen.getByRole('heading', { level: 2, name: 'Lançar' });
    const grade = titulo.closest('section');
    expect(grade).not.toBeNull();
    if (grade === null) {
      throw new Error('grade Lançar não encontrada');
    }

    const atalhos: Array<[RegExp, string]> = [
      [/Novo treino/i, '/admin/treinos'],
      [/Lançar etapa/i, '/admin/etapas'],
      [/Nova cobrança/i, '/admin/financeiro/nova-cobranca'],
      [/Novo evento/i, '/admin/agenda/novo-evento'],
    ];
    for (const [nome, destino] of atalhos) {
      const link = within(grade).getByRole('link', { name: nome });
      expect(link).toHaveAttribute('href', destino);
      expect(link.className.split(' ')).toContain('rounded-md');
    }

    const sair = screen.getByRole('button', { name: 'Sair da conta' });
    expect(sair.className.split(' ')).toContain('rounded-md');
  });

  it('filtra o bloco Próximos pela categoria selecionada e formata data e hora no padrão brasileiro', async () => {
    const usuario = userEvent.setup();
    renderizarPainel();

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Próximos da Masculino Competição',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Treino da Competição')).toBeInTheDocument();
    expect(screen.getByText('Confraternização do clube')).toBeInTheDocument();
    expect(screen.getByText(/10\/12\/2026.*19h30/)).toBeInTheDocument();
    expect(screen.getByText(/12\/12\/2026.*12h00/)).toBeInTheDocument();
    expect(screen.queryByText('Etapa de outra categoria')).toBeNull();
    expect(screen.queryByText('Etapa da Base')).toBeNull();

    const seletor = screen.getByRole('group', { name: 'Categorias' });
    await usuario.click(
      within(seletor).getByRole('button', { name: 'Feminino Competição' }),
    );

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Próximos da Feminino Competição',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Etapa de outra categoria')).toBeInTheDocument();
    expect(screen.getByText('Confraternização do clube')).toBeInTheDocument();
    expect(screen.queryByText('Treino da Competição')).toBeNull();
  });

  it('mostra estado vazio claro quando a categoria não tem compromissos futuros', async () => {
    cenario.compromissos = [
      {
        tipo: 'etapa',
        titulo: 'Etapa de outra categoria',
        inicio: '2026-12-11T22:00:00Z',
        categoria_id: 'fem_comp',
      },
    ];
    renderizarPainel();

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Próximos da Masculino Competição',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/nenhum compromisso próximo/i),
    ).toBeInTheDocument();
    expect(screen.queryByText('Etapa de outra categoria')).toBeNull();
  });

  it('limita o bloco Próximos a no máximo 3 compromissos após filtrar', async () => {
    cenario.compromissos = [
      {
        tipo: 'treino',
        titulo: 'Compromisso 1',
        inicio: '2026-12-10T22:30:00Z',
        categoria_id: 'masc_comp',
      },
      {
        tipo: 'evento',
        titulo: 'Compromisso 2',
        inicio: '2026-12-11T22:30:00Z',
        categoria_id: 'all',
      },
      {
        tipo: 'etapa',
        titulo: 'Compromisso 3',
        inicio: '2026-12-12T22:30:00Z',
        categoria_id: 'masc_comp',
      },
      {
        tipo: 'treino',
        titulo: 'Compromisso 4',
        inicio: '2026-12-13T22:30:00Z',
        categoria_id: 'masc_comp',
      },
    ];
    renderizarPainel();

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Próximos da Masculino Competição',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('Compromisso 1')).toBeInTheDocument();
    expect(screen.getByText('Compromisso 2')).toBeInTheDocument();
    expect(screen.getByText('Compromisso 3')).toBeInTheDocument();
    expect(screen.queryByText('Compromisso 4')).toBeNull();
  });
});

describe('B02 · fidelidade visual ao Stitch', () => {
  it('preserva busca de recuperação, abas, cartões e selos de status no padrão visual', async () => {
    const usuario = userEvent.setup();
    renderizarCadastros();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Cadastros' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: 'Buscar conta' }),
    ).toBeInTheDocument();

    const pendentes = await screen.findByRole('button', { name: 'Pendentes' });
    const recusadas = screen.getByRole('button', { name: 'Contas recusadas' });
    expect(pendentes).toHaveAttribute('aria-pressed', 'true');
    expect(recusadas).toHaveAttribute('aria-pressed', 'false');

    const artigo = (await screen.findByText('Atleta Pendente')).closest(
      'article',
    );
    expect(artigo).not.toBeNull();
    if (artigo === null) {
      throw new Error('cartão do candidato não encontrado');
    }
    expect(artigo.className.split(' ')).toEqual(
      expect.arrayContaining([
        'rounded-lg',
        'bg-surface-container',
        'border',
        'border-outline',
        'p-space-4',
      ]),
    );
    expect(artigo.textContent).toContain('Declarou:');
    const aprovar = within(artigo).getByRole('button', { name: /Aprovar/i });
    expect(aprovar.className.split(' ')).toEqual(
      expect.arrayContaining(['rounded-md', 'min-h-[44px]', 'bg-sucesso']),
    );
    const recusar = within(artigo).getByRole('button', { name: /Recusar/i });
    expect(recusar.className.split(' ')).toEqual(
      expect.arrayContaining(['rounded-md', 'min-h-[44px]']),
    );
    expect(
      within(artigo).getByRole('button', { name: 'Recuperar acesso' }),
    ).toBeInTheDocument();

    // A busca assistida de A20 continua disponível e mostra o selo de status.
    await usuario.type(
      screen.getByLabelText('E-mail ou telefone'),
      'atleta@example.com',
    );
    await usuario.click(screen.getByRole('button', { name: 'Buscar' }));
    expect(await screen.findByText('Atleta Buscada')).toBeInTheDocument();
    const seloAtiva = screen.getByText('Conta ativa');
    expect(seloAtiva.className.split(' ')).toEqual(
      expect.arrayContaining(['rounded-full', 'font-label', 'bg-sucesso-suave']),
    );

    // A aba de contas recusadas mantém o fluxo e o selo de status.
    await usuario.click(recusadas);
    const artigoRecusado = (
      await screen.findByText('Atleta Recusada')
    ).closest('article');
    expect(artigoRecusado).not.toBeNull();
    if (artigoRecusado === null) {
      throw new Error('cartão da conta recusada não encontrado');
    }
    const seloRecusada = within(artigoRecusado).getByText('Conta recusada');
    expect(seloRecusada.className.split(' ')).toEqual(
      expect.arrayContaining(['rounded-full', 'font-label', 'bg-carmim-100']),
    );
    expect(
      within(artigoRecusado).getByRole('button', { name: 'Recuperar acesso' }),
    ).toBeInTheDocument();
  });
});
