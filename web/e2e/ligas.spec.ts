import { expect, type Page } from '@playwright/test';

import { CONTAS, ETAPAS } from './fixtures/dados';
import { executarCicloControlado } from './fixtures/financeiro';
import { testComPapeis } from './fixtures/papeis';
import {
  avisosDaEtapa,
  cancelarSeAtiva,
  corpoDeEtapa,
  criarEtapa,
  dataCivilBRSP,
  detalharEtapaDoAdmin,
  detalharEtapaDoAtleta,
  editarEtapa,
  horaCivilBRSP,
  lerAgendaNoIntervalo,
  lerCaixa,
  lerListaPublicada,
  lerMontagemDeConvocacao,
  listarEtapasDoAdmin,
  listarEtapasDoAtleta,
  marcarAvisosDaEtapaComoLidos,
  publicarEtapa,
  responderDisponibilidade,
  somarHoras,
  tituloDaEtapa,
  vagasPadrao,
} from './fixtures/ligas';

function escaparRegex(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

testComPapeis(
  '4.2 B04 cadastro e autorização: admin lança etapa, atleta não administra e categoria recorta',
  async ({ paginaAdmin, abrirPaginaDe }) => {
    const titulo = tituloDaEtapa('B04 UI cadastro');
    const local = 'Ginásio Cadastro 4.2';
    let etapaId: string | null = null;
    let paginaAtleta: Page | null = null;
    let paginaSegunda: Page | null = null;

    try {
      await paginaAdmin.goto('/admin/etapas?category_id=fem_base');
      await expect(paginaAdmin.getByRole('heading', { name: 'Etapas' })).toBeVisible();
      const categoriaFemBase = paginaAdmin.getByRole('button', {
        name: 'Feminino Base',
        exact: true,
      });
      await expect(categoriaFemBase).toBeVisible();
      await categoriaFemBase.click();
      await expect(categoriaFemBase).toHaveAttribute('aria-pressed', 'true');

      await paginaAdmin.getByRole('button', { name: 'Lançar etapa' }).click();
      const formulario = paginaAdmin.getByRole('dialog', { name: 'Lançar etapa' });
      await expect(formulario).toBeVisible();
      await expect(formulario).toContainText('Feminino Base');

      await formulario.locator('input[name="liga"]').fill('Liga E2E 4.2');
      await formulario.locator('input[name="titulo"]').fill(titulo);
      const inicioData = formulario.locator('input[name="inicio_data"]');
      const inicioHora = formulario.locator('input[name="inicio_hora"]');
      const prazoData = formulario.locator('input[name="prazo_data"]');
      const prazoHora = formulario.locator('input[name="prazo_hora"]');
      const previsaoData = formulario.locator('input[name="previsao_data"]');
      const previsaoHora = formulario.locator('input[name="previsao_hora"]');
      for (const campoData of [inicioData, prazoData, previsaoData]) {
        await expect(campoData).toHaveAttribute('placeholder', 'dd/mm/aaaa');
      }
      for (const campoHora of [inicioHora, prazoHora, previsaoHora]) {
        await expect(campoHora).toHaveAttribute('placeholder', 'HHhMM');
      }
      await inicioData.fill(dataCivilBRSP(96));
      await inicioHora.fill(horaCivilBRSP(96));
      await expect(inicioData).toHaveValue(dataCivilBRSP(96));
      await expect(inicioHora).toHaveValue(horaCivilBRSP(96));
      await formulario.locator('input[name="local"]').fill(local);
      await prazoData.fill(dataCivilBRSP(48));
      await prazoHora.fill(horaCivilBRSP(48));
      await previsaoData.fill(dataCivilBRSP(72));
      await previsaoHora.fill(horaCivilBRSP(72));
      await expect(prazoData).toHaveValue(dataCivilBRSP(48));
      await expect(prazoHora).toHaveValue(horaCivilBRSP(48));
      await expect(previsaoData).toHaveValue(dataCivilBRSP(72));
      await expect(previsaoHora).toHaveValue(horaCivilBRSP(72));

      const vagas = vagasPadrao({ unassigned: 0 });
      for (const [grupo, quantidade] of Object.entries(vagas)) {
        await formulario.locator(`input[name="vagas_${grupo}"]`).fill(String(quantidade));
      }

      await formulario.getByRole('button', { name: 'Lançar e abrir disponibilidade' }).click();
      await expect(formulario).toBeHidden();
      await expect(paginaAdmin.getByLabel('Etapas da categoria')).toContainText(titulo);

      const iniciais = await listarEtapasDoAdmin(paginaAdmin, 'fem_base');
      const criada = iniciais.find((etapa) => etapa.titulo === titulo);
      expect(
        criada,
        `a etapa lançada pela UI deve aparecer na listagem da categoria; títulos: ${iniciais.map((etapa) => etapa.titulo).join(' | ')}`,
      ).toBeTruthy();
      etapaId = criada!.id;

      await expect(
        paginaAdmin.getByRole('button', { name: new RegExp(escaparRegex(titulo)) }),
      ).toBeVisible();
      await paginaAdmin
        .getByRole('button', { name: new RegExp(escaparRegex(titulo)) })
        .click();
      const detalhe = paginaAdmin.getByLabel('Detalhe da etapa');
      await expect(detalhe).toContainText(titulo);
      await expect(detalhe).toContainText(local);
      await expect(detalhe).toContainText(/aberta/i);

      const recorte = await listarEtapasDoAdmin(paginaAdmin, 'masc_comp');
      expect(recorte.some((etapa) => etapa.titulo === titulo)).toBe(false);

      const atleta = await abrirPaginaDe('femBaseTitular');
      paginaAtleta = atleta.pagina;
      const segunda = await abrirPaginaDe('femBaseSegundoTelefone');
      paginaSegunda = segunda.pagina;
      const tentativaDeCadastro = await atleta.pagina.evaluate(
        async ({ corpo }) => {
          const resposta = await fetch('/api/admin/etapas', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'content-type': 'application/json',
              Origin: window.location.origin,
            },
            body: JSON.stringify(corpo),
          });
          return resposta.status;
        },
        { corpo: corpoDeEtapa('fem_base', tituloDaEtapa('B04 negado')) },
      );
      expect(tentativaDeCadastro).toBe(403);

      await atleta.pagina.goto('/admin/etapas?category_id=fem_base');
      expect(new URL(atleta.pagina.url()).pathname).toBe('/inicio');
      await expect(atleta.pagina.getByRole('heading', { name: 'Etapas' })).toHaveCount(0);
    } finally {
      if (etapaId !== null) {
        await cancelarSeAtiva(paginaAdmin, etapaId);
        for (const pagina of [paginaAtleta, paginaSegunda]) {
          if (pagina !== null) {
            await marcarAvisosDaEtapaComoLidos(pagina, etapaId);
          }
        }
      }
    }
  },
);

