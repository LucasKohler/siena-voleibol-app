// Pares visuais do lote 6.1 (Agenda): A09, A10 e B08.
//
// Cada caso nasce neste arquivo, como manda docs/testes-e2e.md, e leva o seu
// próprio roteiro para `executarCasoVisual`. A09, A10 e B08 leem as APIs reais
// da stack descartável: A09 cria uma etapa e um evento descartáveis em fem_comp
// no mês seguinte e os cancela no finally; A10 ajusta temporariamente o
// nascimento de contas da seed para provar o aniversariante de hoje, a lista
// do mês e a seção do mês seguinte sem fixture sintético, restaurando tudo no
// finally; B08 carrega painel, eventos e sino reais, abre o formulário em
// página inteira e preenche data/hora no formato BR.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';

import {
  cancelarEventoDoAdmin,
  criarEventoDoAdmin,
  dataDoMes,
  lerAniversarios,
  lerEventosDoAdmin,
  lerItensDoMes,
  lerPerfilDoAtleta,
  mesCorrenteNoNavegador,
  mesSeguinte,
  nomeDoMes,
  rotuloDoMes,
  type AniversariosApi,
} from './fixtures/agenda';
import { lerPainelApi } from './fixtures/cadastros';
import { CONTAS } from './fixtures/dados';
import {
  cancelarEtapa,
  corpoDeEtapa,
  criarEtapa,
  detalharEtapaDoAdmin,
} from './fixtures/ligas';
import {
  lerCaixaDeNotificacoes,
  marcarAvisosComMarcadorComoLidos,
} from './fixtures/notificacoes';
import { abrirSessao } from './fixtures/papeis';
import {
  entrarComConta,
  esperarEstavel,
  lerRevisaoGit,
  sha256,
} from './visual/capturar';
import {
  ALTURA_VISUAL,
  DIR_BASELINES,
  INSTANTE_VISUAL_FIXO,
  LARGURA_VISUAL,
  RAIZ_REPO,
  type CasoVisual,
  type MascaraRetangulo,
} from './visual/casos';
import { executarCasoVisual } from './visual/executar';
import { restaurarAcumulando } from './visual/restauracao';

