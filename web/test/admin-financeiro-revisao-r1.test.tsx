import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaDaNovaCobranca } from '../components/financeiro/pagina-da-nova-cobranca';
import { PaginaDoFinanceiro } from '../components/financeiro/pagina-do-financeiro';
import { ToastProvider } from '../components/ui/toast';

// Regressões da revisão R1 de B06/B07 (change financeiro-pix):
//
// 1. Data civil ISO inválida no vencimento (ex.: 2012-20-26) precisa ser
// barrada no caminho legado antes da máscara brasileira: o campo fica
// vazio, o erro de vencimento aparece e nenhum POST é feito — nunca pode
// virar 20/12/2026 (2026-12-20).
// 2. Escolher "Todo mês" no controle de repetição mostra, junto ao
// controle e na prévia, que a recorrência automática ainda não está ativa
// e que o envio publica apenas a cobrança do vencimento informado.
// 3. Clicar na categoria que já está ativa não limpa o resumo mensal da
// tela do financeiro.

type Chamada = { url: string; metodo: string };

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

const PAINEL = [
  {
    category_id: 'masc_comp',
    name: 'Masculino Competição',
    active_athletes: 6,
    pending_registrations: 0,
    pending_receipts: 1,
    pending_total: 1,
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
    pending_registrations: 0,
    pending_receipts: 0,
    pending_total: 0,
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
  chamadas: [] as Chamada[],
  criacoes: [] as CorpoDaCriacao[],
  resumos: {} as Record<string, ResumoMensalBruto>,
}));

vi.mock('next/navigation', () => {
  const roteador = {
    push: vi.fn(),
    replace: vi.fn(),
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

function montarCenario() {
  window.localStorage.clear();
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

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({ url: String(entrada), metodo });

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
        return resposta({ comprovantes: [] });
      }

      if (
        url.pathname === '/api/admin/financeiro/cobrancas' &&
        metodo === 'GET'
      ) {
        const categoria = url.searchParams.get('categoria') ?? '';
        return resposta({
          cobrancas: [],
          resumo_mensal: cenario.resumos[categoria] ?? null,
        });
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

async function camposDaNovaCobranca() {
  const titulo = await screen.findByLabelText('Título da cobrança');
  return {
    titulo,
    valor: screen.getByLabelText('Valor por atleta'),
    vencimento: screen.getByLabelText('Vencimento'),
  };
}

beforeEach(montarCenario);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('revisão R1 de Admin Financeiro', () => {
  it('barra ISO inválida no vencimento sem cair na máscara brasileira nem enviar POST', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const { titulo, valor, vencimento } = await camposDaNovaCobranca();

    await usuario.type(titulo, 'Mensalidade de dezembro');
    await usuario.type(valor, 'R$ 90,00');

    fireEvent.change(vencimento, { target: { value: '2012-20-26' } });
    expect(vencimento).toHaveValue('');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /informe o vencimento/i,
    );
    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );
    expect(cenario.criacoes).toHaveLength(0);

    fireEvent.change(vencimento, { target: { value: '20/12/2026' } });
    expect(vencimento).toHaveValue('20/12/2026');
    expect(screen.queryByText(/informe o vencimento/i)).not.toBeInTheDocument();

    fireEvent.change(vencimento, { target: { value: '2012-20-26' } });

    expect(vencimento).toHaveValue('');
    expect(vencimento).not.toHaveValue('20/12/2026');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /informe o vencimento/i,
    );

    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );
    expect(cenario.criacoes).toHaveLength(0);
    expect(vencimento).toHaveValue('');

    fireEvent.change(vencimento, { target: { value: '20/12/2026' } });
    expect(screen.queryByText(/informe o vencimento/i)).not.toBeInTheDocument();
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

  it('avisa no controle e na prévia que Todo mês ainda não ativa recorrência automática', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    await camposDaNovaCobranca();

    const repeticao = screen.getByLabelText('Repetir');
    expect(
      screen.queryByText(/recorrência automática ainda não está ativa/i),
    ).not.toBeInTheDocument();

    await usuario.selectOptions(repeticao, 'mensal');

    const blocoDoControle = repeticao.closest('div');
    expect(blocoDoControle).not.toBeNull();
    const avisoNoControle = within(blocoDoControle as HTMLElement).getByText(
      /recorrência automática ainda não está ativa/i,
    );
    expect(avisoNoControle).toBeVisible();
    expect(avisoNoControle).toHaveTextContent(
      /apenas a cobrança do vencimento informado/i,
    );

    const previa = screen.getByRole('region', {
      name: 'Prévia no app do atleta',
    });
    const avisoNaPrevia = within(previa).getByText(
      /recorrência automática ainda não está ativa/i,
    );
    expect(avisoNaPrevia).toBeVisible();
    expect(avisoNaPrevia).toHaveTextContent(
      /apenas a cobrança do vencimento informado/i,
    );

    await usuario.selectOptions(repeticao, 'unica');
    expect(
      screen.queryByText(/recorrência automática ainda não está ativa/i),
    ).not.toBeInTheDocument();
  });

  it('mantém o resumo mensal ao clicar de novo na categoria já ativa', async () => {
    const usuario = userEvent.setup();
    renderizarB06();

    const resumo = await screen.findByRole('region', {
      name: 'Resumo mensal',
    });
    expect(resumo).toHaveTextContent(/R\$\s*1\.200,00/);
    expect(resumo).toHaveTextContent(/R\$\s*350,00/);

    const categoriaAtiva = screen.getByRole('button', {
      name: 'Masculino Competição',
    });
    expect(categoriaAtiva).toHaveAttribute('aria-pressed', 'true');

    await usuario.click(categoriaAtiva);

    const resumoDepois = screen.getByRole('region', {
      name: 'Resumo mensal',
    });
    expect(resumoDepois).toBeVisible();
    expect(resumoDepois).toHaveTextContent(/R\$\s*1\.200,00/);
    expect(resumoDepois).toHaveTextContent(/R\$\s*350,00/);
  });
});
