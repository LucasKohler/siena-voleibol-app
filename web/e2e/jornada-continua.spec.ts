// Jornada contínua (lote 7.1): cadastra uma atleta descartável em fem_base
// pela UI (A03→A06), aprova em B02, responde ao treino em A14, publica etapa
// e evento, envia e revisa um comprovante e confere o mesmo histórico em Home,
// Agenda e A21 com sessões novas no encerramento. A massa 1.2 é lida sem
// mutação; a conta sintética e seus dependentes saem no teardown 3.4.

import { expect, type Page } from '@playwright/test';

import { COMPROVANTE_PDF } from './fixtures/arquivos';
import {
  capturarPreferenciaDoAdmin,
  decidirCadastroNaB02,
  filaDeCadastros,
  limparContasDescartaveisCriadas,
  registrarContaDescartavel,
  registrarEtapaDescartavel,
  registrarEventoDescartavel,
  registrarTreinoDescartavel,
  restaurarPreferenciaDoAdmin,
  type PreferenciaDoAdmin,
} from './fixtures/cadastros';
import {
  abrirSessaoComCredenciais,
  cadastrarDescartavelNaUi,
  novaIdentidade,
} from './fixtures/identidade';
import {
  dataCivilNoFuso,
  esperarAgendaCarregada,
  esperarB08Pronta,
  horaCivilNoFuso,
  lerEventosDoAdmin,
  lerItensDoMes,
  rotuloDoMes,
} from './fixtures/agenda';
import {
  acessarComprovanteApi,
  baixarBytesDaUrl,
  consultarCobrancaDoAtleta,
  criarCobrancaApi,
  dataCivilDaquiA,
  exigirObjetoPrivadoNoBucket,
  executarCicloControlado,
  listarFilaDaCategoria,
  pedirJson,
  selecionarCategoria,
  tituloUnico as tituloFinanceiro,
} from './fixtures/financeiro';
import {
  avisosDaEtapa,
  corpoDeEtapa,
  criarEtapa,
  dataCivilSP,
  detalharEtapaDoAdmin,
  editarEtapa,
  horaCivilSP,
  lerCaixa,
  lerListaPublicada,
  responderDisponibilidade,
  somarHoras,
} from './fixtures/ligas';
import {
  lerCaixaDeNotificacoes,
  type CaixaDaCentralApi,
} from './fixtures/notificacoes';
import { abrirSessao, testComPapeis } from './fixtures/papeis';
import {
  criarTreino,
  detalheDoAdmin,
  detalheDoAtleta,
  listarTreinosDoAdmin,
  responderTreino,
  type PedidoDeTreino,
} from './fixtures/treinos';

const test = testComPapeis;

const TITULO_DA_JORNADA =
  '7.1 Jornada contínua entre atleta e administração preserva treino, convocação, evento e comprovante em novas sessões';

test.afterEach(() => {
  limparContasDescartaveisCriadas();
});

test.afterAll(() => {
  limparContasDescartaveisCriadas();
});

