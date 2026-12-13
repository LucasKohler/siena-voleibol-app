import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaDoFinanceiro } from '../components/financeiro/pagina-do-financeiro';
import { PaginaDaNovaCobranca } from '../components/financeiro/pagina-da-nova-cobranca';
import { ToastProvider } from '../components/ui/toast';

// Regressões focais de R1 em B06/B07 (change financeiro-pix):
//
// B06 — a página relê GET /api/admin/painel quando a revisão avisa por
// aoAtualizarContagem (depois de confirmar/recusar e num conflito que
// recarrega a fila), sem desmontar a fila nem apagar estado durante a
// releitura e sem deixar uma resposta antiga sobrescrever a mais nova.
// A prop é do worker de comprovantes, então nestes testes a fila é um
// stub mínimo que só reproduz o contrato da prop — o comportamento
// interno da fila real segue coberto em financeiro-admin-b06.test.tsx.
// A configuração do PIX e o atalho "Nova cobrança" só são montados com
// o painel autorizado.
//
// B07 — o feedback (erros de campo, erro da API) morre na troca de
// categoria, inclusive ao voltar à anterior; a conclusão ou o erro de
// um POST iniciado em outra categoria é ignorado (sem sucesso, toast
// ou navegação na nova), e a guarda de envio não é liberada pela troca
// — ir e voltar durante o POST não duplica o submit. Payload e
// navegação do caminho feliz ficam intactos.

const CODIGO_PIX =
  '00020126390014BR.GOV.BCB.PIX0117pix@siena.invalid5204000053039865802BR5913FULANO DE TAL6009SAO PAULO62070503***63040F3D';

const DESTINATARIOS: Record<string, Array<{ id: string; nome: string }>> = {
  masc_comp: [
    { id: 'atleta-ana', nome: 'Ana Atleta' },
    { id: 'atleta-bruno', nome: 'Bruno Atleta' },
  ],
  fem_base: [
    { id: 'atleta-elisa', nome: 'Elisa Atleta' },
    { id: 'atleta-fabia', nome: 'Fabia Atleta' },
  ],
};

type CorpoDaCriacao = {
  categoria: string;
  titulo: string;
  valor_centavos: number;
  vencimento: string;
  atleta_ids?: string[];
};

const cenario = vi.hoisted(() => ({
  substituidoPara: undefined as string | undefined,
  empurradoPara: undefined as string | undefined,
  chamadasPainel: [] as string[],
  chamadasPix: [] as string[],
  criacoes: [] as CorpoDaCriacao[],
  contagemMasc: 2,
  painelStatus: 200,
  manualPainel: false,
  deferredsDoPainel: [] as Array<() => void>,
  comportamentoCriacao: 'sucesso' as
    | 'sucesso'
    | '403'
    | 'atrasar-sucesso'
    | 'atrasar-403',
  resolverCriacao: null as null | (() => void),
}));

// Stub da fila só para o contrato da prop: mantém estado próprio (uma
// nota digitada) que só sobrevive se a página não a remontar durante a
// releitura, tira o item ao confirmar e avisa a página nas duas vias
// (decisão e conflito que recarrega a fila) por aoAtualizarContagem.
vi.mock('../components/financeiro/revisao-de-comprovantes', async () => {
  const { useState } = await import('react');
  type PropsDoStub = {
    categoria: string;
    aoAtualizarContagem?: () => void;
  };
  function RevisaoDeComprovantes({
    categoria,
    aoAtualizarContagem,
  }: PropsDoStub) {
    const [nota, setNota] = useState('');
    const [decididos, setDecididos] = useState<string[]>([]);
    const itens =
      categoria === 'masc_comp' ? ['Ana Atleta', 'Bruno Atleta'] : [];
    return (
      <section aria-label="Fila (contrato)">
        <input
          aria-label="Nota na fila"
          value={nota}
          onChange={(evento) => setNota(evento.target.value)}
        />
        <ul>
          {itens
            .filter((nome) => !decididos.includes(nome))
            .map((nome) => (
              <li key={nome}>
                <span>{nome}</span>
                <button
                  type="button"
                  onClick={() => {
                    setDecididos((atual) => [...atual, nome]);
                    aoAtualizarContagem?.();
                  }}
                >
                  Confirmar PIX {nome}
                </button>
              </li>
            ))}
        </ul>
        <button type="button" onClick={() => aoAtualizarContagem?.()}>
          Recarregar após conflito
        </button>
      </section>
    );
  }
  return { RevisaoDeComprovantes };
});

