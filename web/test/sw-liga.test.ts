import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { URL } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi, type Mock } from 'vitest';

// Testes do push de liga no service worker (Change 5, tarefa 4.1; design,
// decisão 5, e scenario "Clique em push de liga" da spec web-push de
// ligas-e-convocacao). O payload de liga traz { type, league_stage_id }; o
// SW monta o destino interno /convocacoes?etapa=<uuid> somente com UUID
// válido e trata qualquer outro valor como dado inválido.
//
// CONTRATO CONGELADO PARA 4.2 NO SW
//
//   - Tipos league_stage_opened, league_stage_updated,
//     league_stage_cancelled e callup_published exibem notificação própria,
//     com tag "<tipo>:<etapaIdMinúsculo>" e
//     data.destino = "/convocacoes?etapa=<etapaIdMinúsculo>".
//   - league_stage_id ausente ou inválido (não-UUID, URL, valor com query
//     embutida): a notificação continua visível, com tag só do tipo e
//     destino seguro "/convocacoes" (sem seleção), nunca um destino externo
//     nem um ID copiado do payload para fora da rota.
//   - Tipo desconhecido com league_stage_id segue o aviso genérico atual
//     (destino /inicio): ID de liga só vale para os quatro tipos de liga.
//   - No clique, destinoPermitido aceita /convocacoes sem query e
//     /convocacoes?etapa=<uuid único e válido> (normalizado, sem parâmetros
//     extras); qualquer outra coisa volta para /inicio, como já acontece
//     com /treino adulterado.
//
// O harness reproduz o mínimo de web/test/sw.test.ts (arquivo preservado):
// o sw.js real roda num contexto vm com clients/registration dublês. Antes
// de 4.2 os tipos de liga caem no aviso genérico e estes destinos falham.

const ORIGEM = 'https://app.exemplo';
const codigoSw = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');

const ETAPA = '3f2c1e0a-9b8d-4c7e-8a1b-2d3e4f5a6b7c';
const ETAPA_OUTRA = '7a1c9e2b-3d4f-4a5b-9c8d-1e2f3a4b5c6d';

const TIPOS_DE_LIGA = [
  'league_stage_opened',
  'league_stage_updated',
  'league_stage_cancelled',
  'callup_published',
] as const;

type JanelaFalsa = {
  url: string;
  focus: Mock<() => Promise<void>>;
  navigate: Mock<(url: string) => Promise<void>>;
};

type NotificacaoFalsa = {
  title: string;
  data: { destino?: unknown } | undefined;
  close: Mock<() => void>;
};

function criarServicoLiga() {
  const ouvintes = new Map<string, (evento: { waitUntil: Mock<(p: Promise<unknown>) => void> }) => void>();
  const exibicao = vi.fn<(titulo: string, opcoes: Record<string, unknown>) => Promise<void>>(
    async () => undefined,
  );
  const janelas: JanelaFalsa[] = [];
  const abrirJanela = vi.fn<(url: string) => Promise<void>>(async () => undefined);
  const matchAll = vi.fn(async () => janelas);

  const self = {
    location: { origin: ORIGEM },
    clients: {
      claim: vi.fn(async () => undefined),
      matchAll,
      openWindow: abrirJanela,
    },
    registration: { showNotification: exibicao },
    addEventListener(tipo: string, ouvinte: never) {
      ouvintes.set(tipo, ouvinte);
    },
  };

  const contexto = createContext({ self, URL });
  runInContext(codigoSw, contexto);

  async function dispararPush(carga: string | Record<string, unknown> | null) {
    const ouvinte = ouvintes.get('push');
    if (!ouvinte) throw new Error('O service worker não registrou o evento push');
    const conteudo =
      carga === null ? null : typeof carga === 'string' ? carga : JSON.stringify(carga);
    const esperas: Promise<unknown>[] = [];
    ouvinte({
      data: conteudo === null ? null : { text: () => conteudo },
      waitUntil: vi.fn((promessa: Promise<unknown>) => {
        esperas.push(promessa);
      }),
    } as never);
    await Promise.all(esperas);
  }

  async function dispararClique(notificacao: NotificacaoFalsa) {
    const ouvinte = ouvintes.get('notificationclick');
    if (!ouvinte) throw new Error('O service worker não registrou o notificationclick');
    const esperas: Promise<unknown>[] = [];
    ouvinte({
      notification: notificacao,
      waitUntil: vi.fn((promessa: Promise<unknown>) => {
        esperas.push(promessa);
      }),
    } as never);
    await Promise.all(esperas);
  }

  function notificacaoExibida(): NotificacaoFalsa {
    if (exibicao.mock.calls.length === 0) {
      throw new Error('O service worker não exibiu notificação');
    }
    const [titulo, opcoes] = exibicao.mock.calls[exibicao.mock.calls.length - 1];
    return {
      title: titulo,
      data: opcoes.data as NotificacaoFalsa['data'],
      close: vi.fn(),
    };
  }

  function janela(caminho: string): JanelaFalsa {
    const nova: JanelaFalsa = {
      url: new URL(caminho, ORIGEM).href,
      focus: vi.fn<() => Promise<void>>(async () => undefined),
      navigate: vi.fn<(url: string) => Promise<void>>(async () => undefined),
    };
    janelas.push(nova);
    return nova;
  }

  return { exibicao, abrirJanela, dispararPush, dispararClique, notificacaoExibida, janela };
}

