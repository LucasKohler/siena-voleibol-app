import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DetalheDaCobranca } from '../components/financeiro/detalhe-da-cobranca';
import { PagarComPix } from '../components/financeiro/pagar-com-pix';
import { RevisaoDeComprovantes } from '../components/financeiro/revisao-de-comprovantes';
import { ToastProvider } from '../components/ui/toast';

// Revisão R1 · web do financeiro (arquivo novo; os testes existentes de
// pix, detalhe de A12 e B06 ficam preservados):
//
//   - A12 oferece o código PIX exato num campo somente leitura,
//     rotulado e selecionável, para cópia manual; a falha do clipboard
//     mostra um aviso que aponta para esse campo, sem toast de sucesso
//     nem troca de ícone, e um sucesso posterior limpa o aviso;
//   - em A12 e B06, "Ver comprovante" segue em duas etapas (busca a URL
//     temporária e só então expõe o link real com noopener/noreferrer),
//     informa a preparação, anuncia quando o link está pronto e — na
//     ativação por teclado — move o foco para o link, sem roubá-lo de
//     quem já o moveu durante a busca;
//   - B06 avisa `aoAtualizarContagem` após confirmar/recusar com sucesso
//     e após um 409 que recarrega a fila, inclusive se a categoria
//     tiver trocado durante a operação.
//
// As respostas de API são sintéticas; fetch e clipboard são dublês.

const CODIGO_PIX =
  '00020126390014BR.GOV.BCB.PIX0117pix@siena.invalid5204000053039865802BR5913FULANO DE TAL6009SAO PAULO62070503***63040F3D';
const URL_DO_ACESSO = 'https://storage.invalid/comprovantes/assinada?expira=simulada';
const COBRANCA_ID = '11111111-1111-1111-1111-111111111111';
const ENVIO_ID = '22222222-2222-2222-2222-222222222222';

vi.mock('next/navigation', () => {
  // Mesmo objeto a cada render, como o roteador do Next: um objeto novo
  // a cada render faria os efeitos de leitura repetirem as consultas.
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
    usePathname: () => `/cobrancas/${COBRANCA_ID}`,
    useSearchParams: () => new URLSearchParams(),
  };
});

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function instalarClipboard(
  escrever: ReturnType<typeof vi.fn<(texto: string) => Promise<void>>>,
) {
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: escrever },
  });
  return escrever;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('R1 · A12 código PIX para cópia manual e falha do clipboard', () => {
  function montarPix() {
    return render(
      <ToastProvider>
        <PagarComPix
          titulo="Mensalidade de dezembro"
          valorCentavos={2590}
          codigoPix={CODIGO_PIX}
        />
      </ToastProvider>,
    );
  }

  it('oferece o texto exato selecionável num campo rotulado, ao lado do QR e do botão', () => {
    montarPix();

    const campo = screen.getByLabelText(/código PIX para cópia manual/i);
    expect(campo).toHaveValue(CODIGO_PIX);
    expect((campo as HTMLTextAreaElement).readOnly).toBe(true);
    expect(screen.getByDisplayValue(CODIGO_PIX)).toBe(campo);
    expect(document.querySelector('[aria-label="QR Code PIX"]')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: /copiar código PIX/i }),
    ).toBeInTheDocument();

    // Selecionável: focar o campo seleciona o código inteiro.
    campo.focus();
    const area = campo as HTMLTextAreaElement;
    expect(area.selectionStart).toBe(0);
    expect(area.selectionEnd).toBe(CODIGO_PIX.length);
  });

  it('falha ao copiar avisa a cópia manual, sem sucesso; sucesso posterior limpa o aviso', async () => {
    // Setup do userEvent antes do mock de clipboard, como nos testes
    // existentes: o clique tem de escrever neste mock.
    const usuario = userEvent.setup();
    const escrever = vi.fn<(texto: string) => Promise<void>>(
      async () => undefined,
    );
    escrever.mockRejectedValueOnce(new Error('clipboard negado (fixture)'));
    instalarClipboard(escrever);

    montarPix();
    const botao = screen.getByRole('button', { name: /copiar código PIX/i });
    await usuario.click(botao);

    expect(escrever).toHaveBeenCalledTimes(1);
    expect(escrever).toHaveBeenCalledWith(CODIGO_PIX);
    expect(
      await screen.findByRole('alert'),
    ).toHaveTextContent(/não foi possível copiar/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/copie manualmente/i);
    expect(screen.queryByText('Código PIX copiado')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: /copiar código PIX/i })
        .querySelector('.material-symbols-outlined')?.textContent,
    ).toBe('content_copy');
    // O campo manual continua oferecendo o código exato.
    expect(screen.getByLabelText(/cópia manual/i)).toHaveValue(CODIGO_PIX);

    await usuario.click(
      screen.getByRole('button', { name: /copiar código PIX/i }),
    );

    expect(await screen.findByText('Código PIX copiado')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('alert')).toBeNull(),
    );
    await waitFor(() => {
      const atualizado = screen.getByRole('button', {
        name: /código PIX copiado/i,
      });
      expect(
        atualizado.querySelector('.material-symbols-outlined')?.textContent,
      ).toBe('check');
    });
  });
});

