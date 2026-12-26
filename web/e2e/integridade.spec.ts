// E2E de integridade de treinos, resposta, lembretes e convocação (tarefa 4.3).
//
// Congela asserções de atomicidade, disputa, autorização e idempotência:
// repetição e conflito preservam contagens, falha de transporte/fila não deixa
// efeitos parciais e cada disputa tem um único vencedor. Tudo nasce pelas APIs
// reais com dados sintéticos e é limpo no finally (etapas canceladas/avisos
// marcados como lidos; treinos e séries ficam no banco descartável).

import { expect, type Page } from '@playwright/test';

import { CONTAS } from './fixtures/dados';
import {
  aguardarEncerramentoDaDisponibilidade,
  avisosDaEtapa,
  cancelarSeAtiva,
  corpoDeEtapa,
  criarEtapa,
  detalharEtapaDoAdmin,
  detalharEtapaDoAtleta,
  editarEtapa,
  lerCaixa,
  lerJson,
  lerListaPublicada,
  lerMontagemDeConvocacao,
  listarEtapasDoAdmin,
  marcarAvisosDaEtapaComoLidos,
  publicarEtapa,
  responderDisponibilidade,
  somarHoras,
} from './fixtures/ligas';
import { testComPapeis } from './fixtures/papeis';
import {
  agendarLembreteManual,
  chamarApi,
  codigoDoErro,
  contarAvisosPorTitulo,
  criarTreino,
  detalheDoAdmin,
  detalheDoAtleta,
  executarCicloTreinos,
  fixarRelogioTreinos,
  listarTreinosDoAdmin,
  restaurarRelogioRealTreinos,
  responderTreino,
  treinosDoCorpo,
  type PedidoDeTreino,
} from './fixtures/treinos';

const test = testComPapeis;
const CONTRATO_DE_TEMPO = process.env.SIENA_E2E_CONTRATO_TEMPO === '1';

const SUFIXO = Date.now().toString(36);
let contador = 0;

function titulo43(rotulo: string): string {
  contador += 1;
  return `E2E 4.3 ${rotulo} ${SUFIXO}-${contador}`;
}

function chave43(rotulo: string): string {
  return `e2e-4.3-${SUFIXO}-${rotulo}`;
}

function pedido43(
  categoria: string,
  titulo: string,
  data: string,
  extras: Partial<PedidoDeTreino> = {},
): PedidoDeTreino {
  return {
    categoria,
    titulo,
    data,
    hora_inicio: '19:30',
    hora_fim: '21:00',
    local: 'Ginásio E2E 4.3',
    ...extras,
  };
}

function corpoObjeto(corpo: unknown): Record<string, unknown> {
  if (typeof corpo !== 'object' || corpo === null || Array.isArray(corpo)) {
    throw new Error(`INTEGRIDADE-4.3: corpo fora do contrato: ${JSON.stringify(corpo)}`);
  }
  return corpo as Record<string, unknown>;
}

function totaisDoDetalhe(detalhe: Record<string, unknown>): {
  going: number;
  absent: number;
  pending: number;
  total: number;
} {
  const totais = corpoObjeto(detalhe.totais);
  for (const campo of ['going', 'absent', 'pending', 'total'] as const) {
    if (typeof totais[campo] !== 'number') {
      throw new Error(`INTEGRIDADE-4.3: total ${campo} ausente em ${JSON.stringify(detalhe)}`);
    }
  }
  return {
    going: totais.going as number,
    absent: totais.absent as number,
    pending: totais.pending as number,
    total: totais.total as number,
  };
}

async function duasMutacoesSimultaneas(
  pagina: Page,
  caminho: string,
  metodo: string,
  corpos: [Record<string, unknown>, Record<string, unknown>],
): Promise<Array<{ status: number; corpo: unknown }>> {
  return pagina.evaluate(
    async ({ caminho: caminhoPedido, metodo: metodoPedido, corpos: corposPedido }) => {
      const enviar = async (corpo: Record<string, unknown>) => {
        const resposta = await fetch(caminhoPedido, {
          method: metodoPedido,
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            Origin: window.location.origin,
          },
          body: JSON.stringify(corpo),
        });
        const lido: unknown = await resposta.json().catch(() => null);
        return { status: resposta.status, corpo: lido };
      };
      return Promise.all(corposPedido.map(enviar));
    },
    { caminho, metodo, corpos },
  );
}

