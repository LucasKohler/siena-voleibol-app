import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PaginaCadastroDados from '../app/cadastro/dados/page';

// Testes da tela A04 (spec onboarding-atleta → "Cadastro do atleta em quatro
// etapas", design D1/D7 e screens/a04-cadastro-dados/CadastroDados.html) e do
// contrato esperado de 9.2 em web/app/cadastro/dados/page.tsx:
//
//   - a página exporta o componente cliente de A04, com "Conte quem é você",
//     "Nome completo", "Data de nascimento" (CampoDataBR: input type=text com
//     inputMode=numeric, digitada em dd/mm/aaaa e enviada como ISO YYYY-MM-DD),
//     "Posição principal", "Posição secundária (opcional)", "Número da camisa
//     (opcional)" e a ação "Continuar";
//   - ao montar, consulta GET /api/cadastro/rascunho e prefere o nome do
//     rascunho Google; A04 nunca pede senha;
//   - o envio faz POST de mesma origem para /api/cadastro/dados com JSON
//     {"name","birth_date","primary_position","secondary_position",
//     "jersey_number"}, omitindo ou enviando null nos opcionais vazios, e segue
//     para /cadastro/categoria;
//   - rascunho no estágio "acesso" e 409 de etapa omitida mostram a orientação
//     para voltar ao início do cadastro, sem avançar;
//   - camisa decimal, negativa ou acima de 99 é barrada no campo antes do POST;
//   - 401 ao ler o rascunho encaminha ao login, sem apresentar o formulário.
//
// A conta, a sessão e as respostas abaixo são sintéticas; a API não é chamada
// de verdade.

type Chamada = { url: string; init?: RequestInit };

