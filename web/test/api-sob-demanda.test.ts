// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANTECEDENCIA_MS, ApiSobDemanda, OCIOSO_MS } from '../cloudflare/api-sob-demanda';
import { ehDaApi, responderNaBorda } from '../cloudflare/porta-de-entrada';

const INICIO = Date.parse('2027-03-01T12:00:00Z');
const HORA = 3_600_000;

function montar() {
  const estado = {
    ligado: false,
    ligacoes: 0,
    paradas: 0,
    destruicoes: 0,
    ignoraSigterm: false,
    quebrada: false,
    demoraMs: 0,
    ocupada: false,
    acordaEm: INICIO + 5 * HORA,
    pedidos: [] as string[],
    alarme: null as number | null,
  };
  let avisarParada = () => {};
  const conteiner = {
    get running() {
      return estado.ligado;
    },
    async ligar() {
      if (estado.ligado) throw new Error('já ligado');
      estado.ligado = true;
      estado.ligacoes++;
    },
    signal() {
      if (estado.ignoraSigterm) return;
      setTimeout(() => {
        estado.ligado = false;
        estado.paradas++;
        avisarParada();
      }, 100);
    },
    monitor: () => new Promise<void>((resolve) => (avisarParada = resolve)),
    async destroy() {
      estado.ligado = false;
      estado.destruicoes++;
    },
    async pedir(pedido: Request) {
      const { pathname } = new URL(pedido.url);
      if (!estado.ligado || estado.quebrada) throw new Error('Container is not listening');
      if (pathname === '/interno/sono') {
        return Response.json(
          estado.ocupada
            ? { ocupada: true }
            : { ocupada: false, acorda_em: new Date(estado.acordaEm).toISOString() },
        );
      }
      if (pathname !== '/api/healthz') {
        estado.pedidos.push(pathname);
        if (estado.demoraMs) await new Promise((r) => setTimeout(r, estado.demoraMs));
      }
      return Response.json({ caminho: pathname });
    },
  };
  const api = new ApiSobDemanda({
    conteiner,
    marcarAlarme: async (instante) => {
      estado.alarme = instante;
    },
  });
  const pedir = (caminho = '/api/x') => api.atender(new Request(`https://siena.test${caminho}`));

  // A plataforma: toca o alarme no horário, um de cada vez.
  async function avancar(ms: number) {
    const fim = Date.now() + ms;
    while (estado.alarme !== null && estado.alarme <= fim) {
      const instante = estado.alarme;
      await vi.advanceTimersByTimeAsync(Math.max(0, instante - Date.now()));
      estado.alarme = null;
      const fimDoAlarme = api.aoAlarme();
      await vi.advanceTimersByTimeAsync(1_000);
      await fimDoAlarme;
    }
    await vi.advanceTimersByTimeAsync(Math.max(0, fim - Date.now()));
  }
  return { api, estado, pedir, avancar };
}