testComPapeis(
  '4.2 A15 A17: resposta, alteração e fechamento da disponibilidade com previsão',
  async ({ paginaAdmin, abrirPaginaDe }) => {
    const titulo = tituloDaEtapa('A15 A17 prazo');
    let etapaId: string | null = null;
    let paginaAtleta: Page | null = null;
    let paginaSegunda: Page | null = null;

    try {
      const criada = await criarEtapa(paginaAdmin, corpoDeEtapa('fem_base', titulo));
      etapaId = criada.id;

      const titular = await abrirPaginaDe('femBaseTitular');
      const pagina = titular.pagina;
      paginaAtleta = pagina;
      const segunda = await abrirPaginaDe('femBaseSegundoTelefone');
      paginaSegunda = segunda.pagina;
      await pagina.goto(`/convocacoes?etapa=${criada.id}`);
      const abas = pagina.getByRole('tablist', { name: 'Seções de convocações' });
      const abaDisponibilidade = abas.getByRole('tab', { name: 'Disponibilidade' });
      const abaConvocados = abas.getByRole('tab', { name: 'Convocados' });
      await expect(abas).toBeVisible();
      await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
      await expect(abaConvocados).toHaveAttribute('aria-selected', 'false');

      await abaConvocados.click();
      await expect(abaConvocados).toHaveAttribute('aria-selected', 'true');
      await expect(
        pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
      ).toBeVisible();
      await expect(pagina.getByText('Sua resposta: não registrada')).toBeVisible();
      await abaDisponibilidade.click();
      await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
      await expect(
        pagina.getByRole('heading', { name: 'Você estará disponível para esta etapa?' }),
      ).toBeVisible();
      await pagina.getByText('Não estarei disponível', { exact: true }).click();
      await pagina.getByRole('button', { name: 'Confirmar disponibilidade' }).click();

      await expect(
        pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
      ).toBeVisible();
      await expect(pagina.getByText('Sua resposta: indisponível')).toBeVisible();
      await expect(pagina.getByText(new RegExp(`A comissão publica os convocados de ${escaparRegex(titulo)} com previsão para`))).toBeVisible();
      await expect(pagina.getByText(/^Pode alterar até /)).toBeVisible();
      await expect(pagina.getByRole('button', { name: 'Alterar' })).toBeVisible();

      await abaConvocados.click();
      await expect(abaConvocados).toHaveAttribute('aria-selected', 'true');
      await expect(
        pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
      ).toBeVisible();
      await expect(pagina.getByText('Sua resposta: indisponível')).toBeVisible();
      await abaDisponibilidade.click();
      await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
      await expect(pagina.getByRole('button', { name: 'Alterar' })).toBeVisible();

      const aposNegativa = await detalharEtapaDoAtleta(pagina, criada.id);
      expect(aposNegativa.status).toBe(200);
      expect(aposNegativa.corpo.disponibilidade_aberta).toBe(true);
      expect(aposNegativa.corpo.disponibilidade).toMatchObject({
        disponivel: false,
        revisao: 1,
      });

      await pagina.getByRole('button', { name: 'Alterar' }).click();
      await expect(
        pagina.getByRole('heading', { name: 'Alterar sua disponibilidade' }),
      ).toBeVisible();
      await pagina.getByText('Estou disponível', { exact: true }).click();
      await pagina.getByRole('button', { name: 'Salvar alteração' }).click();
      await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
      await expect(pagina.getByRole('button', { name: 'Alterar' })).toBeVisible();

      const aposAlteracao = await detalharEtapaDoAtleta(pagina, criada.id);
      expect(aposAlteracao.status).toBe(200);
      expect(aposAlteracao.corpo.disponibilidade).toMatchObject({
        disponivel: true,
        revisao: 2,
      });

      await pagina.reload();
      await expect(
        pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
      ).toBeVisible();
      await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();

      const outraCategoria = await abrirPaginaDe('femCompTitular');
      const negado = await detalharEtapaDoAtleta(outraCategoria.pagina, criada.id);
      expect(negado.status).toBe(404);
      const etapasDaOutra = await listarEtapasDoAtleta(outraCategoria.pagina);
      expect(etapasDaOutra.some((etapa) => etapa.id === criada.id)).toBe(false);
      const listaAntesDePublicar = await lerListaPublicada(outraCategoria.pagina, criada.id);
      expect(listaAntesDePublicar.status).toBe(404);

      const atual = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      const fechada = await editarEtapa(paginaAdmin, atual, {
        prazo_disponibilidade: somarHoras(-3),
        previsao_publicacao: somarHoras(-2),
      });
      expect(fechada.revisao).toBe(2);

      await pagina.reload();
      await expect(
        pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
      ).toBeVisible();
      await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
      await expect(pagina.getByText('O prazo para alterar encerrou.')).toBeVisible();
      await expect(pagina.getByRole('button', { name: 'Alterar' })).toHaveCount(0);

      const tentativaAposPrazo = await responderDisponibilidade(pagina, criada.id, false, 2);
      expect(tentativaAposPrazo.status).toBe(403);
      const depoisDoPrazo = await detalharEtapaDoAtleta(pagina, criada.id);
      expect(depoisDoPrazo.corpo.disponibilidade_aberta).toBe(false);
      expect(depoisDoPrazo.corpo.disponibilidade).toMatchObject({
        disponivel: true,
        revisao: 2,
      });
    } finally {
      if (etapaId !== null) {
        await cancelarSeAtiva(paginaAdmin, etapaId);
        for (const pagina of [paginaAtleta, paginaSegunda]) {
          if (pagina !== null) {
            await marcarAvisosDaEtapaComoLidos(pagina, etapaId);
          }
        }
      }
    }
  },
);

