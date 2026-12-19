import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement, ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaCadastroAcesso from '../app/cadastro/acesso/page';
import PaginaCadastroCategoria from '../app/cadastro/categoria/page';
import PaginaCadastroDados from '../app/cadastro/dados/page';
import PaginaEmAnalise from '../app/cadastro/em-analise/page';
import PaginaLogin from '../app/login/page';
import PaginaRecuperarSenha from '../app/recuperar-senha/page';
import { ToastProvider } from '../components/ui/toast';

// Testes de fidelidade e de área sensível das telas A01–A06 e A20 (spec
// onboarding-atleta e recuperação assistida em autenticacao), escritos antes
// da implementação visual da tarefa 2.1.
//
// A entrada cobre os cenários do spec (visitante, atletas autenticados,
// cadastro local e Google, etapa omitida/categoria inválida, identificador em
// uso, correção de categoria, edição concorrente, saída de A06, aprovação e
// opt-in de push) e as características visuais que não podem regredir:
// escudo e apresentação em A01, ações em bloco, rodapé legal em A02, segundo
// contato e política de senha em A03, data dd/mm/aaaa sem input nativo em A04,
// resumo/correção/saída em A05/A06 e recuperação assistida sem WhatsApp em A20.
//
// A API, a sessão e o navegador são sintéticos; nenhuma chamada externa é
// feita de verdade.

const CATEGORIAS = {
  categories: [
    {
      id: 'masc_comp',
      name: 'Masculino Competição',
      gender: 'male',
      level: 'competition',
      sort_order: 1,
    },
    {
      id: 'masc_base',
      name: 'Masculino Base',
      gender: 'male',
      level: 'base',
      sort_order: 2,
    },
    {
      id: 'fem_comp',
      name: 'Feminino Competição',
      gender: 'female',
      level: 'competition',
      sort_order: 3,
    },
    {
      id: 'fem_base',
      name: 'Feminino Base',
      gender: 'female',
      level: 'base',
      sort_order: 4,
    },
  ],
};

type Resumo = {
  user_id: string;
  name: string;
  status: string;
  category_id: string;
  category_name: string;
  revision: number;
};

const RESUMO_PENDENTE: Resumo = {
  user_id: '11111111-1111-1111-1111-111111111111',
  name: 'Atleta Em Análise Sintético',
  status: 'pending_approval',
  category_id: 'masc_comp',
  category_name: 'Masculino Competição',
  revision: 3,
};

const cenario = vi.hoisted(() => ({
  empurrar: vi.fn(),
  substituir: vi.fn(),
  atualizar: vi.fn(),
  busca: '',
  cookies: {} as Record<string, string>,
  destino: undefined as string | undefined,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: cenario.empurrar,
    replace: cenario.substituir,
    refresh: cenario.atualizar,
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(cenario.busca),
  redirect: (destino: string) => {
    cenario.destino = destino;
    throw new Error(`REDIRECIONAR:${destino}`);
  },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (nome: string) =>
      cenario.cookies[nome] === undefined
        ? undefined
        : { name: nome, value: cenario.cookies[nome] },
    has: (nome: string) => cenario.cookies[nome] !== undefined,
    getAll: () =>
      Object.entries(cenario.cookies).map(([name, value]) => ({
        name,
        value,
      })),
    toString: () =>
      Object.entries(cenario.cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join('; '),
  }),
}));

type Chamada = {
  url: URL;
  metodo: string;
  init?: RequestInit;
};

const chamadas: Chamada[] = [];

function stubFetch(
  responder: (chamada: Chamada) => Response | Promise<Response>,
): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(entrada), 'http://localhost:3000');
      const chamada: Chamada = {
        url,
        metodo: (init?.method ?? 'GET').toUpperCase(),
        init,
      };
      chamadas.push(chamada);
      return responder(chamada);
    }),
  );
}

