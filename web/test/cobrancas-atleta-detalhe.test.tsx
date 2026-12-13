import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetalheDaCobranca } from '../components/financeiro/detalhe-da-cobranca';
import { ToastProvider } from '../components/ui/toast';

// A12 · Detalhe da cobrança (change financeiro-pix, tarefa 3.2):
// valor em destaque e PIX exato (QR e cópia com a mesma string, toast
// e check) só para cobrança apta; PIX não configurado mantém o valor
// visível sem QR nem cópia; envio válido de PDF/JPEG/PNG até 10 MB
// volta para A11 com o detalhe já em análise; tipo/tamanho inválidos
// são cortados antes da rede e 400/413/409 do servidor não inventam
// sucesso (409 relê o estado canônico); recusa reabre e permite
// reenviar; em análise/paga/cancelada não oferecem PIX nem novo envio;
// cada envio do histórico abre só pela emissão temporária autorizada
// (GET /api/atleta/cobrancas/{id}/comprovantes/{envio}). Contratos
// reais das rotas de atleta e respostas sintéticas.

type ComprovanteBruto = {
  id: string;
  enviado_em: string;
  resultado: 'confirmed' | 'rejected' | null;
};

type DetalheBruto = {
  id: string;
  categoria: string;
  titulo: string;
  valor_centavos: string;
  vencimento: string;
  status: string;
  comprovantes: ComprovanteBruto[];
};

type Chamada = { url: string; metodo: string; corpo: unknown };

const COBRANCA_ID = '11111111-1111-1111-1111-111111111111';
const ENVIO_ID = '22222222-2222-2222-2222-222222222222';
const CODIGO_PIX =
  '00020126390014BR.GOV.BCB.PIX0117pix@siena.invalid5204000053039865802BR5913FULANO DE TAL6009SAO PAULO62070503***63040F3D';
const URL_DO_ACESSO = 'https://storage.invalid/comprovantes/assinada?expira=simulada';
const LIMITE = 10 << 20;

const cenario = vi.hoisted(() => ({
  empurrados: [] as string[],
  substituidos: [] as string[],
  chamadas: [] as Chamada[],
  detalhe: null as DetalheBruto | null,
  detalheDoConflito: null as DetalheBruto | null,
  conflitoJaOcorreu: false,
  detalheFalhaNaPrimeira: false,
  detalheJaFalhou: false,
  detalhePendente: false,
  detalheStatus: 200,
  codigoPix: null as string | null,
  pixStatus: 200,
  comportamentoDoEnvio: 'sucesso' as 'sucesso' | 'invalido' | 'grande' | 'conflito' | 'falha',
  acessoStatus: 200,
}));