test(
  '4.3 B03: série de treino mantém atomicidade, idempotência e contagem após conflito e falha de transporte',
  async ({ paginaAdmin }) => {
    const titulo = titulo43('Série idempotente');
    const chave = chave43('serie');
    const pedido = pedido43('masc_comp', titulo, '2030-07-04', { repetir_ate: '2030-07-18' });
    const criadas = await criarTreino(paginaAdmin, pedido, chave);
    expect(criadas).toHaveLength(3);
    expect(criadas.map((treino) => treino.inicio.slice(0, 10))).toEqual([
      '2030-07-04',
      '2030-07-11',
      '2030-07-18',
    ]);
    const idsOriginais = criadas.map((treino) => treino.id);

    const repetida = await chamarApi(paginaAdmin, 'POST', '/api/admin/treinos', pedido, {
      'Idempotency-Key': chave,
    });
    expect([200, 201], JSON.stringify(repetida.corpo)).toContain(repetida.status);
    const idsRepetidos = treinosDoCorpo(repetida.corpo).map((treino) => treino.id);
    expect(new Set(idsRepetidos)).toEqual(new Set(idsOriginais));
    expect(idsRepetidos).toHaveLength(3);

    const conflito = await chamarApi(
      paginaAdmin,
      'POST',
      '/api/admin/treinos',
      { ...pedido, local: 'Outro local E2E 4.3' },
      { 'Idempotency-Key': chave },
    );
    expect(conflito.status).toBe(409);
    expect(codigoDoErro(conflito.corpo)).toBe('conflict');
    const aposConflito = (await listarTreinosDoAdmin(paginaAdmin, 'masc_comp')).filter(
      (treino) => treino.titulo === titulo,
    );
    expect(aposConflito).toHaveLength(3);
    expect(aposConflito.map((treino) => treino.id).sort()).toEqual([...idsOriginais].sort());
    expect(aposConflito.every((treino) => treino.local === 'Ginásio E2E 4.3')).toBe(true);

    // Pedido inválido não consome a chave: o mesmo key aceita depois a série válida.
    const tituloRetomada = titulo43('Série retomada');
    const chaveRetomada = chave43('retomada');
    const invalido = await chamarApi(
      paginaAdmin,
      'POST',
      '/api/admin/treinos',
      pedido43('masc_comp', tituloRetomada, '2030-08-01', { repetir_ate: '2030-07-31' }),
      { 'Idempotency-Key': chaveRetomada },
    );
    expect(invalido.status).toBe(400);
    expect(codigoDoErro(invalido.corpo)).toBe('invalid_request');
    const retomada = await criarTreino(
      paginaAdmin,
      pedido43('masc_comp', tituloRetomada, '2030-08-01', { repetir_ate: '2030-08-08' }),
      chaveRetomada,
    );
    expect(retomada).toHaveLength(2);
    expect(
      (await listarTreinosDoAdmin(paginaAdmin, 'masc_comp')).filter(
        (treino) => treino.titulo === tituloRetomada,
      ),
    ).toHaveLength(2);

    // A resposta criada no servidor se perde no transporte; o retry com a mesma
    // chave recupera as mesmas sessões sem criar uma segunda série.
    const tituloFalha = titulo43('Série falha de transporte');
    const chaveFalha = chave43('falha-transporte');
    const pedidoFalha = pedido43('masc_comp', tituloFalha, '2030-08-15', {
      repetir_ate: '2030-08-22',
    });
    let interceptou = false;
    let statusReal = 0;
    await paginaAdmin.route('**/api/admin/treinos', async (rota) => {
      if (!interceptou && rota.request().method() === 'POST') {
        interceptou = true;
        const original = await rota.fetch();
        statusReal = original.status();
        await rota.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'unavailable', message: 'falha sintética de transporte' },
          }),
        });
        return;
      }
      await rota.continue();
    });
    const falha = await chamarApi(paginaAdmin, 'POST', '/api/admin/treinos', pedidoFalha, {
      'Idempotency-Key': chaveFalha,
    });
    await paginaAdmin.unroute('**/api/admin/treinos');
    expect(falha.status).toBe(503);
    expect(interceptou).toBe(true);
    expect([200, 201], `status real da criação interceptada: ${statusReal}`).toContain(statusReal);

    const antesDoRetry = (await listarTreinosDoAdmin(paginaAdmin, 'masc_comp')).filter(
      (treino) => treino.titulo === tituloFalha,
    );
    expect(antesDoRetry).toHaveLength(2);
    const retentativa = await chamarApi(paginaAdmin, 'POST', '/api/admin/treinos', pedidoFalha, {
      'Idempotency-Key': chaveFalha,
    });
    expect([200, 201], JSON.stringify(retentativa.corpo)).toContain(retentativa.status);
    const idsRetentativa = treinosDoCorpo(retentativa.corpo).map((treino) => treino.id);
    expect(new Set(idsRetentativa)).toEqual(new Set(antesDoRetry.map((treino) => treino.id)));
    const depoisDoRetry = (await listarTreinosDoAdmin(paginaAdmin, 'masc_comp')).filter(
      (treino) => treino.titulo === tituloFalha,
    );
    expect(depoisDoRetry).toHaveLength(2);
    expect(
      (await listarTreinosDoAdmin(paginaAdmin, 'masc_comp')).filter(
        (treino) => treino.titulo === titulo,
      ),
    ).toHaveLength(3);
  },
);