// --- A12 · foco no link preparado do histórico -------------------------

function instalarCenarioDoDetalhe() {
  const cenario = {
    resolverAcesso: null as ((resposta: Response) => void) | null,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();
      if (metodo === 'GET' && url.pathname === `/api/atleta/cobrancas/${COBRANCA_ID}`) {
        return respostaJson({
          id: COBRANCA_ID,
          categoria: 'fem_base',
          titulo: 'Mensalidade de dezembro',
          valor_centavos: '9000',
          vencimento: '2026-12-20',
          status: 'receipt_under_review',
          comprovantes: [
            { id: ENVIO_ID, enviado_em: '2026-12-01T15:30:00.000Z', resultado: null },
          ],
        });
      }
      const acesso = /^\/api\/atleta\/cobrancas\/([^/]+)\/comprovantes\/([^/]+)$/.exec(
        url.pathname,
      );
      if (metodo === 'GET' && acesso !== null) {
        return new Promise<Response>((resolver) => {
          cenario.resolverAcesso = resolver;
        });
      }
      throw new Error(`chamada inesperada em A12-R1: ${metodo} ${url.pathname}`);
    }),
  );
  return cenario;
}

async function responderAcesso(
  cenario: ReturnType<typeof instalarCenarioDoDetalhe>,
) {
  const resolver = cenario.resolverAcesso;
  if (resolver === null) {
    throw new Error('a busca da URL de acesso ainda não começou');
  }
  cenario.resolverAcesso = null;
  await act(async () => {
    resolver(
      respostaJson({
        url: URL_DO_ACESSO,
        expira_em: new Date(Date.now() + 5 * 60_000).toISOString(),
      }),
    );
  });
}

describe('R1 · A12 foco e anúncio do link preparado', () => {
  it('ativação por teclado informa a preparação, anuncia o link pronto e move o foco para ele', async () => {
    const usuario = userEvent.setup();
    const cenario = instalarCenarioDoDetalhe();
    render(
      <ToastProvider>
        <DetalheDaCobranca cobrancaId={COBRANCA_ID} />
      </ToastProvider>,
    );

    const botao = await screen.findByRole('button', { name: /ver comprovante/i });
    botao.focus();
    await usuario.keyboard('{Enter}');

    expect(await screen.findByText(/preparando o comprovante/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /ver comprovante/i })).toBeNull();

    await responderAcesso(cenario);

    const link = await screen.findByRole('link', { name: /ver comprovante/i });
    expect(link).toHaveAttribute('href', URL_DO_ACESSO);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    expect(
      screen.getByText(/comprovante pronto/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/nova aba/i)).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(link));
  });

  it('foco já movido pelo usuário durante a busca não é roubado pelo link', async () => {
    const usuario = userEvent.setup();
    const cenario = instalarCenarioDoDetalhe();
    render(
      <ToastProvider>
        <DetalheDaCobranca cobrancaId={COBRANCA_ID} />
      </ToastProvider>,
    );

    const botao = await screen.findByRole('button', {
      name: /ver comprovante/i,
    });
    const voltar = screen.getByRole('link', {
      name: /voltar para a lista de cobranças/i,
    });
    botao.focus();
    await usuario.keyboard('{Enter}');
    expect(await screen.findByText(/preparando o comprovante/i)).toBeInTheDocument();

    voltar.focus();
    await responderAcesso(cenario);

    const link = await screen.findByRole('link', { name: /ver comprovante/i });
    expect(link).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(voltar));
  });
});

// --- B06 · foco, anúncio e aoAtualizarContagem --------------------------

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