vi.mock('next/navigation', () => {
  // O mock devolve sempre o mesmo objeto de roteador, como o roteador
  // do Next: um objeto novo a cada render faria os efeitos de leitura
  // (detalhe e PIX) repetirem as requisições sem parar.
  const roteador = {
    push: (destino: string) => {
      cenario.empurrados.push(destino);
    },
    replace: (destino: string) => {
      cenario.substituidos.push(destino);
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  };
  return {
    useRouter: () => roteador,
    usePathname: () => `/cobrancas/${COBRANCA_ID}`,
    useSearchParams: () => new URLSearchParams(),
  };
});

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function erro(status: number, codigo: string): Response {
  return resposta({ error: { code: codigo, message: `erro ${codigo}` } }, status);
}

function detalhe(parcial: Partial<DetalheBruto> = {}): DetalheBruto {
  return {
    id: COBRANCA_ID,
    categoria: 'fem_base',
    titulo: 'Mensalidade de dezembro',
    valor_centavos: '9000',
    vencimento: '2026-12-20',
    status: 'open',
    comprovantes: [],
    ...parcial,
  };
}

function comprovante(
  parcial: Partial<ComprovanteBruto> & Pick<ComprovanteBruto, 'id'>,
): ComprovanteBruto {
  return {
    enviado_em: '2026-12-01T15:30:00.000Z',
    resultado: null,
    ...parcial,
  };
}

function instalarCenario() {
  cenario.empurrados.length = 0;
  cenario.substituidos.length = 0;
  cenario.chamadas.length = 0;
  cenario.detalhe = detalhe();
  cenario.detalheDoConflito = null;
  cenario.conflitoJaOcorreu = false;
  cenario.detalheFalhaNaPrimeira = false;
  cenario.detalheJaFalhou = false;
  cenario.detalhePendente = false;
  cenario.detalheStatus = 200;
  cenario.codigoPix = CODIGO_PIX;
  cenario.pixStatus = 200;
  cenario.comportamentoDoEnvio = 'sucesso';
  cenario.acessoStatus = 200;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      cenario.chamadas.push({ url: url.pathname, metodo, corpo: init?.body ?? null });

      if (url.pathname === '/api/atleta/financeiro/pix' && metodo === 'GET') {
        if (cenario.pixStatus !== 200) {
          return erro(cenario.pixStatus, 'internal');
        }
        return resposta({
          codigo_pix: cenario.codigoPix,
          atualizado_por: null,
          atualizado_em: null,
        });
      }

      const acesso = /^\/api\/atleta\/cobrancas\/([^/]+)\/comprovantes\/([^/]+)$/.exec(
        url.pathname,
      );
      if (acesso !== null && metodo === 'GET') {
        if (cenario.acessoStatus !== 200) {
          return erro(cenario.acessoStatus, 'not_found');
        }
        return resposta({
          url: URL_DO_ACESSO,
          expira_em: new Date(Date.now() + 5 * 60_000).toISOString(),
        });
      }

      const envio = /^\/api\/atleta\/cobrancas\/([^/]+)\/comprovante$/.exec(url.pathname);
      if (envio !== null && metodo === 'POST') {
        switch (cenario.comportamentoDoEnvio) {
          case 'invalido':
            return erro(400, 'invalid_request');
          case 'grande':
            return erro(413, 'file_too_large');
          case 'conflito':
            cenario.conflitoJaOcorreu = true;
            return erro(409, 'conflict');
          case 'falha':
            return erro(500, 'internal');
          default:
            return resposta(
              { id: 'envio-novo', cobranca_id: envio[1], estado: 'receipt_under_review' },
              201,
            );
        }
      }

      const detalheDaRota = /^\/api\/atleta\/cobrancas\/([^/]+)$/.exec(url.pathname);
      if (detalheDaRota !== null && metodo === 'GET') {
        if (cenario.detalhePendente) {
          return new Promise<Response>(() => {});
        }
        if (cenario.detalheFalhaNaPrimeira && !cenario.detalheJaFalhou) {
          cenario.detalheJaFalhou = true;
          return erro(500, 'internal');
        }
        if (cenario.detalheStatus !== 200) {
          return erro(cenario.detalheStatus, 'not_found');
        }
        if (cenario.conflitoJaOcorreu && cenario.detalheDoConflito !== null) {
          // A releitura do conflito demora um pouco: o aviso do 409
          // precisa ter tempo de aparecer sobre o detalhe anterior.
          await new Promise((resolver) => setTimeout(resolver, 500));
          return resposta(cenario.detalheDoConflito);
        }
        return resposta(cenario.detalhe);
      }

      throw new Error(`chamada inesperada em A12: ${metodo} ${url.pathname}`);
    }),
  );
}

function renderizarDetalhe() {
  return render(
    <ToastProvider>
      <DetalheDaCobranca cobrancaId={COBRANCA_ID} />
    </ToastProvider>,
  );
}

function chamadas(metodo: string, trecho: string): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => chamada.metodo === metodo && chamada.url.includes(trecho),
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
  return { escrever };
}

function arquivoPng(nome = 'comprovante.png'): File {
  return new File(['conteudo-png-sintetico'], nome, { type: 'image/png' });
}

async function anexarEEnviar(
  usuario: ReturnType<typeof userEvent.setup>,
  arquivo: File,
) {
  const campo = await screen.findByLabelText('Arquivo do comprovante');
  await usuario.upload(campo, arquivo);
  await usuario.click(screen.getByRole('button', { name: /enviar comprovante/i }));
}

