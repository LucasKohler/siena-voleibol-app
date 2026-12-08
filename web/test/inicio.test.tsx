import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import InicioDaCategoria from '../app/(atleta)/inicio/page';
import { CardDaAgenda } from '../components/inicio/cards/card-da-agenda';
import { PaginaInicio } from '../components/inicio/pagina-inicio';

// Testes de A07/A08 (spec inicio-atleta → "Home da categoria aprovada" e
// "Atalhos da Home"; design D2 e screens/a07-inicio-competicao/ e
// screens/a08-inicio-base/):
//
//   - as quatro categorias veem a própria identidade, o naipe e o nível
//     corretos, com a variante Competição (A07) ou Base (A08);
//   - a Home lê GET /api/atleta/inicio de mesma origem, sem cache e sem enviar
//     categoria na URL;
//   - os quatro cards aparecem na ordem estável; as posições sem módulo seguem
//     vazias e o card Próximo treino lê a fonte própria, com estados de
//     carregamento, vazio, disponível com o ID no destino e erro isolado;
//   - o card Próximo treino revalida ao voltar de A13 e atualiza a resposta do
//     mesmo treino;
//   - o sino abre A21, o escudo abre A18 e o resumo abre A22, com alvos de
//     44×44 px;
//   - sessão recusada volta ao login, sessão sem o papel de atleta ativo mostra
//     o bloqueio e uma falha de consulta é distinguível do vazio, com nova
//     tentativa;
//   - o card Agenda só cria link quando o destino continua interno depois da
//     normalização do parser de URL; entrada inválida segue legível sem link.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type CategoriaDaHome = {
  id: string;
  name: string;
  gender: string;
  level: string;
};

type ResumoDaHome = {
  athlete: {
    name: string;
    primary_position: string;
    secondary_position: string | null;
    jersey_number: number | null;
  };
  category: CategoriaDaHome;
};

type Chamada = { url: string; init?: RequestInit };

const ATLETA = {
  name: 'Rafael Moura',
  primary_position: 'Levantador',
  secondary_position: 'Central',
  jersey_number: 7,
};

const TREINO_DA_HOME = {
  id: '11111111-1111-4111-8111-111111111111',
  inicio: '2026-11-18T22:30:00Z',
  fim: '2026-11-19T00:30:00Z',
  local: 'Ginásio Siena · Quadra 1',
  resposta: 'pending' as const,
};

const CATEGORIAS: Array<{
  categoria: CategoriaDaHome;
  variante: 'competicao' | 'base';
  rotulo: string;
  avatar: string;
}> = [
  {
    categoria: {
      id: 'masc_comp',
      name: 'Masculino Competição',
      gender: 'male',
      level: 'competition',
    },
    variante: 'competicao',
    rotulo: 'Competição · Masculino',
    avatar: 'bg-carmim-600',
  },
  {
    categoria: {
      id: 'masc_base',
      name: 'Masculino Base',
      gender: 'male',
      level: 'base',
    },
    variante: 'base',
    rotulo: 'Base · Masculino',
    avatar: 'bg-avatar-petroleo',
  },
  {
    categoria: {
      id: 'fem_comp',
      name: 'Feminino Competição',
      gender: 'female',
      level: 'competition',
    },
    variante: 'competicao',
    rotulo: 'Competição · Feminino',
    avatar: 'bg-carmim-600',
  },
  {
    categoria: {
      id: 'fem_base',
      name: 'Feminino Base',
      gender: 'female',
      level: 'base',
    },
    variante: 'base',
    rotulo: 'Base · Feminino',
    avatar: 'bg-avatar-petroleo',
  },
];

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  status: 200,
  resposta: undefined as unknown,
  proximoStatus: 200,
  proximoResposta: null as unknown,
  notificacoesStatus: 200,
  naoLidas: 0,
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
  usePathname: () => '/inicio',
}));

