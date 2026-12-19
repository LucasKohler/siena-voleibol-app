import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaginaClube } from '../components/clube/pagina-clube';

// Testes de A18 (spec diretorio-do-clube → "Diretório por categoria
// aprovada"; design D3 e screens/a18-o-clube-membros/OClubeMembros.html):
//
//   - a tela lê GET /api/atleta/clube/membros de mesma origem e sem cache, sem
//     enviar categoria na URL, e apresenta a categoria atual da ficha da
//     sessão sem seletor de outras categorias nem totais fictícios;
//   - o elenco ativo aparece com nome e posições e cada ficha navega para
//     /clube/membros/atleta/{id}; a comissão fica em seção própria e navega
//     para /clube/membros/comissao/{id};
//   - a busca por nome ignora maiúsculas e acentos e o filtro por posição vale
//     para o vínculo principal ou secundário, combinado com a busca;
//   - elenco e comissão vazios têm estados próprios, sem nomes ou totais do
//     protótipo; busca sem correspondência tem estado de ausência e limpeza;
//   - a seção da comissão não é afetada pela busca nem pelo filtro de atletas;
//   - sessão recusada volta ao login sem renderizar dados e sessão sem o papel
//     de atleta ativo mostra o bloqueio.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type AtletaDoClube = {
  id: string;
  name: string;
  primary_position: string;
  secondary_position: string | null;
};

type ComissaoDoClube = {
  id: string;
  name: string;
  function_label: string;
};

type ListaDoClube = {
  category: { id: string; name: string };
  athletes: AtletaDoClube[];
  staff: ComissaoDoClube[];
  total_membros_clube: number;
  cidade: string;
  ano_fundacao: number;
};

type Chamada = { url: string; init?: RequestInit };

const ID_DE_JOAO = '11111111-1111-4111-8111-111111111111';
const ID_DE_RAFAEL = '22222222-2222-4222-8222-222222222222';
const ID_DE_BRUNO = '33333333-3333-4333-8333-333333333333';
const ID_DA_COMISSAO = '44444444-4444-4444-8444-444444444444';

const CATEGORIA = {
  id: 'masc_comp',
  name: 'Masculino Competição',
};

function atleta(
  sobrescritas: Partial<AtletaDoClube> = {},
): AtletaDoClube {
  return {
    id: ID_DE_JOAO,
    name: 'João Pedro',
    primary_position: 'Levantador',
    secondary_position: 'Central',
    ...sobrescritas,
  };
}

const ELENCO: AtletaDoClube[] = [
  atleta(),
  atleta({
    id: ID_DE_RAFAEL,
    name: 'Rafael Lima',
    primary_position: 'Ponteiro',
    secondary_position: null,
  }),
  atleta({
    id: ID_DE_BRUNO,
    name: 'Bruno Reis',
    primary_position: 'Central',
    secondary_position: 'Oposto',
  }),
];

const COMISSAO: ComissaoDoClube[] = [
  {
    id: ID_DA_COMISSAO,
    name: 'Jhon Santos',
    function_label: 'Técnico',
  },
];

const FICHA_DO_JOAO = {
  id: ID_DE_JOAO,
  name: 'João Pedro',
  category: CATEGORIA,
  primary_position: 'Levantador',
  secondary_position: 'Central',
  jersey_number: 7,
  birth_day: 12,
  birth_month: 4,
  has_whatsapp_contact: true,
  frequencia_treinos_percentual: 91,
  total_convocacoes: 6,
  ano_entrada: 2019,
};

const FICHA_DA_COMISSAO = {
  id: ID_DA_COMISSAO,
  name: 'Jhon Santos',
  category: CATEGORIA,
  function_label: 'Técnico',
  ano_entrada: 2022,
};

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  status: 200,
  lista: {
    category: { id: 'masc_comp', name: 'Masculino Competição' },
    athletes: [] as unknown[],
    staff: [] as unknown[],
    total_membros_clube: 0,
    cidade: '',
    ano_fundacao: 0,
  },
  chamadas: [] as Chamada[],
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
  usePathname: () => '/clube',
}));

