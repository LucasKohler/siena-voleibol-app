// 6.3 Web Push — consentimento e inscrição por instalação (A06/A22),
// preferências da conta, elegibilidade, entrega VAPID real, expiração de
// destino, resultado incerto e handlers do service worker no navegador.
//
// A configuração ausente é provada na seleção normal, contra a API real sem
// VAPID do runner padrão, sem receptor sintético. Os demais casos são
// exclusivos do contrato local de push, como nos contratos de tempo
// (zz-contrato-tempo.spec.ts) e OAuth (identidade-oauth.spec.ts): sem
// SIENA_E2E_CONTRATO_PUSH=1 eles nem são registrados; com a flag, a
// pré-condição do receptor de loopback e do canal de controle falha
// explicitamente em vez de pular. O runner sobe os dois somente com
// scripts/testar-e2e.ps1 -ProvedorPushLocal.
//
// O envio observado é o VAPID real da API: o receptor de loopback só desvia
// a conexão da origem sintética fixa e guarda metadados + corpo aes128gcm.
// O corpo é lido em memória pelo Node (fixtures/push.ts), fora da
// instrumentação do Playwright; Authorization e corpo cifrado nunca entram
// em mensagens de falha, logs, trace ou relatório. Cada contexto usa um
// PushManager/Notification sintético com par P-256 real por inscrição e
// chave privada só no localStorage do próprio contexto. Os eventos de push
// e clique no service worker real são explicitamente eventos de teste
// (dispatch manual no Worker), separados de qualquer entrega externa.

import { limparContasDescartaveisCriadas } from './fixtures/cadastros';

import { expect, type BrowserContext, type Page } from '@playwright/test';

import { CONTAS } from './fixtures/dados';
import { contarAvisosDeBoasVindas } from './fixtures/identidade';
import {
  abrirOutroDispositivoPush,
  aguardarServiceWorkerPronto,
  aprovarCadastroPush,
  atualizarPreferenciasPush,
  caminhoDoEndpoint,
  criarContaAtivaPush,
  criarContaAtivaSemMockPush,
  criarContaPendentePush,
  decifrarPayloadPush,
  definirComportamentoPush,
  dispararCliqueDeTeste,
  dispararPushDeTeste,
  entrarNaPaginaPush,
  instalacaoDaPagina,
  lerConfiguracaoPushApi,
  lerEstadoMockPush,
  lerMeuPerfilPush,
  lerStatusPushApi,
  limparEntregasPush,
  limparInscricaoLocalMock,
  listarEntregasPush,
  logoutPush,
  obterServiceWorker,
  prepararObservadorServiceWorker,
  restaurarComportamentoPush,
  verificarAutenticacaoVapid,
  verificarPrecondicaoPush,
  type AssinaturaMockPush,
  type ContaPush,
  type EntregaPush,
} from './fixtures/push';
import {
  criarCobrancaApi,
  dataCivilDaquiA,
  executarCicloControlado,
  fixarRelogioControlado,
  restaurarRelogioControlado,
} from './fixtures/financeiro';
import {
  avisosDaEtapa,
  cancelarSeAtiva,
  corpoDeEtapa,
  criarEtapa,
  detalharEtapaDoAdmin,
  lerCaixa,
  lerJson as lerJsonLigas,
  publicarEtapa,
  responderDisponibilidade,
  somarHoras,
} from './fixtures/ligas';
import { abrirContexto, testComPapeis } from './fixtures/papeis';
import { criarTreino, responderTreino } from './fixtures/treinos';

const test = testComPapeis;
const SELECAO_DE_CONTRATO = process.env.SIENA_E2E_CONTRATO_PUSH === '1';

interface DispositivoPush {
  contexto: BrowserContext;
  pagina: Page;
}

const UA_IOS_16_4 =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1';
const UA_IOS_16_3 =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1';

async function encerrarDispositivo(dispositivo: DispositivoPush | null | undefined): Promise<void> {
  if (!dispositivo) {
    return;
  }
  if (!dispositivo.pagina.isClosed()) {
    await logoutPush(dispositivo.pagina).catch(() => undefined);
  }
  await dispositivo.contexto.close().catch(() => undefined);
}

async function encerrarVarios(
  ...dispositivos: Array<DispositivoPush | null | undefined>
): Promise<void> {
  for (const dispositivo of dispositivos) {
    await encerrarDispositivo(dispositivo);
  }
}

function secaoPush(pagina: Page, finalidade: 'aprovacao' | 'treinos') {
  return pagina.locator(`section[aria-labelledby="push-${finalidade}"]`);
}

async function abrirMeuPerfil(pagina: Page): Promise<void> {
  await pagina.goto('/meu-perfil');
  await expect(pagina.getByRole('heading', { name: 'Meu Perfil', exact: true })).toBeVisible();
}

async function ativarPushEm(
  pagina: Page,
  finalidade: 'aprovacao' | 'treinos',
): Promise<{ instalacao: string; endpoint: string; assinatura: AssinaturaMockPush }> {
  const secao = secaoPush(pagina, finalidade);
  const botao = secao.getByRole('button', { name: 'Ativar notificações', exact: true });
  await expect(botao).toBeVisible();
  await botao.click();
  const mensagem =
    finalidade === 'aprovacao'
      ? 'Notificações ativadas neste dispositivo para o aviso de aprovação.'
      : 'Notificações ativadas neste dispositivo para os lembretes de treino.';
  await expect(secao.getByRole('status')).toHaveText(mensagem);
  const instalacao = await instalacaoDaPagina(pagina);
  await expect
    .poll(async () => (await lerStatusPushApi(pagina, instalacao)).inscrito)
    .toBe(true);
  const estado = await lerEstadoMockPush(pagina);
  if (estado.assinatura === null) {
    throw new Error('WEBPUSH-MOCK: ativação terminou sem assinatura sintética.');
  }
  return { instalacao, endpoint: estado.assinatura.endpoint, assinatura: estado.assinatura };
}

async function entregasDoEndpoint(endpoint: string): Promise<EntregaPush[]> {
  const caminho = caminhoDoEndpoint(endpoint);
  const todas = await listarEntregasPush();
  return todas.filter((entrega) => entrega.caminho === caminho);
}

async function esperarEntregasDoEndpoint(
  endpoint: string,
  quantidade: number,
): Promise<EntregaPush[]> {
  await expect
    .poll(async () => (await entregasDoEndpoint(endpoint)).length, { timeout: 15_000 })
    .toBe(quantidade);
  return entregasDoEndpoint(endpoint);
}

async function esperarCaminhoEConsulta(pagina: Page, esperado: string): Promise<void> {
  await expect
    .poll(
      () => {
        const url = new URL(pagina.url());
        return `${url.pathname}${url.search}`;
      },
      { timeout: 15_000 },
    )
    .toBe(esperado);
}

function chavePublicaDe(conta: ContaPush): Promise<string> {
  return lerConfiguracaoPushApi(conta.pagina).then((config) => {
    expect(config.status, config.texto).toBe(200);
    expect(config.disponivel).toBe(true);
    expect(config.chavePublica).not.toBe('');
    return config.chavePublica;
  });
}

function payloadDe(entrega: EntregaPush, assinatura: AssinaturaMockPush): Record<string, unknown> {
  return decifrarPayloadPush(entrega, assinatura).payload;
}

