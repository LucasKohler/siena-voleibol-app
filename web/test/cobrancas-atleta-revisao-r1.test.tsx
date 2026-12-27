import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QRCodeSVG } from 'qrcode.react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CobrancasDoAtleta from '../app/(atleta)/cobrancas/page';
import { PagarComPix } from '../components/financeiro/pagar-com-pix';
import { ToastProvider } from '../components/ui/toast';

// Revisão R1 do PR #37 (dinheiro/PIX): cobre as cinco correções em A11/A12:
//   1. a folha A12 relê a chave PIX ao abrir, em paralelo com o detalhe,
//      mostra carregamento enquanto revalida e descarta respostas antigas;
//   2. a folha relê o detalhe da cobrança antes de oferecer QR/cópia/envio
//      e, se ela já não aceita envio, mostra o status atual e sincroniza a
//      lista;
//   3. "Pagar tudo" com 2+ cobranças abertas avisa que cada uma exige
//      comprovante individual e oferece seletor para alternar entre elas,
//      sempre com o valor individual da cobrança ativa; com uma só, abre
//      direto para ela;
//   4. sucesso/conflito de envio só fecham a folha se a cobrança de origem
//      ainda for a que está aberta;
//   5. o QR usa correção de erro H, tamanho >= 180 e escudo central <= 16%.
//
// Respostas sintéticas; a API não é chamada de verdade.

type CobrancaBruta = {
  id: string;
  categoria: string;
  titulo: string;
  valor_centavos: string;
  vencimento: string;
  status: string;
};

type DetalheBruto = CobrancaBruta & {
  comprovantes: { id: string; enviado_em: string; resultado: string | null }[];
};

type Pedido = { url: URL; metodo: string; init?: RequestInit };
type RespostaCustom = (pedido: Pedido) => Promise<Response> | Response | null;

const COBRANCA_A_ID = '11111111-1111-1111-1111-111111111111';
const COBRANCA_B_ID = '22222222-2222-2222-2222-222222222222';
const COBRANCA_PAGA_ID = '33333333-3333-3333-3333-333333333333';
const PIX_ANTIGO = '000201-PIX-ANTIGO-6304AAAA';
const PIX_NOVO = '000201-PIX-NOVO-6304BBBB';
const PIX_OBSOLETO = '000201-PIX-OBSOLETO-6304CCCC';

const cenario = vi.hoisted(() => ({
  caminhoAtual: '/cobrancas',
  navegacoes: [] as string[],
  substituicoes: [] as string[],
  chamadas: [] as { url: string; metodo: string }[],
}));

