import {
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaDaNovaCobranca } from '../components/financeiro/pagina-da-nova-cobranca';
import { ToastProvider } from '../components/ui/toast';

// Composição de B07 · Nova cobrança (change financeiro-pix, tarefa 3.1):
// o formulário publica pelo contrato atual de POST /api/admin/cobrancas
// para a categoria inteira (sem atleta_ids) ou para os atletas
// selecionados entre os destinatários ativos da categoria
// (GET /api/admin/cobrancas/destinatarios?categoria=<id>), validando
// título, valor em reais convertido para centavos inteiros, vencimento
// como data civil e seleção não vazia antes de qualquer envio. Estes
// testes cobrem os payloads exatos dos dois modos, a conversão do valor,
// as validações que barram o POST, os estados do formulário (envio em
// curso sem duplicar, erros 401/403/422 traduzidos sem perder o
// preenchimento), a troca de categoria (que limpa a seleção e relê os
// destinatários do novo recorte) e os destinos (voltar a B06 e retornar
// a ele depois de publicar). As respostas da API são sintéticas.

type Chamada = { url: string; init?: RequestInit };

type CorpoDaCriacao = {
  categoria: string;
  titulo: string;
  valor_centavos: number;
  vencimento: string;
  atleta_ids?: string[];
};

const PAINEL = [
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

const ANA = '00000000-0000-4000-8000-000000000301';
const BRUNO = '00000000-0000-4000-8000-000000000302';
const CARLA = '00000000-0000-4000-8000-000000000303';
const ELISA = '00000000-0000-4000-8000-000000000401';
const FABIA = '00000000-0000-4000-8000-000000000402';

const DESTINATARIOS: Record<string, Array<{ id: string; nome: string }>> = {
  masc_comp: [
    { id: ANA, nome: 'Ana Atleta' },
    { id: BRUNO, nome: 'Bruno Atleta' },
    { id: CARLA, nome: 'Carla Atleta' },
  ],
  masc_base: [],
  fem_comp: [],
  fem_base: [
    { id: ELISA, nome: 'Elisa Atleta' },
    { id: FABIA, nome: 'Fabia Atleta' },
  ],
};

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  empurradoPara: undefined as string | undefined,
  chamadas: [] as Chamada[],
  criacoes: [] as CorpoDaCriacao[],
  comportamento:
    'sucesso' as
      | 'sucesso'
      | 'atrasar'
      | '401'
      | '403'
      | '422-selecao'
      | '422-sem-destinatarios',
  falharDestinatariosUmaVez: false,
  resolverCriacaoAtrasada: null as null | (() => void),
}));

vi.mock('next/navigation', () => {
  // O mock devolve sempre o mesmo objeto, como o roteador do Next: um
  // objeto novo a cada render faria o efeito de destinatários repetir
  // a leitura a cada render, em laço até estourar a memória.
  const roteador = {
    push: (destino: string) => {
      cenario.empurradoPara = destino;
    },
    replace: (destino: string) => {
      cenario.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  };
  return {
    useRouter: () => roteador,
    usePathname: () => '/admin/financeiro/nova-cobranca',
    useSearchParams: () => new URLSearchParams(),
  };
});

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function erroDaApi(codigo: string, mensagem: string, status: number): Response {
  return resposta({ error: { code: codigo, message: mensagem } }, status);
}

function montarCenario() {
  window.localStorage.clear();
  cenario.substituidoPor = undefined;
  cenario.empurradoPara = undefined;
  cenario.chamadas.length = 0;
  cenario.criacoes.length = 0;
  cenario.comportamento = 'sucesso';
  cenario.falharDestinatariosUmaVez = false;
  cenario.resolverCriacaoAtrasada = null;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({ url: String(entrada), init });

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        return resposta({ categories: PAINEL });
      }

      if (
        url.pathname === '/api/admin/cobrancas/destinatarios' &&
        metodo === 'GET'
      ) {
        if (cenario.falharDestinatariosUmaVez) {
          cenario.falharDestinatariosUmaVez = false;
          return erroDaApi('internal', 'falha simulada', 500);
        }
        const categoria = url.searchParams.get('categoria') ?? '';
        return resposta({ atletas: DESTINATARIOS[categoria] ?? [] });
      }

      if (url.pathname === '/api/admin/cobrancas' && metodo === 'POST') {
        const corpo = JSON.parse(
          typeof init?.body === 'string' ? init.body : 'null',
        ) as CorpoDaCriacao;
        cenario.criacoes.push(corpo);

        if (cenario.comportamento === 'atrasar') {
          await new Promise<void>((resolver) => {
            cenario.resolverCriacaoAtrasada = resolver;
          });
        }
        switch (cenario.comportamento) {
          case '401':
            return erroDaApi('unauthorized', 'sessão ausente ou expirada', 401);
          case '403':
            return erroDaApi('forbidden', 'operação não permitida', 403);
          case '422-selecao':
            return erroDaApi('invalid_data', 'seleção de atletas inválida', 422);
          case '422-sem-destinatarios':
            return erroDaApi(
              'no_eligible_recipients',
              'nenhum atleta ativo elegível na categoria',
              422,
            );
        }

        const destinatarios =
          corpo.atleta_ids ?? (DESTINATARIOS[corpo.categoria] ?? []).map((a) => a.id);
        return resposta(
          {
            cobrancas: destinatarios.map((atletaId, indice) => ({
              id: `cobranca-sintetica-${indice}`,
              categoria: corpo.categoria,
              titulo: corpo.titulo,
              valor_centavos: corpo.valor_centavos,
              vencimento: corpo.vencimento,
              atleta_id: atletaId,
              estado: 'open',
            })),
          },
          201,
        );
      }

      throw new Error(`chamada inesperada em B07: ${metodo} ${url.pathname}`);
    }),
  );
}