function comprovanteBruto(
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

const ANA = comprovanteBruto({ id: 'envio-ana', atleta_nome: 'Ana Atleta' });
const BRUNO = comprovanteBruto({
  id: 'envio-bruno',
  atleta_nome: 'Bruno Atleta',
  titulo: 'Taxa de liga',
});

function instalarCenarioDaRevisao(
  opcoes: {
    acessoAdiado?: boolean;
    decisaoAdiada?: boolean;
    comportamentoDaDecisao?: 'sucesso' | 'conflito';
  } = {},
) {
  const cenario = {
    conflitoJaOcorreu: false,
    decisoes: [] as string[],
    resolverAcesso: null as ((resposta: Response) => void) | null,
    resolverDecisao: null as ((resposta: Response) => void) | null,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/financeiro/comprovantes' && metodo === 'GET') {
        const categoria = url.searchParams.get('categoria') ?? '';
        if (categoria === 'masc_comp') {
          return respostaJson({
            comprovantes: cenario.conflitoJaOcorreu ? [BRUNO] : [ANA],
          });
        }
        return respostaJson({ comprovantes: [] });
      }

      const acesso = /^\/api\/admin\/cobrancas\/([^/]+)\/comprovantes\/([^/]+)$/.exec(
        url.pathname,
      );
      if (acesso !== null && metodo === 'GET') {
        const corpo = {
          url: URL_DO_ACESSO,
          expira_em: new Date(Date.now() + 5 * 60_000).toISOString(),
        };
        if (opcoes.acessoAdiado === true) {
          return new Promise<Response>((resolver) => {
            cenario.resolverAcesso = resolver;
          });
        }
        return respostaJson(corpo);
      }

      const decisao = /^\/api\/admin\/cobrancas\/([^/]+)\/comprovantes\/([^/]+)\/(confirmar|recusar)$/.exec(
        url.pathname,
      );
      if (decisao !== null && metodo === 'POST') {
        cenario.decisoes.push(url.pathname);
        if (opcoes.comportamentoDaDecisao === 'conflito') {
          cenario.conflitoJaOcorreu = true;
          return respostaJson(
            { error: { code: 'conflict', message: 'comprovante já decidido' } },
            409,
          );
        }
        const corpoDaDecisao = {
          id: decisao[2],
          cobranca_id: decisao[1],
          categoria: 'masc_comp',
          estado: decisao[3] === 'confirmar' ? 'paid' : 'open',
          resultado: decisao[3] === 'confirmar' ? 'confirmed' : 'rejected',
          revisado_por: 'admin-a',
          revisado_em: '2026-12-02T12:00:00.000Z',
        };
        if (opcoes.decisaoAdiada === true) {
          return new Promise<Response>((resolver) => {
            cenario.resolverDecisao = resolver;
          });
        }
        return respostaJson(corpoDaDecisao);
      }

      throw new Error(`chamada inesperada em B06-R1: ${metodo} ${url.pathname}`);
    }),
  );
  return cenario;
}

async function responderAcessoRevisao(
  cenario: ReturnType<typeof instalarCenarioDaRevisao>,
) {
  const resolver = cenario.resolverAcesso;
  if (resolver === null) {
    throw new Error('a busca da URL de acesso ainda não começou');
  }
  cenario.resolverAcesso = null;
  await act(async () => {
    resolver(
      respostaJson({
        url: URL_DO_ACESSO,
        expira_em: new Date(Date.now() + 5 * 60_000).toISOString(),
      }),
    );
  });
}

function renderizarRevisao(
  aoAtualizarContagem?: () => void,
  comOutroControle = false,
) {
  return render(
    <ToastProvider>
      {comOutroControle && (
        <button type="button">Outro controle</button>
      )}
      <RevisaoDeComprovantes
        categoria="masc_comp"
        aoAtualizarContagem={aoAtualizarContagem}
      />
    </ToastProvider>,
  );
}

describe('R1 · B06 foco e anúncio do link preparado', () => {
  it('ativação por teclado informa a preparação, anuncia o link pronto e move o foco para ele', async () => {
    const usuario = userEvent.setup();
    const cenario = instalarCenarioDaRevisao({ acessoAdiado: true });
    renderizarRevisao();

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    const item = screen.getByText('Ana Atleta').closest('li') as HTMLElement;
    const botao = within(item).getByRole('button', { name: /ver comprovante/i });
    botao.focus();
    await usuario.keyboard('{Enter}');

    expect(await screen.findByText(/preparando o comprovante/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /ver comprovante/i })).toBeNull();

    await responderAcessoRevisao(cenario);

    const link = await screen.findByRole('link', { name: /ver comprovante/i });
    expect(link).toHaveAttribute('href', URL_DO_ACESSO);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    expect(screen.getByText(/comprovante pronto/i)).toBeInTheDocument();
    expect(screen.getByText(/nova aba/i)).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(link));
  });

  it('foco já movido pelo usuário durante a busca não é roubado pelo link', async () => {
    const usuario = userEvent.setup();
    const cenario = instalarCenarioDaRevisao({ acessoAdiado: true });
    renderizarRevisao(undefined, true);

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    const outro = screen.getByRole('button', { name: 'Outro controle' });
    const item = screen.getByText('Ana Atleta').closest('li') as HTMLElement;
    const botao = within(item).getByRole('button', { name: /ver comprovante/i });
    botao.focus();
    await usuario.keyboard('{Enter}');
    expect(await screen.findByText(/preparando o comprovante/i)).toBeInTheDocument();

    outro.focus();
    await responderAcessoRevisao(cenario);

    const link = await screen.findByRole('link', { name: /ver comprovante/i });
    expect(link).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(outro));
  });
});

