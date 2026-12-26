import { act, fireEvent, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PaginaAdminAgenda from '../app/admin/agenda/page';
import PaginaAdminConvocacoes from '../app/admin/convocacoes/page';
import PaginaAdminEtapas from '../app/admin/etapas/page';
import PaginaAdminTreinos from '../app/admin/treinos/page';
import { ProvedorDoAdmin } from '../components/admin/contexto-admin';
import { PaginaAdminPainel } from '../components/admin/pagina-admin-painel';
import { PaginaConvocacoes } from '../components/convocacoes/pagina-convocacoes';
import { PaginaInicio } from '../components/inicio/pagina-inicio';
import { PaginaTreino } from '../components/treinos/pagina-treino';
import { ToastProvider } from '../components/ui/toast';

// Atualização conforme o uso (spec app-shell-pwa do change
// servidor-sob-demanda): cada tela busca uma vez por volta, e as três telas do
// admin com atualização periódica param escondidas ou esquecidas abertas.
// Só respondem com dados as fontes de que as outras dependem (categorias do
// admin e resumo da Home); o resto devolve 500, porque aqui se medem as buscas.

vi.mock('next/navigation', () => {
  const roteador = {
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  };
  const busca = new URLSearchParams();
  return { useRouter: () => roteador, usePathname: () => '/', useSearchParams: () => busca };
});

const MINUTO = 60_000;
const CATEGORIAS = ['fem_base', 'fem_comp', 'masc_base', 'masc_comp'].map((id) => ({
  category_id: id,
  name: id,
  active_athletes: 1,
  pending_registrations: 0,
  pending_total: 0,
}));
const DADOS: Record<string, unknown> = {
  '/api/admin/painel': { categories: CATEGORIAS },
  '/api/atleta/inicio': {
    athlete: {
      name: 'Atleta Teste',
      primary_position: 'Levantador',
      secondary_position: null,
      jersey_number: 7,
    },
    category: { id: 'fem_comp', name: 'Feminino Competição', gender: 'female', level: 'competition' },
  },
};
let visibilidade: DocumentVisibilityState;
let buscas: string[];

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  visibilidade = 'visible';
  buscas = [];
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibilidade);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      buscas.push(url.split('?')[0]);
      const dados = DADOS[url.split('?')[0]];
      return new Response(JSON.stringify(dados ?? {}), { status: dados ? 200 : 500 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function passar(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

// Um act por minuto: em um só, o React juntaria os ciclos em uma busca.
async function passarMinutos(minutos: number) {
  for (let i = 0; i < minutos; i += 1) {
    await passar(MINUTO);
  }
}

async function abrir(tela: ReactElement) {
  render(tela);
  await passar(2_000);
  buscas = [];
}

function mudarVisibilidade(estado: DocumentVisibilityState) {
  visibilidade = estado;
  document.dispatchEvent(new Event('visibilitychange'));
}

async function voltarAoApp() {
  act(() => {
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('focus'));
    mudarVisibilidade('visible');
  });
  await passar(500);
}

const admin = (pagina: ReactElement) => (
  <ProvedorDoAdmin adminId="admin-a">
    <ToastProvider>{pagina}</ToastProvider>
  </ProvedorDoAdmin>
);
const atleta = (pagina: ReactElement) => <ToastProvider>{pagina}</ToastProvider>;

const SINO = '/api/notificacoes';
const TELAS: [string, ReactElement, string[]][] = [
  [
    'Home',
    atleta(<PaginaInicio />),
    ['/api/atleta/treinos/proximo', '/api/atleta/etapas', '/api/atleta/agenda/proximos', SINO],
  ],
  ['Treino', atleta(<PaginaTreino />), ['/api/atleta/treinos']],
  ['Convocações', atleta(<PaginaConvocacoes />), ['/api/atleta/etapas']],
  ['Painel', admin(<PaginaAdminPainel />), ['/api/admin/painel', SINO]],
  ['Agenda do admin', admin(<PaginaAdminAgenda />), ['/api/admin/agenda/eventos', SINO]],
  ['B03', admin(<PaginaAdminTreinos />), ['/api/admin/treinos', SINO]],
  ['B04', admin(<PaginaAdminEtapas />), ['/api/admin/etapas', SINO]],
  ['B05', admin(<PaginaAdminConvocacoes />), ['/api/admin/etapas', SINO]],
];

describe.each(TELAS)('%s · volta ao app', (_nome, tela, informacoes) => {
  it('busca cada informação uma vez por volta', async () => {
    await abrir(tela);
    await voltarAoApp();
    expect([...buscas].sort()).toEqual([...informacoes].sort());

    buscas = [];
    await passar(1_000);
    await voltarAoApp();
    expect([...buscas].sort()).toEqual([...informacoes].sort());
  });
});

const PERIODICAS = TELAS.filter(([nome]) => /^B0/.test(nome)).map(
  ([nome, tela, [lista]]) => [nome, tela, lista] as const,
);

describe.each(PERIODICAS)('%s · atualização periódica', (_nome, tela, lista) => {
  const vezes = () => buscas.filter((url) => url === lista).length;

  it('não busca escondida e retoma na volta', async () => {
    await abrir(tela);
    await passarMinutos(2);
    expect(vezes()).toBe(2);
    act(() => mudarVisibilidade('hidden'));
    await passarMinutos(5);
    expect(vezes()).toBe(2);
    await voltarAoApp();
    expect(vezes()).toBe(3);
    await passar(MINUTO);
    expect(vezes()).toBe(4);
  });

  it('para depois de 10 minutos sem uso e retoma no primeiro toque', async () => {
    await abrir(tela);
    await passarMinutos(30);
    expect(vezes()).toBe(9);
    fireEvent.pointerDown(document.body);
    await passar(0);
    expect(vezes()).toBe(10);
    await passar(MINUTO);
    expect(vezes()).toBe(11);
  });
});
