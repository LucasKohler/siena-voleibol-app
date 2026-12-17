'use client';

// Cliente Web Push do PWA, conforme o design D3. O módulo mantém o vínculo
// opaco da instalação e conversa com /api/push/... sempre na mesma origem.
// A permissão do navegador só é pedida por `ativarPushNoDispositivo`, chamado
// no gesto explícito; o registro do service worker é preparado fora dele.
//
// As leituras do servidor nunca devolvem endpoint ou chaves: o status é só
// { subscribed }. Endpoint e material da inscrição aparecem apenas no PUT que
// registra a inscrição no servidor, com o identificador opaco no cabeçalho
// X-Push-Installation.

export const CAMINHO_DA_CONFIGURACAO = '/api/push/config';
export const CAMINHO_DA_INSCRICAO = '/api/push/subscription';
export const CABECALHO_DA_INSTALACAO = 'X-Push-Installation';
export const CHAVE_DA_INSTALACAO = 'siena.push.installation';

const FORMATO_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORMATO_CHAVE_PUBLICA = /^[A-Za-z0-9_=-]{8,}$/;

export type ResultadoDaAtivacao =
  | 'inscrito'
  | 'negada'
  | 'dispensado'
  | 'sem-suporte'
  | 'incerta'
  | 'falha';
export type ResultadoDaDesativacao = 'desativado' | 'falha';
export type EstadoDoDispositivo =
  | 'disponivel'
  | 'ios-instalar'
  | 'ios-desatualizado'
  | 'sem-suporte';

// A leitura local distingue "não há inscrição" de "não foi possível ler".
// Confundir os dois faria a reconciliação apagar uma conta válida por uma
// falha transitória do navegador.
export type LeituraDaInscricaoLocal =
  | { estado: 'ok'; inscricao: PushSubscription | null }
  | { estado: 'erro' };

export type ResultadoDaReconciliacao =
  | 'sem-acao'
  | 'reconciliado'
  | 'falha-de-leitura'
  | 'falha-de-remocao';

// Guardado em memória para a mesma aba continuar coerente mesmo quando o
// localStorage está indisponível (modo privado, política do navegador).
let instalacaoEmMemoria: string | null = null;