test(
  '4.3 A13/A14: disputa de resposta, prazo e autorização preservam uma linha e as contagens',
  async ({ paginaAdmin, paginaCoach, paginaVisitante, abrirPaginaDe }) => {
    const titulo = titulo43('Resposta integridade');
    const [treino] = await criarTreino(
      paginaAdmin,
      pedido43('masc_comp', titulo, '2030-09-05'),
      chave43('resposta'),
    );
    const atleta = await abrirPaginaDe('mascCompTitular');
    const outraCategoria = await abrirPaginaDe('femCompTitular');

    const disputa = await duasMutacoesSimultaneas(
      atleta.pagina,
      `/api/atleta/treinos/${treino.id}/resposta`,
      'PUT',
      [
        { estado: 'going', revisao: 0 },
        { estado: 'absent', revisao: 0, motivo: 'estudos', observacao: 'Disputa 4.3' },
      ],
    );
    expect(disputa.map((resposta) => resposta.status).sort((a, b) => a - b)).toEqual([200, 409]);
    const venceuGoing = disputa[0].status === 200;

    const detalheVencedor = await detalheDoAtleta(atleta.pagina, treino.id);
    expect(detalheVencedor.resposta).toMatchObject({
      estado: venceuGoing ? 'going' : 'absent',
      revisao: 1,
    });
    if (!venceuGoing) {
      expect(detalheVencedor.resposta).toMatchObject({
        motivo: 'estudos',
        observacao: 'Disputa 4.3',
      });
    }
    const totaisAposDisputa = totaisDoDetalhe(await detalheDoAdmin(paginaAdmin, treino.id));
    expect(totaisAposDisputa.going).toBe(venceuGoing ? 1 : 0);
    expect(totaisAposDisputa.absent).toBe(venceuGoing ? 0 : 1);
    expect(totaisAposDisputa.pending).toBe(totaisAposDisputa.total - 1);

    const repeticaoPerdedora = await responderTreino(
      atleta.pagina,
      treino.id,
      venceuGoing
        ? { estado: 'absent', revisao: 0, motivo: 'estudos' }
        : { estado: 'going', revisao: 0 },
    );
    expect(repeticaoPerdedora.status).toBe(409);
    expect(codigoDoErro(repeticaoPerdedora.corpo)).toBe('conflict');
    expect((await detalheDoAtleta(atleta.pagina, treino.id)).resposta).toMatchObject({
      estado: venceuGoing ? 'going' : 'absent',
      revisao: 1,
    });

    const troca = await responderTreino(
      atleta.pagina,
      treino.id,
      venceuGoing
        ? { estado: 'absent', revisao: 1, motivo: 'estudos', observacao: 'Troca 4.3' }
        : { estado: 'going', revisao: 1 },
    );
    expect(troca.status, JSON.stringify(troca.corpo)).toBe(200);
    expect((await detalheDoAtleta(atleta.pagina, treino.id)).resposta).toMatchObject({
      estado: venceuGoing ? 'absent' : 'going',
      revisao: 2,
    });
    const totaisDepoisDaTroca = totaisDoDetalhe(await detalheDoAdmin(paginaAdmin, treino.id));
    expect(totaisDepoisDaTroca.going).toBe(venceuGoing ? 0 : 1);
    expect(totaisDepoisDaTroca.absent).toBe(venceuGoing ? 1 : 0);
    expect(totaisDepoisDaTroca.pending).toBe(totaisDepoisDaTroca.total - 1);

    const leituraOutraCategoria = await chamarApi(
      outraCategoria.pagina,
      'GET',
      `/api/atleta/treinos/${treino.id}`,
    );
    expect(leituraOutraCategoria.status).toBe(404);
    const respostaOutraCategoria = await responderTreino(outraCategoria.pagina, treino.id, {
      estado: 'going',
      revisao: 0,
    });
    expect(respostaOutraCategoria.status).toBe(404);

    const tituloNegadoCoach = titulo43('Negado coach');
    const negadoCoach = await chamarApi(
      paginaCoach,
      'POST',
      '/api/admin/treinos',
      pedido43('masc_comp', tituloNegadoCoach, '2030-09-12'),
      { 'Idempotency-Key': chave43('coach') },
    );
    expect(negadoCoach.status).toBe(403);
    const tituloNegadoAtleta = titulo43('Negado atleta');
    const negadoAtleta = await chamarApi(
      atleta.pagina,
      'POST',
      '/api/admin/treinos',
      pedido43('masc_comp', tituloNegadoAtleta, '2030-09-12'),
      { 'Idempotency-Key': chave43('atleta') },
    );
    expect(negadoAtleta.status).toBe(403);
    const leituraVisitante = await chamarApi(
      paginaVisitante,
      'GET',
      '/api/admin/treinos?categoria=masc_comp',
    );
    expect(leituraVisitante.status).toBe(401);
    const listaAposNegados = await listarTreinosDoAdmin(paginaAdmin, 'masc_comp');
    expect(listaAposNegados.filter((item) => item.titulo === tituloNegadoCoach)).toHaveLength(0);
    expect(listaAposNegados.filter((item) => item.titulo === tituloNegadoAtleta)).toHaveLength(0);

    const tituloPrazo = titulo43('Resposta fora do prazo');
    const [passado] = await criarTreino(
      paginaAdmin,
      pedido43('masc_comp', tituloPrazo, '2020-01-09'),
      chave43('prazo'),
    );
    const foraDoPrazo = await responderTreino(atleta.pagina, passado.id, {
      estado: 'going',
      revisao: 0,
    });
    expect(foraDoPrazo.status).toBe(403);
    expect(codigoDoErro(foraDoPrazo.corpo)).toBe('forbidden');
    const totaisPassado = totaisDoDetalhe(await detalheDoAdmin(paginaAdmin, passado.id));
    expect(totaisPassado.going).toBe(0);
    expect(totaisPassado.absent).toBe(0);
    expect(totaisPassado.pending).toBe(totaisPassado.total);

    expect((await detalheDoAtleta(atleta.pagina, treino.id)).resposta).toMatchObject({
      estado: venceuGoing ? 'absent' : 'going',
      revisao: 2,
    });
    expect(totaisDoDetalhe(await detalheDoAdmin(paginaAdmin, treino.id))).toEqual(
      totaisDepoisDaTroca,
    );
  },
);