const cenario = vi.hoisted(() => ({
  empurrar: vi.fn(),
  substituir: vi.fn(),
  rascunho: {} as Record<string, unknown>,
  statusDoRascunho: 200,
  respostaDoPost: { status: 200, corpo: { stage: 'categoria' } } as {
    status: number;
    corpo?: unknown;
  },
  chamadas: [] as Chamada[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: cenario.empurrar,
    replace: cenario.substituir,
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/cadastro/dados',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
}));

const rascunhoGoogle = {
  stage: 'dados',
  email: 'atleta.google.cadastro@siena.invalid',
  name: 'Atleta Google Cadastro',
};

function urlDaChamada(chamada: Chamada): URL {
  return new URL(chamada.url, window.location.origin);
}

function chamadasDoPost(): Chamada[] {
  return cenario.chamadas.filter(
    (chamada) => chamada.init?.method === 'POST',
  );
}

function orientouPara(destino: string): boolean {
  const navegou = [...cenario.empurrar.mock.calls, ...cenario.substituir.mock.calls]
    .some(([alvo]) => alvo === destino);
  if (navegou) {
    return true;
  }
  return screen
    .queryAllByRole('link')
    .some((link) => link.getAttribute('href') === destino);
}

beforeEach(() => {
  cenario.empurrar.mockReset();
  cenario.substituir.mockReset();
  cenario.rascunho = { ...rascunhoGoogle };
  cenario.statusDoRascunho = 200;
  cenario.respostaDoPost = { status: 200, corpo: { stage: 'categoria' } };
  cenario.chamadas.length = 0;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
      cenario.chamadas.push({ url: String(entrada), init });
      const caminho = urlDaChamada({ url: String(entrada), init }).pathname;

      if (caminho === '/api/cadastro/rascunho') {
        return new Response(
          cenario.statusDoRascunho === 200
            ? JSON.stringify(cenario.rascunho)
            : null,
          {
            status: cenario.statusDoRascunho,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (caminho === '/api/cadastro/dados' && init?.method === 'POST') {
        return new Response(
          cenario.respostaDoPost.corpo === undefined
            ? null
            : JSON.stringify(cenario.respostaDoPost.corpo),
          {
            status: cenario.respostaDoPost.status,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      throw new Error(`chamada inesperada em A04: ${caminho}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Cadastro A04 · dados', () => {
  it('prefere o nome do rascunho Google e não pede senha', async () => {
    render(<PaginaCadastroDados />);

    const nome = await screen.findByLabelText('Nome completo');
    expect(nome).toHaveValue('Atleta Google Cadastro');
    const dataNascimento = screen.getByLabelText('Data de nascimento');
    expect(dataNascimento).toHaveAttribute('type', 'text');
    expect(dataNascimento).toHaveAttribute('inputmode', 'numeric');
    expect(dataNascimento).toHaveAttribute('placeholder', 'dd/mm/aaaa');
    expect(
      screen.getByLabelText('Posição principal'),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Posição secundária (opcional)'),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Número da camisa (opcional)'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/senha/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Continuar' }),
    ).toBeInTheDocument();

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
      cenario.chamadas.some(
        (chamada) => urlDaChamada(chamada).pathname === '/api/cadastro/rascunho',
      ),
    ).toBe(true);
  });

  it('envia os dados e segue para A05', async () => {
    render(<PaginaCadastroDados />);
    const usuario = userEvent.setup();
    await screen.findByLabelText('Nome completo');

    const dataNascimento = screen.getByLabelText('Data de nascimento');
    await usuario.type(dataNascimento, '14031998');
    expect(dataNascimento).toHaveValue('14/03/1998');
    await usuario.selectOptions(
      screen.getByLabelText('Posição principal'),
      'Levantador',
    );
    await usuario.selectOptions(
      screen.getByLabelText('Posição secundária (opcional)'),
      'Central',
    );
    await usuario.type(
      screen.getByLabelText('Número da camisa (opcional)'),
      '12',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

    await waitFor(() => expect(chamadasDoPost()).toHaveLength(1));
    const chamada = chamadasDoPost()[0];
    expect(urlDaChamada(chamada).pathname).toBe('/api/cadastro/dados');
    expect(chamada.init?.credentials ?? 'same-origin').not.toBe('omit');

    const cabecalhos = new Headers(chamada.init?.headers);
    expect(cabecalhos.get('content-type')).toContain('application/json');
    const corpo = JSON.parse(String(chamada.init?.body)) as {
      name: string;
      birth_date: string;
      primary_position: string;
      secondary_position?: string;
      jersey_number?: number;
    };
    expect(corpo).toMatchObject({
      name: 'Atleta Google Cadastro',
      birth_date: '1998-03-14',
      primary_position: 'Levantador',
      secondary_position: 'Central',
      jersey_number: 12,
    });

    expect(cenario.empurrar).toHaveBeenCalledWith('/cadastro/categoria');
  });

  it('aceita os dados opcionais vazios', async () => {
    render(<PaginaCadastroDados />);
    const usuario = userEvent.setup();
    await screen.findByLabelText('Nome completo');

    await usuario.type(
      screen.getByLabelText('Data de nascimento'),
      '31012000',
    );
    await usuario.selectOptions(
      screen.getByLabelText('Posição principal'),
      'Líbero',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

    await waitFor(() => expect(chamadasDoPost()).toHaveLength(1));
    const corpo = JSON.parse(
      String(chamadasDoPost()[0].init?.body),
    ) as {
      birth_date: string;
      primary_position: string;
      secondary_position?: string | null;
      jersey_number?: number | null;
    };
    expect(corpo.birth_date).toBe('2000-01-31');
    expect(corpo.primary_position).toBe('Líbero');
    expect(corpo.secondary_position ?? '').toBe('');
    expect(corpo.jersey_number ?? null).toBeNull();
  });

  it.each([
    { caso: 'decimal', valor: '12.5' },
    { caso: 'acima de 99', valor: '100' },
    { caso: 'negativo', valor: '-1' },
  ])(
    'recusa a camisa $caso no campo antes de enviar',
    async ({ valor }) => {
      render(<PaginaCadastroDados />);
      const usuario = userEvent.setup();
      await screen.findByLabelText('Nome completo');

      await usuario.type(
        screen.getByLabelText('Data de nascimento'),
        '14031998',
      );
      await usuario.selectOptions(
        screen.getByLabelText('Posição principal'),
        'Levantador',
      );
      fireEvent.change(
        screen.getByLabelText('Número da camisa (opcional)'),
        { target: { value: valor } },
      );
      await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

      const alerta = await screen.findByRole('alert');
      expect(alerta).toHaveTextContent(/camisa/i);
      expect(chamadasDoPost()).toHaveLength(0);
      expect(cenario.empurrar).not.toHaveBeenCalled();
    },
  );

  it('encaminha rascunho sem sessão para o login', async () => {
    cenario.statusDoRascunho = 401;

    render(<PaginaCadastroDados />);

    await waitFor(() => expect(orientouPara('/login')).toBe(true));
    expect(chamadasDoPost()).toHaveLength(0);
    expect(cenario.empurrar).not.toHaveBeenCalled();
  });

  it('orienta a começar pelo acesso quando o rascunho está no início', async () => {
    cenario.rascunho = { stage: 'acesso' };

    render(<PaginaCadastroDados />);

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/acesso|comece|etapa/i);
    expect(orientouPara('/cadastro/acesso')).toBe(true);
    expect(chamadasDoPost()).toHaveLength(0);
    expect(cenario.empurrar).not.toHaveBeenCalledWith(
      '/cadastro/categoria',
    );
  });

  it('mantém A04 e orienta quando a API recusa a etapa omitida', async () => {
    cenario.respostaDoPost = {
      status: 409,
      corpo: {
        error: { code: 'incomplete_step', message: 'conclua a etapa anterior' },
      },
    };

    render(<PaginaCadastroDados />);
    const usuario = userEvent.setup();
    await screen.findByLabelText('Nome completo');

    await usuario.type(
      screen.getByLabelText('Data de nascimento'),
      '01121997',
    );
    await usuario.selectOptions(
      screen.getByLabelText('Posição principal'),
      'Ponteiro',
    );
    await usuario.click(screen.getByRole('button', { name: 'Continuar' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/etapa|acesso|comece|conclua/i);
    expect(orientouPara('/cadastro/acesso')).toBe(true);
    expect(cenario.empurrar).not.toHaveBeenCalledWith(
      '/cadastro/categoria',
    );
  });
});