function responderHome(categoria: CategoriaDaHome): ResumoDaHome {
  return {
    athlete: ATLETA,
    category: categoria,
  };
}

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function chamadasPara(caminho: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => urlDaChamada(chamada).pathname === caminho,
  );
}

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.status = 200;
  cenario.resposta = responderHome(CATEGORIAS[0].categoria);
  cenario.proximoStatus = 200;
  cenario.proximoResposta = null;
  cenario.notificacoesStatus = 200;
  cenario.naoLidas = 0;
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/atleta/inicio' && metodo === 'GET') {
        return new Response(
          cenario.status === 200 ? JSON.stringify(cenario.resposta) : null,
          {
            status: cenario.status,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (url.pathname === '/api/atleta/treinos/proximo' && metodo === 'GET') {
        return new Response(
          cenario.proximoStatus === 200
            ? JSON.stringify(cenario.proximoResposta)
            : null,
          {
            status: cenario.proximoStatus,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
        return new Response(
          cenario.notificacoesStatus === 200
            ? JSON.stringify({
                notifications: [],
                next_cursor: null,
                latest_id: null,
                unread_count: cenario.naoLidas,
              })
            : null,
          {
            status: cenario.notificacoesStatus,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      throw new Error(
        `chamada inesperada na Home: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('A07/A08 · Início', () => {
  it('a rota /inicio monta a Home do atleta', () => {
    const html = renderToStaticMarkup(<InicioDaCategoria />);
    expect(html).toContain('Carregando sua Home');
  });

  it.each(CATEGORIAS)(
    'mostra a identidade e a variante de $categoria.name',
    async ({ categoria, variante, rotulo, avatar }) => {
      cenario.resposta = responderHome(categoria);
      const { container } = render(<PaginaInicio />);

      expect(
        await screen.findByRole('heading', { name: 'Rafael' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'Rafael Moura' }),
      ).toBeInTheDocument();
      expect(screen.getByText(rotulo)).toBeInTheDocument();
      expect(screen.getByText('Levantador · Central · #7')).toBeInTheDocument();

      const resumo = container.querySelector('[data-variante]');
      expect(resumo).not.toBeNull();
      expect(resumo).toHaveAttribute('data-variante', variante);

      const iniciais = screen.getByText('RM');
      expect(iniciais.className.split(' ')).toContain(avatar);
    },
  );

  it('pede o resumo de mesma origem, sem categoria no pedido e sem cache', async () => {
    render(<PaginaInicio />);
    await screen.findByText('Rafael Moura');

    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).pathname === '/api/atleta/inicio',
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A Home não consultou o resumo do atleta');
    }

    expect(urlDaChamada(chamada).search).toBe('');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('mostra os quatro cards na ordem estável, com as posições sem módulo vazias', async () => {
    const { container } = render(<PaginaInicio />);
    await screen.findByText('Rafael Moura');
    await screen.findByText('Nenhum treino para mostrar.');

    const cards = Array.from(container.querySelectorAll('[data-card]'));
    expect(cards.map((card) => card.getAttribute('data-card'))).toEqual([
      'cobrancas',
      'proximo-treino',
      'etapa-aberta',
      'agenda',
    ]);

    expect(
      screen.getByRole('heading', { name: 'Próximo treino' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Etapa aberta' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Cobranças ainda indisponíveis.')).toBeInTheDocument();
    expect(screen.getByText('Nenhum treino para mostrar.')).toBeInTheDocument();
    expect(
      screen.getByText('Nenhuma etapa aberta para mostrar.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Nenhum evento para mostrar.')).toBeInTheDocument();

    // Nada do protótipo é simulado no estado vazio.
    expect(screen.queryByText(/R\$/)).toBeNull();
    expect(screen.queryByText(/Liga Gaúcha/)).toBeNull();
    expect(screen.queryByText(/19h30/)).toBeNull();
    expect(screen.queryByText('Tentar novamente')).toBeNull();
  });

  it('Próximo treino: consulta a fonte própria e abre o ID exibido', async () => {
    cenario.proximoResposta = TREINO_DA_HOME;
    render(<PaginaInicio />);

    expect(
      await screen.findByText(/18\/11 · 19h30 – 21h30/),
    ).toBeInTheDocument();
    expect(screen.getByText('Ginásio Siena · Quadra 1')).toBeInTheDocument();
    expect(screen.getByText('Aguardando resposta')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);

    const chamada = chamadasPara('/api/atleta/treinos/proximo')[0];
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A Home não consultou o próximo treino');
    }
    expect(urlDaChamada(chamada).search).toBe('');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('Próximo treino: sucesso sem treino futuro fica vazio e sem link', async () => {
    cenario.proximoResposta = null;
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Nenhum treino para mostrar.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Próximo treino' })).toBeNull();
    expect(
      screen.queryByText('Não foi possível carregar este card agora.'),
    ).toBeNull();
    expect(chamadasPara('/api/atleta/treinos/proximo')).toHaveLength(1);
  });

  it('Próximo treino: falha do módulo fica isolada e a nova tentativa não recarrega a Home', async () => {
    cenario.proximoStatus = 500;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(
      await screen.findByText('Não foi possível carregar este card agora.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Cobranças ainda indisponíveis.')).toBeInTheDocument();
    expect(screen.getByText('Nenhum evento para mostrar.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Próximo treino' })).toBeNull();

    const resumosAntes = chamadasPara('/api/atleta/inicio').length;
    expect(resumosAntes).toBe(1);

    cenario.proximoStatus = 200;
    cenario.proximoResposta = TREINO_DA_HOME;
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(
      await screen.findByText(/18\/11 · 19h30 – 21h30/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);
    expect(chamadasPara('/api/atleta/inicio')).toHaveLength(resumosAntes);
    expect(screen.getByText('Cobranças ainda indisponíveis.')).toBeInTheDocument();
  });

  it('Próximo treino: revalida ao voltar do treino e atualiza a resposta do mesmo ID', async () => {
    cenario.proximoResposta = TREINO_DA_HOME;
    render(<PaginaInicio />);

    expect(await screen.findByText('Aguardando resposta')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);
    expect(chamadasPara('/api/atleta/treinos/proximo')).toHaveLength(1);

    cenario.proximoResposta = { ...TREINO_DA_HOME, resposta: 'going' as const };
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });

    expect(await screen.findByText('Confirmado')).toBeInTheDocument();
    expect(screen.queryByText('Aguardando resposta')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO_DA_HOME.id}`);
    expect(chamadasPara('/api/atleta/treinos/proximo')).toHaveLength(2);
  });

  it('o sino abre A21, o escudo abre A18 e o resumo abre A22', async () => {
    render(<PaginaInicio />);
    await screen.findByText('Rafael Moura');

    const sino = screen.getByRole('link', { name: 'Notificações' });
    const escudo = screen.getByRole('link', { name: 'Abrir O Clube' });
    const resumo = screen.getByRole('link', { name: 'Abrir Meu Perfil' });

    expect(sino).toHaveAttribute('href', '/notificacoes');
    expect(escudo).toHaveAttribute('href', '/clube');
    expect(resumo).toHaveAttribute('href', '/meu-perfil');

    // Alvos de toque da referência: 44×44 px no cabeçalho.
    expect(sino.className.split(' ')).toEqual(
      expect.arrayContaining(['h-11', 'w-11']),
    );
    expect(escudo.className.split(' ')).toEqual(
      expect.arrayContaining(['h-11', 'w-11']),
    );
  });

  it.each([
    { naoLidas: 0, rotulo: 'Notificações', badge: null },
    { naoLidas: 1, rotulo: 'Notificações, 1 não lida', badge: '1' },
    { naoLidas: 3, rotulo: 'Notificações, 3 não lidas', badge: '3' },
  ])(
    'o sino reflete $naoLidas não lidas sem simular pendência',
    async ({ naoLidas, rotulo, badge }) => {
      cenario.naoLidas = naoLidas;
      render(<PaginaInicio />);
      await screen.findByText('Rafael Moura');

      const sino = await screen.findByRole('link', { name: rotulo });
      expect(sino).toHaveAttribute('href', '/notificacoes');
      if (badge === null) {
        expect(within(sino).queryByText(/^\d+$/)).toBeNull();
      } else {
        expect(within(sino).getByText(badge)).toBeInTheDocument();
      }
    },
  );

  it('consulta a contagem no contrato de A21 com a menor página', async () => {
    cenario.naoLidas = 3;
    render(<PaginaInicio />);
    await screen.findByRole('link', { name: 'Notificações, 3 não lidas' });

    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).pathname === '/api/notificacoes',
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A Home não consultou a contagem de notificações');
    }

    const url = urlDaChamada(chamada);
    expect(url.searchParams.get('limit')).toBe('1');
    expect(chamada.init?.cache).toBe('no-store');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
  });

  it('falha da contagem não impede a Home nem inventa badge', async () => {
    cenario.notificacoesStatus = 500;
    render(<PaginaInicio />);

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    const sino = await screen.findByRole('link', { name: 'Notificações' });
    expect(sino).toHaveAttribute('href', '/notificacoes');
    expect(within(sino).queryByText(/^\d+$/)).toBeNull();
  });

  it('sessão recusada volta ao login sem renderizar a Home', async () => {
    cenario.status = 401;
    render(<PaginaInicio />);

    await waitFor(() => {
      expect(cenario.substituidoPor).toBe('/login');
    });
    expect(screen.queryByText('Rafael Moura')).toBeNull();
    expect(screen.queryByText('Cobranças ainda indisponíveis.')).toBeNull();
  });

  it('sessão sem o papel de atleta ativo apresenta o bloqueio', async () => {
    cenario.status = 403;
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Acesso restrito à Home'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Rafael Moura')).toBeNull();
  });

  it('falha de consulta é distinguível do vazio e permite tentar de novo', async () => {
    cenario.status = 500;
    const usuario = userEvent.setup();
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Não foi possível carregar sua Home'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Cobranças ainda indisponíveis.'),
    ).toBeNull();

    cenario.status = 200;
    cenario.resposta = responderHome(CATEGORIAS[3].categoria);
    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(screen.getByText('Base · Feminino')).toBeInTheDocument();
  });

  it('resposta fora do contrato falha fechado, sem identidade parcial', async () => {
    cenario.resposta = { athlete: ATLETA };
    render(<PaginaInicio />);

    expect(
      await screen.findByText('Não foi possível carregar sua Home'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Rafael Moura')).toBeNull();
  });
});

