import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaDoFinanceiro } from '../components/financeiro/pagina-do-financeiro';
import { ToastProvider } from '../components/ui/toast';

// Composição de B06 · Financeiro (change financeiro-pix, tarefa 3.1):
// a tela mantém a configuração do PIX global e monta a fila de
// comprovantes em análise recortada pela categoria compartilhada com
// B01/B02/B03. Estes testes cobrem só a composição e os destinos — a
// preparação/abertura do link, o feedback de conflito e a atualização da
// fila depois da revisão são o comportamento do componente da fila,
// exercitado aqui através da página com respostas sintéticas: o recorte
// inicial e a troca de categoria refazem o GET da fila com a categoria
// pedida, confirmar/recusar tiram o envio da tela só depois do 200, um
// 409 avisa o conflito e relê a fila do servidor (sem inventar sucesso),
// e "Ver comprovante" busca a emissão temporária e só então expõe o link
// real do arquivo. A seção do PIX continua montada e independente da
// troca de categoria. As respostas da API são sintéticas.

type Chamada = { url: string; init?: RequestInit };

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
    pending_receipts: 1,
    pending_registrations: 0,
    pending_total: 1,
  },
];

const CODIGO_PIX =
  '00020126390014BR.GOV.BCB.PIX0117pix@siena.invalid5204000053039865802BR5913FULANO DE TAL6009SAO PAULO62070503***63040F3D';

function comprovante(
  parcial: Partial<ComprovanteBruto> & Pick<ComprovanteBruto, 'id' | 'atleta_nome'>,
): ComprovanteBruto {
  return {
    cobranca_id: `cobranca-${parcial.id}`,
    categoria: 'masc_comp',
    atleta_id: `atleta-${parcial.id}`,
    titulo: 'Mensalidade de dezembro',
    valor_centavos: 9000,
    vencimento: '2026-12-20',
    estado: 'receipt_under_review',
    enviado_em: '2026-12-01T15:30:00.000Z',
    ...parcial,
  };
}

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  chamadas: [] as Chamada[],
  filas: {} as Record<string, ComprovanteBruto[]>,
  filaDepoisDoConflito: [] as ComprovanteBruto[],
  comportamentoDaDecisao: 'sucesso' as 'sucesso' | 'conflito',
  decisaoConflitoJaOcorreu: false,
  decisores: [] as Array<{ caminho: string; corpo: unknown }>,
  acessos: [] as string[],
}));

