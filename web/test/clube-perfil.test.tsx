import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaDoMembroDoClube from '../app/(atleta)/clube/membros/[tipo]/[id]/page';
import { FichaDoMembro } from '../components/clube/ficha-do-membro';
import { BottomSheet } from '../components/ui/bottom-sheet';

// Testes de A19 (spec diretorio-do-clube → "Ficha do membro com campos
// limitados" e "Contato por WhatsApp em A19"; design D3 e
// screens/a19-o-clube-perfil/OClubePerfil.html):
//
//   - a ficha de atleta lê GET /api/atleta/clube/membros/atleta/{id} e mostra
//     nome, categoria, posições, camisa quando preenchida e aniversário em
//     dia/mês, sem ano, idade, e-mail, telefone ou indicadores de presença e
//     histórico;
//   - o botão "Mandar mensagem no WhatsApp" só existe com contato e aponta para
//     o destino interno /whatsapp, que revalida tudo; a página não consulta
//     esse destino sozinha nem carrega o telefone;
//   - a ficha de comissão mostra nome, categoria e função, sem campos de
//     atleta nem contato;
//   - as duas fichas oferecem retorno a /clube; membro fora do recorte mostra o
//     estado de não encontrado sem dados;
//   - sessão recusada volta ao login.
//
// As respostas abaixo são sintéticas; a API não é chamada de verdade.

type FichaDoAtleta = {
  id: string;
  name: string;
  category: { id: string; name: string };
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
  birth_day: number;
  birth_month: number;
  has_whatsapp_contact: boolean;
};

type FichaDaComissao = {
  id: string;
  name: string;
  category: { id: string; name: string };
  function_label: string;
};

type Chamada = { url: string; init?: RequestInit };

const ID_DO_ATLETA = '55555555-5555-4555-8555-555555555555';
const ID_DA_COMISSAO = '66666666-6666-4666-8666-666666666666';

const CATEGORIA = {
  id: 'masc_comp',
  name: 'Masculino Competição',
};

const FICHA_DO_ATLETA: FichaDoAtleta = {
  id: ID_DO_ATLETA,
  name: 'Bruno Reis',
  category: CATEGORIA,
  primary_position: 'Ponteiro',
  secondary_position: 'Central',
  jersey_number: 10,
  birth_day: 27,
  birth_month: 11,
  has_whatsapp_contact: true,
};

const FICHA_DA_COMISSAO: FichaDaComissao = {
  id: ID_DA_COMISSAO,
  name: 'Jhon Santos',
  category: CATEGORIA,
  function_label: 'Técnico',
};

const cenario = vi.hoisted(() => ({
  substituidoPor: undefined as string | undefined,
  status: 200,
  ficha: { member: undefined } as { member?: unknown },
  chamadas: [] as Chamada[],
  bloqueio: undefined as Promise<void> | undefined,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: (destino: string) => {
      cenario.substituidoPor = destino;
    },
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/clube',
}));

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, 'http://localhost:3000');
}

beforeEach(() => {
  cenario.substituidoPor = undefined;
  cenario.status = 200;
  cenario.ficha = { member: FICHA_DO_ATLETA };
  cenario.chamadas.length = 0;
  cenario.bloqueio = undefined;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const url = urlDaChamada({ url: String(entrada) });
      const metodo = (init?.method ?? 'GET').toUpperCase();

      if (
        url.pathname.startsWith('/api/atleta/clube/membros/') &&
        !url.pathname.endsWith('/whatsapp') &&
        metodo === 'GET'
      ) {
        if (cenario.bloqueio !== undefined) {
          await cenario.bloqueio;
        }
        return new Response(
          cenario.status === 200 ? JSON.stringify(cenario.ficha) : null,
          {
            status: cenario.status,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }

      throw new Error(
        `chamada inesperada em A19: ${metodo} ${url.pathname}`,
      );
    }),
  );
});

