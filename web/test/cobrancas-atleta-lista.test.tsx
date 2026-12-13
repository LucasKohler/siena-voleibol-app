import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListaDeCobrancas } from '../components/financeiro/lista-de-cobrancas';

// A11 · Cobranças do atleta (change financeiro-pix, tarefa 3.2):
// carregamento, lista própria com os cinco estados persistidos e o
// valor exato em reais a partir do texto decimal de centavos, vazio,
// erro com retentativa, 401 voltando ao login e 403 restrito. Cada
// item abre o detalhe em /cobrancas/{id}. As respostas são sintéticas
// no contrato real de GET /api/atleta/cobrancas
// ({cobrancas:[{id,categoria,titulo,valor_centavos("2590"),vencimento,
// status}]}) e a API não é chamada de verdade.

type CobrancaBruta = {
  id: string;
  categoria: string;
  titulo: string;
  valor_centavos: string;
  vencimento: string;
  status: string;
};

type RespostaProgramada = { status: number; corpo: unknown };

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  chamadas: [] as string[],
  fila: [] as RespostaProgramada[],
  pendente: false,
}));

vi.mock('next/navigation', () => {
  // O mock devolve sempre o mesmo objeto de roteador, como o roteador
  // do Next: um objeto novo a cada render faria o efeito de leitura
  // repetir a requisição sem parar.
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
    usePathname: () => '/cobrancas',
    useSearchParams: () => new URLSearchParams(),
  };
});

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function erroResposta(status: number, codigo: string): RespostaProgramada {
  return { status, corpo: { error: { code: codigo, message: 'falha sintética' } } };
}

function cobranca(parcial: Partial<CobrancaBruta> & Pick<CobrancaBruta, 'id' | 'titulo'>): CobrancaBruta {
  return {
    categoria: 'fem_base',
    valor_centavos: '2590',
    vencimento: '2026-12-20',
    status: 'open',
    ...parcial,
  };
}

const VALOR_GRANDE = '9007199254740993';

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.chamadas.length = 0;
  cenario.fila = [];
  cenario.pendente = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL) => {
      const url = String(entrada);
      cenario.chamadas.push(url);
      if (!url.includes('/api/atleta/cobrancas')) {
        throw new Error(`chamada inesperada em A11: ${url}`);
      }
      if (cenario.pendente) {
        return new Promise<Response>(() => {});
      }
      const programada = cenario.fila.shift() ?? {
        status: 200,
        corpo: { cobrancas: [] },
      };
      const ehUltima = cenario.fila.length === 0;
      if (ehUltima) {
        cenario.fila.push(programada);
      }
      return resposta(programada.corpo, programada.status);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function programarLista(cobrancas: CobrancaBruta[]) {
  cenario.fila = [{ status: 200, corpo: { cobrancas } }];
}

describe('A11 · lista de cobranças do atleta', () => {
  it('mostra o carregamento antes da resposta chegar', () => {
    cenario.pendente = true;

    render(<ListaDeCobrancas />);

    expect(screen.getByText('Carregando as suas cobranças…')).toBeInTheDocument();
  });

  it('lista as cobranças próprias em todos os estados, com valor exato e destino ao detalhe', async () => {
    programarLista([
      cobranca({ id: 'cobranca-aberta', titulo: 'Mensalidade de dezembro' }),
      cobranca({
        id: 'cobranca-atrasada',
        titulo: 'Taxa de torneio',
        valor_centavos: VALOR_GRANDE,
        vencimento: '2026-01-05',
        status: 'overdue',
      }),
      cobranca({
        id: 'cobranca-analise',
        titulo: 'Mensalidade em análise',
        status: 'receipt_under_review',
      }),
      cobranca({
        id: 'cobranca-paga',
        titulo: 'Mensalidade paga',
        status: 'paid',
      }),
      cobranca({
        id: 'cobranca-cancelada',
        titulo: 'Cobrança cancelada',
        status: 'cancelled',
      }),
    ]);

    render(<ListaDeCobrancas />);

    expect(await screen.findByText('Mensalidade de dezembro')).toBeInTheDocument();
    expect(screen.getByText('Taxa de torneio')).toBeInTheDocument();
    expect(screen.getByText('Mensalidade em análise')).toBeInTheDocument();
    expect(screen.getByText('Mensalidade paga')).toBeInTheDocument();
    expect(screen.getByText('Cobrança cancelada')).toBeInTheDocument();

    // Rótulos dos cinco estados persistidos.
    expect(screen.getByText('Em aberto')).toBeInTheDocument();
    expect(screen.getByText('Atrasada')).toBeInTheDocument();
    expect(screen.getByText('Em análise')).toBeInTheDocument();
    expect(screen.getByText('Paga')).toBeInTheDocument();
    expect(screen.getByText('Cancelada')).toBeInTheDocument();

    // Vencimento como data civil, sem deslocar o dia pelo fuso.
    expect(screen.getByText('Vence em 20/12/2026')).toBeInTheDocument();
    expect(screen.getByText('Venceu em 05/01/2026')).toBeInTheDocument();

    // O valor grande chega como string decimal e é apresentado sem
    // perder o último centavo além de MAX_SAFE_INTEGER.
    expect(screen.getByText(/90\.071\.992\.547\.409,93/)).toBeInTheDocument();
    // Os demais valores normais formatam em reais a partir dos centavos.
    expect(screen.getAllByText(/R\$\s*25,90/).length).toBeGreaterThanOrEqual(3);

    // Cada item abre o seu detalhe.
    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/cobrancas/cobranca-aberta',
      '/cobrancas/cobranca-atrasada',
      '/cobrancas/cobranca-analise',
      '/cobrancas/cobranca-paga',
      '/cobrancas/cobranca-cancelada',
    ]);
    expect(cenario.chamadas).toEqual(['/api/atleta/cobrancas']);
  });

  it('lista vazia mostra o estado vazio, sem erro', async () => {
    programarLista([]);

    render(<ListaDeCobrancas />);

    expect(await screen.findByText('Nenhuma cobrança por aqui')).toBeInTheDocument();
    expect(
      screen.getByText(/Quando o clube publicar uma cobrança para você/),
    ).toBeInTheDocument();
  });

  it('erro de leitura oferece retentativa, que relê a lista com sucesso', async () => {
    const usuario = userEvent.setup();
    cenario.fila = [
      erroResposta(500, 'internal'),
      {
        status: 200,
        corpo: {
          cobrancas: [cobranca({ id: 'cobranca-nova', titulo: 'Recuperada' })],
        },
      },
    ];

    render(<ListaDeCobrancas />);

    expect(
      await screen.findByText('Não foi possível carregar as cobranças'),
    ).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(await screen.findByText('Recuperada')).toBeInTheDocument();
    await waitFor(() => expect(cenario.chamadas.length).toBeGreaterThanOrEqual(2));
  });

  it('401 volta ao login e avisa que a sessão expirou', async () => {
    cenario.fila = [erroResposta(401, 'unauthorized')];

    render(<ListaDeCobrancas />);

    expect(await screen.findByText('Sua sessão expirou')).toBeInTheDocument();
    await waitFor(() => expect(cenario.substituidoPor).toBe('/login'));
  });

  it('403 mostra o acesso restrito, sem lista', async () => {
    cenario.fila = [erroResposta(403, 'forbidden')];

    render(<ListaDeCobrancas />);

    expect(
      await screen.findByText('Acesso restrito às cobranças'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Nenhuma cobrança por aqui')).not.toBeInTheDocument();
  });
});