const CASO_A09: CasoVisual = {
  id: 'a09-agenda-competicoes',
  tela: 'A09',
  estado:
    'agenda do mês seguinte com etapa da liga aberta (selo de convocação), amistoso, calendário iniciando no domingo e abas Competições/Aniversários',
  exportacao: 'screens/a09-agenda-competicoes/AgendaCompeticoes.html',
  rotaApp: '/agenda',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_A10: CasoVisual = {
  id: 'a10-agenda-aniversarios',
  tela: 'A10',
  estado:
    'aniversariante de hoje com cartão dourado, lista do mês e seção do mês seguinte, sem idade nem ano de nascimento',
  exportacao: 'screens/a10-agenda-aniversarios/AgendaAniversarios.html',
  rotaApp: '/agenda/aniversarios',
  mascarasPlanejadas: [
    'nome do mês corrente no título (volátil pelo relógio real da API)',
    'dia e nome do mês no cartão de hoje (voláteis pelo relógio real da API)',
    'dia e nome do mês na lista de aniversariantes (voláteis pelo relógio real da API)',
    'nome do mês seguinte no título (volátil pelo relógio real da API)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CASO_B08: CasoVisual = {
  id: 'b08-admin-evento',
  tela: 'B08',
  estado:
    'formulário de novo evento em página inteira dedicada, tipo Jogo, data/hora BR e audiência geral explícita',
  exportacao: 'screens/b08-admin-evento/AdminEvento.html',
  rotaApp: '/admin/agenda/novo-evento',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

const CATEGORIA_A09 = 'fem_comp';
const TITULO_ETAPA_A09 = 'Etapa 3 · Fase classificatória';
const LOCAL_ETAPA_A09 = 'Ginásio La Salle · Canoas';
const TITULO_EVENTO_A09 = 'Siena x Grêmio Náutico União';
const LOCAL_EVENTO_A09 = 'Em casa';
const CONTAS_AVISOS_A09 = ['femCompTitular', 'femCompSegunda'] as const;

interface DadosA09 {
  mes: string;
  instante: string;
  inicioEtapa: string;
  prazoEtapa: string;
  previsaoEtapa: string;
  inicioEvento: string;
  dataEvento: string;
}

async function cancelarEtapaA09(pagina: Page, etapaId: string): Promise<void> {
  let atual = await detalharEtapaDoAdmin(pagina, etapaId);
  if (atual.estado === 'cancelled') {
    return;
  }
  let cancelamento = await cancelarEtapa(pagina, etapaId, atual.revisao);
  if (cancelamento.status === 409) {
    atual = await detalharEtapaDoAdmin(pagina, etapaId);
    if (atual.estado === 'cancelled') {
      return;
    }
    cancelamento = await cancelarEtapa(pagina, etapaId, atual.revisao);
  }
  expect(cancelamento.status, JSON.stringify(cancelamento.corpo)).toBe(200);
}

async function prepararItensDescartaveisA09(browser: Browser): Promise<{
  dados: DadosA09;
  liberar: () => Promise<void>;
}> {
  const admin = await abrirSessao(browser, 'adminPrincipal');
  let etapaId: string | null = null;
  let eventoId: string | null = null;
  let eventoRevisao = 1;

  async function liberar(): Promise<void> {
    try {
      if (eventoId !== null) {
        const cancelamento = await cancelarEventoDoAdmin(
          admin.pagina,
          eventoId,
          eventoRevisao,
        );
        expect(cancelamento.status, JSON.stringify(cancelamento.corpo)).toBe(200);
      }
      if (etapaId !== null) {
        await cancelarEtapaA09(admin.pagina, etapaId);
      }
      if (etapaId !== null || eventoId !== null) {
        for (const chave of CONTAS_AVISOS_A09) {
          const atleta = await abrirSessao(browser, chave);
          try {
            if (etapaId !== null) {
              await marcarAvisosComMarcadorComoLidos(atleta.pagina, etapaId);
            }
            if (eventoId !== null) {
              await marcarAvisosComMarcadorComoLidos(atleta.pagina, TITULO_EVENTO_A09);
            }
          } finally {
            await atleta.contexto.close();
          }
        }
      }
    } finally {
      await admin.contexto.close();
    }
  }

  try {
    const mesAtual = await mesCorrenteNoNavegador(admin.pagina);
    const mes = mesSeguinte(mesAtual);
    const dataEtapa = dataDoMes(mes, 22);
    const dataEvento = dataDoMes(mes, 27);
    const dados: DadosA09 = {
      mes,
      instante: `${dataDoMes(mes, 6)}T12:00:00-03:00`,
      inicioEtapa: `${dataEtapa}T11:00:00.000Z`,
      prazoEtapa: `${dataDoMes(mes, 20)}T11:00:00.000Z`,
      previsaoEtapa: `${dataDoMes(mes, 21)}T11:00:00.000Z`,
      inicioEvento: `${dataEvento}T13:00:00.000Z`,
      dataEvento,
    };

    const etapa = await criarEtapa(
      admin.pagina,
      corpoDeEtapa(CATEGORIA_A09, TITULO_ETAPA_A09, {
        liga: 'Liga Gaúcha 2026',
        local: LOCAL_ETAPA_A09,
        inicio: dados.inicioEtapa,
        prazo: dados.prazoEtapa,
        previsao: dados.previsaoEtapa,
      }),
    );
    etapaId = etapa.id;
    expect(etapa.titulo).toBe(TITULO_ETAPA_A09);
    expect(etapa.local).toBe(LOCAL_ETAPA_A09);
    expect(Date.parse(etapa.inicio)).toBe(Date.parse(dados.inicioEtapa));

    const criacao = await criarEventoDoAdmin(
      admin.pagina,
      `visual-a09-${Date.now()}`,
      {
        category_id: CATEGORIA_A09,
        tipo: 'friendly',
        titulo: TITULO_EVENTO_A09,
        data: dados.dataEvento,
        hora: '10:00',
        local: LOCAL_EVENTO_A09,
      },
    );
    expect(criacao.status, JSON.stringify(criacao.corpo)).toBe(201);
    const eventos = criacao.corpo.eventos ?? [];
    expect(eventos, JSON.stringify(criacao.corpo)).toHaveLength(1);
    eventoId = eventos[0].id;
    eventoRevisao = eventos[0].revisao;
    expect(eventos[0].titulo).toBe(TITULO_EVENTO_A09);
    expect(Date.parse(eventos[0].inicio)).toBe(Date.parse(dados.inicioEvento));
    expect(eventos[0].cancelado_em).toBeNull();

    return { dados, liberar };
  } catch (erro) {
    await liberar().catch(() => undefined);
    throw erro;
  }
}

async function abrirAgenda(
  pagina: Page,
  caso: CasoVisual,
  dadosA09: DadosA09,
): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'femCompTitular');
  await pagina.clock.install({ time: new Date(dadosA09.instante) });
  await pagina.goto(caso.rotaApp);
  const dados = await lerItensDoMes(pagina, dadosA09.mes);
  expect(dados.mes).toBe(dadosA09.mes);
  expect(dados.itens).toHaveLength(2);

  const [itemLiga, itemEvento] = dados.itens;
  expect(itemLiga.origem).toBe('liga');
  expect(itemLiga.tipo).toBe('competicao');
  expect(itemLiga.titulo).toBe(TITULO_ETAPA_A09);
  expect(itemLiga.local).toBe(LOCAL_ETAPA_A09);
  expect(Date.parse(itemLiga.inicio)).toBe(Date.parse(dadosA09.inicioEtapa));
  expect(itemLiga.destino).toBe(`/convocacoes?etapa=${itemLiga.id}`);
  expect(itemLiga.convocacao_aberta).toBe(true);

  expect(itemEvento.origem).toBe('evento');
  expect(itemEvento.tipo).toBe('friendly');
  expect(itemEvento.titulo).toBe(TITULO_EVENTO_A09);
  expect(itemEvento.local).toBe(LOCAL_EVENTO_A09);
  expect(Date.parse(itemEvento.inicio)).toBe(Date.parse(dadosA09.inicioEvento));
  expect(itemEvento.destino).toBe(`/agenda?evento=${itemEvento.id}`);
  expect(itemEvento.convocacao_aberta ?? false).toBe(false);

  await expect(
    pagina.getByRole('heading', { name: rotuloDoMes(dadosA09.mes) }),
  ).toBeVisible();
  const abas = pagina.getByRole('navigation', { name: 'Seções da agenda' });
  await expect(abas.getByRole('link', { name: 'Competições' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(abas.getByRole('link', { name: 'Aniversários' })).toHaveAttribute(
    'href',
    '/agenda/aniversarios',
  );
  const calendario = pagina.getByRole('region', { name: 'Calendário do mês' });
  await expect(calendario).toBeVisible();
  await expect(
    calendario.locator('div[aria-hidden="true"]').first().locator('span'),
  ).toHaveText(['D', 'S', 'T', 'Q', 'Q', 'S', 'S']);

  const linkDaEtapa = pagina.getByRole('link', {
    name: new RegExp(TITULO_ETAPA_A09),
  });
  const linkDoEvento = pagina.getByRole('link', {
    name: new RegExp(TITULO_EVENTO_A09),
  });
  await expect(linkDaEtapa).toBeVisible();
  await expect(linkDoEvento).toBeVisible();
  await expect(linkDaEtapa).toHaveAttribute('href', itemLiga.destino);
  await expect(linkDoEvento).toHaveAttribute('href', itemEvento.destino);
  await expect(
    linkDaEtapa.getByText('Convocação aberta', { exact: true }),
  ).toBeVisible();
  await expect(
    linkDoEvento.getByText('Convocação aberta', { exact: true }),
  ).toHaveCount(0);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

interface ContaAniversarioA10 {
  chave: string;
  nascimento: string;
}

const PROJETO_COMPOSE_DESCARTÁVEL = /^siena-e2e-\d+-[0-9a-f]{8}$/;

function executarSqlNoPostgresDescartavel(sql: string): string {
  const bruto = process.env.DATABASE_URL;
  if (!bruto) {
    throw new Error('preparo A10: DATABASE_URL ausente; rode pelo scripts/testar-e2e.ps1');
  }
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    throw new Error('preparo A10: DATABASE_URL inválida');
  }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) || !url.port) {
    throw new Error('preparo A10: DATABASE_URL precisa apontar para o PostgreSQL descartável de loopback');
  }
  const usuario = decodeURIComponent(url.username);
  const banco = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/^[A-Za-z0-9_]+$/.test(usuario) || !/^[A-Za-z0-9_]+$/.test(banco)) {
    throw new Error('preparo A10: usuário ou banco inesperado em DATABASE_URL');
  }
  const publicacaoEsperada = `127.0.0.1:${url.port}->5432/tcp`;
  const listagem = spawnSync(
    'docker',
    [
      'ps',
      '--filter',
      'label=com.docker.compose.service=postgres',
      '--filter',
      'label=com.docker.compose.project',
      '--format',
      '{{.ID}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}\t{{.Ports}}',
    ],
    { encoding: 'utf8', timeout: 30_000, windowsHide: true },
  );
  if (listagem.error || listagem.status !== 0) {
    throw new Error(
      `preparo A10: falha ao inspecionar contêineres (${listagem.error?.message ?? listagem.stderr})`,
    );
  }
  const candidatos: string[] = [];
  for (const linha of listagem.stdout.split(/\r?\n/)) {
    if (linha.trim() === '') continue;
    const campos = linha.split('\t').map((campo) => campo.trim());
    if (campos.length !== 4) {
      throw new Error('preparo A10: saída inesperada ao inspecionar contêineres do Docker');
    }
    const [id, projeto, servico, portas] = campos;
    if (servico !== 'postgres' || !PROJETO_COMPOSE_DESCARTÁVEL.test(projeto)) continue;
    if (!portas.split(',').map((item) => item.trim()).includes(publicacaoEsperada)) continue;
    if (!/^[0-9a-f]+$/i.test(id)) {
      throw new Error('preparo A10: contêiner PostgreSQL descartável com ID inválido');
    }
    candidatos.push(id);
  }
  if (candidatos.length !== 1) {
    throw new Error(
      `preparo A10: esperado um PostgreSQL descartável em ${publicacaoEsperada}, achados ${candidatos.length}`,
    );
  }
  const resultado = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      candidatos[0],
      'psql',
      '-X',
      '-q',
      '-At',
      '-U',
      usuario,
      '-d',
      banco,
      '--no-password',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { encoding: 'utf8', input: sql, timeout: 30_000, windowsHide: true },
  );
  if (resultado.error || resultado.status !== 0) {
    const detalhe = (resultado.stderr || resultado.stdout || resultado.error?.message || '').trim();
    throw new Error(`preparo A10: psql falhou (${String(resultado.status)}): ${detalhe}`);
  }
  return resultado.stdout ?? '';
}

