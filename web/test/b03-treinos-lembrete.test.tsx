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
import PaginaAdminTreinos from '../app/admin/treinos/page';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import {
  chamadasDeLembrete,
  consultasDoDetalhe,
  criarCenario,
  detalheDoTreinoA,
  detalheDoTreinoAReagendado,
  instalarFetch,
  instanteCivil,
  resposta,
  sessaoReagendadaDoTreinoA,
  TREINO_A,
  TREINO_B,
  urlDaChamada,
  type Cenario,
} from './b03-treinos-ajuda';

// Testes do lembrete manual de B03 (spec "Disparo manual em B03" e D4). O POST
// leva a categoria da seleção atual e devolve quantos atletas tiveram envio
// programado; limite consumido, nenhum elegível e prazo encerrado precisam de
// feedbacks distintos, e nenhuma falha pode parecer sucesso.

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

let cenario: Cenario;

beforeEach(() => {
  window.localStorage.clear();
  cenario = criarCenario();
  instalarFetch(cenario);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizar() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <PaginaAdminTreinos />
    </ProvedorDoAdmin>,
  );
}

function definirCategoriaCompartilhada(categoria: string) {
  window.localStorage.setItem(chaveDaCategoriaDoAdmin('admin-a'), categoria);
}

// Edição do mesmo treino pela tela: muda o horário, a revisão e o detalhe que
// a revalidação passa a ler, sem trocar o ID selecionado.
function prepararReagendamento() {
  cenario.responderEdicao = (id, corpo) => {
    const inicio = instanteCivil(String(corpo.data), String(corpo.hora_inicio));
    const atualizado = sessaoReagendadaDoTreinoA(inicio);
    cenario.detalhes[id] = detalheDoTreinoAReagendado(inicio);
    cenario.treinos.fem_base = cenario.treinos.fem_base.map((treino) =>
      treino.id === id ? atualizado : treino,
    );
    return resposta({ treinos: [atualizado] });
  };
}

async function reagendarTreinoA(usuario: ReturnType<typeof userEvent.setup>) {
  await usuario.click(screen.getByRole('button', { name: 'Editar treino' }));
  const formulario = await screen.findByRole('dialog', {
    name: 'Editar treino',
  });
  fireEvent.change(within(formulario).getByLabelText('Início'), {
    target: { value: '20:30' },
  });
  fireEvent.change(within(formulario).getByLabelText('Término (opcional)'), {
    target: { value: '22:30' },
  });
  await usuario.click(
    within(formulario).getByRole('button', { name: 'Salvar alterações' }),
  );
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  );
}

function corpoDaChamada(chamada: { init?: RequestInit }): unknown {
  return JSON.parse(String(chamada.init?.body ?? '{}'));
}