function gerarUuid(): string {
  const criptografia =
    typeof globalThis.crypto === 'undefined' ? undefined : globalThis.crypto;
  if (criptografia !== undefined && typeof criptografia.randomUUID === 'function') {
    return criptografia.randomUUID().toLowerCase();
  }

  const bytes = new Uint8Array(16);
  if (
    criptografia !== undefined &&
    typeof criptografia.getRandomValues === 'function'
  ) {
    criptografia.getRandomValues(bytes);
  } else {
    for (let indice = 0; indice < bytes.length; indice += 1) {
      bytes[indice] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hexadecimal = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return [
    hexadecimal.slice(0, 8),
    hexadecimal.slice(8, 12),
    hexadecimal.slice(12, 16),
    hexadecimal.slice(16, 20),
    hexadecimal.slice(20),
  ].join('-');
}

// Identificador opaco da instalação: um UUID local estável, reutilizado em
// todas as requisições desta instalação e enviado só nas rotas de inscrição.
export function identificadorDaInstalacao(): string {
  if (instalacaoEmMemoria !== null) {
    return instalacaoEmMemoria;
  }

  try {
    const guardado = window.localStorage.getItem(CHAVE_DA_INSTALACAO);
    if (guardado !== null && FORMATO_UUID.test(guardado)) {
      instalacaoEmMemoria = guardado.toLowerCase();
      return instalacaoEmMemoria;
    }
  } catch {
    // Sem armazenamento local: o identificador vive só nesta aba.
  }

  const novo = gerarUuid();
  instalacaoEmMemoria = novo;
  try {
    window.localStorage.setItem(CHAVE_DA_INSTALACAO, novo);
  } catch {
    // A inscrição ainda funciona nesta aba; o vínculo se perde ao fechar.
  }
  return novo;
}

function cabecalhosDaInscricao(comConteudo: boolean): Record<string, string> {
  const cabecalhos: Record<string, string> = {
    [CABECALHO_DA_INSTALACAO]: identificadorDaInstalacao(),
  };
  if (comConteudo) {
    cabecalhos['Content-Type'] = 'application/json';
  }
  return cabecalhos;
}

export function temSuportePush(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  return (
    'serviceWorker' in navigator &&
    typeof globalThis.Notification !== 'undefined' &&
    typeof globalThis.PushManager !== 'undefined'
  );
}

export function estaInstalado(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const navegador = window.navigator as Navigator & { standalone?: boolean };
  if (navegador.standalone === true) {
    return true;
  }
  // `globalThis` cobre o navegador e os ambientes de teste, onde os recursos
  // são substituídos no objeto global.
  const consultarMidia =
    typeof globalThis.matchMedia === 'function'
      ? { funcao: globalThis.matchMedia, receptor: globalThis }
      : typeof window.matchMedia === 'function'
        ? { funcao: window.matchMedia, receptor: window }
        : null;
  if (consultarMidia !== null) {
    try {
      // O receiver precisa ser a janela/global onde matchMedia foi definido;
      // chamadas soltas podem falhar em implementações que usam `this`.
      if (
        consultarMidia.funcao.call(
          consultarMidia.receptor,
          '(display-mode: standalone)',
        ).matches
      ) {
        return true;
      }
    } catch {
      // matchMedia pode existir sem suportar a consulta; segue não instalado.
    }
  }
  return false;
}

// iOS e iPadOS 16.4+ só entregam Web Push no PWA instalado na Tela de
// Início. O estado é derivado sem bloquear A06/A22: quem não pode ativar
// recebe a orientação e continua usando a tela.
export function avaliarDispositivo(ambiente: {
  userAgent: string;
  plataforma: string;
  pontosDeToque: number;
  instalado: boolean;
  suporte: boolean;
}): EstadoDoDispositivo {
  const ehAppleMovel =
    /iPhone|iPad|iPod/i.test(ambiente.userAgent) ||
    ((/Macintosh/i.test(ambiente.userAgent) ||
      ambiente.plataforma === 'MacIntel') &&
      ambiente.pontosDeToque > 1);

  if (ehAppleMovel) {
    const versao = ambiente.userAgent.match(/OS (\d+)[._](\d+)/);
    if (versao !== null) {
      const maior = Number(versao[1]);
      const menor = Number(versao[2]);
      if (maior < 16 || (maior === 16 && menor < 4)) {
        return 'ios-desatualizado';
      }
    }
    // Na aba do Safari (mesmo 16.4+) não há Web Push utilizável: orientar a
    // instalação antes de olhar os recursos evita pedir permissão à toa.
    if (!ambiente.instalado) {
      return 'ios-instalar';
    }
    return ambiente.suporte ? 'disponivel' : 'sem-suporte';
  }

  return ambiente.suporte ? 'disponivel' : 'sem-suporte';
}

export function avaliarDispositivoAtual(): EstadoDoDispositivo {
  const navegador =
    typeof navigator === 'undefined'
      ? null
      : (navigator as Navigator & { maxTouchPoints?: number });
  return avaliarDispositivo({
    userAgent: navegador?.userAgent ?? '',
    plataforma: navegador?.platform ?? '',
    pontosDeToque: navegador?.maxTouchPoints ?? 0,
    instalado: estaInstalado(),
    suporte: temSuportePush(),
  });
}

// A chave pública VAPID chega em base64url; a API de inscrição do navegador
// espera bytes.
function converterChavePublica(chave: string): Uint8Array<ArrayBuffer> {
  const base64 = chave.replace(/-/g, '+').replace(/_/g, '/');
  const preenchimento =
    base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
  const binario = atob(base64 + preenchimento);
  // ArrayBuffer concreto: a API de inscrição não aceita um buffer genérico.
  const bytes = new Uint8Array(new ArrayBuffer(binario.length));
  for (let indice = 0; indice < binario.length; indice += 1) {
    bytes[indice] = binario.charCodeAt(indice);
  }
  return bytes;
}

// Lê a configuração pública. Ausência, configuração parcial e falha de rede
// viram null, e a interface segue funcional sem declarar o canal ativo.
export async function lerConfiguracaoPush(): Promise<string | null> {
  try {
    const resposta = await fetch(CAMINHO_DA_CONFIGURACAO, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (!resposta.ok) {
      return null;
    }
    const dados: unknown = await resposta.json().catch(() => null);
    if (dados === null || typeof dados !== 'object') {
      return null;
    }
    const registro = dados as Record<string, unknown>;
    if (registro.available !== true) {
      return null;
    }
    const chave =
      typeof registro.public_key === 'string' ? registro.public_key.trim() : '';
    return FORMATO_CHAVE_PUBLICA.test(chave) ? chave : null;
  } catch {
    return null;
  }
}

// Status da inscrição da instalação. Devolve null quando a leitura falha para
// que a interface não confunda falha com "não inscrito".
export async function lerInscricaoPush(): Promise<boolean | null> {
  try {
    const resposta = await fetch(CAMINHO_DA_INSCRICAO, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: cabecalhosDaInscricao(false),
    });
    if (!resposta.ok) {
      return null;
    }
    const dados: unknown = await resposta.json().catch(() => null);
    if (dados === null || typeof dados !== 'object') {
      return null;
    }
    const registro = dados as Record<string, unknown>;
    return typeof registro.subscribed === 'boolean'
      ? registro.subscribed
      : null;
  } catch {
    return null;
  }
}

// Lê o registro já existente sem criar nenhum. O registro em si pertence ao
// RegistrarSW global; o controle apenas espera o registro ativo, fora do
// clique.
async function obterRegistroExistente(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    if (typeof navigator.serviceWorker.getRegistration !== 'function') {
      return null;
    }
    return (await navigator.serviceWorker.getRegistration('/')) ?? null;
  } catch {
    return null;
  }
}

// Prepara o service worker fora do gesto. O registro em si pertence ao
// RegistrarSW global; aqui se espera o registro ativo, sem registrar no clique.
// O limite evita que uma instalação que nunca conclui deixe a tela presa em
// "verificando".
const LIMITE_DO_REGISTRO_MS = 10_000;

function registroAtivo(
  registro: ServiceWorkerRegistration | null,
): registro is ServiceWorkerRegistration {
  return registro !== null && Boolean(registro.active);
}

function aguardarRegistroAtivo(
  pronto: Promise<ServiceWorkerRegistration>,
): Promise<ServiceWorkerRegistration | null> {
  return new Promise((resolver) => {
    let concluido = false;
    const temporizador = setTimeout(() => {
      if (concluido) {
        return;
      }
      concluido = true;
      resolver(null);
    }, LIMITE_DO_REGISTRO_MS);
    const finalizar = (registro: ServiceWorkerRegistration | null) => {
      if (concluido) {
        return;
      }
      concluido = true;
      clearTimeout(temporizador);
      resolver(registro);
    };
    pronto.then(
      (registro) => finalizar(registro ?? null),
      () => finalizar(null),
    );
  });
}

export async function prepararRegistroDoServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }

  const existente = await obterRegistroExistente();
  if (registroAtivo(existente)) {
    return existente;
  }

  // Em desenvolvimento o RegistrarSW não registra: sem registro existente,
  // não há o que esperar. Um registro presente porém ainda inativo continua
  // aguardando o evento `ready` abaixo.
  if (existente === null && process.env.NODE_ENV !== 'production') {
    return null;
  }

  try {
    const pronto = await aguardarRegistroAtivo(navigator.serviceWorker.ready);
    return registroAtivo(pronto) ? pronto : null;
  } catch {
    return null;
  }
}

