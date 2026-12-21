// Contrato OAuth congelado na 3.1 para a 3.2 ligar (cobertura-e2e-integral).
//
// Seleção de contrato separada da seleção normal, nos mesmos moldes de
// zz-contrato-tempo.spec.ts: a suíte só registra com a flag exclusiva
// SIENA_E2E_CONTRATO_OAUTH=1 — o contrato de tempo NÃO a revela, para uma
// execução com relógio controlado sem provedor OAuth não disparar estes
// seis casos. A coleta da matriz descobre os títulos com a mesma flag
// exclusiva na sua própria seleção (matriz/verificar.mjs). Sem provedor
// local configurado, cada caso falha na pré-condição explícita abaixo —
// nunca em skip e nunca como homologação real do Google.
//
// FRONTEIRA QUE A 3.2 DEVE LIGAR (provedor OAuth local de teste, só loopback,
// dados sintéticos, configuração normal do Google preservada):
//
//   SIENA_E2E_OAUTH_BASE_URL      base do provedor local (autorização, token
//                                 e chaves públicas OIDC). Ausente ou fora do
//                                 loopback = pré-condição ausente.
//   SIENA_E2E_OAUTH_CONTROLE_URL  base do canal de controle do provedor;
//                                 opcional, padrão = SIENA_E2E_OAUTH_BASE_URL.
//
//   PUT {controle}/identidade     define a identidade do próximo fluxo:
//     { "sub", "email", "nome", "email_verificado"?, "cenario"? }
//     cenario "valido" (padrão): ID token íntegro assinado para a identidade.
//     cenario "token_invalido": o provedor devolve um ID token que a API
//       deve rejeitar na validação (assinatura/emissor/audiência).
//     O endpoint de autorização aprova automaticamente e redireciona de
//     volta ao redirect_uri do app com code+state do fluxo iniciado.
//
// A API desta execução precisa nascer apontada para esse provedor pelas
// opções de autenticação da composição E2E (3.2) — os casos below só clicam
// nos botões reais de A01/A02/A03 e leem o destino e a sessão resultantes.

import { expect, type Page } from '@playwright/test';

import { CONTA_GOOGLE_MASC_COMP, CONTAS } from './fixtures/dados';
import {
  alertaNoFormulario,
  loginViaApi,
  novaIdentidade,
  preencherDadosUi,
  selecionarCategoriaUi,
} from './fixtures/identidade';
import { baseUrlDaExecucao, sessaoAtual, testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

const SELECAO_DE_CONTRATO = process.env.SIENA_E2E_CONTRATO_OAUTH === '1';

const MENSAGEM_GOOGLE_INVALIDO =
  'Não foi possível entrar com o Google. Volte ao login e tente novamente.';

interface IdentidadeProvedor {
  sub: string;
  email: string;
  nome: string;
  cenario?: 'valido' | 'token_invalido';
}

function urlDeLoopback(nome: string, crua: string): string {
  if (crua === '') {
    throw new Error(
      `IDENTIDADE-OAUTH-PRECONDICAO-AUSENTE: ${nome} não definida; ` +
        'o provedor OAuth local de teste é a ligação da tarefa 3.2.',
    );
  }
  const url = new URL(crua);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error(`IDENTIDADE-OAUTH-PRECONDICAO-AUSENTE: ${nome} fora do loopback.`);
  }
  return url.origin;
}

function baseDoProvedor(): string {
  return urlDeLoopback('SIENA_E2E_OAUTH_BASE_URL', process.env.SIENA_E2E_OAUTH_BASE_URL ?? '');
}

function baseDoControle(): string {
  return urlDeLoopback(
    'SIENA_E2E_OAUTH_CONTROLE_URL',
    process.env.SIENA_E2E_OAUTH_CONTROLE_URL ?? process.env.SIENA_E2E_OAUTH_BASE_URL ?? '',
  );
}

/** Pré-condição explícita do contrato: sem provedor local, falha antes do primeiro passo. */
function verificarPrecondicaoDoProvedor(): { provedor: string; controle: string } {
  return { provedor: baseDoProvedor(), controle: baseDoControle() };
}

/** Define a identidade/cenário do próximo fluxo no provedor local de teste. */
async function definirIdentidadeNoProvedor(identidade: IdentidadeProvedor): Promise<void> {
  const { controle } = verificarPrecondicaoDoProvedor();
  const resposta = await fetch(`${controle}/identidade`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sub: identidade.sub,
      email: identidade.email,
      nome: identidade.nome,
      email_verificado: true,
      cenario: identidade.cenario ?? 'valido',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!resposta.ok) {
    throw new Error(
      `IDENTIDADE-OAUTH-PROVEDOR: PUT /identidade respondeu ${resposta.status}; ` +
        'a fronteira de controle do provedor local ainda não está ligada (3.2).',
    );
  }
}

