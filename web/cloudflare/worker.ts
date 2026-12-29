import { DurableObject } from 'cloudflare:workers';
import site from '../.open-next/worker.js';
import { ApiSobDemanda, INATIVIDADE_MAXIMA_MS } from './api-sob-demanda';
import { ehDaApi, responderNaBorda } from './porta-de-entrada';

const PORTA = 8080;

// O que a API recebe do Worker: segredos (`wrangler secret put`) e `vars`.
const VARIAVEIS_DA_API = [
  'DATABASE_URL',
  'SIENA_WEB_ORIGIN',
  'SIENA_GOOGLE_CLIENT_ID',
  'SIENA_GOOGLE_CLIENT_SECRET',
  'SIENA_PUSH_VAPID_PUBLIC_KEY',
  'SIENA_PUSH_VAPID_PRIVATE_KEY',
  'SIENA_PUSH_VAPID_CONTACT',
  'SIENA_PUSH_PROVIDERS',
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'S3_BACKUP_BUCKET',
] as const;

type Env = {
  API: DurableObjectNamespace<Api>;
} & Partial<Record<(typeof VARIAVEIS_DA_API)[number], string>>;

/** Uma única instância: o contêiner da API e o alarme que o acorda. */
export class Api extends DurableObject<Env> {
  private readonly api: ApiSobDemanda;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const conteiner = ctx.container;
    if (!conteiner) {
      throw new Error('contêiner da API não configurado');
    }
    // O limite não sobrevive a um reinício do objeto com o contêiner ligado.
    if (conteiner.running) {
      ctx.waitUntil(conteiner.setInactivityTimeout(INATIVIDADE_MAXIMA_MS));
    }

    this.api = new ApiSobDemanda({
      marcarAlarme: (instante) => ctx.storage.setAlarm(instante),
      conteiner: {
        get running() {
          return conteiner.running;
        },
        async ligar() {
          conteiner.start({
            image: conteiner.images.base,
            instance: 'lite',
            enableInternet: true,
            env: variaveisDaApi(env),
          });
          await conteiner.setInactivityTimeout(INATIVIDADE_MAXIMA_MS);
        },
        signal: (sinal) => conteiner.signal(sinal),
        monitor: () => conteiner.monitor(),
        destroy: () => conteiner.destroy(),
        pedir(pedido) {
          const endereco = new URL(pedido.url);
          endereco.protocol = 'http:';
          // A porta é obtida a cada pedido: a que foi obtida com o contêiner
          // desligado não alcança o que é ligado depois.
          // manual: os redirecionamentos do login com Google vão ao navegador.
          return conteiner.getTcpPort(PORTA).fetch(new Request(endereco, pedido), { redirect: 'manual' });
        },
      },
    });
  }

  fetch(pedido: Request): Promise<Response> {
    return this.api.atender(pedido);
  }

  alarm(): Promise<void> {
    return this.api.aoAlarme();
  }
}

function variaveisDaApi(env: Env): Record<string, string> {
  const variaveis: Record<string, string> = {};
  for (const nome of VARIAVEIS_DA_API) {
    const valor = env[nome];
    if (valor) {
      variaveis[nome] = valor;
    }
  }
  return variaveis;
}

export default {
  async fetch(pedido, env, ctx) {
    if (!ehDaApi(new URL(pedido.url).pathname)) {
      // O site consulta a sessão pelo próprio endereço público, que cai aqui.
      return site.fetch(pedido, { ...env, API_URL: env.SIENA_WEB_ORIGIN }, ctx);
    }
    // Leste dos EUA, perto do banco: a Cloudflare não tem objetos na América do Sul.
    return responderNaBorda(pedido) ?? env.API.getByName('api', { locationHint: 'enam' }).fetch(pedido);
  },
} satisfies ExportedHandler<Env>;
