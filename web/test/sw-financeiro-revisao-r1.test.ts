import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { URL } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi, type Mock } from 'vitest';

// Revisão R1 · push de cobrança no service worker: `charge_created`
// reaproveita a tag existente com renotify:true (cada nova cobrança
// volta a alertar sem empilhar notificações), mantendo o texto
// genérico (sem valor, ID ou URL do payload) e o destino interno
// /cobrancas. Os demais avisos seguem sem renotify, como antes. O
// harness reproduz o mínimo de web/test/sw.test.ts e sw-liga.test.ts
// (arquivos preservados): o sw.js real roda num contexto vm com
// registration/clients dublês.

const ORIGEM = 'https://app.exemplo';
const codigoSw = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');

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

function criarServicoCobranca() {
  const ouvintes = new Map<
    string,
    (evento: { waitUntil: Mock<(p: Promise<unknown>) => void> }) => void
  >();
  const exibicao = vi.fn<
    (titulo: string, opcoes: Record<string, unknown>) => Promise<void>
  >(async () => undefined);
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
    if (!ouvinte) {
      throw new Error('O service worker não registrou o notificationclick');
    }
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

describe('Push de cobrança no service worker (revisão R1)', () => {
  it('charge_created usa a tag existente com renotify:true e destino interno genérico', async () => {
    const servico = criarServicoCobranca();
    await servico.dispararPush({ type: 'charge_created' });

    expect(servico.exibicao).toHaveBeenCalledOnce();
    const [titulo, opcoes] = servico.exibicao.mock.calls[0];
    expect(titulo).toBe('Nova cobrança');
    expect(opcoes.body).toBe('Você tem uma nova cobrança. Toque para ver os detalhes.');
    expect(opcoes.icon).toBe('/icons/icon-192.png');
    expect(opcoes.tag).toBe('charge_created');
    expect(opcoes.renotify).toBe(true);
    expect(opcoes.data).toEqual({ destino: '/cobrancas' });
  });

  it('uma segunda charge_created reaproveita a mesma tag com renotify:true', async () => {
    const servico = criarServicoCobranca();
    await servico.dispararPush({ type: 'charge_created' });
    await servico.dispararPush({ type: 'charge_created' });

    expect(servico.exibicao).toHaveBeenCalledTimes(2);
    for (const [, opcoes] of servico.exibicao.mock.calls) {
      expect(opcoes.tag).toBe('charge_created');
      expect(opcoes.renotify).toBe(true);
      expect(opcoes.data).toEqual({ destino: '/cobrancas' });
    }
  });

  it.each([
    ['lembrete de treino', { type: 'training_reminder_24h', training_id: '3f2c1e0a-9b8d-4c7e-8a1b-2d3e4f5a6b7c' }],
    ['aprovação de cadastro', { type: 'registration_approved' }],
    ['tipo desconhecido', { type: 'outro_tipo' }],
  ])('%s não recebe renotify', async (_rotulo, carga) => {
    const servico = criarServicoCobranca();
    await servico.dispararPush(carga);

    expect(servico.exibicao).toHaveBeenCalledOnce();
    const [, opcoes] = servico.exibicao.mock.calls[0];
    expect(opcoes.renotify).toBeUndefined();
  });

  it('campos externos no payload de charge_created não vazam para texto nem destino', async () => {
    const servico = criarServicoCobranca();
    await servico.dispararPush({
      type: 'charge_created',
      cobranca_id: '11111111-1111-1111-1111-111111111111',
      valor_centavos: 9900,
      url: 'https://malicioso.exemplo/cobrancas/11111111-1111-1111-1111-111111111111',
      destino: 'https://malicioso.exemplo/fora',
    });

    const [titulo, opcoes] = servico.exibicao.mock.calls[0];
    expect(titulo).toBe('Nova cobrança');
    expect(String(opcoes.body)).not.toContain('9900');
    expect(String(opcoes.body)).not.toContain('malicioso');
    expect(opcoes.tag).toBe('charge_created');
    expect(opcoes.renotify).toBe(true);
    expect(opcoes.data).toEqual({ destino: '/cobrancas' });

    const notificacao = servico.notificacaoExibida();
    await servico.dispararClique(notificacao);
    expect(notificacao.close).toHaveBeenCalledOnce();
    expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/cobrancas`);
    expect(servico.abrirJanela).not.toHaveBeenCalledWith(
      expect.stringContaining('malicioso'),
    );
  });

  it('clique na cobrança com janela em outra rota navega para /cobrancas', async () => {
    const servico = criarServicoCobranca();
    const janela = servico.janela('/inicio');
    await servico.dispararPush({ type: 'charge_created' });

    await servico.dispararClique(servico.notificacaoExibida());

    expect(janela.navigate).toHaveBeenCalledWith(`${ORIGEM}/cobrancas`);
    expect(janela.focus).toHaveBeenCalledOnce();
    expect(servico.abrirJanela).not.toHaveBeenCalled();
  });

  it('destino de cobrança adulterado na notificação é descartado no clique', async () => {
    const servico = criarServicoCobranca();
    const casos = [
      '/cobrancas?cobranca=11111111-1111-1111-1111-111111111111',
      'https://malicioso.exemplo/cobrancas',
      '/cobrancas/11111111-1111-1111-1111-111111111111',
    ];
    for (const destino of casos) {
      const notificacao: NotificacaoFalsa = {
        title: 'Nova cobrança',
        data: { destino },
        close: vi.fn(),
      };
      await servico.dispararClique(notificacao);
      expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/inicio`);
    }
    expect(servico.abrirJanela).not.toHaveBeenCalledWith(
      expect.stringContaining('malicioso'),
    );
  });
});
