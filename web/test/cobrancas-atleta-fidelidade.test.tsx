import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DetalheDaCobrancaDoAtleta from '../app/(atleta)/cobrancas/[id]/page';
import CobrancasDoAtleta from '../app/(atleta)/cobrancas/page';
import { ToastProvider } from '../components/ui/toast';

// Fidelidade visual de A11 e A12 (change financeiro-pix, telas
// screens/a11-cobrancas e screens/a12-cobrancas-pix):
//
//   - A11 com cobranças em aberto e PIX configurado mostra o escudo no
//     cabeçalho (atalho para O Clube), o total em aberto com a ação
//     "Pagar tudo" e o bloco copiável da chave PIX do clube — copiar
//     entrega a string exata recebida de GET /api/atleta/financeiro/pix;
//   - acionar uma cobrança na lista de /cobrancas abre A12 numa
//     BottomSheet (role="dialog") sobre a própria lista, sem navegar para
//     /cobrancas/{id}; na folha ficam o QR Code com o escudo central, o
//     código PIX completo legível com a ação de copiar e o acesso ao
//     envio do comprovante;
//   - sem código PIX configurado, A11 mostra um estado explícito no
//     bloco da chave (sem ação de copiar) e A12 mantém o valor visível
//     com a indisponibilidade informada, sem QR nem cópia;
//   - a rota direta /cobrancas/[id] continua funcional, com o detalhe da
//     cobrança renderizado como antes.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type CobrancaBruta = {
  id: string;
  categoria: string;
  titulo: string;
  valor_centavos: string;
  vencimento: string;
  status: string;
};

type Chamada = { url: string; metodo: string };

const COBRANCA_ABERTA_ID = '11111111-1111-1111-1111-111111111111';
const COBRANCA_ATRASADA_ID = '22222222-2222-2222-2222-222222222222';
const CODIGO_PIX =
  '00020126390014BR.GOV.BCB.PIX0117pix@siena.invalid5204000053039865802BR5913FULANO DE TAL6009SAO PAULO62070503***63040F3D';
const ESTADO_SEM_PIX =
  /(indispon[ií]vel|n[aã]o (?:foi |est[aá] )?(?:configurad|cadastrad)|ainda n[aã]o|sem (?:c[oó]digo )?pix)/i;

const cenario = vi.hoisted(() => ({
  caminhoAtual: '/cobrancas',
  navegacoes: [] as string[],
  substituicoes: [] as string[],
  chamadas: [] as Chamada[],
  cobrancas: [] as CobrancaBruta[],
  codigoPix: null as string | null,
}));

