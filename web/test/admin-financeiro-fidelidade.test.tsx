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
import { PaginaDoFinanceiro } from '../components/financeiro/pagina-do-financeiro';
import { ToastProvider } from '../components/ui/toast';

// Fidelidade e área sensível de B06 (Financeiro) e B07 (Nova cobrança):
//
// B06 — o resumo mensal da categoria selecionada vem de
// GET /api/admin/financeiro/cobrancas?categoria=<id> (resumo_mensal com
// recebido_centavos, em_aberto_centavos e pendentes_revisao_quantidade),
// fica antes da configuração global do código PIX no DOM, acompanha a
// troca de categoria sem mexer no PIX nem no atalho para B07 e degrada
// com segurança quando o resumo vem ausente ou nulo, preservando a fila
// de comprovantes e a configuração do PIX.
//
// B07 — a abertura mostra os controles de repetição mensal e a prévia
// do lançamento, que acompanha título, valor, vencimento e destinatários;
// o vencimento usa o CampoDataBR (dd/mm/aaaa, inputMode numérico), rejeita
// data inexistente sem chamar a API e envia a data civil ISO no POST; as
// ações principais são em bloco e as regras de destinatários (categoria
// inteira sem atleta_ids, seleção manual com atleta_ids e erros 422
// traduzidos) seguem valendo.
//
// As respostas da API são sintéticas e nenhuma chamada externa é feita.

type Chamada = { url: string; metodo: string; init?: RequestInit };

type CorpoDaCriacao = {
  categoria: string;
  titulo: string;
  valor_centavos: number;
  vencimento: string;
  atleta_ids?: string[];
};

type ResumoMensalBruto = {
  recebido_centavos: number;
  em_aberto_centavos: number;
  pendentes_revisao_quantidade: number;
};

type ComprovanteBruto = {
  id: string;
  cobranca_id: string;
  categoria: string;
  atleta_id: string;
  atleta_nome: string;
  titulo: string;
  valor_centavos: number;
  vencimento: string;
  estado: string;
  enviado_em: string;
};

const PAINEL = [
  {
    category_id: 'masc_comp',
    name: 'Masculino Competição',
    active_athletes: 6,
    pending_registrations: 2,
    pending_receipts: 2,
    pending_total: 4,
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
    pending_receipts: 1,
    pending_total: 1,
  },
];

const CODIGO_PIX =
  '00020126390014BR.GOV.BCB.PIX0117pix@siena.invalid5204000053039865802BR5913FULANO DE TAL6009SAO PAULO62070503***63040F3D';

const ANA = '00000000-0000-4000-8000-000000000301';
const BRUNO = '00000000-0000-4000-8000-000000000302';

const DESTINATARIOS: Record<string, Array<{ id: string; nome: string }>> = {
  masc_comp: [
    { id: ANA, nome: 'Ana Atleta' },
    { id: BRUNO, nome: 'Bruno Atleta' },
  ],
  masc_base: [],
  fem_comp: [],
  fem_base: [],
};

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  empurradoPara: undefined as string | undefined,
  chamadas: [] as Chamada[],
  criacoes: [] as CorpoDaCriacao[],
  resumos: {} as Record<string, ResumoMensalBruto | null>,
  filas: {} as Record<string, ComprovanteBruto[]>,
  comportamentoDaCriacao: 'sucesso' as
    | 'sucesso'
    | '422-selecao'
    | '422-sem-destinatarios',
}));

