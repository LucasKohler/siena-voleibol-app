import { expect, test } from '@playwright/test';

// Smoke do ambiente E2E (tarefa 1.1): sobre o Next em produção, preencher o
// login A02 com a conta sintética criada por `api seed admin` na preparação,
// confirmar a sessão ativa pela mesma origem (o navegador só fala com a
// origem do Next, que encaminha /api à API Go) e chegar ao painel admin B01
// já com os totais reais da API. Sem mocks e sem rotas novas: é o caminho
// normal de entrada do produto.
test('login sintético chega ao painel admin pela mesma origem', async ({ page }) => {
  const identificador = process.env.SIENA_E2E_ADMIN_IDENTIFIER;
  const senha = process.env.SIENA_E2E_ADMIN_PASSWORD;
  if (!identificador || !senha) {
    throw new Error(
      'Conta sintética ausente: rode o E2E por scripts/testar-e2e.ps1, que semeia o admin com `api seed admin`.',
    );
  }

  await page.goto('/login');
  await expect(
    page.getByRole('heading', { name: 'Entrar no Siena' }),
  ).toBeVisible();

  await page.getByLabel('E-mail ou telefone').fill(identificador);
  await page.getByLabel('Senha', { exact: true }).fill(senha);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();

  // O destino pós-autenticação do admin ativo é B01 (/admin), decidido pela
  // própria tela de login a partir da resposta de /api/auth/login.
  await page.waitForURL('**/admin');
  await expect(page.getByRole('heading', { name: 'Painel' })).toBeVisible();
  await expect(page.getByText('Olá · Admin')).toBeVisible();

  // Sessão ativa consultada do navegador, na origem do Next: o fetch relativo
  // só fecha se o rewrite de /api estiver apontando para a API desta execução.
  const sessao = await page.evaluate(async () => {
    const resposta = await fetch('/api/auth/session', {
      credentials: 'same-origin',
    });
    const corpo = (await resposta.json().catch(() => null)) as {
      user_id?: unknown;
      role?: unknown;
      status?: unknown;
    } | null;
    return { status: resposta.status, corpo };
  });
  expect(sessao.status).toBe(200);
  expect(sessao.corpo?.role).toBe('admin');
  expect(sessao.corpo?.status).toBe('active');
  expect(typeof sessao.corpo?.user_id).toBe('string');
  expect(sessao.corpo?.user_id).not.toBe('');

  // O cookie de sessão existe no contexto do navegador (o valor nunca é
  // exibido; basta não ser vazio para a sessão acima ter sido emitida).
  const cookies = await page.context().cookies(page.url());
  const cookieSessao = cookies.find((cookie) => cookie.name === 'siena_sessao');
  expect(cookieSessao?.value.length).toBeGreaterThan(0);

  // O painel só troca "Carregando o painel…" pelos cards quando a API
  // responde aos totais de /api/admin/painel pela mesma origem.
  await expect(page.getByText('Atletas ativos', { exact: true })).toBeVisible();
});