describe('B03 · lembrete manual', () => {
  it('envia o lembrete do treino selecionado e informa os atletas contemplados', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.responderLembrete = () => resposta({ agendados: 2 });
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );

    expect(
      await screen.findByText('Envio programado para 2 atletas.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Não foi possível enviar o lembrete/)).toBeNull();

    const chamadas = chamadasDeLembrete(cenario);
    expect(chamadas).toHaveLength(1);
    const chamada = chamadas[0];
    if (chamada === undefined) {
      throw new Error('o POST do lembrete não foi chamado');
    }
    expect(urlDaChamada(chamada).pathname).toBe(
      `/api/admin/treinos/${TREINO_A.id}/lembrete`,
    );
    expect(chamada.init?.method).toBe('POST');
    expect(chamada.init?.credentials).toBe('same-origin');
    expect(chamada.init?.cache).toBe('no-store');
    expect(corpoDaChamada(chamada)).toEqual({ categoria: 'fem_base' });
  });

  it('mostra o estado ocupado e não aceita outro envio enquanto a requisição está em andamento', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.lembretesAdiados.set(TREINO_A.id, () => undefined);
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );

    const ocupado = await screen.findByRole('button', {
      name: 'Enviando lembrete…',
    });
    expect(ocupado).toBeDisabled();
    expect(ocupado).toHaveAttribute('aria-busy', 'true');
    expect(chamadasDeLembrete(cenario)).toHaveLength(1);

    await usuario.click(ocupado);
    expect(chamadasDeLembrete(cenario)).toHaveLength(1);
    expect(screen.queryByText(/Envio programado/)).toBeNull();

    const resolver = cenario.lembretesAdiados.get(TREINO_A.id);
    act(() => {
      resolver?.({ agendados: 3 });
    });

    expect(
      await screen.findByText('Envio programado para 3 atletas.'),
    ).toBeInTheDocument();
    expect(chamadasDeLembrete(cenario)).toHaveLength(1);
  });

  it('distingue o limite já consumido de uma falha comum, sem falso sucesso', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.responderLembrete = () =>
      resposta(
        {
          error: {
            code: 'reminder_already_used',
            message: 'o lembrete manual deste treino já foi usado',
          },
        },
        409,
      );
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );

    expect(
      await screen.findByText('O lembrete manual deste treino já foi usado.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Envio programado/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Lembrete manual já usado' }),
    ).toBeDisabled();
  });

  it('distingue nenhum elegível e mantém a chance de tentar de novo', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.responderLembrete = () =>
      resposta(
        {
          error: {
            code: 'no_eligible_recipients',
            message: 'nenhum atleta pendente tem push elegível',
          },
        },
        422,
      );
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );

    expect(
      await screen.findByText(
        'Nenhum atleta pendente tem push elegível neste treino.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Envio programado/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Lembrar 1 sem resposta por push' }),
    ).toBeEnabled();
  });

  it('distingue o prazo encerrado devolvido pela API e bloqueia novo envio', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.responderLembrete = () =>
      resposta(
        {
          error: {
            code: 'response_deadline_closed',
            message: 'o prazo de resposta deste treino encerrou',
          },
        },
        409,
      );
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );

    expect(
      await screen.findByText('O prazo de resposta deste treino já encerrou.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Envio programado/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Prazo de resposta encerrado' }),
    ).toBeDisabled();
  });

  it('libera o lembrete quando a edição do mesmo treino muda o horário e reabre o prazo', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.responderLembrete = () =>
      resposta(
        {
          error: {
            code: 'response_deadline_closed',
            message: 'o prazo de resposta deste treino encerrou',
          },
        },
        409,
      );
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );

    expect(
      await screen.findByText('O prazo de resposta deste treino já encerrou.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Prazo de resposta encerrado' }),
    ).toBeDisabled();

    // A última leitura do detalhe ainda alegava a janela aberta; o 409 do
    // próprio horário mantém o CTA bloqueado enquanto a revisão não mudar.
    const detalheInicial = cenario.detalhes[TREINO_A.id] as Record<
      string,
      unknown
    >;
    expect(detalheInicial.resposta_aberta).toBe(true);
    expect(consultasDoDetalhe(cenario).length).toBeGreaterThan(0);

    // A revalidação do mesmo horário relê o detalhe ainda aberto, mas o 409
    // recebido para essa versão continua valendo: o botão não reabre.
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() =>
      expect(consultasDoDetalhe(cenario).length).toBeGreaterThan(1),
    );
    expect(
      screen.getByRole('button', { name: 'Prazo de resposta encerrado' }),
    ).toBeDisabled();
    expect(
      screen.getByText('O prazo de resposta deste treino já encerrou.'),
    ).toBeInTheDocument();

    // A edição atua no mesmo ID, muda o horário e a revisão, e o detalhe
    // relido confirma a janela aberta sem remontar o botão.
    prepararReagendamento();
    await reagendarTreinoA(usuario);

    const liberado = await screen.findByRole('button', {
      name: 'Lembrar 1 sem resposta por push',
    });
    expect(liberado).toBeEnabled();
    expect(
      screen.queryByText('O prazo de resposta deste treino já encerrou.'),
    ).toBeNull();

    cenario.responderLembrete = () => resposta({ agendados: 2 });
    await usuario.click(liberado);

    expect(
      await screen.findByText('Envio programado para 2 atletas.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/A entrega acontece quando o provedor/),
    ).toBeNull();
    expect(chamadasDeLembrete(cenario)).toHaveLength(2);
  });

  it('mantém a vaga manual consumida do mesmo treino depois de editar o horário', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.responderLembrete = () =>
      resposta(
        {
          error: {
            code: 'reminder_already_used',
            message: 'o lembrete manual deste treino já foi usado',
          },
        },
        409,
      );
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );

    expect(
      await screen.findByText('O lembrete manual deste treino já foi usado.'),
    ).toBeInTheDocument();

    // A vaga é do treino, não da revisão: adiar o mesmo ID não devolve o
    // disparo manual.
    prepararReagendamento();
    await reagendarTreinoA(usuario);

    expect(
      screen.getByRole('button', { name: 'Lembrete manual já usado' }),
    ).toBeDisabled();
    expect(
      screen.getByText('O lembrete manual deste treino já foi usado.'),
    ).toBeInTheDocument();
    expect(chamadasDeLembrete(cenario)).toHaveLength(1);
  });

  it('mostra o prazo encerrado já no detalhe sem disparar o POST', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.detalhes[TREINO_A.id] = {
      ...(detalheDoTreinoA() as Record<string, unknown>),
      resposta_aberta: false,
    };
    renderizar();

    const botao = await screen.findByRole('button', {
      name: 'Prazo de resposta encerrado',
    });
    expect(botao).toBeDisabled();
    expect(chamadasDeLembrete(cenario)).toHaveLength(0);
  });

  it('não confirma sucesso quando o envio falha na rede e permite tentar de novo', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.falharLembrete.add(TREINO_A.id);
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );

    expect(
      await screen.findByText(
        'Não foi possível enviar o lembrete. Tente novamente.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Envio programado/)).toBeNull();

    cenario.falharLembrete.delete(TREINO_A.id);
    cenario.responderLembrete = () => resposta({ agendados: 2 });
    await usuario.click(
      screen.getByRole('button', { name: 'Lembrar 1 sem resposta por push' }),
    );

    expect(
      await screen.findByText('Envio programado para 2 atletas.'),
    ).toBeInTheDocument();
    expect(chamadasDeLembrete(cenario)).toHaveLength(2);
  });

  it.each([
    { caso: 'quantidade zero', corpo: { agendados: 0 } },
    { caso: 'quantidade fora do contrato', corpo: { agendados: '2' } },
    { caso: 'corpo sem quantidade', corpo: {} },
  ])(
    'não confirma sucesso quando o 200 vem fora do contrato ($caso)',
    async ({ corpo }) => {
      definirCategoriaCompartilhada('fem_base');
      cenario.responderLembrete = () => resposta(corpo);
      const usuario = userEvent.setup();
      renderizar();

      await usuario.click(
        await screen.findByRole('button', {
          name: 'Lembrar 1 sem resposta por push',
        }),
      );

      expect(
        await screen.findByText(
          'Não foi possível enviar o lembrete. Tente novamente.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Envio programado/)).toBeNull();
    },
  );

  it('descarta a resposta do lembrete quando a seleção muda durante a requisição', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.lembretesAdiados.set(TREINO_A.id, () => undefined);
    const usuario = userEvent.setup();
    renderizar();

    await usuario.click(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    );
    await screen.findByRole('button', { name: 'Enviando lembrete…' });

    await usuario.click(
      screen.getByRole('button', { name: /Treino de fundamentos/ }),
    );
    await screen.findByRole('heading', { name: 'Treino de fundamentos' });

    expect(
      await screen.findByRole('button', {
        name: 'Lembrar 1 sem resposta por push',
      }),
    ).toBeEnabled();

    const resolver = cenario.lembretesAdiados.get(TREINO_A.id);
    act(() => {
      resolver?.({ agendados: 2 });
    });

    await waitFor(() => {
      expect(screen.queryByText(/Envio programado/)).toBeNull();
    });
    expect(
      screen.getByRole('heading', { name: 'Treino de fundamentos' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Lembrar 1 sem resposta por push' }),
    ).toBeEnabled();
    expect(chamadasDeLembrete(cenario)).toHaveLength(1);

    cenario.responderLembrete = () => resposta({ agendados: 1 });
    await usuario.click(
      screen.getByRole('button', { name: 'Lembrar 1 sem resposta por push' }),
    );

    expect(
      await screen.findByText('Envio programado para 1 atleta.'),
    ).toBeInTheDocument();
    const chamadas = chamadasDeLembrete(cenario);
    expect(chamadas).toHaveLength(2);
    const segunda = chamadas[1];
    if (segunda === undefined) {
      throw new Error('o lembrete do segundo treino não foi chamado');
    }
    expect(urlDaChamada(segunda).pathname).toBe(
      `/api/admin/treinos/${TREINO_B.id}/lembrete`,
    );
    expect(corpoDaChamada(segunda)).toEqual({ categoria: 'fem_base' });
  });

  it('desativa o lembrete quando todos os atletas já responderam', async () => {
    definirCategoriaCompartilhada('masc_comp');
    renderizar();

    const botao = await screen.findByRole('button', {
      name: 'Todos os atletas já responderam',
    });
    expect(botao).toBeDisabled();
    expect(chamadasDeLembrete(cenario)).toHaveLength(0);
  });
});
