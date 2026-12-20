import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaAdminTreinos from '../app/admin/treinos/page';
import { chaveDaCategoriaDoAdmin } from '../components/admin/categoria-compartilhada';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import {
  consultasDaLista,
  criarCenario,
  detalheDoTreinoA,
  detalheDoTreinoAAtualizado,
  idsConsultadosNoDetalhe,
  instalarFetch,
  TREINO_A,
  urlDaChamada,
  type Cenario,
} from './b03-treinos-ajuda';

// Testes de B03 (D2): a categoria compartilhada com B01/B02, a seleção estável
// do treino, o descarte de leituras atrasadas, a revalidação por foco e o
// acompanhamento com contadores, abas e justificativas. O fetch é sintético e
// devolve somente o contrato HTTP combinado.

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

function categoriaDaListaConsultada(categoria: string) {
  return consultasDaLista(cenario).some(
    (chamada) => urlDaChamada(chamada).searchParams.get('categoria') === categoria,
  );
}

// Achado B03 de 6.3: seis fichas compartilham o mesmo nome e ocupam as três
// listas administrativas. Só o identificador opaco e estável da ficha separa os
// itens; o nome não pode ser a chave. Na atualização, as ausências trocam de
// ordem e a ficha A recebe outra justificativa, sem contaminar a ficha B.
const FICHA_HOMONIMA_A = '00000000-0000-4000-8000-000000000401';
const FICHA_HOMONIMA_B = '00000000-0000-4000-8000-000000000402';
const FICHA_HOMONIMA_C = '00000000-0000-4000-8000-000000000403';
const FICHA_HOMONIMA_D = '00000000-0000-4000-8000-000000000404';
const FICHA_HOMONIMA_E = '00000000-0000-4000-8000-000000000405';
const FICHA_HOMONIMA_F = '00000000-0000-4000-8000-000000000406';

function detalheComHomonimos(atualizado: boolean): unknown {
  const ausentes = [
    {
      id: FICHA_HOMONIMA_A,
      nome: 'Alex Homônimo',
      motivo: 'trabalho',
      observacao: atualizado
        ? 'Justificativa um atualizada.'
        : 'Justificativa um.',
    },
    {
      id: FICHA_HOMONIMA_B,
      nome: 'Alex Homônimo',
      motivo: 'estudos',
      observacao: 'Justificativa dois.',
    },
  ];

  return {
    ...(detalheDoTreinoA() as Record<string, unknown>),
    totais: { going: 2, absent: 2, pending: 2, total: 6 },
    confirmados: [
      {
        id: FICHA_HOMONIMA_C,
        nome: 'Alex Homônimo',
        posicao: 'Ponteiro',
      },
      {
        id: FICHA_HOMONIMA_D,
        nome: 'Alex Homônimo',
        posicao: 'Central',
      },
    ],
    ausentes: atualizado ? [ausentes[1], ausentes[0]] : ausentes,
    pendentes: [
      { id: FICHA_HOMONIMA_E, nome: 'Alex Homônimo' },
      { id: FICHA_HOMONIMA_F, nome: 'Alex Homônimo' },
    ],
  };
}

