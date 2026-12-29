// Liga a API só quando há pedido ou trabalho agendado e a desliga quando ela
// fica parada. Aqui mora só a regra, sem tipos da Cloudflare, para ser testada
// com um contêiner falso; worker.ts faz a ligação com a plataforma.

const SEGUNDO = 1_000;
const MINUTO = 60 * SEGUNDO;

/** Tempo sem pedidos até desligar. Cada visita custa ao menos isto de contêiner. */
export const OCIOSO_MS = 2 * MINUTO;
/** Segurança se o alarme falhar: a plataforma desliga o contêiner esquecido. */
export const INATIVIDADE_MAXIMA_MS = 10 * MINUTO;
/** Liga um pouco antes do instante devido, para o lembrete sair na hora. */
export const ANTECEDENCIA_MS = 20 * SEGUNDO;

const RECONFERIR_MS = 30 * SEGUNDO;
const PRAZO_PARA_LIGAR_MS = 40 * SEGUNDO;
// A API espera até 10 s pelos pedidos em curso antes de sair.
const PRAZO_PARA_DESLIGAR_MS = 15 * SEGUNDO;
const PRAZO_DO_SONO_MS = 10 * SEGUNDO;
const MAIOR_ESPERA_APOS_FALHA_MS = 15 * MINUTO;
const SIGTERM = 15;

export type Conteiner = {
  readonly running: boolean;
  ligar(): Promise<void>;
  signal(sinal: number): void;
  monitor(): Promise<void>;
  destroy(): Promise<void>;
  /** Pedido direto à porta da API. */
  pedir(pedido: Request): Promise<Response>;
};

export type Ambiente = {
  conteiner: Conteiner;
  /** Um único alarme durável; marcar de novo substitui o anterior. */
  marcarAlarme(instante: number): Promise<void>;
};

type RespostaDoSono = { ocupada: boolean; acorda_em?: string };

