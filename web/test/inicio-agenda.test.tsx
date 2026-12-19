import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaginaInicio } from '../components/inicio/pagina-inicio';

// Home · card Agenda (change agenda, tarefa 4.2; spec inicio-atleta →
// "Próximas atividades no card Agenda"): GET /api/atleta/agenda/proximos
// devolve {itens} no contrato de CardDaAgenda — tipo "evento" para o evento
// do clube, "competicao" para a etapa de liga e "treino" para a sessão, no
// máximo três itens futuros da sessão, já ordenados pela API, com o destino
// interno resolvido pelo servidor. A tela consulta a fonte própria, sem
// enviar categoria, e mantém carregamento, vazio com "Ver agenda" após o
// sucesso, e falha com nova tentativa isolada dos demais cards; ao voltar
// para a Home a consulta é revalidada e reflete publicação, edição e
// cancelamento. As respostas são sintéticas nos contratos reais; a sessão
// e o recorte são sempre da API simulada.

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/inicio',
}));

type Chamada = { url: string; init?: RequestInit };

type ItemDaAgendaBruto = {
  id: string;
  tipo: string;
  titulo: string;
  inicio: string;
  local: string;
  destino: string;
};

const cenario = {
  agendaStatus: 200,
  agendaResposta: { itens: [] as ItemDaAgendaBruto[] } as unknown,
  agendaAdiada: false,
  treinoResposta: null as unknown,
  categoria: {
    id: 'masc_comp',
    name: 'Masculino Competição',
    gender: 'male',
    level: 'competition',
  },
  chamadas: [] as Chamada[],
};

let liberarConsultaAdiada: (() => void) | null = null;

const ID_TREINO_DA_AGENDA = '11111111-1111-4111-8111-111111111111';
const ID_EVENTO_DA_AGENDA = '22222222-2222-4222-8222-222222222222';
const ID_ETAPA_DA_AGENDA = '33333333-3333-4333-8333-333333333333';
const ID_QUARTO_ITEM = '44444444-4444-4444-8444-444444444444';
const ID_EVENTO_NOVO = '55555555-5555-4555-8555-555555555555';
const ID_TREINO_DO_PROXIMO_CARD = '66666666-6666-4666-8666-666666666666';

const TREINO_DA_AGENDA: ItemDaAgendaBruto = {
  id: ID_TREINO_DA_AGENDA,
  tipo: 'treino',
  titulo: 'Treino da categoria',
  inicio: '2026-11-18T22:30:00Z',
  local: 'Ginásio Siena · Quadra 1',
  destino: `/treino?treino=${ID_TREINO_DA_AGENDA}`,
};

const EVENTO_DA_AGENDA: ItemDaAgendaBruto = {
  id: ID_EVENTO_DA_AGENDA,
  tipo: 'evento',
  titulo: 'Amistoso contra o rival',
  inicio: '2026-11-20T22:00:00Z',
  local: 'Ginásio Siena',
  destino: `/agenda?evento=${ID_EVENTO_DA_AGENDA}`,
};

const ETAPA_DA_AGENDA: ItemDaAgendaBruto = {
  id: ID_ETAPA_DA_AGENDA,
  tipo: 'competicao',
  titulo: 'Etapa classificatória',
  inicio: '2026-11-22T13:00:00Z',
  local: 'Quadra da Liga',
  destino: `/convocacoes?etapa=${ID_ETAPA_DA_AGENDA}`,
};

const QUARTO_ITEM: ItemDaAgendaBruto = {
  id: ID_QUARTO_ITEM,
  tipo: 'treino',
  titulo: 'Treino seguinte oculto',
  inicio: '2026-11-25T22:30:00Z',
  local: 'Ginásio Siena · Quadra 2',
  destino: `/treino?treino=${ID_QUARTO_ITEM}`,
};