vi.mock('next/navigation', () => {
  // O roteador é sempre o mesmo objeto, como no Next: um objeto novo por
  // render faria os efeitos de leitura repetirem as requisições em laço.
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
    usePathname: () => '/admin/financeiro',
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

function comprovanteDaAna(): ComprovanteBruto {
  return {
    id: 'envio-ana',
    cobranca_id: 'cobranca-envio-ana',
    categoria: 'masc_comp',
    atleta_id: ANA,
    atleta_nome: 'Ana Atleta',
    titulo: 'Mensalidade de dezembro',
    valor_centavos: 9000,
    vencimento: '2026-12-20',
    estado: 'receipt_under_review',
    enviado_em: '2026-12-01T15:30:00.000Z',
  };
}

function montarCenario() {
  window.localStorage.clear();
  cenario.substituidoPor = undefined;
  cenario.empurradoPara = undefined;
  cenario.chamadas.length = 0;
  cenario.criacoes.length = 0;
  cenario.resumos = {
    masc_comp: {
      recebido_centavos: 120000,
      em_aberto_centavos: 35000,
      pendentes_revisao_quantidade: 2,
    },
    fem_base: {
      recebido_centavos: 5000,
      em_aberto_centavos: 1200,
      pendentes_revisao_quantidade: 1,
    },
  };
  cenario.filas = {
    masc_comp: [comprovanteDaAna()],
    masc_base: [],
    fem_comp: [],
    fem_base: [],
  };
  cenario.comportamentoDaCriacao = 'sucesso';

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({
        url: String(entrada),
        metodo,
        init,
      });

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        return resposta({ categories: PAINEL });
      }

      if (url.pathname === '/api/admin/financeiro/pix' && metodo === 'GET') {
        return resposta({
          codigo_pix: CODIGO_PIX,
          atualizado_por: 'admin-global',
          atualizado_em: '2026-11-30T12:00:00.000Z',
        });
      }

      if (
        url.pathname === '/api/admin/financeiro/comprovantes' &&
        metodo === 'GET'
      ) {
        const categoria = url.searchParams.get('categoria') ?? '';
        return resposta({ comprovantes: cenario.filas[categoria] ?? [] });
      }

      if (
        url.pathname === '/api/admin/financeiro/cobrancas' &&
        metodo === 'GET'
      ) {
        const categoria = url.searchParams.get('categoria') ?? '';
        const envelope: Record<string, unknown> = { cobrancas: [] };
        if (Object.prototype.hasOwnProperty.call(cenario.resumos, categoria)) {
          envelope.resumo_mensal = cenario.resumos[categoria];
        }
        return resposta(envelope);
      }

      if (
        url.pathname === '/api/admin/cobrancas/destinatarios' &&
        metodo === 'GET'
      ) {
        const categoria = url.searchParams.get('categoria') ?? '';
        return resposta({ atletas: DESTINATARIOS[categoria] ?? [] });
      }

      if (url.pathname === '/api/admin/cobrancas' && metodo === 'POST') {
        const corpo = JSON.parse(
          typeof init?.body === 'string' ? init.body : 'null',
        ) as CorpoDaCriacao;
        cenario.criacoes.push(corpo);

        if (cenario.comportamentoDaCriacao === '422-selecao') {
          return erroDaApi('invalid_data', 'seleção de atletas inválida', 422);
        }
        if (cenario.comportamentoDaCriacao === '422-sem-destinatarios') {
          return erroDaApi(
            'no_eligible_recipients',
            'nenhum atleta ativo elegível na categoria',
            422,
          );
        }

        const destinatarios =
          corpo.atleta_ids ??
          (DESTINATARIOS[corpo.categoria] ?? []).map((atleta) => atleta.id);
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

      throw new Error(`chamada inesperada: ${metodo} ${url.pathname}`);
    }),
  );
}

