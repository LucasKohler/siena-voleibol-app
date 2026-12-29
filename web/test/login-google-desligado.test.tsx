import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PaginaInicial from '../app/page';
import PaginaCadastroAcesso from '../app/cadastro/acesso/page';
import PaginaLogin from '../app/login/page';

// Sem as chaves do Google na API, o botão levaria a uma página de erro. A
// compilação da Cloudflare usa este valor para escondê-lo nas três entradas.
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, has: () => false, getAll: () => [], toString: () => '' }),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => vi.stubEnv('NEXT_PUBLIC_LOGIN_GOOGLE', 'desligado'));
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['A01', async () => PaginaInicial(), 'Criar conta'],
  ['A02', async () => <PaginaLogin />, 'Criar conta'],
  ['A03', async () => <PaginaCadastroAcesso />, 'Entrar'],
])('%s esconde o Google e mantém o resto da entrada', async (_tela, montar, link) => {
  render(await montar());
  expect(screen.getByRole('link', { name: link })).toBeInTheDocument();
  expect(screen.queryByText(/Google/)).toBeNull();
  expect(screen.queryByText('ou')).toBeNull();
});