describe('R1 · B06 aoAtualizarContagem', () => {
  it('confirmar com sucesso avisa a atualização da contagem uma vez', async () => {
    const usuario = userEvent.setup();
    const aoAtualizarContagem = vi.fn();
    instalarCenarioDaRevisao();
    renderizarRevisao(aoAtualizarContagem);

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    const item = screen.getByText('Ana Atleta').closest('li') as HTMLElement;
    await usuario.click(
      within(item).getByRole('button', { name: /confirmar pix/i }),
    );

    expect(await screen.findByText('PIX confirmado')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Ana Atleta')).toBeNull(),
    );
    expect(aoAtualizarContagem).toHaveBeenCalledTimes(1);
  });

  it('recusar com sucesso avisa a atualização da contagem uma vez', async () => {
    const usuario = userEvent.setup();
    const aoAtualizarContagem = vi.fn();
    instalarCenarioDaRevisao();
    renderizarRevisao(aoAtualizarContagem);

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    const item = screen.getByText('Ana Atleta').closest('li') as HTMLElement;
    await usuario.click(
      within(item).getByRole('button', { name: /^recusar$/i }),
    );

    expect(await screen.findByText('Comprovante recusado')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText('Ana Atleta')).toBeNull(),
    );
    expect(aoAtualizarContagem).toHaveBeenCalledTimes(1);
  });

  it('409 que recarrega a fila avisa a contagem, sem inventar sucesso', async () => {
    const usuario = userEvent.setup();
    const aoAtualizarContagem = vi.fn();
    instalarCenarioDaRevisao({ comportamentoDaDecisao: 'conflito' });
    renderizarRevisao(aoAtualizarContagem);

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    const item = screen.getByText('Ana Atleta').closest('li') as HTMLElement;
    await usuario.click(
      within(item).getByRole('button', { name: /confirmar pix/i }),
    );

    expect(
      await screen.findByText(
        'Este comprovante já foi decidido. A fila foi atualizada.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('PIX confirmado')).toBeNull();
    await waitFor(() => expect(aoAtualizarContagem).toHaveBeenCalledTimes(1));
    // A fila relida é a do servidor: Ana sai, Bruno fica.
    expect(await screen.findByText('Bruno Atleta')).toBeInTheDocument();
    expect(screen.queryByText('Ana Atleta')).toBeNull();
  });

  it('decisão concluída depois da troca de categoria ainda avisa a contagem global', async () => {
    const usuario = userEvent.setup();
    const aoAtualizarContagem = vi.fn();
    const cenario = instalarCenarioDaRevisao({ decisaoAdiada: true });
    const { rerender } = render(
      <ToastProvider>
        <RevisaoDeComprovantes
          categoria="masc_comp"
          aoAtualizarContagem={aoAtualizarContagem}
        />
      </ToastProvider>,
    );

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    const item = screen.getByText('Ana Atleta').closest('li') as HTMLElement;
    await usuario.click(
      within(item).getByRole('button', { name: /confirmar pix/i }),
    );
    await waitFor(() => expect(cenario.decisoes).toHaveLength(1));

    rerender(
      <ToastProvider>
        <RevisaoDeComprovantes
          categoria="fem_base"
          aoAtualizarContagem={aoAtualizarContagem}
        />
      </ToastProvider>,
    );
    expect(
      await screen.findByText(/nenhum comprovante em análise/i),
    ).toBeInTheDocument();

    const resolver = cenario.resolverDecisao;
    if (resolver === null) {
      throw new Error('a decisão ainda não chegou ao servidor simulado');
    }
    await act(async () => {
      resolver(
        respostaJson({
          id: 'envio-ana',
          cobranca_id: 'cobranca-envio-ana',
          categoria: 'masc_comp',
          estado: 'paid',
          resultado: 'confirmed',
          revisado_por: 'admin-a',
          revisado_em: '2026-12-02T12:00:00.000Z',
        }),
      );
    });

    await waitFor(() => expect(aoAtualizarContagem).toHaveBeenCalledTimes(1));
  });
});