function respostaJson(corpo: unknown, status = 200): Response {
  return new Response(corpo === undefined ? null : JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function esperarBloco(elemento: HTMLElement): void {
  expect(elemento).toHaveClass('w-full');
  expect(elemento).not.toHaveClass('rounded-full');
}

function preencherDataDeNascimento(
  campo: HTMLElement,
  iso = '1998-03-14',
  br = '14/03/1998',
): void {
  const valor = campo.getAttribute('type') === 'date' ? iso : br;
  fireEvent.change(campo, { target: { value: valor } });
}

let PaginaInicial: () => ReactNode | Promise<ReactNode>;
const apiUrlOriginal = process.env.API_URL;

beforeAll(async () => {
  process.env.API_URL = 'http://api.interno.invalid:8080';
  vi.resetModules();
  PaginaInicial = (await import('../app/page')).default;
});

afterAll(() => {
  if (apiUrlOriginal === undefined) {
    delete process.env.API_URL;
  } else {
    process.env.API_URL = apiUrlOriginal;
  }
});

let descritorDoServiceWorker: PropertyDescriptor | undefined;
let alterouServiceWorker = false;

beforeEach(() => {
  cenario.empurrar.mockReset();
  cenario.substituir.mockReset();
  cenario.atualizar.mockReset();
  cenario.busca = '';
  cenario.cookies = {};
  cenario.destino = undefined;
  chamadas.length = 0;
  window.history.replaceState(null, '', '/login');
  window.localStorage.clear();
  stubFetch(() => {
    throw new Error('a API não deveria ser chamada neste cenário');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (alterouServiceWorker) {
    if (descritorDoServiceWorker === undefined) {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    } else {
      Object.defineProperty(
        navigator,
        'serviceWorker',
        descritorDoServiceWorker,
      );
    }
    alterouServiceWorker = false;
  }
});

function renderA20() {
  return render(
    <ToastProvider>
      <PaginaRecuperarSenha />
    </ToastProvider>,
  );
}

describe('A01 · Boas-vindas', () => {
  it('visitante vê o escudo oficial, a apresentação e as três ações em bloco', async () => {
    render((await PaginaInicial()) as ReactElement);

    expect(
      screen.getByRole('img', { name: /escudo.*A\.\s*E\.\s*Siena/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/A\.\s*E\.\s*Siena/i).length).toBeGreaterThan(
      0,
    );
    expect(
      screen.getByRole('heading', { name: /seu time inteiro na palma da mão/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/treinos, convocações, agenda e cobranças/i),
    ).toBeInTheDocument();

    const entrar = screen.getByRole('link', { name: 'Entrar' });
    expect(entrar).toHaveAttribute('href', '/login');
    esperarBloco(entrar);

    const criarConta = screen.getByRole('link', { name: 'Criar conta' });
    expect(criarConta).toHaveAttribute('href', '/cadastro/acesso');
    esperarBloco(criarConta);

    const google = screen.getByRole('button', {
      name: 'Continuar com Google',
    });
    esperarBloco(google);
    expect(google.querySelector('svg')).not.toBeNull();
  });

  it.each([
    { status: 'pending_approval', destino: '/cadastro/em-analise' },
    { status: 'active', destino: '/inicio' },
  ])(
    'atleta autenticado com status $status é encaminhado para $destino',
    async ({ status, destino }) => {
      cenario.cookies = { siena_sessao: 'token-sintetico' };
      stubFetch(({ url, metodo }) => {
        if (url.pathname === '/api/auth/session' && metodo === 'GET') {
          return respostaJson({
            user_id: '22222222-2222-2222-2222-222222222222',
            role: 'athlete',
            status,
          });
        }
        throw new Error(`chamada inesperada em A01: ${metodo} ${url.pathname}`);
      });

      await expect(PaginaInicial()).rejects.toThrow(
        `REDIRECIONAR:${destino}`,
      );
      expect(cenario.destino).toBe(destino);
    },
  );
});

describe('A02 · Login', () => {
  it('aceita e-mail ou telefone, não tem Manter conectado e mostra rodapé legal', () => {
    render(<PaginaLogin />);

    expect(
      screen.getByRole('heading', { name: 'Entrar no Siena' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail ou telefone')).toBeVisible();
    expect(screen.getByLabelText('Senha')).toBeVisible();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(/manter conectado/i),
    ).not.toBeInTheDocument();

    const entrar = screen.getByRole('button', { name: 'Entrar' });
    esperarBloco(entrar);

    const recuperar = screen.getByRole('link', {
      name: 'Esqueci minha senha',
    });
    expect(recuperar).toHaveAttribute('href', '/recuperar-senha');

    const principal = screen.getByRole('main');
    expect(principal).toHaveTextContent(/Termos/i);
    expect(principal).toHaveTextContent(/Política de Privacidade/i);
  });

  it.each([
    {
      caso: 'e-mail de atleta ativo',
      identificador: 'atleta.ativo@siena.invalid',
      status: 'active',
      destino: '/inicio',
    },
    {
      caso: 'telefone de atleta pendente',
      identificador: '(51) 99812-4407',
      status: 'pending_approval',
      destino: '/cadastro/em-analise',
    },
  ])(
    'entra com $caso e segue para o destino da conta',
    async ({ identificador, status, destino }) => {
      stubFetch(({ url, metodo, init }) => {
        if (url.pathname === '/api/auth/login' && metodo === 'POST') {
          const corpo = JSON.parse(String(init?.body)) as {
            identifier: string;
            password: string;
          };
          expect(corpo.password).toBe('Siena@2026');
          if (identificador.includes('@')) {
            expect(corpo.identifier).toBe(identificador);
          } else {
            expect(corpo.identifier.replace(/\D/g, '')).toBe(
              identificador.replace(/\D/g, ''),
            );
          }
          return respostaJson({
            user_id: '33333333-3333-3333-3333-333333333333',
            role: 'athlete',
            status,
          });
        }
        throw new Error(`chamada inesperada em A02: ${metodo} ${url.pathname}`);
      });

      render(<PaginaLogin />);
      const usuario = userEvent.setup();
      await usuario.type(
        screen.getByLabelText('E-mail ou telefone'),
        identificador,
      );
      await usuario.type(screen.getByLabelText('Senha'), 'Siena@2026');
      await usuario.click(screen.getByRole('button', { name: 'Entrar' }));

      await waitFor(() =>
        expect(cenario.substituir).toHaveBeenCalledWith(destino),
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );
});

describe('A03 · Cadastro de acesso', () => {
  it('preserva segundo contato opcional, política de 9+ com símbolo e botão bloco', () => {
    render(<PaginaCadastroAcesso />);

    expect(
      screen.getByRole('heading', { name: 'Crie seu acesso' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail ou telefone')).toBeVisible();
    expect(
      screen.getByLabelText('Segundo contato (opcional)'),
    ).toBeVisible();
    expect(screen.getByLabelText('Criar senha')).toBeVisible();
    expect(screen.getByLabelText('Confirmar senha')).toBeVisible();

    expect(screen.getByText(/9 caracteres/i)).toBeVisible();
    expect(screen.getByText('Letra maiúscula')).toBeVisible();
    expect(screen.getByText('Um número')).toBeVisible();
    const simbolo = screen.getByText(/símbolo/i);
    expect(simbolo).toBeVisible();
    expect(simbolo).not.toHaveTextContent(/opcional/i);

    esperarBloco(screen.getByRole('button', { name: 'Continuar' }));
  });

  it('orienta a entrar quando o identificador já está registrado', async () => {
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/acesso' && metodo === 'POST') {
        return respostaJson(
          {
            error: {
              code: 'identifier_in_use',
              message: 'identificador já registrado',
            },
          },
          409,
        );
      }
      throw new Error(`chamada inesperada em A03: ${metodo} ${url.pathname}`);
    });

    render(<PaginaCadastroAcesso />);
    const usuario = userEvent.setup();
    await usuario.type(
      screen.getByLabelText('E-mail ou telefone'),
      'atleta.registrado@siena.invalid',
    );
    await usuario.type(screen.getByLabelText('Criar senha'), 'Siena@2026');
    await usuario.type(
      screen.getByLabelText('Confirmar senha'),
      'Siena@2026',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/já está registrado|já|em uso/i);
    expect(cenario.empurrar).not.toHaveBeenCalled();
    const entrar = screen.getByRole('link', { name: 'Entrar' });
    expect(entrar).toHaveAttribute('href', '/login');
  });
});

describe('A04 · Cadastro de dados', () => {
  it('mantém posições e camisa e prefere o nome do rascunho Google', async () => {
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        return respostaJson({
          stage: 'dados',
          email: 'atleta.google.cadastro@siena.invalid',
          name: 'Atleta Google Cadastro',
        });
      }
      throw new Error(`chamada inesperada em A04: ${metodo} ${url.pathname}`);
    });

    render(<PaginaCadastroDados />);

    const nome = await screen.findByLabelText('Nome completo');
    expect(nome).toHaveValue('Atleta Google Cadastro');
    expect(screen.queryByLabelText(/senha/i)).not.toBeInTheDocument();

    const posicaoPrincipal = screen.getByLabelText('Posição principal');
    expect(posicaoPrincipal.tagName).toBe('SELECT');
    for (const posicao of [
      'Levantador',
      'Ponteiro',
      'Oposto',
      'Central',
      'Líbero',
    ]) {
      expect(
        within(posicaoPrincipal).getByRole('option', { name: posicao }),
      ).toBeInTheDocument();
    }
    expect(
      screen.getByLabelText('Posição secundária (opcional)'),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Número da camisa (opcional)'),
    ).toBeInTheDocument();
  });

  it('usa campo de data dd/mm/aaaa sem input nativo e envia ISO YYYY-MM-DD', async () => {
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        return respostaJson({ stage: 'dados', name: 'Atleta Data' });
      }
      if (url.pathname === '/api/cadastro/dados' && metodo === 'POST') {
        return respostaJson({ stage: 'categoria' }, 200);
      }
      throw new Error(`chamada inesperada em A04: ${metodo} ${url.pathname}`);
    });

    render(<PaginaCadastroDados />);
    const usuario = userEvent.setup();
    await screen.findByLabelText('Nome completo');

    const campoData = screen.getByLabelText('Data de nascimento');
    expect(campoData.tagName).toBe('INPUT');
    expect(campoData).not.toHaveAttribute('type', 'date');

    fireEvent.change(campoData, { target: { value: '14/03/1998' } });
    expect(campoData).toHaveValue('14/03/1998');

    await usuario.selectOptions(
      screen.getByLabelText('Posição principal'),
      'Levantador',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

    await waitFor(() => {
      expect(
        chamadas.some(
          (chamada) =>
            chamada.url.pathname === '/api/cadastro/dados' &&
            chamada.metodo === 'POST',
        ),
      ).toBe(true);
    });
    const envio = chamadas.find(
      (chamada) =>
        chamada.url.pathname === '/api/cadastro/dados' &&
        chamada.metodo === 'POST',
    );
    const corpo = JSON.parse(String(envio?.init?.body)) as {
      birth_date: string;
    };
    expect(corpo.birth_date).toBe('1998-03-14');
    expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/categoria');
  });
});

describe('Cadastro A03–A06 · cenários do spec', () => {
  it('cadastro local completo chega a A06 com resumo pending_approval', async () => {
    let etapa = 'dados';
    let resumoAtual: Resumo = { ...RESUMO_PENDENTE };
    const categorias = CATEGORIAS;

    stubFetch(({ url, metodo, init }) => {
      if (url.pathname === '/api/cadastro/acesso' && metodo === 'POST') {
        const corpo = JSON.parse(String(init?.body)) as {
          identifier: string;
          secondary_identifier?: string;
          password: string;
        };
        expect(corpo.identifier).toBe('atleta.local@siena.invalid');
        expect(corpo.secondary_identifier).toBe('(51) 99812-4407');
        etapa = 'dados';
        return respostaJson({ stage: 'dados' });
      }
      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        return respostaJson({ stage: etapa });
      }
      if (url.pathname === '/api/cadastro/dados' && metodo === 'POST') {
        const corpo = JSON.parse(String(init?.body)) as {
          name: string;
          birth_date: string;
          primary_position: string;
          secondary_position?: string;
          jersey_number?: number;
        };
        expect(corpo).toMatchObject({
          name: 'Atleta Local',
          birth_date: '1998-03-14',
          primary_position: 'Ponteiro',
          secondary_position: 'Central',
          jersey_number: 9,
        });
        etapa = 'categoria';
        return respostaJson({ stage: 'categoria' });
      }
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return respostaJson(categorias);
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'POST') {
        const corpo = JSON.parse(String(init?.body)) as {
          category_id: string;
        };
        expect(corpo.category_id).toBe('fem_base');
        etapa = 'concluido';
        resumoAtual = {
          ...resumoAtual,
          name: 'Atleta Local',
          status: 'pending_approval',
          category_id: 'fem_base',
          category_name: 'Feminino Base',
        };
        return respostaJson(
          {
            stage: 'concluido',
            status: 'pending_approval',
            revision: 1,
          },
          201,
        );
      }
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return respostaJson(resumoAtual);
      }
      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return respostaJson({ available: false });
      }
      throw new Error(`chamada inesperada no cadastro: ${metodo} ${url.pathname}`);
    });

    const usuario = userEvent.setup();

    const acesso = render(<PaginaCadastroAcesso />);
    await usuario.type(
      screen.getByLabelText('E-mail ou telefone'),
      'atleta.local@siena.invalid',
    );
    await usuario.type(
      screen.getByLabelText('Segundo contato (opcional)'),
      '(51) 99812-4407',
    );
    await usuario.type(screen.getByLabelText('Criar senha'), 'Siena@2026');
    await usuario.type(
      screen.getByLabelText('Confirmar senha'),
      'Siena@2026',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() =>
      expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/dados'),
    );
    acesso.unmount();

    const dados = render(<PaginaCadastroDados />);
    const nome = await screen.findByLabelText('Nome completo');
    await usuario.clear(nome);
    await usuario.type(nome, 'Atleta Local');
    preencherDataDeNascimento(
      screen.getByLabelText('Data de nascimento'),
    );
    await usuario.selectOptions(
      screen.getByLabelText('Posição principal'),
      'Ponteiro',
    );
    await usuario.selectOptions(
      screen.getByLabelText('Posição secundária (opcional)'),
      'Central',
    );
    await usuario.type(
      screen.getByLabelText('Número da camisa (opcional)'),
      '9',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() =>
      expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/categoria'),
    );
    dados.unmount();

    const categoria = render(<PaginaCadastroCategoria />);
    await screen.findByRole('heading', {
      name: 'Qual é a sua categoria?',
    });
    await usuario.click(screen.getByRole('button', { name: 'Base' }));
    await usuario.click(screen.getByRole('button', { name: 'Feminino' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    );
    await waitFor(() =>
      expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/em-analise'),
    );
    expect(
      chamadas.filter(
        (chamada) =>
          chamada.url.pathname === '/api/cadastro/categoria' &&
          chamada.metodo === 'POST',
      ),
    ).toHaveLength(1);
    categoria.unmount();

    render(<PaginaEmAnalise />);
    expect(
      await screen.findByRole('heading', { name: /cadastro enviado/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Feminino Base')).toBeInTheDocument();
    expect(screen.getAllByText(/em análise/i).length).toBeGreaterThan(0);
  });

  it('cadastro Google completo chega a A06 sem pedir senha em A03', async () => {
    let etapa = 'dados';
    const resumoGoogle: Resumo = {
      ...RESUMO_PENDENTE,
      name: 'Atleta Google',
      category_id: 'masc_base',
      category_name: 'Masculino Base',
    };

    stubFetch(({ url, metodo, init }) => {
      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        return respostaJson({
          stage: etapa,
          email: 'atleta.google@siena.invalid',
          name: 'Atleta Google',
        });
      }
      if (url.pathname === '/api/cadastro/dados' && metodo === 'POST') {
        const corpo = JSON.parse(String(init?.body)) as { name: string };
        expect(corpo.name).toBe('Atleta Google');
        etapa = 'categoria';
        return respostaJson({ stage: 'categoria' });
      }
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return respostaJson(CATEGORIAS);
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'POST') {
        return respostaJson(
          {
            stage: 'concluido',
            status: 'pending_approval',
            revision: 1,
          },
          201,
        );
      }
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return respostaJson(resumoGoogle);
      }
      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return respostaJson({ available: false });
      }
      throw new Error(
        `chamada inesperada no cadastro Google: ${metodo} ${url.pathname}`,
      );
    });

    const usuario = userEvent.setup();

    const dados = render(<PaginaCadastroDados />);
    await screen.findByDisplayValue('Atleta Google');
    expect(screen.queryByLabelText(/senha/i)).not.toBeInTheDocument();
    preencherDataDeNascimento(
      screen.getByLabelText('Data de nascimento'),
    );
    await usuario.selectOptions(
      screen.getByLabelText('Posição principal'),
      'Central',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() =>
      expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/categoria'),
    );
    dados.unmount();

    const categoria = render(<PaginaCadastroCategoria />);
    await screen.findByRole('heading', {
      name: 'Qual é a sua categoria?',
    });
    await usuario.click(screen.getByRole('button', { name: 'Base' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    );
    await waitFor(() =>
      expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/em-analise'),
    );
    categoria.unmount();

    render(<PaginaEmAnalise />);
    expect(
      await screen.findByRole('heading', { name: /cadastro enviado/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Masculino Base')).toBeInTheDocument();
    expect(
      chamadas.some(
        (chamada) => chamada.url.pathname === '/api/cadastro/acesso',
      ),
    ).toBe(false);
  });

  it('A05 orienta a etapa omitida sem criar pendência', async () => {
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return respostaJson(CATEGORIAS);
      }
      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        return respostaJson({ stage: 'acesso' });
      }
      throw new Error(`chamada inesperada em A05: ${metodo} ${url.pathname}`);
    });

    render(<PaginaCadastroCategoria />);

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/conclua.*acesso|etapa de acesso/i);
    const voltar = screen.getByRole('link', { name: /voltar ao acesso/i });
    expect(voltar).toHaveAttribute('href', '/cadastro/acesso');
    expect(
      chamadas.some((chamada) => chamada.metodo === 'POST'),
    ).toBe(false);
    expect(cenario.empurrar).not.toHaveBeenCalledWith(
      '/cadastro/em-analise',
    );
  });

  it('A05 recusa categoria fora do catálogo sem avançar', async () => {
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return respostaJson(CATEGORIAS);
      }
      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        return respostaJson({ stage: 'categoria' });
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'POST') {
        return respostaJson(
          {
            error: {
              code: 'invalid_category',
              message: 'categoria fora do catálogo',
            },
          },
          422,
        );
      }
      throw new Error(`chamada inesperada em A05: ${metodo} ${url.pathname}`);
    });

    render(<PaginaCadastroCategoria />);
    const usuario = userEvent.setup();
    await screen.findByRole('heading', {
      name: 'Qual é a sua categoria?',
    });
    await usuario.click(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    );

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/catálogo|categoria/i);
    expect(cenario.empurrar).not.toHaveBeenCalledWith(
      '/cadastro/em-analise',
    );
    expect(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    ).toBeVisible();
  });

  it.each([
    { caso: 'primeira confirmação', status: 201 },
    { caso: 'reenvio da mesma confirmação', status: 200 },
  ])(
    'A05 envia a categoria válida em $caso e segue para A06',
    async ({ status }) => {
      stubFetch(({ url, metodo, init }) => {
        if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
          return respostaJson(CATEGORIAS);
        }
        if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
          return respostaJson({ stage: 'categoria' });
        }
        if (url.pathname === '/api/cadastro/categoria' && metodo === 'POST') {
          const corpo = JSON.parse(String(init?.body)) as {
            category_id: string;
          };
          expect(corpo.category_id).toBe('fem_base');
          return respostaJson(
            {
              stage: 'concluido',
              status: 'pending_approval',
              revision: 1,
            },
            status,
          );
        }
        throw new Error(`chamada inesperada em A05: ${metodo} ${url.pathname}`);
      });

      render(<PaginaCadastroCategoria />);
      const usuario = userEvent.setup();
      await screen.findByRole('heading', {
        name: 'Qual é a sua categoria?',
      });
      await usuario.click(screen.getByRole('button', { name: 'Base' }));
      await usuario.click(screen.getByRole('button', { name: 'Feminino' }));
      await usuario.click(
        screen.getByRole('button', { name: 'Enviar para aprovação' }),
      );

      await waitFor(() =>
        expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/em-analise'),
      );
    },
  );

  it('A05 mostra conflito quando o identificador já pertence a outra conta', async () => {
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return respostaJson(CATEGORIAS);
      }
      if (url.pathname === '/api/cadastro/rascunho' && metodo === 'GET') {
        return respostaJson({ stage: 'categoria' });
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'POST') {
        return respostaJson(
          {
            error: {
              code: 'identifier_in_use',
              message: 'identificador já registrado',
            },
          },
          409,
        );
      }
      throw new Error(`chamada inesperada em A05: ${metodo} ${url.pathname}`);
    });

    render(<PaginaCadastroCategoria />);
    const usuario = userEvent.setup();
    await screen.findByRole('heading', {
      name: 'Qual é a sua categoria?',
    });
    await usuario.click(
      screen.getByRole('button', { name: 'Enviar para aprovação' }),
    );

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/já está em uso|já|em uso|existe/i);
    expect(cenario.empurrar).not.toHaveBeenCalledWith(
      '/cadastro/em-analise',
    );
    const entrar = screen.getByRole('link', { name: 'Entrar' });
    expect(entrar).toHaveAttribute('href', '/login');
  });

  it('A05 em correção mantém a solicitação e A06 mostra a categoria corrigida', async () => {
    cenario.busca = 'editar=1';
    let resumoAtual: Resumo = {
      ...RESUMO_PENDENTE,
      category_id: 'fem_comp',
      category_name: 'Feminino Competição',
    };

    stubFetch(({ url, metodo, init }) => {
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return respostaJson(CATEGORIAS);
      }
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return respostaJson(resumoAtual);
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'PUT') {
        const corpo = JSON.parse(String(init?.body)) as {
          category_id: string;
        };
        expect(corpo.category_id).toBe('fem_base');
        resumoAtual = {
          ...resumoAtual,
          category_id: 'fem_base',
          category_name: 'Feminino Base',
          revision: resumoAtual.revision + 1,
        };
        return respostaJson(resumoAtual);
      }
      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return respostaJson({ available: false });
      }
      throw new Error(`chamada inesperada em A05 edição: ${metodo} ${url.pathname}`);
    });

    const usuario = userEvent.setup();
    const edicao = render(<PaginaCadastroCategoria />);

    expect(
      await screen.findByRole('heading', {
        name: 'Qual é a sua categoria?',
      }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/Categoria selecionada: Feminino Competição/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Competição' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('button', { name: 'Feminino' }),
    ).toHaveAttribute('aria-pressed', 'true');

    await usuario.click(screen.getByRole('button', { name: 'Base' }));
    await usuario.click(
      screen.getByRole('button', { name: 'Salvar correção' }),
    );
    await waitFor(() =>
      expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/em-analise'),
    );
    edicao.unmount();

    render(<PaginaEmAnalise />);
    expect(
      await screen.findByRole('heading', { name: /cadastro enviado/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Feminino Base')).toBeInTheDocument();
    expect(screen.getByText('Em análise')).toBeInTheDocument();
  });

  it('A05 em correção mostra conflito quando o admin já decidiu', async () => {
    cenario.busca = 'editar=1';
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return respostaJson(CATEGORIAS);
      }
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return respostaJson({
          ...RESUMO_PENDENTE,
          category_id: 'fem_comp',
          category_name: 'Feminino Competição',
        });
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'PUT') {
        return respostaJson(
          {
            error: {
              code: 'review_closed',
              message: 'análise encerrada pela administração',
            },
          },
          409,
        );
      }
      throw new Error(`chamada inesperada em A05 edição: ${metodo} ${url.pathname}`);
    });

    render(<PaginaCadastroCategoria />);
    expect(
      await screen.findByText(/Categoria selecionada: Feminino Competição/i),
    ).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Salvar correção' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/já foi decidida|administração/i);
    expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/em-analise');
  });

  it('A05 em correção pede nova autenticação quando a sessão foi revogada', async () => {
    cenario.busca = 'editar=1';
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/categorias' && metodo === 'GET') {
        return respostaJson(CATEGORIAS);
      }
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return respostaJson({
          ...RESUMO_PENDENTE,
          category_id: 'fem_comp',
          category_name: 'Feminino Competição',
        });
      }
      if (url.pathname === '/api/cadastro/categoria' && metodo === 'PUT') {
        return respostaJson(
          {
            error: {
              code: 'unauthenticated',
              message: 'sessão revogada',
            },
          },
          401,
        );
      }
      throw new Error(`chamada inesperada em A05 edição: ${metodo} ${url.pathname}`);
    });

    render(<PaginaCadastroCategoria />);
    expect(
      await screen.findByText(/Categoria selecionada: Feminino Competição/i),
    ).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Salvar correção' }));

    await waitFor(() =>
      expect(cenario.substituir).toHaveBeenCalledWith('/login'),
    );
  });
});