function escaparRegex(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function dataBRDeIso(data: string): string {
  const [ano, mes, dia] = data.split('-');
  return `${dia}/${mes}/${ano}`;
}

function horaBRDeHora(hora: string): string {
  return hora.replace(':', 'h');
}

function itemDaCaixa(pagina: Page, titulo: string) {
  return pagina.locator('main li[data-aviso]').filter({ hasText: titulo }).first();
}

function avisosPorTitulo(caixa: CaixaDaCentralApi, titulo: string) {
  return caixa.notifications.filter((aviso) => aviso.title === titulo);
}

test(TITULO_DA_JORNADA, async ({
  page,
  browser,
  paginaAdmin,
  paginaAdmin2,
  paginaCoach,
  paginaVisitante,
  abrirPaginaDe,
}) => {
  test.setTimeout(180_000);

  const sufixo = `${Date.now().toString(36)}-${Math.floor(Math.random() * 10_000)}`;
  const identidade = novaIdentidade('7.1 jornada');
  registrarContaDescartavel(identidade);

  let usuarioId: string | null = null;
  let tituloTreino = '';
  let tituloEvento = '';
  let paginaFemBaseTitular: Page | null = null;
  let preferenciaAdmin: PreferenciaDoAdmin | null = null;

  try {
    preferenciaAdmin = await capturarPreferenciaDoAdmin(paginaAdmin);
    // Outra categoria observada desde antes das mutações para comprovar que
    // nada da jornada vaza para a sua caixa ou para seus endpoints.
    const outraCategoria = await abrirPaginaDe('mascCompTitular');
    const caixaOutraAntes = await lerCaixaDeNotificacoes(outraCategoria.pagina);
    const femBaseTitular = await abrirPaginaDe('femBaseTitular');
    await abrirPaginaDe('femBaseSegundoTelefone');
    paginaFemBaseTitular = femBaseTitular.pagina;

    // 1. Cadastro real pela UI (A03→A06) e aprovação real em B02.
    usuarioId = await cadastrarDescartavelNaUi(page, identidade, 'fem_base');
    expect(usuarioId, 'user_id pendente após cadastro UI').not.toBe('');
    registrarContaDescartavel(identidade, usuarioId);

    await paginaAdmin.goto('/admin/cadastros?category_id=fem_base');
    // A preferência compartilhada do admin pode ter partido de outra categoria
    // (B01); seleciona a categoria da jornada pelo próprio seletor de B02.
    await selecionarCategoria(paginaAdmin, 'fem_base');
    const filaPendente = await filaDeCadastros(paginaAdmin, 'pending_approval', 'fem_base');
    const cadastro = filaPendente.find((item) => item.user_id === usuarioId);
    expect(cadastro, 'cadastro descartável na fila B02').toBeTruthy();
    const aprovacao = await decidirCadastroNaB02(paginaAdmin, cadastro!, 'aprovar');
    expect(aprovacao.status, JSON.stringify(aprovacao.corpo)).toBe(200);

    await page.goto('/cadastro/em-analise');
    await page.waitForURL('**/inicio', { timeout: 20_000 });

    // 2. Treino criado pelo admin em B03 e ausência registrada pela atleta em
    // A14; a justificativa aparece em B03 e não para outra atleta da categoria.
    tituloTreino = `Treino Jornada 7.1 ${sufixo}`;
    const observacao = 'Aula de laboratório no mesmo horário.';
    const pedidoDoTreino: PedidoDeTreino = {
      categoria: 'fem_base',
      titulo: tituloTreino,
      // 48 h: entra como próximo treino antes do treino da massa (+6 dias).
      data: dataCivilSP(48),
      hora_inicio: horaCivilSP(48),
      local: 'Ginásio Jornada 7.1',
    };
    const [treino] = await criarTreino(
      paginaAdmin,
      pedidoDoTreino,
      `e2e-7.1-treino-${sufixo}`,
    );
    registrarTreinoDescartavel(treino.id);

    const antesDoTreino = await detalheDoAdmin(paginaAdmin, treino.id);
    const totaisAntes = antesDoTreino.totais as {
      going: number;
      absent: number;
      pending: number;
      total: number;
    };

    await page.goto(`/treino?treino=${encodeURIComponent(treino.id)}`);
    const cartaoTreino = page.getByRole('region', { name: 'Treino selecionado' });
    await expect(cartaoTreino).toContainText(tituloTreino);
    const gatilhoAusencia = cartaoTreino.getByRole('button', { name: 'Não vou', exact: true });
    await gatilhoAusencia.focus();
    await expect(gatilhoAusencia).toBeFocused();
    await page.keyboard.press('Enter');
    const dialogoAusencia = page.getByRole('dialog', { name: 'Justificar ausência' });
    await expect(dialogoAusencia).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const aberto = document.querySelector('[role="dialog"]');
          return aberto !== null && aberto.contains(document.activeElement);
        }),
      )
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialogoAusencia).toBeHidden();
    await expect(gatilhoAusencia).toBeFocused();
    await gatilhoAusencia.click();
    await expect(page.getByRole('heading', { name: 'Justificar ausência' })).toBeVisible();
    await page.getByRole('button', { name: 'Estudos', exact: true }).click();
    await page.getByLabel('Detalhes (opcional)').fill(observacao);
    await page.getByRole('button', { name: 'Enviar justificativa' }).click();
    await expect(page.getByText('Ausência justificada', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Justificar ausência' })).toBeHidden();

    await page.reload();
    await expect(cartaoTreino).toContainText(tituloTreino);
    await expect(cartaoTreino).toContainText('Não vou');
    await expect(cartaoTreino).toContainText('Justificativa: Estudos');
    await expect(cartaoTreino).toContainText(observacao);
    const respostaAtleta = await detalheDoAtleta(page, treino.id);
    expect(respostaAtleta.resposta).toMatchObject({
      estado: 'absent',
      motivo: 'estudos',
      observacao,
      revisao: 1,
    });

    const depoisDoTreino = await detalheDoAdmin(paginaAdmin, treino.id);
    expect(depoisDoTreino.totais).toMatchObject({
      going: totaisAntes.going,
      absent: totaisAntes.absent + 1,
      pending: totaisAntes.pending - 1,
      total: totaisAntes.total,
    });
    expect(depoisDoTreino.ausentes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nome: identidade.nome, motivo: 'estudos', observacao }),
      ]),
    );

    await paginaAdmin.goto('/admin/treinos?category_id=fem_base');
    await expect(paginaAdmin.getByRole('button', { name: 'Novo treino' })).toBeVisible();
    await paginaAdmin
      .getByRole('button', { name: new RegExp(escaparRegex(tituloTreino)) })
      .click();
    await expect(paginaAdmin.getByRole('region', { name: 'Resumo do treino' })).toContainText(
      tituloTreino,
    );
    await paginaAdmin.getByRole('button', { name: /Não vão/ }).click();
    await expect(paginaAdmin.getByText(identidade.nome, { exact: false }).first()).toBeVisible();
    await expect(paginaAdmin.getByText('Estudos', { exact: true }).first()).toBeVisible();
    await expect(paginaAdmin.getByText(observacao, { exact: false }).first()).toBeVisible();

    const leituraMesmoGrupo = await pedirJson<Record<string, unknown>>(
      paginaFemBaseTitular,
      'GET',
      `/api/atleta/treinos/${encodeURIComponent(treino.id)}`,
    );
    expect(leituraMesmoGrupo.status).toBe(200);
    const textoMesmoGrupo = JSON.stringify(leituraMesmoGrupo.corpo);
    expect(textoMesmoGrupo).not.toContain(observacao);
    expect(textoMesmoGrupo).not.toContain(identidade.nome);

    // 3. Etapa publicada com a atleta convocada.
    const tituloEtapa = `Etapa Jornada 7.1 ${sufixo}`;
    const criada = await criarEtapa(
      paginaAdmin,
      corpoDeEtapa('fem_base', tituloEtapa, {
        liga: 'Liga Jornada 7.1',
        local: 'Ginásio Jornada 7.1',
        inicio: somarHoras(96),
        prazo: somarHoras(48),
        previsao: somarHoras(72),
      }),
    );
    registrarEtapaDescartavel(criada.id);
    const disponibilidade = await responderDisponibilidade(page, criada.id, true, 0);
    expect(disponibilidade.status, JSON.stringify(disponibilidade.corpo)).toBe(200);

    const atualEtapa = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
    const fechada = await editarEtapa(paginaAdmin, atualEtapa, {
      local: 'Ginásio Jornada 7.1 ajustado',
      prazo_disponibilidade: somarHoras(-3),
      previsao_publicacao: somarHoras(-2),
    });
    expect(fechada.revisao).toBe(2);
    if (process.env.SIENA_E2E_CONTRATO_TEMPO === '1') {
      await executarCicloControlado();
    }

    // A edição deixou o prazo no passado. No binário padrão a própria
    // gravação acorda as tarefas de fundo, que persistem
    // closed_waiting_list com revisão 3 em segundos; abrir o formulário antes disso
    // poderia capturar a revisão 2 e ver o clique Publicar ser invalidado
    // quando a passagem rodasse. Sincroniza com a transição real pela API
    // antes de abrir e preencher B05, sem repetir o clique nem mascarar o
    // conflito.
    await expect
      .poll(
        async () => {
          const atual = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
          return { estado: atual.estado, revisao: atual.revisao };
        },
        {
          message:
            'a etapa deve ser encerrada pelas tarefas de fundo antes de abrir B05',
          timeout: 15_000,
          intervals: [250, 500, 1000, 2000],
        },
      )
      .toEqual({ estado: 'closed_waiting_list', revisao: 3 });
    const encerrada = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
    expect(encerrada.estado).toBe('closed_waiting_list');
    expect(encerrada.revisao).toBe(3);

    const [respostaLista] = await Promise.all([
      paginaAdmin.waitForResponse((resposta) => {
        const url = new URL(resposta.url());
        return (
          resposta.request().method() === 'GET' &&
          url.pathname === '/api/admin/etapas' &&
          url.searchParams.get('categoria') === 'fem_base'
        );
      }),
      paginaAdmin.goto(
        `/admin/convocacoes?category_id=fem_base&etapa=${encodeURIComponent(criada.id)}`,
      ),
    ]);
    expect(respostaLista.status()).toBe(200);
    const listaCarregada = (await respostaLista.json()) as {
      etapas?: Array<{ id?: string; estado?: string; revisao?: number }>;
    };
    expect(
      listaCarregada.etapas?.find((etapa) => etapa.id === criada.id),
    ).toMatchObject({ estado: 'closed_waiting_list', revisao: 3 });
    await expect(
      paginaAdmin.getByRole('heading', { name: 'Selecione os convocados' }),
    ).toBeVisible();
    const caixaDaConvocada = paginaAdmin
      .locator('label', { hasText: identidade.nome })
      .locator('input[type="checkbox"]')
      .first();
    await expect(caixaDaConvocada).toBeVisible();
    await caixaDaConvocada.check();
    await expect(paginaAdmin.getByRole('button', { name: 'Publicar (1)' })).toBeEnabled();
    await paginaAdmin.getByRole('button', { name: 'Publicar (1)' }).click();
    const confirmarPublicacao = paginaAdmin.getByRole('dialog', {
      name: 'Publicar convocação',
    });
    await expect(confirmarPublicacao).toBeVisible();
    await expect(confirmarPublicacao).toContainText('1 convocado selecionado');
    await confirmarPublicacao.getByRole('button', { name: 'Publicar convocação' }).click();
    await expect(confirmarPublicacao).toBeHidden();

    const publicada = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
    expect(publicada.estado).toBe('published');
    const listaAtleta = await lerListaPublicada(page, criada.id);
    expect(listaAtleta.status).toBe(200);
    expect(listaAtleta.corpo.convocado).toBe(true);
    expect(listaAtleta.corpo.convocados.map((item) => item.id)).toContain(usuarioId);
    await page.goto(`/convocacoes?etapa=${encodeURIComponent(criada.id)}`);
    await expect(page.getByRole('heading', { name: 'Você foi convocado!' })).toBeVisible();
    await expect(page.getByLabel('Convocados da etapa')).toContainText(identidade.nome);

    // 4. Evento da categoria publicado em B08, pela página inteira dedicada
    // /admin/agenda/novo-evento, a partir do atalho do painel, com data/hora BR.
    const instanteEvento = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const dataEvento = dataCivilNoFuso(instanteEvento.toISOString());
    const horaEvento = horaCivilNoFuso(instanteEvento.toISOString());
    tituloEvento = `Jogo Jornada 7.1 ${sufixo}`;

    await paginaAdmin.goto('/admin');
    const seletorCategorias = paginaAdmin.getByRole('group', { name: 'Categorias' });
    const botaoFemBase = seletorCategorias.getByRole('button', {
      name: 'Feminino Base',
      exact: true,
    });
    if ((await botaoFemBase.getAttribute('aria-pressed')) !== 'true') {
      await botaoFemBase.click();
    }
    await expect(botaoFemBase).toHaveAttribute('aria-pressed', 'true');
    const abrirNovoEvento = paginaAdmin
      .getByRole('region', { name: 'Lançar' })
      .getByRole('link', { name: 'Novo evento' });
    await expect(abrirNovoEvento).toHaveAttribute('href', '/admin/agenda/novo-evento');
    await abrirNovoEvento.click();
    await paginaAdmin.waitForURL((url) => url.pathname === '/admin/agenda/novo-evento');
    await expect(
      paginaAdmin.getByRole('heading', { name: 'Novo evento', level: 1 }),
    ).toBeVisible();
    await expect(paginaAdmin.getByRole('dialog')).toHaveCount(0);
    const formularioEvento = paginaAdmin.getByRole('form', { name: 'Novo evento' });
    await expect(formularioEvento).toBeVisible();
    await expect(paginaAdmin.getByRole('region', { name: 'Formulário de novo evento' })).toBeVisible();
    await expect(formularioEvento.getByLabel('Mostrar para')).toHaveValue('fem_base');
    const campoData = formularioEvento.getByLabel('Data', { exact: true });
    const campoHora = formularioEvento.getByLabel('Horário');
    await expect(campoData).toHaveAttribute('placeholder', 'dd/mm/aaaa');
    await expect(campoHora).toHaveAttribute('placeholder', 'HHhMM');
    const botaoJogo = formularioEvento.getByRole('button', { name: 'Jogo', exact: true });
    await botaoJogo.click();
    await expect(botaoJogo).toHaveAttribute('aria-pressed', 'true');
    await formularioEvento.getByLabel('Título').fill(tituloEvento);
    await campoData.fill(dataBRDeIso(dataEvento));
    await campoHora.fill(horaBRDeHora(horaEvento));
    await expect(campoData).toHaveValue(dataBRDeIso(dataEvento));
    await expect(campoHora).toHaveValue(horaBRDeHora(horaEvento));
    await formularioEvento.getByLabel('Local').fill('Ginásio Jornada 7.1');
    await formularioEvento
      .getByLabel('Descrição (opcional)')
      .fill('Evento da jornada contínua 7.1');
    await formularioEvento.getByRole('button', { name: 'Publicar na agenda' }).click();
    await expect(paginaAdmin.getByText('Evento publicado na agenda.')).toBeVisible();
    await paginaAdmin.waitForURL((url) => url.pathname === '/admin/agenda');
    await esperarB08Pronta(paginaAdmin);
    const cartaoEvento = paginaAdmin.getByRole('article', {
      name: tituloEvento,
      exact: true,
    });
    await expect(cartaoEvento).toBeVisible();
    await expect(cartaoEvento).toContainText('Ginásio Jornada 7.1');

    const eventos = await lerEventosDoAdmin(paginaAdmin, 'fem_base');
    const evento = eventos.find((item) => item.titulo === tituloEvento);
    expect(evento, 'evento criado pela página B08').toBeTruthy();
    if (evento === undefined) {
      throw new Error('EVENTO-AUSENTE: criação em B08 não devolveu o evento na listagem');
    }
    expect(evento.category_id).toBe('fem_base');
    expect(evento.tipo).toBe('game');
    expect(dataCivilNoFuso(evento.inicio)).toBe(dataEvento);
    expect(horaCivilNoFuso(evento.inicio)).toBe(horaEvento);
    expect(evento.local).toBe('Ginásio Jornada 7.1');
    expect(evento.descricao).toBe('Evento da jornada contínua 7.1');
    registrarEventoDescartavel(evento.id);

    // 5. Cobrança individual, upload real pela titular, leitura privada no S3
    // e confirmação em B06.
    const tituloCobranca = tituloFinanceiro('jornada 7.1');
    const vencimento = dataCivilDaquiA(10);
    const valorCentavos = 7321;
    const [cobranca] = await criarCobrancaApi(paginaAdmin, {
      categoria: 'fem_base',
      titulo: tituloCobranca,
      valorCentavos,
      vencimento,
      atletaIds: [usuarioId],
    });
    expect(cobranca.atleta_id).toBe(usuarioId);

    await page.goto('/cobrancas');
    const linkCobranca = page.locator(`a[href="/cobrancas/${cobranca.id}"]`);
    await expect(linkCobranca).toBeVisible();
    await expect(linkCobranca).toContainText(tituloCobranca);
    await linkCobranca.click();
    await expect(page.getByRole('heading', { name: 'Pagar com PIX' })).toBeVisible();
    await expect(page.getByText(tituloCobranca, { exact: true }).first()).toBeVisible();
    await page
      .getByLabel('Arquivo do comprovante')
      .setInputFiles({
        name: COMPROVANTE_PDF.nome,
        mimeType: COMPROVANTE_PDF.tipoConteudo,
        buffer: Buffer.from(COMPROVANTE_PDF.bytes),
      });
    await page.getByRole('button', { name: 'Enviar comprovante' }).click();
    await expect(page.getByRole('heading', { name: 'Pagar com PIX' })).toBeHidden();
    await expect(linkCobranca).toContainText('Em análise');
    await page.waitForURL('**/cobrancas');

    const detalheEmAnalise = await consultarCobrancaDoAtleta(page, cobranca.id);
    expect(detalheEmAnalise.status).toBe('receipt_under_review');
    expect(detalheEmAnalise.comprovantes).toHaveLength(1);
    const envioId = detalheEmAnalise.comprovantes[0].id;
    const fila = await listarFilaDaCategoria(paginaAdmin, 'fem_base');
    expect(fila.find((item) => item.cobranca_id === cobranca.id)?.id).toBe(envioId);

    const acessoAtleta = await acessarComprovanteApi(page, 'atleta', cobranca.id, envioId);
    expect(acessoAtleta.status).toBe(200);
    const bytesDoArquivo = Buffer.from(COMPROVANTE_PDF.bytes);
    expect((await baixarBytesDaUrl(page, acessoAtleta.corpo.url)).equals(bytesDoArquivo)).toBe(
      true,
    );
    const acessoAdmin = await acessarComprovanteApi(
      paginaAdmin,
      'admin',
      cobranca.id,
      envioId,
    );
    expect(acessoAdmin.status).toBe(200);
    expect(new URL(acessoAdmin.corpo.url).searchParams.get('X-Amz-Expires')).toBe('300');
    expect(
      (await baixarBytesDaUrl(paginaAdmin, acessoAdmin.corpo.url)).equals(bytesDoArquivo),
    ).toBe(true);
    await exigirObjetoPrivadoNoBucket(`cobrancas/${cobranca.id}/${envioId}.pdf`);

    // 6. Atores e dados protegidos: visitante, outra categoria, titular
    // incorreto e papel sem permissão não leem nem persistem alterações.
    expect(
      (
        await pedirJson(
          paginaVisitante,
          'GET',
          `/api/atleta/cobrancas/${encodeURIComponent(cobranca.id)}`,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await pedirJson(
          paginaVisitante,
          'GET',
          `/api/admin/treinos/${encodeURIComponent(treino.id)}`,
        )
      ).status,
    ).toBe(401);
    await paginaVisitante.goto('/inicio');
    await expect(paginaVisitante).toHaveURL(/\/login/);

    const cobrancaOutra = await pedirJson<Record<string, unknown>>(
      outraCategoria.pagina,
      'GET',
      `/api/atleta/cobrancas/${encodeURIComponent(cobranca.id)}`,
    );
    expect(cobrancaOutra.status).not.toBe(200);
    expect(JSON.stringify(cobrancaOutra.corpo)).not.toContain(tituloCobranca);
    expect(
      (await acessarComprovanteApi(outraCategoria.pagina, 'atleta', cobranca.id, envioId))
        .status,
    ).toBe(404);
    expect(
      (
        await pedirJson(
          outraCategoria.pagina,
          'GET',
          `/api/atleta/treinos/${encodeURIComponent(treino.id)}`,
        )
      ).status,
    ).not.toBe(200);
    expect(
      (
        await pedirJson(
          outraCategoria.pagina,
          'GET',
          `/api/atleta/etapas/${encodeURIComponent(criada.id)}`,
        )
      ).status,
    ).toBe(404);
    expect((await lerListaPublicada(outraCategoria.pagina, criada.id)).status).toBe(404);
    expect(
      (
        await pedirJson(
          outraCategoria.pagina,
          'GET',
          `/api/atleta/agenda/eventos/${encodeURIComponent(evento.id)}`,
        )
      ).status,
    ).toBe(404);
    const respostaNegada = await responderTreino(outraCategoria.pagina, treino.id, {
      estado: 'going',
      revisao: 0,
    });
    expect(respostaNegada.status).not.toBe(200);

    const cobrancaTitularIncorreto = await pedirJson<Record<string, unknown>>(
      paginaFemBaseTitular,
      'GET',
      `/api/atleta/cobrancas/${encodeURIComponent(cobranca.id)}`,
    );
    expect(cobrancaTitularIncorreto.status).not.toBe(200);
    expect(JSON.stringify(cobrancaTitularIncorreto.corpo)).not.toContain(tituloCobranca);
    expect(
      (
        await acessarComprovanteApi(
          paginaFemBaseTitular,
          'atleta',
          cobranca.id,
          envioId,
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await pedirJson(
          paginaCoach,
          'GET',
          `/api/admin/treinos/${encodeURIComponent(treino.id)}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (await acessarComprovanteApi(paginaAdmin2, 'admin', cobranca.id, envioId)).status,
    ).toBe(403);

    const depoisDasTentativas = await detalheDoAdmin(paginaAdmin, treino.id);
    expect(depoisDasTentativas.totais).toEqual(depoisDoTreino.totais);
    expect(depoisDasTentativas.ausentes).toEqual(depoisDoTreino.ausentes);
    const aindaEmAnalise = await consultarCobrancaDoAtleta(page, cobranca.id);
    expect(aindaEmAnalise.status).toBe('receipt_under_review');
    expect(aindaEmAnalise.comprovantes).toHaveLength(1);

    await paginaAdmin.goto('/admin/financeiro');
    await selecionarCategoria(paginaAdmin, 'fem_base');
    const itemRevisao = paginaAdmin
      .getByRole('list', { name: 'Fila de revisão' })
      .locator('li')
      .filter({ hasText: tituloCobranca });
    await expect(itemRevisao).toBeVisible();
    await itemRevisao.getByRole('button', { name: 'Confirmar PIX' }).click();
    await expect(itemRevisao).toHaveCount(0);
    const detalhePago = await consultarCobrancaDoAtleta(page, cobranca.id);
    expect(detalhePago.status).toBe('paid');
    expect(
      detalhePago.comprovantes.find((comprovante) => comprovante.id === envioId)
        ?.resultado,
    ).toBe('confirmed');
    expect(
      (await listarFilaDaCategoria(paginaAdmin, 'fem_base')).some(
        (item) => item.cobranca_id === cobranca.id,
      ),
    ).toBe(false);

    // 7. Conferência na Home, Agenda e A21 da sessão da atleta.
    await page.goto('/inicio');
    const primeiroNome = identidade.nome.split(' ')[0];
    await expect(page.getByRole('heading', { name: primeiroNome, exact: true })).toBeVisible();
    const cartaoProximoTreino = page.locator('[data-card="proximo-treino"]');
    await expect(cartaoProximoTreino).toBeVisible();
    await expect(
      cartaoProximoTreino.getByRole('link', { name: 'Próximo treino' }),
    ).toHaveAttribute('href', `/treino?treino=${treino.id}`);
    await expect(cartaoProximoTreino).toContainText('Não vou');
    await expect(cartaoProximoTreino).toContainText('Ginásio Jornada 7.1');
    await expect(page.locator('a[href="/notificacoes"]')).toBeVisible();
    const cartaoAgenda = page.locator('[data-card="agenda"]');
    await expect(cartaoAgenda).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ver agenda' })).toHaveAttribute(
      'href',
      '/agenda',
    );
    await page.getByRole('link', { name: 'Ver agenda' }).click();
    await page.waitForURL('**/agenda');

    const mesTreino = dataCivilNoFuso(treino.inicio).slice(0, 7);
    const mesEtapa = dataCivilNoFuso(fechada.inicio).slice(0, 7);
    const mesEvento = dataCivilNoFuso(evento.inicio).slice(0, 7);
    const itensTreino = await lerItensDoMes(page, mesTreino);
    expect(
      itensTreino.itens.some((item) => item.id === treino.id && item.origem === 'treino'),
    ).toBe(true);
    const itensEtapa = await lerItensDoMes(page, mesEtapa);
    expect(itensEtapa.itens.find((item) => item.id === criada.id)?.origem).toBe('liga');
    const itensEvento = await lerItensDoMes(page, mesEvento);
    expect(itensEvento.itens.find((item) => item.id === evento.id)?.origem).toBe('evento');
    for (const [mes, titulo] of [
      [mesEvento, tituloEvento],
      [mesEtapa, tituloEtapa],
    ] as const) {
      await page.goto(`/agenda?mes=${mes}`);
      await esperarAgendaCarregada(page);
      await expect(page.getByRole('heading', { name: rotuloDoMes(mes) })).toBeVisible();
      await expect(page.getByRole('list', { name: 'Itens do mês' })).toContainText(titulo);
    }

    await page.goto('/cobrancas');
    const linkPaga = page.locator(`a[href="/cobrancas/${cobranca.id}"]`);
    await expect(linkPaga).toContainText('Paga');
    await linkPaga.click();
    await expect(page.getByRole('heading', { name: tituloCobranca })).toBeVisible();
    await expect(page.getByText('O clube confirmou o PIX desta cobrança.')).toBeVisible();

    await page.goto('/notificacoes');
    await expect(page.getByRole('heading', { name: 'Notificações' })).toBeVisible();
    const caixa = await lerCaixaDeNotificacoes(page);
    expect(caixa.unread_count).toBe(5);
    const titulosEsperados = [
      'Cadastro aprovado',
      'Nova cobrança',
      'Etapa de liga aberta',
      'Etapa de liga atualizada',
      'Convocação publicada',
    ];
    for (const titulo of titulosEsperados) {
      expect(avisosPorTitulo(caixa, titulo), titulo).toHaveLength(1);
      const item = itemDaCaixa(page, titulo);
      await expect(item, titulo).toBeVisible();
      await expect(item, titulo).toHaveAttribute('data-lido', 'false');
    }
    expect(avisosDaEtapa(await lerCaixa(page), criada.id, 'league_stage_opened')).toHaveLength(1);
    expect(avisosDaEtapa(await lerCaixa(page), criada.id, 'league_stage_updated')).toHaveLength(1);
    expect(avisosDaEtapa(await lerCaixa(page), criada.id, 'callup_published')).toHaveLength(1);
    await expect(itemDaCaixa(page, 'Nova cobrança').getByRole('link')).toHaveAttribute(
      'href',
      '/cobrancas',
    );
    const linkConvocacao = itemDaCaixa(page, 'Convocação publicada').getByRole('link');
    await expect(linkConvocacao).toHaveAttribute(
      'href',
      `/convocacoes?etapa=${criada.id}`,
    );
    await linkConvocacao.click();
    await page.waitForURL(
      (url) => url.pathname === '/convocacoes' && url.searchParams.get('etapa') === criada.id,
    );
    await expect(page.getByRole('heading', { name: 'Você foi convocado!' })).toBeVisible();
    const caixaDepoisDeLer = await lerCaixaDeNotificacoes(page);
    expect(caixaDepoisDeLer.unread_count).toBe(4);
    expect(avisosPorTitulo(caixaDepoisDeLer, 'Convocação publicada')[0]?.read_at).not.toBeNull();

    const caixaOutraDepois = await lerCaixaDeNotificacoes(outraCategoria.pagina);
    expect(caixaOutraDepois.notifications.map((aviso) => aviso.id)).toEqual(
      caixaOutraAntes.notifications.map((aviso) => aviso.id),
    );
    expect(caixaOutraDepois.unread_count).toBe(caixaOutraAntes.unread_count);

    // 8. Novas sessões de cada papel no encerramento, cruzando os resultados.
    const novasSessoes: Array<{ contexto: { close: () => Promise<void> } }> = [];
    try {
      const novaAdminSessao = await abrirSessao(browser, 'adminPrincipal');
      novasSessoes.push(novaAdminSessao);
      const novaAtletaSessao = await abrirSessaoComCredenciais(
        browser,
        identidade.email,
        identidade.senha,
      );
      novasSessoes.push(novaAtletaSessao);
      const novaOutraSessao = await abrirSessao(browser, 'mascCompTitular');
      novasSessoes.push(novaOutraSessao);
      const novaAdmin = novaAdminSessao.pagina;
      const novaAtleta = novaAtletaSessao.pagina;
      const novaOutra = novaOutraSessao.pagina;
      await novaAtleta.waitForURL('**/inicio', { timeout: 20_000 });

      const treinoNovo = await detalheDoAtleta(novaAtleta, treino.id);
      expect(treinoNovo.resposta).toMatchObject({
        estado: 'absent',
        motivo: 'estudos',
        observacao,
        revisao: 1,
      });
      const cobrancaNova = await consultarCobrancaDoAtleta(novaAtleta, cobranca.id);
      expect(cobrancaNova.status).toBe('paid');
      expect(
        cobrancaNova.comprovantes.find((comprovante) => comprovante.id === envioId)
          ?.resultado,
      ).toBe('confirmed');
      const listaNova = await lerListaPublicada(novaAtleta, criada.id);
      expect(listaNova.status).toBe(200);
      expect(listaNova.corpo.convocado).toBe(true);
      expect(listaNova.corpo.convocados.map((item) => item.id)).toContain(usuarioId);

      const caixaNova = await lerCaixaDeNotificacoes(novaAtleta);
      expect(caixaNova.unread_count).toBe(4);
      expect(caixaNova.notifications.map((aviso) => aviso.title).sort()).toEqual(
        [...titulosEsperados].sort(),
      );
      expect(avisosPorTitulo(caixaNova, 'Convocação publicada')[0]?.read_at).not.toBeNull();

      await novaAtleta.goto('/notificacoes');
      await expect(novaAtleta.getByRole('heading', { name: 'Notificações' })).toBeVisible();
      await expect(itemDaCaixa(novaAtleta, 'Convocação publicada')).toHaveAttribute(
        'data-lido',
        'true',
      );
      await expect(itemDaCaixa(novaAtleta, 'Cadastro aprovado')).toHaveAttribute(
        'data-lido',
        'false',
      );
      await expect(novaAtleta.getByText('4 avisos não lidos.')).toBeVisible();

      await novaAtleta.goto('/cobrancas');
      await expect(
        novaAtleta.locator(`a[href="/cobrancas/${cobranca.id}"]`),
      ).toContainText('Paga');
      await novaAtleta.goto(`/agenda?mes=${mesEvento}`);
      await esperarAgendaCarregada(novaAtleta);
      await expect(novaAtleta.getByRole('list', { name: 'Itens do mês' })).toContainText(
        tituloEvento,
      );

      const treinosNovoAdmin = await listarTreinosDoAdmin(novaAdmin, 'fem_base');
      expect(treinosNovoAdmin.some((item) => item.id === treino.id)).toBe(true);
      const detalheNovoAdmin = await detalheDoAdmin(novaAdmin, treino.id);
      expect(detalheNovoAdmin.ausentes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nome: identidade.nome, motivo: 'estudos', observacao }),
        ]),
      );
      const etapaNovaAdmin = await detalharEtapaDoAdmin(novaAdmin, criada.id);
      expect(etapaNovaAdmin.estado).toBe('published');
      const eventosNovoAdmin = await lerEventosDoAdmin(novaAdmin, 'fem_base');
      expect(eventosNovoAdmin.find((item) => item.id === evento.id)?.titulo).toBe(tituloEvento);
      expect(
        (await listarFilaDaCategoria(novaAdmin, 'fem_base')).some(
          (item) => item.cobranca_id === cobranca.id,
        ),
      ).toBe(false);

      const caixaNovaOutra = await lerCaixaDeNotificacoes(novaOutra);
      expect(caixaNovaOutra.notifications.map((aviso) => aviso.id)).toEqual(
        caixaOutraAntes.notifications.map((aviso) => aviso.id),
      );
      expect(caixaNovaOutra.unread_count).toBe(caixaOutraAntes.unread_count);
      expect(
        (
          await pedirJson(
            novaOutra,
            'GET',
            `/api/atleta/treinos/${encodeURIComponent(treino.id)}`,
          )
        ).status,
      ).not.toBe(200);
      expect(
        (
          await pedirJson(
            novaOutra,
            'GET',
            `/api/atleta/cobrancas/${encodeURIComponent(cobranca.id)}`,
          )
        ).status,
      ).toBe(404);
      expect((await lerListaPublicada(novaOutra, criada.id)).status).toBe(404);
      expect(
        (
          await pedirJson(
            novaOutra,
            'GET',
            `/api/atleta/agenda/eventos/${encodeURIComponent(evento.id)}`,
          )
        ).status,
      ).toBe(404);
    } finally {
      for (const sessao of novasSessoes) {
        await sessao.contexto.close();
      }
    }
  } finally {
    try {
      if (preferenciaAdmin !== null) {
        await restaurarPreferenciaDoAdmin(paginaAdmin, preferenciaAdmin);
      }
    } finally {
      limparContasDescartaveisCriadas();
    }
  }
});
