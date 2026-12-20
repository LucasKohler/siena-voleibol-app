// Provedor OAuth/OIDC local de teste do E2E (tarefa 3.2), descartável e
// só loopback: autorização, token e JWKS sintéticos para a API Go desta
// execução exercitar a validação real do fluxo Google (PKCE S256, state
// e nonce de uso único, assinatura RS256, emissor, audiência e e-mail
// verificado) sem credencial, conta ou rede externa. O runner
// (scripts/testar-e2e.ps1 -ProvedorOAuthLocal) sobe este processo com
// chave RSA efêmera por execução, cliente e segredo sintéticos da
// execução e o callback exato do app; o processo morre com a execução.
//
// Configuração pelo ambiente desta execução:
//   SIENA_E2E_OAUTH_ADDR            host:porta de loopback (obrigatório)
//   SIENA_E2E_OAUTH_ISSUER          emissor do ID token (padrão: a base)
//   SIENA_E2E_OAUTH_CLIENT_ID       cliente esperado (padrão sintético)
//   SIENA_E2E_OAUTH_CLIENT_SECRET   segredo do cliente (obrigatório)
//   SIENA_E2E_OAUTH_REDIRECT_URI    callback exato aceito na autorização
//
// Fronteira de controle consumida pela suíte congelada 3.1:
//   PUT /identidade { sub, email, nome, email_verificado?, cenario? }
//     cenario "valido" (padrão): ID token íntegro para a identidade.
//     cenario "token_invalido": ID token assinado com a segunda chave
//       efêmera, fora do JWKS publicado — a API deve rejeitar.
//   Qualquer seleção fora disso é recusada com 400, sem identidade nova
//   e sem desvio silencioso para um cenário diferente.
//
// Logs e erros nunca incluem código, token, segredo, desafio ou a
// identidade definida: só o endereço de loopback e códigos genéricos.

import { createHash, createSign, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

const LIMITE_CORPO = 16384;
const CAMINHO_RETORNO = '/api/auth/google/callback';
const KID = 'chave-efemera-e2e-1';
const CENARIOS = new Set(['valido', 'token_invalido']);
const CAMPOS_IDENTIDADE = new Set(['sub', 'email', 'nome', 'email_verificado', 'cenario']);

function ehLoopback(host) {
  const nome = String(host).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (nome === 'localhost' || nome === '::1') return true;
  const ip = net.isIP(nome);
  return ip === 4 && nome.startsWith('127.');
}

function enderecoDeLoopback(valor) {
  const texto = String(valor ?? '').trim();
  const corte = texto.lastIndexOf(':');
  if (corte <= 0) return null;
  const host = texto.slice(0, corte).replace(/^\[|\]$/g, '');
  const porta = Number(texto.slice(corte + 1));
  if (!ehLoopback(host) || !Number.isInteger(porta) || porta < 1 || porta > 65535) return null;
  return { host: host.toLowerCase() === 'localhost' ? '127.0.0.1' : host, porta };
}

const escuta = enderecoDeLoopback(process.env.SIENA_E2E_OAUTH_ADDR);
if (!escuta) {
  console.error('SIENA_E2E_OAUTH_ADDR inválido: informe host:porta de loopback da execução');
  process.exit(2);
}

const emissorCru = String(process.env.SIENA_E2E_OAUTH_ISSUER ?? `http://${process.env.SIENA_E2E_OAUTH_ADDR}`).trim().replace(/\/+$/, '');
let emissor;
try {
  const url = new URL(emissorCru);
  if (url.protocol !== 'http:' || !ehLoopback(url.hostname) || url.username || url.password || url.search || url.hash) {
    throw new Error('emissor fora do loopback');
  }
  emissor = url.origin;
} catch {
  console.error('SIENA_E2E_OAUTH_ISSUER inválido: informe a origem HTTP de loopback do provedor');
  process.exit(2);
}

const clienteIdEsperado = String(process.env.SIENA_E2E_OAUTH_CLIENT_ID ?? 'siena-e2e-oauth-cliente.invalid').trim();
const clienteSegredoEsperado = String(process.env.SIENA_E2E_OAUTH_CLIENT_SECRET ?? '');
if (!clienteSegredoEsperado) {
  console.error('SIENA_E2E_OAUTH_CLIENT_SECRET ausente: o runner entrega o segredo sintético da execução');
  process.exit(2);
}
const retornoEsperado = String(process.env.SIENA_E2E_OAUTH_REDIRECT_URI ?? '').trim();

// Chaves efêmeras da execução: a publicada no JWKS e a estranha, usada
// só no cenário token_invalido para a API rejeitar a assinatura.
const chave = generateKeyPairSync('rsa', { modulusLength: 2048 });
const chaveEstranha = generateKeyPairSync('rsa', { modulusLength: 2048 });
const chavePublicaJwk = chave.publicKey.export({ format: 'jwk' });

let identidadePendente = null;
const codigos = new Map();

function igualEmSegredo(a, b) {
  const esquerdo = Buffer.from(String(a));
  const direito = Buffer.from(String(b));
  return esquerdo.length === direito.length && timingSafeEqual(esquerdo, direito);
}

function responderJson(res, status, corpo) {
  const dados = JSON.stringify(corpo);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(dados);
}

function responderErro(res, status, codigo, descricao) {
  responderJson(res, status, { error: codigo, error_description: descricao });
}

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    const partes = [];
    let total = 0;
    req.on('data', (pedaco) => {
      total += pedaco.length;
      if (total > LIMITE_CORPO) {
        reject(new Error('corpo acima do limite'));
        req.destroy();
        return;
      }
      partes.push(pedaco);
    });
    req.on('end', () => resolve(Buffer.concat(partes).toString('utf8')));
    req.on('error', reject);
  });
}

