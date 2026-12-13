import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaAdminPainel } from '../components/admin/pagina-admin-painel';

// Testes de B01 (spec painel-administrativo e D6): o painel abre na primeira
// categoria publicada, fixa o seletor no topo, mostra as quatro linhas na
// ordem do catálogo com zeros e badge apenas quando há pendência, atualiza os
// totais ao recuperar o foco, guarda a escolha por conta e encerra a sessão
// pelo mesmo caminho de B02. As respostas da API são sintéticas.
//
// Contrato estendido (change financeiro-pix, tarefa 2.15; esperado de
// 2.16): cada linha ganha `pending_receipts` (envio atual em análise, um
// por cobrança) e `pending_total = pending_registrations +
// pending_receipts`. O badge e a descrição acessível do seletor usam
// `pending_total`; o resumo "Cadastros pendentes" e o atalho para B02 usam
// só `pending_registrations` da categoria selecionada. `pending_receipts`
// ausente é lido como 0 (respostas anteriores seguem válidas), mas
// presente e não numérico invalida a resposta inteira: a tela falha
// fechada, sem painel nem totais.

type Linha = {
  category_id: string;
  name: string;
  active_athletes: number;
  pending_registrations: number;
  pending_receipts: number;
  pending_total: number;
};

const CATALOGO: Linha[] = [
  {
    category_id: 'masc_comp',
    name: 'Masculino Competição',
    active_athletes: 6,
    pending_registrations: 2,
    pending_receipts: 0,
    pending_total: 2,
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

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  chamadas: [] as Chamada[],
  categorias: [] as Linha[],
  statusDoPainel: 200,
  falharUmaVez: false,
  statusDoLogout: 204,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: (destino: string) => {
      cenario.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/admin',
  useSearchParams: () => new URLSearchParams(),
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

beforeEach(() => {
  window.localStorage.clear();
  cenario.substituidoPor = undefined;
  cenario.chamadas.length = 0;
  cenario.categorias = CATALOGO.map((linha) => ({ ...linha }));
  cenario.statusDoPainel = 200;
  cenario.falharUmaVez = false;
  cenario.statusDoLogout = 204;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        if (cenario.falharUmaVez) {
          cenario.falharUmaVez = false;
          return new Response(null, { status: 500 });
        }
        return new Response(
          JSON.stringify({ categories: cenario.categorias }),
          {
            status: cenario.statusDoPainel,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: cenario.statusDoLogout });
      }
      throw new Error(`chamada inesperada em B01: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizarPainel(adminId = 'admin-a') {
  return render(
    <ProvedorDoAdmin adminId={adminId}>
      <PaginaAdminPainel />
    </ProvedorDoAdmin>,
  );
}

async function abrirSeletor() {
  return screen.findByRole('group', { name: 'Categorias' });
}

describe('B01 · painel administrativo', () => {
  it('mostra as quatro categorias na ordem publicada e o resumo da primeira', async () => {
    renderizarPainel();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Painel' }),
    ).toBeInTheDocument();
    const seletor = await abrirSeletor();
    const botoes = within(seletor).getAllByRole('button');

    expect(botoes.map((botao) => botao.getAttribute('aria-label'))).toEqual([
      'Masculino Competição',
      'Masculino Base',
      'Feminino Competição',
      'Feminino Base',
    ]);
    expect(botoes[0]).toHaveAttribute('aria-pressed', 'true');
    expect(botoes[1]).toHaveAttribute('aria-pressed', 'false');

    const resumo = screen.getByLabelText('Resumo de Masculino Competição');
    expect(within(resumo).getByText('6')).toBeInTheDocument();
    expect(within(resumo).getByText('2')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /2 cadastros aguardando você/i }),
    ).toHaveAttribute('href', '/admin/cadastros?category_id=masc_comp');

    // O seletor acompanha a rolagem, como D6 exige.
    const fixo = screen.getByTestId('seletor-sticky');
    expect(fixo.className).toContain('sticky');
    expect(fixo.className).toContain('top-0');
  });

  it('mostra badge só quando a categoria tem pendência', async () => {
    renderizarPainel();
    const seletor = await abrirSeletor();

    expect(within(seletor).getByLabelText('2 pendências')).toBeInTheDocument();
    expect(within(seletor).getByLabelText('3 pendências')).toBeInTheDocument();
    expect(
      within(seletor).queryByLabelText('0 pendências'),
    ).not.toBeInTheDocument();
    const baseFem = within(seletor).getByRole('button', {
      name: 'Feminino Base',
    });
    expect(within(baseFem).queryByLabelText(/pendência/i)).toBeNull();
  });

  it('descreve ativos e pendências mantendo nome, papel e seleção', async () => {
    renderizarPainel();
    const seletor = await abrirSeletor();

    const mascComp = within(seletor).getByRole('button', {
      name: 'Masculino Competição',
    });
    expect(mascComp).toHaveAttribute('aria-pressed', 'true');
    expect(mascComp).toHaveAccessibleDescription(
      '6 atletas ativos e 2 pendências',
    );
    // O badge visual continua só com valor positivo, mesmo quando a descrição
    // acessível anuncia zero pendências.
    expect(within(mascComp).getByLabelText('2 pendências')).toBeInTheDocument();

    const femBase = within(seletor).getByRole('button', {
      name: 'Feminino Base',
    });
    expect(femBase).toHaveAttribute('aria-pressed', 'false');
    expect(femBase).toHaveAccessibleDescription(
      '2 atletas ativos e 0 pendências',
    );
    expect(within(femBase).queryByLabelText(/pendência/i)).toBeNull();
  });

  it('troca a categoria e guarda a escolha pela conta administrativa', async () => {
    const usuario = userEvent.setup();
    const primeira = renderizarPainel('admin-a');

    const seletor = await abrirSeletor();
    await usuario.click(
      within(seletor).getByRole('button', { name: 'Feminino Competição' }),
    );

    expect(
      await screen.findByRole('link', { name: /3 cadastros aguardando você/i }),
    ).toHaveAttribute('href', '/admin/cadastros?category_id=fem_comp');
    expect(
      window.localStorage.getItem(chaveDaCategoriaDoAdmin('admin-a')),
    ).toBe('fem_comp');

    primeira.unmount();

    // Outra conta no mesmo navegador não herda a escolha: sem preferência
    // própria, o painel volta à primeira categoria publicada.
    renderizarPainel('admin-b');
    const segundoSeletor = await abrirSeletor();
    const primeiraCategoria = within(segundoSeletor).getByRole('button', {
      name: 'Masculino Competição',
    });
    expect(primeiraCategoria).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() =>
      expect(
        window.localStorage.getItem(chaveDaCategoriaDoAdmin('admin-b')),
      ).toBe('masc_comp'),
    );
    expect(
      screen.getByRole('link', { name: /2 cadastros aguardando você/i }),
    ).toHaveAttribute('href', '/admin/cadastros?category_id=masc_comp');
  });

  it('acompanha a categoria escolhida em outra aba da mesma conta', async () => {
    renderizarPainel('admin-a');
    const seletor = await abrirSeletor();
    const chave = chaveDaCategoriaDoAdmin('admin-a');

    // O evento storage é o que outra aba da mesma conta entrega; a seleção e
    // o atalho desta aba precisam acompanhar sem recarregar a página.
    window.localStorage.setItem(chave, 'fem_comp');
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: chave, newValue: 'fem_comp' }),
      );
    });

    expect(
      await screen.findByRole('link', {
        name: /3 cadastros aguardando você/i,
      }),
    ).toHaveAttribute('href', '/admin/cadastros?category_id=fem_comp');
    expect(
      within(seletor).getByRole('button', { name: 'Feminino Competição' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('confirma os totais de novo ao recuperar o foco', async () => {
    renderizarPainel();
    await screen.findByRole('link', { name: /2 cadastros aguardando você/i });

    cenario.categorias[0] = {
      ...cenario.categorias[0],
      pending_registrations: 5,
      pending_total: 5,
    };

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(
      await screen.findByRole('link', { name: /5 cadastros aguardando você/i }),
    ).toBeInTheDocument();
    const consultas = cenario.chamadas.filter(
      (chamada) => urlDaChamada(chamada).pathname === '/api/admin/painel',
    );
    expect(consultas).toHaveLength(2);
  });

  it('sessão recusada volta ao login sem renderizar o painel', async () => {
    cenario.statusDoPainel = 401;
    renderizarPainel();

    await waitFor(() => expect(cenario.substituidoPor).toBe('/login'));
    expect(screen.queryByRole('group', { name: 'Categorias' })).toBeNull();
  });

  it('resposta 403 apresenta o bloqueio sem totais', async () => {
    cenario.statusDoPainel = 403;
    renderizarPainel();

    expect(await screen.findByText(/acesso restrito à administração/i)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Categorias' })).toBeNull();
  });

  it('falha recuperável oferece nova tentativa', async () => {
    cenario.falharUmaVez = true;
    renderizarPainel();

    expect(
      await screen.findByRole('heading', {
        name: /não foi possível carregar o painel/i,
      }),
    ).toBeInTheDocument();

    await userEvent.setup().click(
      screen.getByRole('button', { name: /tentar novamente/i }),
    );

    expect(await abrirSeletor()).toBeInTheDocument();
  });

  it('badge soma cadastros e comprovantes; atalho B02 segue só cadastros', async () => {
    // masc_comp: 2 cadastros + 2 comprovantes em análise = badge 4, mas o
    // resumo e o atalho continuam nos 2 cadastros da categoria selecionada
    // (a primeira). fem_comp, sem comprovantes, mantém o badge só de
    // cadastros que já tinha.
    cenario.categorias[0] = {
      ...cenario.categorias[0],
      pending_registrations: 2,
      pending_receipts: 2,
      pending_total: 4,
    };
    renderizarPainel();
    const seletor = await abrirSeletor();

    expect(within(seletor).getByLabelText('4 pendências')).toBeInTheDocument();
    expect(within(seletor).queryByLabelText('2 pendências')).toBeNull();
    expect(within(seletor).getByLabelText('3 pendências')).toBeInTheDocument();
    const mascComp = within(seletor).getByRole('button', {
      name: 'Masculino Competição',
    });
    expect(mascComp).toHaveAccessibleDescription(
      '6 atletas ativos e 4 pendências',
    );

    const resumo = screen.getByLabelText('Resumo de Masculino Competição');
    expect(within(resumo).getByText('2')).toBeInTheDocument();
    expect(within(resumo).getByText('Cadastros pendentes')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /2 cadastros aguardando você/i }),
    ).toHaveAttribute('href', '/admin/cadastros?category_id=masc_comp');
  });

  it('pending_receipts presente mas não numérico falha fechado sem painel', async () => {
    cenario.categorias[0] = {
      ...cenario.categorias[0],
      pending_receipts: '2' as unknown as number,
    };
    renderizarPainel();

    expect(
      await screen.findByRole('heading', {
        name: /não foi possível carregar o painel/i,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Categorias' })).toBeNull();
  });

  it('sai da conta pela mesma origem e volta à entrada', async () => {
    renderizarPainel();
    await abrirSeletor();

    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Sair da conta' }));

    await waitFor(() => {
      const saida = cenario.chamadas.find(
        (chamada) =>
          urlDaChamada(chamada).pathname === '/api/auth/logout' &&
          (chamada.init?.method ?? '').toUpperCase() === 'POST',
      );
      expect(saida).toBeDefined();
    });
    await waitFor(() => expect(cenario.substituidoPor).toBe('/'));
  });
});