beforeEach(instalarCenario);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('A12 · Pagar com PIX', () => {
  it('cobrança atrasada com PIX configurado: QR, cópia exata, toast e check', async () => {
    const usuario = userEvent.setup();
    const copia = instalarAreaDeTransferencia();
    cenario.detalhe = detalhe({ status: 'overdue', vencimento: '2026-11-10' });

    renderizarDetalhe();

    expect(await screen.findByText('Pagar com PIX')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*90,00/)).toBeInTheDocument();
    expect(screen.getByText('Venceu em 10/11/2026')).toBeInTheDocument();
    // O detalhe aparece antes da resposta do PIX: o QR e a cópia só
    // existem quando o código global chega (estadoDoPix pronto).
    const botaoDeCopia = await screen.findByRole('button', {
      name: /Copiar código PIX/,
    });
    expect(document.querySelector('[aria-label="QR Code PIX"]')).not.toBeNull();

    // Setup do userEvent antes do mock de clipboard, como no teste
    // congelado do componente: o clique escreve neste mock.
    await usuario.click(botaoDeCopia);

    expect(copia.escrever).toHaveBeenCalledTimes(1);
    expect(copia.escrever).toHaveBeenCalledWith(CODIGO_PIX);
    expect(await screen.findByText('Código PIX copiado')).toBeInTheDocument();
    await waitFor(() => {
      const botao = screen.getByRole('button', { name: /Código PIX copiado/ });
      expect(botao.querySelector('.material-symbols-outlined')?.textContent).toBe(
        'check',
      );
    });
  });

  it('PIX não configurado: valor visível, indisponibilidade, sem QR nem cópia', async () => {
    cenario.codigoPix = null;

    renderizarDetalhe();

    // A indisponibilidade só chega com a resposta do código
    // (null = não configurado). Esperar por ela primeiro: o span do
    // valor do carregamento é desmontado quando o PIX fica pronto,
    // então o valor é consultado de novo no DOM atual, sem reter a
    // referência antiga.
    expect(
      await screen.findByText(/indisponível|não configurado/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*90,00/)).toBeInTheDocument();
    expect(document.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Copiar código PIX/ }),
    ).toBeNull();
    // O envio continua oferecido: pagar por fora e anexar segue possível.
    expect(screen.getByLabelText('Arquivo do comprovante')).toBeInTheDocument();
  });

  it('erro ao carregar o PIX mantém o valor e oferece retentativa', async () => {
    const usuario = userEvent.setup();
    cenario.pixStatus = 500;

    renderizarDetalhe();

    expect(await screen.findByText(/R\$\s*90,00/)).toBeInTheDocument();
    expect(
      await screen.findByText(/Não foi possível carregar o código PIX/),
    ).toBeInTheDocument();

    cenario.pixStatus = 200;
    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(
      await screen.findByRole('button', { name: /Copiar código PIX/ }),
    ).toBeInTheDocument();
  });
});