export async function lerInscricaoLocal(
  registro: ServiceWorkerRegistration,
): Promise<LeituraDaInscricaoLocal> {
  try {
    return {
      estado: 'ok',
      inscricao: (await registro.pushManager.getSubscription()) ?? null,
    };
  } catch {
    return { estado: 'erro' };
  }
}

// Remove somente o vínculo da instalação no servidor. Não toca no objeto de
// inscrição do navegador: é o caminho da reconciliação, que age depois de
// confirmar de novo que o navegador não fornece mais a inscrição.
export async function desvincularInscricaoNoServidor(): Promise<boolean> {
  try {
    const resposta = await fetch(CAMINHO_DA_INSCRICAO, {
      method: 'DELETE',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: cabecalhosDaInscricao(false),
    });
    return resposta.ok;
  } catch {
    return false;
  }
}

async function removerInscricaoLocal(inscricao: PushSubscription): Promise<void> {
  try {
    await inscricao.unsubscribe();
  } catch {
    // Melhor esforço: a interface não declara a inscrição confirmada.
  }
}

// Ativa a inscrição no gesto explícito. A chamada de permissão é a primeira
// espera da função, ainda dentro da ativação do usuário. O registro do
// service worker foi preparado fora do clique e chega pronto; esta função não
// registra nada.
export async function ativarPushNoDispositivo(entrada: {
  chavePublica: string;
  aprovacao: boolean;
  registro: ServiceWorkerRegistration | null;
}): Promise<ResultadoDaAtivacao> {
  if (!temSuportePush()) {
    return 'sem-suporte';
  }

  let permissao = globalThis.Notification.permission;
  if (permissao !== 'granted') {
    if (permissao === 'denied') {
      return 'negada';
    }
    try {
      permissao = await Notification.requestPermission();
    } catch {
      return 'falha';
    }
  }
  // Fechar o prompt sem escolher devolve "default": não é consentimento nem
  // bloqueio persistente, então o gesto continua disponível para outra
  // tentativa e nenhuma inscrição é criada.
  if (permissao === 'denied') {
    return 'negada';
  }
  if (permissao !== 'granted') {
    return 'dispensado';
  }

  const registro = entrada.registro;
  if (registro === null) {
    return 'falha';
  }

  let inscricao: PushSubscription | null = null;
  let criadaAgora = false;
  let corpo: string;
  try {
    inscricao = await registro.pushManager.getSubscription();
    if (inscricao === null) {
      inscricao = await registro.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: converterChavePublica(entrada.chavePublica),
      });
      criadaAgora = true;
    }

    const dados = inscricao.toJSON();
    const endpoint = typeof dados.endpoint === 'string' ? dados.endpoint : '';
    const p256dh =
      typeof dados.keys?.p256dh === 'string' ? dados.keys.p256dh : '';
    const auth = typeof dados.keys?.auth === 'string' ? dados.keys.auth : '';
    if (endpoint === '' || p256dh === '' || auth === '') {
      if (criadaAgora) {
        await removerInscricaoLocal(inscricao);
      }
      return 'falha';
    }

    corpo = JSON.stringify({
      endpoint,
      keys: { p256dh, auth },
      approval: entrada.aprovacao,
    });
  } catch {
    // Falha de leitura ou de criação local: nada foi enviado ao servidor.
    // Só remove o que este clique criou; uma inscrição anterior é preservada.
    if (criadaAgora && inscricao !== null) {
      await removerInscricaoLocal(inscricao);
    }
    return 'falha';
  }

  let resposta: Response;
  try {
    resposta = await fetch(CAMINHO_DA_INSCRICAO, {
      method: 'PUT',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: cabecalhosDaInscricao(true),
      body: corpo,
    });
  } catch {
    // Sem resposta não há como saber se o servidor gravou. A inscrição local
    // permanece para uma repetição idempotente do gesto.
    return 'incerta';
  }

  if (resposta.status >= 500) {
    // Um 5xx de transporte/Next também pode ocorrer depois de a gravação
    // chegar ao servidor; preserva a inscrição para retry idempotente.
    return 'incerta';
  }

  if (!resposta.ok) {
    // Rejeição definitiva: a inscrição criada neste clique não fica órfã.
    // Uma inscrição que já existia é preservada, pois pode estar válida.
    if (criadaAgora && inscricao !== null) {
      await removerInscricaoLocal(inscricao);
    }
    return 'falha';
  }
  return 'inscrito';
}