const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ApiSobDemanda {
  private emAndamento = 0;
  private ultimoUso = 0;
  private alarmeEm: number | null = null;
  private pronta = false;
  private ligando: Promise<void> | null = null;
  private desligando: Promise<void> | null = null;
  private falhas = 0;

  constructor(private readonly ambiente: Ambiente) {}

  async atender(pedido: Request): Promise<Response> {
    this.emAndamento++;
    this.ultimoUso = Date.now();
    try {
      await this.garantirAlarme(this.ultimoUso + OCIOSO_MS);
      await this.ligar();
      return await this.ambiente.conteiner.pedir(pedido);
    } catch (erro) {
      console.error('API indisponível', erro);
      return Response.json(
        { error: { code: 'unavailable', message: 'serviço temporariamente indisponível' } },
        { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '5' } },
      );
    } finally {
      this.emAndamento--;
      this.ultimoUso = Date.now();
    }
  }

  /** O alarme tocou: liga a API para o trabalho devido ou decide se ela dorme. */
  async aoAlarme(): Promise<void> {
    this.alarmeEm = null;
    try {
      const reconferirEm = await this.revisar();
      this.falhas = 0;
      if (reconferirEm !== null) {
        await this.garantirAlarme(reconferirEm);
      }
    } catch (erro) {
      // Sem um próximo alarme os lembretes parariam até alguém abrir o app.
      this.falhas++;
      console.error('falha ao revisar a API', erro);
      if (this.falhas >= 3 && this.emAndamento === 0 && this.ambiente.conteiner.running) {
        await this.desligar().catch((falha) => console.error('falha ao desligar a API', falha));
      }
      const espera = Math.min(MINUTO * 2 ** (this.falhas - 1), MAIOR_ESPERA_APOS_FALHA_MS);
      await this.garantirAlarme(Date.now() + espera);
    }
  }

  /** Devolve quando olhar de novo, ou null se o alarme já ficou marcado. */
  private async revisar(): Promise<number | null> {
    if (!this.ambiente.conteiner.running || this.desligando) {
      await this.ligar();
      return Date.now() + RECONFERIR_MS;
    }
    if (this.emUso()) {
      return this.fimDoUso();
    }

    const sono = await this.consultarSono();
    const agora = Date.now();
    if (sono.ocupada || !sono.acorda_em) {
      return agora + RECONFERIR_MS;
    }
    const devido = Date.parse(sono.acorda_em);
    if (Number.isNaN(devido)) {
      throw new Error('a API devolveu um instante inválido');
    }
    // Perto da hora não vale desligar: ela mesma faz o trabalho e dorme depois.
    if (devido - agora < OCIOSO_MS) {
      return Math.max(devido, agora) + RECONFERIR_MS;
    }

    // O alarme é marcado antes de desligar: uma queda no meio não perde o lembrete.
    await this.garantirAlarme(devido - ANTECEDENCIA_MS);
    if (this.emUso()) {
      return this.fimDoUso();
    }
    await this.desligar();
    return null;
  }

  private emUso(): boolean {
    return this.emAndamento > 0 || Date.now() - this.ultimoUso < OCIOSO_MS;
  }

  private fimDoUso(): number {
    return Math.max(this.ultimoUso + OCIOSO_MS, Date.now() + RECONFERIR_MS);
  }

  /** Só adianta o alarme: o mais cedo sempre vale, e acordar à toa é inofensivo. */
  private async garantirAlarme(instante: number): Promise<void> {
    if (this.alarmeEm !== null && this.alarmeEm <= instante) {
      return;
    }
    const anterior = this.alarmeEm;
    this.alarmeEm = instante;
    try {
      await this.ambiente.marcarAlarme(instante);
    } catch (erro) {
      this.alarmeEm = anterior;
      throw erro;
    }
  }

  private async ligar(): Promise<void> {
    while (this.desligando) {
      await this.desligando.catch(() => undefined);
    }
    if (this.pronta && this.ambiente.conteiner.running) {
      return;
    }
    this.ligando ??= this.iniciar().finally(() => {
      this.ligando = null;
    });
    await this.ligando;
  }

  private async iniciar(): Promise<void> {
    const { conteiner } = this.ambiente;
    this.pronta = false;
    if (!conteiner.running) {
      await conteiner.ligar();
    }
    const limite = Date.now() + PRAZO_PARA_LIGAR_MS;
    let ultimaFalha: unknown;
    while (Date.now() < limite) {
      try {
        const resposta = await conteiner.pedir(
          new Request('http://api/api/healthz', { signal: AbortSignal.timeout(PRAZO_DO_SONO_MS) }),
        );
        await resposta.body?.cancel();
        if (resposta.ok) {
          this.pronta = true;
          return;
        }
        ultimaFalha = `respondeu ${resposta.status}`;
      } catch (erro) {
        // A porta ainda não abriu.
        ultimaFalha = erro;
      }
      if (!conteiner.running) {
        throw new Error('a API parou ao iniciar');
      }
      await esperar(200);
    }
    throw new Error(`a API não respondeu a tempo ao iniciar: ${String(ultimaFalha)}`);
  }

  private async consultarSono(): Promise<RespostaDoSono> {
    const resposta = await this.ambiente.conteiner.pedir(
      new Request('http://api/interno/sono', { signal: AbortSignal.timeout(PRAZO_DO_SONO_MS) }),
    );
    if (!resposta.ok) {
      throw new Error(`consulta do sono respondeu ${resposta.status}`);
    }
    return resposta.json();
  }

  private async desligar(): Promise<void> {
    this.desligando ??= this.parar().finally(() => {
      this.desligando = null;
    });
    await this.desligando;
  }

  private async parar(): Promise<void> {
    const { conteiner } = this.ambiente;
    this.pronta = false;
    const saiu = conteiner.monitor().catch(() => undefined);
    conteiner.signal(SIGTERM);
    await Promise.race([saiu, esperar(PRAZO_PARA_DESLIGAR_MS)]);
    if (conteiner.running) {
      await conteiner.destroy();
    }
  }
}