describe('A12 · envio do comprovante', () => {
  it('envio válido posta o multipart "arquivo", volta para A11 e mostra o detalhe em análise', async () => {
    const usuario = userEvent.setup();

    renderizarDetalhe();
    // O estado inicial é o esperado, mas o envio vem antes de qualquer
    // ação: se o detalhe nunca carregar, este findBy falha aqui.
    expect(await screen.findByLabelText('Arquivo do comprovante')).toBeInTheDocument();

    await anexarEEnviar(usuario, arquivoPng());

    expect(await screen.findByText('Comprovante enviado · Em análise')).toBeInTheDocument();
    await waitFor(() => expect(cenario.empurrados).toContain('/cobrancas'));

    // O multipart tem exatamente o campo "arquivo", com o arquivo escolhido.
    const postagens = chamadas('POST', '/comprovante');
    expect(postagens).toHaveLength(1);
    expect(postagens[0]!.url).toBe(`/api/atleta/cobrancas/${COBRANCA_ID}/comprovante`);
    const corpo = postagens[0]!.corpo as FormData;
    const arquivoEnviado = corpo.get('arquivo') as File;
    expect(arquivoEnviado).toBeInstanceOf(File);
    expect(arquivoEnviado.name).toBe('comprovante.png');
    expect(arquivoEnviado.type).toBe('image/png');

    // O detalhe local já é o em análise: nada de novo envio oferecido.
    await waitFor(() =>
      expect(screen.queryByLabelText('Arquivo do comprovante')).toBeNull(),
    );
    expect(screen.getByText('Comprovante em análise')).toBeInTheDocument();
  });

  it('tipo fora de PDF/JPEG/PNG é cortado antes da rede', async () => {
    const usuario = userEvent.setup();

    renderizarDetalhe();
    expect(await screen.findByLabelText('Arquivo do comprovante')).toBeInTheDocument();

    // O change vai por fireEvent: o atributo accept do input rejeitaria
    // o .txt no userEvent.upload, e é justamente o corte local do
    // componente (não o do navegador) que este cenário exercita.
    const campo = await screen.findByLabelText('Arquivo do comprovante');
    fireEvent.change(campo, {
      target: { files: [new File(['texto'], 'comprovante.txt', { type: 'text/plain' })] },
    });
    await usuario.click(screen.getByRole('button', { name: /enviar comprovante/i }));

    expect(
      await screen.findByText('Envie um arquivo PDF, JPEG ou PNG.'),
    ).toBeInTheDocument();
    expect(chamadas('POST', '/comprovante')).toHaveLength(0);
    expect(cenario.empurrados).not.toContain('/cobrancas');
  });

  it('arquivo acima de 10 MB é cortado antes da rede', async () => {
    const usuario = userEvent.setup();
    const grande = new File([new Uint8Array(LIMITE + 1)], 'comprovante-grande.png', {
      type: 'image/png',
    });

    renderizarDetalhe();
    expect(await screen.findByLabelText('Arquivo do comprovante')).toBeInTheDocument();

    await anexarEEnviar(usuario, grande);

    expect(
      await screen.findByText(/acima do limite de 10 MB/),
    ).toBeInTheDocument();
    expect(chamadas('POST', '/comprovante')).toHaveLength(0);
  });

  it('400 do servidor avisa arquivo inválido e não sai do detalhe', async () => {
    const usuario = userEvent.setup();
    cenario.comportamentoDoEnvio = 'invalido';

    renderizarDetalhe();
    expect(await screen.findByLabelText('Arquivo do comprovante')).toBeInTheDocument();

    await anexarEEnviar(usuario, arquivoPng());

    expect(
      await screen.findByText('Arquivo inválido. Envie um PDF, JPEG ou PNG de até 10 MB.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Arquivo do comprovante')).toBeInTheDocument();
    expect(screen.queryByText('Comprovante enviado · Em análise')).toBeNull();
    expect(cenario.empurrados).not.toContain('/cobrancas');
  });

  it('413 do servidor avisa o limite de 10 MB', async () => {
    const usuario = userEvent.setup();
    cenario.comportamentoDoEnvio = 'grande';

    renderizarDetalhe();
    expect(await screen.findByLabelText('Arquivo do comprovante')).toBeInTheDocument();

    await anexarEEnviar(usuario, arquivoPng());

    expect(
      await screen.findByText(/acima do limite de 10 MB/),
    ).toBeInTheDocument();
    expect(cenario.empurrados).not.toContain('/cobrancas');
  });

  it('409 avisa o conflito e relê o estado canônico do detalhe', async () => {
    const usuario = userEvent.setup();
    cenario.comportamentoDoEnvio = 'conflito';
    cenario.detalheDoConflito = detalhe({
      status: 'receipt_under_review',
      comprovantes: [comprovante({ id: ENVIO_ID })],
    });

    renderizarDetalhe();
    expect(await screen.findByLabelText('Arquivo do comprovante')).toBeInTheDocument();
    const leiturasAntes = chamadas('GET', `/api/atleta/cobrancas/${COBRANCA_ID}`).length;

    await anexarEEnviar(usuario, arquivoPng());

    expect(
      await screen.findByText(/já não aceita um novo envio/),
    ).toBeInTheDocument();
    expect(screen.queryByText('Comprovante enviado · Em análise')).toBeNull();

    // A releitura substitui o detalhe: em análise, sem novo envio.
    expect(await screen.findByText('Comprovante em análise')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        chamadas('GET', `/api/atleta/cobrancas/${COBRANCA_ID}`).length,
      ).toBeGreaterThan(leiturasAntes),
    );
    expect(screen.queryByLabelText('Arquivo do comprovante')).toBeNull();
  });

  it('atrasada também aceita o envio', async () => {
    const usuario = userEvent.setup();
    cenario.detalhe = detalhe({ status: 'overdue' });

    renderizarDetalhe();
    expect(await screen.findByLabelText('Arquivo do comprovante')).toBeInTheDocument();

    await anexarEEnviar(usuario, arquivoPng('recibo.jpg'));

    expect(await screen.findByText('Comprovante enviado · Em análise')).toBeInTheDocument();
    expect(chamadas('POST', '/comprovante')).toHaveLength(1);
  });
});