vi.mock('next/navigation', () => {
  // Mesmo objeto de roteador a cada render, como o roteador do Next.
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

function respostaDePix(codigo: string | null): Response {
  return resposta({
    codigo_pix: codigo,
    atualizado_por: null,
    atualizado_em: null,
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

function detalheDe(
  base: CobrancaBruta,
  parcial: Partial<DetalheBruto> = {},
): DetalheBruto {
  return { ...base, comprovantes: [], ...parcial };
}

const COBRANCA_A: CobrancaBruta = cobranca({
  id: COBRANCA_A_ID,
  titulo: 'Mensalidade de dezembro',
  valor_centavos: '9000',
  vencimento: '2026-12-20',
  status: 'open',
});

const COBRANCA_B: CobrancaBruta = cobranca({
  id: COBRANCA_B_ID,
  titulo: 'Taxa de torneio',
  valor_centavos: '5000',
  vencimento: '2026-11-10',
  status: 'overdue',
});

function deferred<T>() {
  let resolver!: (valor: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolver = resolve;
  });
  return { promise, resolver };
}

let custom: RespostaCustom | null = null;
let cobrancasNaLista: CobrancaBruta[] = [];
let detalhesPorId: Record<string, DetalheBruto> = {};
let pixNaMontagem: string | null = PIX_NOVO;

beforeEach(() => {
  cenario.caminhoAtual = '/cobrancas';
  cenario.navegacoes.length = 0;
  cenario.substituicoes.length = 0;
  cenario.chamadas.length = 0;
  custom = null;
  cobrancasNaLista = [
    { ...COBRANCA_A },
    { ...COBRANCA_B },
  ];
  detalhesPorId = {};
  pixNaMontagem = PIX_NOVO;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({ url: url.pathname, metodo });

      if (custom !== null) {
        const feita = custom({ url, metodo, init });
        if (feita !== null) {
          return feita;
        }
      }

      if (url.pathname === '/api/atleta/cobrancas' && metodo === 'GET') {
        return resposta({ cobrancas: cobrancasNaLista });
      }

      if (url.pathname === '/api/atleta/financeiro/pix' && metodo === 'GET') {
        return respostaDePix(pixNaMontagem);
      }

      const detalhe = /^\/api\/atleta\/cobrancas\/([^/]+)$/.exec(url.pathname);
      if (detalhe !== null && metodo === 'GET') {
        const id = decodeURIComponent(detalhe[1]);
        const achada =
          detalhesPorId[id] ?? cobrancasNaLista.find((item) => item.id === id);
        if (achada === undefined) {
          return resposta(
            { error: { code: 'not_found', message: 'não encontrada' } },
            404,
          );
        }
        return resposta({ ...achada, comprovantes: [] });
      }

      const envio = /^\/api\/atleta\/cobrancas\/([^/]+)\/comprovante$/.exec(
        url.pathname,
      );
      if (envio !== null && metodo === 'POST') {
        return resposta(
          {
            id: 'envio-sintetico',
            cobranca_id: decodeURIComponent(envio[1]),
            estado: 'receipt_under_review',
          },
          201,
        );
      }

      throw new Error(`chamada inesperada em R1: ${metodo} ${url.pathname}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderizarLista() {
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

function linkDaLista(id: string): HTMLAnchorElement {
  const link = document.querySelector<HTMLAnchorElement>(
    `a[href="/cobrancas/${id}"]`,
  );
  if (link === null) {
    throw new Error(`Link da cobrança ${id} não encontrado na lista`);
  }
  return link;
}

function arquivoPng(nome = 'comprovante.png'): File {
  return new File(['conteudo-png-sintetico'], nome, { type: 'image/png' });
}

describe('Cobranças do atleta · revisão R1', () => {
  it('revalida a chave PIX ao abrir A12, mostra carregamento e copia o código atualizado', async () => {
    const usuario = userEvent.setup();
    const escrever = instalarAreaDeTransferencia();
    let chamadasPix = 0;
    const pixDaFolha = deferred<Response>();

    pixNaMontagem = PIX_ANTIGO;
    custom = ({ url, metodo }) => {
      if (url.pathname === '/api/atleta/financeiro/pix' && metodo === 'GET') {
        chamadasPix += 1;
        if (chamadasPix === 1) {
          return respostaDePix(PIX_ANTIGO);
        }
        return pixDaFolha.promise;
      }
      return null;
    };

    renderizarLista();
    expect(await screen.findByDisplayValue(PIX_ANTIGO)).toBeInTheDocument();

    await usuario.click(acionadorDaCobranca('Mensalidade de dezembro'));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    await waitFor(() => expect(chamadasPix).toBe(2));
    expect(dentro.getByText(/Carregando/i)).toBeInTheDocument();
    expect(dialogo.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(dentro.queryByRole('button', { name: /copiar/i })).toBeNull();

    pixDaFolha.resolver(respostaDePix(PIX_NOVO));

    await waitFor(() =>
      expect(codigoLegivelNo(dialogo, PIX_NOVO)).toBe(true),
    );
    expect(codigoLegivelNo(dialogo, PIX_ANTIGO)).toBe(false);

    await usuario.click(dentro.getByRole('button', { name: /copiar/i }));
    expect(escrever).toHaveBeenCalledTimes(1);
    expect(escrever).toHaveBeenCalledWith(PIX_NOVO);
  });

  it('descarta respostas obsoletas de PIX e detalhe ao fechar a folha e abrir outra cobrança', async () => {
    const usuario = userEvent.setup();
    const escrever = instalarAreaDeTransferencia();
    const pixObsoleto = deferred<Response>();
    const detalheObsoleto = deferred<Response>();
    let chamadasPix = 0;

    pixNaMontagem = PIX_ANTIGO;
    custom = ({ url, metodo }) => {
      if (url.pathname === '/api/atleta/financeiro/pix' && metodo === 'GET') {
        chamadasPix += 1;
        if (chamadasPix === 1) {
          return respostaDePix(PIX_ANTIGO);
        }
        if (chamadasPix === 2) {
          return pixObsoleto.promise;
        }
        return respostaDePix(PIX_NOVO);
      }
      if (
        url.pathname === `/api/atleta/cobrancas/${COBRANCA_A_ID}` &&
        metodo === 'GET'
      ) {
        return detalheObsoleto.promise;
      }
      return null;
    };

    renderizarLista();
    expect(await screen.findByDisplayValue(PIX_ANTIGO)).toBeInTheDocument();

    await usuario.click(acionadorDaCobranca('Mensalidade de dezembro'));
    const primeiraFolha = await screen.findByRole('dialog');
    await waitFor(() => expect(chamadasPix).toBe(2));
    expect(within(primeiraFolha).getByText(/Carregando/i)).toBeInTheDocument();

    await usuario.click(
      within(primeiraFolha).getByRole('button', { name: 'Fechar' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await usuario.click(acionadorDaCobranca('Taxa de torneio'));
    const dialogo = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(codigoLegivelNo(dialogo, PIX_NOVO)).toBe(true),
    );

    detalheObsoleto.resolver(
      resposta(detalheDe(COBRANCA_A, { status: 'paid' })),
    );
    pixObsoleto.resolver(respostaDePix(PIX_OBSOLETO));

    await waitFor(() =>
      expect(codigoLegivelNo(dialogo, PIX_NOVO)).toBe(true),
    );
    expect(codigoLegivelNo(dialogo, PIX_OBSOLETO)).toBe(false);
    expect(dialogo.querySelector('[aria-label="QR Code PIX"]')).not.toBeNull();

    const dentro = within(dialogo);
    await usuario.click(dentro.getByRole('button', { name: /copiar/i }));
    expect(escrever).toHaveBeenCalledWith(PIX_NOVO);
  });

  it('cobrança que virou paga na releitura mostra o status atual, sem QR nem envio, e sincroniza a lista', async () => {
    const usuario = userEvent.setup();
    detalhesPorId[COBRANCA_A_ID] = detalheDe(COBRANCA_A, { status: 'paid' });

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');
    expect(linkDaLista(COBRANCA_A_ID)).toHaveTextContent('Em aberto');

    await usuario.click(acionadorDaCobranca('Mensalidade de dezembro'));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    expect(await dentro.findByText('Pagamento confirmado')).toBeInTheDocument();
    expect(dentro.getByText('Paga')).toBeInTheDocument();
    expect(dialogo.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(dentro.queryByRole('button', { name: /copiar/i })).toBeNull();
    expect(dentro.queryByLabelText('Arquivo do comprovante')).toBeNull();
    expect(
      dentro.queryByRole('button', { name: /enviar comprovante|j[aá] paguei/i }),
    ).toBeNull();
    expect(cenario.chamadas).toContainEqual({
      url: `/api/atleta/cobrancas/${COBRANCA_A_ID}`,
      metodo: 'GET',
    });

    await waitFor(() =>
      expect(linkDaLista(COBRANCA_A_ID)).toHaveTextContent('Paga'),
    );
  });

  it('cobrança em análise na releitura mostra o status atual, sem QR nem envio, e sincroniza a lista', async () => {
    const usuario = userEvent.setup();
    detalhesPorId[COBRANCA_A_ID] = detalheDe(COBRANCA_A, {
      status: 'receipt_under_review',
    });

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');
    expect(linkDaLista(COBRANCA_A_ID)).toHaveTextContent('Em aberto');

    await usuario.click(acionadorDaCobranca('Mensalidade de dezembro'));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    expect(
      await dentro.findByText('Comprovante em análise'),
    ).toBeInTheDocument();
    expect(dentro.getByText('Em análise')).toBeInTheDocument();
    expect(dialogo.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(dentro.queryByRole('button', { name: /copiar/i })).toBeNull();
    expect(dentro.queryByLabelText('Arquivo do comprovante')).toBeNull();
    expect(
      dentro.queryByRole('button', { name: /enviar comprovante|j[aá] paguei/i }),
    ).toBeNull();

    await waitFor(() =>
      expect(linkDaLista(COBRANCA_A_ID)).toHaveTextContent('Em análise'),
    );
  });

  it('Pagar tudo com duas cobranças abertas avisa que o comprovante é individual e alterna entre elas com o valor próprio', async () => {
    const usuario = userEvent.setup();

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');
    expect(screen.getByText('Taxa de torneio')).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: /Pagar tudo/i }));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    expect(
      dentro.getByText(/Cada cobrança exige um comprovante individual/i),
    ).toBeInTheDocument();
    expect(dentro.getByText(/1 de 2/)).toBeInTheDocument();
    await waitFor(() =>
      expect(dentro.getByText(/R\$\s*90,00/)).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        dialogo.querySelector('[aria-label="QR Code PIX"]'),
      ).not.toBeNull(),
    );

    await usuario.click(
      dentro.getByRole('button', { name: /Selecionar Taxa de torneio/i }),
    );

    await waitFor(() =>
      expect(dentro.getByText(/2 de 2/)).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(dentro.getByText(/R\$\s*50,00/)).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(dentro.queryByText(/R\$\s*90,00/)).toBeNull(),
    );
    await waitFor(() =>
      expect(
        dialogo.querySelector('[aria-label="QR Code PIX"]'),
      ).not.toBeNull(),
    );
    expect(
      dentro.getAllByText('Taxa de torneio').length,
    ).toBeGreaterThan(0);
    expect(
      dentro.getByText(/Cada cobrança exige um comprovante individual/i),
    ).toBeInTheDocument();
  });

  it('Pagar tudo com uma única cobrança em aberto abre direto para ela, sem aviso de lote nem seletor', async () => {
    const usuario = userEvent.setup();
    const paga = cobranca({
      id: COBRANCA_PAGA_ID,
      titulo: 'Mensalidade de novembro',
      status: 'paid',
    });
    cobrancasNaLista = [{ ...COBRANCA_A }, paga];

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');

    await usuario.click(screen.getByRole('button', { name: /Pagar tudo/i }));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    expect(
      dentro.queryByText(/Cada cobrança exige um comprovante individual/i),
    ).toBeNull();
    expect(
      dentro.queryByRole('group', { name: /Cobranças em aberto/i }),
    ).toBeNull();
    await waitFor(() =>
      expect(cenario.chamadas).toContainEqual({
        url: `/api/atleta/cobrancas/${COBRANCA_A_ID}`,
        metodo: 'GET',
      }),
    );
    await waitFor(() =>
      expect(dentro.getByText(/R\$\s*90,00/)).toBeInTheDocument(),
    );
    expect(dentro.getByText('Mensalidade de dezembro')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        dialogo.querySelector('[aria-label="QR Code PIX"]'),
      ).not.toBeNull(),
    );
  });

  it('sucesso de envio de outra cobrança não fecha a folha da cobrança atualmente aberta', async () => {
    const usuario = userEvent.setup();
    const envioDeA = deferred<Response>();
    custom = ({ url, metodo }) => {
      if (
        url.pathname === `/api/atleta/cobrancas/${COBRANCA_A_ID}/comprovante` &&
        metodo === 'POST'
      ) {
        return envioDeA.promise;
      }
      return null;
    };

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');
    await usuario.click(screen.getByRole('button', { name: /Pagar tudo/i }));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    await waitFor(() =>
      expect(dentro.getByLabelText('Arquivo do comprovante')).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        dialogo.querySelector('[aria-label="QR Code PIX"]'),
      ).not.toBeNull(),
    );

    await usuario.upload(
      dentro.getByLabelText('Arquivo do comprovante'),
      arquivoPng(),
    );
    await usuario.click(
      dentro.getByRole('button', { name: /Enviar comprovante/i }),
    );
    await waitFor(() =>
      expect(cenario.chamadas).toContainEqual({
        url: `/api/atleta/cobrancas/${COBRANCA_A_ID}/comprovante`,
        metodo: 'POST',
      }),
    );

    await usuario.click(
      dentro.getByRole('button', { name: /Selecionar Taxa de torneio/i }),
    );
    await waitFor(() =>
      expect(dentro.getByText(/2 de 2/)).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(dentro.getByText(/R\$\s*50,00/)).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(dentro.getByLabelText('Arquivo do comprovante')).toBeInTheDocument(),
    );

    envioDeA.resolver(
      resposta(
        {
          id: 'envio-a',
          cobranca_id: COBRANCA_A_ID,
          estado: 'receipt_under_review',
        },
        201,
      ),
    );

    await waitFor(() =>
      expect(screen.getByRole('dialog')).toBeInTheDocument(),
    );
    const atual = within(screen.getByRole('dialog'));
    await waitFor(() =>
      expect(atual.getByText(/R\$\s*50,00/)).toBeInTheDocument(),
    );
    expect(atual.queryByText(/R\$\s*90,00/)).toBeNull();
    expect(atual.getAllByText('Taxa de torneio').length).toBeGreaterThan(0);
    expect(atual.getByLabelText('Arquivo do comprovante')).toBeInTheDocument();
  });

  it('conflito no envio de outra cobrança não fecha a folha da cobrança atualmente aberta', async () => {
    const usuario = userEvent.setup();
    const envioDeA = deferred<Response>();
    custom = ({ url, metodo }) => {
      if (
        url.pathname === `/api/atleta/cobrancas/${COBRANCA_A_ID}/comprovante` &&
        metodo === 'POST'
      ) {
        return envioDeA.promise;
      }
      return null;
    };

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');
    await usuario.click(screen.getByRole('button', { name: /Pagar tudo/i }));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    await waitFor(() =>
      expect(dentro.getByLabelText('Arquivo do comprovante')).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        dialogo.querySelector('[aria-label="QR Code PIX"]'),
      ).not.toBeNull(),
    );

    await usuario.upload(
      dentro.getByLabelText('Arquivo do comprovante'),
      arquivoPng(),
    );
    await usuario.click(
      dentro.getByRole('button', { name: /Enviar comprovante/i }),
    );
    await waitFor(() =>
      expect(cenario.chamadas).toContainEqual({
        url: `/api/atleta/cobrancas/${COBRANCA_A_ID}/comprovante`,
        metodo: 'POST',
      }),
    );

    await usuario.click(
      dentro.getByRole('button', { name: /Selecionar Taxa de torneio/i }),
    );
    await waitFor(() =>
      expect(dentro.getByText(/2 de 2/)).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(dentro.getByText(/R\$\s*50,00/)).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(dentro.getByLabelText('Arquivo do comprovante')).toBeInTheDocument(),
    );

    envioDeA.resolver(
      resposta(
        { error: { code: 'conflict', message: 'estado mudou' } },
        409,
      ),
    );

    await waitFor(() =>
      expect(screen.getByRole('dialog')).toBeInTheDocument(),
    );
    const atual = within(screen.getByRole('dialog'));
    expect(atual.getByText(/2 de 2/)).toBeInTheDocument();
    expect(atual.getByText(/R\$\s*50,00/)).toBeInTheDocument();
    expect(atual.getByLabelText('Arquivo do comprovante')).toBeInTheDocument();
  });

  it('QR Code de A12 usa correção H, tamanho >= 180 e escudo central de 28px junto ao QR', () => {
    render(
      <ToastProvider>
        <PagarComPix
          titulo="Mensalidade de dezembro"
          valorCentavos={9000}
          codigoPix={PIX_NOVO}
        />
      </ToastProvider>,
    );

    const qr = document.querySelector<SVGElement>('[aria-label="QR Code PIX"]');
    expect(qr).not.toBeNull();
    const lado = Number(qr!.getAttribute('width') ?? qr!.getAttribute('height'));
    expect(lado).toBeGreaterThanOrEqual(180);

    const escudoImg = qr!.parentElement?.querySelector('img') ?? null;
    expect(escudoImg).not.toBeNull();
    expect(escudoImg?.getAttribute('src')).toBeTruthy();
    const caixaDoEscudo = [escudoImg, escudoImg?.parentElement].find(
      (elemento): elemento is HTMLElement =>
        elemento instanceof HTMLElement &&
        elemento.classList.contains('h-7') &&
        elemento.classList.contains('w-7'),
    );
    expect(caixaDoEscudo).toBeDefined();

    const caminhosDoQr = Array.from(qr!.querySelectorAll('path'), (path) =>
      path.getAttribute('d'),
    );
    const referencia = render(
      <QRCodeSVG
        value={PIX_NOVO}
        size={192}
        level="H"
        includeMargin={false}
        fgColor="#000000"
        bgColor="#FFFFFF"
      />,
    );
    try {
      const svgDaReferencia = referencia.container.querySelector('svg');
      expect(svgDaReferencia).not.toBeNull();
      const caminhosDaReferencia = Array.from(
        svgDaReferencia!.querySelectorAll('path'),
        (path) => path.getAttribute('d'),
      );
      expect(caminhosDoQr).toEqual(caminhosDaReferencia);
    } finally {
      referencia.unmount();
    }
  });
});

describe('Cobranças do atleta · revisão R2', () => {
  it('clicar na cobrança já ativa no seletor de Pagar tudo não limpa os dados nem trava em carregamento', async () => {
    const usuario = userEvent.setup();

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');
    await usuario.click(screen.getByRole('button', { name: /Pagar tudo/i }));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    await waitFor(() =>
      expect(
        dialogo.querySelector('[aria-label="QR Code PIX"]'),
      ).not.toBeNull(),
    );
    expect(dentro.getByText(/R\$\s*90,00/)).toBeInTheDocument();

    await usuario.click(
      dentro.getByRole('button', { name: /Selecionar Mensalidade de dezembro/i }),
    );

    expect(dentro.queryByText(/Carregando/i)).toBeNull();
    expect(dentro.getByText(/R\$\s*90,00/)).toBeInTheDocument();
    expect(
      dialogo.querySelector('[aria-label="QR Code PIX"]'),
    ).not.toBeNull();
    expect(
      cenario.chamadas.filter(
        (chamada) =>
          chamada.url === `/api/atleta/cobrancas/${COBRANCA_A_ID}` &&
          chamada.metodo === 'GET',
      ),
    ).toHaveLength(1);
  });

  it('chave PIX atualizada na folha A12 também atualiza o bloco Chave PIX do clube em A11', async () => {
    const usuario = userEvent.setup();
    const escrever = instalarAreaDeTransferencia();
    let chamadasPix = 0;

    custom = ({ url, metodo }) => {
      if (url.pathname === '/api/atleta/financeiro/pix' && metodo === 'GET') {
        chamadasPix += 1;
        return respostaDePix(chamadasPix === 1 ? PIX_ANTIGO : PIX_NOVO);
      }
      return null;
    };

    renderizarLista();
    expect(await screen.findByDisplayValue(PIX_ANTIGO)).toBeInTheDocument();

    await usuario.click(acionadorDaCobranca('Mensalidade de dezembro'));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);
    await waitFor(() =>
      expect(codigoLegivelNo(dialogo, PIX_NOVO)).toBe(true),
    );

    await usuario.click(
      dentro.getByRole('button', { name: 'Fechar' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(
      await screen.findByDisplayValue(PIX_NOVO),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue(PIX_ANTIGO)).toBeNull();
    await usuario.click(
      screen.getByRole('button', { name: 'Copiar código PIX do clube' }),
    );
    expect(escrever).toHaveBeenCalledWith(PIX_NOVO);
  });

  it('resposta antiga do detalhe da folha não sobrescreve a lista relida e re-dispara a leitura da folha', async () => {
    const usuario = userEvent.setup();
    const envioDeA = deferred<Response>();
    const detalheBDesatualizado = deferred<Response>();
    const detalheBAtualizado = deferred<Response>();
    let chamadasDetalheB = 0;

    custom = ({ url, metodo }) => {
      if (
        url.pathname === `/api/atleta/cobrancas/${COBRANCA_A_ID}/comprovante` &&
        metodo === 'POST'
      ) {
        return envioDeA.promise;
      }
      if (
        url.pathname === `/api/atleta/cobrancas/${COBRANCA_B_ID}` &&
        metodo === 'GET'
      ) {
        chamadasDetalheB += 1;
        if (chamadasDetalheB === 1) {
          return detalheBDesatualizado.promise;
        }
        if (chamadasDetalheB === 2) {
          return detalheBAtualizado.promise;
        }
        return resposta(detalheDe(COBRANCA_B, { status: 'paid' }));
      }
      return null;
    };

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');
    await usuario.click(screen.getByRole('button', { name: /Pagar tudo/i }));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    await waitFor(() =>
      expect(
        dentro.getByLabelText('Arquivo do comprovante'),
      ).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        dialogo.querySelector('[aria-label="QR Code PIX"]'),
      ).not.toBeNull(),
    );

    await usuario.upload(
      dentro.getByLabelText('Arquivo do comprovante'),
      arquivoPng(),
    );
    await usuario.click(
      dentro.getByRole('button', { name: /Enviar comprovante/i }),
    );
    await waitFor(() =>
      expect(cenario.chamadas).toContainEqual({
        url: `/api/atleta/cobrancas/${COBRANCA_A_ID}/comprovante`,
        metodo: 'POST',
      }),
    );

    await usuario.click(
      dentro.getByRole('button', { name: /Selecionar Taxa de torneio/i }),
    );
    await waitFor(() => expect(chamadasDetalheB).toBe(1));
    await waitFor(() =>
      expect(dentro.getByText(/Carregando/i)).toBeInTheDocument(),
    );

    cobrancasNaLista = [
      { ...COBRANCA_A, status: 'receipt_under_review' },
      { ...COBRANCA_B, status: 'paid' },
    ];
    envioDeA.resolver(
      resposta(
        {
          id: 'envio-a',
          cobranca_id: COBRANCA_A_ID,
          estado: 'receipt_under_review',
        },
        201,
      ),
    );
    await waitFor(() =>
      expect(linkDaLista(COBRANCA_B_ID)).toHaveTextContent('Paga'),
    );

    detalheBDesatualizado.resolver(
      resposta(detalheDe(COBRANCA_B, { status: 'overdue' })),
    );
    await waitFor(() => expect(chamadasDetalheB).toBeGreaterThanOrEqual(2));

    expect(linkDaLista(COBRANCA_B_ID)).toHaveTextContent('Paga');
    expect(dentro.queryByText('Pagamento confirmado')).toBeNull();
    expect(dialogo.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(dentro.getByText(/Carregando/i)).toBeInTheDocument();

    detalheBAtualizado.resolver(
      resposta(detalheDe(COBRANCA_B, { status: 'paid' })),
    );
    expect(
      await dentro.findByText('Pagamento confirmado'),
    ).toBeInTheDocument();
    expect(dentro.getByText('Paga')).toBeInTheDocument();
    expect(dialogo.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(dentro.queryByLabelText('Arquivo do comprovante')).toBeNull();
    expect(linkDaLista(COBRANCA_B_ID)).toHaveTextContent('Paga');
  });

  it('Pagar tudo mantém o seletor para a outra cobrança em aberto quando a ativa vira paga', async () => {
    const usuario = userEvent.setup();
    detalhesPorId[COBRANCA_A_ID] = detalheDe(COBRANCA_A, {
      status: 'paid',
    });

    renderizarLista();
    await screen.findByText('Mensalidade de dezembro');
    await usuario.click(screen.getByRole('button', { name: /Pagar tudo/i }));
    const dialogo = await screen.findByRole('dialog');
    const dentro = within(dialogo);

    expect(await dentro.findByText('Pagamento confirmado')).toBeInTheDocument();
    expect(dentro.getByText('Paga')).toBeInTheDocument();
    expect(
      dentro.getByText(/Cada cobrança exige um comprovante individual/i),
    ).toBeInTheDocument();
    expect(
      dentro.getByRole('group', { name: /Cobranças em aberto/i }),
    ).toBeInTheDocument();
    const irParaB = dentro.getByRole('button', {
      name: /Selecionar Taxa de torneio/i,
    });

    await usuario.click(irParaB);

    await waitFor(() =>
      expect(dentro.getByText(/R\$\s*50,00/)).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        dialogo.querySelector('[aria-label="QR Code PIX"]'),
      ).not.toBeNull(),
    );
    expect(dentro.queryByText('Pagamento confirmado')).toBeNull();
    expect(dentro.queryByText(/R\$\s*90,00/)).toBeNull();
    expect(dentro.getAllByText('Taxa de torneio').length).toBeGreaterThan(0);
  });
});
