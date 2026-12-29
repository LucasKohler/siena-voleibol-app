// Identidade 3.1 — login, cadastro A01–A06, decisões B02, papéis, sessão,
// recuperação A20 e limite de tentativas (cobertura-e2e-integral).
//
// Casos locais contra a stack descartável real (Next de produção, API Go e
// PostgreSQL): credenciais por e-mail/telefone, cadastro e estados, decisão
// administrativa com duas sessões, recusa/liberação, recuperação assistida e
// guardas de papel/origem. Cada mutação usa uma conta descartável criada
// pelo próprio fluxo (fixtures/identidade.ts) — a massa 1.2 não é alterada —
// e o resultado é relido na sessão do titular e na fila do admin.
//
// Os casos de limite que dependem de viajar no relógio do servidor ficam na
// seleção do contrato de tempo (SIENA_E2E_CONTRATO_TEMPO=1, runner
// -RelogioControlado), como em zz-contrato-tempo.spec.ts: sem a seleção eles
// nem são registrados; com ela, a pré-condição do canal falha explicitamente
// em vez de pular. A fronteira Google fica em identidade-oauth.spec.ts.

import { expect, type Page } from '@playwright/test';

import { limparContasDescartaveisCriadas, registrarContaDescartavel } from './fixtures/cadastros';
import { CONTAS, SENHA_ATLETA_E2E } from './fixtures/dados';
import {
  SENHA_ERRADA_IDENTIDADE,
  alertaNoDialogo,
  alertaNoFormulario,
  alertaNoPrincipal,
  cadastrarDescartavelNaUi,
  cadastrarDescartavelViaApi,
  cartaoDoCadastro,
  contarAvisosDeBoasVindas,
  filaDeCadastros,
  fixarRelogioIdentidade,
  lerJsonIdentidade,
  loginViaApi,
  nomeDaCategoria,
  novaIdentidade as gerarIdentidade,
  preencherDadosUi,
  restaurarRelogioRealIdentidade,
  resultadoDaBuscaDeConta,
  selecionarCategoriaUi,
  abrirSessaoComCredenciais,
  verificarCanalDeControleIdentidade,
} from './fixtures/identidade';
import { abrirContexto, baseUrlDaExecucao, sessaoAtual, testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

test.afterEach(limparContasDescartaveisCriadas);

function novaIdentidade(rotulo: string) {
  const identidade = gerarIdentidade(rotulo);
  registrarContaDescartavel(identidade);
  return identidade;
}

const MENSAGEM_GENERICA = 'E-mail, telefone ou senha incorretos.';
const MENSAGEM_RECUSADA =
  'Sua conta foi recusada. Procure a administração do clube para revisar a situação.';

async function irParaB02(pagina: Page): Promise<void> {
  await pagina.goto('/admin/cadastros');
  await expect(pagina.getByRole('heading', { name: 'Cadastros' })).toBeVisible();
  await expect(pagina.getByText('Buscar conta')).toBeVisible();
}

type AcaoB02 = 'aprovar' | 'alterar' | 'recusar' | 'liberar';

const ACAO_NA_UI: Record<AcaoB02, { cartao: string; confirmar: string }> = {
  aprovar: { cartao: 'Aprovar', confirmar: 'Confirmar aprovação' },
  alterar: { cartao: 'Alterar', confirmar: 'Confirmar alteração' },
  recusar: { cartao: 'Recusar', confirmar: 'Confirmar recusa' },
  liberar: { cartao: 'Liberar', confirmar: 'Confirmar liberação' },
};

/**
 * Decide um cadastro pela folha real de B02 e devolve a resposta HTTP da
 * decisão (status e corpo), para o caso conferir a categoria/revisão
 * gravadas sem depender só do sumiço do cartão.
 */
async function decidirNaB02(
  pagina: Page,
  nome: string,
  usuarioID: string,
  acao: AcaoB02,
  opcoes: { categoriaNome?: string; motivo?: string } = {},
): Promise<{ status: number; corpo: Record<string, unknown> } > {
  const rotulos = ACAO_NA_UI[acao];
  await cartaoDoCadastro(pagina, nome).getByRole('button', { name: rotulos.cartao, exact: true }).click();
  // A revisão abre num diálogo (BottomSheet): categoria, motivo e confirmação
  // ficam dentro dele, longe do seletor de categorias da página.
  const dialogo = pagina.getByRole('dialog');
  await expect(dialogo).toBeVisible();
  if (opcoes.categoriaNome) {
    await dialogo.getByRole('button', { name: opcoes.categoriaNome, exact: true }).click();
  }
  if (opcoes.motivo) {
    await dialogo.getByLabel('Motivo (opcional)').fill(opcoes.motivo);
  }
  const resposta = pagina.waitForResponse(
    (r) => r.url().includes(`/cadastros/${usuarioID}/`) && r.request().method() !== 'GET',
  );
  await dialogo.getByRole('button', { name: rotulos.confirmar }).click();
  const resolvida = await resposta;
  const corpo = ((await resolvida.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { status: resolvida.status(), corpo };
}

/**
 * Login local preenchendo A02 na página já aberta; devolve o texto do alerta.
 * O alerta é o do formulário de login (botão Entrar), nunca o announcer de
 * rotas solto na página, e a espera aguarda a mensagem exata esperada antes
 * de ler o texto — sem isso, o announcer vazio venceria a corrida.
 */
async function entrarNaA02(
  pagina: Page,
  identificador: string,
  senha: string,
  mensagemEsperada: string,
): Promise<string> {
  await pagina.goto('/login');
  await expect(pagina.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await pagina.getByLabel('E-mail ou telefone').fill(identificador);
  await pagina.getByLabel('Senha', { exact: true }).fill(senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  const alerta = alertaNoFormulario(pagina, 'Entrar');
  await expect(alerta).toHaveText(mensagemEsperada);
  return (await alerta.textContent())?.trim() ?? '';
}

function somarSegundos(iso: string, segundos: number): string {
  return new Date(Date.parse(iso) + segundos * 1000).toISOString();
}

// A20 usa links de recuperação descartáveis. Não guarde traces com os links.
test.use({ trace: 'off' });

test.describe('identidade 3.1', () => {
  test('A01 visitante: escudo, clube e ações Entrar, Criar conta e Continuar com Google', async ({
    paginaVisitante,
  }) => {
    await paginaVisitante.goto('/');
    await expect(
      paginaVisitante.getByRole('img', { name: 'Escudo do A.E. Siena Voleibol' }),
    ).toBeVisible();
    await expect(paginaVisitante.getByText('A.E. Siena · desde 2000')).toBeVisible();
    await expect(
      paginaVisitante.getByRole('heading', { name: 'Seu time inteiro na palma da mão.' }),
    ).toBeVisible();

    const entrar = paginaVisitante.getByRole('link', { name: 'Entrar' });
    await expect(entrar).toHaveAttribute('href', '/login');
    const criarConta = paginaVisitante.getByRole('link', { name: 'Criar conta' });
    await expect(criarConta).toHaveAttribute('href', '/cadastro/acesso');
    await expect(
      paginaVisitante.getByRole('button', { name: 'Continuar com Google' }),
    ).toBeVisible();

    await entrar.click();
    await paginaVisitante.waitForURL('**/login');
    await expect(
      paginaVisitante.getByRole('heading', { name: 'Entrar no Siena' }),
    ).toBeVisible();
    // A02 também oferece Google e o caminho para a recuperação assistida.
    await expect(
      paginaVisitante.getByRole('button', { name: 'Continuar com Google' }),
    ).toBeVisible();
    await expect(paginaVisitante.getByRole('link', { name: 'Esqueci minha senha' })).toHaveAttribute(
      'href',
      '/recuperar-senha',
    );
  });

  test('A01 autenticado: pendente vai a A06 e ativo vai a Início', async ({ abrirPaginaDe }) => {
    const pendente = await abrirPaginaDe('mascCompPendente');
    await pendente.pagina.goto('/');
    await pendente.pagina.waitForURL('**/cadastro/em-analise');
    await expect(
      pendente.pagina.getByRole('heading', { name: 'Cadastro enviado!' }),
    ).toBeVisible();

    const ativo = await abrirPaginaDe('mascCompTitular');
    await ativo.pagina.goto('/');
    await ativo.pagina.waitForURL('**/inicio');
    expect(await sessaoAtual(ativo.pagina)).toMatchObject({
      user_id: CONTAS.mascCompTitular.id,
      role: 'athlete',
      status: 'active',
    });
  });

  test('A02 login local por e-mail e por telefone chega a Início', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
    await page.getByLabel('E-mail ou telefone').fill(CONTAS.mascCompTitular.identificador);
    await page.getByLabel('Senha', { exact: true }).fill(SENHA_ATLETA_E2E);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.waitForURL('**/inicio');
    expect(await sessaoAtual(page)).toMatchObject({ user_id: CONTAS.mascCompTitular.id });

    const saida = await lerJsonIdentidade(page, 'POST', '/api/auth/logout', {});
    expect([200, 204], 'logout entre as duas entradas').toContain(saida.status);
    expect(await sessaoAtual(page)).toBeNull();

    await page.goto('/login');
    await page.getByLabel('E-mail ou telefone').fill(CONTAS.mascCompTelefone.identificador);
    await page.getByLabel('Senha', { exact: true }).fill(CONTAS.mascCompTelefone.senha);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.waitForURL('**/inicio');
    expect(await sessaoAtual(page)).toMatchObject({
      user_id: CONTAS.mascCompTelefone.id,
      role: 'athlete',
      status: 'active',
    });
  });

  test('A02 credenciais inválidas: desconhecido e senha errada mostram a mesma mensagem genérica', async ({
    page,
  }) => {
    const desconhecido = await entrarNaA02(
      page,
      'ninguem.e2e@siena.invalid',
      'Qualquer!2026',
      MENSAGEM_GENERICA,
    );
    expect(desconhecido).toBe(MENSAGEM_GENERICA);
    expect(new URL(page.url()).pathname).toBe('/login');
    expect(await sessaoAtual(page)).toBeNull();

    const senhaErrada = await entrarNaA02(
      page,
      CONTAS.mascCompTitular.identificador,
      SENHA_ERRADA_IDENTIDADE,
      MENSAGEM_GENERICA,
    );
    expect(senhaErrada).toBe(MENSAGEM_GENERICA);
    expect(senhaErrada).toBe(desconhecido);
    expect(await sessaoAtual(page)).toBeNull();

    // A API responde o mesmo 401 sem identificar a causa, nos dois casos.
    const apiDesconhecido = await loginViaApi(page, 'ninguem.e2e@siena.invalid', 'Qualquer!2026');
    const apiErrada = await loginViaApi(page, CONTAS.mascCompTitular.identificador, SENHA_ERRADA_IDENTIDADE);
    expect(apiDesconhecido.status).toBe(401);
    expect(apiErrada.status).toBe(401);
  });

  test('A03 política de senha: critérios apontados na tela e rejeitados pela API sem gravar', async ({
    page,
    browser,
  }) => {
    const identidade = novaIdentidade('politica');
    await page.goto('/cadastro/acesso');
    await expect(page.getByRole('heading', { name: 'Crie seu acesso' })).toBeVisible();
    await page.getByLabel('E-mail ou telefone').fill(identidade.email);
    await expect(page.getByRole('button', { name: 'Cadastrar com Google' })).toBeVisible();

    const casos: Array<{ senha: string; falta: string }> = [
      { senha: 'e2eatleta!', falta: 'uma letra maiúscula' },
      { senha: 'Eeeatleta!', falta: 'um número' },
      { senha: 'E2eatleta1', falta: 'um símbolo' },
      { senha: 'E2e!1a', falta: 'pelo menos 9 caracteres' },
    ];
    for (const caso of casos) {
      await page.getByLabel('Criar senha').fill(caso.senha);
      await page.getByLabel('Confirmar senha').fill(caso.senha);
      await page.getByRole('button', { name: 'Continuar', exact: true }).click();
      const alerta = alertaNoFormulario(page, 'Continuar');
      await expect(alerta).toBeVisible();
      await expect(alerta).toContainText(`A senha precisa ter ${caso.falta}.`);
      expect(new URL(page.url()).pathname).toBe('/cadastro/acesso');
    }

    await page.getByLabel('Criar senha').fill(identidade.senha);
    await page.getByLabel('Confirmar senha').fill('E2eIdentidade!2027');
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await expect(alertaNoFormulario(page, 'Continuar')).toContainText(
      'As senhas não coincidem.',
    );

    // Direto na API, a submissão fraca é rejeitada e nada fica gravado: o
    // mesmo identificador cadastra logo depois com uma senha válida.
    const contexto = await abrirContexto(browser);
    try {
      const pagina = await contexto.newPage();
      await pagina.goto('/cadastro/acesso');
      const fraca = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/acesso', {
        identifier: identidade.email,
        password: 'fraca',
      });
      expect(fraca.status).toBe(422);
      expect(fraca.codigoErro).toBe('invalid_password');

      const forte = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/acesso', {
        identifier: identidade.email,
        password: identidade.senha,
      });
      expect([200, 201], 'identificador da tentativa fraca não ficou registrado').toContain(forte.status);

      const emUso = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/acesso', {
        identifier: CONTAS.mascCompTitular.identificador,
        password: identidade.senha,
      });
      expect(emUso.status).toBe(409);
      expect(emUso.codigoErro).toBe('identifier_in_use');
    } finally {
      await contexto.close();
    }
  });

  test('cadastro local completo A03 a A06 cria uma pendência visível em B02', async ({
    page,
    paginaAdmin,
  }) => {
    const identidade = novaIdentidade('completo');
    const usuarioID = await cadastrarDescartavelNaUi(page, identidade, 'fem_comp');
    const nomeCategoria = await nomeDaCategoria(page, 'fem_comp');

    // A06 mostra o resumo conferido da própria conta.
    await expect(page.getByText(identidade.nome)).toBeVisible();
    await expect(page.getByText(nomeCategoria).first()).toBeVisible();
    await expect(page.getByText('Em análise')).toBeVisible();

    // B02 (UI e API da mesma sessão admin) tem exatamente esta pendência.
    const fila = await filaDeCadastros(paginaAdmin);
    const minhas = fila.filter((c) => c.user_id === usuarioID);
    expect(minhas).toHaveLength(1);
    expect(minhas[0]).toMatchObject({
      name: identidade.nome,
      category_id: 'fem_comp',
      status: 'pending_approval',
    });

    await irParaB02(paginaAdmin);
    await expect(cartaoDoCadastro(paginaAdmin, identidade.nome)).toBeVisible();
    await expect(
      cartaoDoCadastro(paginaAdmin, identidade.nome).getByText(`Declarou: ${nomeCategoria}`),
    ).toBeVisible();
  });

  test('cadastro: etapa omitida e categoria inválida são rejeitadas sem criar item na fila', async ({
    page,
    paginaAdmin,
    browser,
  }) => {
    // Sem rascunho, GET /api/cadastro/rascunho responde 200 com stage
    // "acesso" (não 401): A04/A05 NÃO redirecionam ao login — orientam a
    // etapa que falta, com alerta escopado ao main e link de retorno.
    await page.goto('/cadastro/dados');
    await expect(alertaNoPrincipal(page)).toHaveText(
      'Comece a etapa de acesso para continuar o cadastro.',
    );
    await expect(page.getByRole('link', { name: 'Voltar ao acesso' })).toHaveAttribute(
      'href',
      '/cadastro/acesso',
    );
    expect(new URL(page.url()).pathname).toBe('/cadastro/dados');

    await page.goto('/cadastro/categoria');
    await expect(alertaNoPrincipal(page)).toHaveText(
      'Conclua a etapa de acesso e os dados do atleta antes da categoria.',
    );
    await expect(page.getByRole('link', { name: 'Voltar ao acesso' })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/cadastro/categoria');

    const identidade = novaIdentidade('omitida');
    const contexto = await abrirContexto(browser);
    try {
      const pagina = await contexto.newPage();
      await pagina.goto('/cadastro/acesso');
      const acesso = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/acesso', {
        identifier: identidade.email,
        secondary_identifier: identidade.telefone,
        password: identidade.senha,
      });
      expect([200, 201]).toContain(acesso.status);

      const semDados = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/categoria', {
        category_id: 'masc_comp',
      });
      expect(semDados.status).toBe(409);
      expect(semDados.codigoErro).toBe('incomplete_step');

      const dados = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/dados', {
        name: identidade.nome,
        birth_date: identidade.nascimento,
        primary_position: identidade.posicaoPrincipal,
        secondary_position: identidade.posicaoSecundaria,
        jersey_number: Number(identidade.numeroDaCamisa),
      });
      expect([200, 201]).toContain(dados.status);

      const invalida = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/categoria', {
        category_id: 'categoria_inexistente',
      });
      expect(invalida.status).toBe(422);
      expect(invalida.codigoErro).toBe('invalid_category');

      // Nada entrou na fila pelas duas rejeições.
      const filaAntes = await filaDeCadastros(paginaAdmin);
      expect(filaAntes.some((c) => c.name === identidade.nome)).toBe(false);

      // O rascunho sobrevive às rejeições: a confirmação válida conclui.
      const valida = await lerJsonIdentidade(pagina, 'POST', '/api/cadastro/categoria', {
        category_id: 'masc_base',
      });
      expect([200, 201]).toContain(valida.status);
      const filaDepois = await filaDeCadastros(paginaAdmin);
      expect(filaDepois.filter((c) => c.name === identidade.nome)).toHaveLength(1);
    } finally {
      await contexto.close();
    }
  });

  test('cadastro: reenvio da confirmação e identificador em uso preservam um único cadastro', async ({
    page,
    paginaAdmin,
    browser,
  }) => {
    const identidade = novaIdentidade('reenvio');
    const usuarioID = await cadastrarDescartavelNaUi(page, identidade, 'masc_comp');

    // Reenviar a mesma confirmação devolve a conta criada, sem duplicar.
    const reenvio = await lerJsonIdentidade(page, 'POST', '/api/cadastro/categoria', {
      category_id: 'masc_comp',
    });
    expect(reenvio.status).toBe(200);
    const fila = await filaDeCadastros(paginaAdmin);
    expect(fila.filter((c) => c.user_id === usuarioID)).toHaveLength(1);

    // Outro fluxo com o identificador já registrado é barrado em A03.
    const contexto = await abrirContexto(browser);
    try {
      const pagina = await contexto.newPage();
      await pagina.goto('/cadastro/acesso');
      await pagina.getByLabel('E-mail ou telefone').fill(identidade.email);
      await pagina.getByLabel('Criar senha').fill(identidade.senha);
      await pagina.getByLabel('Confirmar senha').fill(identidade.senha);
      await pagina.getByRole('button', { name: 'Continuar', exact: true }).click();
      await expect(alertaNoFormulario(pagina, 'Continuar')).toContainText(
        'Este e-mail ou telefone já está registrado. Entre para continuar.',
      );
      expect(new URL(pagina.url()).pathname).toBe('/cadastro/acesso');
    } finally {
      await contexto.close();
    }

    const filaFinal = await filaDeCadastros(paginaAdmin);
    expect(filaFinal.filter((c) => c.user_id === usuarioID)).toHaveLength(1);
  });

  test('A06 pendente: rotas do atleta ativo redirecionam e a API nega com 403', async ({
    abrirPaginaDe,
  }) => {
    const pendente = await abrirPaginaDe('mascCompPendente');
    await expect(
      pendente.pagina.getByRole('heading', { name: 'Cadastro enviado!' }),
    ).toBeVisible();
    await expect(
      pendente.pagina.getByRole('link', { name: 'Errei minha categoria · editar' }),
    ).toBeVisible();
    await expect(pendente.pagina.getByRole('button', { name: 'Sair da conta' })).toBeVisible();

    for (const rota of ['/inicio', '/agenda']) {
      await pendente.pagina.goto(rota);
      await pendente.pagina.waitForURL('**/cadastro/em-analise');
    }

    const cobrancas = await lerJsonIdentidade(pendente.pagina, 'GET', '/api/atleta/cobrancas');
    expect(cobrancas.status).toBe(403);
    const clube = await lerJsonIdentidade(pendente.pagina, 'GET', '/api/atleta/clube/membros');
    expect(clube.status).toBe(403);
  });

  test('A06 corrigir categoria atualiza a mesma solicitação na fila', async ({ page, paginaAdmin }) => {
    const identidade = novaIdentidade('corrigir');
    const usuarioID = await cadastrarDescartavelNaUi(page, identidade, 'masc_comp');

    await page.getByRole('link', { name: 'Errei minha categoria · editar' }).click();
    await page.waitForURL('**/cadastro/categoria?editar=1');
    await selecionarCategoriaUi(page, 'fem_base');
    await page.getByRole('button', { name: 'Salvar correção' }).click();
    await page.waitForURL('**/cadastro/em-analise');
    await expect(page.getByText('Feminino Base').first()).toBeVisible();

    const fila = await filaDeCadastros(paginaAdmin);
    const minhas = fila.filter((c) => c.user_id === usuarioID);
    expect(minhas).toHaveLength(1);
    expect(minhas[0]).toMatchObject({ category_id: 'fem_base', status: 'pending_approval' });
    expect(await sessaoAtual(page)).toMatchObject({ status: 'pending_approval' });
  });

  test('A06 sair encerra a sessão e o próximo login volta a A06', async ({ page }) => {
    const identidade = novaIdentidade('sair');
    await cadastrarDescartavelNaUi(page, identidade, 'masc_base');

    await page.getByRole('button', { name: 'Sair da conta' }).click();
    await page.waitForURL(
      (url) => url.pathname === '/',
    );
    await expect(
      page.getByRole('heading', { name: 'Seu time inteiro na palma da mão.' }),
    ).toBeVisible();
    expect(await sessaoAtual(page)).toBeNull();

    await page.goto('/login');
    await page.getByLabel('E-mail ou telefone').fill(identidade.email);
    await page.getByLabel('Senha', { exact: true }).fill(identidade.senha);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.waitForURL('**/cadastro/em-analise');
    await expect(page.getByRole('heading', { name: 'Cadastro enviado!' })).toBeVisible();
  });

  test('B02 aprovar com a categoria revisada ativa a conta e libera a sessão para Início', async ({
    page,
    paginaAdmin,
  }) => {
    const identidade = novaIdentidade('aprovar');
    const usuarioID = await cadastrarDescartavelNaUi(page, identidade, 'masc_comp');

    // A categoria revisada pelo titular em A05 é a que o admin vê e aprova.
    await page.getByRole('link', { name: 'Errei minha categoria · editar' }).click();
    await page.waitForURL('**/cadastro/categoria?editar=1');
    await selecionarCategoriaUi(page, 'fem_comp');
    await page.getByRole('button', { name: 'Salvar correção' }).click();
    await page.waitForURL('**/cadastro/em-analise');

    // Pendente não lê a caixa de avisos: a guarda de ativo responde 403.
    const antes = await lerJsonIdentidade(page, 'GET', '/api/notificacoes');
    expect(antes.status).toBe(403);

    await irParaB02(paginaAdmin);
    await expect(
      cartaoDoCadastro(paginaAdmin, identidade.nome).getByText('Declarou: Feminino Competição'),
    ).toBeVisible();
    const decisao = await decidirNaB02(paginaAdmin, identidade.nome, usuarioID, 'aprovar');
    expect(decisao.status).toBe(200);
    expect(decisao.corpo).toMatchObject({ status: 'active', category_id: 'fem_comp' });
    await expect(cartaoDoCadastro(paginaAdmin, identidade.nome)).toBeHidden();

    // A sessão emitida na análise continua válida e A06 encaminha a Início.
    await page.goto('/cadastro/em-analise');
    await page.waitForURL('**/inicio');
    expect(await sessaoAtual(page)).toMatchObject({
      user_id: usuarioID,
      role: 'athlete',
      status: 'active',
    });

    // Primeira ativação: exatamente um aviso de boas-vindas; repetir a
    // aprovação é conflito e não duplica o aviso.
    expect(await contarAvisosDeBoasVindas(page)).toBe(1);
    const repeticao = await lerJsonIdentidade(
      paginaAdmin,
      'POST',
      `/api/admin/cadastros/${usuarioID}/aprovar`,
      { revision: Number(decisao.corpo.revision ?? 0) },
    );
    expect(repeticao.status).toBe(409);
    expect(await contarAvisosDeBoasVindas(page)).toBe(1);

    const fila = await filaDeCadastros(paginaAdmin);
    expect(fila.some((c) => c.user_id === usuarioID)).toBe(false);
  });

  test('B02 reclassificar mantém pendente, revoga a sessão anterior e não gera boas-vindas', async ({
    page,
    paginaAdmin,
  }) => {
    const identidade = novaIdentidade('reclassificar');
    const usuarioID = await cadastrarDescartavelNaUi(page, identidade, 'masc_comp');
    expect(await sessaoAtual(page)).toMatchObject({ status: 'pending_approval' });

    await irParaB02(paginaAdmin);
    const decisao = await decidirNaB02(paginaAdmin, identidade.nome, usuarioID, 'alterar', {
      categoriaNome: 'Feminino Competição',
    });
    expect(decisao.status).toBe(200);
    expect(decisao.corpo).toMatchObject({ status: 'pending_approval', category_id: 'fem_comp' });

    // A sessão anterior deixa de autorizar: releitura vira login.
    expect(await sessaoAtual(page)).toBeNull();
    await page.goto('/cadastro/em-analise');
    await page.waitForURL('**/login');

    // Nova sessão mostra a mesma solicitação já reclassificada em A06 e na fila.
    await page.getByLabel('E-mail ou telefone').fill(identidade.email);
    await page.getByLabel('Senha', { exact: true }).fill(identidade.senha);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.waitForURL('**/cadastro/em-analise');
    await expect(page.getByText('Feminino Competição').first()).toBeVisible();

    const fila = await filaDeCadastros(paginaAdmin);
    expect(fila.filter((c) => c.user_id === usuarioID)).toHaveLength(1);
    expect(fila.find((c) => c.user_id === usuarioID)).toMatchObject({ category_id: 'fem_comp' });

    // Reclassificar não publica boas-vindas: ao aprovar em seguida, a caixa
    // do titular tem exatamente o aviso da ativação.
    const atual = fila.find((c) => c.user_id === usuarioID);
    const aprovacao = await lerJsonIdentidade(
      paginaAdmin,
      'POST',
      `/api/admin/cadastros/${usuarioID}/aprovar`,
      { revision: atual?.revision },
    );
    expect(aprovacao.status).toBe(200);
    await page.goto('/cadastro/em-analise');
    await page.waitForURL('**/inicio');
    expect(await contarAvisosDeBoasVindas(page)).toBe(1);
  });

  test('B02 recusa bloqueia e liberação explícita devolve o acesso em nova sessão', async ({
    page,
    paginaAdmin,
    browser,
  }) => {
    const identidade = novaIdentidade('recusa');
    const usuarioID = await cadastrarDescartavelNaUi(page, identidade, 'masc_comp');

    await irParaB02(paginaAdmin);
    const recusa = await decidirNaB02(paginaAdmin, identidade.nome, usuarioID, 'recusar', {
      motivo: 'Documento ilegível E2E',
    });
    expect(recusa.status).toBe(200);
    expect(recusa.corpo).toMatchObject({ status: 'rejected' });
    await expect(cartaoDoCadastro(paginaAdmin, identidade.nome)).toBeHidden();

    // A recusa revoga a sessão anterior e bloqueia o login com credenciais
    // válidas, sem criar outra pendência para a mesma identidade.
    expect(await sessaoAtual(page)).toBeNull();
    const contextoRecusado = await abrirContexto(browser);
    try {
      const paginaRecusada = await contextoRecusado.newPage();
      const mensagem = await entrarNaA02(
        paginaRecusada,
        identidade.email,
        identidade.senha,
        MENSAGEM_RECUSADA,
      );
      expect(mensagem).toBe(MENSAGEM_RECUSADA);
      expect(await sessaoAtual(paginaRecusada)).toBeNull();
      const api = await loginViaApi(paginaRecusada, identidade.email, identidade.senha);
      expect(api.status).toBe(403);
      expect(api.codigoErro).toBe('account_rejected');
    } finally {
      await contextoRecusado.close();
    }

    const pendentes = await filaDeCadastros(paginaAdmin);
    expect(pendentes.some((c) => c.user_id === usuarioID)).toBe(false);
    const recusados = await filaDeCadastros(paginaAdmin, 'rejected');
    expect(recusados.filter((c) => c.user_id === usuarioID)).toHaveLength(1);

    // A área de recusados mostra o motivo e libera na categoria confirmada.
    await paginaAdmin.getByRole('button', { name: 'Contas recusadas' }).click();
    await expect(cartaoDoCadastro(paginaAdmin, identidade.nome)).toBeVisible();
    await expect(
      cartaoDoCadastro(paginaAdmin, identidade.nome).getByText('Documento ilegível E2E'),
    ).toBeVisible();
    const liberacao = await decidirNaB02(paginaAdmin, identidade.nome, usuarioID, 'liberar', {
      categoriaNome: 'Feminino Base',
    });
    expect(liberacao.status).toBe(200);
    expect(liberacao.corpo).toMatchObject({ status: 'active', category_id: 'fem_base' });

    const recusadosDepois = await filaDeCadastros(paginaAdmin, 'rejected');
    expect(recusadosDepois.some((c) => c.user_id === usuarioID)).toBe(false);

    // Só uma nova sessão entra, já ativa e na Home.
    const novaSessao = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
    try {
      await novaSessao.pagina.waitForURL('**/inicio');
      expect(await sessaoAtual(novaSessao.pagina)).toMatchObject({
        user_id: usuarioID,
        status: 'active',
      });
      expect(await contarAvisosDeBoasVindas(novaSessao.pagina)).toBe(1);
    } finally {
      await novaSessao.contexto.close();
    }
  });

  test('B02 decisão desatualizada ou duplicada pede atualização e preserva a decisão vencedora', async ({
    page,
    paginaAdmin,
    abrirPaginaDe,
  }) => {
    const identidade = novaIdentidade('desatualizada');
    const usuarioID = await cadastrarDescartavelNaUi(page, identidade, 'masc_base');

    // Admin 1 abre a ficha; admin 2 decide primeiro com a revisão atual.
    await irParaB02(paginaAdmin);
    await cartaoDoCadastro(paginaAdmin, identidade.nome)
      .getByRole('button', { name: 'Aprovar', exact: true })
      .click();
    await expect(paginaAdmin.getByRole('button', { name: 'Confirmar aprovação' })).toBeVisible();

    const segundoAdmin = await abrirPaginaDe('admin2');
    await irParaB02(segundoAdmin.pagina);
    const vencedora = await decidirNaB02(segundoAdmin.pagina, identidade.nome, usuarioID, 'aprovar');
    expect(vencedora.status).toBe(200);
    expect(vencedora.corpo).toMatchObject({ status: 'active' });

    // A confirmação com a revisão vencida recebe o conflito na própria folha.
    await paginaAdmin.getByRole('button', { name: 'Confirmar aprovação' }).click();
    const dialogoDeAprovacao = paginaAdmin.getByRole('dialog', { name: 'Aprovar cadastro' });
    await expect(alertaNoDialogo(paginaAdmin, 'Aprovar cadastro')).toContainText(
      'A ficha do cadastro mudou desde a abertura.',
    );
    await dialogoDeAprovacao.getByRole('button', { name: 'Atualizar ficha' }).click();
    await expect(cartaoDoCadastro(paginaAdmin, identidade.nome)).toBeHidden();

    // Persistido: uma única decisão (ativa), sem fila de pendentes duplicada.
    const fila = await filaDeCadastros(paginaAdmin);
    expect(fila.some((c) => c.user_id === usuarioID)).toBe(false);
    await page.goto('/cadastro/em-analise');
    await page.waitForURL('**/inicio');
    expect(await sessaoAtual(page)).toMatchObject({ user_id: usuarioID, status: 'active' });
  });

  test('A05 edição concorrente com a aprovação preserva a decisão do admin', async ({
    page,
    paginaAdmin,
  }) => {
    const identidade = novaIdentidade('concorrente');
    const usuarioID = await cadastrarDescartavelNaUi(page, identidade, 'fem_comp');

    await page.getByRole('link', { name: 'Errei minha categoria · editar' }).click();
    await page.waitForURL('**/cadastro/categoria?editar=1');
    await selecionarCategoriaUi(page, 'fem_base');

    // A decisão administrativa encerra a análise antes do salvamento.
    const fila = await filaDeCadastros(paginaAdmin);
    const cadastro = fila.find((c) => c.user_id === usuarioID);
    expect(cadastro, 'cadastro descartável na fila').toBeTruthy();
    const aprovacao = await lerJsonIdentidade(
      paginaAdmin,
      'POST',
      `/api/admin/cadastros/${usuarioID}/aprovar`,
      { revision: cadastro?.revision },
    );
    expect(aprovacao.status).toBe(200);
    expect(aprovacao.corpo).toMatchObject({ status: 'active', category_id: 'fem_comp' });

    const respostaSalvar = page.waitForResponse(
      (r) => r.url().includes('/api/cadastro/categoria') && r.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: 'Salvar correção' }).click();
    const resolvida = await respostaSalvar;
    expect(resolvida.status()).toBe(409);

    // O app encaminha pelo status resultante e a categoria decidida fica.
    await page.waitForURL('**/inicio');
    expect(await sessaoAtual(page)).toMatchObject({ user_id: usuarioID, status: 'active' });
    const filaFinal = await filaDeCadastros(paginaAdmin);
    expect(filaFinal.some((c) => c.user_id === usuarioID)).toBe(false);
  });

  test('B02 filtro por categoria a partir do B01 recorta a fila e o filtro inválido recebe 422', async ({
    paginaAdmin,
  }) => {
    await paginaAdmin.goto('/admin');
    await expect(paginaAdmin.getByRole('heading', { name: 'Painel' })).toBeVisible();
    const atalho = paginaAdmin.locator('a[href^="/admin/cadastros?category_id="]');
    await expect(atalho).toBeVisible();

    const grupoCategorias = paginaAdmin.getByRole('group', { name: 'Categorias' });
    await grupoCategorias.getByRole('button', { name: 'Feminino Competição' }).click();
    await expect(paginaAdmin.locator('a[href="/admin/cadastros?category_id=fem_comp"]')).toBeVisible();
    await atalho.click();
    await paginaAdmin.waitForURL('**/admin/cadastros?category_id=fem_comp');
    await expect(paginaAdmin.getByText('Fila de Feminino Competição')).toBeVisible();
    await expect(cartaoDoCadastro(paginaAdmin, 'Pendente Fem Comp')).toBeVisible();
    await expect(cartaoDoCadastro(paginaAdmin, 'Pedro Pendente Masc Comp')).toBeHidden();

    // Sem filtro, a consulta continua devolvendo todas as pendências.
    const todos = await filaDeCadastros(paginaAdmin);
    expect(todos.some((c) => c.name === 'Pendente Fem Comp')).toBe(true);
    expect(todos.some((c) => c.name === 'Pedro Pendente Masc Comp')).toBe(true);

    const invalido = await lerJsonIdentidade(
      paginaAdmin,
      'GET',
      '/api/admin/cadastros?status=pending_approval&category_id=categoria_inexistente',
    );
    expect(invalido.status).toBe(422);

    // A troca no seletor compartilhado de B02 recorta sem sair da tela.
    await paginaAdmin
      .getByRole('group', { name: 'Categorias' })
      .getByRole('button', { name: 'Masculino Competição' })
      .click();
    await expect(paginaAdmin.getByText('Fila de Masculino Competição')).toBeVisible();
    await expect(cartaoDoCadastro(paginaAdmin, 'Pedro Pendente Masc Comp')).toBeVisible();
    await expect(cartaoDoCadastro(paginaAdmin, 'Pendente Fem Comp')).toBeHidden();

    // A gestão de recusados continua localizando contas com o motivo.
    await paginaAdmin.getByRole('button', { name: 'Contas recusadas' }).click();
    await expect(cartaoDoCadastro(paginaAdmin, 'Rui Recusado Masc Comp')).toBeVisible();
    await expect(
      cartaoDoCadastro(paginaAdmin, 'Rui Recusado Masc Comp').getByText(
        'Cadastro ficticio recusado na massa E2E',
      ),
    ).toBeVisible();
  });

  test('papéis em B01/B02: visitante, atleta, coach e admin inativo são negados; admin ativo acessa', async ({
    paginaVisitante,
    abrirPaginaDe,
    paginaCoach,
    paginaAdmin,
    browser,
  }) => {
    // Visitante: página volta ao login e a API responde 401 sem sessão.
    await paginaVisitante.goto('/admin/cadastros');
    await paginaVisitante.waitForURL('**/login');
    expect((await lerJsonIdentidade(paginaVisitante, 'GET', '/api/admin/painel')).status).toBe(401);
    expect((await lerJsonIdentidade(paginaVisitante, 'GET', '/api/admin/cadastros')).status).toBe(401);

    // Atleta ativo: a guarda do layout o devolve à entrada e de lá a Início;
    // a API administrativa responde 403 à sessão válida sem permissão.
    const atleta = await abrirPaginaDe('mascCompTitular');
    await atleta.pagina.goto('/admin/cadastros');
    await atleta.pagina.waitForURL('**/inicio');
    expect((await lerJsonIdentidade(atleta.pagina, 'GET', '/api/admin/cadastros')).status).toBe(403);
    expect((await lerJsonIdentidade(atleta.pagina, 'GET', '/api/admin/painel')).status).toBe(403);

    // Coach: autenticado mas sem área administrativa; a tentativa de decisão
    // direta recebe 403 e a solicitação da fila fica intacta.
    const filaAntes = await filaDeCadastros(paginaAdmin);
    const alvo = filaAntes.find((c) => c.user_id === CONTAS.mascCompPendente.id);
    expect(alvo, 'pendência da massa para a tentativa do coach').toBeTruthy();
    await paginaCoach.goto('/admin/cadastros');
    await paginaCoach.waitForURL((url) => url.pathname === '/');
    await expect(paginaCoach.getByText('Sua sessão está ativa.')).toBeVisible();
    await expect(paginaCoach.getByRole('button', { name: 'Sair da conta' })).toBeVisible();
    expect((await lerJsonIdentidade(paginaCoach, 'GET', '/api/admin/cadastros')).status).toBe(403);
    const tentativaCoach = await lerJsonIdentidade(
      paginaCoach,
      'POST',
      `/api/admin/cadastros/${CONTAS.mascCompPendente.id}/aprovar`,
      { revision: alvo?.revision },
    );
    expect(tentativaCoach.status).toBe(403);
    const cadastroRecuperacaoCoach = await lerJsonIdentidade(
      paginaCoach,
      'POST',
      `/api/admin/cadastros/${CONTAS.mascCompPendente.id}/recuperacao`,
      {},
    );
    expect(cadastroRecuperacaoCoach.status).toBe(403);
    const filaDepois = await filaDeCadastros(paginaAdmin);
    expect(filaDepois.find((c) => c.user_id === CONTAS.mascCompPendente.id)).toMatchObject({
      revision: alvo?.revision,
      category_id: alvo?.category_id,
      status: 'pending_approval',
    });

    // Admin inativo: autentica, mas B01/B02 e a API administrativa barram.
    const contextoInativo = await abrirContexto(browser);
    try {
      const paginaInativa = await contextoInativo.newPage();
      await paginaInativa.goto('/login');
      const login = await loginViaApi(
        paginaInativa,
        CONTAS.adminInativo.identificador,
        CONTAS.adminInativo.senha,
      );
      expect(login.status).toBe(200);
      expect(await sessaoAtual(paginaInativa)).toMatchObject({
        role: 'admin',
        status: 'pending_approval',
      });
      await paginaInativa.goto('/admin/cadastros');
      await paginaInativa.waitForURL((url) => url.pathname === '/');
      await expect(paginaInativa.getByText('Sua sessão está ativa.')).toBeVisible();
      expect((await lerJsonIdentidade(paginaInativa, 'GET', '/api/admin/painel')).status).toBe(403);
      expect((await lerJsonIdentidade(paginaInativa, 'GET', '/api/admin/cadastros')).status).toBe(403);
    } finally {
      await contextoInativo.close();
    }

    // Admin ativo autorizado: B01 e B02 abrem com a fila real.
    await paginaAdmin.goto('/admin');
    await expect(paginaAdmin.getByRole('heading', { name: 'Painel' })).toBeVisible();
    await irParaB02(paginaAdmin);
  });

  test('sessão: login de atleta e de admin vale 30 dias no navegador', async ({
    browser,
    paginaAdmin,
  }) => {
    const exigirTrintaDias = async (pagina: Page) => {
      const cookies = await pagina.context().cookies(pagina.url());
      const validade = cookies.find((c) => c.name === 'siena_sessao')?.expires ?? -1;
      const dias = (validade - Date.now() / 1000) / 86_400;
      expect(dias).toBeGreaterThan(29.9);
      expect(dias).toBeLessThanOrEqual(30.01);
    };

    await exigirTrintaDias(paginaAdmin);
    const sessao = await abrirSessaoComCredenciais(
      browser,
      CONTAS.mascCompTitular.identificador,
      SENHA_ATLETA_E2E,
    );
    try {
      await exigirTrintaDias(sessao.pagina);
    } finally {
      await sessao.contexto.close();
    }
  });

  test('sessão: cookie HttpOnly Lax Path=/, logout pela origem encerra e origem inválida não altera', async ({
    browser,
  }) => {
    const sessao = await abrirSessaoComCredenciais(
      browser,
      CONTAS.mascCompTitular.identificador,
      SENHA_ATLETA_E2E,
    );
    try {
      const { pagina, contexto } = sessao;
      const usuarioID = CONTAS.mascCompTitular.id;
      expect(await sessaoAtual(pagina)).toMatchObject({ user_id: usuarioID, status: 'active' });

      const cookies = await contexto.cookies(pagina.url());
      const cookieSessao = cookies.find((c) => c.name === 'siena_sessao');
      expect(cookieSessao, 'cookie siena_sessao presente no contexto').toBeTruthy();
      expect(cookieSessao).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

      // A resposta da API de sessão é privada e fora de cache compartilhado.
      const cacheControl = await pagina.evaluate(async () => {
        const resposta = await fetch('/api/auth/session', { credentials: 'same-origin' });
        return resposta.headers.get('cache-control') ?? '';
      });
      expect(cacheControl).toContain('no-store');

      // Mutação sem Origin e com origem de outro site: 403 e sessão intacta.
      const base = baseUrlDaExecucao();
      const semOrigem = await contexto.request.post(`${base}/api/auth/logout`, { data: {} });
      expect(semOrigem.status()).toBe(403);
      const origemAlheia = await contexto.request.post(`${base}/api/auth/logout`, {
        data: {},
        headers: { Origin: 'https://fora-do-app.invalid' },
      });
      expect(origemAlheia.status()).toBe(403);
      expect(await sessaoAtual(pagina)).toMatchObject({ user_id: usuarioID, status: 'active' });

      // Pela origem do app, o logout encerra e a sessão seguinte é recusada.
      const logout = await lerJsonIdentidade(pagina, 'POST', '/api/auth/logout', {});
      expect(logout.status).toBe(204);
      expect(await sessaoAtual(pagina)).toBeNull();
      const protegida = await lerJsonIdentidade(pagina, 'GET', '/api/cadastro/em-analise');
      expect(protegida.status).toBe(401);
    } finally {
      await sessao.contexto.close();
    }
  });

  test('A02 Login preserva regra vigente com visual do Stitch', async ({ paginaVisitante }) => {
    await paginaVisitante.goto('/login');
    await expect(paginaVisitante.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
    const identificador = paginaVisitante.getByLabel('E-mail ou telefone');
    await expect(identificador).toBeVisible();
    await expect(paginaVisitante.getByLabel('Senha', { exact: true })).toBeVisible();
    await expect(paginaVisitante.getByRole('checkbox')).toHaveCount(0);
    await expect(paginaVisitante.getByText('Manter conectado')).toHaveCount(0);
    await expect(paginaVisitante.getByRole('link', { name: 'Esqueci minha senha' })).toHaveAttribute(
      'href',
      '/recuperar-senha',
    );
    const entrar = paginaVisitante.getByRole('button', { name: 'Entrar', exact: true });
    await expect(entrar).toBeVisible();
    const caixaEntrar = await entrar.boundingBox();
    expect(caixaEntrar?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expect(paginaVisitante.getByRole('button', { name: 'Continuar com Google' })).toBeVisible();
    await expect(
      paginaVisitante.getByText(/Ao continuar você aceita os Termos e a Política de Privacidade\./),
    ).toBeVisible();
    await identificador.fill(CONTAS.mascCompTitular.identificador);
    await expect(identificador).toHaveValue(CONTAS.mascCompTitular.identificador);
    await identificador.fill(CONTAS.mascCompTelefone.identificador);
    await expect(identificador).toHaveValue(CONTAS.mascCompTelefone.identificador);
  });

  test('A04, A05 e A06 preservam campos vigentes com visual do Stitch', async ({ page }) => {
    const identidade = novaIdentidade('stitch-cadastro');
    await page.goto('/cadastro/acesso');
    await expect(page.getByRole('heading', { name: 'Crie seu acesso' })).toBeVisible();
    await expect(page.getByLabel('E-mail ou telefone')).toBeVisible();
    await expect(page.getByLabel('Segundo contato (opcional)')).toBeVisible();
    await expect(page.getByLabel('Criar senha')).toBeVisible();
    await expect(page.getByLabel('Confirmar senha')).toBeVisible();
    await page.getByLabel('E-mail ou telefone').fill(identidade.email);
    // O segundo contato fica em branco: é opcional na regra vigente.
    await page.getByLabel('Criar senha').fill(identidade.senha);
    await page.getByLabel('Confirmar senha').fill(identidade.senha);
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await page.waitForURL('**/cadastro/dados');
    await expect(page.getByRole('heading', { name: 'Conte quem é você' })).toBeVisible();
    await expect(page.getByLabel('Data de nascimento')).toHaveAttribute('placeholder', 'dd/mm/aaaa');
    await expect(page.getByLabel('Posição principal')).toBeVisible();
    await expect(page.getByLabel('Posição secundária (opcional)')).toBeVisible();
    await expect(page.getByLabel('Número da camisa (opcional)')).toBeVisible();
    await preencherDadosUi(page, identidade);

    const rascunho = await lerJsonIdentidade(page, 'GET', '/api/cadastro/rascunho');
    expect(rascunho.status).toBe(200);
    expect(rascunho.corpo as Record<string, unknown>).toMatchObject({
      name: identidade.nome,
      birth_date: identidade.nascimento,
      primary_position: identidade.posicaoPrincipal,
      secondary_position: identidade.posicaoSecundaria,
      jersey_number: Number(identidade.numeroDaCamisa),
    });

    await expect(page.getByRole('button', { name: 'Competição', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Base', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Masculino', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Feminino', exact: true })).toBeVisible();
    const nomeMascComp = await selecionarCategoriaUi(page, 'masc_comp');
    await expect(page.getByRole('button', { name: 'Enviar para aprovação' })).toBeVisible();
    await page.getByRole('button', { name: 'Enviar para aprovação' }).click();
    await page.waitForURL('**/cadastro/em-analise');
    await expect(page.getByRole('heading', { name: 'Cadastro enviado!' })).toBeVisible();
    await expect(page.getByText('Resumo', { exact: true })).toBeVisible();
    await expect(page.getByText(identidade.nome)).toBeVisible();
    await expect(page.getByText(nomeMascComp).first()).toBeVisible();
    await expect(page.getByText('Em análise')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Errei minha categoria · editar' })).toHaveAttribute(
      'href',
      '/cadastro/categoria?editar=1',
    );
    await expect(page.getByRole('button', { name: 'Sair da conta' })).toBeVisible();

    await page.getByRole('link', { name: 'Errei minha categoria · editar' }).click();
    await page.waitForURL('**/cadastro/categoria?editar=1');
    await expect(page.getByRole('button', { name: 'Salvar correção' })).toBeVisible();
    await selecionarCategoriaUi(page, 'fem_base');
    await page.getByRole('button', { name: 'Salvar correção' }).click();
    await page.waitForURL('**/cadastro/em-analise');
    await expect(page.getByText('Feminino Base').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sair da conta' })).toBeVisible();

    await page.getByRole('button', { name: 'Sair da conta' }).click();
    await page.waitForURL((url) => url.pathname === '/');
    await expect(
      page.getByRole('heading', { name: 'Seu time inteiro na palma da mão.' }),
    ).toBeVisible();
    expect(await sessaoAtual(page)).toBeNull();
  });

  test('A20 preserva recuperação assistida com visual do Stitch', async ({ paginaVisitante }) => {
    await paginaVisitante.goto('/recuperar-senha');
    await expect(paginaVisitante.getByRole('heading', { name: 'Recuperar senha' })).toBeVisible();
    await expect(
      paginaVisitante.getByRole('link', { name: 'Voltar ao login' }).first(),
    ).toHaveAttribute('href', '/login');
    await expect(
      paginaVisitante.getByRole('heading', { name: 'Fale com a administração' }),
    ).toBeVisible();
    await expect(paginaVisitante.getByText(/atendimento do clube/i).first()).toBeVisible();
    await expect(paginaVisitante.getByText(/30 minutos/).first()).toBeVisible();
    await expect(paginaVisitante.getByText(/uso único/).first()).toBeVisible();
    await expect(paginaVisitante.locator('input')).toHaveCount(0);
    await expect(paginaVisitante.getByLabel('Nova senha')).toHaveCount(0);
    await expect(paginaVisitante.getByText(/WhatsApp/i)).toHaveCount(0);
    await expect(paginaVisitante.getByRole('button', { name: /código/i })).toHaveCount(0);
  });

  test.describe('A20 recuperação assistida', () => {
  test('A20 emissão reservada: atleta e coach recebem 403 e as credenciais ficam intactas', async ({
    paginaVisitante,
    paginaCoach,
    browser,
  }) => {
    const identidade = novaIdentidade('emissao');
    const usuarioID = await cadastrarDescartavelViaApi(paginaVisitante, identidade, 'fem_base');

    const doCoach = await lerJsonIdentidade(
      paginaCoach,
      'POST',
      `/api/admin/cadastros/${usuarioID}/recuperacao`,
      {},
    );
    expect(doCoach.status).toBe(403);

    const sessaoAtleta = await abrirSessaoComCredenciais(browser, identidade.email, identidade.senha);
    try {
      const doAtleta = await lerJsonIdentidade(
        sessaoAtleta.pagina,
        'POST',
        `/api/admin/cadastros/${usuarioID}/recuperacao`,
        {},
      );
      expect(doAtleta.status).toBe(403);
    } finally {
      await sessaoAtleta.contexto.close();
    }

    const doVisitante = await lerJsonIdentidade(
      paginaVisitante,
      'POST',
      `/api/admin/cadastros/${usuarioID}/recuperacao`,
      {},
    );
    // A página do visitante guarda a sessão da conta criada pela API; a
    // emissão sem sessão é conferida no contexto novo logo abaixo.
    expect([401, 403]).toContain(doVisitante.status);

    const contexto = await abrirContexto(browser);
    try {
      const pagina = await contexto.newPage();
      await pagina.goto('/login');
      const semSessao = await lerJsonIdentidade(
        pagina,
        'POST',
        `/api/admin/cadastros/${usuarioID}/recuperacao`,
        {},
      );
      expect(semSessao.status).toBe(401);

      // Nenhuma emissão negada tocou a credencial existente.
      const login = await loginViaApi(pagina, identidade.email, identidade.senha);
      expect(login.status).toBe(200);
    } finally {
      await contexto.close();
    }
  });

  test('A20 recuperação assistida: emissão do admin redefine, revoga sessões e rejeita reuso e substituição', async ({
    page,
    paginaAdmin,
    browser,
  }) => {
    const identidade = novaIdentidade('recuperacao');
    await cadastrarDescartavelNaUi(page, identidade, 'masc_comp');

    // Sem link, A20 só orienta o contato manual com a administração.
    const contextoTitular = await abrirContexto(browser);
    const paginaTitular = await contextoTitular.newPage();
    await paginaTitular.goto('/login');
    const loginTitular = await loginViaApi(paginaTitular, identidade.email, identidade.senha);
    expect(loginTitular.status).toBe(200);

    const contextoVisitante = await abrirContexto(browser);
    const paginaVisitanteLocal = await contextoVisitante.newPage();
    try {
      await paginaVisitanteLocal.goto('/recuperar-senha');
      await expect(
        paginaVisitanteLocal.getByRole('heading', { name: 'Recuperar senha' }),
      ).toBeVisible();
      await expect(paginaVisitanteLocal.getByText('Fale com a administração')).toBeVisible();
      await expect(paginaVisitanteLocal.getByText(/30 minutos/)).toBeVisible();
      await expect(paginaVisitanteLocal.getByLabel('Nova senha')).toHaveCount(0);

      // O admin localiza a conta em B02 e gera o link pela folha real. O
      // resultado é o menor contêiner da conta (nome, status e a única ação
      // "Recuperar acesso") logo após o formulário de busca — nunca um div
      // genérico que também casa a lista inteira da fila.
      await irParaB02(paginaAdmin);
      await paginaAdmin.getByLabel('E-mail ou telefone').fill(identidade.email);
      await paginaAdmin.getByRole('button', { name: 'Buscar', exact: true }).click();
      const resultadoBusca = resultadoDaBuscaDeConta(paginaAdmin);
      await expect(resultadoBusca.getByText(identidade.nome, { exact: true })).toBeVisible();
      await expect(resultadoBusca.getByText('Aguardando aprovação')).toBeVisible();
      await resultadoBusca.getByRole('button', { name: 'Recuperar acesso' }).click();
      await expect(paginaAdmin.getByRole('button', { name: 'Gerar link de recuperação' })).toBeVisible();
      await paginaAdmin.getByRole('button', { name: 'Gerar link de recuperação' }).click();
      const campoLink = paginaAdmin.getByLabel('Link de recuperação');
      await expect(campoLink).toBeVisible();
      const link1 = await campoLink.inputValue();
      expect(link1).toContain('#acesso=');

      const consumir = async (link: string, senhaNova: string) => {
        await paginaVisitanteLocal.goto(link);
        await expect(
          paginaVisitanteLocal.getByRole('heading', { name: 'Nova senha' }),
        ).toBeVisible();
        expect(paginaVisitanteLocal.url()).not.toContain('acesso=');
        await paginaVisitanteLocal.getByLabel('Nova senha').fill(senhaNova);
        await paginaVisitanteLocal.getByRole('button', { name: 'Salvar nova senha' }).click();
      };

      // Senha fraca é apontada sem consumir o acesso; a forte redefine.
      await paginaVisitanteLocal.goto(link1);
      await expect(paginaVisitanteLocal.getByRole('heading', { name: 'Nova senha' })).toBeVisible();
      await paginaVisitanteLocal.getByLabel('Nova senha').fill('fraca1!');
      await paginaVisitanteLocal.getByRole('button', { name: 'Salvar nova senha' }).click();
      await expect(
        alertaNoFormulario(paginaVisitanteLocal, 'Salvar nova senha'),
      ).toContainText('pelo menos 9 caracteres');

      const senhaNova1 = 'NovaSenha1!x';
      await consumir(link1, senhaNova1);
      await expect(paginaVisitanteLocal.getByText('Senha redefinida')).toBeVisible();
      await expect(
        paginaVisitanteLocal.getByText('Senha alterada com sucesso. Entre novamente com a nova senha.'),
      ).toBeVisible();
      await expect(
        paginaVisitanteLocal.getByRole('link', { name: 'Voltar ao login' }).first(),
      ).toBeVisible();

      // Sessões anteriores são encerradas; senha antiga não entra mais.
      expect(await sessaoAtual(paginaTitular)).toBeNull();
      const protegida = await lerJsonIdentidade(paginaTitular, 'GET', '/api/cadastro/em-analise');
      expect(protegida.status).toBe(401);
      expect((await loginViaApi(paginaVisitanteLocal, identidade.email, identidade.senha)).status).toBe(401);
      expect((await loginViaApi(paginaVisitanteLocal, identidade.email, senhaNova1)).status).toBe(200);

      // Reuso do mesmo link: recusado sem alterar a credencial redefinida.
      // Consumido, o segredo sai da memória e o alerta volta ao main de A20.
      await consumir(link1, 'NovaSenha2!x');
      await expect(alertaNoPrincipal(paginaVisitanteLocal)).toContainText(
        'vencido, já foi usado ou foi substituído',
      );
      expect((await loginViaApi(paginaVisitanteLocal, identidade.email, senhaNova1)).status).toBe(200);
      expect((await loginViaApi(paginaVisitanteLocal, identidade.email, 'NovaSenha2!x')).status).toBe(401);

      // Nova emissão substitui a anterior: o link do meio morre, o último vale.
      await paginaAdmin.getByRole('button', { name: 'Gerar link de recuperação' }).click();
      await expect.poll(() => campoLink.inputValue()).not.toBe(link1);
      const link2 = await campoLink.inputValue();
      await paginaAdmin.getByRole('button', { name: 'Gerar link de recuperação' }).click();
      await expect.poll(() => campoLink.inputValue()).not.toBe(link2);
      const link3 = await campoLink.inputValue();

      await consumir(link2, 'NovaSenha3!x');
      await expect(alertaNoPrincipal(paginaVisitanteLocal)).toContainText(
        'vencido, já foi usado ou foi substituído',
      );
      expect((await loginViaApi(paginaVisitanteLocal, identidade.email, senhaNova1)).status).toBe(200);

      await consumir(link3, 'NovaSenha3!x');
      await expect(paginaVisitanteLocal.getByText('Senha redefinida')).toBeVisible();
      expect((await loginViaApi(paginaVisitanteLocal, identidade.email, 'NovaSenha3!x')).status).toBe(200);
      expect((await loginViaApi(paginaVisitanteLocal, identidade.email, senhaNova1)).status).toBe(401);
    } finally {
      await contextoTitular.close();
      await contextoVisitante.close();
    }
  });
  });

  test('limite: dez falhas compartilhadas entre telefone e e-mail pausam e a pausa se mantém', async ({
    paginaVisitante,
    browser,
  }) => {
    const identidade = novaIdentidade('limite');
    await cadastrarDescartavelViaApi(paginaVisitante, identidade, 'masc_comp');

    const contexto = await abrirContexto(browser);
    try {
      const pagina = await contexto.newPage();
      await pagina.goto('/login');

      for (let i = 0; i < 9; i += 1) {
        const falha = await loginViaApi(pagina, identidade.telefone, SENHA_ERRADA_IDENTIDADE);
        expect(falha.status, `falha ${i + 1} pelo telefone`).toBe(401);
      }
      const decima = await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE);
      expect(decima.status).toBe(429);
      expect(decima.retryAfter).toBeGreaterThanOrEqual(30);
      expect(decima.retryAfter).toBeLessThanOrEqual(60);

      // Durante a pausa, até a senha certa é recusada e o prazo não reinicia.
      await pagina.waitForTimeout(1_200);
      const duranteCerta = await loginViaApi(pagina, identidade.email, identidade.senha);
      expect(duranteCerta.status).toBe(429);
      expect(duranteCerta.retryAfter).toBeLessThanOrEqual(decima.retryAfter ?? 60);

      const duranteErrada = await loginViaApi(pagina, identidade.telefone, SENHA_ERRADA_IDENTIDADE);
      expect(duranteErrada.status).toBe(429);
      expect(duranteErrada.retryAfter).toBeLessThanOrEqual(duranteCerta.retryAfter ?? 60);
    } finally {
      await contexto.close();
    }
  });

  test('limite: falhas concorrentes contam uma vez cada e a décima pausa', async ({
    paginaVisitante,
    browser,
  }) => {
    const identidade = novaIdentidade('concorrentes');
    await cadastrarDescartavelViaApi(paginaVisitante, identidade, 'masc_comp');

    const contexto = await abrirContexto(browser);
    try {
      const pagina = await contexto.newPage();
      await pagina.goto('/login');

      for (let i = 0; i < 8; i += 1) {
        const falha = await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE);
        expect(falha.status, `falha sequencial ${i + 1}`).toBe(401);
      }

      const emParalelo = await pagina.evaluate(async (pedido) => {
        const tentar = async (identificador: string) => {
          const resposta = await fetch('/api/auth/login', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ identifier: identificador, password: pedido.senhaErrada }),
          });
          return resposta.status;
        };
        const resultados = await Promise.all([tentar(pedido.email), tentar(pedido.telefone)]);
        return resultados.sort((a, b) => a - b);
      }, { email: identidade.email, telefone: identidade.telefone, senhaErrada: SENHA_ERRADA_IDENTIDADE });
      // As duas foram registradas uma vez cada: a segunda é a décima e pausa.
      expect(emParalelo).toEqual([401, 429]);

      const certaDurantePausa = await loginViaApi(pagina, identidade.email, identidade.senha);
      expect(certaDurantePausa.status).toBe(429);
    } finally {
      await contexto.close();
    }
  });
});

