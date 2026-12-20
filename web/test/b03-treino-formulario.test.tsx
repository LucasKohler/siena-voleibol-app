import {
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
import { dataCivilDe, horaCivilDe } from '../components/admin/treinos/formato';
import { horaIsoParaHoraBR, isoParaDataBR } from '../lib/formato-data-hora';
import {
  criarCenario,
  detalheDoTreinoA,
  instalarFetch,
  resposta,
  TREINO_A,
  TREINO_DA_SERIE_1,
  TREINO_DA_SERIE_2,
  type Cenario,
} from './b03-treinos-ajuda';

// Testes do formulário de B03 (D1/D2): recorrência semanal com data final
// inclusiva, validação do término e da data final, edição apenas do ID
// selecionado com data/hora civis e conflito de revisão sem regravação cega.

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
  window.localStorage.setItem(chaveDaCategoriaDoAdmin('admin-a'), 'fem_base');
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

async function abrirNovoTreino(): Promise<HTMLElement> {
  const usuario = userEvent.setup();
  await screen.findByRole('button', { name: 'Novo treino' });
  await usuario.click(screen.getByRole('button', { name: 'Novo treino' }));
  return screen.findByRole('dialog', { name: 'Novo treino' });
}

async function abrirEdicao(): Promise<HTMLElement> {
  const usuario = userEvent.setup();
  await screen.findByText('2 vão · 1 não vai · 1 sem resposta');
  await usuario.click(screen.getByRole('button', { name: 'Editar treino' }));
  return screen.findByRole('dialog', { name: 'Editar treino' });
}

function chamadasDeMetodo(metodo: string) {
  return cenario.chamadas.filter(
    (chamada) => (chamada.init?.method ?? 'GET').toUpperCase() === metodo,
  );
}

async function preencherNovoTreino(
  formulario: HTMLElement,
  usuario: ReturnType<typeof userEvent.setup>,
) {
  await usuario.type(
    within(formulario).getByLabelText('Título'),
    'Treino de quinta',
  );
  fireEvent.change(within(formulario).getByLabelText('Data'), {
    target: { value: '10/12/2026' },
  });
  fireEvent.change(within(formulario).getByLabelText('Início'), {
    target: { value: '19h30' },
  });
  await usuario.type(
    within(formulario).getByLabelText('Local'),
    'Ginásio Siena',
  );
}

describe('B03 · formulário de treino', () => {
  it('cria a série semanal com data final inclusiva e chave de idempotência', async () => {
    cenario.treinos.fem_base = [];
    cenario.responderCriacao = () => {
      cenario.treinos.fem_base = [TREINO_DA_SERIE_1, TREINO_DA_SERIE_2];
      return resposta({ treinos: [TREINO_DA_SERIE_1, TREINO_DA_SERIE_2] });
    };
    const usuario = userEvent.setup();
    renderizar();

    await screen.findByText(
      'Nenhum treino cadastrado nesta categoria. Crie o primeiro treino para começar o acompanhamento.',
    );
    const formulario = await abrirNovoTreino();

    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Treino de quinta',
    );
    fireEvent.change(within(formulario).getByLabelText('Data'), {
      target: { value: '10/12/2026' },
    });
    fireEvent.change(within(formulario).getByLabelText('Início'), {
      target: { value: '19h30' },
    });
    fireEvent.change(within(formulario).getByLabelText('Término (opcional)'), {
      target: { value: '21h30' },
    });
    await usuario.type(
      within(formulario).getByLabelText('Local'),
      'Ginásio Siena',
    );
    fireEvent.change(
      within(formulario).getByLabelText('Repetir semanalmente até (opcional)'),
      { target: { value: '24/12/2026' } },
    );

    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    await waitFor(() => expect(cenario.corpoDoPost).not.toBeNull());
    expect(cenario.corpoDoPost).toMatchObject({
      categoria: 'fem_base',
      titulo: 'Treino de quinta',
      data: '2026-12-10',
      hora_inicio: '19:30',
      hora_fim: '21:30',
      local: 'Ginásio Siena',
      repetir_ate: '2026-12-24',
    });

    const [post] = chamadasDeMetodo('POST');
    expect(post).toBeDefined();
    const cabecalhos = new Headers(post?.init?.headers);
    expect(cabecalhos.get('Idempotency-Key')).toBeTruthy();

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    const daSerie = await screen.findAllByRole('button', {
      name: /Treino da série/,
    });
    expect(daSerie).toHaveLength(2);
    expect(chamadasDeMetodo('POST')).toHaveLength(1);
  });

  it('recusa a data final anterior e o término não posterior ao início', async () => {
    renderizar();
    const formulario = await abrirNovoTreino();
    const usuario = userEvent.setup();

    await usuario.type(
      within(formulario).getByLabelText('Título'),
      'Treino inválido',
    );
    fireEvent.change(within(formulario).getByLabelText('Data'), {
      target: { value: '10/12/2026' },
    });
    fireEvent.change(within(formulario).getByLabelText('Início'), {
      target: { value: '19h30' },
    });
    await usuario.type(
      within(formulario).getByLabelText('Local'),
      'Ginásio Siena',
    );
    fireEvent.change(
      within(formulario).getByLabelText('Repetir semanalmente até (opcional)'),
      { target: { value: '09/12/2026' } },
    );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    expect(
      within(formulario).getByText(
        'A data final da repetição precisa ser igual ou posterior à data do treino.',
      ),
    ).toBeInTheDocument();
    expect(cenario.corpoDoPost).toBeNull();

    fireEvent.change(
      within(formulario).getByLabelText('Repetir semanalmente até (opcional)'),
      { target: { value: '' } },
    );
    fireEvent.change(
      within(formulario).getByLabelText('Término (opcional)'),
      { target: { value: '19h30' } },
    );
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    expect(
      within(formulario).getByText('O término precisa ser posterior ao início.'),
    ).toBeInTheDocument();
    expect(cenario.corpoDoPost).toBeNull();
  });

  it('edita apenas o treino selecionado com data e hora civis e a revisão exibida', async () => {
    cenario.responderEdicao = (id, corpo) => {
      const atualizado = {
        ...TREINO_A,
        local: String(corpo.local),
        revisao: TREINO_A.revisao + 1,
      };
      cenario.detalhes[id] = {
        ...(detalheDoTreinoA() as Record<string, unknown>),
        local: atualizado.local,
        revisao: atualizado.revisao,
      };
      cenario.treinos.fem_base = cenario.treinos.fem_base.map((treino) =>
        treino.id === id ? atualizado : treino,
      );
      return resposta({ treinos: [atualizado] });
    };
    const usuario = userEvent.setup();
    renderizar();
    const formulario = await abrirEdicao();

    expect(
      (within(formulario).getByLabelText('Título') as HTMLInputElement).value,
    ).toBe(TREINO_A.titulo);
    expect(
      (within(formulario).getByLabelText('Data') as HTMLInputElement).value,
    ).toBe(isoParaDataBR(dataCivilDe(TREINO_A.inicio) ?? ''));
    expect(
      (within(formulario).getByLabelText('Início') as HTMLInputElement).value,
    ).toBe(horaIsoParaHoraBR(horaCivilDe(TREINO_A.inicio) ?? ''));
    expect(
      (
        within(formulario).getByLabelText(
          'Término (opcional)',
        ) as HTMLInputElement
      ).value,
    ).toBe(horaIsoParaHoraBR(horaCivilDe(TREINO_A.fim ?? '') ?? ''));

    const campoLocal = within(formulario).getByLabelText('Local');
    await usuario.clear(campoLocal);
    await usuario.type(campoLocal, 'Ginásio Siena · Quadra 2');
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );

    await waitFor(() => expect(cenario.corpoDoPatch).not.toBeNull());
    expect(cenario.corpoDoPatch?.id).toBe(TREINO_A.id);
    expect(cenario.corpoDoPatch?.corpo).toMatchObject({
      categoria: 'fem_base',
      titulo: TREINO_A.titulo,
      data: dataCivilDe(TREINO_A.inicio),
      hora_inicio: horaCivilDe(TREINO_A.inicio),
      hora_fim: horaCivilDe(TREINO_A.fim ?? ''),
      local: 'Ginásio Siena · Quadra 2',
      revisao: TREINO_A.revisao,
    });
    expect(cenario.corpoDoPatch?.corpo).not.toHaveProperty('repetir_ate');

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    const patch = chamadasDeMetodo('PATCH');
    expect(patch).toHaveLength(1);
    expect(String(patch[0]?.url)).toContain(`/api/admin/treinos/${TREINO_A.id}`);
    expect(await screen.findByText(/Quadra 2/)).toBeInTheDocument();
  });

  it('em conflito de revisão pede a atualização e não regrava sozinho', async () => {
    const usuario = userEvent.setup();
    renderizar();
    const formulario = await abrirEdicao();

    const campoLocal = within(formulario).getByLabelText('Local');
    await usuario.clear(campoLocal);
    await usuario.type(campoLocal, 'Ginásio Siena · Quadra 3');

    cenario.responderEdicao = () =>
      resposta({ error: { code: 'revision_conflict' } }, 409);
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Salvar alterações' }),
    );

    expect(
      await within(formulario).findByText(
        'O treino mudou desde a abertura. Atualize o treino para ver a revisão atual antes de editar de novo.',
      ),
    ).toBeInTheDocument();
    expect(chamadasDeMetodo('PATCH')).toHaveLength(1);

    cenario.detalhes[TREINO_A.id] = {
      ...(detalheDoTreinoA() as Record<string, unknown>),
      local: 'Ginásio Siena · Outra edição',
      revisao: TREINO_A.revisao + 1,
    };
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Atualizar treino' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await waitFor(() => {
      expect(chamadasDeMetodo('PATCH')).toHaveLength(1);
    });
    await screen.findByText(/Outra edição/);

    const reaberto = await abrirEdicao();
    expect(
      (within(reaberto).getByLabelText('Local') as HTMLInputElement).value,
    ).toBe('Ginásio Siena · Outra edição');
    expect(
      (within(reaberto).getByLabelText('Título') as HTMLInputElement).value,
    ).toBe(TREINO_A.titulo);
  });

  const casosDeResultadoIncerto: Array<{
    caso: string;
    primeiraResposta: () => Response;
  }> = [
    {
      caso: 'falha de rede',
      primeiraResposta: () => {
        throw new TypeError('falha de rede simulada');
      },
    },
    {
      caso: '5xx ambíguo',
      primeiraResposta: () => resposta({ error: { code: 'internal' } }, 503),
    },
    {
      caso: '2xx sem contrato',
      primeiraResposta: () => resposta({ treinos: [] }, 201),
    },
  ];

  it.each(casosDeResultadoIncerto)(
    'em resultado incerto ($caso) preserva o rascunho e reenvia a mesma chave e o mesmo corpo',
    async ({ primeiraResposta }) => {
      cenario.treinos.fem_base = [];
      let tentativas = 0;
      cenario.responderCriacao = () => {
        tentativas += 1;
        if (tentativas === 1) {
          return primeiraResposta();
        }
        cenario.treinos.fem_base = [TREINO_DA_SERIE_1];
        return resposta({ treinos: [TREINO_DA_SERIE_1] }, 201);
      };
      const usuario = userEvent.setup();
      renderizar();

      const formulario = await abrirNovoTreino();
      await preencherNovoTreino(formulario, usuario);
      await usuario.click(
        within(formulario).getByRole('button', { name: 'Criar treino' }),
      );

      expect(
        await within(formulario).findByText(
          'Não foi possível confirmar a criação do treino. O rascunho foi preservado; tente novamente para reenviar a mesma tentativa.',
        ),
      ).toBeInTheDocument();
      expect(
        (within(formulario).getByLabelText('Título') as HTMLInputElement).value,
      ).toBe('Treino de quinta');
      expect(within(formulario).getByLabelText('Título')).toBeDisabled();

      const posts = chamadasDeMetodo('POST');
      expect(posts).toHaveLength(1);
      const primeiraChave = new Headers(
        posts[0]?.init?.headers,
      ).get('Idempotency-Key');
      const primeiroCorpo = String(posts[0]?.init?.body);

      await usuario.click(
        within(formulario).getByRole('button', { name: 'Tentar novamente' }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );

      const tentativasFeitas = chamadasDeMetodo('POST');
      expect(tentativasFeitas).toHaveLength(2);
      expect(
        new Headers(tentativasFeitas[1]?.init?.headers).get(
          'Idempotency-Key',
        ),
      ).toBe(primeiraChave);
      expect(String(tentativasFeitas[1]?.init?.body)).toBe(primeiroCorpo);
      expect(
        await screen.findAllByRole('button', { name: /Treino da série/ }),
      ).toHaveLength(1);
    },
  );

  it('trata o 409 de criação com feedback próprio, sem CTA de edição e sem descartar o rascunho', async () => {
    cenario.treinos.fem_base = [];
    cenario.responderCriacao = () =>
      resposta({ error: { code: 'conflict' } }, 409);
    const usuario = userEvent.setup();
    renderizar();

    const formulario = await abrirNovoTreino();
    await preencherNovoTreino(formulario, usuario);
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    expect(
      await within(formulario).findByText(
        'Esta tentativa tem um conflito com uma criação já registrada. Nenhum treino novo foi criado e o rascunho foi preservado.',
      ),
    ).toBeInTheDocument();
    expect(
      within(formulario).queryByRole('button', { name: 'Atualizar treino' }),
    ).not.toBeInTheDocument();
    expect(
      within(formulario).queryByRole('button', { name: 'Criar treino' }),
    ).not.toBeInTheDocument();
    expect(
      (within(formulario).getByLabelText('Local') as HTMLInputElement).value,
    ).toBe('Ginásio Siena');
    expect(within(formulario).getByLabelText('Local')).toBeDisabled();
    await waitFor(() => expect(chamadasDeMetodo('POST')).toHaveLength(1));
  });

  it('depois de rejeição inequívoca permite corrigir o formulário e cria com chave nova', async () => {
    cenario.treinos.fem_base = [];
    let tentativas = 0;
    cenario.responderCriacao = () => {
      tentativas += 1;
      if (tentativas === 1) {
        return resposta({ error: { code: 'invalid_request' } }, 400);
      }
      cenario.treinos.fem_base = [TREINO_DA_SERIE_1];
      return resposta({ treinos: [TREINO_DA_SERIE_1] }, 201);
    };
    const usuario = userEvent.setup();
    renderizar();

    const formulario = await abrirNovoTreino();
    await preencherNovoTreino(formulario, usuario);
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    expect(
      await within(formulario).findByText(
        'Não foi possível salvar o treino. Tente novamente.',
      ),
    ).toBeInTheDocument();
    const campoLocal = within(formulario).getByLabelText('Local');
    expect(campoLocal).not.toBeDisabled();
    await usuario.clear(campoLocal);
    await usuario.type(campoLocal, 'Ginásio Siena · Quadra 2');
    await usuario.click(
      within(formulario).getByRole('button', { name: 'Criar treino' }),
    );

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    const posts = chamadasDeMetodo('POST');
    expect(posts).toHaveLength(2);
    const primeiraChave = new Headers(
      posts[0]?.init?.headers,
    ).get('Idempotency-Key');
    const segundaChave = new Headers(
      posts[1]?.init?.headers,
    ).get('Idempotency-Key');
    expect(segundaChave).toBeTruthy();
    expect(segundaChave).not.toBe(primeiraChave);
    expect(JSON.parse(String(posts[1]?.init?.body))).toMatchObject({
      local: 'Ginásio Siena · Quadra 2',
    });
  });
});