function renderizarB07() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <ToastProvider>
        <PaginaDaNovaCobranca />
      </ToastProvider>
    </ProvedorDoAdmin>,
  );
}

function chamadasDosDestinatarios(categoria: string): Chamada[] {
  return cenario.chamadas.filter((chamada) => {
    const url = new URL(chamada.url, 'http://localhost:3000');
    return (
      url.pathname === '/api/admin/cobrancas/destinatarios' &&
      url.searchParams.get('categoria') === categoria
    );
  });
}

async function abrirFormulario() {
  const titulo = await screen.findByLabelText('Título da cobrança');
  expect(
    screen.getByRole('heading', { level: 1, name: 'Nova cobrança' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('link', { name: 'Voltar para o financeiro' }),
  ).toHaveAttribute('href', '/admin/financeiro');
  return {
    titulo,
    valor: screen.getByLabelText('Valor por atleta'),
    vencimento: screen.getByLabelText('Vencimento'),
  };
}

async function preencherValido(
  usuario: ReturnType<typeof userEvent.setup>,
  campos: {
    titulo: HTMLElement;
    valor: HTMLElement;
    vencimento: HTMLElement;
  },
  valorTexto = 'R$ 90,00',
) {
  await usuario.type(campos.titulo, 'Mensalidade de dezembro');
  await usuario.type(campos.valor, valorTexto);
  fireEvent.change(campos.vencimento, { target: { value: '2026-12-20' } });
}

beforeEach(montarCenario);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('B07 · composição e destinos', () => {
  it('publica para a categoria inteira sem atleta_ids e volta a B06', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );

    await waitFor(() => expect(cenario.criacoes).toHaveLength(1));
    expect(cenario.criacoes[0]).toEqual({
      categoria: 'masc_comp',
      titulo: 'Mensalidade de dezembro',
      valor_centavos: 9000,
      vencimento: '2026-12-20',
    });
    expect(cenario.criacoes[0]).not.toHaveProperty('atleta_ids');

    expect(
      (await screen.findAllByText('Cobranças publicadas para 3 atletas'))
        .length,
    ).toBeGreaterThan(0);
    await waitFor(() =>
      expect(cenario.empurradoPara).toBe('/admin/financeiro'),
    );
  });

  it('publica para os selecionados com atleta_ids na ordem da lista', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    await usuario.click(screen.getByLabelText(/selecionar atletas/i));
    const caixaBruno = await screen.findByRole('checkbox', {
      name: 'Bruno Atleta',
    });
    const caixaAna = screen.getByRole('checkbox', { name: 'Ana Atleta' });
    // A ordem do corpo é a da lista de destinatários, não a do clique.
    await usuario.click(caixaBruno);
    await usuario.click(caixaAna);

    await usuario.click(
      screen.getByRole('button', {
        name: 'Lançar para 2 atletas selecionados',
      }),
    );

    await waitFor(() => expect(cenario.criacoes).toHaveLength(1));
    expect(cenario.criacoes[0]).toEqual({
      categoria: 'masc_comp',
      titulo: 'Mensalidade de dezembro',
      valor_centavos: 9000,
      vencimento: '2026-12-20',
      atleta_ids: [ANA, BRUNO],
    });
  });
});