test(
  '4.3 A15/B05: disputa de disponibilidade, fechamento e autorização preservam revisão e efeitos',
  async ({ paginaAdmin, paginaCoach, paginaVisitante, abrirPaginaDe }) => {
    const titulo = titulo43('Disponibilidade integridade');
    let etapaId: string | null = null;
    const paginasComAvisos: Page[] = [];
    try {
      const criada = await criarEtapa(
        paginaAdmin,
        corpoDeEtapa('fem_base', titulo, { liga: 'Liga E2E 4.3' }),
      );
      etapaId = criada.id;
      const titular = await abrirPaginaDe('femBaseTitular');
      const segunda = await abrirPaginaDe('femBaseSegundoTelefone');
      paginasComAvisos.push(titular.pagina, segunda.pagina);

      const disputa = await duasMutacoesSimultaneas(
        titular.pagina,
        `/api/atleta/etapas/${criada.id}/disponibilidade`,
        'PUT',
        [
          { disponivel: true, revisao: 0 },
          { disponivel: false, revisao: 0 },
        ],
      );
      expect(disputa.map((resposta) => resposta.status).sort((a, b) => a - b)).toEqual([200, 409]);
      const venceuDisponivel = disputa[0].status === 200;
      const detalheAposDisputa = await detalharEtapaDoAtleta(titular.pagina, criada.id);
      expect(detalheAposDisputa.status).toBe(200);
      expect(detalheAposDisputa.corpo.disponibilidade).toMatchObject({
        disponivel: venceuDisponivel,
        revisao: 1,
      });

      const repeticaoPerdedora = await responderDisponibilidade(
        titular.pagina,
        criada.id,
        !venceuDisponivel,
        0,
      );
      expect(repeticaoPerdedora.status).toBe(409);
      expect((await detalharEtapaDoAtleta(titular.pagina, criada.id)).corpo.disponibilidade).toMatchObject({
        disponivel: venceuDisponivel,
        revisao: 1,
      });

      const troca = await responderDisponibilidade(titular.pagina, criada.id, !venceuDisponivel, 1);
      expect(troca.status, JSON.stringify(troca.corpo)).toBe(200);
      expect(troca.corpo).toMatchObject({ disponivel: !venceuDisponivel, revisao: 2 });
      const respostaSegunda = await responderDisponibilidade(segunda.pagina, criada.id, true, 0);
      expect(respostaSegunda.status, JSON.stringify(respostaSegunda.corpo)).toBe(200);

      const outraCategoria = await abrirPaginaDe('femCompTitular');
      const leituraOutraCategoria = await detalharEtapaDoAtleta(outraCategoria.pagina, criada.id);
      expect(leituraOutraCategoria.status).toBe(404);
      const respostaOutraCategoria = await responderDisponibilidade(
        outraCategoria.pagina,
        criada.id,
        true,
        0,
      );
      expect(respostaOutraCategoria.status).toBe(404);

      const tituloNegado = titulo43('Negado coach');
      const negadoCoach = await lerJson<Record<string, unknown>>(
        paginaCoach,
        'POST',
        '/api/admin/etapas',
        corpoDeEtapa('fem_base', tituloNegado),
      );
      expect(negadoCoach.status).toBe(403);
      const negadoAtleta = await lerJson<Record<string, unknown>>(
        titular.pagina,
        'POST',
        '/api/admin/etapas',
        corpoDeEtapa('fem_base', titulo43('Negado atleta')),
      );
      expect(negadoAtleta.status).toBe(403);
      const leituraVisitante = await lerJson<unknown>(
        paginaVisitante,
        'GET',
        '/api/atleta/etapas',
      );
      expect(leituraVisitante.status).toBe(401);
      const listaAdmin = await listarEtapasDoAdmin(paginaAdmin, 'fem_base');
      expect(listaAdmin.filter((etapa) => etapa.titulo === titulo)).toHaveLength(1);
      expect(listaAdmin.filter((etapa) => etapa.titulo === tituloNegado)).toHaveLength(0);

      const aberta = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      expect(aberta.estado).toBe('open_availability');
      expect(aberta.revisao).toBe(1);
      const fechada = await editarEtapa(paginaAdmin, aberta, {
        prazo_disponibilidade: somarHoras(-3),
        previsao_publicacao: somarHoras(-2),
      });
      expect(fechada.revisao).toBe(2);
      expect(fechada.estado).toBe('open_availability');
      await aguardarEncerramentoDaDisponibilidade(paginaAdmin, criada.id, 3);

      const posPrazo = await responderDisponibilidade(titular.pagina, criada.id, true, 2);
      expect(posPrazo.status).toBe(403);
      expect(codigoDoErro(posPrazo.corpo)).toBe('forbidden');
      expect((await detalharEtapaDoAtleta(titular.pagina, criada.id)).corpo.disponibilidade).toMatchObject({
        disponivel: !venceuDisponivel,
        revisao: 2,
      });
      expect((await detalharEtapaDoAdmin(paginaAdmin, criada.id)).revisao).toBe(3);
    } finally {
      if (etapaId !== null) {
        await cancelarSeAtiva(paginaAdmin, etapaId);
        for (const pagina of paginasComAvisos) {
          await marcarAvisosDaEtapaComoLidos(pagina, etapaId);
        }
      }
    }
  },
);