describe('A19 · O Clube — ficha do membro', () => {
  it('mostra frequência, convocações e ano de entrada quando disponíveis, sem idade nem ano de nascimento', async () => {
    cenario.ficha = {
      member: {
        ...FICHA_DO_ATLETA,
        frequencia_treinos_percentual: 91,
        total_convocacoes: 6,
        ano_entrada: 2019,
      },
    };

    render(<FichaDoMembro tipo="atleta" id={ID_DO_ATLETA} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bruno Reis' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Masculino Competição')).toBeInTheDocument();
    expect(screen.getByText('Ponteiro · Central')).toBeInTheDocument();
    expect(screen.getByText('Camisa')).toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(screen.getByText('Aniversário em 27/11')).toBeInTheDocument();
    expect(screen.getByText('91%')).toBeInTheDocument();
    expect(screen.getByText('Frequência')).toBeInTheDocument();
    expect(screen.getByText('6')).toBeInTheDocument();
    expect(screen.getByText('Convocações')).toBeInTheDocument();
    expect(screen.getByText('2019')).toBeInTheDocument();
    expect(screen.getByText(/No Siena desde/i)).toBeInTheDocument();

    expect(screen.queryByText(/idade/i)).toBeNull();
    expect(screen.queryByText(/nascimento/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/\b\d{2}\/\d{2}\/\d{4}\b/);
    expect(document.body.textContent).not.toMatch(/\b(198\d|199\d)\b/);
  });

  it('omite frequência e ano de entrada nulos e mantém convocações zeradas visíveis', async () => {
    cenario.ficha = {
      member: {
        ...FICHA_DO_ATLETA,
        frequencia_treinos_percentual: null,
        total_convocacoes: 0,
        ano_entrada: null,
      },
    };

    render(<FichaDoMembro tipo="atleta" id={ID_DO_ATLETA} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bruno Reis' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Frequência/i)).toBeNull();
    expect(screen.queryByText(/No Siena desde/i)).toBeNull();
    expect(screen.getByText('0')).toBeInTheDocument();
    expect(screen.getByText('Convocações')).toBeInTheDocument();
  });

  it('ficha da comissão mostra o ano de entrada quando disponível', async () => {
    cenario.ficha = {
      member: { ...FICHA_DA_COMISSAO, ano_entrada: 2021 },
    };

    render(<FichaDoMembro tipo="comissao" id={ID_DA_COMISSAO} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Jhon Santos' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Técnico')).toBeInTheDocument();
    expect(screen.getByText('2021')).toBeInTheDocument();
    expect(screen.getByText(/No Siena desde/i)).toBeInTheDocument();
    expect(screen.queryByText(/Frequência/i)).toBeNull();
    expect(screen.queryByText(/Convocações/i)).toBeNull();
  });

  it('rota direta /clube/membros/[tipo]/[id] continua apresentando a ficha', async () => {
    const pagina = await PaginaDoMembroDoClube({
      params: Promise.resolve({ tipo: 'atleta', id: ID_DO_ATLETA }),
    });

    render(pagina);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bruno Reis' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Masculino Competição')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Voltar ao diretório' }),
    ).toHaveAttribute('href', '/clube');
    expect(
      cenario.chamadas.some(
        (item) =>
          urlDaChamada(item).pathname ===
          `/api/atleta/clube/membros/atleta/${ID_DO_ATLETA}`,
      ),
    ).toBe(true);
  });

  it('mostra os campos do atleta e o contato condicional sem expor histórico', async () => {
    render(<FichaDoMembro tipo="atleta" id={ID_DO_ATLETA} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bruno Reis' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Masculino Competição')).toBeInTheDocument();
    expect(screen.getByText('Ponteiro · Central')).toBeInTheDocument();
    expect(screen.getByText('Camisa')).toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(
      screen.getByText('Aniversário em 27/11'),
    ).toBeInTheDocument();

    const whatsapp = screen.getByRole('link', {
      name: /Mandar mensagem no WhatsApp/,
    });
    expect(whatsapp).toHaveAttribute(
      'href',
      `/api/atleta/clube/membros/atleta/${ID_DO_ATLETA}/whatsapp`,
    );

    // As duas saídas (topo e rodapé) voltam ao diretório.
    const retornos = screen.getAllByRole('link', { name: /Voltar/ });
    expect(retornos.length).toBeGreaterThanOrEqual(2);
    for (const retorno of retornos) {
      expect(retorno).toHaveAttribute('href', '/clube');
    }

    // Presença, histórico e ano de nascimento ficam ocultos até seus módulos.
    expect(screen.queryByText(/frequência/i)).toBeNull();
    expect(screen.queryByText(/convocações/i)).toBeNull();
    expect(screen.queryByText(/no siena desde/i)).toBeNull();
    expect(screen.queryByText(/histórico/i)).toBeNull();
    expect(screen.queryByText(/presença/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/\b(19|20)\d{2}\b/);

    // O telefone não entra na ficha nem na URL interna.
    expect(document.body.textContent).not.toMatch(/\+?\d{10,}/);
    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).pathname.includes(ID_DO_ATLETA),
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A19 não consultou a ficha do atleta');
    }
    expect(urlDaChamada(chamada).pathname).toBe(
      `/api/atleta/clube/membros/atleta/${ID_DO_ATLETA}`,
    );
    expect(chamada.init?.cache).toBe('no-store');

    // A conversa só abre pelo link: o carregamento não consulta o destino de
    // WhatsApp.
    expect(
      cenario.chamadas.some((item) =>
        urlDaChamada(item).pathname.endsWith('/whatsapp'),
      ),
    ).toBe(false);
  });

  it('sem contato não oferece WhatsApp e omite a camisa não preenchida', async () => {
    cenario.ficha = {
      member: {
        ...FICHA_DO_ATLETA,
        secondary_position: null,
        jersey_number: null,
        has_whatsapp_contact: false,
      },
    };

    render(<FichaDoMembro tipo="atleta" id={ID_DO_ATLETA} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Bruno Reis' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Ponteiro')).toBeInTheDocument();
    expect(
      screen.getByText('Aniversário em 27/11'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Mandar mensagem no WhatsApp/ }),
    ).toBeNull();
    expect(screen.queryByText('Camisa')).toBeNull();
    expect(screen.queryAllByRole('link', { name: /WhatsApp/ })).toHaveLength(0);
  });

  it('ficha da comissão mostra nome, categoria e função, sem campos de atleta', async () => {
    cenario.ficha = { member: FICHA_DA_COMISSAO };

    render(<FichaDoMembro tipo="comissao" id={ID_DA_COMISSAO} />);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Jhon Santos' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Masculino Competição')).toBeInTheDocument();
    expect(screen.getByText('Técnico')).toBeInTheDocument();
    expect(screen.queryByText(/WhatsApp/)).toBeNull();
    expect(screen.queryByText(/Aniversário/)).toBeNull();
    expect(screen.queryByText(/Posições/)).toBeNull();
    expect(screen.queryByText(/Camisa/)).toBeNull();

    const chamada = cenario.chamadas.find(
      (item) => urlDaChamada(item).pathname.includes(ID_DA_COMISSAO),
    );
    expect(chamada).toBeDefined();
    if (chamada === undefined) {
      throw new Error('A19 não consultou a ficha da comissão');
    }
    expect(urlDaChamada(chamada).pathname).toBe(
      `/api/atleta/clube/membros/comissao/${ID_DA_COMISSAO}`,
    );
  });

  it('membro fora do recorte mostra o mesmo estado de não encontrado', async () => {
    cenario.status = 404;

    render(<FichaDoMembro tipo="atleta" id={ID_DO_ATLETA} />);

    expect(
      await screen.findByText('Membro não encontrado'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Bruno Reis')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Voltar ao diretório' }),
    ).toHaveAttribute('href', '/clube');
  });

  it('na ficha em folha anuncia o membro indisponível e move o foco para o aviso', async () => {
    cenario.status = 404;

    render(
      <FichaDoMembro
        tipo="atleta"
        id={ID_DO_ATLETA}
        emFolha
        aoVoltar={() => {}}
      />,
    );

    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('Membro não encontrado');
    expect(aviso).toHaveTextContent(
      'Essa ficha não está disponível na sua categoria.',
    );
    await waitFor(() => {
      expect(aviso).toHaveFocus();
    });
  });

  it('na ficha em folha anuncia falha de carregamento e move o foco para o aviso', async () => {
    cenario.status = 500;

    render(
      <FichaDoMembro
        tipo="atleta"
        id={ID_DO_ATLETA}
        emFolha
        aoVoltar={() => {}}
      />,
    );

    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('Não foi possível carregar a ficha');
    expect(aviso).toHaveTextContent('Tente novamente em instantes.');
    await waitFor(() => {
      expect(aviso).toHaveFocus();
    });
  });

  it('ao tentar novamente pelo teclado na folha mantém o foco dentro do diálogo no carregamento e no sucesso', async () => {
    cenario.status = 500;
    const usuario = userEvent.setup();

    render(
      <BottomSheet aberto titulo="Ficha do membro" aoFechar={() => {}}>
        <FichaDoMembro
          tipo="atleta"
          id={ID_DO_ATLETA}
          emFolha
          aoVoltar={() => {}}
        />
      </BottomSheet>,
    );

    const dialogo = screen.getByRole('dialog');
    const botao = await within(dialogo).findByRole('button', {
      name: 'Tentar novamente',
    });
    botao.focus();
    expect(botao).toHaveFocus();

    let liberar: () => void = () => {};
    cenario.status = 200;
    cenario.bloqueio = new Promise<void>((resolve) => {
      liberar = resolve;
    });

    await usuario.keyboard('{Enter}');

    const carregando = await within(dialogo).findByRole('status');
    expect(carregando).toHaveTextContent('Carregando a ficha…');
    await waitFor(() => {
      expect(carregando).toHaveFocus();
    });
    expect(dialogo.contains(document.activeElement)).toBe(true);

    liberar();
    const titulo = await within(dialogo).findByRole('heading', {
      level: 1,
      name: 'Bruno Reis',
    });
    await waitFor(() => {
      expect(titulo).toHaveFocus();
    });
    expect(dialogo.contains(document.activeElement)).toBe(true);
  });

  it('tipo inválido não vaza outra ficha e oferece o retorno', async () => {
    render(<FichaDoMembro tipo="diretor" id={ID_DO_ATLETA} />);

    expect(
      await screen.findByText('Membro não encontrado'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Bruno Reis')).toBeNull();
    expect(cenario.chamadas).toHaveLength(0);
  });

  it('sessão recusada volta ao login sem renderizar a ficha', async () => {
    cenario.status = 401;

    render(<FichaDoMembro tipo="atleta" id={ID_DO_ATLETA} />);

    await waitFor(() => {
      expect(cenario.substituidoPor).toBe('/login');
    });
    expect(screen.queryByText('Bruno Reis')).toBeNull();
  });
});
