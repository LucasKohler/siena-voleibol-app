import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { URL } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi, type Mock } from 'vitest';
import PaginaOffline from '../app/offline/page';

const ORIGEM = 'https://app.exemplo';
const codigoSw = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');

type RequisicaoFalsa = {
  method: string;
  url: string;
  mode: string;
};

type RespostaFalsa = {
  fonte: 'rede' | 'cache' | 'erro';
  ok: boolean;
  clone(): RespostaFalsa;
  text(): Promise<string>;
};

type EventoFalso = {
  request?: RequisicaoFalsa;
  data?: DadosDoPush | null;
  notification?: NotificacaoFalsa;
  respondWith: ReturnType<typeof vi.fn>;
  waitUntil: ReturnType<typeof vi.fn>;
};

type DadosDoPush = {
  text(): string;
};

type NotificacaoFalsa = {
  title: string;
  data: { destino?: unknown } | undefined;
  close: ReturnType<typeof vi.fn>;
};

type JanelaFalsa = {
  url: string;
  focus: Mock<() => Promise<void>>;
  navigate: Mock<(url: string) => Promise<void>>;
};

function resposta(fonte: RespostaFalsa['fonte'], corpo = ''): RespostaFalsa {
  const nova: RespostaFalsa = {
    fonte,
    ok: fonte !== 'erro',
    clone: () => nova,
    text: async () => corpo,
  };
  return nova;
}

function requisicao(caminho: string, extra: Partial<RequisicaoFalsa> = {}): RequisicaoFalsa {
  return { method: 'GET', url: new URL(caminho, ORIGEM).href, mode: 'cors', ...extra };
}

function chave(request: RequisicaoFalsa | string): string {
  return typeof request === 'string' ? new URL(request, ORIGEM).href : request.url;
}