if (!SELECAO_DE_CONTRATO) {
  console.log(
    '[push] contrato local de push NÃO registrado na seleção normal: ' +
      'somente a configuração ausente real é exercitada; ligue ' +
      'SIENA_E2E_CONTRATO_PUSH=1 (scripts/testar-e2e.ps1 -ProvedorPushLocal) ' +
      'para selecionar os casos de receptor da 6.3.',
  );

  test.describe('push 6.3 (configuração real sem VAPID)', () => {
    test('6.3 A22: configuração ausente na API real mantém indisponível sem pedir permissão', async ({
      browser,
    }) => {
      const { identificador, senha } = CONTAS.mascBaseTitular;
      let conta: DispositivoPush | null = null;
      try {
        conta = await abrirOutroDispositivoPush(browser, { email: identificador, senha }, 'push-config-ausente');
        await abrirMeuPerfil(conta.pagina);

        const configuracao = await lerConfiguracaoPushApi(conta.pagina);
        expect(configuracao.status, configuracao.texto).toBe(200);
        expect(configuracao.disponivel).toBe(false);
        expect(configuracao.chavePublica).toBe('');
        expect(configuracao.texto).not.toContain('public_key');

        const secao = secaoPush(conta.pagina, 'treinos');
        await expect(secao.getByRole('status')).toHaveText(
          'As notificações estão indisponíveis no momento. Você continua usando esta tela normalmente.',
        );
        await expect(
          secao.getByRole('button', { name: 'Ativar notificações', exact: true }),
        ).toHaveCount(0);
        const estado = await lerEstadoMockPush(conta.pagina);
        expect(estado.pedidosPermissao).toBe(0);
        expect(estado.tentativasAssinatura).toBe(0);
        expect(estado.assinatura).toBeNull();
      } finally {
        await encerrarDispositivo(conta);
      }
    });
  });
}