test(
  '4.3 B05: publicação concorrente com seleções distintas grava só a lista vencedora e avisa uma vez',
  async ({ paginaAdmin, paginaAdmin2, abrirPaginaDe }) => {
    const titulo = titulo43('Publicação concorrente');
    let etapaId: string | null = null;
    const paginasComAvisos: Page[] = [];
    try {
      const criada = await criarEtapa(
        paginaAdmin,
        corpoDeEtapa('fem_base', titulo, {
          liga: 'Liga E2E 4.3',
          inicio: somarHoras(96),
          prazo: somarHoras(48),
          previsao: somarHoras(72),
        }),
      );
      etapaId = criada.id;
      const titular = await abrirPaginaDe('femBaseTitular');
      const segunda = await abrirPaginaDe('femBaseSegundoTelefone');
      paginasComAvisos.push(titular.pagina, segunda.pagina);
      expect((await responderDisponibilidade(titular.pagina, criada.id, true, 0)).status).toBe(200);
      expect((await responderDisponibilidade(segunda.pagina, criada.id, true, 0)).status).toBe(200);

      const aberta = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      const editada = await editarEtapa(paginaAdmin, aberta, {
        prazo_disponibilidade: somarHoras(-3),
        previsao_publicacao: somarHoras(-2),
      });
      expect(editada.revisao).toBe(2);
      const fechada = await aguardarEncerramentoDaDisponibilidade(paginaAdmin, criada.id, 3);

      const montagem = await lerMontagemDeConvocacao(paginaAdmin, criada.id);
      expect(montagem.status).toBe(200);
      const candidatos = montagem.corpo.grupos.flatMap((grupo) =>
        grupo.candidatos.map((candidato) => ({ id: candidato.id, grupo: candidato.grupo })),
      );
      const alvoTitular = candidatos.find((candidato) => candidato.id === CONTAS.femBaseTitular.id);
      const alvoSegunda = candidatos.find(
        (candidato) => candidato.id === CONTAS.femBaseSegundoTelefone.id,
      );
      if (!alvoTitular || !alvoSegunda) {
        throw new Error(`INTEGRIDADE-4.3: candidatos ausentes na montagem: ${JSON.stringify(candidatos)}`);
      }

      const [respostaTitular, respostaSegunda] = await Promise.all([
        publicarEtapa(paginaAdmin, criada.id, fechada.revisao, [
          { atleta_id: CONTAS.femBaseTitular.id, grupo: alvoTitular.grupo },
        ]),
        publicarEtapa(paginaAdmin2, criada.id, fechada.revisao, [
          { atleta_id: CONTAS.femBaseSegundoTelefone.id, grupo: alvoSegunda.grupo },
        ]),
      ]);
      expect(
        [respostaTitular.status, respostaSegunda.status].sort((a, b) => a - b),
      ).toEqual([200, 409]);
      const venceuTitular = respostaTitular.status === 200;
      const alvoVencedorId = venceuTitular
        ? CONTAS.femBaseTitular.id
        : CONTAS.femBaseSegundoTelefone.id;
      const alvoPerdedor = venceuTitular ? alvoSegunda : alvoTitular;
      const respostaVencedora = venceuTitular ? respostaTitular : respostaSegunda;
      expect(respostaVencedora.corpo.etapa.estado).toBe('published');
      expect(respostaVencedora.corpo.etapa.revisao).toBe(fechada.revisao + 1);
      expect(respostaVencedora.corpo.convocados.map((convocado) => convocado.id)).toEqual([
        alvoVencedorId,
      ]);

      const adminDepois = await detalharEtapaDoAdmin(paginaAdmin, criada.id);
      expect(adminDepois.estado).toBe('published');
      expect(adminDepois.revisao).toBe(fechada.revisao + 1);
      const listaTitular = await lerListaPublicada(titular.pagina, criada.id);
      const listaSegunda = await lerListaPublicada(segunda.pagina, criada.id);
      expect(listaTitular.status).toBe(200);
      expect(listaSegunda.status).toBe(200);
      expect(listaTitular.corpo.convocados.map((convocado) => convocado.id)).toEqual([
        alvoVencedorId,
      ]);
      expect(listaSegunda.corpo.convocados.map((convocado) => convocado.id)).toEqual([
        alvoVencedorId,
      ]);
      expect(listaTitular.corpo.convocado).toBe(venceuTitular);
      expect(listaSegunda.corpo.convocado).toBe(!venceuTitular);

      const caixaTitular = await lerCaixa(titular.pagina);
      const caixaSegunda = await lerCaixa(segunda.pagina);
      expect(avisosDaEtapa(caixaTitular, criada.id, 'callup_published')).toHaveLength(
        venceuTitular ? 1 : 0,
      );
      expect(avisosDaEtapa(caixaSegunda, criada.id, 'callup_published')).toHaveLength(
        venceuTitular ? 0 : 1,
      );

      const repeticaoPerdedora = await publicarEtapa(
        paginaAdmin,
        criada.id,
        fechada.revisao,
        [{ atleta_id: alvoPerdedor.id, grupo: alvoPerdedor.grupo }],
      );
      expect(repeticaoPerdedora.status).toBe(409);
      expect((await detalharEtapaDoAdmin(paginaAdmin, criada.id)).revisao).toBe(
        fechada.revisao + 1,
      );
      expect(
        (await lerListaPublicada(titular.pagina, criada.id)).corpo.convocados.map(
          (convocado) => convocado.id,
        ),
      ).toEqual([alvoVencedorId]);
      expect(
        avisosDaEtapa(await lerCaixa(titular.pagina), criada.id, 'callup_published'),
      ).toHaveLength(venceuTitular ? 1 : 0);
      expect(
        avisosDaEtapa(await lerCaixa(segunda.pagina), criada.id, 'callup_published'),
      ).toHaveLength(venceuTitular ? 0 : 1);
    } finally {
      if (etapaId !== null) {
        await cancelarSeAtiva(paginaAdmin, etapaId);
        for (const pagina of paginasComAvisos) {
          await marcarAvisosDaEtapaComoLidos(pagina, etapaId);
        }
      }
    }
  },
);