// Limite no relógio controlado: janela de quinze minutos, dobra da pausa e
// reset do contador exigem viajar no relógio do servidor. Só registra na
// seleção do contrato de tempo (como zz-contrato-tempo.spec.ts); na seleção
// normal o arquivo segue verde sem estes casos.
if (process.env.SIENA_E2E_CONTRATO_TEMPO === '1') {
  const T0 = '2027-03-15T12:00:00-03:00';

  test.describe('identidade limite no relógio controlado', () => {
    testComPapeis.beforeEach(async () => {
      await verificarCanalDeControleIdentidade();
    });

    test('limite (relógio): falhas fora da janela de quinze minutos não contam para a pausa', async ({
      paginaVisitante,
      browser,
    }) => {
      const identidade = novaIdentidade('janela');
      await cadastrarDescartavelViaApi(paginaVisitante, identidade, 'masc_comp');
      const contexto = await abrirContexto(browser);
      try {
        const pagina = await contexto.newPage();
        await pagina.goto('/login');
        try {
          await fixarRelogioIdentidade(T0);
          for (let i = 0; i < 2; i += 1) {
            expect(
              (await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE)).status,
            ).toBe(401);
          }
          // Dezesseis minutos depois, as duas primeiras saíram da janela.
          await fixarRelogioIdentidade(somarSegundos(T0, 16 * 60));
          for (let i = 0; i < 8; i += 1) {
            expect(
              (await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE)).status,
              `falha ${i + 1} dentro da nova janela`,
            ).toBe(401);
          }
          const nonaENona = await pagina.evaluate(async (pedido) => {
            const tentar = async () => {
              const resposta = await fetch('/api/auth/login', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ identifier: pedido.email, password: pedido.senhaErrada }),
              });
              return resposta.status;
            };
            return (await Promise.all([tentar(), tentar()])).sort((a, b) => a - b);
          }, { email: identidade.email, senhaErrada: SENHA_ERRADA_IDENTIDADE });
          expect(nonaENona).toEqual([401, 429]);
        } finally {
          await restaurarRelogioRealIdentidade().catch(() => undefined);
        }
      } finally {
        await contexto.close();
      }
    });

    test('limite (relógio): após a pausa a nova falha dobra para dois minutos', async ({
      paginaVisitante,
      browser,
    }) => {
      const identidade = novaIdentidade('dobra');
      await cadastrarDescartavelViaApi(paginaVisitante, identidade, 'masc_comp');
      const contexto = await abrirContexto(browser);
      try {
        const pagina = await contexto.newPage();
        await pagina.goto('/login');
        try {
          await fixarRelogioIdentidade(T0);
          for (let i = 0; i < 9; i += 1) {
            expect(
              (await loginViaApi(pagina, identidade.telefone, SENHA_ERRADA_IDENTIDADE)).status,
            ).toBe(401);
          }
          const decima = await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE);
          expect(decima.status).toBe(429);
          expect(decima.retryAfter).toBeLessThanOrEqual(60);

          await fixarRelogioIdentidade(somarSegundos(T0, 61));
          const depoisDaPausa = await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE);
          expect(depoisDaPausa.status).toBe(429);
          expect(depoisDaPausa.retryAfter).toBeGreaterThan(60);
          expect(depoisDaPausa.retryAfter).toBeLessThanOrEqual(120);

          const durante = await loginViaApi(pagina, identidade.email, identidade.senha);
          expect(durante.status).toBe(429);
          expect(durante.retryAfter).toBeLessThanOrEqual(depoisDaPausa.retryAfter ?? 120);
        } finally {
          await restaurarRelogioRealIdentidade().catch(() => undefined);
        }
      } finally {
        await contexto.close();
      }
    });

    test('limite (relógio): login válido após a pausa zera o contador', async ({
      paginaVisitante,
      browser,
    }) => {
      const identidade = novaIdentidade('zera');
      await cadastrarDescartavelViaApi(paginaVisitante, identidade, 'masc_comp');
      const contexto = await abrirContexto(browser);
      try {
        const pagina = await contexto.newPage();
        await pagina.goto('/login');
        try {
          await fixarRelogioIdentidade(T0);
          for (let i = 0; i < 10; i += 1) {
            await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE);
          }
          await fixarRelogioIdentidade(somarSegundos(T0, 61));
          const entradaValida = await loginViaApi(pagina, identidade.email, identidade.senha);
          expect(entradaValida.status).toBe(200);

          // Sem o reset, a próxima falha dobraria a pausa (429); zerado, é 401.
          const proximaFalha = await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE);
          expect(proximaFalha.status).toBe(401);
          const segundaFalha = await loginViaApi(pagina, identidade.email, SENHA_ERRADA_IDENTIDADE);
          expect(segundaFalha.status).toBe(401);
        } finally {
          await restaurarRelogioRealIdentidade().catch(() => undefined);
        }
      } finally {
        await contexto.close();
      }
    });
  });
}