describe('B07 · validações do formulário', () => {
  it('envio vazio mostra os três erros de campo e não chama a API', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    await abrirFormulario();

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );

    expect(
      await screen.findByText('Informe o título da cobrança.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Informe um valor maior que zero, como R$ 90,00.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Informe o vencimento da cobrança.'),
    ).toBeInTheDocument();
    expect(cenario.criacoes).toHaveLength(0);
  });

  it('valor zero é inválido e não envia', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos, '0,00');

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );

    expect(
      await screen.findByText(
        'Informe um valor maior que zero, como R$ 90,00.',
      ),
    ).toBeInTheDocument();
    expect(cenario.criacoes).toHaveLength(0);
  });

  it.each<[string, number]>([
    ['90', 9000],
    ['90,00', 9000],
    ['90,5', 9050],
    ['1.234,56', 123456],
    ['R$ 29,90', 2990],
  ])('converte %s em %s centavos no corpo', async (texto, centavos) => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos, texto);

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );

    await waitFor(() => expect(cenario.criacoes).toHaveLength(1));
    expect(cenario.criacoes[0]?.valor_centavos).toBe(centavos);
  });

  it.each<[string]>([['abc'], ['90.00'], ['1,234'], ['-5']])(
    'rejeita o valor %s sem enviar',
    async (texto) => {
      const usuario = userEvent.setup();
      renderizarB07();
      const campos = await abrirFormulario();
      await preencherValido(usuario, campos, texto);

      await usuario.click(
        screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
      );

      expect(
        await screen.findByText(
          'Informe um valor maior que zero, como R$ 90,00.',
        ),
      ).toBeInTheDocument();
      expect(cenario.criacoes).toHaveLength(0);
    },
  );

  it('modo seleção sem marcados pede ao menos um atleta', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    await usuario.click(screen.getByLabelText(/selecionar atletas/i));
    expect(
      await screen.findByRole('checkbox', { name: 'Ana Atleta' }),
    ).toBeInTheDocument();

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar cobrança' }),
    );

    expect(
      await screen.findByText('Selecione pelo menos um atleta.'),
    ).toBeInTheDocument();
    expect(cenario.criacoes).toHaveLength(0);
  });
});

describe('B07 · troca de categoria e destinatários', () => {
  it('trocar de categoria limpa a seleção, relê os destinatários e publica no novo recorte', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    await usuario.click(screen.getByLabelText(/selecionar atletas/i));
    await usuario.click(
      await screen.findByRole('checkbox', { name: 'Ana Atleta' }),
    );
    expect(screen.getByText('1 selecionado')).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));

    // Os destinatários do novo recorte são relidos e os da anterior saem
    // da tela junto com os marcados nela.
    const caixaElisa = await screen.findByRole('checkbox', {
      name: 'Elisa Atleta',
    });
    expect(screen.queryByRole('checkbox', { name: 'Ana Atleta' })).toBeNull();
    expect(chamadasDosDestinatarios('fem_base').length).toBeGreaterThanOrEqual(1);
    expect(caixaElisa).not.toBeChecked();

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar cobrança' }),
    );
    expect(
      await screen.findByText('Selecione pelo menos um atleta.'),
    ).toBeInTheDocument();
    expect(cenario.criacoes).toHaveLength(0);

    await usuario.click(caixaElisa);
    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 1 atleta selecionado' }),
    );

    await waitFor(() => expect(cenario.criacoes).toHaveLength(1));
    expect(cenario.criacoes[0]).toEqual({
      categoria: 'fem_base',
      titulo: 'Mensalidade de dezembro',
      valor_centavos: 9000,
      vencimento: '2026-12-20',
      atleta_ids: [ELISA],
    });
  });

  it('voltar à categoria anterior não reativa a seleção feita nela', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    await usuario.click(screen.getByLabelText(/selecionar atletas/i));
    await usuario.click(
      await screen.findByRole('checkbox', { name: 'Ana Atleta' }),
    );
    expect(screen.getByText('1 selecionado')).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));
    expect(
      await screen.findByRole('checkbox', { name: 'Elisa Atleta' }),
    ).not.toBeChecked();

    await usuario.click(
      screen.getByRole('button', { name: 'Masculino Competição' }),
    );

    const caixaAna = await screen.findByRole('checkbox', {
      name: 'Ana Atleta',
    });
    // A seleção da primeira visita morreu na troca de categoria:
    // voltar ao recorte relê os destinatários, mas nenhum marcado
    // reaparece — o conjunto antigo não é reativado.
    expect(caixaAna).not.toBeChecked();
    expect(screen.getByText('0 selecionados')).toBeInTheDocument();
    expect(chamadasDosDestinatarios('masc_comp').length).toBeGreaterThanOrEqual(
      2,
    );

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar cobrança' }),
    );
    expect(
      await screen.findByText('Selecione pelo menos um atleta.'),
    ).toBeInTheDocument();
    expect(cenario.criacoes).toHaveLength(0);
  });

  it('falha ao carregar destinatários oferece nova tentativa só no modo seleção', async () => {
    const usuario = userEvent.setup();
    cenario.falharDestinatariosUmaVez = true;
    renderizarB07();
    await abrirFormulario();

    await usuario.click(screen.getByLabelText(/selecionar atletas/i));

    expect(
      await screen.findByText(
        'Não foi possível carregar os atletas desta categoria.',
      ),
    ).toBeInTheDocument();
    await usuario.click(
      screen.getByRole('button', { name: 'Tentar novamente' }),
    );

    expect(
      await screen.findByRole('checkbox', { name: 'Ana Atleta' }),
    ).toBeInTheDocument();
  });
});