if (CONTRATO_DE_TEMPO) {
  test.describe('integridade com relógio controlado', () => {
    test.afterEach(async () => {
      await restaurarRelogioRealTreinos().catch(() => undefined);
    });

    test('4.3 B03/A21: ciclos automáticos concorrentes mantêm fase, aviso e entrega únicos', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      const titulo = titulo43('Lembrete automático concorrente');
      await fixarRelogioTreinos('2030-05-08T19:30:00-03:00');
      await criarTreino(
        paginaAdmin,
        pedido43('masc_comp', titulo, '2030-05-09'),
        chave43('auto-concorrente'),
      );
      const atleta = await abrirPaginaDe('mascCompTitular');
      const base24 = await contarAvisosPorTitulo(atleta.pagina, 'Treino amanhã');
      const base5 = await contarAvisosPorTitulo(atleta.pagina, 'Treino em 5 horas');

      const ciclos = await Promise.all([executarCicloTreinos(), executarCicloTreinos()]);
      expect(ciclos.reduce((soma, ciclo) => soma + ciclo.fases, 0)).toBe(1);
      expect(ciclos.reduce((soma, ciclo) => soma + ciclo.avisos, 0)).toBeGreaterThanOrEqual(1);
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino amanhã')).toBe(base24 + 1);
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino em 5 horas')).toBe(base5);

      const repetido = await executarCicloTreinos();
      expect(repetido).toMatchObject({
        fases: 0,
        avisos: 0,
        entregas: 0,
        enviados: 0,
      });
      expect(await contarAvisosPorTitulo(atleta.pagina, 'Treino amanhã')).toBe(base24 + 1);
    });

    test('4.3 B03/A21: lembrete manual concorrente tem um vencedor e o dreno processa a fila uma vez', async ({
      paginaAdmin,
    }) => {
      const titulo = titulo43('Lembrete manual concorrente');
      await fixarRelogioTreinos('2030-05-10T19:30:00-03:00');
      const [treino] = await criarTreino(
        paginaAdmin,
        pedido43('masc_comp', titulo, '2030-05-11'),
        chave43('manual-concorrente'),
      );
      const automatico = await executarCicloTreinos();
      expect(automatico.fases).toBe(1);

      await fixarRelogioTreinos('2030-05-11T12:30:00-03:00');
      const disputa = await duasMutacoesSimultaneas(
        paginaAdmin,
        `/api/admin/treinos/${treino.id}/lembrete`,
        'POST',
        [{ categoria: 'masc_comp' }, { categoria: 'masc_comp' }],
      );
      expect(disputa.map((resposta) => resposta.status).sort((a, b) => a - b)).toEqual([200, 409]);
      const vencedora = disputa.find((resposta) => resposta.status === 200);
      if (!vencedora) {
        throw new Error(`INTEGRIDADE-4.3: lembrete manual sem vencedor: ${JSON.stringify(disputa)}`);
      }
      expect(corpoObjeto(vencedora.corpo).agendados).toBe(1);
      const perdedora = disputa.find((resposta) => resposta.status === 409);
      if (!perdedora) {
        throw new Error(`INTEGRIDADE-4.3: lembrete manual sem perdedor: ${JSON.stringify(disputa)}`);
      }
      expect(codigoDoErro(perdedora.corpo)).toBe('reminder_already_used');

      const repetido = await agendarLembreteManual(paginaAdmin, treino.id, 'masc_comp');
      expect(repetido.status).toBe(409);
      expect(codigoDoErro(repetido.corpo)).toBe('reminder_already_used');

      // O runner sobe a API sem provedor de push: a fila do lembrete manual é
      // tentada uma única vez (enviado, falha ou indeterminado), sem repetir
      // a tentativa nos ciclos seguintes.
      const dreno = await executarCicloTreinos();
      expect(dreno.fases).toBe(0);
      expect(dreno.entregas).toBe(0);
      expect(dreno.enviados + dreno.falhas + dreno.indeterminados).toBe(1);
      const repeticaoDoDreno = await executarCicloTreinos();
      expect(repeticaoDoDreno).toMatchObject({
        fases: 0,
        avisos: 0,
        entregas: 0,
        enviados: 0,
        falhas: 0,
        indeterminados: 0,
      });
    });
  });
}