describe('A06 · Cadastro em análise', () => {
  it('mostra o resumo pendente com correção de categoria e sair em bloco', async () => {
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return respostaJson(RESUMO_PENDENTE);
      }
      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return respostaJson({ available: false });
      }
      throw new Error(`chamada inesperada em A06: ${metodo} ${url.pathname}`);
    });

    render(<PaginaEmAnalise />);

    expect(
      await screen.findByRole('heading', { name: /cadastro enviado/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Masculino Competição'),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/em análise/i).length).toBeGreaterThan(0);

    const editar = screen.getByRole('link', {
      name: /errei minha categoria.*editar/i,
    });
    expect(editar).toHaveAttribute('href', '/cadastro/categoria?editar=1');

    esperarBloco(screen.getByRole('button', { name: 'Sair da conta' }));
  });

  it('sair encerra a sessão, mostra A01 e o próximo login pendente volta a A06', async () => {
    stubFetch(({ url, metodo }) => {
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return respostaJson(RESUMO_PENDENTE);
      }
      if (url.pathname === '/api/auth/logout' && metodo === 'POST') {
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return respostaJson({ available: false });
      }
      throw new Error(`chamada inesperada em A06: ${metodo} ${url.pathname}`);
    });

    const usuario = userEvent.setup();
    const analise = render(<PaginaEmAnalise />);
    await usuario.click(
      await screen.findByRole('button', { name: 'Sair da conta' }),
    );

    await waitFor(() => {
      expect(
        chamadas.some(
          (chamada) =>
            chamada.url.pathname === '/api/auth/logout' &&
            chamada.metodo === 'POST',
        ),
      ).toBe(true);
    });
    expect(cenario.substituir).toHaveBeenCalledWith('/');
    expect(cenario.atualizar).toHaveBeenCalled();
    analise.unmount();

    cenario.cookies = {};
    render((await PaginaInicial()) as ReactElement);
    expect(screen.getByRole('link', { name: 'Entrar' })).toHaveAttribute(
      'href',
      '/login',
    );
  });

  it.each([
    'Masculino Competição',
    'Masculino Base',
    'Feminino Competição',
    'Feminino Base',
  ])(
    'atleta aprovado na categoria %s é encaminhado a /inicio',
    async (categoria) => {
      stubFetch(({ url, metodo }) => {
        if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
          return respostaJson({
            ...RESUMO_PENDENTE,
            status: 'active',
            category_name: categoria,
          });
        }
        if (url.pathname === '/api/push/config' && metodo === 'GET') {
          return respostaJson({ available: false });
        }
        throw new Error(`chamada inesperada em A06: ${metodo} ${url.pathname}`);
      });

      render(<PaginaEmAnalise />);

      await waitFor(() =>
        expect(cenario.substituir).toHaveBeenCalledWith('/inicio'),
      );
    },
  );

  it('ativa o aviso de aprovação no gesto e não altera preferências da conta', async () => {
    const permissao = vi.fn(async () => 'granted' as NotificationPermission);
    let permissaoAtual: NotificationPermission = 'default';
    vi.stubGlobal('Notification', {
      get permission() {
        return permissaoAtual;
      },
      requestPermission: async () => {
        const resultado = await permissao();
        permissaoAtual = resultado;
        return resultado;
      },
    });
    vi.stubGlobal('PushManager', function PushManager() {});
    vi.stubGlobal('matchMedia', (consulta: string) => ({
      matches: false,
      media: consulta,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }));

    const inscrever = vi.fn(async () => ({
      endpoint: 'https://push.example.test/instalacao-sintetica',
      toJSON: () => ({
        endpoint: 'https://push.example.test/instalacao-sintetica',
        keys: { p256dh: 'p256dh-sintetico', auth: 'auth-sintetico' },
      }),
      unsubscribe: vi.fn(async () => true),
    }) as unknown as PushSubscription);
    const registro = {
      active: {},
      pushManager: {
        getSubscription: async () => null,
        subscribe: inscrever,
      },
    };
    descritorDoServiceWorker = Object.getOwnPropertyDescriptor(
      navigator,
      'serviceWorker',
    );
    alterouServiceWorker = true;
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => registro),
        register: vi.fn(),
        ready: Promise.resolve(registro),
      },
    });

    stubFetch(({ url, metodo, init }) => {
      if (url.pathname === '/api/cadastro/em-analise' && metodo === 'GET') {
        return respostaJson(RESUMO_PENDENTE);
      }
      if (url.pathname === '/api/push/config' && metodo === 'GET') {
        return respostaJson({
          available: true,
          public_key: 'B'.repeat(80),
        });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'GET') {
        return respostaJson({ subscribed: false });
      }
      if (url.pathname === '/api/push/subscription' && metodo === 'PUT') {
        const corpo = JSON.parse(String(init?.body)) as {
          endpoint: string;
          keys: { p256dh: string; auth: string };
          approval: boolean;
        };
        expect(corpo).toEqual({
          endpoint: 'https://push.example.test/instalacao-sintetica',
          keys: { p256dh: 'p256dh-sintetico', auth: 'auth-sintetico' },
          approval: true,
        });
        expect(
          new Headers(init?.headers).get('X-Push-Installation'),
        ).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );
        return new Response(null, { status: 204 });
      }
      throw new Error(`chamada inesperada em A06: ${metodo} ${url.pathname}`);
    });

    render(<PaginaEmAnalise />);
    const usuario = userEvent.setup();
    const ativar = await screen.findByRole('button', {
      name: 'Ativar notificações',
    });

    await usuario.click(ativar);

    expect(
      await screen.findByText(
        /notificações ativadas neste dispositivo para o aviso de aprovação/i,
      ),
    ).toBeInTheDocument();
    expect(permissao).toHaveBeenCalledTimes(1);
    expect(inscrever).toHaveBeenCalledTimes(1);
    expect(
      chamadas.some(
        (chamada) => chamada.url.pathname === '/api/atleta/meu-perfil',
      ),
    ).toBe(false);
  });
});