// Desativa primeiro no servidor e depois remove a inscrição local, para que a
// interface só confirme a saída depois de o envio parar. Uma falha no DELETE
// não altera a inscrição local: o controle oferece repetir a desativação.
export async function desativarPushNoDispositivo(
  registroPreparado?: ServiceWorkerRegistration | null,
): Promise<ResultadoDaDesativacao> {
  if (!(await desvincularInscricaoNoServidor())) {
    return 'falha';
  }

  try {
    const registro =
      registroPreparado ?? (await obterRegistroExistente());
    if (registro !== null) {
      const inscricao = await registro.pushManager.getSubscription();
      if (inscricao !== null) {
        await inscricao.unsubscribe();
      }
    }
  } catch {
    // O servidor já parou o envio; a limpeza local é melhor esforço.
  }
  return 'desativado';
}

// Reconcilia uma observação de que o navegador não fornece mais a inscrição.
// Relê o estado local imediatamente antes de agir, para não invalidar o
// servidor por uma leitura antiga, e usa apenas o DELETE no servidor. Uma
// falha em qualquer etapa deixa a conta intacta para nova verificação.
export async function reconciliarInscricao(entrada: {
  lerLocal: () => Promise<LeituraDaInscricaoLocal>;
  removerNoServidor: () => Promise<boolean>;
}): Promise<ResultadoDaReconciliacao> {
  const leitura = await entrada.lerLocal();
  if (leitura.estado === 'erro') {
    return 'falha-de-leitura';
  }
  if (leitura.inscricao !== null) {
    return 'sem-acao';
  }
  return (await entrada.removerNoServidor())
    ? 'reconciliado'
    : 'falha-de-remocao';
}

// medição do CI, descartar