describe('B03 · treinos da administração', () => {
  it('usa a contagem de não lidas de B01 e o anúncio padrão no sino', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.naoLidas = 3;
    renderizar();

    await screen.findByText('2 vão · 1 não vai · 1 sem resposta');
    const sino = await screen.findByRole('link', {
      name: 'Notificações, 3 não lidas',
    });
    expect(within(sino).getByTestId('ponto-de-nao-lidas')).toBeInTheDocument();
    expect(within(sino).queryByText(/^\d+$/)).toBeNull();
    expect(
      cenario.chamadas.some((chamada) => {
        const url = urlDaChamada(chamada);
        return (
          url.pathname === '/api/notificacoes' &&
          url.searchParams.get('limit') === '1'
        );
      }),
    ).toBe(true);
  });

  it('não inventa contagem quando a leitura do sino falha', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.falharContagem = true;
    renderizar();

    await screen.findByText('2 vão · 1 não vai · 1 sem resposta');
    await waitFor(() =>
      expect(
        cenario.chamadas.some((chamada) => {
          const url = urlDaChamada(chamada);
          return url.pathname === '/api/notificacoes';
        }),
      ).toBe(true),
    );

    const sino = screen.getByRole('link', { name: 'Notificações' });
    expect(within(sino).queryByText(/^\d+$/)).not.toBeInTheDocument();
    expect(within(sino).queryByTestId('ponto-de-nao-lidas')).toBeNull();
  });

  it('preserva a categoria compartilhada e consulta somente o recorte escolhido', async () => {
    definirCategoriaCompartilhada('fem_base');
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('heading', { name: 'Treino técnico-tático' });
    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    expect(
      within(seletor).getByRole('button', { name: 'Feminino Base' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(categoriaDaListaConsultada('fem_base')).toBe(true);

    await usuario.click(
      within(seletor).getByRole('button', {
        name: 'Masculino Competição',
      }),
    );

    await screen.findByRole('heading', { name: 'Treino masculino' });
    await screen.findByText('0 vão · 0 não vão · 0 sem resposta');
    expect(
      window.localStorage.getItem(chaveDaCategoriaDoAdmin('admin-a')),
    ).toBe('masc_comp');
    expect(categoriaDaListaConsultada('masc_comp')).toBe(true);
    expect(screen.queryByText('Treino técnico-tático')).not.toBeInTheDocument();
    expect(
      within(seletor).getByRole('button', { name: 'Masculino Competição' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('descarta a lista atrasada da categoria anterior', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.listasAdiadas.set('fem_base', () => undefined);
    const usuario = userEvent.setup();
    renderizar();

    await waitFor(() =>
      expect(categoriaDaListaConsultada('fem_base')).toBe(true),
    );
    const seletor = await screen.findByRole('group', { name: 'Categorias' });
    await usuario.click(
      within(seletor).getByRole('button', {
        name: 'Masculino Competição',
      }),
    );

    await screen.findByRole('heading', { name: 'Treino masculino' });
    const resolver = cenario.listasAdiadas.get('fem_base');
    act(() => {
      resolver?.({ treinos: [TREINO_A] });
    });

    await waitFor(() => {
      expect(
        screen.queryByText('Treino técnico-tático'),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByText('Treino masculino')).toBeInTheDocument();
    expect(idsConsultadosNoDetalhe(cenario)).not.toContain(TREINO_A.id);
    expect(
      screen.queryByText('Não foi possível carregar os treinos desta categoria.'),
    ).not.toBeInTheDocument();
  });

  it('descarta o detalhe atrasado ao trocar de treino', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.detalhesAdiados.set(TREINO_A.id, () => undefined);
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByRole('group', { name: 'Treinos da categoria' });
    await waitFor(() =>
      expect(idsConsultadosNoDetalhe(cenario)).toContain(TREINO_A.id),
    );

    await usuario.click(
      screen.getByRole('button', { name: /Treino de fundamentos/ }),
    );
    await screen.findByText('2 vão · 0 não vão · 1 sem resposta');

    const resolver = cenario.detalhesAdiados.get(TREINO_A.id);
    act(() => {
      resolver?.(detalheDoTreinoAAtualizado());
    });

    await waitFor(() => {
      expect(
        screen.queryByText('1 vai · 2 não vão · 1 sem resposta'),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByText('2 vão · 0 não vão · 1 sem resposta'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Treino de fundamentos' }),
    ).toBeInTheDocument();
  });

  it('revalida ao recuperar o foco e atualiza contadores e justificativas', async () => {
    definirCategoriaCompartilhada('fem_base');
    renderizar();

    await screen.findByText('2 vão · 1 não vai · 1 sem resposta');
    const consultasAntes = idsConsultadosNoDetalhe(cenario).filter(
      (id) => id === TREINO_A.id,
    ).length;

    cenario.detalhes[TREINO_A.id] = detalheDoTreinoAAtualizado();
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await screen.findByText('1 vai · 2 não vão · 1 sem resposta');
    await waitFor(() => {
      const consultasDepois = idsConsultadosNoDetalhe(cenario).filter(
        (id) => id === TREINO_A.id,
      ).length;
      expect(consultasDepois).toBeGreaterThan(consultasAntes);
    });

    const usuario = userEvent.setup();
    await usuario.click(screen.getByRole('button', { name: 'Não vão (2)' }));
    expect(screen.getByText('Lucas Ferreira')).toBeInTheDocument();
    expect(screen.getByText('Trabalho')).toBeInTheDocument();
    expect(
      screen.getByText('“Plantão até 21h.”'),
    ).toBeInTheDocument();
  });

  it('mostra contadores e as listas de confirmados, ausentes e pendentes', async () => {
    definirCategoriaCompartilhada('fem_base');
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByText('2 vão · 1 não vai · 1 sem resposta');
    // A referência abre em "Não vão", com a justificativa administrativa.
    expect(
      screen.getByRole('button', { name: 'Não vão (1)' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Pedro Henrique')).toBeInTheDocument();
    expect(screen.getByText('Estudos')).toBeInTheDocument();
    expect(screen.getByText('Estudos')).toHaveClass(
      'bg-atencao-suave',
      'text-atencao',
    );
    expect(
      screen.getByText('“Prova final da faculdade, saio às 20h30.”'),
    ).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Vão (2)' }));
    expect(screen.getByText('Bruno Reis')).toBeInTheDocument();
    expect(screen.getByText('Ponteiro')).toBeInTheDocument();
    expect(screen.getByText('Ponteiro')).toHaveClass(
      'bg-sucesso-suave',
      'text-sucesso',
    );
    expect(
      screen.queryByText('Pedro Henrique'),
    ).not.toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Sem resp. (1)' }));
    expect(screen.getByText('Rafael Moura')).toBeInTheDocument();
    expect(screen.getByText('Pendente')).toBeInTheDocument();
    expect(screen.getByText('Pendente')).toHaveClass(
      'bg-surface-container-low',
      'text-on-surface-variant',
    );
  });

  it('separa fichas homônimas e reconcilia as justificativas pelo identificador', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.detalhes[TREINO_A.id] = detalheComHomonimos(false);
    renderizar();

    await screen.findByText('2 vão · 2 não vão · 2 sem resposta');
    const listaAusentes = screen.getByRole('list', { name: 'Ausentes' });
    expect(within(listaAusentes).getAllByRole('listitem')).toHaveLength(2);
    expect(within(listaAusentes).getAllByText('Alex Homônimo')).toHaveLength(2);

    const noDaFichaUm = screen
      .getByText('“Justificativa um.”')
      .closest('li');
    const noDaFichaDois = screen
      .getByText('“Justificativa dois.”')
      .closest('li');
    expect(noDaFichaUm).not.toBeNull();
    expect(noDaFichaDois).not.toBeNull();
    expect(noDaFichaUm).not.toBe(noDaFichaDois);

    // A revalidação por foco devolve as ausências na ordem inversa e só muda a
    // justificativa da ficha A. Com a chave pelo identificador, cada nó do DOM
    // acompanha a própria ficha; pelo nome, React reutilizaria os nós por
    // posição e misturaria as justificativas dos homônimos.
    cenario.detalhes[TREINO_A.id] = detalheComHomonimos(true);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText('“Justificativa um atualizada.”');

    const listaAtualizada = screen.getByRole('list', { name: 'Ausentes' });
    const itensAtualizados = within(listaAtualizada).getAllByRole('listitem');
    expect(itensAtualizados).toHaveLength(2);
    expect(itensAtualizados[0]).toBe(noDaFichaDois);
    expect(itensAtualizados[1]).toBe(noDaFichaUm);
    expect(noDaFichaUm?.textContent).toContain(
      '“Justificativa um atualizada.”',
    );
    expect(noDaFichaDois?.textContent).toContain('“Justificativa dois.”');

    // As outras duas listas também têm homônimos: somente o identificador
    // mantém as duas fichas separadas em cada aba.
    const usuario = userEvent.setup();
    await usuario.click(
      screen.getByRole('button', { name: 'Vão (2)' }),
    );
    const listaConfirmados = screen.getByRole('list', { name: 'Confirmados' });
    expect(within(listaConfirmados).getAllByRole('listitem')).toHaveLength(2);
    expect(within(listaConfirmados).getAllByText('Alex Homônimo')).toHaveLength(
      2,
    );
    expect(within(listaConfirmados).getByText('Ponteiro')).toBeInTheDocument();
    expect(within(listaConfirmados).getByText('Central')).toBeInTheDocument();

    await usuario.click(
      screen.getByRole('button', { name: 'Sem resp. (2)' }),
    );
    const listaPendentes = screen.getByRole('list', { name: 'Sem resposta' });
    expect(within(listaPendentes).getAllByRole('listitem')).toHaveLength(2);
    expect(within(listaPendentes).getAllByText('Alex Homônimo')).toHaveLength(2);
  });

  it('mostra o estado vazio da categoria sem inventar treino', async () => {
    definirCategoriaCompartilhada('fem_comp');
    renderizar();

    await screen.findByText(
      'Nenhum treino cadastrado nesta categoria. Crie o primeiro treino para começar o acompanhamento.',
    );
    expect(
      screen.queryByRole('group', { name: 'Treinos da categoria' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/vão · .*não vão/),
    ).not.toBeInTheDocument();
  });

  it('oferece nova tentativa quando a lista da categoria falha', async () => {
    definirCategoriaCompartilhada('fem_base');
    cenario.falharLista.add('fem_base');
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByText(
      'Não foi possível carregar os treinos desta categoria.',
    );
    cenario.falharLista.delete('fem_base');
    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    await screen.findByRole('heading', { name: 'Treino técnico-tático' });
  });
});