/**
 * Clica no botão Google da tela dada e devolve a URL da autorização do
 * provedor (sem segui-la), para os casos de estado/código adulterados.
 */
async function iniciarFluxoGoogle(pagina: Page, botao: string): Promise<URL> {
  const { provedor } = verificarPrecondicaoDoProvedor();
  const autorizacao = pagina.waitForRequest((r) => r.url().startsWith(provedor));
  await pagina.getByRole('button', { name: botao }).click();
  const requisicao = await autorizacao;
  return new URL(requisicao.url());
}

async function esperarErroGoogle(pagina: Page): Promise<void> {
  await pagina.waitForURL('**/login?erro=google');
  // Alerta do formulário de login (botão Entrar), nunca o announcer de
  // rotas solto na página: a espera aguarda a mensagem exata do retorno.
  await expect(alertaNoFormulario(pagina, 'Entrar')).toHaveText(MENSAGEM_GOOGLE_INVALIDO);
  expect(await sessaoAtual(pagina)).toBeNull();
}

if (!SELECAO_DE_CONTRATO) {
  console.log(
    '[identidade-oauth] contrato OAuth NÃO registrado na seleção normal: ' +
      'ligue SIENA_E2E_CONTRATO_OAUTH=1 para selecionar os casos congelados da 3.1.',
  );
}