beforeEach(() => {
  vi.useFakeTimers({ now: INICIO });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('API sob demanda', () => {
  it('liga uma vez para pedidos simultâneos e os entrega', async () => {
    const { estado, pedir } = montar();
    const respostas = await Promise.all([pedir('/api/a'), pedir('/api/b')]);
    expect(respostas.map((r) => r.status)).toEqual([200, 200]);
    expect(estado.ligacoes).toBe(1);
    expect(estado.pedidos.sort()).toEqual(['/api/a', '/api/b']);
  });

  it('dorme depois de 2 minutos parada e acorda antes do próximo lembrete', async () => {
    const { estado, pedir, avancar } = montar();
    await pedir();
    await avancar(OCIOSO_MS - 1_000);
    expect(estado.ligado).toBe(true);
    await avancar(5_000);
    expect(estado.ligado).toBe(false);
    expect(estado.paradas).toBe(1);
    expect(estado.alarme).toBe(estado.acordaEm - ANTECEDENCIA_MS);

    await avancar(estado.acordaEm - Date.now());
    expect(estado.ligado).toBe(true);
    expect(estado.ligacoes).toBe(2);

    // Feito o trabalho, ela volta a dormir sem ninguém abrir o app.
    estado.acordaEm += 24 * HORA;
    await avancar(OCIOSO_MS);
    expect(estado.ligado).toBe(false);
    expect(estado.alarme).toBe(estado.acordaEm - ANTECEDENCIA_MS);
  });

  it('continua ligada enquanto há uso, trabalho em curso ou lembrete perto', async () => {
    const { estado, pedir, avancar } = montar();
    for (let i = 0; i < 5; i++) {
      await pedir();
      await avancar(90_000);
    }
    expect(estado.ligacoes).toBe(1);

    estado.ocupada = true;
    await avancar(10 * 60_000);
    expect(estado.ligado).toBe(true);

    estado.ocupada = false;
    estado.acordaEm = Date.now() + OCIOSO_MS;
    await avancar(OCIOSO_MS);
    expect(estado.ligado).toBe(true);
    expect(estado.paradas).toBe(0);
  });

  it('não desliga no meio de um pedido demorado', async () => {
    const { estado, pedir, avancar } = montar();
    estado.demoraMs = 10 * 60_000;
    const resposta = pedir();
    await avancar(9 * 60_000);
    expect(estado.ligado).toBe(true);
    await avancar(2 * 60_000);
    expect((await resposta).status).toBe(200);
  });

  it('atende um pedido que chega durante o desligamento, ligando de novo', async () => {
    const { api, estado, pedir } = montar();
    await pedir();
    await vi.advanceTimersByTimeAsync(OCIOSO_MS);
    const alarme = api.aoAlarme();
    await vi.advanceTimersByTimeAsync(50);
    const resposta = pedir();
    await vi.advanceTimersByTimeAsync(1_000);
    await alarme;
    expect((await resposta).status).toBe(200);
    expect(estado.ligado).toBe(true);
    expect(estado.ligacoes).toBe(2);
    // O alarme do novo uso vale, não o do lembrete distante.
    expect(estado.alarme).toBeLessThanOrEqual(Date.now() + OCIOSO_MS);
  });

  it('força a parada quando a API ignora o aviso', async () => {
    const { api, estado, pedir } = montar();
    estado.ignoraSigterm = true;
    await pedir();
    await vi.advanceTimersByTimeAsync(OCIOSO_MS);
    const alarme = api.aoAlarme();
    await vi.advanceTimersByTimeAsync(20_000);
    await alarme;
    expect(estado.destruicoes).toBe(1);
  });

  it('com a API quebrada responde 503 e nunca fica sem alarme', async () => {
    const { api, estado, pedir } = montar();
    estado.quebrada = true;
    const resposta = pedir();
    await vi.advanceTimersByTimeAsync(41_000);
    expect((await resposta).status).toBe(503);

    for (let i = 0; i < 6; i++) {
      estado.alarme = null;
      const alarme = api.aoAlarme();
      await vi.advanceTimersByTimeAsync(60_000);
      await alarme;
      expect(estado.alarme).not.toBeNull();
      expect(estado.alarme! - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    }
    // Sem resposta por 3 vezes, ela é desligada para não gastar à toa.
    expect(estado.paradas).toBeGreaterThan(0);
  });
});

describe('porta de entrada', () => {
  const pedido = (caminho: string, cookie?: string) =>
    new Request(`https://siena.test${caminho}`, { headers: cookie ? { cookie } : {} });

  it('separa a API do site', () => {
    expect(ehDaApi('/api/auth/session')).toBe(true);
    expect(ehDaApi('/apito')).toBe(false);
    expect(ehDaApi('/interno/sono')).toBe(false);
  });

  it('responde sem ligar a API a quem não tem sessão', async () => {
    for (const caminho of ['/api/auth/session', '/api/atleta/inicio', '/api/.env']) {
      const resposta = responderNaBorda(pedido(caminho));
      expect(resposta?.status).toBe(401);
      expect(await resposta?.json()).toEqual({
        error: { code: 'unauthorized', message: 'sessão ausente ou expirada' },
      });
    }
    expect(responderNaBorda(pedido('/api/atleta/inicio', 'siena_sessao=; outro=1'))?.status).toBe(401);
    expect(responderNaBorda(pedido('/api/healthz'))?.status).toBe(200);
  });

  it('deixa passar quem tem sessão e quem está entrando', () => {
    expect(responderNaBorda(pedido('/api/atleta/inicio', 'a=1; siena_sessao=abc'))).toBeNull();
    for (const caminho of ['/api/auth/login', '/api/auth/google/start', '/api/cadastro/categorias']) {
      expect(responderNaBorda(pedido(caminho))).toBeNull();
    }
  });
});
