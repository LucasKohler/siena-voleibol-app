import { render, screen, waitFor } from '@testing-library/react';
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

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  status: 200,
  lista: {
    category: { id: 'masc_comp', name: 'Masculino Competição' },
    athletes: [] as unknown[],
    staff: [] as unknown[],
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

      throw new Error(
        `chamada inesperada em A18: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('A18 · O Clube — membros', () => {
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