if (SELECAO_DE_CONTRATO) {
  // Não guarde traces do fluxo com código e token de identidade.
  test.use({ trace: 'off' });

  test.describe('identidade oauth (contrato congelado 3.1)', () => {
    test.beforeEach(() => {
      verificarPrecondicaoDoProvedor();
    });

    test('oauth primeiro acesso: Google novo pré-preenche A04 e conclui em A06 pendente', async ({
      page,
      paginaAdmin,
    }) => {
      const identidade = {
        sub: 'e2e-google-primeiro-acesso',
        email: 'google.primeiro.acesso@e2e.invalid',
        nome: 'Google Primeiro Acesso E2E',
      };
      await definirIdentidadeNoProvedor(identidade);

      await page.goto('/');
      await page.getByRole('button', { name: 'Continuar com Google' }).click();
      await page.waitForURL('**/cadastro/dados');
      await expect(
        page.getByRole('heading', { name: 'Conte quem é você' }),
      ).toBeVisible();
      // O nome do provedor vem preenchido no rascunho de A04.
      await expect.poll(() => page.getByLabel('Nome completo').inputValue()).toBe(identidade.nome);

      const descartavel = {
        ...novaIdentidade('google-novo'),
        nome: identidade.nome,
      };
      await preencherDadosUi(page, descartavel);
      await selecionarCategoriaUi(page, 'masc_comp');
      await page.getByRole('button', { name: 'Enviar para aprovação' }).click();
      await page.waitForURL('**/cadastro/em-analise');
      await expect(page.getByRole('heading', { name: 'Cadastro enviado!' })).toBeVisible();
      await expect(page.getByText(identidade.nome)).toBeVisible();
      expect(await sessaoAtual(page)).toMatchObject({
        role: 'athlete',
        status: 'pending_approval',
      });

      // A mesma solicitação aparece uma única vez na fila de B02.
      const lista = await paginaAdmin.evaluate(async () => {
        const resposta = await fetch('/api/admin/cadastros?status=pending_approval', {
          credentials: 'same-origin',
        });
        return (await resposta.json().catch(() => null)) as {
          registrations?: Array<{ name?: string; category_id?: string }>;
        } | null;
      });
      const minhas = (lista?.registrations ?? []).filter((r) => r.name === identidade.nome);
      expect(minhas).toHaveLength(1);
      expect(minhas[0]).toMatchObject({ category_id: 'masc_comp' });
    });

    test('oauth conta vinculada ativa entra direto e a pendente volta a A06', async ({ page }) => {
      // Identidade já vinculada na massa (sub da seed): destino é a Home e a
      // sessão é exatamente a conta Google existente.
      await definirIdentidadeNoProvedor({
        sub: 'e2e-google-masc-comp',
        email: 'google.masc.comp@e2e.invalid',
        nome: CONTA_GOOGLE_MASC_COMP.nome,
      });
      await page.goto('/login');
      await page.getByRole('button', { name: 'Continuar com Google' }).click();
      await page.waitForURL('**/inicio');
      expect(await sessaoAtual(page)).toMatchObject({
        user_id: CONTA_GOOGLE_MASC_COMP.id,
        role: 'athlete',
        status: 'active',
      });

      // Uma conta Google criada pendente pelo primeiro acesso volta a A06 no
      // retorno seguinte, pela regra de acesso do seu status.
      const saida = await page.evaluate(async () => {
        const resposta = await fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        return resposta.status;
      });
      expect([200, 204]).toContain(saida);

      const pendenteGoogle = {
        sub: 'e2e-google-vinculada-pendente',
        email: 'google.vinculada.pendente@e2e.invalid',
        nome: 'Google Vinculada Pendente E2E',
      };
      await definirIdentidadeNoProvedor(pendenteGoogle);
      await page.goto('/login');
      await page.getByRole('button', { name: 'Continuar com Google' }).click();
      await page.waitForURL('**/cadastro/dados');
      await expect.poll(() => page.getByLabel('Nome completo').inputValue()).toBe(
        pendenteGoogle.nome,
      );
      await preencherDadosUi(page, { ...novaIdentidade('google-vinculada'), nome: pendenteGoogle.nome });
      await selecionarCategoriaUi(page, 'fem_comp');
      await page.getByRole('button', { name: 'Enviar para aprovação' }).click();
      await page.waitForURL('**/cadastro/em-analise');

      await page.getByRole('button', { name: 'Sair da conta' }).click();
      await page.waitForURL((url) => url.pathname === '/');
      await page.getByRole('button', { name: 'Continuar com Google' }).click();
      await page.waitForURL('**/cadastro/em-analise');
      await expect(page.getByRole('heading', { name: 'Cadastro enviado!' })).toBeVisible();
      expect(await sessaoAtual(page)).toMatchObject({
        role: 'athlete',
        status: 'pending_approval',
      });
    });

    test('oauth inválido: estado adulterado volta ao login sem sessão', async ({ page }) => {
      await definirIdentidadeNoProvedor({
        sub: 'e2e-google-estado-adulterado',
        email: 'google.estado@e2e.invalid',
        nome: 'Google Estado Adulterado E2E',
      });
      await page.goto('/login');
      const autorizacao = await iniciarFluxoGoogle(page, 'Continuar com Google');
      const state = autorizacao.searchParams.get('state');
      expect(state, 'autorização do provedor traz o state do fluxo').toBeTruthy();

      await page.goto(
        `${baseUrlDaExecucao()}/api/auth/google/callback?code=qualquer&state=estado-adulterado-e2e`,
      );
      await esperarErroGoogle(page);
    });

    test('oauth inválido: token reprovado pelo provedor volta ao login sem sessão', async ({ page }) => {
      await definirIdentidadeNoProvedor({
        sub: 'e2e-google-token-invalido',
        email: 'google.token@e2e.invalid',
        nome: 'Google Token Inválido E2E',
        cenario: 'token_invalido',
      });
      await page.goto('/login');
      await page.getByRole('button', { name: 'Continuar com Google' }).click();
      await esperarErroGoogle(page);
    });

    test('oauth inválido: código inválido no retorno volta ao login sem sessão', async ({ page }) => {
      await definirIdentidadeNoProvedor({
        sub: 'e2e-google-codigo-invalido',
        email: 'google.codigo@e2e.invalid',
        nome: 'Google Código Inválido E2E',
      });
      await page.goto('/login');
      const autorizacao = await iniciarFluxoGoogle(page, 'Continuar com Google');
      const state = autorizacao.searchParams.get('state');
      expect(state).toBeTruthy();

      await page.goto(
        `${baseUrlDaExecucao()}/api/auth/google/callback?code=codigo-invalido-e2e&state=${encodeURIComponent(state ?? '')}`,
      );
      await esperarErroGoogle(page);
    });

    test('oauth conflito: e-mail de conta existente não vincula nem cria sessão', async ({ page }) => {
      await definirIdentidadeNoProvedor({
        sub: 'e2e-google-conflito-email',
        email: CONTAS.mascCompTitular.identificador,
        nome: 'Google Conflito E2E',
      });
      await page.goto('/login');
      await page.getByRole('button', { name: 'Continuar com Google' }).click();
      await esperarErroGoogle(page);

      // O e-mail coincidente não vinculou nada: a conta local continua
      // entrando com a sua senha e nenhuma sessão Google ficou aberta.
      const loginLocal = await loginViaApi(
        page,
        CONTAS.mascCompTitular.identificador,
        CONTAS.mascCompTitular.senha,
      );
      expect(loginLocal.status).toBe(200);
    });
  });
}