function remotoEhLoopback(req) {
  const remoto = String(req.socket?.remoteAddress ?? '');
  const host = remoto.startsWith('::ffff:') ? remoto.slice(7) : remoto;
  return host === '127.0.0.1' || host === '::1';
}

function retornoAceito(valor) {
  if (retornoEsperado) return valor === retornoEsperado;
  try {
    const url = new URL(valor);
    return url.protocol === 'http:' && ehLoopback(url.hostname) && !url.username && !url.password &&
      url.pathname === CAMINHO_RETORNO && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function clienteConfere(req, parametros) {
  let id = parametros.get('client_id') ?? '';
  let segredo = parametros.get('client_secret') ?? '';
  const autorizacao = String(req.headers.authorization ?? '');
  if (autorizacao.startsWith('Basic ')) {
    const decodificado = Buffer.from(autorizacao.slice(6), 'base64').toString('utf8');
    const corte = decodificado.indexOf(':');
    if (corte >= 0) {
      if (!id) id = decodificado.slice(0, corte);
      if (!segredo) segredo = decodificado.slice(corte + 1);
    }
  }
  return id === clienteIdEsperado && igualEmSegredo(segredo, clienteSegredoEsperado);
}

function limparExpirados() {
  const agora = Date.now();
  for (const [codigo, registro] of codigos) {
    if (registro.expiraEm <= agora) codigos.delete(codigo);
  }
}

function assinarIdToken(registro) {
  const agora = Math.floor(Date.now() / 1000);
  const cabecalho = Buffer.from(JSON.stringify({ alg: 'RS256', kid: KID, typ: 'JWT' })).toString('base64url');
  const reivindicacoes = {
    iss: emissor,
    aud: registro.clienteId,
    sub: registro.identidade.sub,
    email: registro.identidade.email,
    email_verified: registro.identidade.email_verificado,
    name: registro.identidade.nome,
    nonce: registro.nonce,
    iat: agora,
    exp: agora + 300,
  };
  const corpo = Buffer.from(JSON.stringify(reivindicacoes)).toString('base64url');
  const entrada = `${cabecalho}.${corpo}`;
  const chaveDeAssinatura = registro.identidade.cenario === 'token_invalido' ? chaveEstranha.privateKey : chave.privateKey;
  const assinatura = createSign('RSA-SHA256').update(entrada).sign(chaveDeAssinatura);
  return `${entrada}.${assinatura.toString('base64url')}`;
}

async function tratarIdentidade(req, res) {
  if (req.method !== 'PUT') {
    responderErro(res, 405, 'metodo_nao_permitido', 'use PUT para definir a identidade do próximo fluxo');
    return;
  }
  if (!remotoEhLoopback(req)) {
    responderErro(res, 403, 'fora_do_loopback', 'o controle do provedor só aceita conexões de loopback');
    return;
  }
  const texto = await lerCorpo(req);
  let corpo = null;
  try {
    corpo = JSON.parse(texto);
  } catch {
    corpo = null;
  }
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) {
    responderErro(res, 400, 'corpo_invalido', 'informe um objeto JSON de identidade');
    return;
  }
  for (const campo of Object.keys(corpo)) {
    if (!CAMPOS_IDENTIDADE.has(campo)) {
      responderErro(res, 400, 'campo_desconhecido', 'a identidade aceita só sub, email, nome, email_verificado e cenario');
      return;
    }
  }
  const sub = typeof corpo.sub === 'string' ? corpo.sub.trim() : '';
  const email = typeof corpo.email === 'string' ? corpo.email.trim() : '';
  const nome = typeof corpo.nome === 'string' ? corpo.nome.trim() : '';
  if (!sub || sub.length > 512 || !nome || nome.length > 512 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    responderErro(res, 400, 'identidade_invalida', 'sub, email e nome sintéticos são obrigatórios');
    return;
  }
  if ('email_verificado' in corpo && typeof corpo.email_verificado !== 'boolean') {
    responderErro(res, 400, 'identidade_invalida', 'email_verificado precisa ser booleano quando presente');
    return;
  }
  const cenario = 'cenario' in corpo ? corpo.cenario : 'valido';
  if (typeof cenario !== 'string' || !CENARIOS.has(cenario)) {
    responderErro(res, 400, 'cenario_invalido', 'cenario precisa ser valido ou token_invalido');
    return;
  }
  identidadePendente = {
    sub,
    email,
    nome,
    email_verificado: 'email_verificado' in corpo ? corpo.email_verificado : true,
    cenario,
  };
  responderJson(res, 200, { ok: true });
}

function tratarAutorizacao(req, res, url) {
  limparExpirados();
  if (req.method !== 'GET') {
    responderErro(res, 405, 'metodo_nao_permitido', 'a autorização usa GET');
    return;
  }
  if (!identidadePendente) {
    responderErro(res, 400, 'identidade_nao_definida', 'defina a identidade do próximo fluxo antes de autorizar');
    return;
  }
  const consulta = url.searchParams;
  const retorno = consulta.get('redirect_uri') ?? '';
  const escopos = String(consulta.get('scope') ?? '').split(/\s+/).filter(Boolean);
  if (consulta.get('response_type') !== 'code') {
    responderErro(res, 400, 'response_type_nao_suportado', 'o provedor só aprova o fluxo code');
    return;
  }
  if ((consulta.get('client_id') ?? '') !== clienteIdEsperado) {
    responderErro(res, 400, 'invalid_client', 'cliente do fluxo não é o cliente desta execução');
    return;
  }
  if (!retornoAceito(retorno)) {
    responderErro(res, 400, 'redirect_uri_invalido', 'o retorno do fluxo precisa ser o callback exato do app');
    return;
  }
  const state = consulta.get('state') ?? '';
  const nonce = consulta.get('nonce') ?? '';
  if (!state || !nonce) {
    responderErro(res, 400, 'fluxo_invalido', 'a autorização precisa de state e nonce');
    return;
  }
  const desafio = consulta.get('code_challenge') ?? '';
  if (!desafio || consulta.get('code_challenge_method') !== 'S256') {
    responderErro(res, 400, 'pkce_invalido', 'a autorização precisa de PKCE S256');
    return;
  }
  if (!escopos.includes('openid')) {
    responderErro(res, 400, 'escopo_invalido', 'a autorização precisa do escopo openid');
    return;
  }
  const codigo = randomBytes(32).toString('base64url');
  codigos.set(codigo, {
    identidade: { ...identidadePendente },
    clienteId: clienteIdEsperado,
    redirectUri: retorno,
    nonce,
    desafio,
    expiraEm: Date.now() + 5 * 60 * 1000,
    usado: false,
  });
  const destino = new URL(retorno);
  destino.searchParams.set('code', codigo);
  destino.searchParams.set('state', state);
  res.writeHead(302, { location: destino.toString(), 'cache-control': 'no-store' });
  res.end();
}

async function tratarToken(req, res) {
  if (req.method !== 'POST') {
    responderErro(res, 405, 'metodo_nao_permitido', 'o token usa POST');
    return;
  }
  const texto = await lerCorpo(req);
  const parametros = new URLSearchParams(texto);
  const registro = codigos.get(parametros.get('code') ?? '');
  if (!registro) {
    responderErro(res, 400, 'invalid_grant', 'código desconhecido ou já expirado');
    return;
  }
  // Código de uso único: a primeira apresentação o consome, tenha ela
  // sucesso ou não nas conferências seguintes.
  if (registro.usado) {
    responderErro(res, 400, 'invalid_grant', 'código já utilizado');
    return;
  }
  registro.usado = true;
  if (registro.expiraEm <= Date.now()) {
    responderErro(res, 400, 'invalid_grant', 'código expirado');
    return;
  }
  if (parametros.get('grant_type') !== 'authorization_code') {
    responderErro(res, 400, 'grant_type_nao_suportado', 'o provedor só troca authorization_code');
    return;
  }
  if (!clienteConfere(req, parametros)) {
    responderErro(res, 400, 'invalid_client', 'credenciais do cliente não conferem');
    return;
  }
  const retorno = parametros.get('redirect_uri') ?? '';
  if (retorno !== registro.redirectUri || (retornoEsperado && retorno !== retornoEsperado)) {
    responderErro(res, 400, 'invalid_grant', 'o retorno da troca precisa ser o callback exato do fluxo');
    return;
  }
  const verificador = parametros.get('code_verifier') ?? '';
  if (!verificador) {
    responderErro(res, 400, 'invalid_grant', 'a troca precisa do verificador PKCE');
    return;
  }
  const soma = createHash('sha256').update(verificador).digest('base64url');
  if (!igualEmSegredo(soma, registro.desafio)) {
    responderErro(res, 400, 'invalid_grant', 'o verificador PKCE não confere com o desafio do fluxo');
    return;
  }
  responderJson(res, 200, {
    access_token: randomBytes(32).toString('base64url'),
    token_type: 'Bearer',
    expires_in: 3600,
    id_token: assinarIdToken(registro),
  });
}

const servidor = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/healthz' && req.method === 'GET') {
      responderJson(res, 200, { ok: true });
    } else if (url.pathname === '/.well-known/openid-configuration' && req.method === 'GET') {
      responderJson(res, 200, {
        issuer: emissor,
        authorization_endpoint: `${emissor}/authorize`,
        token_endpoint: `${emissor}/token`,
        jwks_uri: `${emissor}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      });
    } else if (url.pathname === '/jwks' && req.method === 'GET') {
      responderJson(res, 200, {
        keys: [{ kty: 'RSA', kid: KID, use: 'sig', alg: 'RS256', n: chavePublicaJwk.n, e: chavePublicaJwk.e }],
      });
    } else if (url.pathname === '/identidade') {
      await tratarIdentidade(req, res);
    } else if (url.pathname === '/authorize') {
      tratarAutorizacao(req, res, url);
    } else if (url.pathname === '/token') {
      await tratarToken(req, res);
    } else {
      responderErro(res, 404, 'nao_encontrado', 'rota desconhecida do provedor local');
    }
  } catch {
    if (!res.headersSent) {
      responderErro(res, 500, 'erro_interno', 'o provedor local falhou; ver o log do runner');
    } else {
      res.end();
    }
  }
});

servidor.on('error', () => {
  console.error('o provedor OAuth local não pôde escutar no endereço da execução');
  process.exit(1);
});

servidor.listen(escuta.porta, escuta.host, () => {
  console.log(`provedor OAuth local escutando em ${emissor} (loopback, chave efêmera)`);
});