describe('Push de liga no service worker', () => {
  it.each(TIPOS_DE_LIGA)(
    '%s com UUID válido exibe tag do evento e destino para a etapa',
    async (tipo) => {
      const servico = criarServicoLiga();
      await servico.dispararPush({ type: tipo, league_stage_id: ETAPA });

      expect(servico.exibicao).toHaveBeenCalledOnce();
      const [titulo, opcoes] = servico.exibicao.mock.calls[0];
      expect(typeof titulo).toBe('string');
      expect(titulo.trim()).not.toBe('');
      expect(typeof opcoes.body).toBe('string');
      expect(String(opcoes.body).trim()).not.toBe('');
      expect(opcoes.icon).toBe('/icons/icon-192.png');
      expect(opcoes.tag).toBe(`${tipo}:${ETAPA}`);
      expect(opcoes.data).toEqual({ destino: `/convocacoes?etapa=${ETAPA}` });
    },
  );

  it('Cada tipo de liga usa a própria tag para a mesma etapa', async () => {
    const servico = criarServicoLiga();
    for (const tipo of TIPOS_DE_LIGA) {
      await servico.dispararPush({ type: tipo, league_stage_id: ETAPA });
    }

    const tags = servico.exibicao.mock.calls.map(([, opcoes]) => opcoes.tag);
    expect(tags).toEqual(TIPOS_DE_LIGA.map((tipo) => `${tipo}:${ETAPA}`));
    const titulos = servico.exibicao.mock.calls.map(([titulo]) => titulo);
    expect(new Set(titulos).size).toBe(titulos.length);
  });

  it('UUID em maiúsculas é normalizado no destino e na tag', async () => {
    const servico = criarServicoLiga();
    await servico.dispararPush({
      type: 'league_stage_opened',
      league_stage_id: ETAPA.toUpperCase(),
    });

    const [, opcoes] = servico.exibicao.mock.calls[0];
    expect(opcoes.tag).toBe(`league_stage_opened:${ETAPA}`);
    expect(opcoes.data).toEqual({ destino: `/convocacoes?etapa=${ETAPA}` });
  });

  it('Clique sem janela aberta abre a etapa em Convocações', async () => {
    const servico = criarServicoLiga();
    await servico.dispararPush({ type: 'callup_published', league_stage_id: ETAPA_OUTRA });
    const notificacao = servico.notificacaoExibida();

    await servico.dispararClique(notificacao);

    expect(notificacao.close).toHaveBeenCalledOnce();
    expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/convocacoes?etapa=${ETAPA_OUTRA}`);
  });

  it('Clique com janela em outra rota navega e foca a janela existente', async () => {
    const servico = criarServicoLiga();
    const janela = servico.janela('/inicio');
    await servico.dispararPush({ type: 'league_stage_updated', league_stage_id: ETAPA });

    await servico.dispararClique(servico.notificacaoExibida());

    expect(janela.navigate).toHaveBeenCalledWith(`${ORIGEM}/convocacoes?etapa=${ETAPA}`);
    expect(janela.focus).toHaveBeenCalledOnce();
    expect(servico.abrirJanela).not.toHaveBeenCalled();
  });

  it('Janela já na etapa é focada sem abrir outra', async () => {
    const servico = criarServicoLiga();
    const janela = servico.janela(`/convocacoes?etapa=${ETAPA}`);
    await servico.dispararPush({ type: 'league_stage_opened', league_stage_id: ETAPA });

    await servico.dispararClique(servico.notificacaoExibida());

    expect(janela.focus).toHaveBeenCalledOnce();
    expect(janela.navigate).not.toHaveBeenCalled();
    expect(servico.abrirJanela).not.toHaveBeenCalled();
  });

  it.each([
    ['ausente', {}],
    ['vazio', { league_stage_id: '' }],
    ['não-UUID', { league_stage_id: 'etapa-1' }],
    ['truncado', { league_stage_id: '3f2c1e0a-9b8d-4c7e-8a1b' }],
    ['URL externa', { league_stage_id: `https://malicioso.exemplo/${ETAPA}` }],
    ['caminho embutido', { league_stage_id: `${ETAPA}/admin` }],
    ['query embutida', { league_stage_id: `${ETAPA}?etapa=${ETAPA_OUTRA}` }],
    ['número', { league_stage_id: 42 }],
    ['nulo', { league_stage_id: null }],
  ])(
    'league_stage_id %s mantém o aviso visível com fallback seguro para Convocações',
    async (_rotulo, extra) => {
      const servico = criarServicoLiga();
      await servico.dispararPush({ type: 'league_stage_opened', ...extra });

      expect(servico.exibicao).toHaveBeenCalledOnce();
      const notificacao = servico.notificacaoExibida();
      expect(notificacao.data).toEqual({ destino: '/convocacoes' });
      const [, opcoes] = servico.exibicao.mock.calls[0];
      expect(opcoes.tag).toBe('league_stage_opened');
      const destinoExibido = String((opcoes.data as { destino?: unknown }).destino ?? '');
      expect(destinoExibido).not.toContain('malicioso');
      expect(destinoExibido).not.toContain(ETAPA_OUTRA);

      await servico.dispararClique(notificacao);
      expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/convocacoes`);
      expect(servico.abrirJanela).not.toHaveBeenCalledWith(expect.stringContaining('malicioso'));
    },
  );

  it('Campo url externo no payload de liga é ignorado', async () => {
    const servico = criarServicoLiga();
    await servico.dispararPush({
      type: 'league_stage_cancelled',
      league_stage_id: ETAPA,
      url: 'https://malicioso.exemplo/fora',
      destino: 'https://malicioso.exemplo/fora',
    });

    expect(servico.notificacaoExibida().data).toEqual({
      destino: `/convocacoes?etapa=${ETAPA}`,
    });
  });

  it('Tipo desconhecido com league_stage_id válido não vira destino de etapa', async () => {
    const servico = criarServicoLiga();
    await servico.dispararPush({ type: 'league_stage_aberta', league_stage_id: ETAPA });

    expect(servico.exibicao).toHaveBeenCalledOnce();
    expect(servico.notificacaoExibida().data).toEqual({ destino: '/inicio' });

    await servico.dispararClique(servico.notificacaoExibida());
    expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/inicio`);
  });

  it('Destino de liga adulterado na notificação é descartado no clique', async () => {
    const casos = [
      `https://malicioso.exemplo/convocacoes?etapa=${ETAPA}`,
      `/convocacoes?etapa=nao-e-uuid`,
      `/convocacoes?etapa=${ETAPA}&etapa=${ETAPA_OUTRA}`,
      `/convocacoes?etapa=${ETAPA}extra`,
      `/admin/etapas?etapa=${ETAPA}`,
      `/convocacoes/${ETAPA}`,
    ];
    for (const destino of casos) {
      const servico = criarServicoLiga();
      const notificacao: NotificacaoFalsa = {
        title: 'Liga',
        data: { destino },
        close: vi.fn(),
      };

      await servico.dispararClique(notificacao);

      expect(notificacao.close).toHaveBeenCalledOnce();
      expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/inicio`);
      expect(servico.abrirJanela).not.toHaveBeenCalledWith(expect.stringContaining('malicioso'));
    }
  });

  it('Destino válido com parâmetro extra é normalizado só com a etapa', async () => {
    const servico = criarServicoLiga();
    const notificacao: NotificacaoFalsa = {
      title: 'Liga',
      data: { destino: `/convocacoes?etapa=${ETAPA.toUpperCase()}&origem=push` },
      close: vi.fn(),
    };

    await servico.dispararClique(notificacao);

    expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/convocacoes?etapa=${ETAPA}`);
  });

  it('Destino /convocacoes sem query é aceito no clique', async () => {
    const servico = criarServicoLiga();
    const notificacao: NotificacaoFalsa = {
      title: 'Liga',
      data: { destino: '/convocacoes' },
      close: vi.fn(),
    };

    await servico.dispararClique(notificacao);

    expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/convocacoes`);
  });

  it('Regressão: lembrete de treino e aprovação mantêm seus destinos', async () => {
    const servico = criarServicoLiga();
    await servico.dispararPush({ type: 'training_reminder_24h', training_id: ETAPA });
    expect(servico.notificacaoExibida().data).toEqual({
      destino: `/treino?treino=${ETAPA}`,
    });

    const servico2 = criarServicoLiga();
    await servico2.dispararPush({ type: 'registration_approved' });
    expect(servico2.notificacaoExibida().data).toEqual({ destino: '/inicio' });
  });
});