testComPapeis(
  '4.2 A17: abas, estado em breve e lembrete local preservado entre Disponibilidade e Convocados',
  async ({ abrirPaginaDe }) => {
    const atleta = await abrirPaginaDe('mascCompTitular');
    const pagina = atleta.pagina;
    await pagina.setViewportSize({ width: 390, height: 844 });
    await pagina.goto(`/convocacoes?etapa=${ETAPAS.abertaMascComp}`);
    const abas = pagina.getByRole('tablist', { name: 'Seções de convocações' });
    await expect(abas).toBeVisible();
    const caixaAbas = await abas.boundingBox();
    expect(caixaAbas).not.toBeNull();
    expect(caixaAbas!.x).toBeGreaterThanOrEqual(0);
    expect(caixaAbas!.x + caixaAbas!.width).toBeLessThanOrEqual(390.5);
    const abaDisponibilidade = abas.getByRole('tab', { name: 'Disponibilidade' });
    const abaConvocados = abas.getByRole('tab', { name: 'Convocados' });
    await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
    await expect(abaConvocados).toHaveAttribute('aria-selected', 'false');
    for (const aba of [abaDisponibilidade, abaConvocados]) {
      const caixa = await aba.boundingBox();
      expect(caixa).not.toBeNull();
      expect(caixa!.x).toBeGreaterThanOrEqual(caixaAbas!.x - 1);
      expect(caixa!.x + caixa!.width).toBeLessThanOrEqual(
        caixaAbas!.x + caixaAbas!.width + 1,
      );
      expect(caixa!.height).toBeGreaterThanOrEqual(44);
    }

    await expect(
      pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeVisible();
    await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
    const lembrar = pagina.getByRole('button', {
      name: 'Lembrar quando publicar',
      exact: true,
    });
    await expect(lembrar).toBeVisible();
    await expect(lembrar).toHaveAttribute('aria-pressed', 'false');
    await lembrar.click();
    const ativado = pagina.getByRole('button', {
      name: /^Lembrete ativado para \d{2}\/\d{2}$/,
    });
    await expect(ativado).toBeVisible();
    await expect(ativado).toHaveAttribute('aria-pressed', 'true');
    const recado = pagina.locator('span[role="status"].sr-only');
    await expect(recado).toHaveText(/^Lembrete local ativado para \d{2}\/\d{2}\.$/);

    await abaConvocados.click();
    await expect(abaConvocados).toHaveAttribute('aria-selected', 'true');
    await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'false');
    await expect(
      pagina.getByRole('heading', { name: 'Lista ainda não publicada' }),
    ).toBeVisible();
    await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
    await expect(ativado).toBeVisible();
    await expect(ativado).toHaveAttribute('aria-pressed', 'true');

    await abaConvocados.focus();
    await pagina.keyboard.press('ArrowLeft');
    await expect(abaDisponibilidade).toHaveAttribute('aria-selected', 'true');
    await expect(abaDisponibilidade).toBeFocused();
    await expect(ativado).toHaveAttribute('aria-pressed', 'true');
    await expect(pagina.getByText('Sua resposta: disponível')).toBeVisible();
    await ativado.click();
    await expect(
      pagina.getByRole('button', {
        name: 'Lembrar quando publicar',
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'false');
    await expect(recado).toHaveText('');
  },
);

async function aguardarEncerramentoDaDisponibilidade(
  paginaAdmin: Page,
  etapaId: string,
  revisao: number,
): Promise<void> {
  // No modo controlado o ticker é substituído pelo ciclo explícito.
  if (process.env.SIENA_E2E_CONTRATO_TEMPO === '1') {
    await executarCicloControlado();
  }
  // O ciclo normal pode persistir o fechamento até um minuto após o prazo.
  await expect
    .poll(async () => {
      const etapa = await detalharEtapaDoAdmin(paginaAdmin, etapaId);
      return { estado: etapa.estado, revisao: etapa.revisao };
    }, { timeout: 75_000, intervals: [250, 500, 1000, 2000] })
    .toEqual({ estado: 'closed_waiting_list', revisao });
}

testComPapeis(
  '4.2 B05 e A16: montagem, publicação atômica, lista por papel e avisos da etapa',
  async ({ paginaAdmin, abrirPaginaDe }, testInfo) => {
    testInfo.setTimeout(180_000);
    const titulo = tituloDaEtapa('B05 A16 lista');
    const localOriginal = 'Ginásio Montagem 4.2';
    const localAjustado = 'Ginásio Montagem Ajustado 4.2';
    let etapaId: string | null = null;
    const paginasComAvisos: Page[] = [];
    paginaAdmin.setDefaultTimeout(5000);

    try {
      const criada = await criarEtapa(
        paginaAdmin,
        corpoDeEtapa('fem_base', titulo, {
          local: localOriginal,
          inicio: somarHoras(96),
          prazo: somarHoras(48),
          previsao: somarHoras(72),
        }),
      );
      etapaId = criada.id;

      const titular = await abrirPaginaDe('femBaseTitular');
      const segunda = await abrirPaginaDe('femBaseSegundoTelefone');
      const outraCategoria = await abrirPaginaDe('femCompTitular');
      titular.pagina.setDefaultTimeout(5000);
      segunda.pagina.setDefaultTimeout(5000);
      outraCategoria.pagina.setDefaultTimeout(5000);
      paginasComAvisos.push(titular.pagina, segunda.pagina);

      const respTitular = await responderDisponibilidade(titular.pagina, criada.id, true, 0);
      expect(respTitular.status, JSON.stringify(respTitular.corpo)).toBe(200);
      const respSegunda = await responderDisponibilidade(segunda.pagina, criada.id, true, 0);
      expect(respSegunda.status, JSON.stringify(respSegunda.corpo)).toBe(200);

      await titular.pagina.goto('/inicio');
      // Em A08 (Base) o bloco de liga não existe no layout pós-Stitch: a
      // etapa de fem_base não projeta card na Home, mas segue na agenda e nas
      // telas de convocações da categoria.
      await expect(
        titular.pagina.getByRole('heading', { name: 'Etapa aberta' }),
      ).toHaveCount(0);
      await expect(titular.pagina.locator('[data-card="etapa-aberta"]')).toHaveCount(0);

      const inicioConsulta = somarHoras(80);
      const fimConsulta = somarHoras(112);
      const agendaComEtapa = await lerAgendaNoIntervalo(
        titular.pagina,
        inicioConsulta,
        fimConsulta,
      );
      expect(agendaComEtapa.some((etapa) => etapa.titulo === titulo)).toBe(true);

      await paginaAdmin.goto('/admin/etapas?category_id=fem_base');
      await expect(paginaAdmin.getByRole('heading', { name: 'Etapas' })).toBeVisible();
      const categoriaFemBase = paginaAdmin.getByRole('button', {
        name: 'Feminino Base',
        exact: true,
      });
      await expect(categoriaFemBase).toBeVisible();
      await categoriaFemBase.click();
      await expect(categoriaFemBase).toHaveAttribute('aria-pressed', 'true');
      await expect(paginaAdmin.getByLabel('Etapas da categoria')).toContainText(titulo);
      await paginaAdmin
        .getByRole('button', { name: new RegExp(escaparRegex(titulo)) })
        .click();
      const detalhe = paginaAdmin.getByLabel('Detalhe da etapa');
      await expect(detalhe).toContainText(titulo);
      await paginaAdmin.getByRole('button', { name: 'Editar etapa' }).click();
      const formularioEdicao = paginaAdmin.getByRole('dialog', { name: 'Editar etapa' });
      await expect(formularioEdicao).toBeVisible();
      await formularioEdicao.locator('input[name="local"]').fill(localAjustado);
      await formularioEdicao.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(formularioEdicao).toBeHidden();
      await expect(detalhe).toContainText(localAjustado);

      const aposAjuste = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      expect(aposAjuste.local).toBe(localAjustado);
      expect(aposAjuste.revisao).toBe(2);
      const respostaPreservada = await detalharEtapaDoAtleta(titular.pagina, criada.id);
      expect(respostaPreservada.corpo.disponibilidade).toMatchObject({
        disponivel: true,
        revisao: 1,
      });

      const atual = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      const encerrada = await editarEtapa(paginaAdmin, atual, {
        prazo_disponibilidade: somarHoras(-3),
        previsao_publicacao: somarHoras(-2),
      });
      expect(encerrada.revisao).toBe(3);
      await aguardarEncerramentoDaDisponibilidade(paginaAdmin, criada.id, encerrada.revisao + 1);

      const montagem = await lerMontagemDeConvocacao(paginaAdmin, criada.id);
      expect(montagem.status, JSON.stringify(montagem.corpo)).toBe(200);
      expect(montagem.corpo.estado).toBe('closed_waiting_list');
      expect(montagem.corpo.grupos).toHaveLength(6);
      const grupoCentral = montagem.corpo.grupos.find(
        (grupo) => grupo.grupo === 'middle_blocker',
      );
      expect(grupoCentral?.candidatos.map((c) => c.id)).toContain(CONTAS.femBaseTitular.id);

      await paginaAdmin.goto(`/admin/convocacoes?category_id=fem_base&etapa=${criada.id}`);
      await expect(
        paginaAdmin.getByRole('heading', { name: 'Selecione os convocados' }),
      ).toBeVisible();
      const secaoCentral = paginaAdmin.locator('section[aria-label="Grupo Centrais"]');
      await expect(secaoCentral).toContainText('Base Titular Fem');
      await secaoCentral
        .locator('label', { hasText: 'Base Titular Fem' })
        .locator('input[type="checkbox"]')
        .check();
      const gatilhoPublicar = paginaAdmin.getByRole('button', { name: 'Publicar (1)' });
      await expect(gatilhoPublicar).toBeEnabled();
      await gatilhoPublicar.focus();
      await paginaAdmin.keyboard.press('Enter');

      const confirmacao = paginaAdmin.getByRole('dialog', { name: 'Publicar convocação' });
      await expect(confirmacao).toBeVisible();
      await expect(confirmacao.getByText('1 convocado selecionado')).toBeVisible();
      await expect(confirmacao).toContainText('Base Titular Fem');
      const fecharConfirmacao = confirmacao.getByRole('button', {
        name: 'Fechar',
        exact: true,
      });
      const publicarConfirmacao = confirmacao.getByRole('button', {
        name: 'Publicar convocação',
      });
      const voltarConfirmacao = confirmacao.getByRole('button', {
        name: 'Voltar',
        exact: true,
      });
      await expect(publicarConfirmacao).toBeEnabled();
      await expect(fecharConfirmacao).toBeFocused();
      await paginaAdmin.keyboard.press('Tab');
      await expect(publicarConfirmacao).toBeFocused();
      await paginaAdmin.keyboard.press('Tab');
      await expect(voltarConfirmacao).toBeFocused();
      await paginaAdmin.keyboard.press('Tab');
      await expect(fecharConfirmacao).toBeFocused();
      await paginaAdmin.keyboard.press('Shift+Tab');
      await expect(voltarConfirmacao).toBeFocused();
      await paginaAdmin.keyboard.press('Escape');
      await expect(confirmacao).toBeHidden();
      await expect(gatilhoPublicar).toBeFocused();

      // A folha reabre pelo teclado no mesmo gatilho e segue com a publicação real.
      await paginaAdmin.keyboard.press('Enter');
      await expect(confirmacao).toBeVisible();
      await expect(confirmacao.getByText('1 convocado selecionado')).toBeVisible();
      await expect(confirmacao).toContainText('Base Titular Fem');
      await confirmacao.getByRole('button', { name: 'Publicar convocação' }).click();
      await expect(confirmacao).toBeHidden();

      const publicada = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      expect(publicada.estado).toBe('published');
      expect(publicada.revisao).toBe(5);
      expect(publicada.local).toBe(localAjustado);

      const listaTitular = await lerListaPublicada(titular.pagina, criada.id);
      expect(listaTitular.status, JSON.stringify(listaTitular.corpo)).toBe(200);
      expect(listaTitular.corpo.convocado).toBe(true);
      expect(listaTitular.corpo.convocados).toEqual([
        {
          id: CONTAS.femBaseTitular.id,
          nome: 'Base Titular Fem',
          grupo: 'middle_blocker',
        },
      ]);

      const listaSegunda = await lerListaPublicada(segunda.pagina, criada.id);
      expect(listaSegunda.status, JSON.stringify(listaSegunda.corpo)).toBe(200);
      expect(listaSegunda.corpo.convocado).toBe(false);
      expect(listaSegunda.corpo.convocados.map((c) => c.id)).toEqual([
        CONTAS.femBaseTitular.id,
      ]);

      const listaOutra = await lerListaPublicada(outraCategoria.pagina, criada.id);
      expect(listaOutra.status).toBe(404);
      const etapasOutra = await listarEtapasDoAtleta(outraCategoria.pagina);
      expect(etapasOutra.some((etapa) => etapa.id === criada.id)).toBe(false);

      await titular.pagina.goto(`/convocacoes?etapa=${criada.id}`);
      await expect(
        titular.pagina.getByRole('heading', { name: 'Você foi convocado!' }),
      ).toBeVisible();
      const convocados = titular.pagina.getByLabel('Convocados da etapa');
      await expect(convocados).toContainText('1 convocado');
      await expect(convocados).toContainText('Base Titular Fem');
      await expect(convocados).not.toContainText('Base Segundo Fem Telefone');
      const abasA16 = titular.pagina.getByRole('tablist', {
        name: 'Seções de convocações',
      });
      await expect(abasA16).toBeVisible();
      await expect(abasA16.getByRole('tab', { name: 'Convocados' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(
        abasA16.getByRole('tab', { name: 'Disponibilidade' }),
      ).toHaveAttribute('aria-selected', 'false');
      const infoDaEtapa = convocados.locator('xpath=preceding-sibling::div[1]');
      await expect(infoDaEtapa).toContainText('Início');
      await expect(infoDaEtapa).toContainText(/\d{2}h\d{2}/);
      const linkTaxa = infoDaEtapa
        .locator('a[href="/cobrancas"]')
        .filter({ hasText: 'Taxa' });
      await expect(linkTaxa).toBeVisible();
      await expect(linkTaxa).toContainText('Ver cobranças');
      await expect(convocados).toContainText(/Previsão \d{2}\/\d{2}\/\d{4}/);

      await segunda.pagina.goto(`/convocacoes?etapa=${criada.id}`);
      await expect(
        segunda.pagina.getByRole('heading', { name: 'Você não foi convocado' }),
      ).toBeVisible();
      const convocadosSegunda = segunda.pagina.getByLabel('Convocados da etapa');
      await expect(convocadosSegunda).toContainText('Base Titular Fem');
      await expect(convocadosSegunda).not.toContainText('Base Segundo Fem Telefone');

      const caixaTitular = await lerCaixa(titular.pagina);
      const caixaSegunda = await lerCaixa(segunda.pagina);
      const caixaOutra = await lerCaixa(outraCategoria.pagina);

      expect(
        avisosDaEtapa(caixaTitular, criada.id, 'league_stage_opened'),
      ).toHaveLength(1);
      expect(
        avisosDaEtapa(caixaTitular, criada.id, 'league_stage_updated'),
      ).toHaveLength(1);
      expect(avisosDaEtapa(caixaTitular, criada.id, 'callup_published')).toHaveLength(1);
      expect(avisosDaEtapa(caixaTitular, criada.id, 'callup_published')[0]?.destination).toBe(
        `/convocacoes?etapa=${criada.id}`,
      );
      expect(
        avisosDaEtapa(caixaSegunda, criada.id, 'callup_published'),
      ).toHaveLength(0);
      expect(
        avisosDaEtapa(caixaSegunda, criada.id, 'league_stage_opened'),
      ).toHaveLength(1);
      expect(
        avisosDaEtapa(caixaSegunda, criada.id, 'league_stage_updated'),
      ).toHaveLength(1);
      expect(
        caixaOutra.notifications.filter((aviso) =>
          aviso.destination?.includes(criada.id),
        ),
      ).toHaveLength(0);

      await paginaAdmin.goto('/admin/etapas?category_id=fem_base');
      await expect(paginaAdmin.getByRole('heading', { name: 'Etapas' })).toBeVisible();
      const categoriaFemBaseCancelar = paginaAdmin.getByRole('button', {
        name: 'Feminino Base',
        exact: true,
      });
      await expect(categoriaFemBaseCancelar).toBeVisible();
      await categoriaFemBaseCancelar.click();
      await expect(categoriaFemBaseCancelar).toHaveAttribute('aria-pressed', 'true');
      await expect(paginaAdmin.getByLabel('Etapas da categoria')).toContainText(titulo);
      await paginaAdmin
        .getByRole('button', { name: new RegExp(escaparRegex(titulo)) })
        .click();
      await expect(paginaAdmin.getByLabel('Detalhe da etapa')).toContainText(titulo);
      await paginaAdmin.getByRole('button', { name: 'Cancelar etapa' }).click();
      const cancelar = paginaAdmin.getByRole('dialog', { name: 'Cancelar etapa' });
      await expect(cancelar).toBeVisible();
      await expect(cancelar).toContainText(titulo);
      await cancelar.getByRole('button', { name: 'Cancelar etapa' }).click();
      await expect(cancelar).toBeHidden();

      const detalheCancelada = paginaAdmin.getByLabel('Detalhe da etapa');
      await expect(detalheCancelada).toContainText('Cancelada');
      await expect(detalheCancelada).not.toContainText('Editar etapa');
      await expect(paginaAdmin.getByRole('button', { name: 'Cancelar etapa' })).toHaveCount(0);

      const cancelada = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      expect(cancelada.estado).toBe('cancelled');
      expect(cancelada.titulo).toBe(titulo);
      expect(cancelada.local).toBe(localAjustado);
      expect(cancelada.revisao).toBe(6);

      await titular.pagina.goto('/inicio');
      await expect(titular.pagina.locator('a[data-card="etapa-aberta"]')).toHaveCount(0);
      await expect(titular.pagina.locator('[data-card="etapa-aberta"]')).toHaveCount(0);
      await expect(
        titular.pagina.getByRole('heading', { name: 'Etapa aberta' }),
      ).toHaveCount(0);
      const agendaSemEtapa = await lerAgendaNoIntervalo(
        titular.pagina,
        inicioConsulta,
        fimConsulta,
      );
      expect(agendaSemEtapa.some((etapa) => etapa.titulo === titulo)).toBe(false);

      const caixaTitularDepois = await lerCaixa(titular.pagina);
      const caixaSegundaDepois = await lerCaixa(segunda.pagina);
      expect(
        avisosDaEtapa(caixaTitularDepois, criada.id, 'league_stage_cancelled'),
      ).toHaveLength(1);
      expect(
        avisosDaEtapa(caixaSegundaDepois, criada.id, 'league_stage_cancelled'),
      ).toHaveLength(1);
      expect(
        avisosDaEtapa(caixaSegundaDepois, criada.id, 'callup_published'),
      ).toHaveLength(0);
      expect(
        avisosDaEtapa(caixaTitularDepois, criada.id, 'callup_published'),
      ).toHaveLength(1);
    } finally {
      if (etapaId !== null) {
        await cancelarSeAtiva(paginaAdmin, etapaId).catch(() => undefined);
        for (const pagina of paginasComAvisos) {
          await marcarAvisosDaEtapaComoLidos(pagina, etapaId);
        }
      }
    }
  },
);

testComPapeis(
  '4.2 B05 atomicidade: seleção inválida não grava e publicação concorrente tem um vencedor',
  async ({ paginaAdmin, abrirPaginaDe }, testInfo) => {
    testInfo.setTimeout(180_000);
    const titulo = tituloDaEtapa('B05 atomicidade');
    let etapaId: string | null = null;
    let paginaAtleta: Page | null = null;
    let paginaSegunda: Page | null = null;

    try {
      const criada = await criarEtapa(
        paginaAdmin,
        corpoDeEtapa('fem_base', titulo, {
          inicio: somarHoras(24),
          prazo: somarHoras(-3),
          previsao: somarHoras(-2),
        }),
      );
      etapaId = criada.id;
      expect(criada.estado).toBe('open_availability');
      const revisaoEncerrada = criada.revisao + 1;
      await aguardarEncerramentoDaDisponibilidade(paginaAdmin, criada.id, revisaoEncerrada);

      const invalida = await publicarEtapa(paginaAdmin, criada.id, revisaoEncerrada, [
        { atleta_id: CONTAS.femCompTitular.id, grupo: 'opposite' },
      ]);
      expect(invalida.status).toBeGreaterThanOrEqual(400);
      expect(invalida.status).toBeLessThan(500);

      const depoisDaInvalida = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      expect(depoisDaInvalida.estado).toBe('closed_waiting_list');
      expect(depoisDaInvalida.revisao).toBe(revisaoEncerrada);

      const titular = await abrirPaginaDe('femBaseTitular');
      paginaAtleta = titular.pagina;
      const segunda = await abrirPaginaDe('femBaseSegundoTelefone');
      paginaSegunda = segunda.pagina;
      const listaAntes = await lerListaPublicada(titular.pagina, criada.id);
      expect(listaAntes.status).toBe(404);
      const caixaAntes = await lerCaixa(titular.pagina);
      expect(avisosDaEtapa(caixaAntes, criada.id, 'callup_published')).toHaveLength(0);

      const concorrentes = await paginaAdmin.evaluate(async ({ caminho, revisao }) => {
        const disparar = async () => {
          const resposta = await fetch(caminho, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'content-type': 'application/json',
              Origin: window.location.origin,
            },
            body: JSON.stringify({ revisao, convocados: [] }),
          });
          return {
            status: resposta.status,
            corpo: (await resposta.json().catch(() => null)) as unknown,
          };
        };
        return Promise.all([disparar(), disparar()]);
      }, { caminho: `/api/admin/etapas/${criada.id}/publicacao`, revisao: revisaoEncerrada });

      const status = concorrentes.map((r) => r.status).sort((a, b) => a - b);
      expect(status).toEqual([200, 409]);

      const publicada = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      expect(publicada.estado).toBe('published');
      expect(publicada.revisao).toBe(revisaoEncerrada + 1);

      const vencedora = concorrentes.find((r) => r.status === 200)!;
      const corpo = vencedora.corpo as {
        etapa?: { id?: string; estado?: string };
        convocados?: unknown[];
      };
      expect(corpo.etapa?.id).toBe(criada.id);
      expect(corpo.etapa?.estado).toBe('published');
      expect(corpo.convocados).toEqual([]);

      const listaPublicada = await lerListaPublicada(titular.pagina, criada.id);
      expect(listaPublicada.status).toBe(200);
      expect(listaPublicada.corpo.convocado).toBe(false);
      expect(listaPublicada.corpo.convocados).toEqual([]);
      const caixaDepois = await lerCaixa(titular.pagina);
      expect(avisosDaEtapa(caixaDepois, criada.id, 'callup_published')).toHaveLength(0);
    } finally {
      if (etapaId !== null) {
        await cancelarSeAtiva(paginaAdmin, etapaId);
        for (const pagina of [paginaAtleta, paginaSegunda]) {
          if (pagina !== null) {
            await marcarAvisosDaEtapaComoLidos(pagina, etapaId);
          }
        }
      }
    }
  },
);