// Próximo treino (posição 2): confirma que a falha da Agenda não derruba
// o card vizinho já carregado.
const PROXIMO_TREINO = {
  id: ID_TREINO_DO_PROXIMO_CARD,
  inicio: '2026-11-18T22:30:00Z',
  fim: '2026-11-19T00:30:00Z',
  local: 'Ginásio Siena · Quadra 1',
  resposta: 'pending' as const,
};

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

function chamadasPara(caminho: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => urlDaChamada(chamada).pathname === caminho,
  );
}

async function secaoDaAgenda(container: HTMLElement): Promise<HTMLElement> {
  // Os cards só montam depois do resumo da Home: aguardar o título do
  // card antes de recortar a seção, em vez de sondar a tela carregando.
  await screen.findByRole('heading', { name: 'Agenda' });
  const secao = container.querySelector<HTMLElement>('[data-card="agenda"]');
  if (secao === null) {
    throw new Error('card Agenda ausente na Home');
  }
  return secao;
}

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  cenario.agendaStatus = 200;
  cenario.agendaResposta = { itens: [] };
  cenario.agendaAdiada = false;
  cenario.treinoResposta = null;
  cenario.categoria = {
    id: 'masc_comp',
    name: 'Masculino Competição',
    gender: 'male',
    level: 'competition',
  };
  cenario.chamadas.length = 0;
  liberarConsultaAdiada = null;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/atleta/inicio' && metodo === 'GET') {
        return respostaJson({
          athlete: {
            name: 'Rafael Moura',
            primary_position: 'Levantador',
            secondary_position: 'Central',
            jersey_number: 7,
          },
          category: cenario.categoria,
        });
      }

      if (url.pathname === '/api/atleta/treinos/proximo' && metodo === 'GET') {
        return respostaJson(cenario.treinoResposta);
      }

      if (url.pathname === '/api/atleta/etapas' && metodo === 'GET') {
        return respostaJson({ etapas: [] });
      }

      if (url.pathname === '/api/atleta/agenda/proximos' && metodo === 'GET') {
        if (cenario.agendaAdiada) {
          return new Promise<Response>((resolve) => {
            liberarConsultaAdiada = () => {
              resolve(
                respostaJson(cenario.agendaResposta, cenario.agendaStatus),
              );
            };
          });
        }
        return respostaJson(
          cenario.agendaStatus === 200 ? cenario.agendaResposta : null,
          cenario.agendaStatus,
        );
      }

      if (url.pathname === '/api/notificacoes' && metodo === 'GET') {
        return respostaJson({
          notifications: [],
          next_cursor: null,
          latest_id: null,
          unread_count: 0,
        });
      }

      throw new Error(
        `chamada inesperada na Home: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('Home · card Agenda (4.2)', () => {
  it('carregamento: a Agenda fica em carregando sem inventar conteúdo nem link', async () => {
    cenario.agendaAdiada = true;
    const { container } = render(<PaginaInicio />);

    // A identidade e os demais cards carregam sem esperar a Agenda.
    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(
      await screen.findByText('Nenhum treino para mostrar.'),
    ).toBeInTheDocument();

    const agenda = await secaoDaAgenda(container);
    expect(within(agenda).getByRole('status')).toHaveTextContent('Carregando');
    expect(within(agenda).queryByText('Nenhum evento para mostrar.')).toBeNull();
    expect(within(agenda).queryByRole('link', { name: 'Ver agenda' })).toBeNull();
    expect(
      within(agenda).queryByRole('button', { name: 'Tentar novamente' }),
    ).toBeNull();

    // Ao liberar, o sucesso vazio sai do carregamento com o texto e o link.
    liberarConsultaAdiada?.();
    expect(
      await within(agenda).findByText('Nenhum evento para mostrar.'),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByRole('link', { name: 'Ver agenda' }),
    ).toHaveAttribute('href', '/agenda');
  });

  it('vazio com link: sucesso sem atividades mostra "Nenhum evento" e "Ver agenda" em /agenda', async () => {
    cenario.agendaResposta = { itens: [] };
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(
      await within(agenda).findByText('Nenhum evento para mostrar.'),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByRole('link', { name: 'Ver agenda' }),
    ).toHaveAttribute('href', '/agenda');
    // Sucesso vazio não é falha: sem alerta nem nova tentativa.
    expect(within(agenda).queryByRole('alert')).toBeNull();
    expect(
      within(agenda).queryByRole('button', { name: 'Tentar novamente' }),
    ).toBeNull();

    // A consulta é a própria da posição, de mesma origem e sem categoria.
    const chamadas = chamadasPara('/api/atleta/agenda/proximos');
    expect(chamadas).toHaveLength(1);
    const [chamada] = chamadas;
    expect(chamada).toBeDefined();
    if (chamada !== undefined) {
      expect(urlDaChamada(chamada).search).toBe('');
      expect(chamada.init?.cache).toBe('no-store');
      expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');
    }
  });

  it('destinos e limite: até três itens na ordem da API, com tipo, título, local e destino de cada origem', async () => {
    cenario.agendaResposta = {
      itens: [TREINO_DA_AGENDA, EVENTO_DA_AGENDA, ETAPA_DA_AGENDA, QUARTO_ITEM],
    };
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(
      await within(agenda).findByText('Treino da categoria'),
    ).toBeInTheDocument();

    const itens = within(agenda).getAllByRole('listitem');
    expect(itens.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Treino da categoria'),
      expect.stringContaining('Amistoso contra o rival'),
      expect.stringContaining('Etapa classificatória'),
    ]);
    // O quarto item devolvido pela fonte não passa do limite do card.
    expect(screen.queryByText('Treino seguinte oculto')).toBeNull();

    expect(
      within(agenda).getByRole('link', { name: /Treino da categoria/ }),
    ).toHaveAttribute('href', `/treino?treino=${ID_TREINO_DA_AGENDA}`);
    expect(
      within(agenda).getByRole('link', { name: /Amistoso contra o rival/ }),
    ).toHaveAttribute('href', `/agenda?evento=${ID_EVENTO_DA_AGENDA}`);
    expect(
      within(agenda).getByRole('link', { name: /Etapa classificatória/ }),
    ).toHaveAttribute('href', `/convocacoes?etapa=${ID_ETAPA_DA_AGENDA}`);
    expect(
      within(agenda).getByRole('link', { name: 'Ver agenda' }),
    ).toHaveAttribute('href', '/agenda');

    // Rótulo e local de cada origem, na ordem devolvida pela API.
    expect(within(agenda).getByText(/Treino · Ginásio Siena · Quadra 1/)).toBeInTheDocument();
    expect(within(agenda).getByText(/Evento · Ginásio Siena/)).toBeInTheDocument();
    expect(within(agenda).getByText(/Competição · Quadra da Liga/)).toBeInTheDocument();
  });

  it('seção mensal: mostra o mês de referência e as datas dd/mm/aaaa alinhadas ao Stitch', async () => {
    cenario.agendaResposta = {
      itens: [TREINO_DA_AGENDA, EVENTO_DA_AGENDA, ETAPA_DA_AGENDA],
    };
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(
      await within(agenda).findByRole('heading', {
        name: 'Novembro no Siena',
      }),
    ).toBeInTheDocument();
    expect(within(agenda).getByText('18/11/2026')).toBeInTheDocument();
    expect(within(agenda).getByText('20/11/2026')).toBeInTheDocument();
    expect(within(agenda).getByText('22/11/2026')).toBeInTheDocument();
    expect(
      within(agenda).getByRole('link', { name: 'Ver agenda' }),
    ).toHaveAttribute('href', '/agenda');
  });

  it('seção mensal: itens em meses diferentes usam "Próximos no Siena"', async () => {
    cenario.agendaResposta = {
      itens: [
        { ...TREINO_DA_AGENDA, inicio: '2026-11-30T22:30:00Z' },
        { ...EVENTO_DA_AGENDA, inicio: '2026-12-02T12:00:00Z' },
      ],
    };
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(
      await within(agenda).findByRole('heading', {
        name: 'Próximos no Siena',
      }),
    ).toBeInTheDocument();
    expect(
      within(agenda).queryByRole('heading', { name: 'Novembro no Siena' }),
    ).toBeNull();
    expect(within(agenda).getByText('30/11/2026')).toBeInTheDocument();
    expect(within(agenda).getByText('02/12/2026')).toBeInTheDocument();
  });

  it('Base (A08): a seção mensal omite etapas de liga', async () => {
    cenario.categoria = {
      id: 'masc_base',
      name: 'Masculino Base',
      gender: 'male',
      level: 'base',
    };
    cenario.agendaResposta = {
      itens: [TREINO_DA_AGENDA, ETAPA_DA_AGENDA, EVENTO_DA_AGENDA],
    };
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(
      await within(agenda).findByText('Treino da categoria'),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByText('Amistoso contra o rival'),
    ).toBeInTheDocument();
    expect(
      within(agenda).queryByText('Etapa classificatória'),
    ).toBeNull();
    expect(chamadasPara('/api/atleta/etapas')).toHaveLength(0);
  });

  it('Base (A08): a seção mensal omite destinos de convocações', async () => {
    cenario.categoria = {
      id: 'masc_base',
      name: 'Masculino Base',
      gender: 'male',
      level: 'base',
    };
    cenario.agendaResposta = {
      itens: [
        TREINO_DA_AGENDA,
        {
          ...EVENTO_DA_AGENDA,
          id: ID_QUARTO_ITEM,
          titulo: 'Evento com destino de convocação',
          destino: '/convocacoes?etapa=etapa-escondida',
        },
        EVENTO_DA_AGENDA,
      ],
    };
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(
      await within(agenda).findByText('Treino da categoria'),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByText('Amistoso contra o rival'),
    ).toBeInTheDocument();
    expect(
      within(agenda).queryByText('Evento com destino de convocação'),
    ).toBeNull();
    expect(agenda.querySelector('a[href^="/convocacoes"]')).toBeNull();
    expect(chamadasPara('/api/atleta/etapas')).toHaveLength(0);
  });

  it('erro isolado: a falha da Agenda oferece nova tentativa sem derrubar identidade nem os demais cards', async () => {
    cenario.agendaStatus = 500;
    cenario.treinoResposta = PROXIMO_TREINO;
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(
      await within(agenda).findByText(
        'Não foi possível carregar este card agora.',
      ),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByRole('button', { name: 'Tentar novamente' }),
    ).toBeInTheDocument();
    // Falha não é sucesso: sem "Ver agenda" e sem o texto de vazio.
    expect(within(agenda).queryByRole('link', { name: 'Ver agenda' })).toBeNull();
    expect(within(agenda).queryByText('Nenhum evento para mostrar.')).toBeNull();

    // Os demais cards seguem com o próprio conteúdo.
    expect(
      screen.getByText('Cobranças ainda indisponíveis.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/18\/11\/2026 · 19h30 – 21h30/)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${ID_TREINO_DO_PROXIMO_CARD}`);
    expect(
      screen.getByText('Nenhuma etapa aberta para mostrar.'),
    ).toBeInTheDocument();
  });

  it('nova tentativa: recupera a lista sem recarregar a Home', async () => {
    cenario.agendaStatus = 500;
    const usuario = userEvent.setup();
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    await within(agenda).findByText(
      'Não foi possível carregar este card agora.',
    );
    expect(screen.getByText('Rafael Moura')).toBeInTheDocument();
    const resumosAntes = chamadasPara('/api/atleta/inicio').length;
    expect(resumosAntes).toBe(1);

    cenario.agendaStatus = 200;
    cenario.agendaResposta = { itens: [EVENTO_DA_AGENDA] };
    await usuario.click(
      within(agenda).getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(
      await within(agenda).findByText('Amistoso contra o rival'),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByRole('link', { name: /Amistoso contra o rival/ }),
    ).toHaveAttribute('href', `/agenda?evento=${ID_EVENTO_DA_AGENDA}`);
    expect(
      within(agenda).getByRole('link', { name: 'Ver agenda' }),
    ).toHaveAttribute('href', '/agenda');
    expect(chamadasPara('/api/atleta/inicio')).toHaveLength(resumosAntes);
    expect(chamadasPara('/api/atleta/agenda/proximos').length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByText('Cobranças ainda indisponíveis.'),
    ).toBeInTheDocument();
  });

  it('revalidação: publicar, editar e cancelar aparecem na próxima consulta ao voltar para a Home', async () => {
    cenario.agendaResposta = { itens: [TREINO_DA_AGENDA, EVENTO_DA_AGENDA] };
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(
      await within(agenda).findByText('Treino da categoria'),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByRole('link', { name: /Amistoso contra o rival/ }),
    ).toHaveAttribute('href', `/agenda?evento=${ID_EVENTO_DA_AGENDA}`);
    const chamadasAntes = chamadasPara('/api/atleta/agenda/proximos').length;
    expect(chamadasAntes).toBe(1);

    // Um evento do clube mais próximo é publicado, o treino seguinte é
    // editado (título e local novos) e o amistoso antigo é cancelado.
    const eventoPublicado: ItemDaAgendaBruto = {
      id: ID_EVENTO_NOVO,
      tipo: 'evento',
      titulo: 'Evento publicado agora',
      inicio: '2026-11-17T22:00:00Z',
      local: 'Sede do clube',
      destino: `/agenda?evento=${ID_EVENTO_NOVO}`,
    };
    const treinoEditado: ItemDaAgendaBruto = {
      ...TREINO_DA_AGENDA,
      titulo: 'Treino editado da categoria',
      local: 'Ginásio Editado',
    };
    cenario.agendaResposta = { itens: [eventoPublicado, treinoEditado] };

    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });

    expect(
      await within(agenda).findByText('Evento publicado agora'),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByText('Treino editado da categoria'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Treino da categoria')).toBeNull();
    expect(screen.queryByText('Amistoso contra o rival')).toBeNull();

    const itens = within(agenda).getAllByRole('listitem');
    expect(itens.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Evento publicado agora'),
      expect.stringContaining('Treino editado da categoria'),
    ]);
    expect(
      within(agenda).getByRole('link', { name: /Evento publicado agora/ }),
    ).toHaveAttribute('href', `/agenda?evento=${ID_EVENTO_NOVO}`);
    expect(
      within(agenda).getByRole('link', { name: /Treino editado da categoria/ }),
    ).toHaveAttribute('href', `/treino?treino=${ID_TREINO_DA_AGENDA}`);
    expect(chamadasPara('/api/atleta/agenda/proximos').length).toBeGreaterThan(
      chamadasAntes,
    );
  });

  it('contrato inválido falha fechado neste card, sem exibir o item nem derrubar a Home', async () => {
    cenario.agendaResposta = {
      itens: [{ ...EVENTO_DA_AGENDA, tipo: 'desconhecido' }],
    };
    const { container } = render(<PaginaInicio />);
    const agenda = await secaoDaAgenda(container);

    expect(await screen.findByText('Rafael Moura')).toBeInTheDocument();
    expect(
      await within(agenda).findByText(
        'Não foi possível carregar este card agora.',
      ),
    ).toBeInTheDocument();
    expect(
      within(agenda).getByRole('button', { name: 'Tentar novamente' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Amistoso contra o rival')).toBeNull();
    expect(within(agenda).queryByText('Nenhum evento para mostrar.')).toBeNull();
    expect(
      screen.getByText('Cobranças ainda indisponíveis.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Nenhum treino para mostrar.'),
    ).toBeInTheDocument();
  });
});