vi.mock('next/navigation', () => {
  const roteador = {
    push: (destino: string) => {
      cenario.empurradoPara = destino;
    },
    replace: (destino: string) => {
      cenario.substituidoPara = destino;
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

function painelComPendencias(pendentesMasc: number) {
  return {
    categories: [
      {
        category_id: 'masc_comp',
        name: 'Masculino Competição',
        active_athletes: 6,
        pending_registrations: 0,
        pending_receipts: pendentesMasc,
        pending_total: pendentesMasc,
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
    ],
  };
}

function montarCenario() {
  window.localStorage.clear();
  cenario.substituidoPara = undefined;
  cenario.empurradoPara = undefined;
  cenario.chamadasPainel.length = 0;
  cenario.chamadasPix.length = 0;
  cenario.criacoes.length = 0;
  cenario.contagemMasc = 2;
  cenario.painelStatus = 200;
  cenario.manualPainel = false;
  cenario.deferredsDoPainel.length = 0;
  cenario.comportamentoCriacao = 'sucesso';
  cenario.resolverCriacao = null;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (url.pathname === '/api/admin/painel' && metodo === 'GET') {
        cenario.chamadasPainel.push(url.pathname);
        if (cenario.painelStatus !== 200) {
          return resposta(
            { error: { code: 'x', message: 'painel indisponível' } },
            cenario.painelStatus,
          );
        }
        const pendentes = cenario.contagemMasc;
        if (cenario.manualPainel) {
          await new Promise<void>((resolver) => {
            cenario.deferredsDoPainel.push(resolver);
          });
        }
        return resposta(painelComPendencias(pendentes));
      }

      if (url.pathname === '/api/admin/financeiro/pix' && metodo === 'GET') {
        cenario.chamadasPix.push(url.pathname);
        return resposta({
          codigo_pix: CODIGO_PIX,
          atualizado_por: 'admin-global',
          atualizado_em: '2026-11-30T12:00:00.000Z',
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
        if (cenario.comportamentoCriacao.startsWith('atrasar')) {
          await new Promise<void>((resolver) => {
            cenario.resolverCriacao = resolver;
          });
        }
        if (
          cenario.comportamentoCriacao === '403' ||
          cenario.comportamentoCriacao === 'atrasar-403'
        ) {
          return resposta(
            { error: { code: 'forbidden', message: 'operação não permitida' } },
            403,
          );
        }
        const destinatarios =
          corpo.atleta_ids ??
          (DESTINATARIOS[corpo.categoria] ?? []).map((a) => a.id);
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

      throw new Error(`chamada inesperada em R1: ${metodo} ${url.pathname}`);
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

function badgeDoMasc() {
  return within(
    screen.getByRole('button', { name: 'Masculino Competição' }),
  );
}

async function abrirFormulario() {
  const titulo = await screen.findByLabelText('Título da cobrança');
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
) {
  await usuario.type(campos.titulo, 'Mensalidade de dezembro');
  await usuario.type(campos.valor, 'R$ 90,00');
  fireEvent.change(campos.vencimento, { target: { value: '2026-12-20' } });
}

beforeEach(montarCenario);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('B06 R1 · revalidação das contagens do seletor', () => {
  it('confirmar relê o painel sem desmontar a fila nem apagar o PIX durante a releitura', async () => {
    const usuario = userEvent.setup();
    renderizarB06();

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    expect(badgeDoMasc().getByLabelText('2 pendências')).toBeInTheDocument();

    // Estado que não pode morrer na releitura: a nota digitada na fila
    // e a edição ainda não salva do código PIX.
    await usuario.type(screen.getByLabelText('Nota na fila'), 'nota importante');
    const campoDoPix = await screen.findByLabelText('PIX copia e cola');
    await usuario.clear(campoDoPix);
    await usuario.type(campoDoPix, 'PIX editado sem salvar');

    cenario.manualPainel = true;
    cenario.contagemMasc = 1;
    const itemDaAna = screen.getByText('Ana Atleta').closest('li');
    await usuario.click(
      within(itemDaAna as HTMLElement).getByRole('button', {
        name: /confirmar pix/i,
      }),
    );

    // A releitura está em curso (painel atrasado) e a tela continua
    // inteira: fila com o restante, nota, PIX editado e atalho montados.
    await waitFor(() =>
      expect(cenario.chamadasPainel.length).toBeGreaterThanOrEqual(2),
    );
    expect(screen.getByText('Bruno Atleta')).toBeInTheDocument();
    expect(screen.getByLabelText('Nota na fila')).toHaveValue('nota importante');
    expect(screen.getByLabelText('PIX copia e cola')).toHaveValue(
      'PIX editado sem salvar',
    );
    expect(
      screen.queryByText('Carregando as categorias…'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /nova cobrança/i }),
    ).toBeInTheDocument();

    cenario.deferredsDoPainel[0]?.();
    expect(
      await badgeDoMasc().findByLabelText('1 pendência'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nota na fila')).toHaveValue('nota importante');
    expect(screen.getByLabelText('PIX copia e cola')).toHaveValue(
      'PIX editado sem salvar',
    );
    expect(screen.getByText('Bruno Atleta')).toBeInTheDocument();
  });

  it('conflito que recarrega a fila também revalida as contagens', async () => {
    const usuario = userEvent.setup();
    renderizarB06();

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    expect(badgeDoMasc().getByLabelText('2 pendências')).toBeInTheDocument();
    await usuario.type(screen.getByLabelText('Nota na fila'), 'antes do conflito');

    cenario.contagemMasc = 1;
    await usuario.click(
      screen.getByRole('button', { name: /recarregar após conflito/i }),
    );

    expect(
      await badgeDoMasc().findByLabelText('1 pendência'),
    ).toBeInTheDocument();
    expect(cenario.chamadasPainel.length).toBeGreaterThanOrEqual(2);
    // A fila não foi remontada pela releitura.
    expect(screen.getByLabelText('Nota na fila')).toHaveValue('antes do conflito');
    expect(screen.getByText('Ana Atleta')).toBeInTheDocument();
  });

  it('resposta antiga de releitura não sobrescreve a mais nova', async () => {
    const usuario = userEvent.setup();
    cenario.contagemMasc = 4;
    renderizarB06();

    expect(await screen.findByText('Ana Atleta')).toBeInTheDocument();
    expect(badgeDoMasc().getByLabelText('4 pendências')).toBeInTheDocument();

    cenario.manualPainel = true;
    cenario.contagemMasc = 3;
    const itemDaAna = screen.getByText('Ana Atleta').closest('li');
    await usuario.click(
      within(itemDaAna as HTMLElement).getByRole('button', {
        name: /confirmar pix/i,
      }),
    );
    await waitFor(() => expect(cenario.deferredsDoPainel.length).toBe(1));

    cenario.contagemMasc = 2;
    await usuario.click(
      screen.getByRole('button', { name: /recarregar após conflito/i }),
    );
    await waitFor(() => expect(cenario.deferredsDoPainel.length).toBe(2));

    // A mais nova chega primeiro e vale; a antiga, depois, é ignorada.
    await act(async () => {
      cenario.deferredsDoPainel[1]?.();
    });
    expect(
      await badgeDoMasc().findByLabelText('2 pendências'),
    ).toBeInTheDocument();

    await act(async () => {
      cenario.deferredsDoPainel[0]?.();
    });
    expect(badgeDoMasc().getByLabelText('2 pendências')).toBeInTheDocument();
    expect(
      badgeDoMasc().queryByLabelText('3 pendências'),
    ).not.toBeInTheDocument();
  });

  it('painel restrito não monta o PIX nem o atalho de nova cobrança', async () => {
    cenario.painelStatus = 403;
    renderizarB06();

    expect(
      await screen.findByText('Acesso restrito à administração'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('PIX copia e cola')).toBeNull();
    expect(
      screen.queryByRole('link', { name: /nova cobrança/i }),
    ).toBeNull();
    expect(screen.queryByText('Ana Atleta')).toBeNull();
    expect(cenario.chamadasPix).toHaveLength(0);
  });

  it('painel em erro não monta o PIX nem o atalho de nova cobrança', async () => {
    cenario.painelStatus = 500;
    renderizarB06();

    expect(
      await screen.findByText('Não foi possível carregar as categorias'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('PIX copia e cola')).toBeNull();
    expect(
      screen.queryByRole('link', { name: /nova cobrança/i }),
    ).toBeNull();
    expect(cenario.chamadasPix).toHaveLength(0);
  });
});

describe('B07 R1 · feedback e envio presos à categoria', () => {
  it('erro da API da categoria anterior some na troca e não ressuscita ao voltar', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    cenario.comportamentoCriacao = '403';
    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );
    expect(
      await screen.findByText(
        'Você não tem permissão para publicar cobranças nesta categoria.',
      ),
    ).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));
    expect(
      screen.queryByText(
        'Você não tem permissão para publicar cobranças nesta categoria.',
      ),
    ).toBeNull();
    // O preenchimento compartilhado entre recortes continua.
    expect(campos.titulo).toHaveValue('Mensalidade de dezembro');

    await usuario.click(
      screen.getByRole('button', { name: 'Masculino Competição' }),
    );
    expect(
      screen.queryByText(
        'Você não tem permissão para publicar cobranças nesta categoria.',
      ),
    ).toBeNull();
  });

  it('erros de campo da categoria anterior somem na troca e não ressuscitam ao voltar', async () => {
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

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));
    expect(screen.queryByText('Informe o título da cobrança.')).toBeNull();
    expect(
      screen.queryByText('Informe um valor maior que zero, como R$ 90,00.'),
    ).toBeNull();

    await usuario.click(
      screen.getByRole('button', { name: 'Masculino Competição' }),
    );
    expect(screen.queryByText('Informe o título da cobrança.')).toBeNull();
    expect(cenario.criacoes).toHaveLength(0);
  });

  it('sucesso de POST atrasado iniciado em outra categoria é ignorado: sem toast, feedback ou navegação', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    cenario.comportamentoCriacao = 'atrasar-sucesso';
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

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));
    // Enquanto o POST da categoria anterior não termina, o formulário
    // da nova segue travado: nada de segundo envio concorrente.
    expect(
      screen.getByRole('button', { name: 'Lançar para 2 atletas' }),
    ).toBeDisabled();

    cenario.resolverCriacao?.();
    const enviarNaNova = await screen.findByRole('button', {
      name: 'Lançar para 2 atletas',
    });
    await waitFor(() => expect(enviarNaNova).not.toBeDisabled());

    expect(cenario.empurradoPara).toBeUndefined();
    expect(screen.queryAllByText(/publicadas para/)).toHaveLength(0);
    expect(campos.titulo).toHaveValue('Mensalidade de dezembro');

    // O envio na nova categoria funciona normalmente e só ele navega.
    cenario.comportamentoCriacao = 'sucesso';
    await usuario.click(enviarNaNova);
    await waitFor(() => expect(cenario.criacoes).toHaveLength(2));
    expect(cenario.criacoes[1]).toEqual({
      categoria: 'fem_base',
      titulo: 'Mensalidade de dezembro',
      valor_centavos: 9000,
      vencimento: '2026-12-20',
    });
    await waitFor(() =>
      expect(cenario.empurradoPara).toBe('/admin/financeiro'),
    );
  });

  it('erro de POST atrasado iniciado em outra categoria é ignorado na nova', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    cenario.comportamentoCriacao = 'atrasar-403';
    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );
    await waitFor(() => expect(cenario.criacoes).toHaveLength(1));

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));
    cenario.resolverCriacao?.();

    const enviarNaNova = await screen.findByRole('button', {
      name: 'Lançar para 2 atletas',
    });
    await waitFor(() => expect(enviarNaNova).not.toBeDisabled());

    expect(
      screen.queryByText(
        'Você não tem permissão para publicar cobranças nesta categoria.',
      ),
    ).toBeNull();
    expect(cenario.empurradoPara).toBeUndefined();

    cenario.comportamentoCriacao = 'sucesso';
    await usuario.click(enviarNaNova);
    await waitFor(() => expect(cenario.criacoes).toHaveLength(2));
    expect(cenario.criacoes[1]?.categoria).toBe('fem_base');
  });

  it('ir e voltar de categoria durante o POST não duplica o envio', async () => {
    const usuario = userEvent.setup();
    renderizarB07();
    const campos = await abrirFormulario();
    await preencherValido(usuario, campos);

    cenario.comportamentoCriacao = 'atrasar-sucesso';
    await usuario.click(
      screen.getByRole('button', { name: 'Lançar para 6 atletas' }),
    );
    await waitFor(() => expect(cenario.criacoes).toHaveLength(1));

    await usuario.click(screen.getByRole('button', { name: 'Feminino Base' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Masculino Competição' }),
    );

    const enviar = screen.getByRole('button', {
      name: 'Lançar para 6 atletas',
    });
    expect(enviar).toBeDisabled();
    fireEvent.click(enviar);
    fireEvent.submit(enviar.closest('form') as HTMLElement);
    expect(cenario.criacoes).toHaveLength(1);

    cenario.resolverCriacao?.();
    await waitFor(() => expect(enviar).not.toBeDisabled());
    expect(cenario.criacoes).toHaveLength(1);
  });
});