describe('A12 · estados que não oferecem novo envio', () => {
  it('recusa anterior reabre a cobrança: aviso, PIX e reenvio oferecidos', async () => {
    cenario.detalhe = detalhe({
      comprovantes: [comprovante({ id: ENVIO_ID, resultado: 'rejected' })],
    });

    renderizarDetalhe();

    expect(
      await screen.findByText(/O comprovante anterior foi recusado/),
    ).toBeInTheDocument();
    expect(screen.getByText('Recusado')).toBeInTheDocument();
    // A recusa aparece com o detalhe, mas o botão depende do PIX.
    expect(
      await screen.findByRole('button', { name: /Copiar código PIX/ }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Arquivo do comprovante')).toBeInTheDocument();
  });

  it('em análise: sem PIX nem envio, com histórico e consulta autorizada por envio', async () => {
    const usuario = userEvent.setup();
    cenario.detalhe = detalhe({
      status: 'receipt_under_review',
      comprovantes: [comprovante({ id: ENVIO_ID })],
    });

    renderizarDetalhe();

    expect(await screen.findByText('Comprovante em análise')).toBeInTheDocument();
    // Selo do estado no topo e do envio pendente no histórico: os dois
    // dizem "Em análise", com textos distintos na tela.
    expect(screen.getAllByText('Em análise')).toHaveLength(2);
    expect(document.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Copiar código PIX/ }),
    ).toBeNull();
    expect(screen.queryByLabelText('Arquivo do comprovante')).toBeNull();
    // Sem cobrança apta, o código PIX nem é consultado.
    expect(chamadas('GET', '/api/atleta/financeiro/pix')).toHaveLength(0);

    // Antes do clique não há link assinado: só o botão de consulta.
    expect(screen.queryByRole('link', { name: /ver comprovante/i })).toBeNull();
    await usuario.click(screen.getByRole('button', { name: /ver comprovante/i }));

    const link = await screen.findByRole('link', { name: /ver comprovante/i });
    expect(link).toHaveAttribute('href', URL_DO_ACESSO);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    expect(chamadas('GET', `/comprovantes/${ENVIO_ID}`)).toEqual([
      {
        url: `/api/atleta/cobrancas/${COBRANCA_ID}/comprovantes/${ENVIO_ID}`,
        metodo: 'GET',
        corpo: null,
      },
    ]);
  });

  it('comprovante indisponível na consulta (404) avisa e preserva o histórico', async () => {
    const usuario = userEvent.setup();
    cenario.acessoStatus = 404;
    cenario.detalhe = detalhe({
      status: 'paid',
      comprovantes: [comprovante({ id: ENVIO_ID, resultado: 'confirmed' })],
    });

    renderizarDetalhe();

    expect(await screen.findByText('Pagamento confirmado')).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: /ver comprovante/i }));

    expect(
      await screen.findByText('Este comprovante não está mais disponível para consulta.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Confirmado')).toBeInTheDocument();
  });

  it('paga (confirmada): sem PIX nem envio, com o envio confirmado no histórico', async () => {
    cenario.detalhe = detalhe({
      status: 'paid',
      comprovantes: [comprovante({ id: ENVIO_ID, resultado: 'confirmed' })],
    });

    renderizarDetalhe();

    expect(await screen.findByText('Pagamento confirmado')).toBeInTheDocument();
    expect(screen.getByText('Paga')).toBeInTheDocument();
    expect(screen.getByText('Confirmado')).toBeInTheDocument();
    expect(document.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(screen.queryByLabelText('Arquivo do comprovante')).toBeNull();
  });

  it('cancelada: sem PIX nem envio', async () => {
    cenario.detalhe = detalhe({ status: 'cancelled' });

    renderizarDetalhe();

    expect(await screen.findByText('Cobrança cancelada')).toBeInTheDocument();
    expect(screen.getByText('Cancelada')).toBeInTheDocument();
    expect(document.querySelector('[aria-label="QR Code PIX"]')).toBeNull();
    expect(screen.queryByLabelText('Arquivo do comprovante')).toBeNull();
    expect(chamadas('GET', '/api/atleta/financeiro/pix')).toHaveLength(0);
  });
});

describe('A12 · leitura do detalhe', () => {
  it('mostra o carregamento antes da resposta chegar', () => {
    cenario.detalhePendente = true;

    renderizarDetalhe();

    expect(screen.getByText('Carregando a cobrança…')).toBeInTheDocument();
  });

  it('404 mostra não encontrada e o retorno volta para a lista', async () => {
    const usuario = userEvent.setup();
    cenario.detalheStatus = 404;

    renderizarDetalhe();

    expect(await screen.findByText('Cobrança não encontrada')).toBeInTheDocument();
    await usuario.click(
      screen.getByRole('button', { name: 'Voltar para Cobranças' }),
    );
    expect(cenario.empurrados).toContain('/cobrancas');
  });

  it('falha na leitura oferece retentativa, que carrega o detalhe', async () => {
    const usuario = userEvent.setup();
    cenario.detalheFalhaNaPrimeira = true;

    renderizarDetalhe();

    expect(
      await screen.findByText('Não foi possível carregar a cobrança'),
    ).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(await screen.findByText('Pagar com PIX')).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*90,00/)).toBeInTheDocument();
  });
});
