// Painel administrativo B01 e gestão de cadastros B02 (tarefa 3.4,
// change cobertura-e2e-integral).
//
// Cobre o painel por conta (seletor fixo, preferência persistida e sincronizada
// entre abas, fallback para a primeira categoria publicada, bloqueio de papéis),
// o contrato de contagens (badges com cadastros + comprovantes, resumo e atalho
// só com cadastros), a fila de B02 por recorte, a atualização de totais nas
// decisões, o conflito de revisão com "Atualizar ficha" e o foco/retorno dos
// BottomSheets. Leitura da massa 1.2 nos cenários de leitura; mutações só em
// contas descartáveis criadas pelo fluxo real (fixtures/cadastros.ts).

import { expect, type Locator, type Page } from '@playwright/test';

import { CONTAS, CATEGORIAS, PAINEL_ESPERADO } from './fixtures/dados';
import {
  atalhoDeCadastrosDaCategoria,
  badgeDaCategoria,
  botaoDaCategoria,
  cadastroPorUsuario,
  cartaoDoCadastro,
  chaveDaCategoriaDoAdmin,
  confirmarComprovanteViaApi,
  criarAtletaDescartavelAtivo,
  criarCadastroPendente,
  criarCobrancaViaApi,
  decidirCadastroNaB02,
  descricaoDoSeletor,
  enviarComprovanteViaApi,
  lerFilaApi,
  lerFilaDaRevisaoApi,
  lerPainelApi,
  lerPainelCompletoApi,
  lerChaveLocal,
  limparContasDescartaveisCriadas,
  linhaDoPainel,
  quantidadeNoResumo,
  recusarComprovanteViaApi,
  removerChaveLocal,
  resumoDaCategoria,
  abrirSessaoDoTitular,
} from './fixtures/cadastros';
import {
  lerJsonIdentidade,
  resultadoDaBuscaDeConta,
  type CadastroNaFila,
} from './fixtures/identidade';
import { abrirContexto, resolverConta, sessaoAtual, testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

test.afterEach(() => {
  limparContasDescartaveisCriadas();
});

test.afterAll(() => {
  limparContasDescartaveisCriadas();
});

function textoAtletasAtivos(quantidade: number): string {
  return quantidade === 1 ? '1 atleta ativo' : `${quantidade} atletas ativos`;
}

function textoPendencias(quantidade: number): string {
  return quantidade === 1 ? '1 pendência' : `${quantidade} pendências`;
}

function textoDoAtalho(cadastrosPendentes: number): string {
  if (cadastrosPendentes === 0) {
    return 'Nenhum cadastro aguardando você';
  }
  if (cadastrosPendentes === 1) {
    return '1 cadastro aguardando você';
  }
  return `${cadastrosPendentes} cadastros aguardando você`;
}

function textoDaFila(cadastrosPendentes: number): string {
  return cadastrosPendentes === 1
    ? '1 aguardando aprovação'
    : `${cadastrosPendentes} aguardando aprovação`;
}

function normalizarTexto(valor: string): string {
  return valor.replace(/\s+/g, ' ').trim();
}

function formatarMoedaDoPainel(centavos: number): string {
  const absoluto = Math.abs(centavos);
  const inteiros = Math.floor(absoluto / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${centavos < 0 ? '-' : ''}R$ ${inteiros},${String(absoluto % 100).padStart(2, '0')}`;
}

function formatarInicioDoPainel(iso: string): string {
  const data = new Date(iso);
  const dia = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'America/Sao_Paulo',
  }).format(data);
  const hora = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'America/Sao_Paulo',
  })
    .format(data)
    .replace(':', 'h');
  return `${dia} · ${hora}`;
}

async function aguardarPainelB01(pagina: Page): Promise<void> {
  await expect(pagina.getByRole('heading', { name: 'Painel' })).toBeVisible();
  await expect(pagina.getByRole('group', { name: 'Categorias' })).toBeVisible();
}

async function aguardarB02(pagina: Page, nomeCategoria?: string): Promise<void> {
  await expect(pagina.getByRole('heading', { name: 'Cadastros', exact: true })).toBeVisible();
  if (nomeCategoria !== undefined) {
    await expect(pagina.getByText(`Fila de ${nomeCategoria}`).first()).toBeVisible();
  }
}

function pendenteDaMassa(fila: readonly CadastroNaFila[], chave: string): CadastroNaFila {
  const conta = CONTAS[chave];
  expect(conta, `conta de seed ${chave}`).toBeTruthy();
  return cadastroPorUsuario(fila, conta.id);
}

function quantidadeDoBadge(pagina: Page, nomeCategoria: string): Locator {
  return badgeDaCategoria(pagina, nomeCategoria);
}

test('cadastros 3.4 B01 e B02 cruzam contagens da massa com a fila e o painel', async ({
  paginaAdmin,
}) => {
  const painel = await lerPainelApi(paginaAdmin);
  expect(painel.map((linha) => linha.id)).toEqual([...CATEGORIAS, 'e2e_sem_elegiveis']);

  for (const categoria of CATEGORIAS) {
    const esperado = PAINEL_ESPERADO[categoria];
    const linha = linhaDoPainel(painel, categoria);
    expect(linha).toMatchObject({
      atletasAtivos: esperado.ativos,
      cadastrosPendentes: esperado.pendentes,
      comprovantesPendentes: esperado.comprovantesEmAnalise,
      pendingTotal: esperado.pendentes + esperado.comprovantesEmAnalise,
    });

    const fila = await lerFilaApi(paginaAdmin, categoria);
    expect(fila.length, `fila pendente de ${categoria}`).toBe(esperado.pendentes);
    const revisao = await lerFilaDaRevisaoApi(paginaAdmin, categoria);
    expect(
      revisao.length,
      `fila de revisão de ${categoria} confere com pending_receipts`,
    ).toBe(esperado.comprovantesEmAnalise);
  }
  const vazia = linhaDoPainel(painel, 'e2e_sem_elegiveis');
  expect(vazia).toMatchObject({
    atletasAtivos: 0,
    cadastrosPendentes: 0,
    comprovantesPendentes: 0,
    pendingTotal: 0,
  });

  const filaMascComp = await lerFilaApi(paginaAdmin, 'masc_comp');
  const pendenteMascComp = pendenteDaMassa(filaMascComp, 'mascCompPendente');
  const filaFemComp = await lerFilaApi(paginaAdmin, 'fem_comp');
  const pendenteFemComp = pendenteDaMassa(filaFemComp, 'femCompPendente');

  await paginaAdmin.goto('/admin');
  await aguardarPainelB01(paginaAdmin);

  for (const [indice, categoria] of CATEGORIAS.entries()) {
    const linha = linhaDoPainel(painel, categoria);
    const botao = botaoDaCategoria(paginaAdmin, linha.nome);
    await expect(botao).toHaveAttribute('aria-pressed', indice === 0 ? 'true' : 'false');
    await expect(descricaoDoSeletor(paginaAdmin, categoria)).toHaveText(
      `${textoAtletasAtivos(linha.atletasAtivos)} e ${textoPendencias(linha.pendingTotal)}`,
    );
    const badge = quantidadeDoBadge(paginaAdmin, linha.nome);
    await expect(badge).toHaveText(String(linha.pendingTotal));
    await expect(badge).toHaveAttribute('aria-label', textoPendencias(linha.pendingTotal));
  }
  await expect(descricaoDoSeletor(paginaAdmin, 'e2e_sem_elegiveis')).toHaveText(
    `${textoAtletasAtivos(vazia.atletasAtivos)} e ${textoPendencias(vazia.pendingTotal)}`,
  );

  const primeiraLinha = linhaDoPainel(painel, 'masc_comp');
  const primeiroResumo = resumoDaCategoria(paginaAdmin, primeiraLinha.nome);
  await expect(primeiroResumo).toBeVisible();
  await expect(quantidadeNoResumo(paginaAdmin, primeiraLinha.nome).nth(0)).toHaveText(
    String(primeiraLinha.atletasAtivos),
  );
  await expect(quantidadeNoResumo(paginaAdmin, primeiraLinha.nome).nth(1)).toHaveText(
    String(primeiraLinha.cadastrosPendentes),
  );
  const atalho = atalhoDeCadastrosDaCategoria(paginaAdmin, 'masc_comp');
  await expect(atalho).toContainText(textoDoAtalho(primeiraLinha.cadastrosPendentes));
  await atalho.click();
  await paginaAdmin.waitForURL('**/admin/cadastros?category_id=masc_comp');
  await aguardarB02(paginaAdmin, primeiraLinha.nome);

  const cabecalhoFila = paginaAdmin
    .locator('h2')
    .filter({ hasText: /aguardando aprovação/ })
    .first();
  await expect(cabecalhoFila).toHaveText(textoDaFila(primeiraLinha.cadastrosPendentes));
  await expect(cartaoDoCadastro(paginaAdmin, pendenteMascComp.name)).toBeVisible();
  await expect(cartaoDoCadastro(paginaAdmin, pendenteFemComp.name)).toBeHidden();
  await expect(descricaoDoSeletor(paginaAdmin, 'masc_comp')).toHaveText(
    `${textoAtletasAtivos(primeiraLinha.atletasAtivos)} e ${textoPendencias(primeiraLinha.pendingTotal)}`,
  );
});

test('cadastros 3.4 B01 entrada do admin, seletor fixo e bloqueio de papéis sem painel', async ({
  paginaAdmin,
  paginaVisitante,
  paginaCoach,
  abrirPaginaDe,
  browser,
}) => {
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin');
  await aguardarPainelB01(paginaAdmin);

  await paginaAdmin.setViewportSize({ width: 390, height: 420 });
  await paginaAdmin.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect
    .poll(() => paginaAdmin.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  const seletorFixo = paginaAdmin.getByTestId('seletor-sticky');
  await expect(seletorFixo).toBeVisible();
  const caixaSeletor = await seletorFixo.boundingBox();
  expect(caixaSeletor).not.toBeNull();
  expect(caixaSeletor!.y).toBeGreaterThanOrEqual(0);
  expect(caixaSeletor!.y).toBeLessThan(80);

  // Visitante sem sessão: rotas do admin levam ao login e a API responde 401.
  await paginaVisitante.goto('/admin');
  await paginaVisitante.waitForURL('**/login');
  await paginaVisitante.goto('/admin/cadastros');
  await paginaVisitante.waitForURL('**/login');
  expect((await lerJsonIdentidade(paginaVisitante, 'GET', '/api/admin/painel')).status).toBe(401);
  expect((await lerJsonIdentidade(paginaVisitante, 'GET', '/api/admin/cadastros')).status).toBe(401);

  // Coach ativo não recebe painel nem fila, pela rota direta ou pela API.
  await paginaCoach.goto('/admin');
  await paginaCoach.waitForURL((url) => url.pathname === '/');
  expect((await lerJsonIdentidade(paginaCoach, 'GET', '/api/admin/painel')).status).toBe(403);
  expect((await lerJsonIdentidade(paginaCoach, 'GET', '/api/admin/cadastros')).status).toBe(403);
  await paginaCoach.goto('/admin/cadastros');
  await paginaCoach.waitForURL((url) => url.pathname === '/');

  // Atleta ativo também não entra no grupo administrativo.
  const atleta = await abrirPaginaDe('mascCompTitular');
  await atleta.pagina.goto('/admin');
  await atleta.pagina.waitForURL((url) => !url.pathname.startsWith('/admin'));
  expect((await lerJsonIdentidade(atleta.pagina, 'GET', '/api/admin/painel')).status).toBe(403);
  expect((await lerJsonIdentidade(atleta.pagina, 'GET', '/api/admin/cadastros')).status).toBe(403);
  await atleta.pagina.goto('/admin/cadastros');
  await atleta.pagina.waitForURL((url) => !url.pathname.startsWith('/admin'));

  // Admin inativo (pendente) tem sessão, mas não é admin ativo: 403 e redirect.
  const contextoInativo = await abrirContexto(browser);
  try {
    const paginaInativa = await contextoInativo.newPage();
    await paginaInativa.goto('/login');
    const contaInativa = resolverConta('adminInativo');
    const loginInativo = await lerJsonIdentidade(paginaInativa, 'POST', '/api/auth/login', {
      identifier: contaInativa.identificador,
      password: contaInativa.senha,
    });
    expect(loginInativo.status).toBe(200);
    expect(await sessaoAtual(paginaInativa)).toMatchObject({
      role: 'admin',
      status: 'pending_approval',
    });
    await paginaInativa.goto('/admin');
    await paginaInativa.waitForURL((url) => !url.pathname.startsWith('/admin'));
    expect(
      (await lerJsonIdentidade(paginaInativa, 'GET', '/api/admin/painel')).status,
    ).toBe(403);
    expect(
      (await lerJsonIdentidade(paginaInativa, 'GET', '/api/admin/cadastros')).status,
    ).toBe(403);
    await paginaInativa.goto('/admin/cadastros');
    await paginaInativa.waitForURL((url) => !url.pathname.startsWith('/admin'));
  } finally {
    await contextoInativo.close();
  }
});

test('cadastros 3.4 seleção de categoria persiste por conta e sincroniza entre abas', async ({
  paginaAdmin,
}) => {
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin');
  const sessaoAdmin = await sessaoAtual(paginaAdmin);
  expect(sessaoAdmin).toMatchObject({ role: 'admin', status: 'active' });
  const admin1Id = sessaoAdmin!.user_id;
  const admin2Id = CONTAS.admin2.id;
  const chaveAdmin1 = chaveDaCategoriaDoAdmin(admin1Id);
  const chaveAdmin2 = chaveDaCategoriaDoAdmin(admin2Id);

  const painel = await lerPainelApi(paginaAdmin);
  const cat1 = painel[0];
  const cat2 = linhaDoPainel(painel, 'fem_comp');
  const cat3 = linhaDoPainel(painel, 'fem_base');

  await paginaAdmin.goto('/admin');
  await aguardarPainelB01(paginaAdmin);
  await removerChaveLocal(paginaAdmin, chaveAdmin1);
  await paginaAdmin.reload();
  await aguardarPainelB01(paginaAdmin);
  await expect(botaoDaCategoria(paginaAdmin, cat1.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => lerChaveLocal(paginaAdmin, chaveAdmin1)).toBe(cat1.id);

  const filaMasc = await lerFilaApi(paginaAdmin, 'masc_comp');
  const pendenteMasc = pendenteDaMassa(filaMasc, 'mascCompPendente');
  const filaFem = await lerFilaApi(paginaAdmin, 'fem_comp');
  const pendenteFem = pendenteDaMassa(filaFem, 'femCompPendente');
  const filaFemBase = await lerFilaApi(paginaAdmin, 'fem_base');
  const pendenteFemBase = pendenteDaMassa(filaFemBase, 'femBasePendente');

  // Segunda aba da mesma conta abre B02 pelo recorte da primeira categoria.
  const abaB02 = await paginaAdmin.context().newPage();
  await abaB02.goto('/admin/cadastros?category_id=masc_comp');
  await aguardarB02(abaB02, cat1.nome);
  await expect(botaoDaCategoria(abaB02, cat1.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect(cartaoDoCadastro(abaB02, pendenteMasc.name)).toBeVisible();
  await expect(cartaoDoCadastro(abaB02, pendenteFem.name)).toBeHidden();

  // Troca na primeira aba: storage event atualiza a aba B02 aberta.
  await botaoDaCategoria(paginaAdmin, cat2.nome).click();
  await expect(botaoDaCategoria(paginaAdmin, cat2.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => lerChaveLocal(paginaAdmin, chaveAdmin1)).toBe(cat2.id);
  await expect(botaoDaCategoria(abaB02, cat2.nome)).toHaveAttribute('aria-pressed', 'true');
  await aguardarB02(abaB02, cat2.nome);
  await expect(cartaoDoCadastro(abaB02, pendenteFem.name)).toBeVisible();
  await expect(cartaoDoCadastro(abaB02, pendenteMasc.name)).toBeHidden();

  // Outra aba B01 aberta depois já nasce na escolha persistida da conta.
  const abaB01Nova = await paginaAdmin.context().newPage();
  await abaB01Nova.goto('/admin');
  await aguardarPainelB01(abaB01Nova);
  await expect(botaoDaCategoria(abaB01Nova, cat2.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect(resumoDaCategoria(abaB01Nova, cat2.nome)).toBeVisible();

  // Troca na aba B02 também sincroniza as abas B01 abertas.
  await botaoDaCategoria(abaB02, cat3.nome).click();
  await expect(botaoDaCategoria(abaB02, cat3.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => lerChaveLocal(paginaAdmin, chaveAdmin1)).toBe(cat3.id);
  await expect(botaoDaCategoria(paginaAdmin, cat3.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect(resumoDaCategoria(paginaAdmin, cat3.nome)).toBeVisible();
  await expect(botaoDaCategoria(abaB01Nova, cat3.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect(resumoDaCategoria(abaB01Nova, cat3.nome)).toBeVisible();
  await aguardarB02(abaB02, cat3.nome);
  await expect(cartaoDoCadastro(abaB02, pendenteFemBase.name)).toBeVisible();
  await expect(cartaoDoCadastro(abaB02, pendenteFem.name)).toBeHidden();

  await abaB02.close();
  await abaB01Nova.close();

  // Logout e login da segunda conta no mesmo navegador não herdam a escolha.
  const saida = await lerJsonIdentidade(paginaAdmin, 'POST', '/api/auth/logout', {});
  expect([200, 204]).toContain(saida.status);
  expect(await sessaoAtual(paginaAdmin)).toBeNull();
  expect(await lerChaveLocal(paginaAdmin, chaveAdmin1)).toBe(cat3.id);
  expect(await lerChaveLocal(paginaAdmin, chaveAdmin2)).toBeNull();

  await paginaAdmin.goto('/login');
  await expect(paginaAdmin.getByRole('heading', { name: 'Entrar no Siena' })).toBeVisible();
  await paginaAdmin.getByLabel('E-mail ou telefone').fill(CONTAS.admin2.identificador);
  await paginaAdmin.getByLabel('Senha', { exact: true }).fill(CONTAS.admin2.senha);
  await paginaAdmin.getByRole('button', { name: 'Entrar', exact: true }).click();
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin');
  await aguardarPainelB01(paginaAdmin);
  await expect(botaoDaCategoria(paginaAdmin, cat1.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect(resumoDaCategoria(paginaAdmin, cat1.nome)).toBeVisible();
  await expect.poll(() => lerChaveLocal(paginaAdmin, chaveAdmin2)).toBe(cat1.id);
  expect(await lerChaveLocal(paginaAdmin, chaveAdmin1)).toBe(cat3.id);

  await botaoDaCategoria(paginaAdmin, cat2.nome).click();
  await expect.poll(() => lerChaveLocal(paginaAdmin, chaveAdmin2)).toBe(cat2.id);
  expect(await lerChaveLocal(paginaAdmin, chaveAdmin1)).toBe(cat3.id);
});

test('cadastros 3.4 preferência ausente ou inválida cai na primeira categoria publicada', async ({
  paginaAdmin2,
}) => {
  await paginaAdmin2.waitForURL((url) => url.pathname === '/admin');
  const sessao = await sessaoAtual(paginaAdmin2);
  expect(sessao).toMatchObject({ role: 'admin', status: 'active', user_id: CONTAS.admin2.id });
  const chave = chaveDaCategoriaDoAdmin(sessao!.user_id);
  const painel = await lerPainelApi(paginaAdmin2);
  expect(painel[0].id).toBe(CATEGORIAS[0]);

  await aguardarPainelB01(paginaAdmin2);
  await removerChaveLocal(paginaAdmin2, chave);
  await paginaAdmin2.reload();
  await aguardarPainelB01(paginaAdmin2);
  await expect(botaoDaCategoria(paginaAdmin2, painel[0].nome)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(() => lerChaveLocal(paginaAdmin2, chave)).toBe(painel[0].id);

  await paginaAdmin2.evaluate(
    ({ nome }) => window.localStorage.setItem(nome, 'categoria_fora_do_catalogo'),
    { nome: chave },
  );
  await paginaAdmin2.reload();
  await aguardarPainelB01(paginaAdmin2);
  await expect(botaoDaCategoria(paginaAdmin2, painel[0].nome)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(() => lerChaveLocal(paginaAdmin2, chave)).toBe(painel[0].id);

  await paginaAdmin2.evaluate((nome) => window.localStorage.setItem(nome, ''), chave);
  await paginaAdmin2.reload();
  await aguardarPainelB01(paginaAdmin2);
  await expect(botaoDaCategoria(paginaAdmin2, painel[0].nome)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(() => lerChaveLocal(paginaAdmin2, chave)).toBe(painel[0].id);
  await expect(resumoDaCategoria(paginaAdmin2, painel[0].nome)).toBeVisible();
});

test('cadastros 3.4 B02 troca o recorte pela fila e mantém a escolha da conta', async ({
  paginaAdmin,
}) => {
  await paginaAdmin.waitForURL((url) => url.pathname === '/admin');
  const sessao = await sessaoAtual(paginaAdmin);
  const chave = chaveDaCategoriaDoAdmin(sessao!.user_id);
  const painel = await lerPainelApi(paginaAdmin);
  const masc = linhaDoPainel(painel, 'masc_comp');
  const fem = linhaDoPainel(painel, 'fem_comp');
  const femBase = linhaDoPainel(painel, 'fem_base');

  await paginaAdmin.goto('/admin');
  await aguardarPainelB01(paginaAdmin);
  await removerChaveLocal(paginaAdmin, chave);
  await paginaAdmin.reload();
  await aguardarPainelB01(paginaAdmin);

  const pendenteMasc = pendenteDaMassa(await lerFilaApi(paginaAdmin, 'masc_comp'), 'mascCompPendente');
  const pendenteFem = pendenteDaMassa(await lerFilaApi(paginaAdmin, 'fem_comp'), 'femCompPendente');
  const pendenteFemBase = pendenteDaMassa(
    await lerFilaApi(paginaAdmin, 'fem_base'),
    'femBasePendente',
  );

  await paginaAdmin.goto('/admin/cadastros?category_id=masc_comp');
  await aguardarB02(paginaAdmin, masc.nome);
  await expect(botaoDaCategoria(paginaAdmin, masc.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect(cartaoDoCadastro(paginaAdmin, pendenteMasc.name)).toBeVisible();
  await expect(cartaoDoCadastro(paginaAdmin, pendenteFem.name)).toBeHidden();
  const cabecalho = paginaAdmin
    .locator('h2')
    .filter({ hasText: /aguardando aprovação/ })
    .first();
  await expect(cabecalho).toHaveText(textoDaFila(masc.cadastrosPendentes));

  // Trocar pelo seletor recorta a fila e persiste a escolha da conta.
  await botaoDaCategoria(paginaAdmin, fem.nome).click();
  await aguardarB02(paginaAdmin, fem.nome);
  await expect.poll(() => lerChaveLocal(paginaAdmin, chave)).toBe('fem_comp');
  await expect(cartaoDoCadastro(paginaAdmin, pendenteFem.name)).toBeVisible();
  await expect(cartaoDoCadastro(paginaAdmin, pendenteMasc.name)).toBeHidden();
  await expect(cabecalho).toHaveText(textoDaFila(fem.cadastrosPendentes));

  // Recarregar com a query antiga mantém a preferência da conta (e não a URL).
  await paginaAdmin.reload();
  await aguardarB02(paginaAdmin, fem.nome);
  await expect(botaoDaCategoria(paginaAdmin, fem.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect(cartaoDoCadastro(paginaAdmin, pendenteFem.name)).toBeVisible();
  expect(await lerChaveLocal(paginaAdmin, chave)).toBe('fem_comp');

  await botaoDaCategoria(paginaAdmin, femBase.nome).click();
  await aguardarB02(paginaAdmin, femBase.nome);
  await expect.poll(() => lerChaveLocal(paginaAdmin, chave)).toBe('fem_base');
  await expect(cartaoDoCadastro(paginaAdmin, pendenteFemBase.name)).toBeVisible();
  await expect(cartaoDoCadastro(paginaAdmin, pendenteFem.name)).toBeHidden();
  await expect(cabecalho).toHaveText(textoDaFila(femBase.cadastrosPendentes));
});

test('cadastros 3.4 B02 ações preservam o foco no diálogo e devolvem ao gatilho', async ({
  paginaAdmin,
}) => {
  const pendenteMasc = pendenteDaMassa(
    await lerFilaApi(paginaAdmin, 'masc_comp'),
    'mascCompPendente',
  );
  await paginaAdmin.goto('/admin/cadastros');
  await aguardarB02(paginaAdmin);
  await expect(paginaAdmin.getByText('Buscar conta')).toBeVisible();
  const cartao = cartaoDoCadastro(paginaAdmin, pendenteMasc.name);
  await expect(cartao).toBeVisible();

  const casos: Array<{ acao: 'Alterar' | 'Aprovar' | 'Recusar'; dialogo: string }> = [
    { acao: 'Alterar', dialogo: 'Alterar categoria' },
    { acao: 'Aprovar', dialogo: 'Aprovar cadastro' },
    { acao: 'Recusar', dialogo: 'Recusar cadastro' },
  ];
  for (const caso of casos) {
    const gatilho = cartao.getByRole('button', { name: caso.acao, exact: true });
    await expect(gatilho).toBeEnabled();
    await gatilho.click();
    const dialogo = paginaAdmin.getByRole('dialog', { name: caso.dialogo });
    await expect(dialogo).toBeVisible();
    await expect
      .poll(() =>
        paginaAdmin.evaluate(() => {
          const aberto = document.querySelector('[role="dialog"]');
          return aberto !== null && aberto.contains(document.activeElement);
        }),
      )
      .toBe(true);
    await paginaAdmin.keyboard.press('Tab');
    expect(
      await paginaAdmin.evaluate(() => {
        const aberto = document.querySelector('[role="dialog"]');
        return aberto !== null && aberto.contains(document.activeElement);
      }),
    ).toBe(true);

    if (caso.acao === 'Aprovar') {
      await dialogo.getByRole('button', { name: 'Fechar', exact: true }).first().click();
    } else {
      await paginaAdmin.keyboard.press('Escape');
    }
    await expect(dialogo).toBeHidden();
    await expect(gatilho).toBeFocused();
    await expect(cartao).toBeVisible();
  }
});

test('cadastros 3.4 B02 reclassificação e aprovação atualizam os totais', async ({
  paginaAdmin,
  browser,
}) => {
  const { identidade, usuarioId } = await criarCadastroPendente(
    browser,
    '3-4-reclassificar',
    'masc_base',
  );
  const painelAntes = await lerPainelApi(paginaAdmin);
  const mascBaseAntes = linhaDoPainel(painelAntes, 'masc_base');
  const femBaseAntes = linhaDoPainel(painelAntes, 'fem_base');
  expect(mascBaseAntes.cadastrosPendentes).toBeGreaterThanOrEqual(2);

  await paginaAdmin.goto('/admin');
  await aguardarPainelB01(paginaAdmin);
  await botaoDaCategoria(paginaAdmin, mascBaseAntes.nome).click();
  await expect(resumoDaCategoria(paginaAdmin, mascBaseAntes.nome)).toBeVisible();
  await expect(quantidadeNoResumo(paginaAdmin, mascBaseAntes.nome).nth(1)).toHaveText(
    String(mascBaseAntes.cadastrosPendentes),
  );
  await expect(badgeDaCategoria(paginaAdmin, mascBaseAntes.nome)).toHaveText(
    String(mascBaseAntes.pendingTotal),
  );

  await paginaAdmin.goto('/admin/cadastros?category_id=masc_base');
  await aguardarB02(paginaAdmin, mascBaseAntes.nome);
  const cartao = cartaoDoCadastro(paginaAdmin, identidade.nome);
  await expect(cartao).toBeVisible();
  const cabecalho = paginaAdmin
    .locator('h2')
    .filter({ hasText: /aguardando aprovação/ })
    .first();
  await expect(cabecalho).toHaveText(textoDaFila(mascBaseAntes.cadastrosPendentes));

  const reclassificacao = await decidirCadastroNaB02(
    paginaAdmin,
    { user_id: usuarioId, name: identidade.nome },
    'alterar',
    { categoriaNome: femBaseAntes.nome },
  );
  expect(reclassificacao.status).toBe(200);
  expect(reclassificacao.corpo).toMatchObject({
    status: 'pending_approval',
    category_id: 'fem_base',
  });

  const painelDepoisAlterar = await lerPainelApi(paginaAdmin);
  const mascBaseDepoisAlterar = linhaDoPainel(painelDepoisAlterar, 'masc_base');
  const femBaseDepoisAlterar = linhaDoPainel(painelDepoisAlterar, 'fem_base');
  expect(mascBaseDepoisAlterar.cadastrosPendentes).toBe(
    mascBaseAntes.cadastrosPendentes - 1,
  );
  expect(mascBaseDepoisAlterar.pendingTotal).toBe(mascBaseAntes.pendingTotal - 1);
  expect(femBaseDepoisAlterar.cadastrosPendentes).toBe(
    femBaseAntes.cadastrosPendentes + 1,
  );
  expect(femBaseDepoisAlterar.pendingTotal).toBe(femBaseAntes.pendingTotal + 1);
  expect(femBaseDepoisAlterar.atletasAtivos).toBe(femBaseAntes.atletasAtivos);

  await expect(cartao).toBeHidden();
  await expect(cabecalho).toHaveText(textoDaFila(mascBaseDepoisAlterar.cadastrosPendentes));
  await expect(descricaoDoSeletor(paginaAdmin, 'masc_base')).toHaveText(
    `${textoAtletasAtivos(mascBaseDepoisAlterar.atletasAtivos)} e ${textoPendencias(mascBaseDepoisAlterar.pendingTotal)}`,
  );

  await botaoDaCategoria(paginaAdmin, femBaseAntes.nome).click();
  await aguardarB02(paginaAdmin, femBaseAntes.nome);
  await expect(cartao).toBeVisible();
  await expect(cartao.getByText(`Declarou: ${femBaseAntes.nome}`)).toBeVisible();
  await expect(cabecalho).toHaveText(textoDaFila(femBaseDepoisAlterar.cadastrosPendentes));

  const aprovacao = await decidirCadastroNaB02(
    paginaAdmin,
    { user_id: usuarioId, name: identidade.nome },
    'aprovar',
  );
  expect(aprovacao.status).toBe(200);
  expect(aprovacao.corpo).toMatchObject({
    status: 'active',
    category_id: 'fem_base',
  });

  const painelDepoisAprovar = await lerPainelApi(paginaAdmin);
  const femBaseDepoisAprovar = linhaDoPainel(painelDepoisAprovar, 'fem_base');
  expect(femBaseDepoisAprovar.cadastrosPendentes).toBe(
    femBaseAntes.cadastrosPendentes,
  );
  expect(femBaseDepoisAprovar.pendingTotal).toBe(femBaseAntes.pendingTotal);
  expect(femBaseDepoisAprovar.atletasAtivos).toBe(
    femBaseAntes.atletasAtivos + 1,
  );

  await expect(cartao).toBeHidden();
  await expect(cabecalho).toHaveText(textoDaFila(femBaseDepoisAprovar.cadastrosPendentes));
  await expect(descricaoDoSeletor(paginaAdmin, 'fem_base')).toHaveText(
    `${textoAtletasAtivos(femBaseDepoisAprovar.atletasAtivos)} e ${textoPendencias(femBaseDepoisAprovar.pendingTotal)}`,
  );

  await paginaAdmin.goto('/admin');
  await aguardarPainelB01(paginaAdmin);
  await botaoDaCategoria(paginaAdmin, femBaseAntes.nome).click();
  await expect(resumoDaCategoria(paginaAdmin, femBaseAntes.nome)).toBeVisible();
  await expect(quantidadeNoResumo(paginaAdmin, femBaseAntes.nome).nth(0)).toHaveText(
    String(femBaseDepoisAprovar.atletasAtivos),
  );
  await expect(quantidadeNoResumo(paginaAdmin, femBaseAntes.nome).nth(1)).toHaveText(
    String(femBaseDepoisAprovar.cadastrosPendentes),
  );
  await expect(badgeDaCategoria(paginaAdmin, femBaseAntes.nome)).toHaveText(
    String(femBaseDepoisAprovar.pendingTotal),
  );
});

test('cadastros 3.4 B02 decisão desatualizada pede atualizar ficha e preserva a decisão vencedora', async ({
  paginaAdmin,
  browser,
}) => {
  const { identidade, usuarioId } = await criarCadastroPendente(
    browser,
    '3-4-conflito',
    'masc_base',
  );
  const filaInicial = await lerFilaApi(paginaAdmin, 'masc_base');
  const cadastroInicial = cadastroPorUsuario(filaInicial, usuarioId);

  await paginaAdmin.goto('/admin/cadastros');
  await aguardarB02(paginaAdmin);
  const cartao = cartaoDoCadastro(paginaAdmin, identidade.nome);
  await expect(cartao).toBeVisible();
  await cartao.getByRole('button', { name: 'Alterar', exact: true }).click();
  const dialogo = paginaAdmin.getByRole('dialog', { name: 'Alterar categoria' });
  await expect(dialogo).toBeVisible();
  const opcaoFemBase = dialogo.getByRole('button', { name: 'Feminino Base', exact: true });
  await expect(opcaoFemBase).toBeVisible();
  await opcaoFemBase.click();

  // Outra sessão administrativa decide antes com a revisão que a ficha exibia.
  const vencedora = await lerJsonIdentidade(
    paginaAdmin,
    'PUT',
    `/api/admin/cadastros/${usuarioId}/categoria`,
    { revision: cadastroInicial.revision, category_id: 'fem_base' },
  );
  expect(vencedora.status).toBe(200);
  expect(vencedora.corpo).toMatchObject({ status: 'pending_approval', category_id: 'fem_base' });

  const respostasConflito = paginaAdmin.waitForResponse(
    (r) =>
      r.url().includes(`/api/admin/cadastros/${usuarioId}/`) &&
      r.request().method() !== 'GET',
  );
  await dialogo.getByRole('button', { name: 'Confirmar alteração', exact: true }).click();
  const conflito = await respostasConflito;
  expect(conflito.status()).toBe(409);
  const mensagemConflito =
    'A ficha do cadastro mudou desde a abertura. Atualize a ficha para ver a revisão atual antes de decidir de novo.';
  await expect(dialogo.getByRole('alert')).toHaveText(mensagemConflito);
  await expect(
    dialogo.getByRole('button', { name: 'Confirmar alteração', exact: true }),
  ).toBeDisabled();
  const atualizarNoDialogo = dialogo.getByRole('button', { name: 'Atualizar ficha', exact: true });
  await expect(atualizarNoDialogo).toBeVisible();
  await atualizarNoDialogo.click();
  await expect(dialogo).toBeHidden();

  await expect(cartao).toBeVisible();
  await expect(cartao.getByText('Declarou: Feminino Base')).toBeVisible();
  await expect(cartao.getByRole('button', { name: 'Alterar', exact: true })).toBeEnabled();
  const filaAtualizada = await lerFilaApi(paginaAdmin, 'fem_base');
  const cadastroAtualizado = cadastroPorUsuario(filaAtualizada, usuarioId);
  expect(cadastroAtualizado.category_id).toBe('fem_base');
  expect(cadastroAtualizado.revision).toBeGreaterThan(cadastroInicial.revision);

  // A decisão vencedora permanece e a conta descartável é recusada para limpar a fila.
  const recusa = await decidirCadastroNaB02(
    paginaAdmin,
    { user_id: usuarioId, name: identidade.nome },
    'recusar',
    { motivo: 'Limpeza E2E conflito 3.4' },
  );
  expect(recusa.status).toBe(200);
  expect(recusa.corpo).toMatchObject({ status: 'rejected' });
  await expect(cartao).toBeHidden();
  const pendentesDepois = await lerFilaApi(paginaAdmin);
  expect(pendentesDepois.some((item) => item.user_id === usuarioId)).toBe(false);
});

test('cadastros 3.4 contrato do financeiro soma comprovantes uma vez por cobrança', async ({
  paginaAdmin,
  browser,
}) => {
  const { identidade, usuarioId } = await criarAtletaDescartavelAtivo(
    browser,
    paginaAdmin,
    '3-4-financeiro',
    'masc_comp',
  );
  const sessaoTitular = await abrirSessaoDoTitular(browser, identidade);
  try {
    const painelInicial = await lerPainelApi(paginaAdmin);
    const mascInicial = linhaDoPainel(painelInicial, 'masc_comp');
    const revisaoInicial = await lerFilaDaRevisaoApi(paginaAdmin, 'masc_comp');
    expect(revisaoInicial.length).toBe(mascInicial.comprovantesPendentes);

    const cobranca = await criarCobrancaViaApi(paginaAdmin, {
      categoria: 'masc_comp',
      titulo: 'Cobranca E2E contrato 3.4',
      valorCentavos: 12345,
      atletaIds: [usuarioId],
    });
    expect(cobranca.atletaId).toBe(usuarioId);
    expect(cobranca.estado).toBe('open');

    const primeiroEnvio = await enviarComprovanteViaApi(sessaoTitular.pagina, cobranca.id);
    expect(primeiroEnvio.estado).toBe('receipt_under_review');

    const painelComEnvio = await lerPainelApi(paginaAdmin);
    const mascComEnvio = linhaDoPainel(painelComEnvio, 'masc_comp');
    expect(mascComEnvio.comprovantesPendentes).toBe(
      mascInicial.comprovantesPendentes + 1,
    );
    expect(mascComEnvio.cadastrosPendentes).toBe(mascInicial.cadastrosPendentes);
    expect(mascComEnvio.pendingTotal).toBe(
      mascComEnvio.cadastrosPendentes + mascComEnvio.comprovantesPendentes,
    );
    expect(mascComEnvio.atletasAtivos).toBe(mascInicial.atletasAtivos);
    const revisaoComEnvio = await lerFilaDaRevisaoApi(paginaAdmin, 'masc_comp');
    expect(revisaoComEnvio.length).toBe(mascComEnvio.comprovantesPendentes);
    expect(revisaoComEnvio.filter((item) => item.id === primeiroEnvio.id)).toHaveLength(1);

    // B01: badge soma cadastros + comprovantes; resumo e atalho só cadastros.
    await paginaAdmin.goto('/admin');
    await aguardarPainelB01(paginaAdmin);
    const nomeMasc = mascComEnvio.nome;
    await expect(badgeDaCategoria(paginaAdmin, nomeMasc)).toHaveText(
      String(mascComEnvio.pendingTotal),
    );
    await expect(descricaoDoSeletor(paginaAdmin, 'masc_comp')).toHaveText(
      `${textoAtletasAtivos(mascComEnvio.atletasAtivos)} e ${textoPendencias(mascComEnvio.pendingTotal)}`,
    );
    await expect(quantidadeNoResumo(paginaAdmin, nomeMasc).nth(1)).toHaveText(
      String(mascComEnvio.cadastrosPendentes),
    );
    await expect(atalhoDeCadastrosDaCategoria(paginaAdmin, 'masc_comp')).toContainText(
      textoDoAtalho(mascComEnvio.cadastrosPendentes),
    );

    // Recusar devolve a cobrança para aberta; reenviar cria outro envio na
    // mesma cobrança, mas o painel continua contando um comprovante só.
    const recusa = await recusarComprovanteViaApi(
      paginaAdmin,
      cobranca.id,
      primeiroEnvio.id,
    );
    expect(recusa.resultado).toBe('rejected');
    const revisaoAposRecusa = await lerFilaDaRevisaoApi(paginaAdmin, 'masc_comp');
    expect(revisaoAposRecusa.some((item) => item.id === primeiroEnvio.id)).toBe(false);
    const painelAposRecusa = await lerPainelApi(paginaAdmin);
    expect(linhaDoPainel(painelAposRecusa, 'masc_comp').comprovantesPendentes).toBe(
      mascInicial.comprovantesPendentes,
    );

    const segundoEnvio = await enviarComprovanteViaApi(sessaoTitular.pagina, cobranca.id);
    expect(segundoEnvio.estado).toBe('receipt_under_review');
    expect(segundoEnvio.id).not.toBe(primeiroEnvio.id);
    const painelReenvio = await lerPainelApi(paginaAdmin);
    const mascReenvio = linhaDoPainel(painelReenvio, 'masc_comp');
    expect(mascReenvio.comprovantesPendentes).toBe(
      mascInicial.comprovantesPendentes + 1,
    );
    expect(mascReenvio.pendingTotal).toBe(
      mascReenvio.cadastrosPendentes + mascReenvio.comprovantesPendentes,
    );
    const revisaoReenvio = await lerFilaDaRevisaoApi(paginaAdmin, 'masc_comp');
    expect(revisaoReenvio.some((item) => item.id === primeiroEnvio.id)).toBe(false);
    expect(revisaoReenvio.filter((item) => item.id === segundoEnvio.id)).toHaveLength(1);

    const confirmacao = await confirmarComprovanteViaApi(
      paginaAdmin,
      cobranca.id,
      segundoEnvio.id,
    );
    expect(confirmacao.estado).toBe('paid');
    expect(confirmacao.resultado).toBe('confirmed');
    const painelFinal = await lerPainelApi(paginaAdmin);
    const mascFinal = linhaDoPainel(painelFinal, 'masc_comp');
    expect(mascFinal.comprovantesPendentes).toBe(mascInicial.comprovantesPendentes);
    expect(mascFinal.pendingTotal).toBe(mascInicial.pendingTotal);
    expect(mascFinal.cadastrosPendentes).toBe(mascInicial.cadastrosPendentes);
    const revisaoFinal = await lerFilaDaRevisaoApi(paginaAdmin, 'masc_comp');
    expect(revisaoFinal.some((item) => item.id === segundoEnvio.id)).toBe(false);

    // A contagem nova chega ao painel aberto na próxima atualização de foco.
    await paginaAdmin.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(badgeDaCategoria(paginaAdmin, nomeMasc)).toHaveText(
      String(mascFinal.pendingTotal),
    );
  } finally {
    await sessaoTitular.contexto.close();
  }
});

test('cadastros 3.4 Seletor de categoria sem quebra de linha', async ({ paginaAdmin }) => {
  await paginaAdmin.setViewportSize({ width: 390, height: 844 });
  await paginaAdmin.goto('/admin');
  await aguardarPainelB01(paginaAdmin);
  const grupo = paginaAdmin.getByRole('group', { name: 'Categorias' });
  await expect(grupo).toBeVisible();

  const medida = await grupo.evaluate((el) => {
    const estilo = getComputedStyle(el);
    const botoes = Array.from(el.querySelectorAll('button'));
    const caixas = botoes.map((b) => b.getBoundingClientRect());
    const rotulos: Array<{ texto: string; linhas: number }> = [];
    for (const botao of botoes) {
      for (const span of Array.from(botao.querySelectorAll('span'))) {
        if (span.classList.contains('sr-only') || span.hasAttribute('aria-label')) {
          continue;
        }
        const texto = (span.textContent ?? '').trim();
        if (texto === '') {
          continue;
        }
        const faixa = document.createRange();
        faixa.selectNodeContents(span);
        const retangulos = Array.from(faixa.getClientRects()).filter(
          (retangulo) => retangulo.width > 0 && retangulo.height > 0,
        );
        const linhas = new Set(retangulos.map((retangulo) => Math.round(retangulo.top))).size;
        rotulos.push({ texto, linhas });
      }
    }
    return {
      flexWrap: estilo.flexWrap,
      overflowX: estilo.overflowX,
      eixoY: caixas.map((caixa) => Math.round(caixa.top)),
      rotulos,
    };
  });

  expect(medida.flexWrap).toBe('nowrap');
  expect(['auto', 'scroll']).toContain(medida.overflowX);
  expect(medida.eixoY.length).toBeGreaterThanOrEqual(5);
  expect(Math.max(...medida.eixoY) - Math.min(...medida.eixoY)).toBeLessThanOrEqual(1);
  expect(medida.rotulos.length).toBeGreaterThanOrEqual(10);
  for (const rotulo of medida.rotulos) {
    expect(rotulo.linhas, `rótulo "${rotulo.texto}" em linha única`).toBe(1);
  }
});

test('cadastros 3.4 B01 indicadores e grade Lançar', async ({ paginaAdmin }) => {
  const painel = await lerPainelCompletoApi(paginaAdmin);
  const linha = linhaDoPainel(painel.categorias, 'masc_comp');
  const presenca = painel.presencaMediaPercentual;
  const valorEmAberto = painel.valorEmAbertoCentavos;

  await paginaAdmin.setViewportSize({ width: 390, height: 844 });
  await paginaAdmin.goto('/admin');
  await aguardarPainelB01(paginaAdmin);
  await botaoDaCategoria(paginaAdmin, linha.nome).click();
  const resumo = resumoDaCategoria(paginaAdmin, linha.nome);
  await expect(resumo).toBeVisible();
  const numeros = quantidadeNoResumo(paginaAdmin, linha.nome);
  await expect(numeros).toHaveCount(4);
  await expect(numeros.nth(0)).toHaveText(String(linha.atletasAtivos));
  await expect(numeros.nth(1)).toHaveText(String(linha.cadastrosPendentes));
  await expect(numeros.nth(2)).toHaveText(
    presenca === null ? 'Sem dados' : `${presenca}%`,
  );
  expect(normalizarTexto(await numeros.nth(3).innerText())).toBe(
    normalizarTexto(formatarMoedaDoPainel(valorEmAberto)),
  );
  for (const rotulo of ['Atletas ativos', 'Cadastros pendentes', 'Presença média', 'Em aberto']) {
    await expect(resumo.getByText(rotulo, { exact: true })).toBeVisible();
  }
  await expect(descricaoDoSeletor(paginaAdmin, 'masc_comp')).toHaveText(
    `${textoAtletasAtivos(linha.atletasAtivos)} e ${textoPendencias(linha.pendingTotal)}`,
  );
  if (linha.pendingTotal > 0) {
    await expect(badgeDaCategoria(paginaAdmin, linha.nome)).toHaveText(
      String(linha.pendingTotal),
    );
  } else {
    await expect(badgeDaCategoria(paginaAdmin, linha.nome)).toHaveCount(0);
  }
  const fila = await lerFilaApi(paginaAdmin, 'masc_comp');
  expect(fila.length).toBe(linha.cadastrosPendentes);

  const lancar = paginaAdmin.locator('section[aria-labelledby="lancar-titulo"]');
  await expect(lancar.getByRole('heading', { name: 'Lançar', exact: true })).toBeVisible();
  const atalhos = [
    { href: '/admin/treinos', rotulo: 'Novo treino' },
    { href: '/admin/etapas', rotulo: 'Lançar etapa' },
    { href: '/admin/financeiro/nova-cobranca', rotulo: 'Nova cobrança' },
    { href: '/admin/agenda/novo-evento', rotulo: 'Novo evento' },
  ] as const;
  // As posições só valem depois da animação de entrada da seção.
  await lancar.evaluate(async (secao) => {
    const daSecao = document
      .getAnimations()
      .filter((animacao) =>
        (animacao.effect as KeyframeEffect | null)?.target?.contains(secao),
      );
    await Promise.all(daSecao.map((animacao) => animacao.finished));
  });
  const caixasDosAtalhos: number[] = [];
  for (const atalho of atalhos) {
    const link = lancar.locator(`a[href="${atalho.href}"]`);
    await expect(link).toBeVisible();
    await expect(link).toContainText(atalho.rotulo);
    const caixa = await link.boundingBox();
    expect(caixa?.height ?? 0).toBeGreaterThanOrEqual(44);
    caixasDosAtalhos.push(Math.round(caixa?.y ?? -1));
  }
  expect(new Set(caixasDosAtalhos).size).toBe(1);

  const proximos = paginaAdmin.locator('section[aria-labelledby="proximos-titulo"]');
  await expect(
    proximos.getByRole('heading', { name: 'Próximos compromissos', exact: true }),
  ).toBeVisible();
  await expect(proximos.getByRole('link', { name: 'Agenda de eventos', exact: true })).toHaveAttribute(
    'href',
    '/admin/agenda?category_id=masc_comp',
  );
  const esperados = painel.proximosCompromissos
    .filter((item) => item.categoriaId === 'masc_comp' || item.categoriaId === 'all')
    .slice(0, 3);
  if (esperados.length === 0) {
    await expect(
      proximos.getByText(`Nenhum compromisso próximo para ${linha.nome}.`),
    ).toBeVisible();
  } else {
    const itens = proximos.locator('.siena-fade-slide > div');
    await expect(itens).toHaveCount(esperados.length);
    const rotulosTipo: Record<string, string> = {
      treino: 'Treino',
      evento: 'Evento',
      etapa: 'Etapa',
    };
    for (const [indice, item] of esperados.entries()) {
      const cartao = itens.nth(indice);
      await expect(cartao.getByText(item.titulo, { exact: true })).toBeVisible();
      const inicioELocal = `${formatarInicioDoPainel(item.inicio)}${item.local ? ` · ${item.local}` : ''}`;
      const inicioNaTela = await cartao.locator('span.tabular-nums').innerText();
      expect(normalizarTexto(inicioNaTela)).toBe(normalizarTexto(inicioELocal));
      await expect(
        cartao.getByText(rotulosTipo[item.tipo] ?? 'Compromisso', { exact: true }),
      ).toBeVisible();
    }
  }
});

test('cadastros 3.4 B02 fila fiel ao Stitch preservando recuperação e abas', async ({
  paginaAdmin,
}) => {
  await paginaAdmin.setViewportSize({ width: 390, height: 844 });
  const painel = await lerPainelCompletoApi(paginaAdmin);
  const masc = linhaDoPainel(painel.categorias, 'masc_comp');
  const fem = linhaDoPainel(painel.categorias, 'fem_comp');
  const pendenteMasc = pendenteDaMassa(
    await lerFilaApi(paginaAdmin, 'masc_comp'),
    'mascCompPendente',
  );
  const pendenteFem = pendenteDaMassa(
    await lerFilaApi(paginaAdmin, 'fem_comp'),
    'femCompPendente',
  );
  const recusadaMasc = cadastroPorUsuario(
    await lerFilaApi(paginaAdmin, undefined, 'rejected'),
    CONTAS.mascCompRecusado.id,
  );

  await paginaAdmin.goto('/admin/cadastros?category_id=masc_comp');
  await aguardarB02(paginaAdmin, masc.nome);
  await expect(
    paginaAdmin.getByRole('heading', { name: 'Buscar conta', exact: true }),
  ).toBeVisible();
  const campoBusca = paginaAdmin.getByLabel('E-mail ou telefone');
  await expect(campoBusca).toBeVisible();
  await expect(paginaAdmin.getByRole('button', { name: 'Buscar', exact: true })).toBeVisible();
  const filtros = paginaAdmin.getByRole('group', { name: 'Filtros da fila' });
  await expect(filtros).toBeVisible();
  const pendentesTab = filtros.getByRole('button', { name: 'Pendentes', exact: true });
  const recusadasTab = filtros.getByRole('button', { name: 'Contas recusadas', exact: true });
  await expect(pendentesTab).toHaveAttribute('aria-pressed', 'true');
  await expect(recusadasTab).toHaveAttribute('aria-pressed', 'false');
  const cartao = cartaoDoCadastro(paginaAdmin, pendenteMasc.name);
  await expect(cartao).toBeVisible();
  await expect(cartao.getByText(`Declarou: ${masc.nome}`)).toBeVisible();
  for (const acao of ['Alterar', 'Aprovar', 'Recusar', 'Recuperar acesso']) {
    await expect(cartao.getByRole('button', { name: acao, exact: true })).toBeVisible();
  }

  await campoBusca.fill(CONTAS.mascCompPendente.identificador);
  await paginaAdmin.getByRole('button', { name: 'Buscar', exact: true }).click();
  const resultado = resultadoDaBuscaDeConta(paginaAdmin);
  await expect(resultado.getByText(pendenteMasc.name, { exact: true })).toBeVisible();
  await expect(resultado.getByText('Aguardando aprovação')).toBeVisible();
  const gatilhoRecuperar = resultado.getByRole('button', { name: 'Recuperar acesso' });
  await gatilhoRecuperar.click();
  const dialogo = paginaAdmin.getByRole('dialog', { name: 'Recuperar acesso' });
  await expect(dialogo).toBeVisible();
  await expect(dialogo.getByText(/30 minutos/).first()).toBeVisible();
  await expect(
    dialogo.getByRole('button', { name: 'Gerar link de recuperação' }),
  ).toBeVisible();
  await expect
    .poll(() =>
      paginaAdmin.evaluate(() => {
        const aberto = document.querySelector('[role="dialog"]');
        return aberto !== null && aberto.contains(document.activeElement);
      }),
    )
    .toBe(true);
  await paginaAdmin.keyboard.press('Escape');
  await expect(dialogo).toBeHidden();
  await expect(gatilhoRecuperar).toBeFocused();

  await recusadasTab.click();
  await expect(recusadasTab).toHaveAttribute('aria-pressed', 'true');
  await expect(pendentesTab).toHaveAttribute('aria-pressed', 'false');
  await expect(paginaAdmin.getByRole('heading', { name: /contas recusadas/ })).toBeVisible();
  const cartaoRecusada = cartaoDoCadastro(paginaAdmin, recusadaMasc.name);
  await expect(cartaoRecusada).toBeVisible();
  await expect(
    cartaoRecusada.getByRole('button', { name: 'Liberar', exact: true }),
  ).toBeVisible();
  await expect(
    cartaoRecusada.getByRole('button', { name: 'Recuperar acesso', exact: true }),
  ).toBeVisible();

  const abaB01 = await paginaAdmin.context().newPage();
  try {
    await abaB01.goto('/admin');
    await aguardarPainelB01(abaB01);
    await botaoDaCategoria(abaB01, fem.nome).click();
    await expect(recusadasTab).toHaveAttribute('aria-pressed', 'true');
    await expect(pendentesTab).toHaveAttribute('aria-pressed', 'false');
    await expect(cartaoRecusada).toBeVisible();
  } finally {
    await abaB01.close();
  }

  await pendentesTab.click();
  await expect(pendentesTab).toHaveAttribute('aria-pressed', 'true');
  await aguardarB02(paginaAdmin, fem.nome);
  await expect(botaoDaCategoria(paginaAdmin, fem.nome)).toHaveAttribute('aria-pressed', 'true');
  await expect(cartaoDoCadastro(paginaAdmin, pendenteFem.name)).toBeVisible();
  await expect(cartaoDoCadastro(paginaAdmin, pendenteMasc.name)).toBeHidden();
});

test('cadastros 3.4 revisão de comprovante atualiza a contagem do painel ao recuperar foco', async ({
  paginaAdmin,
  browser,
}) => {
  const { identidade, usuarioId } = await criarAtletaDescartavelAtivo(
    browser,
    paginaAdmin,
    '3-4-revisao',
    'fem_comp',
  );
  const sessaoTitular = await abrirSessaoDoTitular(browser, identidade);
  try {
    const painelAntes = await lerPainelApi(paginaAdmin);
    const femAntes = linhaDoPainel(painelAntes, 'fem_comp');
    const revisaoAntes = await lerFilaDaRevisaoApi(paginaAdmin, 'fem_comp');
    expect(revisaoAntes.length).toBe(femAntes.comprovantesPendentes);

    const cobranca = await criarCobrancaViaApi(paginaAdmin, {
      categoria: 'fem_comp',
      titulo: 'Cobranca E2E revisao 3.4',
      valorCentavos: 8800,
      atletaIds: [usuarioId],
    });
    const envio = await enviarComprovanteViaApi(sessaoTitular.pagina, cobranca.id);

    const painelComEnvio = await lerPainelApi(paginaAdmin);
    const femComEnvio = linhaDoPainel(painelComEnvio, 'fem_comp');
    expect(femComEnvio.comprovantesPendentes).toBe(femAntes.comprovantesPendentes + 1);
    expect(femComEnvio.pendingTotal).toBe(femAntes.pendingTotal + 1);

    await paginaAdmin.goto('/admin');
    await aguardarPainelB01(paginaAdmin);
    await botaoDaCategoria(paginaAdmin, femComEnvio.nome).click();
    await expect(resumoDaCategoria(paginaAdmin, femComEnvio.nome)).toBeVisible();
    await expect(badgeDaCategoria(paginaAdmin, femComEnvio.nome)).toHaveText(
      String(femComEnvio.pendingTotal),
    );
    await expect(quantidadeNoResumo(paginaAdmin, femComEnvio.nome).nth(1)).toHaveText(
      String(femComEnvio.cadastrosPendentes),
    );

    await confirmarComprovanteViaApi(paginaAdmin, cobranca.id, envio.id);
    const painelDepois = await lerPainelApi(paginaAdmin);
    const femDepois = linhaDoPainel(painelDepois, 'fem_comp');
    expect(femDepois.comprovantesPendentes).toBe(femAntes.comprovantesPendentes);
    expect(femDepois.pendingTotal).toBe(femAntes.pendingTotal);
    expect(femDepois.cadastrosPendentes).toBe(femAntes.cadastrosPendentes);

    await paginaAdmin.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(badgeDaCategoria(paginaAdmin, femComEnvio.nome)).toHaveText(
      String(femDepois.pendingTotal),
    );
    await expect(descricaoDoSeletor(paginaAdmin, 'fem_comp')).toHaveText(
      `${textoAtletasAtivos(femDepois.atletasAtivos)} e ${textoPendencias(femDepois.pendingTotal)}`,
    );
    await expect(quantidadeNoResumo(paginaAdmin, femComEnvio.nome).nth(1)).toHaveText(
      String(femDepois.cadastrosPendentes),
    );
  } finally {
    await sessaoTitular.contexto.close();
  }
});