function renderizarB06() {
  return render(
    <ProvedorDoAdmin adminId="admin-a">
      <ToastProvider>
        <PaginaDoFinanceiro />
      </ToastProvider>
    </ProvedorDoAdmin>,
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

function chamadasDoResumo(categoria: string): Chamada[] {
  return cenario.chamadas.filter((chamada) => {
    const url = new URL(chamada.url, 'http://localhost:3000');
    return (
      url.pathname === '/api/admin/financeiro/cobrancas' &&
      url.searchParams.get('categoria') === categoria
    );
  });
}

function localizarResumoMensal(): HTMLElement | null {
  for (const candidato of screen.queryAllByText(/recebido/i)) {
    let atual: HTMLElement | null = candidato;
    while (atual !== null) {
      const texto = atual.textContent ?? '';
      if (
        /em aberto/i.test(texto) &&
        /pendentes de revis[aã]o/i.test(texto)
      ) {
        return atual;
      }
      atual = atual.parentElement;
    }
  }
  return null;
}

async function acharResumoMensal(): Promise<HTMLElement> {
  return waitFor(() => {
    const encontrado = localizarResumoMensal();
    if (encontrado === null) {
      throw new Error('Resumo mensal ainda não renderizado');
    }
    return encontrado;
  });
}

function localizarControleDeRepeticao(): HTMLElement | null {
  const rotulos = screen.queryAllByText(
    /repetir|repeti[çc][aã]o|recorr[eê]ncia/i,
  );
  for (const rotulo of rotulos) {
    let atual: HTMLElement | null = rotulo;
    for (
      let nivel = 0;
      atual !== null && nivel < 6;
      nivel += 1, atual = atual.parentElement
    ) {
      const texto = atual.textContent ?? '';
      const temControle =
        atual.querySelector(
          'input, select, button, [role="checkbox"], [role="switch"], [role="combobox"], [role="radiogroup"]',
        ) !== null;
      if (
        temControle &&
        /todo m[eê]s|mensal|n[aã]o repetir|[uú]nica/i.test(texto)
      ) {
        return atual;
      }
    }
  }
  return null;
}

function localizarPrevia(): HTMLElement | null {
  for (const rotulo of screen.queryAllByText(/pr[eé]via/i)) {
    let atual: HTMLElement | null = rotulo;
    for (
      let nivel = 0;
      atual !== null && nivel < 6;
      nivel += 1, atual = atual.parentElement
    ) {
      const texto = atual.textContent ?? '';
      if (/(vence|vencimento)/i.test(texto) && /R\$/.test(texto)) {
        return atual;
      }
    }
  }
  return null;
}

beforeEach(montarCenario);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('B06 · resumo mensal e fidelidade do financeiro', () => {
  it('mostra o resumo mensal da categoria antes da configuração do PIX', async () => {
    renderizarB06();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Financeiro' }),
    ).toBeInTheDocument();

    const resumo = await acharResumoMensal();
    expect(resumo).toBeVisible();
    expect(resumo).toHaveTextContent(/recebido/i);
    expect(resumo).toHaveTextContent(/em aberto/i);
    expect(resumo).toHaveTextContent(/pendentes de revis[aã]o/i);
    expect(resumo).toHaveTextContent(/R\$\s*1\.200,00/);
    expect(resumo).toHaveTextContent(/R\$\s*350,00/);
    expect(resumo.textContent ?? '').toMatch(/(?:^|\D)2(?:\D|$)/);

    const pixTitulo = await screen.findByText(/código pix do clube/i);
    expect(
      resumo.compareDocumentPosition(pixTitulo) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    expect(chamadasDoResumo('masc_comp').length).toBeGreaterThanOrEqual(1);
  });

  it('troca de categoria atualiza o resumo mantendo o PIX global e o link para B07', async () => {
    const usuario = userEvent.setup();
    renderizarB06();

    const resumoInicial = await acharResumoMensal();
    expect(resumoInicial).toHaveTextContent(/R\$\s*1\.200,00/);
    expect(await screen.findByLabelText('PIX copia e cola')).toHaveValue(
      CODIGO_PIX,
    );

    await usuario.click(
      screen.getByRole('button', { name: 'Feminino Base' }),
    );

    await waitFor(() => {
      const resumo = localizarResumoMensal();
      expect(resumo).not.toBeNull();
      expect(resumo).toHaveTextContent(/R\$\s*50,00/);
      expect(resumo).toHaveTextContent(/R\$\s*12,00/);
      expect(resumo).not.toHaveTextContent(/R\$\s*1\.200,00/);
    });

    expect(
      screen.getByLabelText('PIX copia e cola'),
    ).toHaveValue(CODIGO_PIX);
    const linkNovaCobranca = screen.getByRole('link', {
      name: /nova cobrança/i,
    });
    expect(linkNovaCobranca).toBeVisible();
    expect(linkNovaCobranca).toHaveAttribute(
      'href',
      '/admin/financeiro/nova-cobranca',
    );
    expect(chamadasDoResumo('fem_base').length).toBeGreaterThanOrEqual(1);
  });

  it('degrada com segurança quando resumo_mensal vem ausente ou nulo', async () => {
    for (const variante of ['ausente', 'nulo'] as const) {
      montarCenario();
      if (variante === 'ausente') {
        delete cenario.resumos.masc_comp;
      } else {
        cenario.resumos.masc_comp = null;
      }

      const { unmount } = renderizarB06();

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Financeiro' }),
      ).toBeInTheDocument();
      await waitFor(() =>
        expect(chamadasDoResumo('masc_comp').length).toBeGreaterThanOrEqual(1),
      );
      expect(await screen.findByLabelText('PIX copia e cola')).toHaveValue(
        CODIGO_PIX,
      );
      expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
      expect(
        screen.queryByText(/não foi possível carregar/i),
      ).not.toBeInTheDocument();

      unmount();
    }
  });
});

describe('B07 · fidelidade da nova cobrança', () => {
  it('mostra repetição mensal e prévia atualizada por título, valor, vencimento e destinatários', async () => {
    const usuario = userEvent.setup();
    renderizarB07();

    const titulo = await screen.findByLabelText('Título da cobrança');
    const valor = screen.getByLabelText('Valor por atleta');
    const vencimento = screen.getByLabelText('Vencimento');

    await waitFor(() => {
      const repeticao = localizarControleDeRepeticao();
      expect(repeticao).not.toBeNull();
      expect(repeticao).toBeVisible();
    });
    const previaInicial = localizarPrevia();
    expect(previaInicial).not.toBeNull();
    expect(previaInicial).toBeVisible();

    await usuario.type(titulo, 'Mensalidade de dezembro');
    await usuario.type(valor, 'R$ 90,00');
    fireEvent.change(vencimento, { target: { value: '20/12/2026' } });

    await waitFor(() => {
      const previa = localizarPrevia();
      expect(previa).not.toBeNull();
      expect(previa).toHaveTextContent('Mensalidade de dezembro');
      expect(previa).toHaveTextContent(/R\$\s*90,00/);
      expect(previa).toHaveTextContent(/20\/12/);
    });

    await usuario.click(screen.getByLabelText(/selecionar atletas/i));
    const caixaAna = await screen.findByRole('checkbox', {
      name: 'Ana Atleta',
    });
    const previaAntesDaSelecao = localizarPrevia()?.textContent ?? '';

    await usuario.click(caixaAna);

    await waitFor(() => {
      const texto = localizarPrevia()?.textContent ?? '';
      expect(texto).not.toBe(previaAntesDaSelecao);
      expect(texto).toMatch(
        /Ana Atleta|1\s+(?:atleta|selecionado|destinat[aá]rio)|\b1\b/i,
      );
    });
  });

  it('usa data dd/mm/aaaa, rejeita 31/02/2026 sem POST e envia o vencimento ISO', async () => {
    const usuario = userEvent.setup();
    renderizarB07();

    const titulo = await screen.findByLabelText('Título da cobrança');
    const valor = screen.getByLabelText('Valor por atleta');
    const vencimento = screen.getByLabelText('Vencimento');

    expect(vencimento).toHaveAttribute('type', 'text');
    expect(vencimento).toHaveAttribute('inputmode', 'numeric');
    expect(vencimento).toHaveAttribute('placeholder', 'dd/mm/aaaa');

    await usuario.type(titulo, 'Mensalidade de dezembro');
    await usuario.type(valor, 'R$ 90,00');

    fireEvent.change(vencimento, { target: { value: '31/02/2026' } });
    expect(vencimento).toHaveValue('31/02/2026');

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );
    expect(
      await screen.findByText(/informe o vencimento/i),
    ).toBeInTheDocument();
    expect(cenario.criacoes).toHaveLength(0);

    fireEvent.change(vencimento, { target: { value: '' } });
    fireEvent.change(vencimento, { target: { value: '20/12/2026' } });
    expect(vencimento).toHaveValue('20/12/2026');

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
  });

  it('não deixa lançar cobrança para categoria sem atletas ativos e diz o motivo', async () => {
    const usuario = userEvent.setup();
    const feminino = PAINEL.find((linha) => linha.category_id === 'fem_base')!;
    const ativosAntes = feminino.active_athletes;
    feminino.active_athletes = 0;
    try {
      renderizarB07();
      await usuario.click(
        await screen.findByRole('button', { name: 'Feminino Base' }),
      );

      expect(
        await screen.findByText(
          'Feminino Base ainda não tem atletas ativos para cobrar.',
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Lançar cobrança' }),
      ).toBeDisabled();
    } finally {
      feminino.active_athletes = ativosAntes;
    }
  });

  it('mantém ações em bloco e as regras de destinatários com erros 422', async () => {
    const usuario = userEvent.setup();
    renderizarB07();

    const titulo = await screen.findByLabelText('Título da cobrança');
    const valor = screen.getByLabelText('Valor por atleta');
    const vencimento = screen.getByLabelText('Vencimento');

    const botaoInicial = screen.getByRole('button', {
      name: 'Lançar para 6 atletas',
    });
    expect(botaoInicial).toHaveClass('rounded-md');
    expect(botaoInicial).not.toHaveClass('rounded-full');

    await usuario.type(titulo, 'Mensalidade de dezembro');
    await usuario.type(valor, 'R$ 90,00');
    fireEvent.change(vencimento, { target: { value: '20/12/2026' } });

    await usuario.click(screen.getByLabelText(/selecionar atletas/i));
    await usuario.click(
      await screen.findByRole('checkbox', { name: 'Ana Atleta' }),
    );

    cenario.comportamentoDaCriacao = '422-selecao';
    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 1 atleta selecionado' }),
    );
    expect(
      await screen.findByText(
        'A seleção inclui um atleta inelegível. Confira os destinatários selecionados e tente novamente.',
      ),
    ).toBeInTheDocument();
    expect(cenario.criacoes).toHaveLength(1);
    expect(cenario.criacoes[0]).toEqual({
      categoria: 'masc_comp',
      titulo: 'Mensalidade de dezembro',
      valor_centavos: 9000,
      vencimento: '2026-12-20',
      atleta_ids: [ANA],
    });

    await usuario.click(
      screen.getByRole('radio', { name: /toda a categoria/i }),
    );
    cenario.comportamentoDaCriacao = '422-sem-destinatarios';
    const botaoDaCategoria = screen.getByRole('button', {
      name: 'Lançar para 6 atletas',
    });
    expect(botaoDaCategoria).toHaveClass('rounded-md');
    expect(botaoDaCategoria).not.toHaveClass('rounded-full');

    await usuario.click(botaoDaCategoria);
    expect(
      await screen.findByText(
        'Nenhum atleta ativo nesta categoria pode receber esta cobrança.',
      ),
    ).toBeInTheDocument();
    expect(cenario.criacoes).toHaveLength(2);
    expect(cenario.criacoes[1]).toEqual({
      categoria: 'masc_comp',
      titulo: 'Mensalidade de dezembro',
      valor_centavos: 9000,
      vencimento: '2026-12-20',
    });
  });
});