function criarServico(conteudos: Record<string, string> = {}) {
  const ouvintes = new Map<string, (evento: EventoFalso) => void>();
  const armazenamento = new Map<string, Map<string, RespostaFalsa>>();
  const rede = vi.fn(async (): Promise<RespostaFalsa> => resposta('rede'));
  const claim = vi.fn(async () => undefined);
  const exibicao = vi.fn<(titulo: string, opcoes: Record<string, unknown>) => Promise<void>>(
    async () => undefined,
  );
  const janelas: JanelaFalsa[] = [];
  const abrirJanela = vi.fn<(url: string) => Promise<void>>(async () => undefined);
  const matchAll = vi.fn(async () => janelas);

  const caches = {
    async open(nome: string) {
      const existente = armazenamento.get(nome);
      const entradas = existente ?? new Map<string, RespostaFalsa>();
      if (!existente) armazenamento.set(nome, entradas);
      return {
        async addAll(urls: string[]) {
          for (const url of urls) {
            const absoluta = new URL(url, ORIGEM).href;
            entradas.set(absoluta, resposta('cache', conteudos[absoluta] ?? ''));
          }
        },
        async put(request: RequisicaoFalsa, nova: RespostaFalsa) {
          entradas.set(request.url, nova);
        },
        async match(request: RequisicaoFalsa | string) {
          return entradas.get(chave(request));
        },
      };
    },
    async keys() {
      return [...armazenamento.keys()];
    },
    async delete(nome: string) {
      return armazenamento.delete(nome);
    },
    async match(request: RequisicaoFalsa | string) {
      for (const entradas of armazenamento.values()) {
        const encontrada = entradas.get(chave(request));
        if (encontrada) return encontrada;
      }
      return undefined;
    },
  };

  const self = {
    location: { origin: ORIGEM },
    clients: { claim, matchAll, openWindow: abrirJanela },
    registration: { showNotification: exibicao },
    addEventListener(tipo: string, ouvinte: (evento: EventoFalso) => void) {
      ouvintes.set(tipo, ouvinte);
    },
  };

  const contexto = createContext({
    self,
    caches,
    fetch: rede,
    URL,
    Response: { error: () => resposta('erro') },
  });
  runInContext(codigoSw, contexto);

  async function disparar(tipo: string, evento: EventoFalso) {
    const ouvinte = ouvintes.get(tipo);
    if (!ouvinte) throw new Error(`O service worker não registrou o evento ${tipo}`);
    ouvinte(evento);
    await Promise.all([
      ...evento.respondWith.mock.calls.map(([promessa]) => promessa),
      ...evento.waitUntil.mock.calls.map(([promessa]) => promessa),
    ]);
  }

  function eventoExtensivel(): EventoFalso {
    return { respondWith: vi.fn(), waitUntil: vi.fn() };
  }

  function eventoFetch(request: RequisicaoFalsa): EventoFalso {
    return { request, respondWith: vi.fn(), waitUntil: vi.fn() };
  }

  function eventoPush(conteudo: string | null): EventoFalso {
    return {
      data: conteudo === null ? null : { text: () => conteudo },
      respondWith: vi.fn(),
      waitUntil: vi.fn(),
    };
  }

  function eventoClique(notificacao: NotificacaoFalsa): EventoFalso {
    return { notification: notificacao, respondWith: vi.fn(), waitUntil: vi.fn() };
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

  function urlsArmazenadas(): string[] {
    return [...armazenamento.values()].flatMap((entradas) => [...entradas.keys()]);
  }

  return {
    caches,
    rede,
    claim,
    exibicao,
    abrirJanela,
    disparar,
    eventoExtensivel,
    eventoFetch,
    eventoPush,
    eventoClique,
    notificacaoExibida,
    janela,
    urlsArmazenadas,
  };
}

describe('Service worker', () => {
  it('Navegação sem rede responde com a página offline', async () => {
    const servico = criarServico();
    await servico.disparar('install', servico.eventoExtensivel());
    expect(servico.urlsArmazenadas()).toEqual(
      expect.arrayContaining([`${ORIGEM}/offline`, `${ORIGEM}/icons/icon-512.png`]),
    );

    servico.rede.mockImplementationOnce(async () => {
      throw new TypeError('Falha de rede');
    });
    const evento = servico.eventoFetch(requisicao('/qualquer-pagina', { mode: 'navigate' }));
    await servico.disparar('fetch', evento);

    const servida = (await evento.respondWith.mock.calls[0][0]) as RespostaFalsa;
    expect(servida.fonte).toBe('cache');
  });

  it('Install guarda o JS, o CSS e as fontes referenciados pela página offline', async () => {
    const servico = criarServico({
      [`${ORIGEM}/offline`]:
        '<script src="/_next/static/chunks/a.js"></script><link href="/_next/static/css/b.css" rel="stylesheet">',
      [`${ORIGEM}/_next/static/css/b.css`]:
        '@font-face { src: url(../media/f.woff2) format("woff2"); }',
    });

    await servico.disparar('install', servico.eventoExtensivel());

    expect(servico.urlsArmazenadas()).toEqual(
      expect.arrayContaining([
        `${ORIGEM}/_next/static/chunks/a.js`,
        `${ORIGEM}/_next/static/css/b.css`,
        `${ORIGEM}/_next/static/media/f.woff2`,
      ]),
    );
  });

  it('Navegação com rede responde com a da rede e não grava o HTML', async () => {
    const servico = criarServico();
    const daRede = resposta('rede');
    servico.rede.mockResolvedValueOnce(daRede);

    const evento = servico.eventoFetch(requisicao('/inicio', { mode: 'navigate' }));
    await servico.disparar('fetch', evento);

    const servida = (await evento.respondWith.mock.calls[0][0]) as RespostaFalsa;
    expect(servida).toBe(daRede);
    expect(servico.urlsArmazenadas()).not.toContain(`${ORIGEM}/inicio`);
  });

  it('Ícone pré-armazenado é servido do cache sem consultar a rede', async () => {
    const servico = criarServico();
    await servico.disparar('install', servico.eventoExtensivel());
    servico.rede.mockImplementationOnce(async () => {
      throw new TypeError('Falha de rede');
    });

    const evento = servico.eventoFetch(requisicao('/icons/icon-192.png'));
    await servico.disparar('fetch', evento);

    const servida = (await evento.respondWith.mock.calls[0][0]) as RespostaFalsa;
    expect(servida.fonte).toBe('cache');
    expect(servico.rede).not.toHaveBeenCalled();
  });

  it('Requisição à API segue direto para a rede sem cache', async () => {
    const servico = criarServico();
    const evento = servico.eventoFetch(requisicao('/api/healthz'));
    await servico.disparar('fetch', evento);

    expect(evento.respondWith).not.toHaveBeenCalled();
    expect(servico.rede).not.toHaveBeenCalled();
    expect(servico.urlsArmazenadas()).not.toContain(`${ORIGEM}/api/healthz`);
  });

  it('Nova versão limpa caches antigos', async () => {
    const servico = criarServico();
    await servico.disparar('install', servico.eventoExtensivel());
    const [atual] = await servico.caches.keys();
    await servico.caches.open('siena-v0');

    await servico.disparar('activate', servico.eventoExtensivel());

    expect(await servico.caches.keys()).toEqual([atual]);
    expect(servico.claim).toHaveBeenCalledOnce();
  });
});

describe('Web Push no service worker', () => {
  const TREINO = '3f2c1e0a-9b8d-4c7e-8a1b-2d3e4f5a6b7c';

  function push(tipo: string, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ type: tipo, ...extra });
  }

  it('Lembrete de treino exibe notificação visível com ícone interno e tag do evento', async () => {
    const servico = criarServico();
    await servico.disparar(
      'push',
      servico.eventoPush(push('training_reminder_24h', { training_id: TREINO })),
    );

    expect(servico.exibicao).toHaveBeenCalledOnce();
    const [titulo, opcoes] = servico.exibicao.mock.calls[0];
    expect(titulo).toBe('Treino amanhã');
    expect(opcoes.body).toBe('Confirme sua presença no treino de amanhã.');
    expect(opcoes.icon).toBe('/icons/icon-192.png');
    expect(opcoes.tag).toBe(`training_reminder_24h:${TREINO}`);
    expect(opcoes.data).toEqual({ destino: `/treino?treino=${TREINO}` });
  });

  it('Cada fase do mesmo treino usa uma tag própria', async () => {
    const servico = criarServico();
    for (const tipo of [
      'training_reminder_24h',
      'training_reminder_5h',
      'training_reminder_manual',
    ]) {
      await servico.disparar('push', servico.eventoPush(push(tipo, { training_id: TREINO })));
    }

    const tags = servico.exibicao.mock.calls.map(([, opcoes]) => opcoes.tag);
    expect(tags).toEqual([
      `training_reminder_24h:${TREINO}`,
      `training_reminder_5h:${TREINO}`,
      `training_reminder_manual:${TREINO}`,
    ]);
  });

  it('Aprovação mostra o aviso e o clique sem janela abre a Home', async () => {
    const servico = criarServico();
    await servico.disparar('push', servico.eventoPush(push('registration_approved')));
    const notificacao = servico.notificacaoExibida();
    expect(notificacao.data).toEqual({ destino: '/inicio' });

    await servico.disparar('notificationclick', servico.eventoClique(notificacao));

    expect(notificacao.close).toHaveBeenCalledOnce();
    expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/inicio`);
  });

  it('Clique em lembrete com janela aberta navega e foca a janela existente', async () => {
    const servico = criarServico();
    const janela = servico.janela('/inicio');
    await servico.disparar(
      'push',
      servico.eventoPush(push('training_reminder_5h', { training_id: TREINO })),
    );

    await servico.disparar(
      'notificationclick',
      servico.eventoClique(servico.notificacaoExibida()),
    );

    expect(janela.navigate).toHaveBeenCalledWith(`${ORIGEM}/treino?treino=${TREINO}`);
    expect(janela.focus).toHaveBeenCalledOnce();
    expect(servico.abrirJanela).not.toHaveBeenCalled();
  });

  it('Janela em outra rota sem navigate abre o destino permitido em vez de só focar', async () => {
    const servico = criarServico();
    const janela = servico.janela('/inicio');
    // WindowClient.navigate pode não existir; a janela aberta em outra rota
    // não pode ser só focada, senão o deep link se perde.
    Reflect.deleteProperty(janela, 'navigate');
    await servico.disparar(
      'push',
      servico.eventoPush(push('training_reminder_24h', { training_id: TREINO })),
    );

    await servico.disparar(
      'notificationclick',
      servico.eventoClique(servico.notificacaoExibida()),
    );

    expect(janela.focus).not.toHaveBeenCalled();
    expect(servico.abrirJanela).toHaveBeenCalledWith(
      `${ORIGEM}/treino?treino=${TREINO}`,
    );
  });

  it('Janela já no destino sem navigate ainda é focada sem abrir outra', async () => {
    const servico = criarServico();
    const janela = servico.janela('/inicio');
    Reflect.deleteProperty(janela, 'navigate');
    await servico.disparar(
      'push',
      servico.eventoPush(push('registration_approved')),
    );

    await servico.disparar(
      'notificationclick',
      servico.eventoClique(servico.notificacaoExibida()),
    );

    expect(janela.focus).toHaveBeenCalledOnce();
    expect(servico.abrirJanela).not.toHaveBeenCalled();
  });

  it('URL externa no payload não vira destino e o clique abre só a rota interna', async () => {
    const servico = criarServico();
    await servico.disparar(
      'push',
      servico.eventoPush(
        JSON.stringify({
          type: 'training_reminder_24h',
          training_id: 'https://malicioso.exemplo/treino',
          url: 'https://malicioso.exemplo/fora',
        }),
      ),
    );

    const notificacao = servico.notificacaoExibida();
    expect(notificacao.data).toEqual({ destino: '/treino' });

    await servico.disparar('notificationclick', servico.eventoClique(notificacao));

    expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/treino`);
    expect(servico.abrirJanela).not.toHaveBeenCalledWith(
      expect.stringContaining('malicioso'),
    );
  });

  it('Destino externo adulterado na notificação é descartado no clique', async () => {
    const servico = criarServico();
    const notificacao: NotificacaoFalsa = {
      title: 'Treino',
      data: { destino: 'https://malicioso.exemplo/treino' },
      close: vi.fn(),
    };

    await servico.disparar('notificationclick', servico.eventoClique(notificacao));

    expect(servico.abrirJanela).toHaveBeenCalledWith(`${ORIGEM}/inicio`);
    expect(servico.abrirJanela).not.toHaveBeenCalledWith(
      expect.stringContaining('malicioso'),
    );
  });

  it('Payload ausente, ilegível ou de tipo desconhecido ainda exibe aviso interno', async () => {
    for (const conteudo of [
      null,
      '',
      '{',
      'null',
      '[]',
      JSON.stringify({ type: 'outro_tipo', url: 'https://malicioso.exemplo/fora' }),
    ]) {
      const servico = criarServico();
      await servico.disparar('push', servico.eventoPush(conteudo));

      expect(servico.exibicao).toHaveBeenCalledOnce();
      expect(servico.notificacaoExibida().data).toEqual({ destino: '/inicio' });
    }
  });

  it('Push não interfere na navegação offline já armazenada', async () => {
    const servico = criarServico();
    await servico.disparar('install', servico.eventoExtensivel());
    await servico.disparar('push', servico.eventoPush(push('registration_approved')));

    servico.rede.mockImplementationOnce(async () => {
      throw new TypeError('Falha de rede');
    });
    const evento = servico.eventoFetch(requisicao('/qualquer-pagina', { mode: 'navigate' }));
    await servico.disparar('fetch', evento);

    const servida = (await evento.respondWith.mock.calls[0][0]) as RespostaFalsa;
    expect(servida.fonte).toBe('cache');
  });
});

describe('Página offline', () => {
  it('explica a falta de conexão e oferece tentar de novo', () => {
    render(createElement(PaginaOffline));

    expect(screen.getByRole('heading', { name: 'Sem conexão' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
  });
});
