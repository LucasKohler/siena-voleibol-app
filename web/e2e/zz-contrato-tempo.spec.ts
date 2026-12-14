// Contrato 1.3 (cobertura-e2e-integral) — tempo e persistencia de ponta a
// ponta, congelado ANTES da tarefa 1.4 e sem alterar as assercoes depois.
//
// O arquivo so registra a suite quando a selecao explicita e ligada:
//
//   SIENA_E2E_CONTRATO_TEMPO=1 npx playwright test e2e/zz-contrato-tempo.spec.ts
//
// (a partir de web/, dentro do ambiente descartavel de scripts/testar-e2e.ps1
// ja provisionado; o runner generico continua verde sem a flag porque estes
// casos dependem do suporte de relogio/jobs da 1.4 — falha de
// PRE-CONDICAO-AUSENTE com a flag ligada e sem o canal de controle e a
// falha inicial esperada, nunca um skip silencioso).
//
// CANAL DE CONTROLE ESPERADO DA 1.4 (loopback apenas, fora da API publica):
// base em SIENA_E2E_CONTROLE_URL (ex.: http://127.0.0.1:18080) com
//
//   PUT  /relogio { "agora": "<RFC3339>" }  ->  { "agora": "<RFC3339>" }
//   GET  /relogio                           ->  { "agora": "<RFC3339>" }
//   POST /ciclo   {}                        ->  { "etapas_encerradas": n,
//        "cobrancas_vencidas": n, "comprovantes_removidos": n,
//        "lembretes": { "fases": n, "avisos": n, "entregas": n,
//                       "enviados": n, "falhas": n, "indeterminados": n } }
//
// sem senha nova: a confianca e o loopback do ambiente descartavel, como a
// URL base de teste ja exige. Nenhuma rota publica de relogio/seed/jobs e
// criada na API.
//
// Casos (antes/no limite/depois, estado releido depois de cada mutacao):
// alinhamento navegador×servidor; prazo de resposta de treino (exclusivo em
// inicio−3h) e disparo manual na mesma fronteira; lembretes automaticos
// 24h/5h no ciclo global (inclusivos no inicio, exclusivos no fim de cada
// janela, idempotentes); liga (resposta exclusiva no prazo, encerramento
// persistido inclusivo no mesmo instante); virada de mes da Agenda
// (janela semiaberta [dia 1, dia 1 seguinte) em America/Sao_Paulo);
// vencimento de cobranca (so apos o dia civil do vencimento no clube);
// guarda de comprovantes (inclusiva aos 90 dias por envio, em cobranca
// exclusiva criada no caso a partir do relogio de parede, com linha e
// cobranca intactas); recuperacao assistida (limite de 30 minutos exclusivo e
// recusa que nao consome o acesso, com a conta restaurada ao final).
//
// Arquivo zz-*: por ultimo na selecao padrao do diretorio, porque fixar o
// relogio global e rodar o ciclo afeta a massa sintetica compartilhada.

import { expect, type Page } from '@playwright/test';

import { CONTAS, SENHA_ATLETA_E2E } from './fixtures/dados';
import { COMPROVANTE_PNG } from './fixtures/arquivos';
import { testComPapeis } from './fixtures/papeis';

const test = testComPapeis;

const CONTRATO_ATIVO = process.env.SIENA_E2E_CONTRATO_TEMPO === '1';

if (!CONTRATO_ATIVO) {
  console.log(
    '[contrato13] suite de tempo/persistencia NAO registrada: ligue ' +
      'SIENA_E2E_CONTRATO_TEMPO=1 para selecionar os casos congelados da 1.3.',
  );
}

const MILISSEGUNDO = 1;
const SEGUNDO = 1_000 * MILISSEGUNDO;
const MINUTO = 60 * SEGUNDO;
const HORA = 60 * MINUTO;
const DIA = 24 * HORA;

// ---------------------------------------------------------------------------
// Utilidades de forma (sem any: os envelopes sao lidos registro a registro)
// ---------------------------------------------------------------------------

function comoRegistro(valor: unknown, contexto: string): Record<string, unknown> {
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) {
    throw new Error(`CONTRATO13-FORMA: ${contexto} nao e um objeto JSON`);
  }
  return valor as Record<string, unknown>;
}

function textoDe(registro: Record<string, unknown>, chave: string, contexto: string): string {
  const valor = registro[chave];
  if (typeof valor !== 'string' || valor === '') {
    throw new Error(`CONTRATO13-FORMA: ${contexto} sem texto em "${chave}"`);
  }
  return valor;
}

function numeroDe(registro: Record<string, unknown>, chave: string, contexto: string): number {
  const valor = registro[chave];
  if (typeof valor !== 'number' || !Number.isFinite(valor)) {
    throw new Error(`CONTRATO13-FORMA: ${contexto} sem numero em "${chave}"`);
  }
  return valor;
}

function listaDe(registro: Record<string, unknown>, chave: string, contexto: string): unknown[] {
  const valor = registro[chave];
  if (!Array.isArray(valor)) {
    throw new Error(`CONTRATO13-FORMA: ${contexto} sem lista em "${chave}"`);
  }
  return valor;
}

/** Procura o primeiro id cujo titulo casa, em qualquer envelope de criacao. */
function idPorTitulo(valor: unknown, titulo: string): string {
  if (Array.isArray(valor)) {
    for (const item of valor) {
      const achado = idPorTitulo(item, titulo);
      if (achado !== '') return achado;
    }
    return '';
  }
  if (typeof valor !== 'object' || valor === null) return '';
  const registro = valor as Record<string, unknown>;
  if (registro.titulo === titulo && typeof registro.id === 'string') {
    return registro.id;
  }
  for (const filho of Object.values(registro)) {
    const achado = idPorTitulo(filho, titulo);
    if (achado !== '') return achado;
  }
  return '';
}