if (SELECAO_DE_CONTRATO) {
  // A resposta do receptor traz Authorization e corpo cifrado; o trace do
  // Playwright nunca deve capturá-los em falha, log ou relatório.
  test.use({ trace: 'off' });

  test.describe('push 6.3 (contrato local)', () => {
    test.beforeEach(async () => {
      await verificarPrecondicaoPush();
      await restaurarComportamentoPush();
      await limparEntregasPush();
      await restaurarRelogioControlado();
    });

    test.afterEach(async () => {
      await restaurarComportamentoPush().catch(() => undefined);
      await restaurarRelogioControlado().catch(() => undefined);
      limparContasDescartaveisCriadas();
    });

    test('6.3 A06: opt-in durante análise recebe aviso de aprovação por VAPID uma única vez', async ({
      browser,
      paginaAdmin,
    }) => {
      let conta: ContaPush | null = null;
      try {
        conta = await criarContaPendentePush(browser, 'a06-aprovacao', 'masc_base');
        await conta.pagina.goto('/cadastro/em-analise');
        await expect(conta.pagina.getByRole('heading', { name: 'Cadastro enviado!' })).toBeVisible();
        await expect(conta.pagina.getByText('Em análise', { exact: true })).toBeVisible();
        await expect(conta.pagina.locator('a[href="/cadastro/categoria?editar=1"]')).toBeVisible();
        const secao = secaoPush(conta.pagina, 'aprovacao');
        await expect(
          secao.getByRole('button', { name: 'Ativar notificações', exact: true }),
        ).toBeVisible();

        const antes = await lerEstadoMockPush(conta.pagina);
        expect(antes.pedidosPermissao, 'montar A06 não pede permissão').toBe(0);
        expect(antes.tentativasAssinatura).toBe(0);

        const chavePublica = await chavePublicaDe(conta);
        const ativada = await ativarPushEm(conta.pagina, 'aprovacao');
        const estado = await lerEstadoMockPush(conta.pagina);
        expect(estado.pedidosPermissao).toBe(1);
        expect(estado.tentativasAssinatura).toBe(1);
        expect(estado.ultimaOpcaoAssinatura?.userVisibleOnly).toBe(true);
        expect(estado.ultimaOpcaoAssinatura?.applicationServerKey).toBe(chavePublica);
        await expect(conta.pagina.locator('a[href="/cadastro/categoria?editar=1"]')).toBeVisible();

        await aprovarCadastroPush(paginaAdmin, conta.userId);
        const ciclo = await executarCicloControlado();
        expect(ciclo.lembretes.enviados).toBeGreaterThanOrEqual(1);

        const entregas = await esperarEntregasDoEndpoint(ativada.endpoint, 1);
        const entrega = entregas[0];
        if (!entrega) {
          throw new Error('WEBPUSH-ENTREGA: boas-vindas sem entrega observada.');
        }
        verificarAutenticacaoVapid(entrega, chavePublica);
        const payload = payloadDe(entrega, ativada.assinatura);
        expect(payload.type).toBe('registration_approved');
        expect(payload.training_id).toBeUndefined();
        expect(payload.league_stage_id).toBeUndefined();
        expect(Number(entrega.ttl)).toBeGreaterThan(0);
        expect(Number(entrega.ttl)).toBeLessThanOrEqual(86_400);

        await expect.poll(() => contarAvisosDeBoasVindas(conta!.pagina)).toBe(1);
        const repetido = await executarCicloControlado();
        expect(repetido.lembretes.enviados).toBe(0);
        expect(await entregasDoEndpoint(ativada.endpoint)).toHaveLength(1);
        expect(await contarAvisosDeBoasVindas(conta.pagina)).toBe(1);
      } finally {
        await encerrarDispositivo(conta);
      }
    });

    test('6.3 A22: dois dispositivos preservam o outro no novo opt-in do primeiro', async ({
      browser,
      paginaAdmin,
    }) => {
      let contaA: ContaPush | null = null;
      let dispositivoB: DispositivoPush | null = null;
      try {
        contaA = await criarContaPendentePush(browser, 'dois-dispositivos-a', 'masc_base');
        await contaA.pagina.goto('/cadastro/em-analise');
        const ativadaA = await ativarPushEm(contaA.pagina, 'aprovacao');

        dispositivoB = await abrirOutroDispositivoPush(
          browser,
          contaA.identidade,
          'dois-dispositivos-b',
        );
        await dispositivoB.pagina.goto('/cadastro/em-analise');
        const ativadaB = await ativarPushEm(dispositivoB.pagina, 'aprovacao');
        expect(ativadaB.instalacao).not.toBe(ativadaA.instalacao);
        expect(ativadaB.endpoint).not.toBe(ativadaA.endpoint);
        expect((await lerStatusPushApi(contaA.pagina, ativadaA.instalacao)).inscrito).toBe(true);
        expect((await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao)).inscrito).toBe(
          true,
        );

        await aprovarCadastroPush(paginaAdmin, contaA.userId);
        await abrirMeuPerfil(contaA.pagina);
        await abrirMeuPerfil(dispositivoB.pagina);
        expect((await lerStatusPushApi(contaA.pagina, ativadaA.instalacao)).inscrito).toBe(true);
        expect((await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao)).inscrito).toBe(
          true,
        );

        const chavesAntigas = ativadaA.assinatura.keys;
        await limparInscricaoLocalMock(contaA.pagina);
        await contaA.pagina.reload();
        await expect
          .poll(async () => (await lerStatusPushApi(contaA!.pagina, ativadaA.instalacao)).inscrito)
          .toBe(false);
        const secaoA = secaoPush(contaA.pagina, 'treinos');
        await expect(
          secaoA.getByRole('button', { name: 'Ativar notificações', exact: true }),
        ).toBeVisible();
        expect((await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao)).inscrito).toBe(
          true,
        );

        const reativada = await ativarPushEm(contaA.pagina, 'treinos');
        expect(reativada.instalacao).toBe(ativadaA.instalacao);
        expect(reativada.endpoint).toBe(ativadaA.endpoint);
        expect(reativada.assinatura.keys.p256dh).not.toBe(chavesAntigas.p256dh);
        expect(reativada.assinatura.keys.auth).not.toBe(chavesAntigas.auth);
        expect((await lerStatusPushApi(contaA.pagina, reativada.instalacao)).inscrito).toBe(true);
        expect((await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao)).inscrito).toBe(
          true,
        );
        const estadoB = await lerEstadoMockPush(dispositivoB.pagina);
        expect(estadoB.assinatura?.endpoint).toBe(ativadaB.endpoint);
        expect(estadoB.assinatura?.keys.p256dh).toBe(ativadaB.assinatura.keys.p256dh);
      } finally {
        await encerrarVarios(dispositivoB, contaA);
      }
    });

    test('6.3 A22: saída reconcilia a inscrição da sessão sem revogar outro dispositivo e troca de conta isola o aparelho', async ({
      browser,
      paginaAdmin,
    }) => {
      let contaA: ContaPush | null = null;
      let dispositivoB: DispositivoPush | null = null;
      let contaC: ContaPush | null = null;
      try {
        contaA = await criarContaPendentePush(browser, 'conta-compartilhada-a', 'masc_base');
        await contaA.pagina.goto('/cadastro/em-analise');
        const ativadaA = await ativarPushEm(contaA.pagina, 'aprovacao');
        await aprovarCadastroPush(paginaAdmin, contaA.userId);

        dispositivoB = await abrirOutroDispositivoPush(
          browser,
          contaA.identidade,
          'conta-compartilhada-b',
        );
        await abrirMeuPerfil(dispositivoB.pagina);
        const ativadaB = await ativarPushEm(dispositivoB.pagina, 'treinos');
        await abrirMeuPerfil(contaA.pagina);

        await contaA.pagina.getByRole('button', { name: 'Sair da conta', exact: true }).click();
        await esperarCaminhoEConsulta(contaA.pagina, '/');
        expect((await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao)).inscrito).toBe(
          true,
        );

        await entrarNaPaginaPush(contaA.pagina, contaA.identidade, '/meu-perfil');
        await expect(contaA.pagina.getByRole('heading', { name: 'Meu Perfil', exact: true })).toBeVisible();
        await expect
          .poll(async () => (await lerStatusPushApi(contaA!.pagina, ativadaA.instalacao)).inscrito)
          .toBe(false);
        const secaoA = secaoPush(contaA.pagina, 'treinos');
        await expect(
          secaoA.getByRole('button', { name: 'Ativar notificações', exact: true }),
        ).toBeVisible();
        expect((await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao)).inscrito).toBe(
          true,
        );

        await logoutPush(contaA.pagina);
        await limparInscricaoLocalMock(contaA.pagina);

        contaC = await criarContaAtivaPush(browser, paginaAdmin, 'conta-compartilhada-c', 'masc_base');
        const identidadeC = contaC.identidade;
        await contaC.contexto.close();
        contaC = null;

        await entrarNaPaginaPush(contaA.pagina, identidadeC, '/meu-perfil');
        await expect(contaA.pagina.getByRole('heading', { name: 'Meu Perfil', exact: true })).toBeVisible();
        const ativadaC = await ativarPushEm(contaA.pagina, 'treinos');
        expect(ativadaC.instalacao).toBe(ativadaA.instalacao);
        expect(ativadaC.endpoint).toBe(ativadaA.endpoint);
        expect((await lerStatusPushApi(contaA.pagina, ativadaC.instalacao)).inscrito).toBe(true);
        expect((await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao)).inscrito).toBe(
          true,
        );
        const estadoB = await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao);
        expect(estadoB.inscrito).toBe(true);
        const perfilC = await lerMeuPerfilPush(contaA.pagina);
        expect(perfilC.athlete.name).toBe(identidadeC.nome);
      } finally {
        await encerrarVarios(dispositivoB, contaA, contaC);
      }
    });

    test('6.3 A22: PWA iOS instalado ativa e iOS na aba ou desatualizado apenas orienta sem pedir permissão', async ({
      browser,
      paginaAdmin,
    }) => {
      let conta: ContaPush | null = null;
      let aba: DispositivoPush | null = null;
      let antigo: DispositivoPush | null = null;
      let semSuporte: DispositivoPush | null = null;
      try {
        conta = await criarContaAtivaPush(
          browser,
          paginaAdmin,
          'ios-instalado',
          'masc_base',
          {
            instalado: true,
            userAgent: UA_IOS_16_4,
            plataforma: 'iPhone',
            pontosDeToque: 5,
          },
        );
        await abrirMeuPerfil(conta.pagina);
        const ativada = await ativarPushEm(conta.pagina, 'treinos');
        expect((await lerStatusPushApi(conta.pagina, ativada.instalacao)).inscrito).toBe(true);
        expect((await lerEstadoMockPush(conta.pagina)).pedidosPermissao).toBe(1);

        aba = await abrirOutroDispositivoPush(browser, conta.identidade, 'ios-aba', {
          instalado: false,
          userAgent: UA_IOS_16_4,
          plataforma: 'iPhone',
          pontosDeToque: 5,
        });
        await abrirMeuPerfil(aba.pagina);
        const secaoAba = secaoPush(aba.pagina, 'treinos');
        await expect(secaoAba.getByRole('status')).toHaveText(
          'No iPhone ou iPad, instale o app na Tela de Início para ativar as notificações.',
        );
        await expect(secaoAba.getByRole('button', { name: 'Ativar notificações', exact: true })).toHaveCount(0);
        expect((await lerEstadoMockPush(aba.pagina)).pedidosPermissao).toBe(0);
        await expect(aba.pagina.getByRole('heading', { name: 'Dados do atleta', exact: true })).toBeVisible();

        antigo = await abrirOutroDispositivoPush(browser, conta.identidade, 'ios-antigo', {
          instalado: true,
          userAgent: UA_IOS_16_3,
          plataforma: 'iPhone',
          pontosDeToque: 5,
        });
        await abrirMeuPerfil(antigo.pagina);
        const secaoAntigo = secaoPush(antigo.pagina, 'treinos');
        await expect(secaoAntigo.getByRole('status')).toHaveText(
          'Atualize o iOS para a versão 16.4 ou mais recente para ativar as notificações.',
        );
        await expect(
          secaoAntigo.getByRole('button', { name: 'Ativar notificações', exact: true }),
        ).toHaveCount(0);
        expect((await lerEstadoMockPush(antigo.pagina)).pedidosPermissao).toBe(0);

        semSuporte = await abrirOutroDispositivoPush(browser, conta.identidade, 'sem-suporte', {
          semSuporte: true,
        });
        await abrirMeuPerfil(semSuporte.pagina);
        const secaoSemSuporte = secaoPush(semSuporte.pagina, 'treinos');
        await expect(secaoSemSuporte.getByRole('status')).toHaveText(
          'Este navegador não oferece notificações push. Você continua usando esta tela normalmente.',
        );
        await expect(
          secaoSemSuporte.getByRole('button', { name: 'Ativar notificações', exact: true }),
        ).toHaveCount(0);
        expect((await lerEstadoMockPush(semSuporte.pagina)).pedidosPermissao).toBe(0);
      } finally {
        await encerrarVarios(semSuporte, antigo, aba, conta);
      }
    });

    test('6.3 A22: permissão negada, leitura pendente e falha de inscrição são estados distintos', async ({
      browser,
      paginaAdmin,
    }) => {
      let conta: ContaPush | null = null;
      let leitura: DispositivoPush | null = null;
      let falha: DispositivoPush | null = null;
      try {
        conta = await criarContaAtivaPush(browser, paginaAdmin, 'push-negado', 'masc_base', {
          permissaoInicial: 'default',
          respostaPermissao: 'denied',
        });
        await abrirMeuPerfil(conta.pagina);
        const secaoNegada = secaoPush(conta.pagina, 'treinos');
        await secaoNegada.getByRole('button', { name: 'Ativar notificações', exact: true }).click();
        await expect(secaoNegada.getByRole('status')).toHaveText(
          'A permissão de notificações está bloqueada neste dispositivo. Libere o acesso nas configurações do navegador e tente de novo.',
        );
        const estadoNegado = await lerEstadoMockPush(conta.pagina);
        expect(estadoNegado.pedidosPermissao).toBe(1);
        expect(estadoNegado.tentativasAssinatura).toBe(0);
        expect(estadoNegado.assinatura).toBeNull();
        expect((await lerStatusPushApi(conta.pagina, await instalacaoDaPagina(conta.pagina))).inscrito).toBe(
          false,
        );

        leitura = await abrirOutroDispositivoPush(browser, conta.identidade, 'push-leitura', {
          permissaoInicial: 'default',
        });
        await leitura.pagina.route('**/api/push/subscription', async (rota) => {
          if (rota.request().method() === 'GET') {
            await rota.abort('failed');
            return;
          }
          await rota.continue();
        });
        await abrirMeuPerfil(leitura.pagina);
        const secaoLeitura = secaoPush(leitura.pagina, 'treinos');
        await expect(secaoLeitura.getByRole('status')).toHaveText(
          'Não foi possível verificar as notificações deste dispositivo agora. Tente novamente; a conta continua intacta.',
        );
        await expect(
          secaoLeitura.getByRole('button', { name: 'Verificar novamente', exact: true }),
        ).toBeVisible();
        expect((await lerEstadoMockPush(leitura.pagina)).pedidosPermissao).toBe(0);
        await leitura.pagina.unroute('**/api/push/subscription');
        const recuperado = await lerStatusPushApi(
          leitura.pagina,
          await instalacaoDaPagina(leitura.pagina),
        );
        expect(recuperado.status, recuperado.texto).toBe(200);
        expect(recuperado.inscrito).toBe(false);
        await secaoLeitura.getByRole('button', { name: 'Verificar novamente', exact: true }).click();
        await expect(
          secaoLeitura.getByRole('button', { name: 'Ativar notificações', exact: true }),
        ).toBeVisible();

        falha = await abrirOutroDispositivoPush(browser, conta.identidade, 'push-falha', {
          permissaoInicial: 'default',
          respostaPermissao: 'granted',
          falhaAssinatura: true,
        });
        await abrirMeuPerfil(falha.pagina);
        const secaoFalha = secaoPush(falha.pagina, 'treinos');
        await secaoFalha.getByRole('button', { name: 'Ativar notificações', exact: true }).click();
        await expect(secaoFalha.getByRole('status')).toHaveText(
          'Não foi possível concluir a ação de notificações agora. Tente novamente.',
        );
        await expect(
          secaoFalha.getByRole('button', { name: 'Tentar novamente', exact: true }),
        ).toBeVisible();
        const estadoFalha = await lerEstadoMockPush(falha.pagina);
        expect(estadoFalha.pedidosPermissao).toBe(1);
        expect(estadoFalha.tentativasAssinatura).toBe(1);
        expect((await lerStatusPushApi(falha.pagina, await instalacaoDaPagina(falha.pagina))).inscrito).toBe(
          false,
        );
      } finally {
        await encerrarVarios(falha, leitura, conta);
      }
    });

    test('6.3 A22: mutações sem autorização ou de outra origem são recusadas sem afetar a inscrição', async ({
      browser,
      paginaAdmin,
    }) => {
      let conta: ContaPush | null = null;
      let visitante: BrowserContext | null = null;
      try {
        conta = await criarContaAtivaPush(browser, paginaAdmin, 'push-guardas', 'masc_base');
        await abrirMeuPerfil(conta.pagina);
        const ativada = await ativarPushEm(conta.pagina, 'treinos');
        const estado = await lerEstadoMockPush(conta.pagina);
        const assinatura = ativada.assinatura;
        const corpoValido = {
          endpoint: ativada.endpoint,
          keys: assinatura.keys,
          approval: false,
        };
        // Origem cruzada: o fetch do navegador não permite forjar Origin, então
        // a mutação sai pelo cliente HTTP do contexto (mesmos cookies de sessão).
        const urlAssinatura = `${new URL(conta.pagina.url()).origin}/api/push/subscription`;
        const cabecalhosCrossOrigin = {
          'content-type': 'application/json',
          'X-Push-Installation': ativada.instalacao,
          Origin: 'https://fora-do-app.invalid',
        };
        const leituraCrossOrigin = await conta.contexto.request.put(urlAssinatura, {
          headers: cabecalhosCrossOrigin,
          data: corpoValido,
        });
        const corpoLeituraCross = (await leituraCrossOrigin.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        expect(leituraCrossOrigin.status()).toBe(403);
        expect(corpoLeituraCross?.error?.code).toBe('forbidden');

        const exclusaoCrossOrigin = await conta.contexto.request.delete(urlAssinatura, {
          headers: {
            'X-Push-Installation': ativada.instalacao,
            Origin: 'https://fora-do-app.invalid',
          },
        });
        const corpoExclusaoCross = (await exclusaoCrossOrigin.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        expect(exclusaoCrossOrigin.status()).toBe(403);
        expect(corpoExclusaoCross?.error?.code).toBe('forbidden');
        expect((await lerStatusPushApi(conta.pagina, ativada.instalacao)).inscrito).toBe(true);

        const instalacaoInvalida = await conta.pagina.evaluate(
          async ({ corpo, origem }) => {
            const resposta = await fetch('/api/push/subscription', {
              method: 'PUT',
              credentials: 'same-origin',
              headers: {
                'content-type': 'application/json',
                Origin: origem,
                'X-Push-Installation': 'nao-e-uuid',
              },
              body: JSON.stringify(corpo),
            });
            const lido = (await resposta.json().catch(() => null)) as {
              error?: { code?: string };
            } | null;
            return { status: resposta.status, codigo: lido?.error?.code ?? '' };
          },
          { corpo: corpoValido, origem: new URL(conta.pagina.url()).origin },
        );
        expect(instalacaoInvalida.status).toBe(400);
        expect(instalacaoInvalida.codigo).toBe('invalid_request');

        const destinoForaAllowlist = await conta.pagina.evaluate(
          async ({ keys, origem }) => {
            const resposta = await fetch('/api/push/subscription', {
              method: 'PUT',
              credentials: 'same-origin',
              headers: {
                'content-type': 'application/json',
                Origin: origem,
                'X-Push-Installation': '22222222-2222-4222-8222-222222222222',
              },
              body: JSON.stringify({
                endpoint: 'https://fora-da-allowlist.invalid/push/abc',
                keys,
                approval: false,
              }),
            });
            const lido = (await resposta.json().catch(() => null)) as {
              error?: { code?: string };
            } | null;
            return { status: resposta.status, codigo: lido?.error?.code ?? '' };
          },
          { keys: assinatura.keys, origem: new URL(conta.pagina.url()).origin },
        );
        expect(destinoForaAllowlist.status).toBe(422);
        expect(destinoForaAllowlist.codigo).toBe('invalid_data');

        const destinoHttp = await conta.pagina.evaluate(
          async ({ keys, origem }) => {
            const resposta = await fetch('/api/push/subscription', {
              method: 'PUT',
              credentials: 'same-origin',
              headers: {
                'content-type': 'application/json',
                Origin: origem,
                'X-Push-Installation': '33333333-3333-4333-8333-333333333333',
              },
              body: JSON.stringify({
                endpoint: 'http://push.e2e.invalid/push/abc',
                keys,
                approval: false,
              }),
            });
            const lido = (await resposta.json().catch(() => null)) as {
              error?: { code?: string };
            } | null;
            return { status: resposta.status, codigo: lido?.error?.code ?? '' };
          },
          { keys: assinatura.keys, origem: new URL(conta.pagina.url()).origin },
        );
        expect(destinoHttp.status).toBe(422);
        expect(destinoHttp.codigo).toBe('invalid_data');
        expect((await lerStatusPushApi(conta.pagina, ativada.instalacao)).inscrito).toBe(true);

        visitante = await abrirContexto(browser);
        const pagVisitante = await visitante.newPage();
        await pagVisitante.goto('/login');
        const semSessao = await pagVisitante.evaluate(
          async ({ corpo, origem }) => {
            const resposta = await fetch('/api/push/subscription', {
              method: 'PUT',
              credentials: 'same-origin',
              headers: {
                'content-type': 'application/json',
                Origin: origem,
                'X-Push-Installation': '44444444-4444-4444-8444-444444444444',
              },
              body: JSON.stringify(corpo),
            });
            const lido = (await resposta.json().catch(() => null)) as {
              error?: { code?: string };
            } | null;
            return { status: resposta.status, codigo: lido?.error?.code ?? '' };
          },
          { corpo: corpoValido, origem: new URL(pagVisitante.url()).origin },
        );
        expect(semSessao.status).toBe(401);
        expect(semSessao.codigo).toBe('unauthorized');

        await paginaAdmin.goto('/admin/cadastros');
        const adminTentando = await paginaAdmin.evaluate(
          async ({ corpo, origem }) => {
            const resposta = await fetch('/api/push/subscription', {
              method: 'PUT',
              credentials: 'same-origin',
              headers: {
                'content-type': 'application/json',
                Origin: origem,
                'X-Push-Installation': '55555555-5555-4555-8555-555555555555',
              },
              body: JSON.stringify(corpo),
            });
            const lido = (await resposta.json().catch(() => null)) as {
              error?: { code?: string };
            } | null;
            return { status: resposta.status, codigo: lido?.error?.code ?? '' };
          },
          { corpo: corpoValido, origem: new URL(paginaAdmin.url()).origin },
        );
        expect(adminTentando.status).toBe(403);
        expect(adminTentando.codigo).toBe('forbidden');
        expect(estado.assinatura).not.toBeNull();
      } finally {
        if (visitante) {
          await visitante.close().catch(() => undefined);
        }
        await encerrarDispositivo(conta);
      }
    });

    test('6.3 A22/A21: lembretes 24h, manual e 5h respeitam janela, resposta pendente e preferência', async ({
      browser,
      paginaAdmin,
    }) => {
      let elegivel: ContaPush | null = null;
      let presente: ContaPush | null = null;
      let prefOff: ContaPush | null = null;
      try {
        elegivel = await criarContaAtivaPush(browser, paginaAdmin, 'treino-elegivel', 'masc_base');
        presente = await criarContaAtivaPush(browser, paginaAdmin, 'treino-presente', 'masc_base');
        prefOff = await criarContaAtivaPush(browser, paginaAdmin, 'treino-pref-off', 'masc_base');

        await abrirMeuPerfil(elegivel.pagina);
        const ativadaElegivel = await ativarPushEm(elegivel.pagina, 'treinos');
        await atualizarPreferenciasPush(elegivel.pagina, { treinos: true, liga: false });

        await abrirMeuPerfil(presente.pagina);
        const ativadaPresente = await ativarPushEm(presente.pagina, 'treinos');
        await atualizarPreferenciasPush(presente.pagina, { treinos: true, liga: false });

        await abrirMeuPerfil(prefOff.pagina);
        const ativadaPrefOff = await ativarPushEm(prefOff.pagina, 'treinos');
        await atualizarPreferenciasPush(prefOff.pagina, { treinos: false, liga: false });

        const chavePublica = await chavePublicaDe(elegivel);
        const titulo = `Treino Push 6.3 ${Date.now()}`;
        await fixarRelogioControlado('2030-08-09T19:00:00-03:00');
        const criados = await criarTreino(
          paginaAdmin,
          {
            categoria: 'masc_base',
            titulo,
            data: '2030-08-10',
            hora_inicio: '19:30',
            hora_fim: '21:00',
            local: 'Ginásio 6.3',
          },
          `6-3-treino-${Date.now()}`,
        );
        const treino = criados[0];
        if (!treino) {
          throw new Error('TREINOS-CONTRATO: criação sem sessão.');
        }
        const respostaPresente = await responderTreino(presente.pagina, treino.id, {
          estado: 'going',
          revisao: 0,
        });
        expect(respostaPresente.status, JSON.stringify(respostaPresente.corpo)).toBe(200);
        await limparEntregasPush();

        await fixarRelogioControlado('2030-08-09T19:29:59-03:00');
        await executarCicloControlado();
        expect(await entregasDoEndpoint(ativadaElegivel.endpoint)).toHaveLength(0);
        expect(await entregasDoEndpoint(ativadaPresente.endpoint)).toHaveLength(0);
        expect(await entregasDoEndpoint(ativadaPrefOff.endpoint)).toHaveLength(0);

        await fixarRelogioControlado('2030-08-09T19:30:00-03:00');
        const ciclo24 = await executarCicloControlado();
        expect(ciclo24.lembretes.fases).toBeGreaterThanOrEqual(1);
        const entrega24 = (await esperarEntregasDoEndpoint(ativadaElegivel.endpoint, 1))[0];
        if (!entrega24) {
          throw new Error('WEBPUSH-ENTREGA: lembrete 24h sem entrega observada.');
        }
        verificarAutenticacaoVapid(entrega24, chavePublica);
        const payload24 = payloadDe(entrega24, ativadaElegivel.assinatura);
        expect(payload24.type).toBe('training_reminder_24h');
        expect(payload24.training_id).toBe(treino.id);
        expect(payload24.league_stage_id).toBeUndefined();
        expect(await entregasDoEndpoint(ativadaPresente.endpoint)).toHaveLength(0);
        expect(await entregasDoEndpoint(ativadaPrefOff.endpoint)).toHaveLength(0);

        await executarCicloControlado();
        expect(await entregasDoEndpoint(ativadaElegivel.endpoint)).toHaveLength(1);

        const manual = await lerJsonLigas<{ error?: { code?: string } }>(
          paginaAdmin,
          'POST',
          `/api/admin/treinos/${treino.id}/lembrete`,
          { categoria: 'masc_base' },
        );
        expect(manual.status, JSON.stringify(manual.corpo)).toBe(200);
        await executarCicloControlado();
        const entregasManual = await esperarEntregasDoEndpoint(ativadaElegivel.endpoint, 2);
        const payloadsManual = entregasManual.map((entrega) =>
          payloadDe(entrega, ativadaElegivel!.assinatura),
        );
        expect(payloadsManual.some((payload) => payload.type === 'training_reminder_manual')).toBe(
          true,
        );
        expect(
          payloadsManual
            .filter((payload) => payload.type === 'training_reminder_manual')
            .every((payload) => payload.training_id === treino.id),
        ).toBe(true);
        expect(await entregasDoEndpoint(ativadaPresente.endpoint)).toHaveLength(0);
        expect(await entregasDoEndpoint(ativadaPrefOff.endpoint)).toHaveLength(0);

        await fixarRelogioControlado('2030-08-10T14:30:00-03:00');
        await executarCicloControlado();
        const entregas5h = await esperarEntregasDoEndpoint(ativadaElegivel.endpoint, 3);
        const payload5h = payloadDe(entregas5h[entregas5h.length - 1]!, ativadaElegivel.assinatura);
        expect(payload5h.type).toBe('training_reminder_5h');
        expect(payload5h.training_id).toBe(treino.id);
        expect(await entregasDoEndpoint(ativadaPresente.endpoint)).toHaveLength(0);
        expect(await entregasDoEndpoint(ativadaPrefOff.endpoint)).toHaveLength(0);

        await executarCicloControlado();
        expect(await entregasDoEndpoint(ativadaElegivel.endpoint)).toHaveLength(3);
      } finally {
        await restaurarRelogioControlado().catch(() => undefined);
        await encerrarVarios(prefOff, presente, elegivel);
      }
    });

    test('6.3 A21: aviso de liga e convocação respeitam a preferência da conta e preservam a central', async ({
      browser,
      paginaAdmin,
    }) => {
      let contaA: ContaPush | null = null;
      let contaB: ContaPush | null = null;
      let etapaId: string | null = null;
      try {
        contaA = await criarContaAtivaPush(browser, paginaAdmin, 'liga-pref-a', 'masc_base');
        contaB = await criarContaAtivaPush(browser, paginaAdmin, 'liga-pref-b', 'masc_base');
        await abrirMeuPerfil(contaA.pagina);
        const ativadaA = await ativarPushEm(contaA.pagina, 'treinos');
        await atualizarPreferenciasPush(contaA.pagina, { treinos: false, liga: true });
        await abrirMeuPerfil(contaB.pagina);
        const ativadaB = await ativarPushEm(contaB.pagina, 'treinos');
        await atualizarPreferenciasPush(contaB.pagina, { treinos: false, liga: true });
        const chavePublicaB = await chavePublicaDe(contaB);

        await limparEntregasPush();
        const titulo = `Etapa Push 6.3 ${Date.now()}`;
        const etapa = await criarEtapa(
          paginaAdmin,
          corpoDeEtapa('masc_base', titulo, {
            prazo: somarHoras(1),
            previsao: somarHoras(2),
            inicio: somarHoras(24),
            vagas: { outside_hitter: 2 },
          }),
        );
        etapaId = etapa.id;
        await atualizarPreferenciasPush(contaA.pagina, { liga: false });
        await executarCicloControlado();

        const aberturaB = (await esperarEntregasDoEndpoint(ativadaB.endpoint, 1))[0];
        if (!aberturaB) {
          throw new Error('WEBPUSH-ENTREGA: abertura de liga sem entrega observada.');
        }
        verificarAutenticacaoVapid(aberturaB, chavePublicaB);
        const payloadAbertura = payloadDe(aberturaB, ativadaB.assinatura);
        expect(payloadAbertura.type).toBe('league_stage_opened');
        expect(payloadAbertura.league_stage_id).toBe(etapa.id);
        expect(payloadAbertura.training_id).toBeUndefined();
        expect(await entregasDoEndpoint(ativadaA.endpoint)).toHaveLength(0);
        expect(avisosDaEtapa(await lerCaixa(contaA.pagina), etapa.id, 'league_stage_opened')).toHaveLength(
          1,
        );

        await limparEntregasPush();
        await atualizarPreferenciasPush(contaA.pagina, { liga: true });
        await atualizarPreferenciasPush(contaB.pagina, { liga: false });
        // Os dois atletas novos têm posição principal Ponteiro (outside_hitter)
        // e precisam responder disponibilidade antes do prazo para publicar.
        // A revisão da resposta começa em 0 (a da etapa é outro contador).
        const dispA = await responderDisponibilidade(contaA.pagina, etapa.id, true, 0);
        expect(dispA.status, JSON.stringify(dispA.corpo)).toBe(200);
        const dispB = await responderDisponibilidade(contaB.pagina, etapa.id, true, 0);
        expect(dispB.status, JSON.stringify(dispB.corpo)).toBe(200);
        // Avança o relógio para depois do prazo: o ciclo encerra a etapa e sobe a revisão.
        await fixarRelogioControlado(new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString());
        await executarCicloControlado();
        const etapaAtual = await detalharEtapaDoAdmin(paginaAdmin, etapa.id);
        expect(etapaAtual.revisao).toBeGreaterThan(etapa.revisao);
        expect(etapaAtual.estado).toBe('closed_waiting_list');
        const publicacao = await publicarEtapa(paginaAdmin, etapa.id, etapaAtual.revisao, [
          { atleta_id: contaA.userId, grupo: 'outside_hitter' },
          { atleta_id: contaB.userId, grupo: 'outside_hitter' },
        ]);
        expect(publicacao.status, JSON.stringify(publicacao.corpo)).toBe(200);
        await executarCicloControlado();

        const convocacaoA = (await esperarEntregasDoEndpoint(ativadaA.endpoint, 1))[0];
        if (!convocacaoA) {
          throw new Error('WEBPUSH-ENTREGA: convocação sem entrega observada.');
        }
        const payloadConvocacao = payloadDe(convocacaoA, ativadaA.assinatura);
        expect(payloadConvocacao.type).toBe('callup_published');
        expect(payloadConvocacao.league_stage_id).toBe(etapa.id);
        expect(await entregasDoEndpoint(ativadaB.endpoint)).toHaveLength(0);
        expect(avisosDaEtapa(await lerCaixa(contaB.pagina), etapa.id, 'callup_published')).toHaveLength(
          1,
        );
      } finally {
        if (etapaId !== null) {
          await atualizarPreferenciasPush(contaA!.pagina, { liga: false }).catch(() => undefined);
          await atualizarPreferenciasPush(contaB!.pagina, { liga: false }).catch(() => undefined);
          await cancelarSeAtiva(paginaAdmin, etapaId).catch(() => undefined);
        }
        await encerrarVarios(contaB, contaA);
      }
    });

    test('6.3 A21: nova cobrança só entrega com a preferência ligada e sem depender da resposta do provedor', async ({
      browser,
      paginaAdmin,
    }) => {
      let conta: ContaPush | null = null;
      let dispositivoB: DispositivoPush | null = null;
      try {
        conta = await criarContaAtivaPush(browser, paginaAdmin, 'cobranca-push-a', 'masc_base');
        await abrirMeuPerfil(conta.pagina);
        const ativadaA = await ativarPushEm(conta.pagina, 'treinos');
        dispositivoB = await abrirOutroDispositivoPush(browser, conta.identidade, 'cobranca-push-b');
        await abrirMeuPerfil(dispositivoB.pagina);
        const ativadaB = await ativarPushEm(dispositivoB.pagina, 'treinos');
        expect(ativadaB.instalacao).not.toBe(ativadaA.instalacao);
        expect(ativadaB.endpoint).not.toBe(ativadaA.endpoint);
        const chavePublica = await chavePublicaDe(conta);
        await atualizarPreferenciasPush(conta.pagina, { liga: false });
        await limparEntregasPush();

        const tituloSemPreferencia = `Cobrança sem push 6.3 ${Date.now()}`;
        const semPreferencia = await criarCobrancaApi(paginaAdmin, {
          categoria: 'masc_base',
          titulo: tituloSemPreferencia,
          valorCentavos: 1110,
          vencimento: dataCivilDaquiA(7),
          atletaIds: [conta.userId],
        });
        expect(semPreferencia.length).toBeGreaterThan(0);
        await conta.pagina.waitForTimeout(600);
        expect(await entregasDoEndpoint(ativadaA.endpoint)).toHaveLength(0);
        expect(await entregasDoEndpoint(ativadaB.endpoint)).toHaveLength(0);

        await atualizarPreferenciasPush(conta.pagina, { liga: true });
        await limparEntregasPush();
        const tituloComPreferencia = `Cobrança com push 6.3 ${Date.now()}`;
        const comPreferencia = await criarCobrancaApi(paginaAdmin, {
          categoria: 'masc_base',
          titulo: tituloComPreferencia,
          valorCentavos: 2220,
          vencimento: dataCivilDaquiA(7),
          atletaIds: [conta.userId],
        });
        expect(comPreferencia.length).toBeGreaterThan(0);
        const entregaA = (await esperarEntregasDoEndpoint(ativadaA.endpoint, 1))[0];
        const entregaB = (await esperarEntregasDoEndpoint(ativadaB.endpoint, 1))[0];
        if (!entregaA || !entregaB) {
          throw new Error('WEBPUSH-ENTREGA: nova cobrança sem entrega nas duas instalações.');
        }
        for (const [entrega, assinatura] of [
          [entregaA, ativadaA.assinatura],
          [entregaB, ativadaB.assinatura],
        ] as const) {
          verificarAutenticacaoVapid(entrega, chavePublica);
          const payload = payloadDe(entrega, assinatura);
          expect(payload).toEqual({ type: 'charge_created' });
          expect(Number(entrega.ttl)).toBeGreaterThan(0);
          expect(Number(entrega.ttl)).toBeLessThanOrEqual(86_400);
        }
        await conta.pagina.waitForTimeout(300);
        expect(await entregasDoEndpoint(ativadaA.endpoint)).toHaveLength(1);
        expect(await entregasDoEndpoint(ativadaB.endpoint)).toHaveLength(1);
      } finally {
        await encerrarVarios(dispositivoB, conta);
      }
    });

    test('6.3 web-push: 410 desativa só o destino removido e outro destino válido segue recebendo', async ({
      browser,
      paginaAdmin,
    }) => {
      let conta: ContaPush | null = null;
      let dispositivoB: DispositivoPush | null = null;
      try {
        conta = await criarContaPendentePush(browser, 'destino-410-a', 'masc_base');
        await conta.pagina.goto('/cadastro/em-analise');
        const ativadaA = await ativarPushEm(conta.pagina, 'aprovacao');

        dispositivoB = await abrirOutroDispositivoPush(browser, conta.identidade, 'destino-410-b');
        await dispositivoB.pagina.goto('/cadastro/em-analise');
        const ativadaB = await ativarPushEm(dispositivoB.pagina, 'aprovacao');
        const chavePublica = await chavePublicaDe(conta);

        await aprovarCadastroPush(paginaAdmin, conta.userId);
        await limparEntregasPush();
        await definirComportamentoPush({
          respostas: { [caminhoDoEndpoint(ativadaA.endpoint)]: 410 },
        });
        await executarCicloControlado();

        const entregaA = (await esperarEntregasDoEndpoint(ativadaA.endpoint, 1))[0];
        const entregaB = (await esperarEntregasDoEndpoint(ativadaB.endpoint, 1))[0];
        expect(entregaA?.resposta).toBe(410);
        expect(entregaB?.resposta).toBe(201);
        if (!entregaB) {
          throw new Error('WEBPUSH-ENTREGA: outro destino válido sem entrega observada.');
        }
        verificarAutenticacaoVapid(entregaB, chavePublica);
        expect(payloadDe(entregaB, ativadaB.assinatura).type).toBe('registration_approved');
        expect((await lerStatusPushApi(conta.pagina, ativadaA.instalacao)).inscrito).toBe(false);
        expect(
          (await lerStatusPushApi(dispositivoB.pagina, ativadaB.instalacao)).inscrito,
        ).toBe(true);

        await restaurarComportamentoPush();
        await atualizarPreferenciasPush(conta.pagina, { liga: true });
        await limparEntregasPush();
        const criadas = await criarCobrancaApi(paginaAdmin, {
          categoria: 'masc_base',
          titulo: `Cobrança destino válido 6.3 ${Date.now()}`,
          valorCentavos: 1330,
          vencimento: dataCivilDaquiA(7),
          atletaIds: [conta.userId],
        });
        expect(criadas.length).toBeGreaterThan(0);
        const entregaCobranca = (await esperarEntregasDoEndpoint(ativadaB.endpoint, 1))[0];
        if (!entregaCobranca) {
          throw new Error('WEBPUSH-ENTREGA: destino válido sem cobrança observada.');
        }
        expect(payloadDe(entregaCobranca, ativadaB.assinatura).type).toBe('charge_created');
        expect(await entregasDoEndpoint(ativadaA.endpoint)).toHaveLength(0);
        expect((await lerStatusPushApi(conta.pagina, ativadaA.instalacao)).inscrito).toBe(false);
      } finally {
        await restaurarComportamentoPush().catch(() => undefined);
        await encerrarVarios(dispositivoB, conta);
      }
    });

    test('6.3 web-push: resultado indeterminado preserva a inscrição e não reenvia automaticamente', async ({
      browser,
      paginaAdmin,
    }) => {
      let conta: ContaPush | null = null;
      try {
        conta = await criarContaPendentePush(browser, 'destino-incerto', 'masc_base');
        await conta.pagina.goto('/cadastro/em-analise');
        const ativada = await ativarPushEm(conta.pagina, 'aprovacao');
        const chavePublica = await chavePublicaDe(conta);
        await aprovarCadastroPush(paginaAdmin, conta.userId);
        await limparEntregasPush();
        await definirComportamentoPush({
          cortar: [caminhoDoEndpoint(ativada.endpoint)],
        });

        const ciclo = await executarCicloControlado();
        expect(ciclo.lembretes.indeterminados).toBeGreaterThanOrEqual(1);
        const entrega = (await esperarEntregasDoEndpoint(ativada.endpoint, 1))[0];
        expect(entrega?.cortada).toBe(true);
        expect(entrega?.resposta).toBe(0);
        expect((await lerStatusPushApi(conta.pagina, ativada.instalacao)).inscrito).toBe(true);

        const repetido = await executarCicloControlado();
        expect(repetido.lembretes.enviados).toBe(0);
        expect(repetido.lembretes.indeterminados).toBe(0);
        expect(await entregasDoEndpoint(ativada.endpoint)).toHaveLength(1);

        await restaurarComportamentoPush();
        await atualizarPreferenciasPush(conta.pagina, { liga: true });
        await limparEntregasPush();
        const criadas = await criarCobrancaApi(paginaAdmin, {
          categoria: 'masc_base',
          titulo: `Cobrança após incerto 6.3 ${Date.now()}`,
          valorCentavos: 1440,
          vencimento: dataCivilDaquiA(7),
          atletaIds: [conta.userId],
        });
        expect(criadas.length).toBeGreaterThan(0);
        const entregaCobranca = (await esperarEntregasDoEndpoint(ativada.endpoint, 1))[0];
        if (!entregaCobranca) {
          throw new Error('WEBPUSH-ENTREGA: inscrição preservada sem cobrança observada.');
        }
        verificarAutenticacaoVapid(entregaCobranca, chavePublica);
        expect(payloadDe(entregaCobranca, ativada.assinatura).type).toBe('charge_created');
      } finally {
        await restaurarComportamentoPush().catch(() => undefined);
        await encerrarDispositivo(conta);
      }
    });

    test('6.3 A21/service worker: conteúdo, destinos internos, fallback e clique por eventos de teste', async ({
      browser,
      paginaAdmin,
    }) => {
      let conta: ContaPush | null = null;
      try {
        conta = await criarContaAtivaSemMockPush(
          browser,
          paginaAdmin,
          'service-worker-push',
          'masc_base',
        );
        await conta.pagina.goto('/inicio');
        await aguardarServiceWorkerPronto(conta.pagina);
        const sw = await obterServiceWorker(conta.contexto);
        await prepararObservadorServiceWorker(sw);

        const treinoId = '11111111-1111-4111-8111-111111111111';
        const etapaId = '22222222-2222-4222-8222-222222222222';
        const casos: Array<{
          payload: Record<string, unknown>;
          titulo: string;
          corpo: string;
          tag: string;
          destino: string;
          renotify?: boolean;
        }> = [
          {
            payload: { type: 'training_reminder_24h', training_id: treinoId },
            titulo: 'Treino amanhã',
            corpo: 'Confirme sua presença no treino de amanhã.',
            tag: `training_reminder_24h:${treinoId}`,
            destino: `/treino?treino=${treinoId}`,
          },
          {
            payload: { type: 'training_reminder_5h', training_id: treinoId },
            titulo: 'Treino em 5 horas',
            corpo: 'Confirme sua presença antes do treino.',
            tag: `training_reminder_5h:${treinoId}`,
            destino: `/treino?treino=${treinoId}`,
          },
          {
            payload: { type: 'training_reminder_manual', training_id: treinoId },
            titulo: 'Lembrete de treino',
            corpo: 'Seu professor enviou um lembrete do treino.',
            tag: `training_reminder_manual:${treinoId}`,
            destino: `/treino?treino=${treinoId}`,
          },
          {
            payload: { type: 'registration_approved' },
            titulo: 'Cadastro aprovado',
            corpo: 'Seu cadastro foi aprovado. Toque para começar.',
            tag: 'registration_approved',
            destino: '/inicio',
          },
          {
            payload: { type: 'league_stage_opened', league_stage_id: etapaId },
            titulo: 'Nova etapa de liga',
            corpo: 'Uma nova etapa foi aberta. Veja em Convocações.',
            tag: `league_stage_opened:${etapaId}`,
            destino: `/convocacoes?etapa=${etapaId}`,
          },
          {
            payload: { type: 'league_stage_updated', league_stage_id: etapaId },
            titulo: 'Etapa de liga atualizada',
            corpo: 'Data, horário ou local de uma etapa foram alterados.',
            tag: `league_stage_updated:${etapaId}`,
            destino: `/convocacoes?etapa=${etapaId}`,
          },
          {
            payload: { type: 'league_stage_cancelled', league_stage_id: etapaId },
            titulo: 'Etapa de liga cancelada',
            corpo: 'Uma etapa foi cancelada. Veja em Convocações.',
            tag: `league_stage_cancelled:${etapaId}`,
            destino: `/convocacoes?etapa=${etapaId}`,
          },
          {
            payload: { type: 'callup_published', league_stage_id: etapaId },
            titulo: 'Convocação publicada',
            corpo: 'A lista de convocados foi publicada. Confira em Convocações.',
            tag: `callup_published:${etapaId}`,
            destino: `/convocacoes?etapa=${etapaId}`,
          },
          {
            payload: { type: 'charge_created' },
            titulo: 'Nova cobrança',
            corpo: 'Você tem uma nova cobrança. Toque para ver os detalhes.',
            tag: 'charge_created',
            destino: '/cobrancas',
            renotify: true,
          },
        ];

        for (const caso of casos) {
          const notificacao = await dispararPushDeTeste(sw, JSON.stringify(caso.payload));
          expect(notificacao.titulo).toBe(caso.titulo);
          expect(notificacao.opcoes.body).toBe(caso.corpo);
          expect(notificacao.opcoes.tag).toBe(caso.tag);
          expect(notificacao.opcoes.data).toEqual({ destino: caso.destino });
          expect(notificacao.opcoes.icon).toBe('/icons/icon-192.png');
          expect(notificacao.opcoes.lang).toBe('pt-BR');
          if (caso.renotify) {
            expect(notificacao.opcoes.renotify).toBe(true);
          } else {
            expect(notificacao.opcoes.renotify).toBeUndefined();
          }
        }

        const generico = await dispararPushDeTeste(sw, JSON.stringify({ type: 'desconhecido' }));
        expect(generico.titulo).toBe('A.E. Siena Voleibol');
        expect(generico.opcoes.body).toBe('Você tem uma nova notificação.');
        expect(generico.opcoes.tag).toBe('aviso');
        expect(generico.opcoes.data).toEqual({ destino: '/inicio' });

        const ilegivel = await dispararPushDeTeste(sw, '{payload-invalido');
        expect(ilegivel.titulo).toBe('A.E. Siena Voleibol');
        expect(ilegivel.opcoes.tag).toBe('aviso');
        expect(ilegivel.opcoes.data).toEqual({ destino: '/inicio' });

        const treinoSemId = await dispararPushDeTeste(
          sw,
          JSON.stringify({
            type: 'training_reminder_24h',
            training_id: '../../fora',
            destino: 'https://fora.invalid/treino',
          }),
        );
        expect(treinoSemId.titulo).toBe('Treino amanhã');
        expect(treinoSemId.opcoes.tag).toBe('training_reminder_24h');
        expect(treinoSemId.opcoes.data).toEqual({ destino: '/treino' });

        const ligaSemId = await dispararPushDeTeste(
          sw,
          JSON.stringify({ type: 'callup_published', league_stage_id: 'nao-uuid' }),
        );
        expect(ligaSemId.titulo).toBe('Convocação publicada');
        expect(ligaSemId.opcoes.tag).toBe('callup_published');
        expect(ligaSemId.opcoes.data).toEqual({ destino: '/convocacoes' });

        const ligaMaiuscula = await dispararPushDeTeste(
          sw,
          JSON.stringify({ type: 'league_stage_opened', league_stage_id: etapaId.toUpperCase() }),
        );
        expect(ligaMaiuscula.opcoes.tag).toBe(`league_stage_opened:${etapaId}`);
        expect(ligaMaiuscula.opcoes.data).toEqual({ destino: `/convocacoes?etapa=${etapaId}` });

        const cobranca = await dispararPushDeTeste(sw, JSON.stringify({ type: 'charge_created' }));
        const cliqueCobranca = await dispararCliqueDeTeste(
          sw,
          cobranca.opcoes.data as { destino?: unknown },
        );
        expect(cliqueCobranca.fechada).toBe(true);
        await esperarCaminhoEConsulta(conta.pagina, '/cobrancas');

        const treino = await dispararPushDeTeste(
          sw,
          JSON.stringify({ type: 'training_reminder_24h', training_id: treinoId }),
        );
        await dispararCliqueDeTeste(sw, treino.opcoes.data as { destino?: unknown });
        await esperarCaminhoEConsulta(conta.pagina, `/treino?treino=${treinoId}`);

        const convocacao = await dispararPushDeTeste(
          sw,
          JSON.stringify({ type: 'callup_published', league_stage_id: etapaId }),
        );
        await dispararCliqueDeTeste(sw, convocacao.opcoes.data as { destino?: unknown });
        await esperarCaminhoEConsulta(conta.pagina, `/convocacoes?etapa=${etapaId}`);

        await conta.pagina.goto('/cobrancas');
        await dispararCliqueDeTeste(sw, { destino: 'https://fora.invalid/treino' });
        await esperarCaminhoEConsulta(conta.pagina, '/inicio');

        await conta.pagina.goto('/cobrancas');
        await dispararCliqueDeTeste(sw, { destino: '/cobrancas?parametro=adulterado' });
        await esperarCaminhoEConsulta(conta.pagina, '/inicio');

        await conta.pagina.goto('/cobrancas');
        await dispararCliqueDeTeste(sw, { destino: `/convocacoes?etapa=${etapaId}&extra=1` });
        await esperarCaminhoEConsulta(conta.pagina, `/convocacoes?etapa=${etapaId}`);

        await conta.pagina.goto('/cobrancas');
        await dispararCliqueDeTeste(sw, {
          destino: `/convocacoes?etapa=${etapaId}&etapa=${etapaId}`,
        });
        await esperarCaminhoEConsulta(conta.pagina, '/inicio');

      } finally {
        await encerrarDispositivo(conta);
      }
    });
  });
}