describe('A20 · Recuperar senha', () => {
  it('sem segredo orienta a administração, fala do link de 30 min, não oferece WhatsApp e usa controle em bloco', () => {
    renderA20();

    expect(
      screen.getByRole('heading', { name: 'Recuperar senha' }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/administração do clube/i).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/30 minutos/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/uso único/i).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Nova senha')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/celular/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /whatsapp/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /whatsapp/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/enviar.*whatsapp/i),
    ).not.toBeInTheDocument();

    const controlesDeVolta = screen
      .getAllByRole('link', { name: /voltar ao login/i })
      .filter((link) => link.getAttribute('aria-label') !== 'Voltar ao login');
    expect(controlesDeVolta.length).toBeGreaterThan(0);
    expect(
      controlesDeVolta.some(
        (link) =>
          link.classList.contains('w-full') &&
          !link.classList.contains('rounded-full'),
      ),
    ).toBe(true);
  });

  it('com acesso temporário pede a nova senha com política de 9+ e símbolo e ação em bloco', async () => {
    window.history.replaceState(
      null,
      '',
      '/recuperar-senha#acesso=segredo-sintetico',
    );
    renderA20();

    expect(await screen.findByLabelText('Nova senha')).toBeInTheDocument();
    expect(screen.getByText('Pelo menos 9 caracteres')).toBeVisible();
    expect(screen.getByText('Letra maiúscula')).toBeVisible();
    expect(screen.getByText('Um número')).toBeVisible();
    expect(screen.getByText('Um símbolo')).toBeVisible();

    esperarBloco(
      screen.getByRole('button', { name: /salvar nova senha/i }),
    );
  });
});
