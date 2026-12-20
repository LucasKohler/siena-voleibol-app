import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  CardDaAgenda,
  CardDaEtapaAberta,
  CardDeCobrancas,
  CardDoProximoTreino,
  type ResumoDeCobrancas,
} from '../components/inicio/cards';

// Testes dos quatro cards conectáveis da Home (spec inicio-atleta → "Estados e
// pontos de integração dos cards"; design D2). Cada posição tem um componente
// próprio em web/components/inicio/cards/ e recebe:
//
//   - `vazio` na Change 3, com o texto de ausência de dados e sem ação —
//     exceto a Agenda (tarefa 4.2), cujo vazio é sucesso sem atividades e
//     oferece "Ver agenda" em /agenda, sem nova tentativa;
//   - `disponivel` com o resumo tipado do módulo e o link do fluxo;
//   - `indisponivel` para falha de consulta, com nova tentativa;
//   - `carregando` na transição.
//
// Contrato estendido do card Cobranças (change financeiro-pix, tarefa
// 2.15; esperado de 2.16): `ResumoDeCobrancas` mantém
// `quantidadeEmAberto`/`totalEmCentavos` (estado open) e ganha
// `quantidadeAtrasada`/`totalAtrasadoEmCentavos` (estado overdue),
// tratados como 0 quando ausentes — a fixture congelada acima, sem
// atrasadas, continua válida sem alteração. Com pendência em um estado,
// o card mostra uma linha por estado acionável presente: "N cobrança(s)
// em aberto" com o valor "em aberto" e/ou "N cobrança(s) atrasada(s)"
// com o valor "em atraso", e o card inteiro navega para /cobrancas.
// Zero nos dois estados omite as linhas de pendência e o valor, mostrando
// "Tudo em dia". Os estados vazio, carregando e indisponivel não mudam.
//
// As fixtures abaixo são sintéticas e representam o que os módulos futuros
// publicarão; nenhuma consulta real é feita.

const TREINO = {
  id: '11111111-1111-4111-8111-111111111111',
  inicio: '2026-11-18T22:30:00Z',
  fim: '2026-11-19T00:30:00Z',
  local: 'Ginásio Siena · Quadra 1',
  resposta: 'going' as const,
};

const ETAPA = {
  id: '22222222-2222-4222-8222-222222222222',
  titulo: 'Liga Gaúcha · Etapa 3',
  inicio: '2026-11-22T13:00:00Z',
  local: 'Canoas',
  prazo: '2026-11-20T23:59:00Z',
  situacao: 'pendente' as const,
};

const AGENDA = {
  itens: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      tipo: 'competicao' as const,
      titulo: 'Liga Gaúcha · Etapa 3',
      inicio: '2026-11-22T13:00:00Z',
      local: 'Canoas',
      destino: '/convocacoes',
    },
    {
      id: '44444444-4444-4444-8444-444444444444',
      tipo: 'aniversario' as const,
      titulo: 'Aniversário da Ana Lima',
      inicio: '2026-11-27T12:00:00Z',
      local: null,
      destino: '/agenda',
    },
  ],
};

// Resumo estendido usado só pelos cenários novos: a interseção com o tipo
// atual mantém a compilação contra a base (os campos novos são ignorados
// pelo componente antes de 2.16, então a falha é comportamental, não de tipo).
type ResumoDeCobrancasComAtraso = ResumoDeCobrancas & {
  quantidadeAtrasada: number;
  totalAtrasadoEmCentavos: number;
};

const COBRANCAS_EM_ABERTO_E_ATRASADAS: ResumoDeCobrancasComAtraso = {
  quantidadeEmAberto: 2,
  totalEmCentavos: 3591,
  quantidadeAtrasada: 2,
  totalAtrasadoEmCentavos: 14014,
};

const COBRANCAS_SO_ATRASADA: ResumoDeCobrancasComAtraso = {
  quantidadeEmAberto: 0,
  totalEmCentavos: 0,
  quantidadeAtrasada: 1,
  totalAtrasadoEmCentavos: 2590,
};

const COBRANCAS_ZERADAS: ResumoDeCobrancasComAtraso = {
  quantidadeEmAberto: 0,
  totalEmCentavos: 0,
  quantidadeAtrasada: 0,
  totalAtrasadoEmCentavos: 0,
};