vi.mock('next/navigation', () => {
  // O mock devolve sempre o mesmo objeto de roteador, como o roteador
  // do Next: um objeto novo a cada render faria os efeitos de leitura
  // repetirem as requisições sem parar.
  const roteador = {
    push: (destino: string) => {
      cenario.navegacoes.push(destino);
    },
    replace: (destino: string) => {
      cenario.substituicoes.push(destino);
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  };
  return {
    useRouter: () => roteador,
    usePathname: () => cenario.caminhoAtual,
    useSearchParams: () => new URLSearchParams(),
  };
});

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function cobranca(
  parcial: Partial<CobrancaBruta> & Pick<CobrancaBruta, 'id' | 'titulo'>,
): CobrancaBruta {
  return {
    categoria: 'fem_base',
    valor_centavos: '9000',
    vencimento: '2026-12-20',
    status: 'open',
    ...parcial,
  };
}

beforeEach(() => {
  cenario.caminhoAtual = '/cobrancas';
  cenario.navegacoes.length = 0;
  cenario.substituicoes.length = 0;
  cenario.chamadas.length = 0;
  cenario.cobrancas = [
    cobranca({
      id: COBRANCA_ABERTA_ID,
      titulo: 'Mensalidade de dezembro',
      valor_centavos: '9000',
      vencimento: '2026-12-20',
      status: 'open',
    }),
    cobranca({
      id: COBRANCA_ATRASADA_ID,
      titulo: 'Taxa de torneio',
      valor_centavos: '5000',
      vencimento: '2026-11-10',
      status: 'overdue',
    }),
  ];
  cenario.codigoPix = CODIGO_PIX;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({ url: url.pathname, metodo });

      if (url.pathname === '/api/atleta/cobrancas' && metodo === 'GET') {
        return resposta({ cobrancas: cenario.cobrancas });
      }

      if (url.pathname === '/api/atleta/financeiro/pix' && metodo === 'GET') {
        return resposta({
          codigo_pix: cenario.codigoPix,
          atualizado_por: null,
          atualizado_em: null,
        });
      }

      const detalhe = /^\/api\/atleta\/cobrancas\/([^/]+)$/.exec(url.pathname);
      if (detalhe !== null && metodo === 'GET') {
        const id = decodeURIComponent(detalhe[1]);
        const encontrada = cenario.cobrancas.find((item) => item.id === id);
        if (encontrada === undefined) {
          return resposta(
            { error: { code: 'not_found', message: 'não encontrada' } },
            404,
          );
        }
        return resposta({ ...encontrada, comprovantes: [] });
      }

      throw new Error(`chamada inesperada em A11/A12: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizarListaDoAtleta() {
  return render(
    <ToastProvider>
      <CobrancasDoAtleta />
    </ToastProvider>,
  );
}

function instalarAreaDeTransferencia() {
  const escrever = vi.fn(async (texto: string): Promise<void> => {
    void texto;
  });
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: escrever },
  });
  return escrever;
}

function codigoLegivelNo(
  container: Document | HTMLElement,
  codigo: string,
): boolean {
  if ((container.textContent ?? '').includes(codigo)) {
    return true;
  }
  return Array.from(
    container.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
      'textarea, input',
    ),
  ).some((campo) => campo.value === codigo);
}

function escudoJuntoAoQr(
  qr: Element,
  limite: Element,
): HTMLImageElement | null {
  let atual: Element | null = qr.parentElement;
  while (atual !== null) {
    const imagem = atual.querySelector<HTMLImageElement>('img');
    if (imagem !== null) {
      return imagem;
    }
    if (atual === limite) {
      break;
    }
    atual = atual.parentElement;
  }
  return null;
}

function acionadorDaCobranca(titulo: string): HTMLElement {
  const texto = screen.getByText(titulo);
  const direto = texto.closest<HTMLElement>('a, button');
  if (direto !== null) {
    return direto;
  }
  const linha = texto.closest<HTMLElement>('li');
  const escopo = linha ?? texto.parentElement;
  if (escopo !== null) {
    const controles = Array.from(
      escopo.querySelectorAll<HTMLElement>('a, button'),
    );
    const pagar = controles.find((controle) =>
      /pagar/i.test(
        `${controle.getAttribute('aria-label') ?? ''} ${controle.textContent ?? ''}`,
      ),
    );
    if (pagar !== undefined) {
      return pagar;
    }
  }
  throw new Error(`Nenhum acionador de pagamento para ${titulo}`);
}

describe('Fidelidade visual de Cobranças e PIX do atleta', () => {
  it('A11 com cobranças em aberto mostra escudo no cabeçalho, total com Pagar tudo e chave PIX copiável', async () => {
    const usuario = userEvent.setup();
    const escrever = instalarAreaDeTransferencia();

    renderizarListaDoAtleta();

    expect(await screen.findByText('Mensalidade de dezembro')).toBeInTheDocument();
    expect(screen.getByText('Taxa de torneio')).toBeInTheDocument();

    const titulo = screen.getByRole('heading', { level: 1, name: 'Cobranças' });
    const cabecalho = titulo.closest('header');
    expect(cabecalho).not.toBeNull();
    const escudo = within(cabecalho!).getByRole('link', {
      name: 'Abrir O Clube',
    });
    expect(escudo).toHaveAttribute('href', '/clube');
    expect(escudo.querySelector('img')).not.toBeNull();

    expect(screen.getByText('Total em aberto')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*140,00/)).toBeInTheDocument();
    const pagarTudo = screen.getByText('Pagar tudo');
    expect(pagarTudo.closest('a, button')).not.toBeNull();

    expect(screen.getByText(/Chave PIX do clube/i)).toBeInTheDocument();
    await waitFor(() =>
      expect(codigoLegivelNo(document, CODIGO_PIX)).toBe(true),
    );
    const botaoCopiar = screen.getByRole('button', { name: /copiar/i });
    await usuario.click(botaoCopiar);
    expect(escrever).toHaveBeenCalledTimes(1);
    expect(escrever).toHaveBeenCalledWith(CODIGO_PIX);
  });

  it('A12 abre em BottomSheet sobre a lista de /cobrancas, com QR e escudo central, código legível e envio de comprovante', async () => {
    const usuario = userEvent.setup();
    const escrever = instalarAreaDeTransferencia();

    renderizarListaDoAtleta();
    await screen.findByText('Mensalidade de dezembro');

    await usuario.click(acionadorDaCobranca('Mensalidade de dezembro'));
    const dialogo = await screen.findByRole('dialog');

    // A lista continua na página e nenhuma navegação para o detalhe
    // direto tira o atleta de /cobrancas.
    expect(
      screen.getByRole('heading', { level: 1, name: 'Cobranças' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Taxa de torneio')).toBeInTheDocument();
    const destinos = [...cenario.navegacoes, ...cenario.substituicoes];
    expect(
      destinos.some((destino) => /^\/cobrancas\/[^/?]+/.test(destino)),
    ).toBe(false);

    const dentro = within(dialogo);
    await waitFor(() =>
      expect(dentro.getAllByText('Pagar com PIX').length).toBeGreaterThan(0),
    );
    await waitFor(() =>
      expect(dialogo.querySelector('[aria-label="QR Code PIX"]')).not.toBeNull(),
    );
    expect(dentro.getByText('Mensalidade de dezembro')).toBeInTheDocument();
    expect(dentro.getByText(/R\$\s*90,00/)).toBeInTheDocument();

    const qr = dialogo.querySelector('[aria-label="QR Code PIX"]');
    expect(qr).not.toBeNull();
    const escudoCentral = escudoJuntoAoQr(qr!, dialogo);
    expect(escudoCentral).not.toBeNull();
    expect(escudoCentral?.getAttribute('src')).toBeTruthy();

    await waitFor(() =>
      expect(codigoLegivelNo(dialogo, CODIGO_PIX)).toBe(true),
    );
    const botaoCopiar = dentro.getByRole('button', { name: /copiar/i });
    await usuario.click(botaoCopiar);
    expect(escrever).toHaveBeenCalledTimes(1);
    expect(escrever).toHaveBeenCalledWith(CODIGO_PIX);
    expect(
      (await screen.findAllByText(/Código PIX copiad/i)).length,
    ).toBeGreaterThan(0);

    const acessoAoEnvio =
      dentro.queryByLabelText('Arquivo do comprovante') ??
      dentro.queryByRole('button', {
        name: /j[aá] paguei|enviar comprovante/i,
      });
    expect(acessoAoEnvio).not.toBeNull();
  });

  it('A11 sem código PIX configurado mostra estado explícito no bloco da chave, sem cópia', async () => {
    cenario.codigoPix = null;

    renderizarListaDoAtleta();

    expect(await screen.findByText('Mensalidade de dezembro')).toBeInTheDocument();
    expect(
      (await screen.findAllByText(ESTADO_SEM_PIX)).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /copiar/i })).toBeNull();
  });

  it('A12 sem código PIX configurado mantém o valor visível e informa a indisponibilidade', async () => {
    const usuario = userEvent.setup();
    cenario.codigoPix = null;

    renderizarListaDoAtleta();
    await screen.findByText('Mensalidade de dezembro');

    await usuario.click(acionadorDaCobranca('Mensalidade de dezembro'));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    expect(await dentro.findByText(/R\$\s*90,00/)).toBeInTheDocument();
    expect(
      (await dentro.findAllByText(ESTADO_SEM_PIX)).length,
    ).toBeGreaterThan(0);
    // Confere o valor de novo depois do estado de PIX resolvido: o
    // elemento do carregamento pode ter sido substituído pelo definitivo.
    expect(dentro.getByText(/R\$\s*90,00/)).toBeInTheDocument();
    expect(dialogo.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(dentro.queryByRole('button', { name: /copiar/i })).toBeNull();
    const acessoAoEnvio =
      dentro.queryByLabelText('Arquivo do comprovante') ??
      dentro.queryByRole('button', {
        name: /j[aá] paguei|enviar comprovante/i,
      });
    expect(acessoAoEnvio).not.toBeNull();
  });

  it('preserva a rota direta /cobrancas/[id] funcional', async () => {
    const usuario = userEvent.setup();
    const escrever = instalarAreaDeTransferencia();

    const pagina = await DetalheDaCobrancaDoAtleta({
      params: Promise.resolve({ id: COBRANCA_ABERTA_ID }),
    });
    render(<ToastProvider>{pagina}</ToastProvider>);

    expect(await screen.findByText('Pagar com PIX')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: /Copiar código PIX/ }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/R\$\s*90,00/)).toBeInTheDocument();
    expect(document.querySelector('[aria-label="QR Code PIX"]')).not.toBeNull();
    expect(screen.getByLabelText('Arquivo do comprovante')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Voltar para a lista de cobranças' }),
    ).toHaveAttribute('href', '/cobrancas');
    expect(cenario.chamadas).toContainEqual({
      url: `/api/atleta/cobrancas/${COBRANCA_ABERTA_ID}`,
      metodo: 'GET',
    });

    await usuario.click(
      screen.getByRole('button', { name: /Copiar código PIX/ }),
    );
    expect(escrever).toHaveBeenCalledWith(CODIGO_PIX);
  });
});