function somarMs(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

/**
 * Codigo do envelope unico de erro da API (api/internal/httpapi/erros.go):
 * { "error": { "code": "...", "message": "..." } } — nunca um campo solto
 * "codigo" no topo do corpo.
 */
function codigoDoErro(corpo: unknown): string {
  if (typeof corpo !== 'object' || corpo === null) return '';
  const erro = (corpo as Record<string, unknown>).error;
  if (typeof erro !== 'object' || erro === null) return '';
  const codigo = (erro as Record<string, unknown>).code;
  return typeof codigo === 'string' ? codigo : '';
}

/**
 * Forma segura de um corpo para mensagens de erro do expect: omite valores
 * de chaves que carregam segredo (url de recuperacao com o token no
 * fragmento, URL assinada do comprovante, token/senha/cookie), para o
 * diagnostico nunca vazar link, credencial ou URL assinada.
 */
function descreverCorpo(corpo: unknown): string {
  const seguro = (valor: unknown): unknown => {
    if (Array.isArray(valor)) return valor.map(seguro);
    if (typeof valor === 'object' && valor !== null) {
      const saida: Record<string, unknown> = {};
      for (const [chave, filho] of Object.entries(valor as Record<string, unknown>)) {
        saida[chave] = /url|token|acesso|senha|password|secret|cookie|authorization/i.test(chave)
          ? '[omitido]'
          : seguro(filho);
      }
      return saida;
    }
    return valor;
  };
  return JSON.stringify(seguro(corpo));
}

// ---------------------------------------------------------------------------
// Canal de controle (suporte da 1.4): relogio global e um ciclo do job
// ---------------------------------------------------------------------------

function urlDeControle(): string {
  const crua = process.env.SIENA_E2E_CONTROLE_URL ?? '';
  if (crua === '') {
    throw new Error(
      'CONTRATO13-PRECONDICAO-AUSENTE: SIENA_E2E_CONTROLE_URL nao definida; ' +
        'o canal de controle de relogio/jobs e o suporte da tarefa 1.4.',
    );
  }
  const url = new URL(crua);
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
  if (url.protocol !== 'http:' || !local) {
    throw new Error(`CONTRATO13-PRECONDICAO-AUSENTE: canal de controle fora do loopback: ${crua}`);
  }
  return url.origin;
}

async function chamarControle(
  metodo: 'GET' | 'PUT' | 'POST',
  caminho: string,
  corpo?: unknown,
): Promise<unknown> {
  const base = urlDeControle();
  let resposta: Response;
  try {
    resposta = await fetch(`${base}${caminho}`, {
      method: metodo,
      headers: { 'content-type': 'application/json' },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (erro) {
    throw new Error(
      `CONTRATO13-PRECONDICAO-AUSENTE: canal de controle inalcançavel em ${metodo} ${caminho} ` +
        `(${erro instanceof Error ? erro.message : String(erro)}); suporte da tarefa 1.4 nao provisionado.`,
    );
  }
  const lido: unknown = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    throw new Error(
      `CONTRATO13-CONTROLE: ${metodo} ${caminho} respondeu ${resposta.status}: ${descreverCorpo(lido)}`,
    );
  }
  return lido;
}

/** Fixa o relogio do servidor e devolve o instante relido do controle. */
async function fixarRelogio(iso: string): Promise<string> {
  await chamarControle('PUT', '/relogio', { agora: iso });
  const relogio = comoRegistro(await chamarControle('GET', '/relogio'), 'GET /relogio');
  const agora = textoDe(relogio, 'agora', 'resposta do controle');
  if (Date.parse(agora) !== Date.parse(iso)) {
    throw new Error(`CONTRATO13-CONTROLE: relogio relido ${agora} difere do fixado ${iso}`);
  }
  return agora;
}

/**
 * Pre-condicao explicita da suite: sem o canal de controle da 1.4, todo caso
 * falha aqui, antes de qualquer passo — nunca em skip silencioso.
 */
async function verificarCanalDeControle(): Promise<void> {
  const relogio = comoRegistro(await chamarControle('GET', '/relogio'), 'GET /relogio');
  textoDe(relogio, 'agora', 'resposta do controle');
}

/** Devolve o relogio do servidor ao instante real (limpeza entre casos). */
async function restaurarRelogioReal(): Promise<void> {
  await chamarControle('PUT', '/relogio', { agora: new Date().toISOString() });
}

interface ResumoDoCiclo {
  etapasEncerradas: number;
  cobrancasVencidas: number;
  comprovantesRemovidos: number;
  lembretes: {
    fases: number;
    avisos: number;
    entregas: number;
    enviados: number;
    falhas: number;
    indeterminados: number;
  };
}

/** Roda um ciclo do job global no instante fixado e valida a forma do resumo. */
async function executarCiclo(): Promise<ResumoDoCiclo> {
  const registro = comoRegistro(await chamarControle('POST', '/ciclo', {}), 'POST /ciclo');
  const lembretes = comoRegistro(registro.lembretes, 'POST /ciclo.lembretes');
  const campo = (fonte: Record<string, unknown>, chave: string): number =>
    numeroDe(fonte, chave, 'resumo do ciclo');
  return {
    etapasEncerradas: campo(registro, 'etapas_encerradas'),
    cobrancasVencidas: campo(registro, 'cobrancas_vencidas'),
    comprovantesRemovidos: campo(registro, 'comprovantes_removidos'),
    lembretes: {
      fases: campo(lembretes, 'fases'),
      avisos: campo(lembretes, 'avisos'),
      entregas: campo(lembretes, 'entregas'),
      enviados: campo(lembretes, 'enviados'),
      falhas: campo(lembretes, 'falhas'),
      indeterminados: campo(lembretes, 'indeterminados'),
    },
  };
}

// ---------------------------------------------------------------------------
// Leitura das paginas reais (fetch same-origin com cookie/origem do navegador)
// ---------------------------------------------------------------------------

interface Leitura {
  status: number;
  corpo: unknown;
}

async function lerJson(
  pagina: Page,
  metodo: 'GET' | 'POST' | 'PUT',
  caminho: string,
  corpo?: unknown,
  cabecalhos?: Record<string, string>,
): Promise<Leitura> {
  return pagina.evaluate(
    async (pedido) => {
      const resposta = await fetch(pedido.caminho, {
        method: pedido.metodo,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', ...(pedido.cabecalhos ?? {}) },
        body: pedido.corpo === undefined ? undefined : JSON.stringify(pedido.corpo),
      });
      const lido: unknown = await resposta.json().catch(() => null);
      return { status: resposta.status, corpo: lido };
    },
    { metodo, caminho, corpo, cabecalhos },
  );
}

const paginasComRelogio = new WeakSet<Page>();

/** Alinha o relogio falso do navegador ao instante devolvido pelo servidor. */
async function alinharNavegador(pagina: Page, iso: string): Promise<void> {
  if (!paginasComRelogio.has(pagina)) {
    // setFixedTime imediato apos o install: sem ele o relogio falso corre
    // com o tempo real desde o install e o Date do navegador diverge do
    // instante fixado no servidor por alguns milissegundos.
    await pagina.clock.install({ time: new Date(iso) });
    await pagina.clock.setFixedTime(new Date(iso));
    paginasComRelogio.add(pagina);
  } else {
    await pagina.clock.setFixedTime(new Date(iso));
  }
}

// ---------------------------------------------------------------------------
// Suite congelada
// ---------------------------------------------------------------------------

if (CONTRATO_ATIVO) {
  testComPapeis.describe('contrato de tempo e persistencia (1.3)', () => {
    // Primeiro ponto explicito de integracao ausente: sem o canal de
    // controle da 1.4, cada caso falha aqui, antes dos seus passos.
    testComPapeis.beforeEach(async () => {
      await verificarCanalDeControle();
    });

    test('alinhamento: navegador e servidor leem o mesmo instante e o mesmo dia civil', async ({
      abrirPaginaDe,
    }) => {
      const { pagina: paginaAtleta } = await abrirPaginaDe('mascCompTitular');
      const fixado = await fixarRelogio('2027-03-15T12:00:00-03:00');
      await alinharNavegador(paginaAtleta, fixado);

      const horaDoNavegador = await paginaAtleta.evaluate(() => new Date().toISOString());
      expect(Date.parse(horaDoNavegador)).toBe(Date.parse(fixado));

      const { status, corpo } = await lerJson(paginaAtleta, 'GET', '/api/atleta/agenda/aniversarios');
      expect(status, JSON.stringify(corpo)).toBe(200);
      const aniversarios = comoRegistro(corpo, 'aniversarios');
      expect(numeroDe(aniversarios, 'mes', 'aniversarios')).toBe(3);
      expect(numeroDe(aniversarios, 'hoje', 'aniversarios')).toBe(15);
      expect(listaDe(aniversarios, 'aniversariantes', 'aniversarios').length).toBeGreaterThan(0);
    });

    test('treino: resposta aberta somente antes de inicio-3h, com persistencia e releitura', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      const inicio = '2027-03-11T19:30:00-03:00';
      const prazo = somarMs(inicio, -3 * HORA);

      await fixarRelogio(somarMs(prazo, -MINUTO));
      const criarTreino = async (titulo: string): Promise<string> => {
        const { status, corpo } = await lerJson(
          paginaAdmin,
          'POST',
          '/api/admin/treinos',
          {
            categoria: 'masc_comp',
            titulo,
            data: '2027-03-11',
            hora_inicio: '19:30',
            hora_fim: '21:00',
            local: 'Ginasio do Contrato',
          },
          { 'Idempotency-Key': `contrato13-${titulo.replace(/[^A-Za-z0-9]+/g, '-')}` },
        );
        expect([200, 201], JSON.stringify(corpo)).toContain(status);
        const id = idPorTitulo(corpo, titulo);
        expect(id, `treino ${titulo} sem id: ${JSON.stringify(corpo)}`).not.toBe('');
        return id;
      };

      const { pagina: paginaAtleta } = await abrirPaginaDe('mascCompTitular');
      const treinoId = await criarTreino('Treino Contrato Prazo');
      const detalheDoAtleta = async (): Promise<Record<string, unknown>> => {
        const { status, corpo } = await lerJson(paginaAtleta, 'GET', `/api/atleta/treinos/${treinoId}`);
        expect(status, JSON.stringify(corpo)).toBe(200);
        return comoRegistro(corpo, 'detalhe do treino do atleta');
      };

      // ANTES (prazo−1s): aberta, grava e persiste.
      await fixarRelogio(somarMs(prazo, -SEGUNDO));
      let detalhe = await detalheDoAtleta();
      expect(detalhe.resposta_aberta).toBe(true);
      expect(Date.parse(textoDe(detalhe, 'prazo_resposta', 'detalhe'))).toBe(Date.parse(prazo));
      const sessao = comoRegistro(detalhe.sessao, 'detalhe.sessao');
      expect(Date.parse(textoDe(sessao, 'inicio', 'sessao'))).toBe(Date.parse(inicio));

      const gravacao = await lerJson(paginaAtleta, 'PUT', `/api/atleta/treinos/${treinoId}/resposta`, {
        estado: 'going',
        revisao: 0,
      });
      expect(gravacao.status, JSON.stringify(gravacao.corpo)).toBe(200);
      const gravada = comoRegistro(gravacao.corpo, 'resposta gravada');
      expect(gravada.estado).toBe('going');
      expect(gravada.revisao).toBe(1);

      detalhe = await detalheDoAtleta();
      const releitura = comoRegistro(detalhe.resposta, 'detalhe.resposta');
      expect(releitura.estado).toBe('going');
      expect(releitura.revisao).toBe(1);

      // Disparo manual antes do prazo: uma vaga, um atleta elegivel; repetir
      // e conflito persistido, sem novo agendamento.
      const manualId = await criarTreino('Treino Contrato Manual');
      const disparo = await lerJson(paginaAdmin, 'POST', `/api/admin/treinos/${manualId}/lembrete`, {
        categoria: 'masc_comp',
      });
      expect(disparo.status, JSON.stringify(disparo.corpo)).toBe(200);
      expect(numeroDe(comoRegistro(disparo.corpo, 'disparo manual'), 'agendados', 'disparo')).toBe(1);
      const repeticao = await lerJson(paginaAdmin, 'POST', `/api/admin/treinos/${manualId}/lembrete`, {
        categoria: 'masc_comp',
      });
      expect(repeticao.status).toBe(409);
      expect(codigoDoErro(repeticao.corpo)).toBe('reminder_already_used');

      // NO LIMITE EXATO (inicio−3h): exclusiva — projeção fecha, gravação e
      // disparo recusam, e a releitura mostra o estado intacto.
      await fixarRelogio(prazo);
      detalhe = await detalheDoAtleta();
      expect(detalhe.resposta_aberta).toBe(false);
      const noLimite = comoRegistro(detalhe.resposta, 'detalhe.resposta no limite');
      expect(noLimite.estado).toBe('going');
      expect(noLimite.revisao).toBe(1);

      const recusada = await lerJson(paginaAtleta, 'PUT', `/api/atleta/treinos/${treinoId}/resposta`, {
        estado: 'pending',
        revisao: 1,
      });
      expect(recusada.status, JSON.stringify(recusada.corpo)).toBe(403);

      const manualTardeId = await criarTreino('Treino Contrato Manual Tarde');
      const disparoTarde = await lerJson(paginaAdmin, 'POST', `/api/admin/treinos/${manualTardeId}/lembrete`, {
        categoria: 'masc_comp',
      });
      expect(disparoTarde.status, JSON.stringify(disparoTarde.corpo)).toBe(409);
      expect(codigoDoErro(disparoTarde.corpo)).toBe('response_deadline_closed');

      // DEPOIS (prazo+1s): segue recusada; releitura final inalterada.
      await fixarRelogio(somarMs(prazo, SEGUNDO));
      const depois = await lerJson(paginaAtleta, 'PUT', `/api/atleta/treinos/${treinoId}/resposta`, {
        estado: 'pending',
        revisao: 1,
      });
      expect(depois.status, JSON.stringify(depois.corpo)).toBe(403);
      detalhe = await detalheDoAtleta();
      const final = comoRegistro(detalhe.resposta, 'detalhe.resposta final');
      expect(final.estado).toBe('going');
      expect(final.revisao).toBe(1);
    });

    test('lembretes automaticos: janelas 24h/5h do ciclo global com contagens e idempotencia', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      const titulo = 'Treino Contrato Lembretes';
      // Inicio proprio, uma semana apos o caso de prazo: as janelas deste
      // treino nao se sobrepoem as sessoes daquele caso no ciclo global.
      const inicio = '2027-03-18T19:30:00-03:00';

      await fixarRelogio(somarMs(inicio, -25 * HORA));
      const criacao = await lerJson(
        paginaAdmin,
        'POST',
        '/api/admin/treinos',
        {
          categoria: 'masc_comp',
          titulo,
          data: '2027-03-18',
          hora_inicio: '19:30',
          hora_fim: '21:00',
          local: 'Ginasio do Contrato',
        },
        { 'Idempotency-Key': `contrato13-${titulo.replace(/[^A-Za-z0-9]+/g, '-')}` },
      );
      expect([200, 201], JSON.stringify(criacao.corpo)).toContain(criacao.status);
      expect(idPorTitulo(criacao.corpo, titulo)).not.toBe('');

      const { pagina: paginaAtleta } = await abrirPaginaDe('mascCompTitular');
      const contarAvisosPorTitulo = async (tituloDoAviso: string): Promise<number> => {
        const { status, corpo } = await lerJson(paginaAtleta, 'GET', '/api/notificacoes');
        expect(status, JSON.stringify(corpo)).toBe(200);
        const lista = listaDe(comoRegistro(corpo, 'notificacoes'), 'notifications', 'notificacoes');
        return lista.filter(
          (item) =>
            typeof item === 'object' &&
            item !== null &&
            (item as Record<string, unknown>).title === tituloDoAviso,
        ).length;
      };
      const base24 = await contarAvisosPorTitulo('Treino amanhã');
      const base5 = await contarAvisosPorTitulo('Treino em 5 horas');

      // ANTES da janela de 24h (inicio−24h−1s): o ciclo nao seleciona o treino.
      await fixarRelogio(somarMs(inicio, -24 * HORA - SEGUNDO));
      let ciclo = await executarCiclo();
      expect(ciclo.lembretes.fases).toBe(0);
      expect(await contarAvisosPorTitulo('Treino amanhã')).toBe(base24);

      // LIMITE INCLUSIVO de 24h: uma fase; a atleta pendente recebe o aviso.
      await fixarRelogio(somarMs(inicio, -24 * HORA));
      ciclo = await executarCiclo();
      expect(ciclo.lembretes.fases).toBe(1);
      expect(ciclo.lembretes.avisos).toBeGreaterThanOrEqual(1);
      expect(await contarAvisosPorTitulo('Treino amanhã')).toBe(base24 + 1);

      // Repetir no mesmo instante e 1s antes da janela de 5h: zero fases,
      // nenhum aviso novo (idempotencia persistida).
      ciclo = await executarCiclo();
      expect(ciclo.lembretes.fases).toBe(0);
      await fixarRelogio(somarMs(inicio, -5 * HORA - SEGUNDO));
      ciclo = await executarCiclo();
      expect(ciclo.lembretes.fases).toBe(0);
      expect(await contarAvisosPorTitulo('Treino amanhã')).toBe(base24 + 1);
      expect(await contarAvisosPorTitulo('Treino em 5 horas')).toBe(base5);

      // LIMITE INCLUSIVO de 5h (fim exclusivo de 24h): segunda fase.
      await fixarRelogio(somarMs(inicio, -5 * HORA));
      ciclo = await executarCiclo();
      expect(ciclo.lembretes.fases).toBe(1);
      expect(await contarAvisosPorTitulo('Treino em 5 horas')).toBe(base5 + 1);

      ciclo = await executarCiclo();
      expect(ciclo.lembretes.fases).toBe(0);

      // NO LIMITE EXCLUSIVO final (inicio−3h) e depois: nenhuma fase nova.
      await fixarRelogio(somarMs(inicio, -3 * HORA));
      ciclo = await executarCiclo();
      expect(ciclo.lembretes.fases).toBe(0);
      await fixarRelogio(somarMs(inicio, -2 * HORA));
      ciclo = await executarCiclo();
      expect(ciclo.lembretes.fases).toBe(0);
      expect(await contarAvisosPorTitulo('Treino amanhã')).toBe(base24 + 1);
      expect(await contarAvisosPorTitulo('Treino em 5 horas')).toBe(base5 + 1);
    });

    test('liga: resposta exclusiva no prazo e encerramento inclusivo no ciclo', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      const prazo = '2027-03-12T12:00:00-03:00';

      await fixarRelogio(somarMs(prazo, -2 * HORA));
      const criacao = await lerJson(paginaAdmin, 'POST', '/api/admin/etapas', {
        categoria: 'masc_comp',
        liga: 'Liga Contrato 13',
        titulo: 'Etapa Contrato Prazo',
        inicio: '2027-03-14T18:00:00-03:00',
        local: 'Ginasio do Contrato',
        prazo_disponibilidade: prazo,
        previsao_publicacao: '2027-03-13T12:00:00-03:00',
        vagas: {
          setter: 1,
          outside_hitter: 1,
          middle_blocker: 1,
          opposite: 1,
          libero: 1,
          unassigned: 0,
        },
      });
      expect([200, 201], JSON.stringify(criacao.corpo)).toContain(criacao.status);
      const etapaId = idPorTitulo(criacao.corpo, 'Etapa Contrato Prazo');
      expect(etapaId, JSON.stringify(criacao.corpo)).not.toBe('');

      const { pagina: paginaAtleta } = await abrirPaginaDe('mascCompTitular');
      const detalheDoAtleta = async (): Promise<Record<string, unknown>> => {
        const { status, corpo } = await lerJson(paginaAtleta, 'GET', `/api/atleta/etapas/${etapaId}`);
        expect(status, JSON.stringify(corpo)).toBe(200);
        return comoRegistro(corpo, 'etapa do atleta');
      };

      // ANTES (prazo−1s): aberta; a disponibilidade grava e persiste.
      await fixarRelogio(somarMs(prazo, -SEGUNDO));
      let detalhe = await detalheDoAtleta();
      expect(detalhe.estado).toBe('open_availability');
      expect(detalhe.disponibilidade_aberta).toBe(true);
      expect(detalhe.disponibilidade).toBeNull();

      const gravacao = await lerJson(paginaAtleta, 'PUT', `/api/atleta/etapas/${etapaId}/disponibilidade`, {
        disponivel: true,
        revisao: 0,
      });
      expect(gravacao.status, JSON.stringify(gravacao.corpo)).toBe(200);
      detalhe = await detalheDoAtleta();
      let disponibilidade = comoRegistro(detalhe.disponibilidade, 'disponibilidade gravada');
      expect(disponibilidade.disponivel).toBe(true);
      expect(disponibilidade.revisao).toBe(1);

      // NO LIMITE EXATO: aberta=false na leitura, mas o estado persistido
      // continua open_availability e a gravação e recusada sem efeito.
      await fixarRelogio(prazo);
      detalhe = await detalheDoAtleta();
      expect(detalhe.estado).toBe('open_availability');
      expect(detalhe.disponibilidade_aberta).toBe(false);
      disponibilidade = comoRegistro(detalhe.disponibilidade, 'disponibilidade no limite');
      expect(disponibilidade.disponivel).toBe(true);
      expect(disponibilidade.revisao).toBe(1);

      const recusada = await lerJson(paginaAtleta, 'PUT', `/api/atleta/etapas/${etapaId}/disponibilidade`, {
        disponivel: false,
        revisao: 1,
      });
      expect(recusada.status, JSON.stringify(recusada.corpo)).toBe(403);
      expect(codigoDoErro(recusada.corpo)).toBe('forbidden');
      detalhe = await detalheDoAtleta();
      disponibilidade = comoRegistro(detalhe.disponibilidade, 'disponibilidade apos recusa');
      expect(disponibilidade.disponivel).toBe(true);
      expect(disponibilidade.revisao).toBe(1);
      expect(detalhe.estado).toBe('open_availability');

      // JOB no mesmo instante (inclusivo): encerra; repetir devolve zero.
      let ciclo = await executarCiclo();
      expect(ciclo.etapasEncerradas).toBeGreaterThanOrEqual(1);
      detalhe = await detalheDoAtleta();
      expect(detalhe.estado).toBe('closed_waiting_list');
      disponibilidade = comoRegistro(detalhe.disponibilidade, 'disponibilidade apos o ciclo');
      expect(disponibilidade.disponivel).toBe(true);
      expect(disponibilidade.revisao).toBe(1);

      const detalheAdminLeitura = await lerJson(paginaAdmin, 'GET', `/api/admin/etapas/${etapaId}`);
      expect(detalheAdminLeitura.status, JSON.stringify(detalheAdminLeitura.corpo)).toBe(200);
      const etapaAdmin = comoRegistro(detalheAdminLeitura.corpo, 'etapa do admin');
      expect(etapaAdmin.estado).toBe('closed_waiting_list');
      expect(numeroDe(etapaAdmin, 'revisao', 'etapa do admin')).toBe(2);

      ciclo = await executarCiclo();
      expect(ciclo.etapasEncerradas).toBe(0);

      // DEPOIS (prazo+1s): a resposta segue recusada, estado intacto.
      await fixarRelogio(somarMs(prazo, SEGUNDO));
      const depois = await lerJson(paginaAtleta, 'PUT', `/api/atleta/etapas/${etapaId}/disponibilidade`, {
        disponivel: false,
        revisao: 1,
      });
      expect(depois.status, JSON.stringify(depois.corpo)).toBe(403);
      detalhe = await detalheDoAtleta();
      expect(detalhe.estado).toBe('closed_waiting_list');
      disponibilidade = comoRegistro(detalhe.disponibilidade, 'disponibilidade final');
      expect(disponibilidade.disponivel).toBe(true);
      expect(disponibilidade.revisao).toBe(1);
    });

    test('agenda: virada de mes civil semiaberta em America/Sao_Paulo', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      await fixarRelogio('2027-02-15T12:00:00-03:00');

      const criarEvento = async (titulo: string, data: string, hora: string): Promise<string> => {
        const { status, corpo } = await lerJson(
          paginaAdmin,
          'POST',
          '/api/admin/agenda/eventos',
          {
            category_id: 'fem_base',
            tipo: 'social',
            titulo,
            data,
            hora,
            local: 'Quadra do Contrato',
          },
          { 'Idempotency-Key': `contrato13-${titulo.replace(/[^A-Za-z0-9]+/g, '-')}` },
        );
        expect([200, 201], JSON.stringify(corpo)).toContain(status);
        const id = idPorTitulo(corpo, titulo);
        expect(id, `evento ${titulo} sem id: ${JSON.stringify(corpo)}`).not.toBe('');
        return id;
      };

      const fevId = await criarEvento('Evento Contrato Fev', '2027-02-28', '23:59');
      const mar1Id = await criarEvento('Evento Contrato Mar Inicio', '2027-03-01', '00:00');
      const mar15Id = await criarEvento('Evento Contrato Mar Meio', '2027-03-15', '12:00');
      const abrId = await criarEvento('Evento Contrato Abr Inicio', '2027-04-01', '00:00');

      const { pagina: paginaAtleta } = await abrirPaginaDe('femBaseTitular');
      const idsDoContrato = async (mes?: string): Promise<{ mes: string; ids: string[] }> => {
        const caminho = mes === undefined ? '/api/atleta/agenda/itens' : `/api/atleta/agenda/itens?mes=${mes}`;
        const { status, corpo } = await lerJson(paginaAtleta, 'GET', caminho);
        expect(status, JSON.stringify(corpo)).toBe(200);
        const envelope = comoRegistro(corpo, 'itens da agenda');
        const ids = listaDe(envelope, 'itens', 'itens da agenda')
          .map((item) => comoRegistro(item, 'item da agenda'))
          .filter((item) => typeof item.id === 'string')
          .map((item) => item.id as string)
          .filter((id) => [fevId, mar1Id, mar15Id, abrId].includes(id));
        return { mes: textoDe(envelope, 'mes', 'itens da agenda'), ids };
      };

      // Janela explicita: [01/03, 01/04) — marco inclui a propria virada e
      // exclui fevereiro-final e a virada de abril, em ordem cronologica.
      expect(await idsDoContrato('2027-03')).toEqual({ mes: '2027-03', ids: [mar1Id, mar15Id] });
      expect(await idsDoContrato('2027-02')).toEqual({ mes: '2027-02', ids: [fevId] });
      expect(await idsDoContrato('2027-04')).toEqual({ mes: '2027-04', ids: [abrId] });

      // Sem mes, um segundo antes da virada: ainda marco.
      await fixarRelogio('2027-03-31T23:59:59-03:00');
      expect(await idsDoContrato()).toEqual({ mes: '2027-03', ids: [mar1Id, mar15Id] });

      // Exatamente a meia-noite de 01/04 no clube: ja e abril, com os itens
      // trocados na releitura.
      await fixarRelogio('2027-04-01T00:00:00-03:00');
      expect(await idsDoContrato()).toEqual({ mes: '2027-04', ids: [abrId] });

      // Proximos estritamente futuros: 1s antes do inicio o item aparece;
      // exatamente no inicio, nao.
      const proximosIds = async (): Promise<string[]> => {
        const { status, corpo } = await lerJson(paginaAtleta, 'GET', '/api/atleta/agenda/proximos');
        expect(status, JSON.stringify(corpo)).toBe(200);
        const lista = Array.isArray(corpo)
          ? corpo
          : listaDe(comoRegistro(corpo, 'proximos da agenda'), 'itens', 'proximos da agenda');
        return lista
          .map((item) => comoRegistro(item, 'proximo item'))
          .filter((item) => typeof item.id === 'string')
          .map((item) => item.id as string);
      };
      await fixarRelogio('2027-02-28T23:59:59-03:00');
      expect(await proximosIds()).toContain(mar1Id);
      await fixarRelogio('2027-03-01T00:00:00-03:00');
      expect(await proximosIds()).not.toContain(mar1Id);
    });

    test('vencimento: so transiciona apos o dia civil do vencimento no clube', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      await fixarRelogio('2027-03-01T12:00:00-03:00');
      const criacao = await lerJson(paginaAdmin, 'POST', '/api/admin/cobrancas', {
        categoria: 'masc_comp',
        titulo: 'Cobranca Contrato Vencimento',
        valor_centavos: 2590,
        vencimento: '2027-03-10',
        atleta_ids: [CONTAS.mascCompTelefone.id],
      });
      expect([200, 201], JSON.stringify(criacao.corpo)).toContain(criacao.status);
      const cobrancaId = idPorTitulo(criacao.corpo, 'Cobranca Contrato Vencimento');
      expect(cobrancaId, JSON.stringify(criacao.corpo)).not.toBe('');

      const { pagina: paginaDono } = await abrirPaginaDe('mascCompTelefone');
      const detalhe = async (): Promise<Record<string, unknown>> => {
        const { status, corpo } = await lerJson(paginaDono, 'GET', `/api/atleta/cobrancas/${cobrancaId}`);
        expect(status, JSON.stringify(corpo)).toBe(200);
        return comoRegistro(corpo, 'detalhe da cobranca');
      };

      let atual = await detalhe();
      expect(atual.status).toBe('open');
      expect(atual.vencimento).toBe('2027-03-10');
      expect(atual.valor_centavos).toBe('2590');

      // 2027-03-10 23:59:59 no clube (2027-03-11T02:59:59Z): o dia civil do
      // vencimento ainda nao terminou no clube; a virada UTC nao o encerra.
      await fixarRelogio('2027-03-11T02:59:59Z');
      await executarCiclo();
      atual = await detalhe();
      expect(atual.status).toBe('open');

      // Exatamente 2027-03-11 00:00:00 no clube: transiciona uma vez, com
      // valor e vencimento intactos na releitura.
      await fixarRelogio('2027-03-11T03:00:00Z');
      const ciclo = await executarCiclo();
      expect(ciclo.cobrancasVencidas).toBeGreaterThanOrEqual(1);
      atual = await detalhe();
      expect(atual.status).toBe('overdue');
      expect(atual.vencimento).toBe('2027-03-10');
      expect(atual.valor_centavos).toBe('2590');

      // Repetir no mesmo instante: nenhuma cobranca se move de novo.
      const repeticao = await executarCiclo();
      expect(repeticao.cobrancasVencidas).toBe(0);
      atual = await detalhe();
      expect(atual.status).toBe('overdue');
    });

    test('guarda: comprovante revisado sai do bucket exatamente aos 90 dias', async ({
      paginaAdmin,
      abrirPaginaDe,
    }) => {
      // Ordem independente: o caso nao depende dos objetos da seed, que um
      // ciclo anterior no futuro pode ja ter removido. Comeca no relogio de
      // parede (coerente com o submitted_at do PostgreSQL no upload) e cria
      // a propria cobranca, o envio e a revisao pelas APIs reais; so depois
      // de reler os ids e instantes retornados o relogio avanca ao limite.
      await restaurarRelogioReal();

      const criacao = await lerJson(paginaAdmin, 'POST', '/api/admin/cobrancas', {
        categoria: 'masc_comp',
        titulo: 'Cobranca Contrato Guarda',
        valor_centavos: 9100,
        vencimento: new Date(Date.now() + 30 * DIA).toISOString().slice(0, 10),
        atleta_ids: [CONTAS.mascCompTelefone.id],
      });
      expect([200, 201], descreverCorpo(criacao.corpo)).toContain(criacao.status);
      const cobrancasCriadas = listaDe(
        comoRegistro(criacao.corpo, 'criacao da cobranca da guarda'),
        'cobrancas',
        'criacao da cobranca da guarda',
      );
      expect(cobrancasCriadas.length).toBe(1);
      const cobrancaCriada = comoRegistro(cobrancasCriadas[0], 'cobranca da guarda criada');
      const cobrancaId = textoDe(cobrancaCriada, 'id', 'cobranca da guarda criada');
      expect(cobrancaCriada.estado).toBe('open');
      expect(cobrancaCriada.atleta_id).toBe(CONTAS.mascCompTelefone.id);

      const { pagina: paginaDono } = await abrirPaginaDe('mascCompTelefone');

      // Upload dos bytes sinteticos pelo dono, no campo "arquivo" de A12:
      // multipart real na sessao do navegador (cookie e origem do app), sem
      // cabecalho content-type manual para o navegador fechar o boundary.
      const envioAceito = await paginaDono.evaluate(
        async (pedido) => {
          const formulario = new FormData();
          formulario.append(
            'arquivo',
            new Blob([new Uint8Array(pedido.bytes)], { type: pedido.tipoConteudo }),
            pedido.nome,
          );
          const resposta = await fetch(`/api/atleta/cobrancas/${pedido.cobrancaId}/comprovante`, {
            method: 'POST',
            credentials: 'same-origin',
            body: formulario,
          });
          const lido: unknown = await resposta.json().catch(() => null);
          return { status: resposta.status, corpo: lido };
        },
        {
          cobrancaId,
          bytes: Array.from(COMPROVANTE_PNG.bytes),
          nome: COMPROVANTE_PNG.nome,
          tipoConteudo: COMPROVANTE_PNG.tipoConteudo,
        },
      );
      expect(envioAceito.status, descreverCorpo(envioAceito.corpo)).toBe(201);
      const envio = comoRegistro(envioAceito.corpo, 'envio aceito da guarda');
      const envioId = textoDe(envio, 'id', 'envio aceito da guarda');
      expect(envio.cobranca_id).toBe(cobrancaId);
      expect(envio.estado).toBe('receipt_under_review');

      // Revisao admin real (B06): confirma o envio e paga a cobranca,
      // gravando a auditoria que a guarda preserva apos remover o objeto.
      const decisaoResposta = await lerJson(
        paginaAdmin,
        'POST',
        `/api/admin/cobrancas/${cobrancaId}/comprovantes/${envioId}/confirmar`,
        {},
      );
      expect(decisaoResposta.status, descreverCorpo(decisaoResposta.corpo)).toBe(200);
      const decisao = comoRegistro(decisaoResposta.corpo, 'confirmacao da revisao da guarda');
      expect(decisao.id).toBe(envioId);
      expect(decisao.cobranca_id).toBe(cobrancaId);
      expect(decisao.estado).toBe('paid');
      expect(decisao.resultado).toBe('confirmed');
      expect(Date.parse(textoDe(decisao, 'revisado_em', 'confirmacao da revisao'))).toBeGreaterThan(0);

      const detalhe = async (): Promise<Record<string, unknown>> => {
        const { status, corpo } = await lerJson(paginaDono, 'GET', `/api/atleta/cobrancas/${cobrancaId}`);
        expect(status, descreverCorpo(corpo)).toBe(200);
        return comoRegistro(corpo, 'detalhe da cobranca paga');
      };
      const envioDoContrato = (registro: Record<string, unknown>): Record<string, unknown> => {
        const achado = listaDe(registro, 'comprovantes', 'detalhe da cobranca paga')
          .map((item) => comoRegistro(item, 'comprovante'))
          .find((item) => item.id === envioId);
        if (achado === undefined) {
          throw new Error(`CONTRATO13: envio ${envioId} sumiu do historico apos a guarda`);
        }
        return achado;
      };
      const lerBytesDoComprovante = async (): Promise<Buffer | null> => {
        const { status, corpo } = await lerJson(
          paginaDono,
          'GET',
          `/api/atleta/cobrancas/${cobrancaId}/comprovantes/${envioId}`,
        );
        if (status === 404) return null;
        expect(status, descreverCorpo(corpo)).toBe(200);
        const url = textoDe(comoRegistro(corpo, 'acesso ao comprovante'), 'url', 'acesso');
        const resposta = await fetch(url);
        expect(resposta.status).toBe(200);
        return Buffer.from(await resposta.arrayBuffer());
      };

      let atual = envioDoContrato(await detalhe());
      expect(atual.resultado).toBe('confirmed');
      const enviadoEm = textoDe(atual, 'enviado_em', 'envio do contrato');
      // Date preserva só milissegundos, mas o PostgreSQL guarda microssegundos.
      // O DTO está em UTC. Some dias inteiros e mantenha a fração original.
      const limite = somarMs(enviadoEm, 90 * DIA).slice(0, 19) + enviadoEm.slice(19);
      expect((await lerBytesDoComprovante())?.equals(COMPROVANTE_PNG.bytes)).toBe(true);

      // Um segundo antes dos 90 dias: a passagem nao remove este envio e os
      // bytes seguem intactos (limite inclusivo ainda nao alcancado).
      await fixarRelogio(somarMs(limite, -SEGUNDO));
      await executarCiclo();
      expect((await lerBytesDoComprovante())?.equals(COMPROVANTE_PNG.bytes)).toBe(true);

      // Exatamente aos 90 dias: sai do bucket; historico bancario, resultado
      // e cobranca paga permanecem na releitura.
      await fixarRelogio(limite);
      const ciclo = await executarCiclo();
      expect(ciclo.comprovantesRemovidos).toBeGreaterThanOrEqual(1);
      expect(await lerBytesDoComprovante()).toBeNull();

      atual = envioDoContrato(await detalhe());
      expect(atual.resultado).toBe('confirmed');
      expect(atual.enviado_em).toBe(enviadoEm);
      expect((await detalhe()).status).toBe('paid');

      const repeticao = await executarCiclo();
      expect(repeticao.comprovantesRemovidos).toBe(0);
      expect(await lerBytesDoComprovante()).toBeNull();
    });

    test('recuperacao assistida: limite de 30 minutos exclusivo e recusa sem consumir', async ({
      paginaAdmin,
      paginaVisitante,
    }) => {
      const atletaId = CONTAS.mascCompPendente.id;
      const senhaNova = 'Contrato13!X1';
      const emissao = '2027-03-10T12:00:00-03:00';

      const emitir = async (): Promise<{ token: string; expiraEm: string }> => {
        const { status, corpo } = await lerJson(
          paginaAdmin,
          'POST',
          `/api/admin/cadastros/${atletaId}/recuperacao`,
          {},
        );
        expect(status, descreverCorpo(corpo)).toBe(201);
        const registro = comoRegistro(corpo, 'emissao de recuperacao');
        const url = textoDe(registro, 'url', 'emissao de recuperacao');
        const fragmento = url.split('#')[1] ?? '';
        const token = new URLSearchParams(fragmento).get('acesso');
        if (token === null || token === '') {
          throw new Error('CONTRATO13: a URL de recuperacao nao trouxe o segredo no fragmento');
        }
        return { token, expiraEm: textoDe(registro, 'expires_at', 'emissao de recuperacao') };
      };
      const consumir = async (token: string, senha: string): Promise<Leitura> =>
        paginaVisitante.evaluate(
          async (pedido) => {
            const resposta = await fetch('/api/auth/recuperacao', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(pedido),
            });
            const lido: unknown = await resposta.json().catch(() => null);
            return { status: resposta.status, corpo: lido };
          },
          { token, password: senha },
        );
      const tentarLogin = async (senha: string): Promise<Leitura> =>
        paginaVisitante.evaluate(
          async (pedido) => {
            const resposta = await fetch('/api/auth/login', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(pedido),
            });
            const lido: unknown = await resposta.json().catch(() => null);
            return { status: resposta.status, corpo: lido };
          },
          { identifier: CONTAS.mascCompPendente.identificador, password: senha },
        );

      try {
        await fixarRelogio(emissao);
        const primeiro = await emitir();
        expect(Date.parse(primeiro.expiraEm)).toBe(Date.parse(emissao) + 30 * MINUTO);

        // NO LIMITE EXATO e um segundo DEPOIS: recusada com 410, sem
        // consumir o acesso (a senha antiga segue entrando).
        await fixarRelogio(primeiro.expiraEm);
        let tentativa = await consumir(primeiro.token, senhaNova);
        expect(tentativa.status, descreverCorpo(tentativa.corpo)).toBe(410);
        expect(codigoDoErro(tentativa.corpo)).toBe('recovery_invalid');
        expect((await tentarLogin(SENHA_ATLETA_E2E)).status).toBe(200);

        await fixarRelogio(somarMs(primeiro.expiraEm, SEGUNDO));
        tentativa = await consumir(primeiro.token, senhaNova);
        expect(tentativa.status, descreverCorpo(tentativa.corpo)).toBe(410);
        expect(codigoDoErro(tentativa.corpo)).toBe('recovery_invalid');

        // UM SEGUNDO ANTES do limite: o MESMO acesso troca — prova de que as
        // recusas acima nao deixaram efeito persistido algum.
        await fixarRelogio(somarMs(primeiro.expiraEm, -SEGUNDO));
        tentativa = await consumir(primeiro.token, senhaNova);
        expect(tentativa.status, descreverCorpo(tentativa.corpo)).toBe(200);
        expect((await tentarLogin(senhaNova)).status).toBe(200);
        expect((await tentarLogin(SENHA_ATLETA_E2E)).status).toBe(401);

        // Segundo ciclo sobre o acesso seguinte, para restaurar a senha da
        // massa e fixar a fronteira de novo: no limite exato recusa; um
        // segundo antes troca de volta a senha original.
        const segundo = await emitir();
        await fixarRelogio(segundo.expiraEm);
        tentativa = await consumir(segundo.token, SENHA_ATLETA_E2E);
        expect(tentativa.status, descreverCorpo(tentativa.corpo)).toBe(410);
        await fixarRelogio(somarMs(segundo.expiraEm, -SEGUNDO));
        tentativa = await consumir(segundo.token, SENHA_ATLETA_E2E);
        expect(tentativa.status, descreverCorpo(tentativa.corpo)).toBe(200);
        expect((await tentarLogin(SENHA_ATLETA_E2E)).status).toBe(200);
      } finally {
        await restaurarRelogioReal().catch(() => undefined);
      }
    });
  });
}