describe('Cards da Home', () => {
  it('Cobranças: vazio, disponível com fixture e indisponível', async () => {
    const { rerender } = render(
      <CardDeCobrancas estado={{ estado: 'vazio' }} />,
    );
    expect(
      screen.getByText('Cobranças ainda indisponíveis.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Cobranças' })).toBeNull();

    rerender(
      <CardDeCobrancas
        estado={{
          estado: 'disponivel',
          dados: { quantidadeEmAberto: 2, totalEmCentavos: 14000 },
        }}
      />,
    );
    expect(screen.getByText('2 cobranças em aberto')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*140,00/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Cobranças' })).toHaveAttribute(
      'href',
      '/cobrancas',
    );

    const tentarNovamente = vi.fn();
    rerender(
      <CardDeCobrancas
        estado={{ estado: 'indisponivel', aoTentarNovamente: tentarNovamente }}
      />,
    );
    expect(
      screen.getByText('Não foi possível carregar este card agora.'),
    ).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(tentarNovamente).toHaveBeenCalledTimes(1);
  });

  it('Cobranças: em aberto e atrasadas mostram uma linha por estado e navegam para /cobrancas', () => {
    render(
      <CardDeCobrancas
        estado={{ estado: 'disponivel', dados: COBRANCAS_EM_ABERTO_E_ATRASADAS }}
      />,
    );
    expect(screen.getByText('2 cobranças em aberto')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*35,91 em aberto/)).toBeInTheDocument();
    expect(screen.getByText('2 cobranças atrasadas')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*140,14 em atraso/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Cobranças' })).toHaveAttribute(
      'href',
      '/cobrancas',
    );
  });

  it('Cobranças: pendência usa a faixa destacada bg-carmim-100 / border-carmim-200 com link para /cobrancas', () => {
    render(
      <CardDeCobrancas
        estado={{ estado: 'disponivel', dados: COBRANCAS_EM_ABERTO_E_ATRASADAS }}
      />,
    );
    expect(
      screen.getByText('Há pendências em seu nome'),
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Cobranças' });
    expect(link).toHaveAttribute('href', '/cobrancas');
    expect(link).toHaveClass('bg-carmim-100', 'border-carmim-200');
  });

  it('Cobranças: só atrasada não é "Tudo em dia" nem mostra linha em aberto', () => {
    render(
      <CardDeCobrancas
        estado={{ estado: 'disponivel', dados: COBRANCAS_SO_ATRASADA }}
      />,
    );
    expect(screen.getByText('1 cobrança atrasada')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*25,90 em atraso/)).toBeInTheDocument();
    expect(screen.queryByText('Tudo em dia')).toBeNull();
    expect(screen.queryByText(/cobranças? em aberto/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Cobranças' })).toHaveAttribute(
      'href',
      '/cobrancas',
    );
  });

  it('Cobranças: zero nos dois estados omite o banner de pendência', () => {
    render(
      <CardDeCobrancas
        estado={{ estado: 'disponivel', dados: COBRANCAS_ZERADAS }}
      />,
    );
    expect(screen.getByText('Tudo em dia')).toBeInTheDocument();
    expect(screen.getByText('Nenhuma cobrança pendente.')).toBeInTheDocument();
    expect(screen.queryByText(/cobranças? em aberto/)).toBeNull();
    expect(screen.queryByText(/cobranças? atrasadas?/)).toBeNull();
    expect(screen.queryByText(/R\$/)).toBeNull();
  });

  it('Próximo treino: vazio, disponível com fixture e indisponível', async () => {
    const { rerender } = render(
      <CardDoProximoTreino estado={{ estado: 'vazio' }} />,
    );
    expect(screen.getByText('Nenhum treino para mostrar.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Próximo treino' })).toBeNull();

    rerender(
      <CardDoProximoTreino
        estado={{ estado: 'disponivel', dados: TREINO }}
      />,
    );
    expect(
      screen.getByText(/18\/11\/2026 · 19h30 – 21h30/),
    ).toBeInTheDocument();
    expect(screen.getByText('Ginásio Siena · Quadra 1')).toBeInTheDocument();
    expect(screen.getByText('Confirmado')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO.id}`);

    const tentarNovamente = vi.fn();
    rerender(
      <CardDoProximoTreino
        estado={{ estado: 'indisponivel', aoTentarNovamente: tentarNovamente }}
      />,
    );
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(tentarNovamente).toHaveBeenCalledTimes(1);
  });

  it('Próximo treino: pendente oferece as ações rápidas Eu vou e Não vou no card', () => {
    render(
      <CardDoProximoTreino
        estado={{
          estado: 'disponivel',
          dados: {
            ...TREINO,
            inicio: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
            fim: null,
            resposta: 'pending' as const,
          },
        }}
      />,
    );
    expect(screen.getByText('Aguardando resposta')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eu vou' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Não vou' })).toBeEnabled();
    expect(
      screen.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${TREINO.id}`);
  });

  it.each([
    {
      caso: 'prazo_resposta vencido',
      dados: {
        prazoResposta: new Date(Date.now() - 60 * 1000).toISOString(),
      },
    },
    {
      caso: 'prazo derivado de início − 3h vencido sem prazo_resposta',
      dados: {
        prazoResposta: undefined,
        inicio: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      },
    },
    { caso: 'resposta_aberta false', dados: { respostaAberta: false } },
  ])(
    'Próximo treino: $caso mostra Prazo encerrado e desabilita as ações rápidas',
    ({ dados }) => {
      render(
        <CardDoProximoTreino
          estado={{
            estado: 'disponivel',
            dados: {
              ...TREINO,
              inicio: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
              fim: null,
              resposta: 'pending' as const,
              ...dados,
            },
          }}
          aoConfirmarPresenca={vi.fn()}
          aoAbrirAusencia={vi.fn()}
        />,
      );
      expect(screen.getByText('Prazo encerrado')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Eu vou' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Não vou' })).toBeDisabled();
    },
  );

  it('Etapa aberta: vazio, disponível com fixture e indisponível', async () => {
    const { rerender } = render(
      <CardDaEtapaAberta estado={{ estado: 'vazio' }} />,
    );
    expect(
      screen.getByText('Nenhuma etapa aberta para mostrar.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Etapa aberta' })).toBeNull();

    rerender(
      <CardDaEtapaAberta
        estado={{ estado: 'disponivel', dados: ETAPA }}
      />,
    );
    expect(screen.getByText('Liga Gaúcha · Etapa 3')).toBeInTheDocument();
    expect(
      screen.getByText(/Canoas · 22\/11\/2026 · 10h00/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Responda até 20\/11\/2026 · 20h59/),
    ).toBeInTheDocument();
    expect(screen.getByText('Aguardando resposta')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Etapa aberta' }),
    ).toHaveAttribute('href', `/convocacoes?etapa=${ETAPA.id}`);

    rerender(
      <CardDaEtapaAberta
        estado={{
          estado: 'disponivel',
          dados: { ...ETAPA, situacao: 'disponivel' as const },
        }}
      />,
    );
    expect(screen.getByText('Disponível')).toBeInTheDocument();
    expect(screen.queryByText('Aguardando resposta')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Etapa aberta' }),
    ).toHaveAttribute('href', `/convocacoes?etapa=${ETAPA.id}`);

    rerender(
      <CardDaEtapaAberta
        estado={{
          estado: 'disponivel',
          dados: { ...ETAPA, situacao: 'indisponivel' as const },
        }}
      />,
    );
    expect(screen.getByText('Indisponível')).toBeInTheDocument();
    expect(screen.queryByText('Aguardando resposta')).toBeNull();

    const tentarNovamente = vi.fn();
    rerender(
      <CardDaEtapaAberta
        estado={{ estado: 'indisponivel', aoTentarNovamente: tentarNovamente }}
      />,
    );
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(tentarNovamente).toHaveBeenCalledTimes(1);
  });

  it('Agenda: vazio, disponível com fixture e indisponível', async () => {
    const { rerender } = render(<CardDaAgenda estado={{ estado: 'vazio' }} />);
    expect(screen.getByText('Nenhum evento para mostrar.')).toBeInTheDocument();
    // Tarefa 4.2: o vazio é sucesso sem atividades — sem nova tentativa,
    // mas com acesso a A09.
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();

    rerender(
      <CardDaAgenda estado={{ estado: 'disponivel', dados: AGENDA }} />,
    );
    expect(screen.getByText('Liga Gaúcha · Etapa 3')).toBeInTheDocument();
    expect(screen.getByText('Aniversário da Ana Lima')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Liga Gaúcha/ }),
    ).toHaveAttribute('href', '/convocacoes');
    expect(screen.getByRole('link', { name: /Aniversário da Ana Lima/ })).toHaveAttribute(
      'href',
      '/agenda',
    );
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );

    const tentarNovamente = vi.fn();
    rerender(
      <CardDaAgenda
        estado={{ estado: 'indisponivel', aoTentarNovamente: tentarNovamente }}
      />,
    );
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(tentarNovamente).toHaveBeenCalledTimes(1);
  });

  it('Agenda: disponível sem itens também é vazio com link, sem nova tentativa', () => {
    render(<CardDaAgenda estado={{ estado: 'disponivel', dados: { itens: [] } }} />);
    expect(screen.getByText('Nenhum evento para mostrar.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Agenda: itens em meses diferentes usam o título Próximos no Siena', () => {
    render(
      <CardDaAgenda
        estado={{
          estado: 'disponivel',
          dados: {
            itens: [
              {
                ...AGENDA.itens[0],
                inicio: '2026-11-30T22:30:00Z',
              },
              {
                ...AGENDA.itens[1],
                inicio: '2026-12-02T12:00:00Z',
              },
            ],
          },
        }}
      />,
    );
    expect(
      screen.getByRole('heading', { name: 'Próximos no Siena' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Novembro no Siena' }),
    ).toBeNull();
  });

  it('Agenda: lista limitada aos três primeiros itens, com Ver agenda', () => {
    render(
      <CardDaAgenda
        estado={{
          estado: 'disponivel',
          dados: {
            itens: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                tipo: 'treino',
                titulo: 'Treino um',
                inicio: '2026-11-18T22:30:00Z',
                local: 'Ginásio Siena',
                destino: '/treino?treino=11111111-1111-4111-8111-111111111111',
              },
              {
                id: '22222222-2222-4222-8222-222222222222',
                tipo: 'evento',
                titulo: 'Evento dois',
                inicio: '2026-11-20T22:00:00Z',
                local: 'Sede do clube',
                destino: '/agenda?evento=22222222-2222-4222-8222-222222222222',
              },
              {
                id: '33333333-3333-4333-8333-333333333333',
                tipo: 'competicao',
                titulo: 'Etapa três',
                inicio: '2026-11-22T13:00:00Z',
                local: 'Quadra da Liga',
                destino: '/convocacoes?etapa=33333333-3333-4333-8333-333333333333',
              },
              {
                id: '44444444-4444-4444-8444-444444444444',
                tipo: 'treino',
                titulo: 'Quarto item oculto',
                inicio: '2026-11-25T22:30:00Z',
                local: 'Ginásio Siena',
                destino: '/treino?treino=44444444-4444-4444-8444-444444444444',
              },
            ],
          },
        }}
      />,
    );
    expect(screen.getByText('Treino um')).toBeInTheDocument();
    expect(screen.getByText('Evento dois')).toBeInTheDocument();
    expect(screen.getByText('Etapa três')).toBeInTheDocument();
    expect(screen.queryByText('Quarto item oculto')).toBeNull();
    expect(screen.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
  });

  it('Agenda: carregando sem conteúdo, sem link e sem nova tentativa', () => {
    render(<CardDaAgenda estado={{ estado: 'carregando' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Carregando');
    expect(screen.queryByText('Nenhum evento para mostrar.')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Ver agenda' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  });

  it('aceita os quatro estados de carregamento sem inventar conteúdo', () => {
    const cards = [
      <CardDeCobrancas key="cobrancas" estado={{ estado: 'carregando' }} />,
      <CardDoProximoTreino
        key="proximo-treino"
        estado={{ estado: 'carregando' }}
      />,
      <CardDaEtapaAberta key="etapa-aberta" estado={{ estado: 'carregando' }} />,
      <CardDaAgenda key="agenda" estado={{ estado: 'carregando' }} />,
    ];
    for (const card of cards) {
      const { unmount } = render(card);
      expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
      expect(screen.queryByText(/R\$/)).toBeNull();
      unmount();
    }
    cleanup();
  });
});