describe('B07 · estados do envio', () => {
  it('422 de seleção e 403 de escopo são traduzidos sem perder o preenchimento nem navegar', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    await usuario.click(screen.getByLabelText(/selecionar atletas/i));
    await usuario.click(
      await screen.findByRole('checkbox', { name: 'Ana Atleta' }),
    );

    cenario.comportamento = '422-selecao';
    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 1 atleta selecionado' }),
    );
    expect(
      await screen.findByText(
        'A seleção inclui um atleta inelegível. Confira os destinatários selecionados e tente novamente.',
      ),
    ).toBeInTheDocument();
    expect(cenario.empurradoPara).toBeUndefined();
    expect(campos.titulo).toHaveValue('Mensalidade de dezembro');
    expect(
      screen.getByRole('checkbox', { name: 'Ana Atleta' }),
    ).toBeChecked();

    cenario.comportamento = '403';
    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 1 atleta selecionado' }),
    );
    expect(
      await screen.findByText(
        'Você não tem permissão para publicar cobranças nesta categoria.',
      ),
    ).toBeInTheDocument();
    expect(cenario.empurradoPara).toBeUndefined();
    expect(cenario.criacoes).toHaveLength(2);
  });

  it('categoria inteira sem destinatários mostra o 422 próprio', async () => {
    const usuario = userEvent.setup();
    cenario.comportamento = '422-sem-destinatarios';
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );

    expect(
      await screen.findByText(
        'Nenhum atleta ativo nesta categoria pode receber esta cobrança.',
      ),
    ).toBeInTheDocument();
    expect(cenario.empurradoPara).toBeUndefined();
  });

  it('401 volta ao login sem afirmar sucesso', async () => {
    const usuario = userEvent.setup();
    cenario.comportamento = '401';
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );

    await waitFor(() => expect(cenario.substituidoPor).toBe('/login'));
    expect(screen.queryByText(/publicadas para/)).not.toBeInTheDocument();
    expect(cenario.empurradoPara).toBeUndefined();
  });

  it('envio em curso trava o segundo clique em um único POST', async () => {
    const usuario = userEvent.setup();
    cenario.comportamento = 'atrasar';
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    const enviar = screen.getByRole('button', {
      name: 'Lançar para 6 atletas',
    });
    await usuario.click(enviar);
    await waitFor(() => expect(cenario.criacoes).toHaveLength(1));
    expect(enviar).toBeDisabled();

    fireEvent.click(enviar);
    fireEvent.submit(enviar.closest('form') as HTMLElement);
    expect(cenario.criacoes).toHaveLength(1);

    cenario.resolverCriacaoAtrasada?.();
    await waitFor(() =>
      expect(cenario.empurradoPara).toBe('/admin/financeiro'),
    );
    expect(cenario.criacoes).toHaveLength(1);
  });
});