vi.mock('next/navigation', () => {
  // O mock devolve sempre o mesmo objeto, como o roteador do Next: um
  // objeto novo a cada render faria os efeitos que dependem dele (a
  // configuração do PIX e a fila de comprovantes) repetirem a leitura
  // sem parar.
  const roteador = {
    push: vi.fn(),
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

const URL_DO_ACESSO =
  'https://storage.invalid/comprovantes/assinada?expira=simulada';

// O cenário completo é (re)montado por teste: cada categoria declara a
// fila que o teste exercita, e as chamadas são registradas para conferir
// recorte, corpo e caminhos exatos.
function montarCenario() {
  window.localStorage.clear();
  cenario.substituidoPor = undefined;
  cenario.chamadas.length = 0;
  cenario.decisaoConflitoJaOcorreu = false;
  cenario.comportamentoDaDecisao = 'sucesso';
  cenario.decisores.length = 0;
  cenario.acessos.length = 0;
  cenario.filas = {
    masc_comp: [
      comprovante({ id: 'envio-ana', atleta_nome: 'Ana Atleta' }),
      comprovante({
        id: 'envio-bruno',
        cobranca_id: 'cobranca-bruno',
        atleta_id: 'atleta-bruno',
        atleta_nome: 'Bruno Atleta',
        titulo: 'Taxa de liga',
        valor_centavos: 5000,
      }),
    ],
    masc_base: [],
    fem_comp: [],
    fem_base: [
      comprovante({
        id: 'envio-elisa',
        cobranca_id: 'cobranca-elisa',
        categoria: 'fem_base',
        atleta_id: 'atleta-elisa',
        atleta_nome: 'Elisa Atleta',
      }),
    ],
  };
  cenario.filaDepoisDoConflito = [cenario.filas.masc_comp[1]!];

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({ url: String(entrada), init });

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
        if (
          cenario.comportamentoDaDecisao === 'conflito' &&
          cenario.decisaoConflitoJaOcorreu &&
          categoria === 'masc_comp'
        ) {
          return resposta({ comprovantes: cenario.filaDepoisDoConflito });
        }
        return resposta({ comprovantes: cenario.filas[categoria] ?? [] });
      }

      const acesso =
        /^\/api\/admin\/cobrancas\/([^/]+)\/comprovantes\/([^/]+)$/.exec(
          url.pathname,
        );
      if (acesso !== null && metodo === 'GET') {
        cenario.acessos.push(url.pathname);
        return resposta({
          url: URL_DO_ACESSO,
          expira_em: new Date(Date.now() + 5 * 60_000).toISOString(),
        });
      }

      const decisao =
        /^\/api\/admin\/cobrancas\/([^/]+)\/comprovantes\/([^/]+)\/(confirmar|recusar)$/.exec(
          url.pathname,
        );
      if (decisao !== null && metodo === 'POST') {
        cenario.decisores.push({
          caminho: url.pathname,
          corpo:
            typeof init?.body === 'string' ? JSON.parse(init.body) : null,
        });
        if (cenario.comportamentoDaDecisao === 'conflito') {
          cenario.decisaoConflitoJaOcorreu = true;
          return resposta(
            {
              error: {
                code: 'conflict',
                message: 'comprovante já decidido',
              },
            },
            409,
          );
        }
        const resultado = decisao[3] === 'confirmar' ? 'confirmed' : 'rejected';
        return resposta({
          id: decisao[2],
          cobranca_id: decisao[1],
          categoria: 'masc_comp',
          estado: resultado === 'confirmed' ? 'paid' : 'open',
          resultado,
          revisado_por: 'admin-a',
          revisado_em: '2026-12-02T12:00:00.000Z',
        });
      }

      throw new Error(`chamada inesperada em B06: ${metodo} ${url.pathname}`);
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

function chamadasDaFila(categoria?: string): Chamada[] {
  return cenario.chamadas.filter((chamada) => {
    const url = new URL(chamada.url, 'http://localhost:3000');
    return (
      url.pathname === '/api/admin/financeiro/comprovantes' &&
      (categoria === undefined ||
        url.searchParams.get('categoria') === categoria)
    );
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('B06 · composição do financeiro', () => {
  beforeEach(montarCenario);

  it('mantém o PIX do clube, monta a fila da primeira categoria e o destino para B07', async () => {
    renderizarB06();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Financeiro' }),
    ).toBeInTheDocument();

    // A configuração do PIX continua montada e pré-preenchida pela API.
    const campoDoPix = await screen.findByLabelText('PIX copia e cola');
    expect(campoDoPix).toHaveValue(CODIGO_PIX);
    expect(screen.getByText('Código PIX do clube')).toBeInTheDocument();

    // A fila abre recortada na primeira categoria publicada.
    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    expect(screen.getByText('Bruno Atleta')).toBeInTheDocument();
    expect(chamadasDaFila('masc_comp').length).toBeGreaterThanOrEqual(1);

    // O destino para criar a cobrança fica na tela, na rota de B07.
    expect(
      screen.getByRole('link', { name: /nova cobrança/i }),
    ).toHaveAttribute('href', '/admin/financeiro/nova-cobranca');
  });

  it('troca de categoria recarrega a fila no novo recorte e preserva o PIX', async () => {
    const usuario = userEvent.setup();
    renderizarB06();

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));

    expect(await screen.findByText('Elisa Atleta')).toBeInTheDocument();
    expect(screen.queryByText('Ana Atleta')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(chamadasDaFila('fem_base').length).toBeGreaterThanOrEqual(1),
    );

    // A configuração do PIX não é recortada pela categoria da fila.
    expect(screen.getByLabelText('PIX copia e cola')).toHaveValue(CODIGO_PIX);
  });

  it('confirmar tira o envio da fila só depois do 200, com toast', async () => {
    const usuario = userEvent.setup();
    renderizarB06();

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    const itemDaAna = screen.getByText('Ana Atleta').closest('li');
    expect(itemDaAna).not.toBeNull();
    await usuario.click(
      within(itemDaAna as HTMLElement).getByRole('button', {
        name: /confirmar pix/i,
      }),
    );

    expect(await screen.findByText('PIX confirmado')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Ana Atleta')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Bruno Atleta')).toBeInTheDocument();
    expect(cenario.decisores).toEqual([
      {
        caminho:
          '/api/admin/cobrancas/cobranca-envio-ana/comprovantes/envio-ana/confirmar',
        corpo: {},
      },
    ]);
  });

  it('recusar tira o envio da fila com o feedback da recusa', async () => {
    const usuario = userEvent.setup();
    renderizarB06();

    expect(await screen.findByText('Bruno Atleta')).toBeInTheDocument();
    const itemDoBruno = screen.getByText('Bruno Atleta').closest('li');
    expect(itemDoBruno).not.toBeNull();
    await usuario.click(
      within(itemDoBruno as HTMLElement).getByRole('button', {
        name: /^recusar$/i,
      }),
    );

    expect(await screen.findByText('Comprovante recusado')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Bruno Atleta')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Ana Atleta')).toBeInTheDocument();
  });

  it('conflito 409 avisa, não inventa sucesso e relê a fila do servidor', async () => {
    const usuario = userEvent.setup();
    cenario.comportamentoDaDecisao = 'conflito';
    renderizarB06();

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    const filaAntes = chamadasDaFila('masc_comp').length;
    const itemDaAna = screen.getByText('Ana Atleta').closest('li');
    expect(itemDaAna).not.toBeNull();
    await usuario.click(
      within(itemDaAna as HTMLElement).getByRole('button', {
        name: /confirmar pix/i,
      }),
    );

    expect(
      await screen.findByText(
        'Este comprovante já foi decidido. A fila foi atualizada.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('PIX confirmado')).not.toBeInTheDocument();

    // A fila relida é a do servidor: o envio decidido sai, o outro fica.
    await waitFor(() =>
      expect(screen.queryByText('Ana Atleta')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Bruno Atleta')).toBeInTheDocument();
    expect(chamadasDaFila('masc_comp').length).toBeGreaterThan(filaAntes);
  });

  it('ver comprovante prepara a emissão temporária e expõe o link real de abertura', async () => {
    const usuario = userEvent.setup();
    renderizarB06();

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    // Antes do clique não há link com URL assinada na tela: só o botão
    // que dispara a preparação.
    expect(
      screen.queryByRole('link', { name: /ver comprovante/i }),
    ).not.toBeInTheDocument();

    await usuario.click(
      screen.getAllByRole('button', { name: /ver comprovante/i })[0]!,
    );

    const link = await screen.findByRole('link', {
      name: /ver comprovante/i,
    });
    expect(link).toHaveAttribute('href', URL_DO_ACESSO);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    expect(cenario.acessos).toEqual([
      '/api/admin/cobrancas/cobranca-envio-ana/comprovantes/envio-ana',
    ]);
  });
});