// O card Agenda recebe o destino já resolvido pela autorização do módulo, mas
// ainda assim só pode linkar o que permanece na origem interna depois da
// normalização do parser de URL. Uma entrada duvidosa não vira link: o evento
// continua legível, sem abrir URL fora do app.
describe('D2 · Card Agenda · destino interno', () => {
  const EVENTO = {
    id: '55555555-5555-4555-8555-555555555555',
    tipo: 'treino' as const,
    titulo: 'Treino de defesa',
    inicio: '2026-11-18T22:30:00Z',
    local: 'Ginásio Siena · Quadra 1',
  };

  function agendaCom(destino: string) {
    return {
      estado: 'disponivel' as const,
      dados: { itens: [{ ...EVENTO, destino }] },
    };
  }

  it('mantém os caminhos internos conhecidos e normaliza o que o parser resolve', () => {
    render(
      <CardDaAgenda
        estado={{
          estado: 'disponivel',
          dados: {
            itens: [
              {
                ...EVENTO,
                id: 'a',
                destino: '/agenda?semana=1#quarta',
              },
              {
                ...EVENTO,
                id: 'b',
                tipo: 'competicao',
                titulo: 'Liga Gaúcha · Etapa 3',
                destino: '/convocacoes',
              },
              {
                ...EVENTO,
                id: 'c',
                tipo: 'evento',
                titulo: 'Evento do clube',
                destino: '/agenda/./semana',
              },
            ],
          },
        }}
      />,
    );

    expect(screen.getByText('Treino de defesa')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Treino de defesa/ }),
    ).toHaveAttribute('href', '/agenda?semana=1#quarta');
    expect(
      screen.getByRole('link', { name: /Liga Gaúcha · Etapa 3/ }),
    ).toHaveAttribute('href', '/convocacoes');
    expect(
      screen.getByRole('link', { name: /Evento do clube/ }),
    ).toHaveAttribute('href', '/agenda/semana');
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
  });

  it.each([
    'agenda',
    ' /agenda',
    'https://fora.invalid/evento',
    'javascript:alert(1)',
    '//fora.invalid/evento',
    '/\\fora.invalid/evento',
    '/..//fora.invalid/evento',
    '/%2e%2e//fora.invalid/evento',
    '/evento/%2e%2e//fora.invalid/evento',
    '/\t/fora.invalid/evento',
    '/evento\nfora.invalid',
    '/evento\rfora.invalid',
    '/evento\u0000fora.invalid',
    '/%2f%2ffora.invalid/evento',
    '/%5cfora.invalid/evento',
  ])('destino %j fica sem link e mantém o texto visível', (destino) => {
    render(<CardDaAgenda estado={agendaCom(destino)} />);

    expect(screen.getByText('Treino de defesa')).toBeInTheDocument();
    expect(screen.getByText(/Ginásio Siena · Quadra 1/)).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Treino de defesa/ }),
    ).toBeNull();
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
  });
});
