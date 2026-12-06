import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { URL } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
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
  respondWith: ReturnType<typeof vi.fn>;
  waitUntil: ReturnType<typeof vi.fn>;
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
    clients: { claim },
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

  function urlsArmazenadas(): string[] {
    return [...armazenamento.values()].flatMap((entradas) => [...entradas.keys()]);
  }

  return { caches, rede, claim, disparar, eventoExtensivel, eventoFetch, urlsArmazenadas };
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

describe('Página offline', () => {
  it('explica a falta de conexão e oferece tentar de novo', () => {
    render(createElement(PaginaOffline));

    expect(screen.getByRole('heading', { name: 'Sem conexão' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
  });
});