function responderLista(sobrescritas: Partial<ListaDoClube> = {}) {
  cenario.lista = {
    category: CATEGORIA,
    athletes: ELENCO,
    staff: COMISSAO,
    total_membros_clube: 12,
    cidade: 'Porto Alegre',
    ano_fundacao: 2000,
    ...sobrescritas,
  };
}

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.status = 200;
  cenario.chamadas.length = 0;
  responderLista();

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (
        url.pathname === '/api/atleta/clube/membros' &&
        metodo === 'GET'
      ) {
        return new Response(
          cenario.status === 200 ? JSON.stringify(cenario.lista) : null,
          {
            status: cenario.status,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (
        metodo === 'GET' &&
        url.pathname.startsWith('/api/atleta/clube/membros/')
      ) {
        const ficha =
          url.pathname ===
          `/api/atleta/clube/membros/atleta/${ID_DE_JOAO}`
            ? FICHA_DO_JOAO
            : url.pathname ===
                `/api/atleta/clube/membros/comissao/${ID_DA_COMISSAO}`
              ? FICHA_DA_COMISSAO
              : null;
        if (ficha === null) {
          return new Response(
            JSON.stringify({ error: 'not_found', message: 'membro não encontrado' }),
            {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        return new Response(JSON.stringify({ member: ficha }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(
        `chamada inesperada em A18: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('A18 · O Clube — membros', () => {
  it('mostra no cabeçalho institucional a cidade, a fundação e o total de membros da API', async () => {
    responderLista({
      cidade: 'Porto Alegre',
      ano_fundacao: 2000,
      total_membros_clube: 27,
    });
    render(<PaginaClube />);

    const institucional = await screen.findByText(
      /Porto Alegre · desde 2000 · 27 membros/,
    );
    expect(institucional).toBeInTheDocument();

    // O cabeçalho institucional vem antes da busca, do filtro e das seções.
    const busca = screen.getByLabelText('Buscar atleta');
    expect(
      institucional.compareDocumentPosition(busca) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Comissão técnica' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Atletas' }),
    ).toBeInTheDocument();
  });

  it('não trunca nomes completos de atletas nem da comissão', async () => {
    const nomeDaAtleta = 'Maria Eduarda Albuquerque dos Santos';
    const nomeDaComissao = 'Alexandre Bernardes de Souza';
    responderLista({
      athletes: [atleta({ name: nomeDaAtleta })],
      staff: [
        {
          id: ID_DA_COMISSAO,
          name: nomeDaComissao,
          function_label: 'Técnico principal',
        },
      ],
    });
    render(<PaginaClube />);

    const nomeAtleta = await screen.findByText(nomeDaAtleta);
    const nomeComissao = screen.getByText(nomeDaComissao);

    for (const nome of [nomeAtleta, nomeComissao]) {
      let atual: HTMLElement | null = nome;
      while (atual !== null) {
        expect(atual.className).not.toMatch(/\btruncate\b/);
        expect(atual.className).not.toMatch(/\bline-clamp-\d/);
        expect(atual.className).not.toMatch(/\bwhitespace-nowrap\b/);
        atual = atual.parentElement;
      }
    }
  });

  it('abre a ficha do atleta em BottomSheet ao tocar no card sem sair do diretório', async () => {
    const usuario = userEvent.setup();
    render(<PaginaClube />);

    const card = await screen.findByRole('link', { name: /João Pedro/ });
    await usuario.click(card);

    const dialogo = await screen.findByRole('dialog');
    expect(
      await within(dialogo).findByRole('heading', {
        level: 1,
        name: 'João Pedro',
      }),
    ).toBeInTheDocument();
    expect(within(dialogo).getByText('Aniversário em 12/04')).toBeInTheDocument();
    expect(within(dialogo).getByText('91%')).toBeInTheDocument();
    expect(within(dialogo).getByText('Frequência')).toBeInTheDocument();
    expect(within(dialogo).getByText('6')).toBeInTheDocument();
    expect(within(dialogo).getByText('Convocações')).toBeInTheDocument();
    expect(within(dialogo).getByText('2019')).toBeInTheDocument();
    expect(within(dialogo).getByText(/No Siena desde/i)).toBeInTheDocument();
    expect(
      within(dialogo).getByRole('link', {
        name: /Mandar mensagem no WhatsApp/,
      }),
    ).toHaveAttribute(
      'href',
      `/api/atleta/clube/membros/atleta/${ID_DE_JOAO}/whatsapp`,
    );

    // A ficha no sheet não expõe idade nem ano de nascimento.
    expect(within(dialogo).queryByText(/idade/i)).toBeNull();
    expect(within(dialogo).queryByText(/\b(198\d|199\d)\b/)).toBeNull();
    expect(within(dialogo).getByText(/\d{2}\/\d{2}/)).toBeInTheDocument();
    expect(dialogo.textContent).not.toMatch(/\d{2}\/\d{2}\/\d{4}/);

    // O diretório permanece por baixo e fechar o sheet volta a ele.
    expect(
      screen.getByRole('heading', { name: 'Comissão técnica' }),
    ).toBeInTheDocument();
    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Fechar' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(
      screen.getByRole('link', { name: /João Pedro/ }),
    ).toBeInTheDocument();
  });

  it('fecha a ficha pelo voltar do histórico preservando busca e filtro', async () => {
    window.history.replaceState(null, '', '/clube');
    const usuario = userEvent.setup();
    render(<PaginaClube />);

    await screen.findByText('João Pedro');
    await usuario.type(screen.getByLabelText('Buscar atleta'), 'JOAO');
    await usuario.click(screen.getByRole('button', { name: 'Levantador' }));
    expect(await screen.findByText('1 de 3')).toBeInTheDocument();
    expect(screen.getByLabelText('Buscar atleta')).toHaveValue('JOAO');

    const estadoAntes = window.history.state;
    await usuario.click(screen.getByRole('link', { name: /João Pedro/ }));
    const dialogo = await screen.findByRole('dialog');
    await within(dialogo).findByRole('heading', {
      level: 1,
      name: 'João Pedro',
    });
    expect(window.history.state).not.toEqual(estadoAntes);

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByLabelText('Buscar atleta')).toHaveValue('JOAO');
    expect(
      screen.getByRole('button', { name: 'Levantador' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1 de 3')).toBeInTheDocument();
  });

  it('reabre a mesma ficha ao avançar no histórico depois de voltar', async () => {
    window.history.replaceState(null, '', '/clube');
    const usuario = userEvent.setup();
    render(<PaginaClube />);

    await usuario.click(
      await screen.findByRole('link', { name: /João Pedro/ }),
    );
    const dialogo = await screen.findByRole('dialog');
    await within(dialogo).findByRole('heading', {
      level: 1,
      name: 'João Pedro',
    });

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    await act(async () => {
      window.history.forward();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const reaberto = await screen.findByRole('dialog');
    expect(
      await within(reaberto).findByRole('heading', {
        level: 1,
        name: 'João Pedro',
      }),
    ).toBeInTheDocument();
  });

  it('sincroniza o histórico ao fechar a ficha pela UI', async () => {
    window.history.replaceState(null, '', '/clube');
    const estadoInicial = window.history.state;
    const voltarNoHistorico = vi.spyOn(window.history, 'back');
    const usuario = userEvent.setup();
    render(<PaginaClube />);

    await usuario.click(
      await screen.findByRole('link', { name: /João Pedro/ }),
    );
    const dialogo = await screen.findByRole('dialog');
    await within(dialogo).findByRole('heading', {
      level: 1,
      name: 'João Pedro',
    });
    expect(window.history.state).not.toEqual(estadoInicial);

    await usuario.click(
      within(dialogo).getByRole('button', { name: 'Fechar' }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(voltarNoHistorico).toHaveBeenCalledTimes(1);
      expect(window.history.state).toEqual(estadoInicial);
    });
    voltarNoHistorico.mockRestore();
  });

  it('abre a ficha da comissão em BottomSheet ao tocar no card', async () => {
    const usuario = userEvent.setup();
    render(<PaginaClube />);

    await usuario.click(
      await screen.findByRole('link', { name: /Jhon Santos/ }),
    );

    const dialogo = await screen.findByRole('dialog');
    expect(
      await within(dialogo).findByRole('heading', {
        level: 1,
        name: 'Jhon Santos',
      }),
    ).toBeInTheDocument();
    expect(within(dialogo).getByText('Técnico')).toBeInTheDocument();
    expect(within(dialogo).getByText('2022')).toBeInTheDocument();
    expect(within(dialogo).getByText(/No Siena desde/i)).toBeInTheDocument();
    expect(
      within(dialogo).queryByRole('link', { name: /WhatsApp/ }),
    ).toBeNull();
  });

  it('mostra a categoria atual, o elenco e a comissão sem seletor de categorias', async () => {
    render(<PaginaClube />);

    expect(
      await screen.findByRole('heading', { name: 'A.E. Siena Voleibol' }),
    ).toBeInTheDocument();

    const categoriaAtual = await screen.findByText(/categoria atual/i);
    expect(categoriaAtual).toHaveTextContent('Masculino Competição');

    const joao = screen.getByRole('link', { name: /João Pedro/ });
    expect(joao).toHaveAttribute(
      'href',
      `/clube/membros/atleta/${ID_DE_JOAO}`,
    );
    expect(screen.getByRole('link', { name: /Rafael Lima/ })).toHaveAttribute(
      'href',
      `/clube/membros/atleta/${ID_DE_RAFAEL}`,
    );

    expect(
      screen.getByRole('heading', { name: 'Comissão técnica' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Jhon Santos/ }),
    ).toHaveAttribute('href', `/clube/membros/comissao/${ID_DA_COMISSAO}`);
    expect(screen.getByText('Técnico')).toBeInTheDocument();

    // A categoria vem do recorte da API; não há seletor de outras categorias
    // nem totais do protótipo.
    expect(screen.queryByText('Feminino Base')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText(/64 membros/i)).toBeNull();
  });

  it('pede a listagem de mesma origem, sem categoria no pedido e sem cache', async () => {
    render(<PaginaClube />);
    await screen.findByText('João Pedro');

    const chamada = cenario.chamadas.find(
      (item) =>
        urlDaChamada(item).pathname === '/api/atleta/clube/membros',
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A18 não consultou a listagem do Clube');
    }

    const url = urlDaChamada(chamada);
    expect(url.search).toBe('');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('busca por nome sem diferenciar maiúsculas nem acentos', async () => {
    const usuario = userEvent.setup();
    render(<PaginaClube />);
    await screen.findByText('João Pedro');

    await usuario.type(screen.getByLabelText('Buscar atleta'), 'JOAO');

    expect(await screen.findByText('1 de 3')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /João Pedro/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Rafael Lima/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Bruno Reis/ })).toBeNull();
  });

  it('filtra pela posição principal ou secundária e combina com a busca', async () => {
    const usuario = userEvent.setup();
    render(<PaginaClube />);
    await screen.findByText('Bruno Reis');

    await usuario.click(screen.getByRole('button', { name: 'Central' }));

    expect(
      screen.getByRole('button', { name: 'Central' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('2 de 3')).toBeInTheDocument();
    // João entra pela posição secundária; Bruno, pela principal.
    expect(
      screen.getByRole('link', { name: /João Pedro/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Bruno Reis/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Rafael Lima/ })).toBeNull();

    await usuario.type(screen.getByLabelText('Buscar atleta'), 'Rafael');
    expect(
      await screen.findByText('Nenhum atleta encontrado para esta busca.'),
    ).toBeInTheDocument();
    expect(await screen.findByText('0 de 3')).toBeInTheDocument();

    // A comissão tem seção própria e permanece independente do filtro.
    expect(
      screen.getByRole('link', { name: /Jhon Santos/ }),
    ).toBeInTheDocument();

    await usuario.click(
      screen.getByRole('button', { name: 'Limpar busca e filtro' }),
    );
    expect(await screen.findByText('3 de 3')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Rafael Lima/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Central' }),
    ).toHaveAttribute('aria-pressed', 'false');
  });

  it('mostra os vazios de elenco e de comissão sem fichas fictícias', async () => {
    responderLista({ athletes: [], staff: [] });
    render(<PaginaClube />);

    expect(
      await screen.findByText('Nenhum atleta ativo nesta categoria.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Comissão técnica ainda não cadastrada nesta categoria.',
      ),
    ).toBeInTheDocument();

    // Só o retorno para Início é um link; não há ficha para abrir.
    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/inicio']);
  });

  it('sessão recusada volta ao login sem renderizar o elenco', async () => {
    cenario.status = 401;
    render(<PaginaClube />);

    await waitFor(() => {
      expect(cenario.substituidoPor).toBe('/login');
    });
    expect(screen.queryByText('João Pedro')).toBeNull();
    expect(screen.queryByText('Jhon Santos')).toBeNull();
  });

  it('sessão sem o papel de atleta ativo apresenta o bloqueio', async () => {
    cenario.status = 403;
    render(<PaginaClube />);

    expect(
      await screen.findByText('Acesso restrito ao Clube'),
    ).toBeInTheDocument();
    expect(screen.queryByText('João Pedro')).toBeNull();
    expect(screen.queryByText('Jhon Santos')).toBeNull();
  });
});