function atualizarNascimentoNoBanco(chave: string, nascimento: string): void {
  const conta = CONTAS[chave];
  if (!conta || !/^[0-9a-f-]{36}$/i.test(conta.id)) {
    throw new Error(`preparo A10: conta de seed inválida para atualizar nascimento: ${chave}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nascimento)) {
    throw new Error(`preparo A10: nascimento inválido para ${chave}: ${nascimento}`);
  }
  const atualizada = executarSqlNoPostgresDescartavel(
    `UPDATE athlete_profiles SET birth_date = '${nascimento}'::date WHERE user_id = '${conta.id}'::uuid RETURNING user_id::text;`,
  ).trim();
  if (atualizada !== conta.id) {
    throw new Error(
      `preparo A10: esperado atualizar 1 ficha de ${chave}, psql devolveu "${atualizada}"`,
    );
  }
}

async function prepararAniversariosA10(browser: Browser): Promise<{
  liberar: () => Promise<void>;
}> {
  const referencia = await abrirSessao(browser, 'mascCompTitular');
  let base: AniversariosApi;
  try {
    base = await lerAniversarios(referencia.pagina);
  } finally {
    await referencia.contexto.close();
  }
  const mes = base.mes;
  const hoje = base.hoje;
  const proximo = mes === 12 ? 1 : mes + 1;
  const diaDaLista = hoje === 15 ? 16 : 15;
  const mesSeguro = ((mes + 5) % 12) + 1;
  const dois = (valor: number): string => String(valor).padStart(2, '0');
  const nascimentosDesejados = new Map<string, string>([
    ['femCompSegunda', `2000-${dois(mes)}-${dois(hoje)}`],
    ['mascCompSegundo', `2001-${dois(proximo)}-15`],
    ['mascBaseSegundo', `2002-${dois(mes)}-${dois(diaDaLista)}`],
  ]);
  const contasDeAtletaAtivas = Object.values(CONTAS)
    .filter((conta) => conta.papel === 'athlete' && conta.status === 'active')
    .map((conta) => conta.chave)
    .sort();
  const originais: ContaAniversarioA10[] = [];

  async function restaurar(): Promise<void> {
    await restaurarAcumulando(originais, (original) => original.chave, async (original) => {
      atualizarNascimentoNoBanco(original.chave, original.nascimento);
    });
  }

  try {
    for (const chave of contasDeAtletaAtivas) {
      const sessao = await abrirSessao(browser, chave);
      try {
        const perfil = await lerPerfilDoAtleta(sessao.pagina);
        const original = perfil.athlete.birth_date;
        let nascimento = nascimentosDesejados.get(chave);
        if (nascimento === undefined) {
          const mesOriginal = Number(original.slice(5, 7));
          if (mesOriginal === mes || mesOriginal === proximo) {
            nascimento = `${original.slice(0, 4)}-${dois(mesSeguro)}-10`;
          }
        }
        if (nascimento === undefined) {
          continue;
        }
        originais.push({ chave, nascimento: original });
        atualizarNascimentoNoBanco(chave, nascimento);
      } finally {
        await sessao.contexto.close();
      }
    }
  } catch (erro) {
    let errosRestauracao: unknown[] = [];
    try {
      await restaurar();
    } catch (erroRestauracao) {
      errosRestauracao =
        erroRestauracao instanceof AggregateError
          ? erroRestauracao.errors
          : [erroRestauracao];
    }
    if (errosRestauracao.length > 0) {
      throw new AggregateError(
        [erro, ...errosRestauracao],
        'falha ao preparar os aniversários de A10 e restaurar os nascimentos',
      );
    }
    throw erro;
  }

  return { liberar: restaurar };
}

function recortarMascara(
  caixa: { x: number; y: number; width: number; height: number },
  rotulo: string,
): MascaraRetangulo | null {
  if (
    caixa.width <= 0 ||
    caixa.height <= 0 ||
    caixa.x >= LARGURA_VISUAL ||
    caixa.y >= ALTURA_VISUAL ||
    caixa.x + caixa.width <= 0 ||
    caixa.y + caixa.height <= 0
  ) {
    return null;
  }
  const x = Math.max(0, Math.floor(caixa.x - 4));
  const y = Math.max(0, Math.floor(caixa.y - 4));
  const direita = Math.min(LARGURA_VISUAL, Math.ceil(caixa.x + caixa.width + 4));
  const baixo = Math.min(ALTURA_VISUAL, Math.ceil(caixa.y + caixa.height + 4));
  const width = Math.max(0, direita - x);
  const height = Math.max(0, baixo - y);
  return width > 0 && height > 0 ? { rotulo, x, y, width, height } : null;
}

/** Mede só o trecho do nome do mês no título, estendido até a borda do bloco. */
async function medirTituloDoMes(
  alvo: Locator,
  nomeMes: string,
  rotulo: string,
): Promise<MascaraRetangulo[]> {
  if ((await alvo.count()) === 0) {
    return [];
  }
  const caixa = await alvo
    .first()
    .evaluate((el, nome) => {
      const container = el.getBoundingClientRect();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let atual = walker.nextNode();
      while (atual !== null) {
        const texto = atual.textContent ?? '';
        const indice = texto.indexOf(nome);
        if (indice >= 0) {
          const intervalo = document.createRange();
          intervalo.setStart(atual, indice);
          intervalo.setEnd(atual, texto.length);
          const retangulo = intervalo.getBoundingClientRect();
          return {
            x: retangulo.left,
            y: retangulo.top,
            width: Math.max(retangulo.width, container.right - retangulo.left),
            height: retangulo.height,
          };
        }
        atual = walker.nextNode();
      }
      return {
        x: container.x,
        y: container.y,
        width: container.width,
        height: container.height,
      };
    }, nomeMes)
    .catch(() => null);
  if (caixa === null) {
    return [];
  }
  const mascara = recortarMascara(caixa, rotulo);
  return mascara === null ? [] : [mascara];
}

/** Mede cada data volátil estendendo a máscara até a borda direita do contêiner. */
async function medirDatasVolateis(
  alvos: Locator,
  rotulo: string,
): Promise<MascaraRetangulo[]> {
  const total = await alvos.count();
  const mascaras: MascaraRetangulo[] = [];
  for (let indice = 0; indice < total; indice += 1) {
    const alvo = alvos.nth(indice);
    const caixa = await alvo.boundingBox().catch(() => null);
    if (caixa === null) {
      continue;
    }
    const pai = await alvo.locator('xpath=..').boundingBox().catch(() => null);
    const direita =
      pai === null
        ? caixa.x + caixa.width
        : Math.max(caixa.x + caixa.width, pai.x + pai.width);
    const mascara = recortarMascara(
      { x: caixa.x, y: caixa.y, width: direita - caixa.x, height: caixa.height },
      rotulo,
    );
    if (mascara !== null) {
      mascaras.push(mascara);
    }
  }
  return mascaras;
}

async function abrirAniversarios(
  pagina: Page,
  caso: CasoVisual,
): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'mascCompTitular');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });
  await pagina.goto(caso.rotaApp);
  const aniversarios = await lerAniversarios(pagina);
  const proximo = aniversarios.mes === 12 ? 1 : aniversarios.mes + 1;
  const deHoje = aniversarios.aniversariantes.filter(
    (item) => item.dia === aniversarios.hoje && item.mes === aniversarios.mes,
  );
  const doMes = aniversarios.aniversariantes.filter(
    (item) => !(item.dia === aniversarios.hoje && item.mes === aniversarios.mes),
  );
  const seguinte = aniversarios.mes_seguinte ?? [];
  expect(aniversarios.aniversariantes, 'massa de A10 deve ficar sem contas colidentes no mês').toHaveLength(2);
  expect(deHoje, 'só Beatriz deve ser a aniversariante de hoje').toHaveLength(1);
  expect(doMes, 'só Base Segundo Masc deve ficar na lista do mês').toHaveLength(1);
  expect(seguinte, 'só Rafael deve ficar no mês seguinte').toHaveLength(1);
  expect(
    deHoje.some(
      (item) =>
        item.nome === 'Beatriz Lima Duarte' &&
        item.dia === aniversarios.hoje &&
        item.mes === aniversarios.mes,
    ),
  ).toBe(true);
  expect(
    doMes.some(
      (item) =>
        item.nome === 'Base Segundo Masc' && item.mes === aniversarios.mes,
    ),
  ).toBe(true);
  expect(
    seguinte.some(
      (item) => item.nome === 'Rafael Souza Lima' && item.mes === proximo,
    ),
  ).toBe(true);

  await expect(
    pagina.getByRole('heading', {
      name: `Aniversariantes de ${nomeDoMes(aniversarios.mes)}`,
    }),
  ).toBeVisible();
  const destaque = pagina.getByRole('region', { name: 'Aniversariantes de hoje' });
  await expect(destaque).toBeVisible();
  await expect(destaque).toHaveClass(/bg-ouro-suave/);
  await expect(destaque).toContainText('Beatriz Lima Duarte');
  await expect(destaque).toContainText(
    `${aniversarios.hoje} de ${nomeDoMes(aniversarios.mes)}`,
  );
  await expect(destaque).toContainText('Feminino Competição · Líbero');
  await expect(destaque).toContainText('Hoje');

  const diaDaLista = aniversarios.hoje === 15 ? 16 : 15;
  const lista = pagina.getByRole('list', {
    name: 'Aniversariantes do mês',
    exact: true,
  });
  await expect(lista.getByRole('listitem')).toHaveCount(doMes.length);
  await expect(
    lista.getByRole('listitem').filter({ hasText: 'Base Segundo Masc' }),
  ).toContainText(`${diaDaLista} de ${nomeDoMes(aniversarios.mes)}`);
  await expect(
    lista.getByRole('listitem').filter({ hasText: 'Base Segundo Masc' }),
  ).toContainText('Masculino Base · Central');
  await expect(lista.getByText('Hoje', { exact: true })).toHaveCount(0);

  const secao = pagina.getByRole('region', {
    name: 'Aniversariantes do mês seguinte',
  });
  await expect(secao).toBeVisible();
  await expect(
    pagina.getByRole('heading', { name: `Aniversariantes de ${nomeDoMes(proximo)}` }),
  ).toBeVisible();
  await expect(secao).toContainText('Mês seguinte');
  await expect(secao).toContainText('Rafael Souza Lima');
  await expect(secao).toContainText(`15 de ${nomeDoMes(proximo)}`);
  await expect(secao).toContainText('Masculino Competição · Levantador');
  await expect(pagina.locator('main')).not.toContainText(/\b(19|20)\d{2}\b/);
  await expect(pagina.locator('main')).not.toContainText(/\b\d{1,3} anos\b/);
  await esperarEstavel(pagina);
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);

  const datasDeHoje = destaque
    .locator('span')
    .filter({ hasText: /^\d{1,2} de \p{L}+$/u });
  await expect(datasDeHoje).toHaveCount(deHoje.length);
  const datasDasListas = pagina
    .locator('main ul li span')
    .filter({ hasText: /^\d{1,2} de \p{L}+$/u });
  await expect(datasDasListas).toHaveCount(doMes.length + seguinte.length);

  const mascaras: MascaraRetangulo[] = [];
  mascaras.push(
    ...(await medirTituloDoMes(
      pagina.locator('main h2').filter({ hasText: /^Aniversariantes de / }),
      nomeDoMes(aniversarios.mes),
      'nome do mês corrente no título (volátil pelo relógio real da API)',
    )),
    ...(await medirDatasVolateis(
      datasDeHoje,
      'dia e nome do mês no cartão de hoje (voláteis pelo relógio real da API)',
    )),
    ...(await medirDatasVolateis(
      datasDasListas,
      'dia e nome do mês na lista de aniversariantes (voláteis pelo relógio real da API)',
    )),
    ...(await medirTituloDoMes(
      pagina.locator('main h3').filter({ hasText: /^Aniversariantes de / }),
      nomeDoMes(proximo),
      'nome do mês seguinte no título (volátil pelo relógio real da API)',
    )),
  );
  return mascaras;
}

async function verificarTecladoB08(browser: Browser): Promise<void> {
  const sessao = await abrirSessao(browser, 'adminPrincipal');
  try {
    const pagina = sessao.pagina;
    await pagina.goto('/admin/agenda?category_id=masc_comp');
    const abrir = pagina.getByRole('link', { name: 'Novo evento' });
    await expect(abrir).toBeVisible();
    await expect(abrir).toBeEnabled();
    await abrir.focus();
    await pagina.keyboard.press('Enter');
    await pagina.waitForURL((url) => url.pathname === '/admin/agenda/novo-evento');
    await expect(pagina.getByRole('form', { name: 'Novo evento' })).toBeVisible();
    const voltar = pagina.getByRole('link', { name: 'Voltar para a agenda' });
    await expect(voltar).toBeVisible();
    await pagina.keyboard.press('Tab');
    await expect(voltar).toBeFocused();
    await pagina.keyboard.press('Enter');
    await pagina.waitForURL((url) => url.pathname === '/admin/agenda');
    await expect(pagina.getByRole('link', { name: 'Novo evento' })).toBeVisible();
  } finally {
    await sessao.contexto.close();
  }
}

async function abrirFormularioDeEvento(pagina: Page): Promise<MascaraRetangulo[]> {
  await entrarComConta(pagina, 'adminPrincipal');
  await pagina.clock.install({ time: new Date(INSTANTE_VISUAL_FIXO) });

  await pagina.goto('/admin/agenda?category_id=masc_comp');
  const painel = await lerPainelApi(pagina);
  expect(Array.isArray(painel)).toBe(true);
  expect(painel.slice(0, 4).map((categoria) => categoria.id)).toEqual([
    'masc_comp',
    'masc_base',
    'fem_comp',
    'fem_base',
  ]);
  const listaDeEventos = await lerEventosDoAdmin(pagina, 'masc_comp');
  expect(Array.isArray(listaDeEventos)).toBe(true);
  expect(listaDeEventos.some((evento) => evento.titulo === 'Jogo E2E Masc Comp')).toBe(
    true,
  );
  const sino = await lerCaixaDeNotificacoes(pagina);
  expect(typeof sino.unread_count).toBe('number');

  await pagina.getByRole('link', { name: 'Novo evento' }).click();
  await pagina.waitForURL((url) => url.pathname === '/admin/agenda/novo-evento');
  const formulario = pagina.getByRole('form', { name: 'Novo evento' });
  await expect(formulario).toBeVisible();
  await expect(pagina.getByRole('dialog')).toHaveCount(0);
  const botaoJogo = formulario.getByRole('button', { name: 'Jogo', exact: true });
  await botaoJogo.click();
  await expect(botaoJogo).toHaveAttribute('aria-pressed', 'true');
  await formulario.getByLabel('Título').fill('Liga Gaúcha · Etapa 3');
  await formulario.getByLabel('Data', { exact: true }).fill('22/11/2026');
  await formulario.getByLabel('Horário').fill('08h00');
  await formulario.getByLabel('Local').fill('Ginásio La Salle · Canoas');
  const audiencia = formulario.getByLabel('Mostrar para');
  await expect(audiencia).toHaveValue('masc_comp');
  await expect(audiencia.locator('option')).toHaveText([
    'Masculino Competição',
    'Todas as categorias',
  ]);
  await audiencia.selectOption('all');
  await expect(audiencia).toHaveValue('all');
  await expect(formulario.getByLabel('Título')).toHaveValue('Liga Gaúcha · Etapa 3');
  await expect(formulario.getByLabel('Data', { exact: true })).toHaveValue(
    '22/11/2026',
  );
  await expect(formulario.getByLabel('Horário')).toHaveValue('08h00');
  await expect(formulario.getByLabel('Local')).toHaveValue('Ginásio La Salle · Canoas');
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await pagina.clock.runFor(300);
  return [];
}

function divergenciasRevisadas(id: string): Array<{ tipo: string; descricao: string }> {
  if (id === CASO_A09.id) {
    return [
      {
        tipo: 'dados-reais',
        descricao:
          'A captura usa o mês seguinte ao da execução, com etapa da liga e evento criados e cancelados pelas APIs reais e sem respostas sintéticas; a referência Stitch ilustra novembro de 2026, com outros textos e datas.',
      },
      {
        tipo: 'estado',
        descricao:
          'O app pós-Stitch mostra a aba Competições ativa, campo de busca, calendário iniciando no domingo, selo Convocação aberta na etapa da liga, cartão do evento e barra inferior; a referência mostra o mesmo recorte sem o campo de busca e com outra composição de cartões.',
      },
      {
        tipo: 'regra-vigente',
        descricao:
          'A agenda do app preserva o recorte da categoria aprovada e as três origens reais (evento, treino e liga), com o selo de convocação vindo da API; os destinos e a barra inferior são os do app.',
      },
    ];
  }
  if (id === CASO_A10.id) {
    return [
      {
        tipo: 'dados-reais',
        descricao:
          'A captura usa as APIs reais com aniversariantes preparados e restaurados pelo teste para o dia atual e o mês seguinte, sem respostas sintéticas; a referência Stitch ilustra novembro com nomes e datas fictícios.',
      },
      {
        tipo: 'estado',
        descricao:
          'O app pós-Stitch mostra o cartão dourado com iniciais e selo Hoje para o único aniversariante do dia, a lista do mês com categoria e posição e a seção do mês seguinte com um aniversariante cada, com barra inferior; a referência ilustra um único aniversariante do dia e idade em cada linha.',
      },
      {
        tipo: 'regra-vigente',
        descricao:
          'A privacidade da agenda mantém a ausência de idade e ano de nascimento; cartão dourado, categoria/posição e seção do mês seguinte vêm da API real, enquanto o Stitch ainda ilustra idade.',
      },
    ];
  }
  return [
    {
      tipo: 'dados-reais',
      descricao:
        'A captura preenche o formulário com categorias e eventos lidos das APIs reais da stack descartável, sem respostas sintéticas; a referência Stitch usa textos e seleção ilustrativos.',
    },
    {
      tipo: 'estado',
      descricao:
        'O app pós-Stitch apresenta o formulário em página inteira dedicada, com link Voltar para a agenda, tipos Jogo/Amistoso/Seletiva/Confraternização, descrição opcional, select explícito Mostrar para e barra inferior; a referência mostra um bottom sheet com Competição/Amistoso/Treino extra/Social e sem descrição.',
    },
    {
      tipo: 'regra-vigente',
      descricao:
        'O app preserva os quatro tipos vigentes da API, a audiência explícita e os campos de data/hora brasileiros (dd/mm/aaaa e HHhMM); a referência usa rótulos antigos de tipo e campos nativos.',
    },
  ];
}

function registrarRevisaoSePedida(caso: CasoVisual, browser: Browser): void {
  if (
    process.env.SIENA_E2E_REVISAR !== '1' &&
    process.env.SIENA_E2E_VISUAL_ATUALIZAR !== '1'
  ) {
    return;
  }
  const html = readFileSync(join(RAIZ_REPO, caso.exportacao), 'utf8').replace(/\r\n/g, '\n');
  const stitch = readFileSync(join(DIR_BASELINES, `${caso.id}--stitch.png`));
  const app = readFileSync(join(DIR_BASELINES, `${caso.id}--app.png`));
  const mascaras = readFileSync(join(DIR_BASELINES, `${caso.id}--mascaras.json`), 'utf8');
  const revisao = {
    id: caso.id,
    tela: caso.tela,
    estado: caso.estado,
    referencia: caso.exportacao,
    rotaApp: caso.rotaApp,
    revisao: {
      status: 'revisada',
      revisor: 'Pi (worker do lote 6.1)',
      data: new Date().toISOString().slice(0, 10),
      sha256Html: sha256(html),
      revisaoGit: lerRevisaoGit(),
      navegador: browser.version(),
      sha256ReferenciaPng: sha256(stitch),
      sha256AppPng: sha256(app),
      sha256Mascaras: sha256(mascaras.replace(/\r\n/g, '\n')),
      decisao:
        'Registrar como baseline de regressão do lote 6.1; diferenças de fidelidade ao Stitch seguem para o aceite visual de produto.',
    },
    mascaras: caso.mascarasPlanejadas,
    divergencias: divergenciasRevisadas(caso.id),
  };
  writeFileSync(
    join(DIR_BASELINES, `${caso.id}--revisao.json`),
    `${JSON.stringify(revisao, null, 2)}\n`,
  );
}

test('visual 6.1 A09: agenda de competições em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  const preparado = await prepararItensDescartaveisA09(browser);
  try {
    await executarCasoVisual(CASO_A09, browser, info, (pagina, caso) =>
      abrirAgenda(pagina, caso, preparado.dados),
    );
    registrarRevisaoSePedida(CASO_A09, browser);
  } finally {
    await preparado.liberar();
  }
});

test('visual 6.1 A10: aniversariantes do mês em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  const preparado = await prepararAniversariosA10(browser);
  try {
    await executarCasoVisual(CASO_A10, browser, info, abrirAniversarios);
    registrarRevisaoSePedida(CASO_A10, browser);
  } finally {
    await preparado.liberar();
  }
});

test('visual 6.1 B08: novo evento da agenda em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_B08, browser, info, abrirFormularioDeEvento);
  registrarRevisaoSePedida(CASO_B08, browser);
  await verificarTecladoB08(browser);
});
