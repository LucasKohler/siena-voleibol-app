#!/usr/bin/env node
// Gerador do índice HTML e do ZIP portátil de evidências E2E (tarefa 7.4).
//
// Consome um ou mais pacotes sanitizados produzidos pelo runner
// (relatorio-execucao.json, relatorio-playwright.json, matriz-relatorio.json,
// logs/ e falhas/ — o formato da 7.2), a matriz de cobertura atual
// (web/e2e/matriz/cobertura) e o registro de homologação
// (docs/homologacao-e2e.md). Gera uma pasta navegável com:
//   index.html              índice por resumo, execução, tela, jornada/lote,
//                           cenário, lacunas, homologação e divergências
//   indice-dados.json       o mesmo conteúdo em dados para 7.5/7.6
//   verificacao.json        checagens de links, contagens e sanitização
//   homologacao-registro.md cópia sanitizada do registro de homologação
//   evidencias/execucoes/   relatórios, logs e falhas sanitizadas por execução
//
// Status: a execução é classificada em aprovado/falha/bloqueado/não executado
// e o aceite em aceito/parcial/homologação pendente/falha/bloqueado/não
// executado/lacuna. Vínculo com observação (parcial) e contrato local de
// integração externa nunca viram aceite; resultados conflitantes entre
// execuções/navegadores permanecem no histórico e prevalecem para o pior caso.
//
// Uso:
//   node scripts/e2e/relatorio.mjs --execucao <pacote> [--execucao <pacote> ...]
//        --saida <pasta> [--zip <arquivo.zip>] [--raiz <repo>]
//        [--matriz <pasta-cobertura>] [--homologacao <arquivo.md>]
//   node scripts/e2e/relatorio.mjs --conferir <pasta-extraida>
//   node scripts/e2e/relatorio.mjs --extrair <arquivo.zip> <pasta-destino>
//
// O ZIP é gravado por padrão ao lado da pasta: <saida>.zip (nunca dentro do
// pacote). O gerador recusa destino que seja a raiz do volume ou que contenha
// o repositório; toda evidência copiada é lida apenas de arquivos regulares,
// sanitizada e recolhida em caminhos relativos (sem links absolutos nem
// saídas brutas: traces/vídeos/HTML bruto/zip não entram no pacote).

import { createHash } from 'node:crypto';
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

import { inventarioTelas, lerMatriz, slug } from '../../web/e2e/matriz/gerar.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url)); // scripts/e2e
const RAIZ_PADRAO = resolve(AQUI, '..', '..');
const DATA_GERACAO = new Date().toISOString();

const EXT_TEXTO = new Set(['.json', '.txt', '.log', '.md']);
const EXT_IMAGEM = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const EXT_PERMITIDAS = new Set([...EXT_TEXTO, ...EXT_IMAGEM]);
const EXT_PROIBIDAS = new Set(['.zip', '.webm', '.mp4', '.html', '.htm', '.trace']);

const STATUS_FALHA = new Set(['failed', 'timedout', 'timedout', 'interrupted', 'error', 'errored']);

// Exceções de aceite da tarefa 7.5: única autorização estruturada na tabela
// da seção "Exceções de aceite 7.5 autorizadas" de docs/homologacao-e2e.md.
// Só os dois códigos exatos na primeira célula liberam exceção; texto livre
// não é considerado. Cada exceção dispensa somente a pendência real de
// homologação dos itens indicados, sem promover resultado local nem dispensar
// falha, registro obsoleto, evidência inválida, vínculo ausente, cobertura
// parcial, lacuna ou decisão visual pendente.
const EXCECOES_ACEITE_75 = {
  GOOGLE_OAUTH_REAL: {
    nome: 'Google OAuth real',
    roteiros: ['GO-01', 'GO-02', 'GO-03'],
    entradas: ['verificacao-ponta-a-ponta-evidencia-de-integracoes-externas'],
  },
  WEB_PUSH_REAL: {
    nome: 'Web Push real',
    roteiros: ['PUSH-01', 'PUSH-02', 'PUSH-03', 'PUSH-04', 'PUSH-05', 'PUSH-06', 'PUSH-07'],
    entradas: [
      'onboarding-atleta-opt-in-para-aviso-de-aprovacao-em-a06',
      'web-push-consentimento-e-inscricao-por-instalacao',
      'web-push-ativacao-em-navegador-compativel',
      'web-push-entrega-vapid-e-inscricoes-invalidas',
      'web-push-recepcao-e-clique-no-service-worker',
      'web-push-push-de-etapas-e-convocacoes',
      'web-push-web-push-de-nova-cobranca',
      'verificacao-ponta-a-ponta-evidencia-de-integracoes-externas',
    ],
  },
};

// Os dez roteiros reais obrigatórios (GO-01…GO-03 e PUSH-01…PUSH-07) só
// podem ser dispensados no gate quando todos estiverem presentes no registro.
const ROTEIROS_EXCECOES_75 = Object.freeze(
  Object.values(EXCECOES_ACEITE_75).flatMap((excecao) => excecao.roteiros),
);

function parseAutorizacoesExcecoes75(texto) {
  const linhas = String(texto ?? '').split(/\r?\n/);
  const inicio = linhas.findIndex((l) =>
    /^#{2,4}\s+.*exce[cç][õo]es\s+de\s+aceite\s+7\.5\s+autorizadas/i.test(l.trim()),
  );
  if (inicio < 0) return { encontrada: false, codigos: [] };
  const nivelCabecalho = /^#+/.exec(linhas[inicio].trim())?.[0].length ?? 2;
  const codigos = [];
  for (let i = inicio + 1; i < linhas.length; i += 1) {
    const linha = linhas[i];
    const cabecalho = /^(#{1,6})\s+/.exec(linha.trim());
    if (cabecalho && cabecalho[1].length <= nivelCabecalho) break;
    if (!/^\s*\|/.test(linha)) continue;
    if (/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(linha)) continue;
    const celulas = linha.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    const codigo = (celulas[0] ?? '').replace(/^`+|`+$/g, '').trim();
    if (Object.prototype.hasOwnProperty.call(EXCECOES_ACEITE_75, codigo) && !codigos.includes(codigo)) {
      codigos.push(codigo);
    }
  }
  return { encontrada: true, codigos };
}

function identificadorRoteiroHomologacao(cenario) {
  const achado = /\b((?:GO|PUSH)-\d+)\b/i.exec(String(cenario ?? ''));
  return achado ? achado[0].toUpperCase() : null;
}

function codigoExcecaoDaLinhaHomologacao(cenario) {
  const id = identificadorRoteiroHomologacao(cenario);
  if (!id) return null;
  return Object.keys(EXCECOES_ACEITE_75).find((codigo) => EXCECOES_ACEITE_75[codigo].roteiros.includes(id)) ?? null;
}

function codigosExcecaoDaEntradaMatriz(entradaId) {
  const id = String(entradaId ?? '');
  return Object.keys(EXCECOES_ACEITE_75).filter((codigo) => EXCECOES_ACEITE_75[codigo].entradas.includes(id));
}

function resultadoExplicitamentePendenteOuBloqueado(resultado) {
  return /^(?:PENDENTE|BLOQUEADO)(?![A-Za-z0-9_])/i.test(String(resultado ?? '').trim());
}

function celulaHomologacaoPendenteOuVazia(valor) {
  const texto = String(valor ?? '').trim();
  return !texto || /^(?:PENDENTE|BLOQUEADO)(?![A-Za-z0-9_])/i.test(texto);
}

function registroHomologacaoIndicaFalhaOuInvalidez(linha) {
  const campos = ['plataforma', 'revisao', 'data', 'resultado', 'evidencias', 'aceite'];
  const padrao =
    /(?:^|\W)(?:FALHA|FALHOU|FALHAS|ERRO|ERROR|FAIL|FAILED|REPROVADO|REPROVADA|REJEITADO|REJEITADA|INV[AÁ]LID[OA]|INV[AÁ]LIDOS|INCONSISTENTE|OBSOLETO|DIVERGENTE)(?:\W|$)/i;
  return campos.some((campo) => padrao.test(String(linha?.[campo] ?? '').trim()));
}

function normalizarArquivo(caminho) {
  return String(caminho ?? '').split('\\').join('/').replace(/^\.\//, '').replace(/^web\//, '');
}

const NOME_RESERVADO_WINDOWS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function normalizarComparacaoCaminho(caminho) {
  const absoluto = resolve(String(caminho));
  return process.platform === 'win32' ? absoluto.toLowerCase() : absoluto;
}

function mesmoCaminho(a, b) {
  return normalizarComparacaoCaminho(a) === normalizarComparacaoCaminho(b);
}

function caminhoDentro(base, alvo) {
  const baseNorm = normalizarComparacaoCaminho(base);
  const alvoNorm = normalizarComparacaoCaminho(alvo);
  const rel = relative(baseNorm, alvoNorm);
  if (!rel) return true;
  if (isAbsolute(rel) || rel.includes(':')) return false;
  const relNorm = rel.split(sep).join('/');
  return relNorm !== '..' && !relNorm.startsWith('../');
}

function infoEhLinkOuJunction(caminho, info = null) {
  let alvoInfo = info;
  if (!alvoInfo) {
    try {
      alvoInfo = lstatSync(caminho);
    } catch {
      return false;
    }
  }
  if (alvoInfo.isSymbolicLink()) return true;
  // No Windows um junction pode vir como diretório comum no lstat; o realpath
  // diverge do filho direto do pai real quando o próprio caminho é o link.
  try {
    const paiReal = realpathSync(dirname(caminho));
    const esperado = join(paiReal, basename(caminho));
    const real = realpathSync(caminho);
    const normalizar = (valor) => (process.platform === 'win32' ? String(valor).toLowerCase() : String(valor));
    return normalizar(real) !== normalizar(esperado);
  } catch {
    return true;
  }
}

function partesRelativasSeguras(valor, opcoes = {}) {
  const texto = String(valor ?? '');
  if (!texto || /[\x00-\x1f]/.test(texto)) return null;
  const normal = texto.replace(/\\/g, '/');
  if (normal.startsWith('/') || /^[A-Za-z]:/.test(normal) || normal.includes(':')) return null;
  const partes = [];
  for (const parte of normal.split('/')) {
    if (!parte) return null;
    if (parte === '.') {
      if (opcoes.permitirPontoAtual) continue;
      return null;
    }
    if (parte === '..' || /[. ]$/.test(parte) || NOME_RESERVADO_WINDOWS.test(parte)) return null;
    partes.push(parte);
  }
  return partes.length ? partes : null;
}

function chaveTeste(arquivo, titulo) {
  return `${normalizarArquivo(arquivo)}|${String(titulo ?? '')}`;
}

function hashCurto(...partes) {
  return createHash('sha256').update(partes.map((p) => String(p ?? '')).join('\u0000')).digest('hex').slice(0, 10);
}

function normalizarStatus(status) {
  return String(status ?? '').trim().toLowerCase();
}

function valorBooleano(valor) {
  if (typeof valor === 'boolean') return valor;
  if (typeof valor === 'number') return valor === 1;
  if (typeof valor === 'string') return /^(?:true|1|sim|yes)$/i.test(valor.trim());
  return false;
}

function textoDiagnostico(valor) {
  if (valor == null) return '';
  if (typeof valor === 'string') return valor;
  if (typeof valor === 'object') {
    const partes = [valor.erro, valor.message, valor.mensagem, valor.stack].filter((x) => typeof x === 'string' && x.trim());
    if (partes.length) return partes.join('\n');
    try {
      return JSON.stringify(valor);
    } catch {
      return '';
    }
  }
  return String(valor);
}

function classeStatus(status) {
  const s = normalizarStatus(status);
  if (s === 'passed' || s === 'pass') return 'aprovado';
  if (s === 'skipped' || s === 'skip') return 'bloqueado';
  if (STATUS_FALHA.has(s) || s === 'falhou' || s === 'falha') return 'falha';
  return s ? 'bloqueado' : 'nao_executado';
}

function isoValido(valor) {
  if (!valor) return '';
  return String(valor);
}

// ---------------------------------------------------------------------------
// Sanitização e cópia segura de evidências
// ---------------------------------------------------------------------------

const PARAMETROS_SENSIVEIS_SEGREDO =
  'code|state|token|access[_-]?token|refresh[_-]?token|id[_-]?token|oauth[_-]?token|oauth[_-]?verifier|session(?:[_-]?id)?|sessionid|sid|csrf(?:[_-]?token)?|xsrf(?:[_-]?token)?|siena_sessao|acesso|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|password|passwd|pwd|pass|secret|client[_-]?secret|api[_-]?key|apikey|auth(?:orization)?|credential(?:s)?|jwt|assertion|ticket|sso[_-]?token';
const REGEX_PARAMETROS_SENSIVEIS = new RegExp(
  `((?:[?&#]|&amp;)(?:${PARAMETROS_SENSIVEIS_SEGREDO})=)(?!\\[REDACTED\\])[^&#\\s"'<>)\\]]+`,
  'gi',
);
const PADROES_SEGREDO_RESIDUAL = [
  { rotulo: 'cookie de sessão', regex: /siena_sessao=(?!\[REDACTED\])[^;\s"'<>]+/i },
  {
    rotulo: 'cookie de sessão em JSON',
    regex: /("name"\s*:\s*"siena_sessao"[^{}]*?"value"\s*:\s*")(?!(?:\s*|\[REDACTED\])")(?:[^"\\]|\\.)*"/i,
  },
  {
    rotulo: 'cookie de sessão em JSON',
    regex: /("siena_sessao"\s*:\s*")(?!(?:\s*|\[REDACTED\])")(?:[^"\\]|\\.)*"/i,
  },
  {
    rotulo: 'cookie de sessão em JSON',
    regex: /("value"\s*:\s*")(?!(?:\s*|\[REDACTED\])")(?:[^"\\]|\\.)*("[^{}]*?"name"\s*:\s*"siena_sessao")/i,
  },
  { rotulo: 'link de recuperação', regex: /(?:#|%23)acesso=(?!\[REDACTED\])[^\s"'<>]+/i },
  { rotulo: 'JWT', regex: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  {
    rotulo: 'cabeçalho Authorization',
    regex: /(?:"|')?Authorization(?:"|')?\s*[:=]\s*(?:"|')?(?:(?:Bearer|Basic)\s+)?(?!\[REDACTED\])(?!(?:Bearer|Basic)\b)[A-Za-z0-9._~+/=-]{6,}/i,
  },
  { rotulo: 'token Bearer/Basic', regex: /\b(?:Bearer|Basic)\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{6,}/i },
  { rotulo: 'credencial em URL', regex: /(?:[a-z][a-z0-9+.-]*:)?\/\/(?!\[REDACTED\])[^/\s"'<>@]+@/i },
  { rotulo: 'token ou URL assinada', regex: new RegExp(`(?:[?#]|&(?:amp;)?)(?:${PARAMETROS_SENSIVEIS_SEGREDO})=` + `(?!\\[REDACTED\\])[^&#\\s"'<>)\\]]+`, 'i') },
];

function redigirSegredos(valor) {
  let texto = String(valor ?? '');
  // Credenciais embutidas na autoridade da URL (user:password@host).
  texto = texto.replace(/((?:[a-z][a-z0-9+.-]*:)?\/\/)([^/\s"'<>@]+)@/gi, '$1[REDACTED]@');
  // Cookie de sessão, inclusive em pares name/value de JSON/log.
  texto = texto.replace(/(siena_sessao=)(?!\[REDACTED\])[^;\s"'<>]+/gi, '$1[REDACTED]');
  texto = texto.replace(
    /("name"\s*:\s*"siena_sessao"[^{}]*?"value"\s*:\s*")(?!(?:\s*|\[REDACTED\])")(?:[^"\\]|\\.)*(")/gi,
    '$1[REDACTED]$2',
  );
  texto = texto.replace(
    /("value"\s*:\s*")(?!(?:\s*|\[REDACTED\])")(?:[^"\\]|\\.)*("[^{}]*?"name"\s*:\s*"siena_sessao")/gi,
    '$1[REDACTED]$2',
  );
  texto = texto.replace(
    /("siena_sessao"\s*:\s*")(?!(?:\s*|\[REDACTED\])")(?:[^"\\]|\\.)*(")/gi,
    '$1[REDACTED]$2',
  );
  // Links de recuperação (#acesso=...) e equivalentes percent-encoded.
  texto = texto.replace(/(#acesso=)(?!\[REDACTED\])[^\s"'<>]+/gi, '$1[REDACTED]');
  texto = texto.replace(/(%23acesso=)(?!\[REDACTED\])[^\s"'<>]+/gi, '$1[REDACTED]');
  // Parâmetros sensíveis em query e também em fragmentos de acesso (#...).
  REGEX_PARAMETROS_SENSIVEIS.lastIndex = 0;
  texto = texto.replace(REGEX_PARAMETROS_SENSIVEIS, '$1[REDACTED]');
  texto = texto.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]');
  texto = texto.replace(
    /((?:"|')?Authorization(?:"|')?\s*[:=]\s*(?:"|')?)(?:(?:Bearer|Basic)\s+)?(?!\[REDACTED\])(?!(?:Bearer|Basic)\b)[A-Za-z0-9._~+/=-]{6,}/gi,
    '$1[REDACTED]',
  );
  texto = texto.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]');
  return texto;
}

function sanitizarTexto(valor, substituicoes = []) {
  let texto = String(valor ?? '');
  // Remove sequências ANSI (cores/controles do Playwright) do texto exibido.
  texto = texto.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  for (const [de, para] of substituicoes) {
    if (de && String(de).length > 3) texto = texto.split(String(de)).join(para);
  }
  // Caminhos absolutos do sistema não viram links nem vazam da pasta da run.
  texto = texto.replace(/(^|[^A-Za-z0-9])[A-Za-z]:[\\/][^\s"'<>|\r\n]*/g, '$1<caminho>');
  texto = texto.replace(/\\\\[^\s"'<>|\r\n]+/g, '<caminho>');
  texto = texto.replace(/(^|[\s("'=])(\/(?:home|Users|tmp|workspace|private\/var|var\/folders)\/[^\s"'<>)]*)/g, '$1<caminho>');
  // Redação defensiva mesmo recebendo pacote já sanitizado da 7.2.
  return redigirSegredos(texto);
}

function limparTexto(valor, substituicoes = []) {
  return sanitizarTexto(valor, substituicoes).replace(/\s+/g, ' ').trim();
}

function sanitizarDados(valor, substituicoes = []) {
  if (typeof valor === 'string') return sanitizarTexto(valor, substituicoes);
  if (Array.isArray(valor)) return valor.map((item) => sanitizarDados(item, substituicoes));
  if (valor && typeof valor === 'object') {
    const saida = {};
    const entradas = Object.entries(valor);
    const entradaNome = entradas.find(([chave]) => String(chave).trim().toLowerCase() === 'name');
    const nomeCookie = typeof entradaNome?.[1] === 'string' ? entradaNome[1].trim().toLowerCase() : '';
    for (const [chave, item] of entradas) {
      const chaveNormalizada = String(chave ?? '').trim().toLowerCase();
      let itemSanitizado;
      if (typeof item === 'string' && ['authorization', 'proxy-authorization'].includes(chaveNormalizada)) {
        itemSanitizado = item.trim() ? '[REDACTED]' : item;
      } else if (
        typeof item === 'string' &&
        ((chaveNormalizada === 'value' && nomeCookie === 'siena_sessao') || chaveNormalizada === 'siena_sessao')
      ) {
        itemSanitizado = item.trim() ? '[REDACTED]' : item;
      } else {
        itemSanitizado = sanitizarDados(item, substituicoes);
      }
      saida[sanitizarTexto(chave, substituicoes)] = itemSanitizado;
    }
    return saida;
  }
  return valor;
}

function contemCookieSessaoNaoRedigido(valor) {
  if (Array.isArray(valor)) return valor.some((item) => contemCookieSessaoNaoRedigido(item));
  if (!valor || typeof valor !== 'object') return false;
  const entradas = Object.entries(valor);
  const valorNaoVazioNaoRedigido = (item) =>
    typeof item === 'string' && item.trim() !== '' && item.trim() !== '[REDACTED]';
  const entradaNome = entradas.find(([chave]) => String(chave).trim().toLowerCase() === 'name');
  if (typeof entradaNome?.[1] === 'string' && entradaNome[1].trim().toLowerCase() === 'siena_sessao') {
    const entradaValor = entradas.find(([chave]) => String(chave).trim().toLowerCase() === 'value');
    if (entradaValor && valorNaoVazioNaoRedigido(entradaValor[1])) return true;
  }
  for (const [chave, item] of entradas) {
    if (String(chave).trim().toLowerCase() === 'siena_sessao' && valorNaoVazioNaoRedigido(item)) return true;
    if (contemCookieSessaoNaoRedigido(item)) return true;
  }
  return false;
}

function escapeHtml(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function assinaturaImagemValida(caminho, ext) {
  try {
    const buffer = readFileSync(caminho).subarray(0, 12);
    const hex = buffer.toString('hex').toUpperCase();
    if (ext === '.png') return hex.startsWith('89504E47');
    if (ext === '.jpg' || ext === '.jpeg') return hex.startsWith('FFD8FF');
    if (ext === '.webp') return hex.length >= 24 && hex.slice(0, 8) === '52494646' && hex.slice(16, 24) === '57454250';
  } catch {
    return false;
  }
  return false;
}

function copiarEvidenciaSanitizada(origem, destino, substituicoes) {
  const item = lstatSync(origem);
  if (infoEhLinkOuJunction(origem, item) || !item.isFile()) return false;
  const ext = extname(origem).toLowerCase();
  if (!EXT_PERMITIDAS.has(ext) || EXT_PROIBIDAS.has(ext)) return false;
  mkdirSync(dirname(destino), { recursive: true });
  if (EXT_IMAGEM.has(ext)) {
    if (!assinaturaImagemValida(origem, ext)) return false;
    copyFileSync(origem, destino);
    return true;
  }
  const original = readFileSync(origem, 'utf8');
  let sanitizado;
  if (ext === '.json') {
    // Sanitiza o JSON pela estrutura (parse/redação/stringify) para preservar
    // escapes e nunca quebrar o documento; JSON inválido nunca chega ao staging.
    try {
      const dados = JSON.parse(original);
      sanitizado = `${JSON.stringify(sanitizarDados(dados, substituicoes), null, 2)}\n`;
      JSON.parse(sanitizado);
    } catch {
      throw new Error(`JSON inválido após sanitização: ${basename(origem)}`);
    }
  } else {
    sanitizado = sanitizarTexto(original, substituicoes);
  }
  mkdirSync(dirname(destino), { recursive: true });
  writeFileSync(destino, sanitizado, 'utf8');
  return true;
}

function coletarArquivos(pasta, prefixo = '', linksEncontrados = null) {
  const lista = [];
  if (!existsSync(pasta)) return lista;
  for (const nome of readdirSync(pasta).sort()) {
    const caminho = join(pasta, nome);
    let item;
    try {
      item = lstatSync(caminho);
    } catch {
      continue;
    }
    const rel = prefixo ? `${prefixo}/${nome}` : nome;
    if (infoEhLinkOuJunction(caminho, item)) {
      if (Array.isArray(linksEncontrados)) linksEncontrados.push(rel);
      continue;
    }
    if (item.isDirectory()) lista.push(...coletarArquivos(caminho, rel, linksEncontrados));
    else if (item.isFile()) lista.push(rel);
  }
  return lista;
}

function hrefRelativo(caminhoRel) {
  return caminhoRel.split('/').map((parte) => encodeURIComponent(parte)).join('/');
}

// ---------------------------------------------------------------------------
// Leitura da matriz, specs e homologação
// ---------------------------------------------------------------------------

function carregarMatriz(caminhoMatriz) {
  if (!existsSync(caminhoMatriz)) throw new Error(`matriz não encontrada: ${caminhoMatriz}`);
  const infoMatriz = lstatSync(caminhoMatriz);
  if (infoEhLinkOuJunction(caminhoMatriz, infoMatriz)) {
    throw new Error(`matriz é link ou junction: ${caminhoMatriz}`);
  }
  if (infoMatriz.isDirectory()) {
    for (const nome of readdirSync(caminhoMatriz)) {
      if (!nome.toLowerCase().endsWith('.json')) continue;
      const caminhoEntrada = join(caminhoMatriz, nome);
      const infoEntrada = lstatSync(caminhoEntrada);
      if (infoEhLinkOuJunction(caminhoEntrada, infoEntrada)) {
        throw new Error(`entrada da matriz é link ou junction: ${nome}`);
      }
    }
  }
  const matriz = lerMatriz(caminhoMatriz);
  const telas = Array.isArray(matriz.telas) ? matriz.telas : [];
  const entradas = Array.isArray(matriz.cenarios) ? matriz.cenarios : [];
  const totalCenarios = entradas.reduce((soma, e) => soma + (e.cenariosSpec?.length ?? 0), 0);
  return { matriz, telas, entradas, totalCenarios };
}

function parseSpec(caminho) {
  const resultado = new Map();
  let info;
  try {
    info = lstatSync(caminho);
  } catch {
    return resultado;
  }
  if (infoEhLinkOuJunction(caminho, info)) {
    throw new Error(`spec é link ou junction: ${caminho}`);
  }
  if (!info.isFile()) return resultado;
  const linhas = readFileSync(caminho, 'utf8').split(/\r?\n/);
  let requisito = null;
  let cenario = null;
  for (const linha of linhas) {
    const req = /^### Requirement:\s*(.+)$/.exec(linha);
    if (req) {
      requisito = req[1].trim();
      if (!resultado.has(requisito)) resultado.set(requisito, new Map());
      cenario = null;
      continue;
    }
    const cen = /^#### Scenario:\s*(.+)$/.exec(linha);
    if (cen && requisito) {
      cenario = { titulo: cen[1].trim(), bullets: [] };
      resultado.get(requisito).set(cenario.titulo, cenario);
      continue;
    }
    if (/^#{1,4}\s/.test(linha)) {
      if (/^###\s/.test(linha) || /^##\s/.test(linha) || /^#\s/.test(linha)) cenario = null;
      if (/^###\s/.test(linha) || /^##\s/.test(linha) || /^#\s/.test(linha)) requisito = null;
      continue;
    }
    if (!cenario) continue;
    const bullet = /^\s*-\s+\*\*(WHEN|THEN|AND)\*\*\s*(.+)$/i.exec(linha);
    if (bullet) {
      cenario.bullets.push({ rotulo: bullet[1].toUpperCase(), texto: bullet[2].trim() });
      continue;
    }
    if (cenario.bullets.length && linha.trim() && !/^###/.test(linha) && !/^####/.test(linha)) {
      cenario.bullets[cenario.bullets.length - 1].texto += ` ${linha.trim()}`;
    }
  }
  return resultado;
}

function detalhesDoCenario(raiz, entrada, tituloCenario, cacheSpecs) {
  const chaveCache = String(entrada.spec ?? '');
  if (!cacheSpecs.has(chaveCache)) {
    const partes = partesRelativasSeguras(chaveCache, { permitirPontoAtual: true });
    const caminhoSpec = partes ? resolve(raiz, ...partes) : null;
    const seguro = Boolean(caminhoSpec && caminhoDentro(raiz, caminhoSpec) && !mesmoCaminho(raiz, caminhoSpec));
    cacheSpecs.set(chaveCache, seguro ? parseSpec(caminhoSpec) : new Map());
  }
  const porReq = cacheSpecs.get(chaveCache);
  const cenario = porReq.get(entrada.requisito)?.get(tituloCenario);
  const bullets = cenario?.bullets ?? [];
  const quando = bullets.filter((b) => b.rotulo === 'WHEN').map((b) => b.texto);
  const entao = bullets.filter((b) => b.rotulo !== 'WHEN').map((b) => b.texto);
  return {
    quando,
    entao,
    bullets,
    roteiro: quando.length ? quando : ['Roteiro previsto na spec do requisito.'],
    esperado: entao.length ? entao : ['Resultado esperado descrito na spec do requisito.'],
  };
}

function carregarItensEvidenciasAprovadas(caminhos) {
  const itens = [];
  for (const caminhoOriginal of caminhos ?? []) {
    if (!caminhoOriginal) continue;
    const abs = resolve(caminhoOriginal);
    if (!existsSync(abs)) {
      throw new Error(`manifesto de evidência aprovada não encontrado: ${caminhoOriginal}`);
    }
    const infoManifesto = lstatSync(abs);
    if (infoEhLinkOuJunction(abs, infoManifesto) || !infoManifesto.isFile()) {
      throw new Error(`manifesto de evidência aprovada não é arquivo regular: ${caminhoOriginal}`);
    }
    let json;
    try {
      json = JSON.parse(readFileSync(abs, 'utf8'));
    } catch {
      throw new Error(`manifesto de evidência aprovada inválido (JSON): ${caminhoOriginal}`);
    }
    const dirBase = dirname(abs);
    const baseName = basename(abs);
    let lista;
    if (Array.isArray(json)) lista = json;
    else if (Array.isArray(json?.evidencias)) lista = json.evidencias;
    else if (Array.isArray(json?.itens)) lista = json.itens;
    else lista = [json];
    for (const item of lista) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`item inválido no manifesto de evidência aprovada: ${caminhoOriginal}`);
      }
      itens.push({ item, dirBase, manifestoOrigem: abs, baseName });
    }
  }
  return itens;
}

function normalizarCampoHomologacao(valor) {
  return String(valor ?? '').replace(/`/g, '').trim();
}

function temMarcadorPendenteHomologacao(valor) {
  return /(?:^|\W)(PENDENTE|BLOQUEADO|REPROVADO)(?:\W|$)/i.test(String(valor ?? ''));
}

function revisaoPareceCommit(valor) {
  return /^[0-9a-f]{7,64}$/i.test(normalizarCampoHomologacao(valor));
}

function evidenciasHomologacaoValidas(valor) {
  const bruto = normalizarCampoHomologacao(valor);
  if (!bruto || temMarcadorPendenteHomologacao(bruto)) return false;
  const tokens = bruto
    .split(/\s*(?:<br\s*\/?>|;|\n|\r)\s*/i)
    .flatMap((parte) => parte.split(','))
    .map((parte) => parte.trim())
    .filter(Boolean);
  if (!tokens.length) return false;
  return tokens.every((token) => {
    let caminho = token.replace(/^\[[^\]]*\]\(([^)]+)\)$/, '$1').trim();
    caminho = caminho.replace(/^`+|`+$/g, '').trim();
    if (!caminho || temMarcadorPendenteHomologacao(caminho)) return false;
    const partes = partesRelativasSeguras(caminho, { permitirPontoAtual: true });
    if (!partes) return false;
    return partes.length > 1 || /\.[A-Za-z0-9]{1,8}$/.test(partes[0]);
  });
}

function aceiteHomologacaoValido(valor) {
  const bruto = normalizarCampoHomologacao(valor);
  if (!bruto || bruto.length < 2) return false;
  if (/^(?:-|—|n\/?d|na)$/i.test(bruto)) return false;
  return !/(?:^|\W)(PENDENTE|BLOQUEADO|REPROVADO|SEM ACEITE|NAO ACEITO|NÃO ACEITO)(?:\W|$)/i.test(bruto);
}

function parseHomologacao(texto, opcoes = {}) {
  const linhas = String(texto ?? '').split(/\r?\n/);
  let inicio = linhas.findIndex((l) => /^##\s+.*Registro de homologação/i.test(l));
  if (inicio < 0) inicio = linhas.findIndex((l) => /Registro de homologação/i.test(l));
  if (inicio < 0) return { linhas: [], encontrado: false };
  const bloco = [];
  for (let i = inicio + 1; i < linhas.length; i += 1) {
    if (/^##\s+/.test(linhas[i])) break;
    bloco.push(linhas[i]);
  }
  const tabela = bloco.filter((l) => /^\s*\|/.test(l));
  if (tabela.length < 2) return { linhas: [], encontrado: true };
  const dividir = (linha) =>
    linha
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  const cabecalho = dividir(tabela[0]);
  const normalizarCabecalho = (c) =>
    c
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  const indices = {
    cenario: cabecalho.findIndex((c) => normalizarCabecalho(c).includes('cenario')),
    plataforma: cabecalho.findIndex((c) => normalizarCabecalho(c).includes('plataforma')),
    revisao: cabecalho.findIndex((c) => normalizarCabecalho(c).includes('revisao')),
    data: cabecalho.findIndex((c) => normalizarCabecalho(c).includes('data')),
    resultado: cabecalho.findIndex((c) => normalizarCabecalho(c).includes('resultado')),
    evidencias: cabecalho.findIndex((c) => normalizarCabecalho(c).includes('evidencia')),
    aceite: cabecalho.findIndex((c) => normalizarCabecalho(c).includes('aceite')),
  };
  const temCandidata = opcoes && Object.prototype.hasOwnProperty.call(opcoes, 'revisaoCandidata');
  const revisaoCandidata = temCandidata ? opcoes.revisaoCandidata : undefined;
  const registro = [];
  for (const linha of tabela.slice(1)) {
    const celulas = dividir(linha);
    if (celulas.every((c) => /^:?-+:?$/.test(c) || c === '')) continue;
    const valor = (idx) => (idx >= 0 ? (celulas[idx] ?? '') : '');
    const cenario = valor(indices.cenario);
    if (!cenario) continue;
    const plataforma = valor(indices.plataforma);
    const revisao = valor(indices.revisao);
    const data = valor(indices.data);
    const resultado = valor(indices.resultado);
    const evidencias = valor(indices.evidencias);
    const aceite = valor(indices.aceite);
    const obrigatorios = [cenario, plataforma, revisao, data, resultado];
    const camposObrigatoriosOk = obrigatorios.every((v) => Boolean(String(v ?? '').trim()) && !temMarcadorPendenteHomologacao(v));
    const revisaoValida = revisaoPareceCommit(revisao);
    const evidenciasValidas = evidenciasHomologacaoValidas(evidencias);
    const aceiteValido = aceiteHomologacaoValido(aceite);
    let revisaoCompativel = null;
    if (temCandidata) {
      if (!revisaoCandidata || !revisaoPareceCommit(revisaoCandidata) || !revisaoValida) {
        revisaoCompativel = false;
      } else {
        revisaoCompativel =
          normalizarCampoHomologacao(revisaoCandidata).toLowerCase() === normalizarCampoHomologacao(revisao).toLowerCase();
      }
    }
    const completo =
      camposObrigatoriosOk && revisaoValida && evidenciasValidas && aceiteValido && revisaoCompativel !== false;
    let status = 'PENDENTE';
    if (/^APROVADO\b/i.test(resultado) && completo) status = 'APROVADO';
    else if (/^BLOQUEADO\b/i.test(resultado)) status = 'BLOQUEADO';
    else if (/^REPROVADO\b/i.test(resultado)) status = 'REPROVADO';
    const resultadoAprovado = /^APROVADO\b/i.test(resultado);
    const divergenciaRevisao = resultadoAprovado && revisaoCompativel === false;
    let motivoStatus = '';
    if (divergenciaRevisao) motivoStatus = 'registro obsoleto: revisão diverge do commit candidato';
    else if (resultadoAprovado && !completo) {
      const faltas = [];
      if (!camposObrigatoriosOk) faltas.push('campos obrigatórios pendentes');
      if (!revisaoValida) faltas.push('revisão não parece commit SHA');
      if (!evidenciasValidas) faltas.push('evidência sanitizada ausente ou pendente');
      if (!aceiteValido) faltas.push('aceite/revisão ausente ou pendente');
      motivoStatus = `aprovado sem completude: ${faltas.join(', ') || 'pendente'}`;
    } else if (!resultadoAprovado) {
      motivoStatus = 'resultado não aprovado';
    }
    registro.push({
      cenario: limparTexto(cenario),
      plataforma: limparTexto(plataforma),
      revisao: limparTexto(revisao),
      data: limparTexto(data),
      resultado: limparTexto(resultado),
      evidencias: limparTexto(evidencias),
      aceite: limparTexto(aceite),
      status,
      completo,
      revisaoValida,
      evidenciasValidas,
      aceiteValido,
      revisaoCompativel,
      divergenciaRevisao,
      registroObsoleto: divergenciaRevisao,
      motivoStatus,
    });
  }
  return { linhas: registro, encontrado: true };
}

// ---------------------------------------------------------------------------
// Carregamento das execuções (pacotes sanitizados da 7.2)
// ---------------------------------------------------------------------------

function normalizarCaso(caso) {
  const instavel = valorBooleano(caso.instavel ?? caso.flaky);
  const erro = String(caso.erro ?? '');
  const diagnosticoFalhaInicial = textoDiagnostico(
    caso.primeiraFalha ?? caso.falhaInicial ?? caso.primeiraFalhaErro ?? caso.falha?.erro ?? caso.falha,
  );
  return {
    arquivo: normalizarArquivo(caso.arquivo),
    titulo: String(caso.titulo ?? ''),
    navegador: String(caso.navegador ?? ''),
    resultado: normalizarStatus(caso.resultado ?? caso.status),
    duracaoMs: Number.isFinite(Number(caso.duracaoMs)) ? Number(caso.duracaoMs) : 0,
    erro: erro || (instavel ? diagnosticoFalhaInicial : ''),
    instavel,
    anexos: Array.isArray(caso.anexos) ? caso.anexos.map((a) => ({ nome: String(a?.nome ?? ''), tipo: String(a?.tipo ?? '') })) : [],
  };
}

function carregarExecucao(entradaOriginal, indice, substituicoesBase) {
  const dirEntrada = resolve(entradaOriginal);
  if (existsSync(dirEntrada)) {
    const infoEntrada = lstatSync(dirEntrada);
    if (infoEhLinkOuJunction(dirEntrada, infoEntrada) || !infoEntrada.isDirectory()) {
      throw new Error(`entrada de execução não é diretório regular: ${entradaOriginal}`);
    }
  }
  let base = dirEntrada;
  const dirEvidencias = join(dirEntrada, 'evidencias');
  if (!existsSync(join(base, 'relatorio-execucao.json')) && existsSync(join(dirEvidencias, 'relatorio-execucao.json'))) {
    const infoEvidencias = lstatSync(dirEvidencias);
    if (infoEhLinkOuJunction(dirEvidencias, infoEvidencias) || !infoEvidencias.isDirectory()) {
      throw new Error(`pasta evidencias não é diretório regular: ${entradaOriginal}`);
    }
    base = dirEvidencias;
  }
  const arqExecucao = join(base, 'relatorio-execucao.json');
  if (!existsSync(arqExecucao)) {
    throw new Error(`execução sem relatorio-execucao.json: ${entradaOriginal}`);
  }
  const infoExecucao = lstatSync(arqExecucao);
  if (infoEhLinkOuJunction(arqExecucao, infoExecucao) || !infoExecucao.isFile()) {
    throw new Error(`relatorio-execucao.json não é arquivo regular: ${entradaOriginal}`);
  }
  const relatorio = JSON.parse(readFileSync(arqExecucao, 'utf8'));
  if (!relatorio || typeof relatorio !== 'object' || Array.isArray(relatorio)) {
    throw new Error(`relatorio-execucao.json inválido: ${entradaOriginal}`);
  }
  const rotuloBase = slug(basename(dirEntrada) || `execucao-${indice + 1}`) || `execucao-${indice + 1}`;
  const id = `execucao-${String(indice + 1).padStart(2, '0')}-${rotuloBase}`;

  let custo = 0;
  for (const ch of base) custo = (custo * 31 + ch.charCodeAt(0)) >>> 0;
  const sufixo = custo.toString(16).padStart(8, '0').slice(0, 6);
  const rotuloArquivo = `${String(indice + 1).padStart(2, '0')}-${rotuloBase}-${sufixo}`;
  const substituicoes = [...substituicoesBase, [base, '<execucao>'], [dirEntrada, '<execucao>'], [rotuloArquivo, `<execucao>`]];

  const lerJsonRegular = (nome) => {
    const caminho = join(base, nome);
    if (!existsSync(caminho)) return null;
    const info = lstatSync(caminho);
    if (infoEhLinkOuJunction(caminho, info)) {
      throw new Error(`${nome} é link ou junction: ${entradaOriginal}`);
    }
    if (!info.isFile()) return null;
    try {
      return JSON.parse(readFileSync(caminho, 'utf8'));
    } catch {
      throw new Error(`${nome} inválido: ${entradaOriginal}`);
    }
  };
  const relatorioPlaywright = lerJsonRegular('relatorio-playwright.json');
  const matrizRelatorio = lerJsonRegular('matriz-relatorio.json');

  const casosDoRelatorio = Array.isArray(relatorio.casos) ? relatorio.casos.map(normalizarCaso) : [];
  let casos = casosDoRelatorio;
  let usouFallbackPlaywright = false;
  if (!casos.length && Array.isArray(relatorioPlaywright?.testes)) {
    casos = relatorioPlaywright.testes.map((t) =>
      normalizarCaso({
        arquivo: t.arquivo,
        titulo: t.titulo,
        navegador: t.navegador,
        resultado: t.status,
        duracaoMs: t.duracaoMs,
        erro: t.erro ?? '',
        instavel: t.instavel ?? normalizarStatus(t.status) === 'flaky',
        anexos: [],
      }),
    );
    usouFallbackPlaywright = casos.length > 0;
  }
  // Pacotes históricos podem trazer a instabilidade apenas no relatório reduzido do
  // Playwright (status flaky/instavel) e não em relatorio-execucao.json; reconcilia
  // por arquivo/título/navegador sem descartar o diagnóstico do caso.
  if (Array.isArray(relatorioPlaywright?.testes)) {
    const testes = relatorioPlaywright.testes.map((t) => ({
      chave: chaveTeste(t.arquivo, t.titulo),
      navegador: String(t.navegador ?? ''),
      status: normalizarStatus(t.status),
      instavel: valorBooleano(t.instavel) || normalizarStatus(t.status) === 'flaky',
      diagnostico: textoDiagnostico(t.erro ?? t.primeiraFalha ?? t.falha),
    }));
    for (const caso of casos) {
      const candidatos = testes.filter((t) => t.chave === chaveTeste(caso.arquivo, caso.titulo) && t.navegador === caso.navegador);
      const testado = candidatos.find((t) => t.status === caso.resultado) ?? candidatos.find((t) => t.instavel) ?? null;
      if (testado?.instavel) {
        caso.instavel = true;
        if (!caso.erro && testado.diagnostico) caso.erro = testado.diagnostico;
      }
    }
  }

  const logs = [];
  const dirLogs = join(base, 'logs');
  if (existsSync(dirLogs)) {
    const infoDirLogs = lstatSync(dirLogs);
    if (infoEhLinkOuJunction(dirLogs, infoDirLogs)) {
      throw new Error(`logs é link ou junction: ${entradaOriginal}`);
    }
    if (infoDirLogs.isDirectory()) {
      for (const nome of readdirSync(dirLogs).sort()) {
        const partesNome = partesRelativasSeguras(nome, { permitirPontoAtual: false });
        if (!partesNome || partesNome.length !== 1) continue;
        const caminho = join(dirLogs, nome);
        let item;
        try {
          item = lstatSync(caminho);
        } catch {
          continue;
        }
        if (infoEhLinkOuJunction(caminho, item)) {
          throw new Error(`log é link ou junction: ${nome}`);
        }
        if (!item.isFile()) continue;
        if (extname(nome).toLowerCase() !== '.log') continue;
        logs.push({ nome, origem: caminho, relDestino: `evidencias/execucoes/${rotuloArquivo}/logs/${nome}` });
      }
    }
  }

  const falhas = [];
  const dirFalhas = join(base, 'falhas');
  if (existsSync(dirFalhas)) {
    const infoDirFalhas = lstatSync(dirFalhas);
    if (infoEhLinkOuJunction(dirFalhas, infoDirFalhas)) {
      throw new Error(`falhas é link ou junction: ${entradaOriginal}`);
    }
    if (infoDirFalhas.isDirectory()) {
      for (const pastaNome of readdirSync(dirFalhas).sort()) {
        const partesPasta = partesRelativasSeguras(pastaNome, { permitirPontoAtual: false });
        if (!partesPasta || partesPasta.length !== 1) continue;
        const pastaOrigem = join(dirFalhas, pastaNome);
        let item;
        try {
          item = lstatSync(pastaOrigem);
        } catch {
          continue;
        }
        if (infoEhLinkOuJunction(pastaOrigem, item)) {
          throw new Error(`pasta de falha é link ou junction: ${pastaNome}`);
        }
        if (!item.isDirectory()) continue;
        const idFalha = `${id}-falha-${String(falhas.length + 1).padStart(2, '0')}`;
        let caso = null;
        let casoJsonDisponivel = false;
        const arquivos = [];
        let manifesto = null;
        for (const nome of readdirSync(pastaOrigem).sort()) {
          const partesNome = partesRelativasSeguras(nome, { permitirPontoAtual: false });
          if (!partesNome || partesNome.length !== 1) continue;
          const caminho = join(pastaOrigem, nome);
          let info;
          try {
            info = lstatSync(caminho);
          } catch {
            continue;
          }
          if (infoEhLinkOuJunction(caminho, info)) {
            throw new Error(`arquivo de falha é link ou junction: ${pastaNome}/${nome}`);
          }
          if (!info.isFile()) continue;
          const ext = extname(nome).toLowerCase();
          if (!EXT_PERMITIDAS.has(ext) || EXT_PROIBIDAS.has(ext)) continue;
          if (EXT_IMAGEM.has(ext) && !assinaturaImagemValida(caminho, ext)) continue;
          let conteudoJson = null;
          if (ext === '.json') {
            try {
              conteudoJson = JSON.parse(readFileSync(caminho, 'utf8'));
              // Só anexo JSON cuja sanitização estrutural continua válida vira link.
              JSON.parse(JSON.stringify(sanitizarDados(conteudoJson, substituicoes)));
            } catch {
              continue;
            }
          }
          arquivos.push({ nome, origem: caminho, ext });
          if (nome === 'caso.json') {
            caso = conteudoJson;
            casoJsonDisponivel = true;
          } else if (ext === '.json' && !manifesto && conteudoJson && typeof conteudoJson === 'object' && typeof conteudoJson.tela === 'string') {
            manifesto = conteudoJson;
          }
        }
        // Caminhos públicos curtos e estáveis para anexos de falha (limite de 260
        // caracteres do Chromium no Windows); o nome original permanece nos dados.
        const relBase = `evidencias/execucoes/${rotuloArquivo}/falhas/f-${hashCurto('falha', id, pastaNome)}`;
        for (const arquivo of arquivos) {
          arquivo.nomePublico =
            arquivo.nome === 'caso.json'
              ? 'caso.json'
              : `a-${hashCurto('anexo', id, pastaNome, arquivo.nome)}${arquivo.ext}`;
        }
        falhas.push({
          id: idFalha,
          nomePasta: pastaNome,
          origem: pastaOrigem,
          caso,
          casoJsonDisponivel,
          arquivos,
          manifesto,
          relBase,
        });
      }
    }
  }

  // Preserva o diagnóstico da primeira falha exportado em falhas/ quando o
  // caso instável veio sem texto de erro em relatorio-execucao.json.
  for (const caso of casos) {
    if (!caso.instavel || caso.erro) continue;
    const chave = chaveTeste(caso.arquivo, caso.titulo);
    const falha = falhas.find(
      (f) =>
        chaveTeste(f.caso?.arquivo, f.caso?.titulo) === chave &&
        (!f.caso?.navegador || String(f.caso.navegador) === caso.navegador) &&
        typeof f.caso?.erro === 'string' &&
        f.caso.erro,
    );
    if (falha) caso.erro = falha.caso.erro;
  }

  const totaisRelatorio = relatorio.totais ?? {};
  const contagemCasos = {
    casos: casos.length,
    aprovados: casos.filter((c) => classeStatus(c.resultado) === 'aprovado').length,
    falhas: casos.filter((c) => classeStatus(c.resultado) === 'falha').length,
    pulados: casos.filter((c) => ['skipped', 'skip'].includes(normalizarStatus(c.resultado))).length,
  };
  const contar = (campo) => {
    const declarado = Number(totaisRelatorio[campo] ?? contagemCasos[campo]) || 0;
    return usouFallbackPlaywright ? Math.max(declarado, contagemCasos[campo]) : declarado;
  };
  const totalCasos = contar('casos');
  const aprovados = contar('aprovados');
  const falhasTotal = contar('falhas');
  const pulados = contar('pulados');
  const instaveisDeclarados = Number(totaisRelatorio.instaveis ?? 0) || 0;
  const instaveisNosCasos = casos.filter((c) => c.instavel).length;
  const instaveis = Math.max(instaveisDeclarados, instaveisNosCasos);
  const navegadores = [...new Set(casos.map((c) => c.navegador).filter(Boolean))].sort();

  return {
    id,
    rotulo: rotuloBase,
    rotuloArquivo,
    origem: limparTexto(relatorio.origem ?? basename(dirEntrada), substituicoesBase),
    origemEntrada: entradaOriginal,
    baseEntrada: base,
    substituicoes,
    relatorio,
    relatorioPlaywright,
    matrizRelatorio,
    casos,
    logs,
    falhas,
    revisao: limparTexto(relatorio.revisao ?? 'desconhecida', substituicoes),
    data: limparTexto(isoValido(relatorio.data), substituicoes),
    selecao: limparTexto(relatorio.selecao ?? '', substituicoes),
    etapa: limparTexto(relatorio.etapa ?? '', substituicoes),
    preparacao: {
      ok: Boolean(relatorio.preparacao?.ok),
      erro: limparTexto(relatorio.preparacao?.erro ?? '', substituicoes),
    },
    ambiente: relatorio.ambiente && typeof relatorio.ambiente === 'object' ? relatorio.ambiente : {},
    totais: { casos: totalCasos, aprovados, falhas: falhasTotal, pulados, instaveis },
    artefatos: relatorio.artefatos ?? {},
    navegadores,
  };
}

// ---------------------------------------------------------------------------
// Modelo: resultados, cenários, telas, lacunas, homologação e divergências
// ---------------------------------------------------------------------------

function montarModelo(opcoes) {
  const { raiz, caminhoMatriz, caminhoHomologacao, execucoesEntrada } = opcoes;
  const { matriz, telas, entradas, totalCenarios } = carregarMatriz(caminhoMatriz);
  const substituicoesBase = [
    [resolve(raiz), '<repo>'],
    [process.cwd(), '<cwd>'],
    [resolve(caminhoMatriz), '<matriz>'],
    [resolve(caminhoHomologacao), '<homologacao>'],
  ];
  const execucoes = execucoesEntrada.map((dir, i) => carregarExecucao(dir, i, substituicoesBase));
  const seguro = (valor) => limparTexto(valor, substituicoesBase);
  const seguroLinha = (valor) => sanitizarTexto(valor, substituicoesBase).trim();
  const seguroDados = (valor) => sanitizarDados(valor, substituicoesBase);
  const revisoesPacotes = [
    ...new Set(
      execucoes
        .map((e) => String(e.revisao ?? '').trim())
        .filter((r) => r && !/^desconhecida$/i.test(r)),
    ),
  ];
  const revisaoCandidata =
    execucoes.length > 0 &&
    revisoesPacotes.length === 1 &&
    execucoes.every((e) => /^[0-9a-f]{7,64}$/i.test(String(e.revisao ?? '').trim()))
      ? revisoesPacotes[0]
      : null;
  const runOrcaTexto = opcoes.runOrca ? seguro(opcoes.runOrca) : null;

  const resultadosPorChave = new Map();
  const todosResultados = [];
  for (const execucao of execucoes) {
    for (const falha of execucao.falhas) {
      falha.arquivosRel = falha.arquivos.map((a) => `${falha.relBase}/${a.nomePublico}`);
      falha.arquivosImagem = falha.arquivos.filter((a) => EXT_IMAGEM.has(a.ext)).map((a) => `${falha.relBase}/${a.nomePublico}`);
      falha.arquivosOriginais = falha.arquivos.map((a) => a.nome);
      falha.imagensOriginais = falha.arquivos.filter((a) => EXT_IMAGEM.has(a.ext)).map((a) => a.nome);
      falha.casoJsonRel = falha.casoJsonDisponivel ? `${falha.relBase}/caso.json` : null;
      falha.linkCaso = falha.casoJsonRel;
    }
    const falhasPorChave = new Map();
    for (const falha of execucao.falhas) {
      const chave = chaveTeste(falha.caso?.arquivo, falha.caso?.titulo);
      if (!falhasPorChave.has(chave)) falhasPorChave.set(chave, []);
      falhasPorChave.get(chave).push(falha);
    }
    for (const caso of execucao.casos) {
      const chave = chaveTeste(caso.arquivo, caso.titulo);
      const candidatas = falhasPorChave.get(chave) ?? [];
      const falha =
        candidatas.find((f) => String(f.caso?.navegador ?? '') === caso.navegador) ??
        candidatas.find((f) => !f.caso?.navegador) ??
        (classeStatus(caso.resultado) === 'falha' ? candidatas[0] : null) ??
        null;
      const erroDiagnostico =
        caso.erro ||
        (caso.instavel && typeof falha?.caso?.erro === 'string' ? falha.caso.erro : '');
      const resultado = {
        chave,
        execucaoId: execucao.id,
        execucaoRotulo: execucao.rotuloArquivo,
        execucaoOrigem: execucao.origemEntrada,
        execucaoRevisao: execucao.revisao,
        execucaoData: execucao.data,
        execucaoSelecao: execucao.selecao,
        arquivo: caso.arquivo,
        titulo: caso.titulo,
        navegador: caso.navegador,
        status: caso.resultado,
        statusClasse: classeStatus(caso.resultado),
        instavel: Boolean(caso.instavel),
        duracaoMs: caso.duracaoMs,
        erro: erroDiagnostico,
        anexos: caso.anexos,
        falha,
      };
      if (!resultadosPorChave.has(chave)) resultadosPorChave.set(chave, []);
      resultadosPorChave.get(chave).push(resultado);
      todosResultados.push(resultado);
    }
  }

  // O relatório da matriz embutido em cada pacote é histórico: pode ser de uma
  // revisão anterior da matriz; divergências são registradas, não escondidas.
  const resumoCalculado = {
    telas: telas.length,
    entradas: entradas.length,
    cenariosSpec: totalCenarios,
    comTeste: 0,
    comTesteParcial: 0,
    homologacaoPendente: 0,
    vinculos: 0,
    semTeste: 0,
  };
  const cacheSpecs = new Map();
  const cenarios = [];
  const porTela = new Map();
  for (const tela of telas) porTela.set(tela.id, []);
  const classesPorChave = new Map();
  for (const [chave, resultados] of resultadosPorChave.entries()) {
    classesPorChave.set(chave, new Set(resultados.map((r) => r.statusClasse)));
  }
  const chavesComConflito = new Set(
    [...classesPorChave.entries()].filter(([, classes]) => classes.size > 1).map(([chave]) => chave),
  );

  for (const entrada of entradas) {
    const linksEntrada = Array.isArray(entrada.testes) ? entrada.testes : [];
    resumoCalculado.vinculos += linksEntrada.length;
    for (const tituloCenario of entrada.cenariosSpec ?? []) {
      const links = linksEntrada.filter((t) => t.cenario === tituloCenario);
      const detalhes = detalhesDoCenario(raiz, entrada, tituloCenario, cacheSpecs);
      const chavesLinks = [...new Set(links.map((l) => chaveTeste(l.arquivo, l.titulo)))];
      const resultadosLinks = [];
      const vistos = new Set();
      for (const chave of chavesLinks) {
        for (const r of resultadosPorChave.get(chave) ?? []) {
          const idResultado = `${r.execucaoId}|${r.navegador}|${r.arquivo}|${r.titulo}|${r.status}|${r.duracaoMs}`;
          if (vistos.has(idResultado)) continue;
          vistos.add(idResultado);
          resultadosLinks.push(r);
        }
      }
      const linksSemResultado = chavesLinks.filter((chave) => !(resultadosPorChave.get(chave)?.length));
      const classes = resultadosLinks.map((r) => r.statusClasse);
      const instavel = resultadosLinks.some((r) => r.instavel);
      const semTeste = links.length === 0;
      const parcial = links.length > 0 && links.every((l) => Boolean(l.observacao));
      const homologacaoPendente =
        String(entrada.verificacao ?? '').includes('homologacao') &&
        !links.some((l) => l.cenario === tituloCenario && l.homologacao === true);
      const conflito = chavesLinks.some((chave) => chavesComConflito.has(chave));

      let execucao;
      if (semTeste) execucao = 'sem_teste';
      else if (!resultadosLinks.length) execucao = 'nao_executado';
      else if (classes.includes('falha')) execucao = 'falha';
      else if (classes.includes('bloqueado')) execucao = 'bloqueado';
      else if (instavel) execucao = 'instavel';
      else if (linksSemResultado.length > 0) execucao = 'nao_executado';
      else if (classes.every((c) => c === 'aprovado')) execucao = 'aprovado';
      else execucao = 'bloqueado';

      let aceite;
      if (semTeste) aceite = 'sem_teste';
      else if (execucao === 'falha') aceite = 'falha';
      else if (execucao === 'bloqueado') aceite = 'bloqueado';
      else if (execucao === 'nao_executado') aceite = 'nao_executado';
      else if (execucao === 'instavel') aceite = 'instavel';
      else if (homologacaoPendente) aceite = 'homologacao_pendente';
      else if (parcial) aceite = 'parcial';
      else aceite = 'aceito';

      if (links.length > 0) resumoCalculado.comTeste += 1;
      else resumoCalculado.semTeste += 1;
      if (parcial) resumoCalculado.comTesteParcial += 1;
      if (homologacaoPendente) resumoCalculado.homologacaoPendente += 1;

      const execucoesComPreparacaoFalha = execucoes.filter((e) => !e.preparacao.ok);
      const motivos = [];
      if (semTeste) motivos.push('Cenário sem vínculo de teste na matriz (lacuna SEM_TESTE).');
      if (!semTeste && !resultadosLinks.length) {
        motivos.push('Nenhum resultado localizado nas execuções fornecidas.');
        const selecoes = [...new Set(links.map((l) => l.selecao).filter(Boolean))];
        if (selecoes.length) motivos.push(`Seleção especial exigida: ${selecoes.join('; ')}.`);
        if (execucoesComPreparacaoFalha.length) {
          motivos.push(`Execução com preparação falhada: ${execucoesComPreparacaoFalha.map((e) => e.rotuloArquivo).join(', ')}.`);
        }
      }
      if (linksSemResultado.length && resultadosLinks.length) {
        motivos.push(`Parte dos vínculos sem resultado nas execuções: ${linksSemResultado.join(', ')}.`);
      }
      if (execucao === 'falha') {
        const erros = resultadosLinks
          .filter((r) => r.statusClasse === 'falha')
          .map((r) => limparTexto(r.erro, substituicoesBase).slice(0, 240))
          .filter(Boolean);
        motivos.push(`Falha observada: ${erros.join(' | ') || 'erro sem mensagem'}`);
      }
      if (execucao === 'bloqueado') {
        motivos.push(`Resultado bloqueado/skip nas execuções: ${resultadosLinks.filter((r) => r.statusClasse === 'bloqueado').map((r) => `${r.navegador || 'navegador'}=${r.status}`).join(', ')}.`);
      }
      if (instavel) {
        const diagnosticos = resultadosLinks
          .filter((r) => r.instavel)
          .map((r) => {
            const msg = limparTexto(r.erro, substituicoesBase).slice(0, 240);
            const falha = r.falha ? ` [falha inicial: ${r.falha.relBase}]` : '';
            return `${r.execucaoRotulo}/${r.navegador || 'navegador'}=${r.status}${falha}${msg ? `: ${msg}` : ''}`;
          });
        motivos.push(
          `Resultado final instável (passou após retry; não conta como aceite): ${diagnosticos.join(' | ') || 'sem diagnóstico textual'}`,
        );
      }
      if (homologacaoPendente) {
        motivos.push('Homologação real pendente no registro (docs/homologacao-e2e.md); contrato local não quita o aceite.');
      }
      if (parcial) {
        const obs = [...new Set(links.map((l) => l.observacao).filter(Boolean))];
        motivos.push(`Vínculo parcial: ${obs.join(' | ')}`);
      }
      if (conflito) {
        const detalhesConflito = resultadosLinks
          .filter((r) => chavesComConflito.has(r.chave))
          .map((r) => `${r.execucaoRotulo}/${r.navegador || 'navegador'}=${r.status}`);
        motivos.push(`Histórico conflitante para o mesmo teste: ${[...new Set(detalhesConflito)].join('; ')}.`);
      }
      if (!motivos.length && aceite === 'aceito') {
        motivos.push('Todos os vínculos executados passaram nas execuções fornecidas.');
      }
      const ancora = `cenario-${slug(seguroLinha(entrada.id))}-${slug(seguroLinha(tituloCenario))}`;
      const item = {
        id: seguroLinha(`${entrada.id}#${tituloCenario}`),
        ancora,
        entradaId: seguroLinha(entrada.id),
        entradaTitulo: seguro(entrada.titulo),
        requisito: seguro(entrada.requisito),
        moduloSpec: seguro(entrada.moduloSpec),
        spec: seguro(entrada.spec),
        lote: seguro(entrada.lote),
        telas: Array.isArray(entrada.telas) ? entrada.telas.map((t) => seguroLinha(t)) : [],
        papel: seguro(entrada.papel),
        categoria: seguro(entrada.categoria),
        verificacao: seguro(entrada.verificacao),
        titulo: seguroLinha(tituloCenario),
        roteiro: detalhes.roteiro.map((x) => seguro(x)),
        esperado: detalhes.esperado.map((x) => seguro(x)),
        bullets: detalhes.bullets.map((b) => ({ rotulo: seguro(b.rotulo), texto: seguro(b.texto) })),
        links: links.map((l) => ({
          cenario: seguroLinha(l.cenario),
          arquivo: seguroLinha(normalizarArquivo(l.arquivo)),
          titulo: seguroLinha(l.titulo),
          selecao: l.selecao != null ? seguro(l.selecao) : null,
          observacao: l.observacao != null ? seguro(l.observacao) : null,
          homologacao: l.homologacao === true,
        })),
        linksSemResultado: linksSemResultado.map((chave) => seguroLinha(chave)),
        resultados: resultadosLinks.map((r) => ({
          execucaoId: seguro(r.execucaoId),
          execucaoRotulo: seguro(r.execucaoRotulo),
          execucaoRevisao: seguro(r.execucaoRevisao),
          execucaoSelecao: seguro(r.execucaoSelecao),
          navegador: seguro(r.navegador),
          status: seguro(r.status),
          statusClasse: r.statusClasse,
          instavel: Boolean(r.instavel),
          duracaoMs: r.duracaoMs,
          erro: limparTexto(r.erro, substituicoesBase).slice(0, 800),
          falhaId: r.falha?.id ?? null,
          falhaLink: r.falha?.relBase ?? null,
          falhaCasoJson: r.falha?.casoJsonRel ?? null,
        })),
        execucao,
        aceite,
        instavel,
        parcial,
        homologacaoPendente,
        conflito,
        motivos: motivos.map((m) => seguro(m)),
        evidenciasAprovadas: [],
      };
      cenarios.push(item);
      for (const telaId of item.telas) {
        if (!porTela.has(telaId)) porTela.set(telaId, []);
        porTela.get(telaId).push(item);
      }
    }
  }

  // Evidências visuais/funcionais aprovadas de gates anteriores: entrada
  // explícita com proveniência e vínculo obrigatório com cenário da matriz.
  // É prova adicional; não altera o aceite calculado nem substitui homologação.
  const evidenciasAprovadas = [];
  const evidenciasAprovadasPorTela = new Map();
  const _evidenciasAprovadasInternas = [];
  let sequenciaAprovada = 0;
  for (const pacoteManifesto of carregarItensEvidenciasAprovadas(opcoes.evidenciasAprovadas)) {
    const dados = pacoteManifesto.item;
    sequenciaAprovada += 1;
    const idBase =
      slug(limparTexto(String(dados.id ?? dados.caso ?? dados.idVisual ?? `aprovada-${sequenciaAprovada}`), substituicoesBase)) ||
      `aprovada-${sequenciaAprovada}`;
    let id = idBase;
    for (let n = 2; evidenciasAprovadas.some((e) => e.id === id); n += 1) id = `${idBase}-${n}`;
    const revisaoObj = dados.revisao && typeof dados.revisao === 'object' ? dados.revisao : {};
    const gate = limparTexto(dados.gate ?? dados.etapa ?? dados.origemGate ?? '', substituicoesBase);
    const proveniencia = limparTexto(dados.proveniencia ?? dados.origem ?? dados.fonte ?? revisaoObj.revisor ?? '', substituicoesBase);
    if (!proveniencia) throw new Error(`evidência aprovada ${id} sem proveniência (informe proveniencia/origem/gate)`);
    const revisao = limparTexto(
      typeof dados.revisao === 'string' ? dados.revisao : (dados.revisaoGit ?? dados.commit ?? revisaoObj.revisaoGit ?? ''),
      substituicoesBase,
    );
    const data = limparTexto(dados.data ?? revisaoObj.data ?? '', substituicoesBase);
    const resultado = limparTexto(dados.resultado ?? dados.status ?? revisaoObj.status ?? 'aprovado', substituicoesBase);
    if (!/^(aprovad|revisad|ok|passed|aceit)/i.test(resultado)) {
      throw new Error(`evidência aprovada ${id} precisa ter resultado aprovado/revisada: ${resultado}`);
    }
    const decisao = limparTexto(dados.decisao ?? revisaoObj.decisao ?? '', substituicoesBase);
    const arquivoTeste = normalizarArquivo(dados.arquivo ?? dados.teste?.arquivo ?? dados.casoTeste?.arquivo ?? '');
    const tituloTeste = String(dados.titulo ?? dados.teste?.titulo ?? dados.tituloCaso ?? dados.casoTeste?.titulo ?? '');
    const entradaId = dados.entradaId ?? dados.entrada?.id ?? (typeof dados.entrada === 'string' ? dados.entrada : null);
    const cenarioTitulo = dados.cenario ?? dados.tituloCenario ?? dados.entrada?.cenario ?? null;
    const idCenario = dados.idCenario ?? dados.cenarioId ?? (typeof dados.id === 'string' && dados.id.includes('#') ? dados.id : null);
    const caso = dados.caso ?? dados.idVisual ?? (dados.id != null ? String(dados.id) : null);
    let tela = dados.tela ? String(dados.tela).toUpperCase() : null;
    if (!tela) {
      const achado = /\b([AB]\d{2})\b/.exec(`${caso ?? ''} ${tituloTeste} ${arquivoTeste}`);
      if (achado) tela = achado[1];
    }
    const encontrados = [];
    const adicionarCenario = (c) => {
      if (c && !encontrados.includes(c)) encontrados.push(c);
    };
    if (idCenario) cenarios.filter((c) => c.id === idCenario).forEach(adicionarCenario);
    if (entradaId && cenarioTitulo) {
      cenarios.filter((c) => c.entradaId === entradaId && c.titulo === cenarioTitulo).forEach(adicionarCenario);
    }
    if (arquivoTeste && tituloTeste) {
      const chave = chaveTeste(arquivoTeste, tituloTeste);
      cenarios.filter((c) => c.links.some((l) => chaveTeste(l.arquivo, l.titulo) === chave)).forEach(adicionarCenario);
    }
    if (caso) cenarios.filter((c) => c.titulo === caso).forEach(adicionarCenario);
    if (!encontrados.length) {
      throw new Error(`evidência aprovada ${id} sem vínculo com cenário (informe entradaId+cenario, idCenario ou arquivo+titulo de um teste da matriz)`);
    }
    const pares = [];
    const vistosNomes = new Set(['manifesto.json']);
    const nomeUnico = (nomeOriginal) => {
      const base = basename(nomeOriginal).replace(/[^A-Za-z0-9._-]/g, '_') || 'arquivo';
      let nome = base;
      const ext = extname(base);
      const raizNome = ext ? base.slice(0, -ext.length) : base;
      for (let n = 2; vistosNomes.has(nome.toLowerCase()); n += 1) nome = `${raizNome}-${n}${ext}`;
      vistosNomes.add(nome.toLowerCase());
      return nome;
    };
    const relativoSeguro = (valor, contexto) => {
      const partes = partesRelativasSeguras(valor, { permitirPontoAtual: true });
      if (!partes) {
        throw new Error(`caminho inválido (${contexto}) na evidência aprovada ${id}: ${valor}`);
      }
      const origem = resolve(pacoteManifesto.dirBase, ...partes);
      if (!existsSync(origem)) throw new Error(`arquivo ausente na evidência aprovada ${id}: ${valor}`);
      const baseReal = realpathSync(pacoteManifesto.dirBase);
      const origemReal = realpathSync(origem);
      if (!caminhoDentro(baseReal, origemReal) || mesmoCaminho(baseReal, origemReal)) {
        throw new Error(`caminho fora do diretório do manifesto na evidência aprovada ${id}: ${valor}`);
      }
      const info = lstatSync(origem);
      if (infoEhLinkOuJunction(origem, info) || !info.isFile()) throw new Error(`arquivo não regular na evidência aprovada ${id}: ${valor}`);
      return origem;
    };
    const adicionarArquivo = (origem, nomeOriginal) => {
      if (mesmoCaminho(origem, pacoteManifesto.manifestoOrigem)) return;
      const ext = extname(origem).toLowerCase();
      if (!EXT_PERMITIDAS.has(ext) || EXT_PROIBIDAS.has(ext)) {
        throw new Error(`tipo de arquivo não permitido na evidência aprovada ${id}: ${basename(origem)}`);
      }
      if (EXT_IMAGEM.has(ext) && !assinaturaImagemValida(origem, ext)) {
        throw new Error(`imagem inválida na evidência aprovada ${id}: ${basename(origem)}`);
      }
      pares.push({ origem, nome: nomeUnico(nomeOriginal ?? basename(origem)) });
    };
    const arquivosDeclarados = dados.arquivos ?? dados.anexos ?? dados.ficheiros ?? null;
    const pastaRel = dados.pasta ?? dados.diretorio ?? null;
    if (Array.isArray(arquivosDeclarados) && arquivosDeclarados.length > 0) {
      for (const nome of arquivosDeclarados) {
        const origem = relativoSeguro(nome, 'arquivos');
        adicionarArquivo(origem, basename(origem));
      }
    } else if (pastaRel) {
      const partesPasta = partesRelativasSeguras(pastaRel, { permitirPontoAtual: true });
      if (!partesPasta) {
        throw new Error(`pasta inválida na evidência aprovada ${id}: ${pastaRel}`);
      }
      const pastaAbs = resolve(pacoteManifesto.dirBase, ...partesPasta);
      if (!existsSync(pastaAbs)) {
        throw new Error(`pasta de evidência aprovada inválida: ${pastaRel}`);
      }
      const baseReal = realpathSync(pacoteManifesto.dirBase);
      const pastaReal = realpathSync(pastaAbs);
      if (!caminhoDentro(baseReal, pastaReal) || mesmoCaminho(baseReal, pastaReal)) {
        throw new Error(`pasta fora do diretório do manifesto na evidência aprovada ${id}: ${pastaRel}`);
      }
      const infoPasta = lstatSync(pastaAbs);
      if (infoEhLinkOuJunction(pastaAbs, infoPasta) || !infoPasta.isDirectory()) {
        throw new Error(`pasta de evidência aprovada inválida: ${pastaRel}`);
      }
      for (const nome of readdirSync(pastaAbs).sort()) {
        const partesNome = partesRelativasSeguras(nome, { permitirPontoAtual: false });
        if (!partesNome || partesNome.length !== 1) {
          throw new Error(`arquivo inválido na pasta da evidência aprovada ${id}: ${nome}`);
        }
        const relArquivo = [...partesPasta, ...partesNome].join('/');
        const origem = relativoSeguro(relArquivo, 'pasta');
        adicionarArquivo(origem, nome);
      }
    } else if (pacoteManifesto.baseName.endsWith('--revisao.json')) {
      const prefixoRevisao = String(dados.id ?? caso ?? '').trim();
      if (prefixoRevisao) {
        for (const nome of readdirSync(pacoteManifesto.dirBase).sort()) {
          if (!nome.startsWith(`${prefixoRevisao}--`)) continue;
          const origem = relativoSeguro(nome, 'revisão');
          if (!mesmoCaminho(origem, pacoteManifesto.manifestoOrigem)) adicionarArquivo(origem, nome);
        }
      }
    }
    const pastaRelPublica = `evidencias/aprovadas/${id}`;
    const arquivosPublicos = ['manifesto.json', ...pares.map((p) => p.nome)].map((n) => `${pastaRelPublica}/${n}`);
    const imagensPublicas = arquivosPublicos.filter((a) => EXT_IMAGEM.has(extname(a).toLowerCase()));
    const evidencia = {
      id,
      ancora: `evidencia-aprovada-${id}`,
      gate,
      proveniencia,
      revisao,
      data,
      resultado,
      decisao,
      caso: caso ? limparTexto(caso, substituicoesBase) : null,
      tela: tela ? seguroLinha(tela) : null,
      arquivo: seguroLinha(arquivoTeste),
      titulo: limparTexto(tituloTeste, substituicoesBase),
      cenarios: encontrados.map((c) => ({ id: c.id, titulo: c.titulo, ancora: c.ancora })),
      arquivos: arquivosPublicos,
      imagens: imagensPublicas,
      pastaRel: pastaRelPublica,
      observacao: limparTexto(dados.observacao ?? '', substituicoesBase),
    };
    evidenciasAprovadas.push(evidencia);
    _evidenciasAprovadasInternas.push({ ...evidencia, manifestoOrigem: pacoteManifesto.manifestoOrigem, arquivosOrigem: pares });
    const resumoEv = {
      id,
      ancora: evidencia.ancora,
      gate,
      proveniencia,
      revisao,
      data,
      resultado,
      arquivos: arquivosPublicos,
      imagens: imagensPublicas,
    };
    const telasVinculadas = new Set();
    for (const c of encontrados) {
      c.evidenciasAprovadas.push(resumoEv);
      for (const telaId of c.telas) telasVinculadas.add(telaId);
    }
    if (tela && porTela.has(tela)) telasVinculadas.add(tela);
    for (const telaId of telasVinculadas) {
      if (!evidenciasAprovadasPorTela.has(telaId)) evidenciasAprovadasPorTela.set(telaId, []);
      evidenciasAprovadasPorTela.get(telaId).push(resumoEv);
    }
  }

  const contagem = (campo) => {
    const mapa = {};
    for (const c of cenarios) mapa[c[campo]] = (mapa[c[campo]] ?? 0) + 1;
    return mapa;
  };
  const resumo = {
    ...resumoCalculado,
    telasComCobertura: telas.filter((t) => (porTela.get(t.id) ?? []).length > 0).length,
    porAceite: contagem('aceite'),
    porExecucao: contagem('execucao'),
    conflitos: 0,
    parciais: cenarios.filter((c) => c.parcial).length,
    instaveis: cenarios.filter((c) => c.instavel).length,
    evidenciasAprovadas: evidenciasAprovadas.length,
  };

  const comparacoesMatriz = execucoes.map((execucao) => {
    const rel = execucao.matrizRelatorio;
    if (!rel || !rel.resumo || typeof rel.resumo !== 'object' || Array.isArray(rel.resumo)) {
      return {
        execucaoId: seguro(execucao.id),
        execucaoRotulo: seguro(execucao.rotuloArquivo),
        disponivel: false,
        compativel: null,
        diferencas: [],
        resumo: null,
      };
    }
    const mapaRel = rel.resumo;
    const campos = [
      ['telasNaMatriz', resumoCalculado.telas],
      ['entradas', resumoCalculado.entradas],
      ['cenariosSpec', resumoCalculado.cenariosSpec],
      ['comTeste', resumoCalculado.comTeste],
      ['comTesteParcial', resumoCalculado.comTesteParcial],
      ['homologacaoPendente', resumoCalculado.homologacaoPendente],
      ['vinculos', resumoCalculado.vinculos],
      ['semTeste', resumoCalculado.semTeste],
    ];
    const diferencas = [];
    for (const [campo, atual] of campos) {
      if (Number(mapaRel[campo]) !== Number(atual)) {
        const noPacote = mapaRel[campo] ?? null;
        diferencas.push({
          campo,
          noPacote: typeof noPacote === 'string' ? seguro(noPacote) : noPacote,
          naMatrizAtual: atual,
        });
      }
    }
    const valorResumo = (valor) => (typeof valor === 'string' ? seguro(valor) : valor ?? null);
    return {
      execucaoId: seguro(execucao.id),
      execucaoRotulo: seguro(execucao.rotuloArquivo),
      disponivel: true,
      compativel: diferencas.length === 0,
      diferencas,
      resumo: {
        modo: valorResumo(rel.modo),
        telasInventario: valorResumo(rel.resumo.telasInventario),
        telasNaMatriz: valorResumo(rel.resumo.telasNaMatriz),
        entradas: valorResumo(rel.resumo.entradas),
        cenariosSpec: valorResumo(rel.resumo.cenariosSpec),
        comTeste: valorResumo(rel.resumo.comTeste),
        comTesteParcial: valorResumo(rel.resumo.comTesteParcial),
        homologacaoPendente: valorResumo(rel.resumo.homologacaoPendente),
        vinculos: valorResumo(rel.resumo.vinculos),
        semTeste: valorResumo(rel.resumo.semTeste),
        orfaos: valorResumo(rel.resumo.orfaos),
        erros: valorResumo(rel.resumo.erros),
      },
      erros: seguroDados(Array.isArray(rel.erros) ? rel.erros : []),
      lacunas: seguroDados(Array.isArray(rel.lacunas) ? rel.lacunas : []),
    };
  });

  let textoHomologacao = '';
  if (existsSync(caminhoHomologacao)) {
    const infoHomologacao = lstatSync(caminhoHomologacao);
    if (!infoEhLinkOuJunction(caminhoHomologacao, infoHomologacao) && infoHomologacao.isFile()) {
      textoHomologacao = readFileSync(caminhoHomologacao, 'utf8');
    }
  }
  const registroHomologacao = parseHomologacao(textoHomologacao, { revisaoCandidata });
  const linhasHomologacaoBase = Array.isArray(registroHomologacao?.linhas)
    ? registroHomologacao.linhas.map((l) => ({
        ...l,
        cenario: seguro(l.cenario),
        plataforma: seguro(l.plataforma),
        revisao: seguro(l.revisao),
        data: seguro(l.data),
        resultado: seguro(l.resultado),
        evidencias: seguro(l.evidencias),
        aceite: seguro(l.aceite),
      }))
    : [];
  const autorizacaoExcecoes75 = parseAutorizacoesExcecoes75(textoHomologacao);
  const codigosAutorizados = autorizacaoExcecoes75.codigos;
  const linhaHomologacaoAprovada = (l) =>
    l.status === 'APROVADO' &&
    l.completo &&
    l.evidenciasValidas &&
    l.aceiteValido &&
    l.revisaoValida &&
    l.revisaoCompativel !== false &&
    !l.divergenciaRevisao &&
    !l.registroObsoleto;
  const linhaHomologacaoDispensavel = (l, codigo) => {
    if (!codigo || !codigosAutorizados.includes(codigo) || linhaHomologacaoAprovada(l)) return false;
    if (l.status === 'REPROVADO' || l.divergenciaRevisao || l.registroObsoleto) return false;
    if (/^APROVADO\b/i.test(l.resultado)) return false;
    if (revisaoCandidata && l.revisaoValida && l.revisaoCompativel === false) return false;
    // Só dispensa pendência real explicitamente declarada como PENDENTE ou
    // BLOQUEADO no resultado; status desconhecido, incompleto ou ambíguo bloqueia.
    if (l.status !== 'PENDENTE' && l.status !== 'BLOQUEADO') return false;
    if (!resultadoExplicitamentePendenteOuBloqueado(l.resultado)) return false;
    if (registroHomologacaoIndicaFalhaOuInvalidez(l)) return false;
    // Célula preenchida com algo que não é marcador de pendência precisa ser
    // um registro válido: evidência fora do pacote/inexistente ou revisão que
    // não parece commit bloqueia em vez de virar dispensa.
    if (!celulaHomologacaoPendenteOuVazia(l.evidencias) && !l.evidenciasValidas) return false;
    if (!celulaHomologacaoPendenteOuVazia(l.revisao) && !l.revisaoValida) return false;
    if (!celulaHomologacaoPendenteOuVazia(l.aceite) && !l.aceiteValido) return false;
    return true;
  };
  const linhasHomologacao = linhasHomologacaoBase.map((l) => {
    const roteiroId = identificadorRoteiroHomologacao(l.cenario);
    const codigo = codigoExcecaoDaLinhaHomologacao(l.cenario);
    const roteiroEsperado = roteiroId != null && ROTEIROS_EXCECOES_75.includes(roteiroId);
    let situacao = null;
    if (codigosAutorizados.length) {
      if (linhaHomologacaoAprovada(l)) situacao = 'aprovada';
      else if (linhaHomologacaoDispensavel(l, codigo)) situacao = 'dispensada';
      else situacao = 'bloqueia';
    }
    return {
      ...l,
      roteiroId,
      excecaoAceite75: situacao ? { codigo, roteiroId, roteiroEsperado, situacao } : null,
    };
  });
  const linhasHomologacaoNaoAprovadas = linhasHomologacao.filter((l) => !linhaHomologacaoAprovada(l));
  const linhasHomologacaoDispensadas = linhasHomologacaoNaoAprovadas.filter(
    (l) => l.excecaoAceite75?.situacao === 'dispensada',
  );
  const linhasHomologacaoMantidas = linhasHomologacaoNaoAprovadas.filter(
    (l) => l.excecaoAceite75?.situacao !== 'dispensada',
  );
  const roteirosPresentes = [
    ...new Set(
      linhasHomologacao
        .map((l) => l.roteiroId)
        .filter((id) => id != null && ROTEIROS_EXCECOES_75.includes(id)),
    ),
  ];
  const roteirosFaltantes = ROTEIROS_EXCECOES_75.filter((id) => !roteirosPresentes.includes(id));
  const linhasForaDosRoteiros = linhasHomologacao.filter(
    (l) => l.roteiroId == null || !ROTEIROS_EXCECOES_75.includes(l.roteiroId),
  );
  const inventarioRoteirosCompleto =
    roteirosFaltantes.length === 0 && linhasForaDosRoteiros.length === 0;
  const homologacaoGateDispensada =
    codigosAutorizados.length > 0 &&
    inventarioRoteirosCompleto &&
    linhasHomologacaoNaoAprovadas.length > 0 &&
    linhasHomologacaoDispensadas.length > 0 &&
    linhasHomologacaoMantidas.length === 0;
  const homologacao = {
    encontrado: textoHomologacao.length > 0,
    caminhoOriginal: seguro(relative(raiz, caminhoHomologacao).split(sep).join('/')),
    revisaoCandidata,
    revisoesPacotes: revisoesPacotes.map((r) => seguro(r)),
    registro: { ...(registroHomologacao ?? {}), linhas: linhasHomologacao },
    textoSanitizado: sanitizarTexto(textoHomologacao, substituicoesBase),
  };
  // Preserva a regra preexistente de homologação aprovada (inclusive quando
  // não há tabela de exceções); o inventário obrigatório só condiciona a
  // dispensa das pendências desta mudança.
  const homologacaoTodosAprovados =
    linhasHomologacao.length > 0 && linhasHomologacao.every(linhaHomologacaoAprovada);
  const homologacaoLiberadaNoGate =
    inventarioRoteirosCompleto && (homologacaoGateDispensada || homologacaoTodosAprovados);

  // Anota somente os cenários da matriz com homologação pendente, sem alterar
  // o aceite técnico: a exceção dispensa apenas a pendência real no gate
  // quando todos os códigos do cenário estão autorizados, os dez roteiros
  // estão presentes no registro e não há lacuna, cobertura parcial, falha,
  // bloqueio, instabilidade ou conflito.
  const cenariosDispensadosGate = [];
  for (const c of cenarios) {
    if (!c.homologacaoPendente || !codigosAutorizados.length) continue;
    const codigos = codigosExcecaoDaEntradaMatriz(c.entradaId);
    const coberto = codigos.length > 0 && codigos.every((codigo) => codigosAutorizados.includes(codigo));
    const impedimentos = [];
    if (!coberto) impedimentos.push('entrada fora das exceções autorizadas');
    if (c.aceite !== 'homologacao_pendente') impedimentos.push(`aceite atual ${c.aceite}`);
    if (c.parcial) impedimentos.push('cobertura parcial (vínculo com observação)');
    if (c.conflito) impedimentos.push('histórico conflitante');
    if (c.instavel) impedimentos.push('resultado instável');
    if (c.links.length === 0) impedimentos.push('vínculo ausente');
    if (!homologacaoLiberadaNoGate) {
      if (linhasForaDosRoteiros.length) {
        const fora = linhasForaDosRoteiros
          .map((l) => l.roteiroId ?? l.cenario)
          .join(', ');
        impedimentos.push(`registro com roteiro fora dos dez obrigatórios: ${fora}`);
      }
      if (roteirosFaltantes.length) {
        impedimentos.push(`roteiros ausentes no registro: ${roteirosFaltantes.join(', ')}`);
      }
      if (linhasHomologacaoMantidas.length) {
        impedimentos.push('registro de homologação com linha não dispensada');
      }
      if (
        !linhasForaDosRoteiros.length &&
        !roteirosFaltantes.length &&
        !linhasHomologacaoMantidas.length &&
        !homologacaoTodosAprovados
      ) {
        impedimentos.push('homologação real pendente não comprovada no registro');
      }
    }
    const dispensada =
      homologacaoLiberadaNoGate && coberto && impedimentos.length === 0;
    c.excecaoAceite75 = { codigos, dispensada, impedimentos: impedimentos.map(seguro) };
    if (dispensada) {
      cenariosDispensadosGate.push(c);
      const nomes = codigos.map((codigo) => EXCECOES_ACEITE_75[codigo].nome).join(', ');
      c.motivos.push(
        seguro(
          `Exceção 7.5 (${nomes}): pendência real de homologação dispensada no gate; homologação real segue PENDENTE e o resultado local não é promovido.`,
        ),
      );
    } else {
      c.motivos.push(
        seguro(
          `Exceção 7.5: pendência real não dispensada no gate (${impedimentos.join('; ')}); homologação real segue PENDENTE e o resultado local não é promovido.`,
        ),
      );
    }
  }
  const cenariosHomologacaoPendente = cenarios.filter((c) => c.homologacaoPendente);
  const cenariosMantidosGate = cenariosHomologacaoPendente.filter((c) => !c.excecaoAceite75?.dispensada);

  homologacao.resumo = {
    total: linhasHomologacao.length,
    aprovados: linhasHomologacao.filter((l) => l.status === 'APROVADO').length,
    pendentes: linhasHomologacao.filter((l) => l.status === 'PENDENTE').length,
    bloqueados: linhasHomologacao.filter((l) => l.status === 'BLOQUEADO').length,
    reprovados: linhasHomologacao.filter((l) => l.status === 'REPROVADO').length,
    divergentes: linhasHomologacao.filter((l) => l.divergenciaRevisao).length,
    revisaoCandidata,
    todosAprovados: homologacaoTodosAprovados,
  };

  // Prova visual/falhas por tela: usa o manifesto (campo tela) e o título.
  const provaVisualPorTela = new Map();
  for (const execucao of execucoes) {
    for (const falha of execucao.falhas) {
      let tela = typeof falha.manifesto?.tela === 'string' ? falha.manifesto.tela.toUpperCase() : null;
      if (!tela) {
        const texto = `${falha.caso?.titulo ?? ''} ${falha.caso?.arquivo ?? ''}`;
        const achado = /\b([AB]\d{2})\b/.exec(texto);
        if (achado) tela = achado[1];
      }
      if (!tela || !porTela.has(tela)) continue;
      if (!provaVisualPorTela.has(tela)) provaVisualPorTela.set(tela, []);
      provaVisualPorTela.get(tela).push({
        execucaoId: seguro(execucao.id),
        execucaoRotulo: seguro(execucao.rotuloArquivo),
        falhaId: seguro(falha.id),
        titulo: seguro(falha.caso?.titulo ?? falha.nomePasta),
        arquivo: seguro(normalizarArquivo(falha.caso?.arquivo ?? '')),
        erro: limparTexto(falha.caso?.erro ?? '', substituicoesBase).slice(0, 800),
        relBase: falha.relBase,
        casoJsonRel: falha.casoJsonRel,
        imagens: falha.arquivosImagem,
        imagensOriginais: falha.imagensOriginais,
        arquivos: falha.arquivosRel,
        arquivosOriginais: falha.arquivosOriginais,
        manifesto: seguroDados(falha.manifesto),
      });
    }
  }

  // Detalhes de execuções para o HTML/JSON, sem caminhos absolutos.
  const execucoesPublicas = execucoes.map((execucao) => ({
    id: seguro(execucao.id),
    rotulo: seguro(execucao.rotulo),
    rotuloArquivo: seguro(execucao.rotuloArquivo),
    origem: seguro(execucao.origem),
    ancora: `execucao-${slug(execucao.rotuloArquivo)}`,
    revisao: seguro(execucao.revisao),
    data: seguro(execucao.data),
    selecao: seguro(execucao.selecao),
    etapa: seguro(execucao.etapa),
    preparacao: {
      ok: execucao.preparacao.ok,
      erro: seguro(execucao.preparacao.erro),
    },
    ambiente: {
      os: seguro(execucao.ambiente.os ?? ''),
      powershell: seguro(execucao.ambiente.powershell ?? ''),
      node: seguro(execucao.ambiente.node ?? ''),
      ci: Boolean(execucao.ambiente.ci),
      githubRunId: execucao.ambiente.githubRunId != null ? seguro(execucao.ambiente.githubRunId) : null,
      githubJob: execucao.ambiente.githubJob != null ? seguro(execucao.ambiente.githubJob) : null,
    },
    totais: execucao.totais,
    artefatos: seguroDados(execucao.artefatos),
    navegadores: execucao.navegadores.map((n) => seguro(n)),
    links: {
      relatorioExecucao: `evidencias/execucoes/${execucao.rotuloArquivo}/relatorio-execucao.json`,
      relatorioPlaywright: execucao.relatorioPlaywright
        ? `evidencias/execucoes/${execucao.rotuloArquivo}/relatorio-playwright.json`
        : null,
      matrizRelatorio: execucao.matrizRelatorio
        ? `evidencias/execucoes/${execucao.rotuloArquivo}/matriz-relatorio.json`
        : null,
    },
    logs: execucao.logs.map((l) => ({ nome: seguro(l.nome), href: l.relDestino })),
    falhas: execucao.falhas.map((f) => ({
      id: seguro(f.id),
      ancora: `falha-${slug(f.id)}`,
      nomePasta: seguro(f.nomePasta),
      titulo: seguro(f.caso?.titulo ?? f.nomePasta),
      arquivo: seguro(normalizarArquivo(f.caso?.arquivo ?? '')),
      navegador: seguro(f.caso?.navegador ?? ''),
      resultado: seguro(f.caso?.resultado ?? ''),
      instavel:
        Boolean(f.caso?.instavel) ||
        execucao.casos.some(
          (c) =>
            c.instavel &&
            chaveTeste(c.arquivo, c.titulo) === chaveTeste(f.caso?.arquivo, f.caso?.titulo) &&
            (!f.caso?.navegador || String(f.caso.navegador) === c.navegador),
        ),
      erro: seguro(f.caso?.erro ?? ''),
      casoJson: f.casoJsonRel,
      imagens: f.arquivosImagem,
      imagensOriginais: f.imagensOriginais,
      arquivos: f.arquivosRel,
      arquivosOriginais: f.arquivosOriginais,
      anexosSanitizados: seguroDados(Array.isArray(f.caso?.anexosSanitizados) ? f.caso.anexosSanitizados : []),
      anexosExcluidos: Array.isArray(f.caso?.anexosExcluidos) ? f.caso.anexosExcluidos.map((x) => seguro(x)) : [],
      manifesto: seguroDados(f.manifesto),
      tela: (() => {
        const t = typeof f.manifesto?.tela === 'string' ? seguro(f.manifesto.tela.toUpperCase()) : null;
        if (t) return t;
        const m = /\b([AB]\d{2})\b/.exec(`${f.caso?.titulo ?? ''} ${f.caso?.arquivo ?? ''}`);
        return m ? m[1] : null;
      })(),
    })),
    casos: execucao.casos.map((c) => {
      const chave = chaveTeste(c.arquivo, c.titulo);
      const resultado = (resultadosPorChave.get(chave) ?? []).find(
        (r) => r.execucaoId === execucao.id && r.navegador === c.navegador && r.status === c.resultado,
      );
      return {
        arquivo: seguro(normalizarArquivo(c.arquivo)),
        titulo: seguro(c.titulo),
        navegador: seguro(c.navegador),
        resultado: seguro(c.resultado),
        statusClasse: classeStatus(c.resultado),
        instavel: Boolean(c.instavel),
        duracaoMs: c.duracaoMs,
        erro: seguro(c.erro).slice(0, 800),
        falhaId: resultado?.falha?.id ?? null,
        falhaRelBase: resultado?.falha?.relBase ?? null,
        falhaCasoJson: resultado?.falha?.casoJsonRel ?? null,
      };
    }),
    origemInterna: undefined,
  }));

  // Instabilidades preservadas como pendência explícita: resultado final pode
  // ser passed, mas retry/falha inicial impedem o aceite pleno.
  const instabilidades = [];
  for (const execucao of execucoes) {
    for (const caso of execucao.casos) {
      if (!caso.instavel) continue;
      const chave = chaveTeste(caso.arquivo, caso.titulo);
      const resultado = (resultadosPorChave.get(chave) ?? []).find(
        (r) => r.execucaoId === execucao.id && r.navegador === caso.navegador && r.status === caso.resultado,
      );
      instabilidades.push({
        execucaoId: seguro(execucao.id),
        execucaoRotulo: seguro(execucao.rotuloArquivo),
        arquivo: seguro(normalizarArquivo(caso.arquivo)),
        titulo: seguro(caso.titulo),
        navegador: seguro(caso.navegador),
        resultado: seguro(caso.resultado),
        instavel: true,
        erro: seguro(resultado?.erro ?? caso.erro).slice(0, 800),
        falhaId: resultado?.falha?.id ?? null,
        falhaRelBase: resultado?.falha?.relBase ?? null,
        casoJson: resultado?.falha?.casoJsonRel ?? null,
      });
    }
  }

  // Histórico de resultados conflitantes por teste (preserva todos os lados).
  const conflitos = [];
  for (const [chave, resultados] of resultadosPorChave.entries()) {
    const classes = new Set(resultados.map((r) => r.statusClasse));
    if (classes.size > 1) {
      conflitos.push({
        chave: seguro(chave),
        arquivo: seguro(resultados[0]?.arquivo ?? ''),
        titulo: seguro(resultados[0]?.titulo ?? ''),
        resultados: resultados.map((r) => ({
          execucaoId: seguro(r.execucaoId),
          execucaoRotulo: seguro(r.execucaoRotulo),
          navegador: seguro(r.navegador),
          status: seguro(r.status),
          statusClasse: r.statusClasse,
          duracaoMs: r.duracaoMs,
          erro: limparTexto(r.erro, substituicoesBase).slice(0, 400),
          falhaId: r.falha?.id ?? null,
        })),
      });
    }
  }

  resumo.conflitos = conflitos.length;

  // Divergências observadas nas evidências fornecidas.
  const falhasObservadas = [];
  for (const execucao of execucoesPublicas) {
    for (const caso of execucao.casos) {
      if (caso.statusClasse !== 'falha') continue;
      const texto = `${caso.arquivo} ${caso.titulo} ${caso.erro}`;
      const telaA16 = /\bA16\b/i.test(texto) || /visual-ligas/i.test(caso.arquivo);
      const jornada71 = /jornada-continua\.spec|7\.1/i.test(`${caso.arquivo} ${caso.titulo}`);
      const notas = [];
      if (telaA16) notas.push('A16 registrada como divergência observada (evidência visual/funcional); o aceite permanece pendente.');
      if (jornada71) notas.push('Intermitência de publicação/execução da jornada 7.1 observada nesta evidência; repetir em stack limpa antes do aceite.');
      falhasObservadas.push({
        execucaoId: seguro(execucao.id),
        execucaoRotulo: seguro(execucao.rotuloArquivo),
        arquivo: seguro(caso.arquivo),
        titulo: seguro(caso.titulo),
        navegador: seguro(caso.navegador),
        resultado: seguro(caso.resultado),
        erro: seguro(caso.erro),
        falhaId: caso.falhaId,
        falhaRelBase: caso.falhaRelBase,
        falhaCasoJson: caso.falhaCasoJson ?? null,
        notas: notas.map((n) => seguro(n)),
      });
    }
  }

  const situacaoDaTela = (porAceite, total) => {
    if (porAceite.falha) return { classe: 'falha', rotulo: 'falha' };
    if (porAceite.bloqueado) return { classe: 'bloqueado', rotulo: 'bloqueado' };
    if (porAceite.sem_teste) return { classe: 'sem_teste', rotulo: 'lacuna sem teste' };
    if (porAceite.nao_executado) return { classe: 'nao_executado', rotulo: 'não executado' };
    if (porAceite.instavel) return { classe: 'instavel', rotulo: 'instável (não conta como aceite)' };
    if (porAceite.homologacao_pendente) return { classe: 'homologacao_pendente', rotulo: 'homologação pendente' };
    if (porAceite.parcial) return { classe: 'parcial', rotulo: 'parcial' };
    if (total > 0 && porAceite.aceito === total) return { classe: 'aceito', rotulo: 'com cenários' };
    return { classe: 'gap', rotulo: 'sem cenário' };
  };

  const telasPublicas = telas.map((tela) => {
    const cenariosTela = porTela.get(tela.id) ?? [];
    const porAceite = {};
    for (const c of cenariosTela) porAceite[c.aceite] = (porAceite[c.aceite] ?? 0) + 1;
    const situacao = situacaoDaTela(porAceite, cenariosTela.length);
    return {
      id: seguroLinha(tela.id),
      nome: seguro(tela.nome),
      rota: seguro(tela.rota),
      exportacao: seguro(tela.exportacao),
      estadosSignificativos: (Array.isArray(tela.estadosSignificativos) ? tela.estadosSignificativos : []).map((e) =>
        seguro(e),
      ),
      ancora: `tela-${slug(seguroLinha(tela.id))}`,
      cenarios: cenariosTela.map((c) => ({
        id: c.id,
        titulo: c.titulo,
        ancora: c.ancora,
        lote: c.lote,
        execucao: c.execucao,
        aceite: c.aceite,
      })),
      porAceite,
      situacao: situacao.classe,
      situacaoRotulo: situacao.rotulo,
      lacunas: {
        semTeste: porAceite.sem_teste ?? 0,
        naoExecutado: porAceite.nao_executado ?? 0,
        instavel: porAceite.instavel ?? 0,
        bloqueado: porAceite.bloqueado ?? 0,
        homologacaoPendente: porAceite.homologacao_pendente ?? 0,
        parcial: porAceite.parcial ?? 0,
        falha: porAceite.falha ?? 0,
      },
      provaVisual: provaVisualPorTela.get(tela.id) ?? [],
      evidenciasAprovadas: evidenciasAprovadasPorTela.get(tela.id) ?? [],
    };
  });

  const inventarioAtual = inventarioTelas(raiz);
  const inconsistenciasInventario = [];
  const idsMatriz = new Set(telas.map((t) => t.id));
  for (const tela of inventarioAtual) {
    if (!idsMatriz.has(tela.id)) inconsistenciasInventario.push(`tela ${tela.id} do inventário fora da matriz`);
  }
  for (const tela of telas) {
    const real = inventarioAtual.find((t) => t.id === tela.id);
    if (!real) inconsistenciasInventario.push(`tela ${tela.id} da matriz fora do inventário`);
    else if (real.exportacao !== tela.exportacao) inconsistenciasInventario.push(`exportação divergente em ${tela.id}`);
  }

  const pendenciasSeguras = (opcoes.pendencias ?? []).map((p) => seguro(p));
  const resumoPublico = {
    totalTelas: telas.length,
    totalEntradas: entradas.length,
    totalCenarios: cenarios.length,
    ...resumo,
    execucoes: execucoes.length,
    casos: execucoes.reduce((s, e) => s + e.totais.casos, 0),
    aprovadosCasos: execucoes.reduce((s, e) => s + e.totais.aprovados, 0),
    falhasCasos: execucoes.reduce((s, e) => s + e.totais.falhas, 0),
    puladosCasos: execucoes.reduce((s, e) => s + e.totais.pulados, 0),
    instaveisCasos: execucoes.reduce((s, e) => s + e.totais.instaveis, 0),
  };

  const motivosGate = [];
  const aceitePendenteGate =
    resumoPublico.totalCenarios - (resumoPublico.porAceite.aceito ?? 0) - cenariosDispensadosGate.length;
  if (!execucoes.length) motivosGate.push('Nenhuma execução fornecida.');
  if (aceitePendenteGate > 0) motivosGate.push(`${aceitePendenteGate} cenário(s) sem aceite pleno.`);
  if (resumoPublico.falhasCasos > 0) motivosGate.push(`${resumoPublico.falhasCasos} caso(s) com falha.`);
  if (resumoPublico.puladosCasos > 0) motivosGate.push(`${resumoPublico.puladosCasos} caso(s) pulados/bloqueados.`);
  if (resumoPublico.instaveisCasos > 0) motivosGate.push(`${resumoPublico.instaveisCasos} caso(s) instável(is).`);
  if (!execucoes.length || !execucoes.every((e) => e.preparacao.ok)) {
    motivosGate.push('Há execução com preparação falhada.');
  }
  if (inconsistenciasInventario.length > 0) {
    motivosGate.push(`Inventário de telas divergente da matriz (${inconsistenciasInventario.length}).`);
  }
  if (resumoPublico.telasComCobertura < resumoPublico.totalTelas) {
    motivosGate.push('Nem todas as telas da matriz têm cenário vinculado.');
  }
  if (!homologacao.resumo.todosAprovados && !homologacaoGateDispensada) {
    motivosGate.push('Homologação real não concluída com evidência, aceite e commit da candidata.');
  }
  if (revisaoCandidata == null) {
    motivosGate.push('Commit candidato não informado de forma inequívoca nos pacotes.');
  }
  if (pendenciasSeguras.length > 0) motivosGate.push(`${pendenciasSeguras.length} pendência(s) registrada(s).`);
  const gate = { ok: motivosGate.length === 0, motivos: motivosGate };
  resumoPublico.gate = gate;
  resumoPublico.gateOk = gate.ok;
  const excecoesAceite75 = {
    codigosAutorizados: [...codigosAutorizados],
    autorizacaoEncontrada: Boolean(autorizacaoExcecoes75.encontrada),
    homologacaoDispensada: homologacaoGateDispensada,
    homologacaoLiberada: homologacaoLiberadaNoGate,
    roteirosEsperados: [...ROTEIROS_EXCECOES_75],
    roteirosPresentes: [...roteirosPresentes],
    roteirosFaltantes: [...roteirosFaltantes],
    cenariosDispensadosGate: cenariosDispensadosGate.map((c) => c.id),
    cenariosMantidosGate: cenariosMantidosGate.map((c) => c.id),
    linhasDispensadasGate: linhasHomologacaoDispensadas.map(
      (l) => identificadorRoteiroHomologacao(l.cenario) ?? l.cenario,
    ),
    linhasMantidasGate: linhasHomologacaoMantidas.map(
      (l) => identificadorRoteiroHomologacao(l.cenario) ?? l.cenario,
    ),
  };
  resumoPublico.excecoesAceite75 = excecoesAceite75;

  const entradasPublicas = entradas.map((entrada) => ({
    ...seguroDados(entrada),
    id: seguroLinha(entrada.id),
    titulo: seguro(entrada.titulo),
    requisito: seguro(entrada.requisito),
    moduloSpec: seguro(entrada.moduloSpec),
    spec: seguro(entrada.spec),
    lote: seguro(entrada.lote),
    papel: seguro(entrada.papel),
    categoria: seguro(entrada.categoria),
    verificacao: seguro(entrada.verificacao),
    observacao: entrada.observacao != null ? seguro(entrada.observacao) : entrada.observacao,
    telas: Array.isArray(entrada.telas) ? entrada.telas.map((t) => seguroLinha(t)) : [],
  }));
  const telasMatrizPublicas = telas.map((tela) => ({ ...seguroDados(tela), id: seguroLinha(tela.id) }));

  return {
    geradoEm: DATA_GERACAO,
    runOrca: runOrcaTexto,
    pendencias: pendenciasSeguras,
    evidenciasAprovadas,
    revisaoCandidata: revisaoCandidata ? seguro(revisaoCandidata) : null,
    revisoesPacotes: revisoesPacotes.map((r) => seguro(r)),
    excecoesAceite75,
    gate,
    matriz: {
      telas: telasMatrizPublicas,
      entradas: entradasPublicas,
      resumoCalculado,
      resumo: resumoCalculado,
      telasInventario: inventarioAtual.length,
      inconsistenciasInventario: inconsistenciasInventario.map((x) => seguro(x)),
      comparacoes: comparacoesMatriz,
    },
    resumo: resumoPublico,
    telas: telasPublicas,
    cenarios,
    execucoes: execucoesPublicas,
    instabilidades,
    conflitos,
    falhasObservadas,
    homologacao: {
      encontrado: homologacao.encontrado,
      caminhoOriginal: homologacao.caminhoOriginal,
      revisaoCandidata: homologacao.revisaoCandidata ? seguro(homologacao.revisaoCandidata) : null,
      revisoesPacotes: homologacao.revisoesPacotes,
      resumo: homologacao.resumo,
      registro: linhasHomologacao,
      arquivoCopiado: 'homologacao-registro.md',
    },
    substituicoesBase,
    _execucoesInternas: execucoes,
    _homologacaoTexto: homologacao.textoSanitizado,
    _evidenciasAprovadasInternas,
  };
}

// ---------------------------------------------------------------------------
// Escrita do pacote (evidências copiadas + HTML + dados)
// ---------------------------------------------------------------------------

function copiarEvidenciasDasExecucoes(modelo, staging) {
  for (const execucao of modelo._execucoesInternas) {
    const subst = [...modelo.substituicoesBase, ...execucao.substituicoes];
    const destinoBase = join(staging, 'evidencias', 'execucoes', execucao.rotuloArquivo);
    mkdirSync(join(destinoBase, 'logs'), { recursive: true });

    for (const rel of [
      ['relatorio-execucao.json', 'relatorio-execucao.json'],
      ['relatorio-playwright.json', 'relatorio-playwright.json'],
      ['matriz-relatorio.json', 'matriz-relatorio.json'],
    ]) {
      const origem = join(execucao.baseEntrada, rel[0]);
      if (existsSync(origem) && lstatSync(origem).isFile()) {
        copiarEvidenciaSanitizada(origem, join(destinoBase, rel[1]), subst);
      }
    }
    for (const log of execucao.logs) {
      copiarEvidenciaSanitizada(log.origem, join(destinoBase, 'logs', log.nome), subst);
    }
    for (const falha of execucao.falhas) {
      const destinoFalha = join(staging, falha.relBase);
      mkdirSync(destinoFalha, { recursive: true });
      for (const arquivo of falha.arquivos) {
        const destino = join(destinoFalha, arquivo.nomePublico);
        try {
          copiarEvidenciaSanitizada(arquivo.origem, destino, subst);
        } catch {
          // Um anexo inválido não derruba o pacote; fica fora e o caso mantém o registro em caso.json.
        }
      }
    }
  }
  for (const evidencia of modelo._evidenciasAprovadasInternas ?? []) {
    const destinoBase = join(staging, evidencia.pastaRel);
    mkdirSync(destinoBase, { recursive: true });
    if (!copiarEvidenciaSanitizada(evidencia.manifestoOrigem, join(destinoBase, 'manifesto.json'), modelo.substituicoesBase)) {
      throw new Error(`não foi possível copiar o manifesto da evidência aprovada ${evidencia.id}`);
    }
    for (const arquivo of evidencia.arquivosOrigem) {
      if (!copiarEvidenciaSanitizada(arquivo.origem, join(destinoBase, arquivo.nome), modelo.substituicoesBase)) {
        throw new Error(`não foi possível copiar a evidência aprovada ${evidencia.id}/${arquivo.nome}`);
      }
    }
  }
  if (modelo._homologacaoTexto) {
    writeFileSync(join(staging, 'homologacao-registro.md'), modelo._homologacaoTexto, 'utf8');
  }
}

function badge(classe, texto) {
  const mapa = {
    aceito: 'ok',
    aprovado: 'ok',
    parcial: 'partial',
    partial: 'partial',
    homologacao_pendente: 'warn',
    nao_executado: 'muted',
    sem_teste: 'gap',
    bloqueado: 'blocked',
    falha: 'fail',
    instavel: 'warn',
    APROVADO: 'ok',
    PENDENTE: 'warn',
    REPROVADO: 'fail',
    BLOQUEADO: 'blocked',
    gap: 'gap',
    warn: 'warn',
  };
  return `<span class="badge ${mapa[classe] ?? 'muted'}">${escapeHtml(texto ?? classe)}</span>`;
}

function rotuloAceite(aceite) {
  return {
    aceito: 'Aceite: aprovado',
    parcial: 'Aceite: parcial',
    homologacao_pendente: 'Homologação pendente',
    nao_executado: 'Não executado',
    sem_teste: 'Lacuna sem teste',
    bloqueado: 'Bloqueado',
    falha: 'Falha',
    instavel: 'Instável (não conta como aceite)',
  }[aceite] ?? aceite;
}

function rotuloExecucao(execucao) {
  return {
    aprovado: 'Execução: aprovada',
    falha: 'Execução: falha',
    bloqueado: 'Execução: bloqueada',
    nao_executado: 'Execução: não executado',
    instavel: 'Execução: instável (não conta como aceite)',
    sem_teste: 'Sem teste',
  }[execucao] ?? execucao;
}

function link(href, texto, extrato = '') {
  const extra = extrato ? ` <span class="muted">${escapeHtml(extrato)}</span>` : '';
  return `<a href="${escapeHtml(hrefRelativo(href))}">${escapeHtml(texto)}</a>${extra}`;
}

function renderizarHtml(modelo) {
  const resumo = modelo.resumo;
  const css = `
:root{color-scheme:light;--bg:#f6f7f9;--card:#fff;--ink:#18202a;--muted:#5c6773;--line:#d8dee6;--ok:#176b3a;--okbg:#e6f5ec;--fail:#a12020;--failbg:#fdeaea;--warn:#8a5a00;--warnbg:#fff4d6;--blocked:#5b3a8a;--blockedbg:#efe8fb;--gap:#7a4b00;--gapbg:#fff0d9;--partial:#0b5b7a;--partialbg:#e4f4fb}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink);line-height:1.45;font-size:15px}
header,main,footer{max-width:1240px;margin:0 auto;padding:18px 20px}header{padding-bottom:6px}h1{margin:0 0 6px;font-size:1.7rem}h2{margin:34px 0 12px;padding-bottom:6px;border-bottom:2px solid var(--line);font-size:1.32rem}h3{margin:22px 0 8px;font-size:1.08rem}h4{margin:16px 0 6px;font-size:1rem}
a{color:#0a4f8f;text-decoration:none}a:hover{text-decoration:underline}.muted{color:var(--muted)}code,.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:.88em;background:#eef1f5;padding:1px 4px;border-radius:3px;word-break:break-word}
nav{display:flex;flex-wrap:wrap;gap:10px;margin:12px 0 0;padding:10px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}nav a{padding:3px 7px;border:1px solid var(--line);border-radius:5px;background:var(--card)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:12px 0}.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 12px}.card .num{font-size:1.55rem;font-weight:700;line-height:1.15}.card .rot{font-size:.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.panel{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:10px 0}.panel.fail{border-left:4px solid var(--fail)}.panel.warn{border-left:4px solid var(--warn)}.panel.ok{border-left:4px solid var(--ok)}
table{border-collapse:collapse;width:100%;background:var(--card);font-size:.9rem}th,td{border:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}th{background:#eef1f5;font-size:.82rem}tr:target{outline:3px solid #f0b429;background:#fffaf0}
.badge{display:inline-block;border-radius:999px;padding:1px 8px;font-size:.76rem;font-weight:650;white-space:nowrap;margin:1px 2px 1px 0;border:1px solid transparent}.badge.ok{background:var(--okbg);color:var(--ok)}.badge.fail{background:var(--failbg);color:var(--fail)}.badge.warn{background:var(--warnbg);color:var(--warn)}.badge.blocked{background:var(--blockedbg);color:var(--blocked)}.badge.gap{background:var(--gapbg);color:var(--gap)}.badge.partial{background:var(--partialbg);color:var(--partial)}.badge.muted{background:#eef1f5;color:var(--muted)}
ul{margin:5px 0 5px 20px;padding:0}li{margin:2px 0}.small{font-size:.84rem}.cenario{background:var(--card);border:1px solid var(--line);border-radius:7px;padding:10px 12px;margin:9px 0}.cenario.falha{border-left:4px solid var(--fail)}.cenario.sem_teste{border-left:4px solid #c58a00}.cenario.parcial{border-left:4px solid var(--partial)}.cenario.homologacao_pendente{border-left:4px solid var(--warn)}.cenario.instavel{border-left:4px solid var(--warn)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:10px}.tela{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 12px}.tela h4{margin-top:0}
pre{background:#141a22;color:#eef3f8;padding:9px;border-radius:6px;overflow:auto;max-height:280px;font-size:.8rem;white-space:pre-wrap;word-break:break-word}.erro pre{max-height:180px}
.imgbox{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}.imgbox figure{margin:0;font-size:.78rem;max-width:280px}.imgbox img{max-width:100%;max-height:190px;border:1px solid var(--line);border-radius:4px;background:#fff}
details{margin:6px 0}summary{cursor:pointer;font-weight:600}.cols{display:grid;grid-template-columns:1fr 1fr;gap:10px}@media(max-width:800px){.cols{grid-template-columns:1fr}}
footer{color:var(--muted);font-size:.82rem;border-top:1px solid var(--line);margin-top:24px}
`;
  const h = [];
  h.push('<!doctype html>');
  h.push('<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">');
  h.push('<title>Evidências E2E — Siena Voleibol</title>');
  h.push(`<style>${css}</style></head><body>`);

  const revisoes = [...new Set(modelo.execucoes.map((e) => e.revisao).filter(Boolean))];
  const aprovadosCenarios = resumo.porAceite.aceito ?? 0;
  const aceitePendente = resumo.totalCenarios - aprovadosCenarios;
  const gateOk = Boolean(modelo.gate?.ok);
  const gateMotivos = Array.isArray(modelo.gate?.motivos) ? modelo.gate.motivos : [];

  h.push('<header>');
  h.push('<h1>Relatório navegável de evidências E2E — Siena Voleibol</h1>');
  if (modelo.runOrca) h.push(`<p>Run Orca <code>${escapeHtml(modelo.runOrca)}</code></p>`);
  h.push(`<p class="small">Gerado em <code>${escapeHtml(modelo.geradoEm)}</code> · Origem: pacotes sanitizados de <code>scripts/testar-e2e.ps1</code> · Matriz <code>web/e2e/matriz/cobertura</code> · Homologação <code>${escapeHtml(modelo.homologacao.caminhoOriginal || 'docs/homologacao-e2e.md')}</code></p>`);
  h.push(`<p>${badge(gateOk ? 'aceito' : 'bloqueado', gateOk ? 'Aceite completo' : 'Aceite pendente')} Revisões: ${revisoes.length ? revisoes.map((r) => `<code>${escapeHtml(r)}</code>`).join(', ') : '<span class="muted">não informada</span>'}</p>`);
  h.push(`<nav><a href="#resumo">Resumo</a><a href="#execucoes">Execuções</a><a href="#telas">Telas (30)</a><a href="#jornadas">Jornadas e cenários</a><a href="#cenarios-indice">Índice de cenários</a><a href="#lacunas">Lacunas e pendências</a><a href="#homologacao">Homologação</a><a href="#divergencias">Divergências observadas</a><a href="#instabilidades">Instabilidades</a>${modelo.evidenciasAprovadas.length ? '<a href="#evidencias-aprovadas">Provas aprovadas</a>' : ''}<a href="#verificacao">Verificação do pacote</a></nav>`);
  h.push('</header><main>');

  // --- Resumo -------------------------------------------------------------
  h.push('<section id="resumo"><h2>Resumo</h2>');
  if (!gateOk && gateMotivos.length) {
    h.push(`<div class="panel warn"><h3>Gate de aceite bloqueado</h3><ul>${gateMotivos.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul></div>`);
  }
  if (modelo.pendencias.length) {
    h.push(`<div class="panel warn"><h3>Pendências registradas na execução</h3><ul>${modelo.pendencias.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul></div>`);
  }
  h.push('<div class="cards">');
  const card = (num, rot) => `<div class="card"><div class="num">${escapeHtml(num)}</div><div class="rot">${escapeHtml(rot)}</div></div>`;
  h.push(card(resumo.execucoes, 'Execuções agregadas'));
  h.push(card(resumo.casos, 'Casos Playwright'));
  h.push(card(resumo.aprovadosCasos, 'Casos aprovados'));
  h.push(card(resumo.falhasCasos, 'Casos com falha'));
  h.push(card(resumo.puladosCasos, 'Casos pulados/bloqueados'));
  h.push(card(resumo.instaveisCasos, 'Casos instáveis'));
  h.push(card(`${resumo.totalTelas}`, 'Telas da matriz'));
  h.push(card(`${resumo.totalCenarios}`, 'Cenários da matriz'));
  h.push(card(aprovadosCenarios, 'Cenários com aceite'));
  h.push(card(aceitePendente, 'Cenários sem aceite pleno'));
  h.push(card(resumo.semTeste, 'Lacunas SEM_TESTE'));
  h.push(card(resumo.homologacaoPendente, 'Homologação pendente'));
  h.push('</div>');
  h.push('<div class="panel"><h3>Leitura dos totais</h3>');
  h.push(`<p><strong>Execução:</strong> ${Object.entries(resumo.porExecucao).map(([k, v]) => `${badge(k, `${rotuloExecucao(k)} (${v})`)}`).join(' ')}</p>`);
  h.push(`<p><strong>Aceite da matriz:</strong> ${Object.entries(resumo.porAceite).map(([k, v]) => `${badge(k, `${rotuloAceite(k)} (${v})`)}`).join(' ')}</p>`);
  h.push(`<p class="small">Contagem por cenário distinto da matriz (${resumo.entradas} entradas, ${resumo.vinculos} vínculos, ${resumo.parciais} cenários com vínculo parcial, ${resumo.conflitos} com histórico conflitante, ${resumo.instaveis} cenários com resultado instável). Vínculo parcial (com <code>observacao</code>), resultado instável (passou após retry) e contrato local de integração externa nunca contam como aceite; <strong>${resumo.homologacaoPendente}</strong> cenários aguardam homologação real e <strong>${resumo.semTeste}</strong> são lacunas explícitas.</p>`);
  h.push(`<p class="small">Links diretos: ${link('indice-dados.json', 'indice-dados.json')} · ${link('verificacao.json', 'verificacao.json')} · ${link('homologacao-registro.md', 'homologacao-registro.md')}</p>`);
  h.push('</div>');

  h.push('<div class="panel"><h3>Comparação com a matriz</h3>');
  h.push(`<p>Matriz atual: <strong>${resumo.totalTelas}</strong> telas (inventário: ${modelo.matriz.telasInventario}), <strong>${resumo.totalEntradas}</strong> entradas, <strong>${resumo.totalCenarios}</strong> cenários; telas alcançadas por cenário: <strong>${resumo.telasComCobertura}/${resumo.totalTelas}</strong>. Cobertura calculada: ${resumo.comTeste} cenários com vínculo, ${resumo.comTesteParcial} parciais, ${resumo.semTeste} sem teste, ${resumo.homologacaoPendente} com homologação pendente.</p>`);
  if (modelo.matriz.inconsistenciasInventario.length) {
    h.push(`<div class="panel warn"><strong>Divergências inventário × matriz:</strong><ul>${modelo.matriz.inconsistenciasInventario.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`);
  }
  if (modelo.matriz.comparacoes.length) {
    h.push('<table><thead><tr><th>Execução</th><th>matriz-relatorio.json</th><th>Comparação com a matriz atual</th><th>Diferenças</th></tr></thead><tbody>');
    for (const comp of modelo.matriz.comparacoes) {
      const situacao = !comp.disponivel ? badge('muted', 'não incluído') : comp.compativel ? badge('aceito', 'compatível') : badge('warn', 'histórico diverge');
      const detalhes = !comp.disponivel
        ? '<span class="muted">Pacote sem matriz-relatorio.json.</span>'
        : comp.diferencas.length
          ? comp.diferencas.map((d) => `<code>${escapeHtml(d.campo)}</code>: pacote=${escapeHtml(d.noPacote)} / atual=${escapeHtml(d.naMatrizAtual)}`).join('<br>')
          : '<span class="muted">Contagens conferem com a matriz atual.</span>';
      h.push(`<tr><td><a href="#${escapeHtml(`execucao-${slug(comp.execucaoRotulo)}`)}">${escapeHtml(comp.execucaoRotulo)}</a></td><td>${comp.disponivel ? escapeHtml(comp.resumo?.modo ?? '') : '-'}</td><td>${situacao}</td><td class="small">${detalhes}</td></tr>`);
    }
    h.push('</tbody></table>');
  }
  h.push('</div></section>');

  // --- Execuções e histórico ---------------------------------------------
  h.push('<section id="execucoes"><h2>Execuções e histórico de resultados</h2>');
  for (const execucao of modelo.execucoes) {
    const prep = execucao.preparacao.ok ? badge('aceito', 'Preparação OK') : badge('bloqueado', 'Preparação falhou');
    h.push(`<h3 id="${escapeHtml(execucao.ancora)}">${escapeHtml(execucao.rotuloArquivo)} ${prep}</h3>`);
    h.push('<div class="panel">');
    h.push(`<p class="small"><strong>Origem:</strong> <code>${escapeHtml(execucao.origem)}</code> · <strong>Revisão/commit:</strong> <code>${escapeHtml(execucao.revisao)}</code> · <strong>Data:</strong> ${escapeHtml(execucao.data)} · <strong>Seleção:</strong> ${escapeHtml(execucao.selecao || '(não informada)')} · <strong>Etapa:</strong> ${escapeHtml(execucao.etapa || '(não informada)')}</p>`);
    h.push(`<p class="small"><strong>Plataforma:</strong> ${escapeHtml(execucao.ambiente.os || 'n/d')} · PowerShell ${escapeHtml(execucao.ambiente.powershell || 'n/d')} · Node ${escapeHtml(execucao.ambiente.node || 'n/d')} · CI=${execucao.ambiente.ci ? 'sim' : 'não'}${execucao.ambiente.githubRunId ? ` (run ${escapeHtml(execucao.ambiente.githubRunId)} / job ${escapeHtml(execucao.ambiente.githubJob ?? 'n/d')})` : ''} · <strong>Navegadores:</strong> ${execucao.navegadores.length ? execucao.navegadores.map((n) => `<code>${escapeHtml(n)}</code>`).join(', ') : '<span class="muted">nenhum caso executado</span>'}</p>`);
    h.push(`<p class="small"><strong>Totais do pacote:</strong> casos=${execucao.totais.casos}, aprovados=${execucao.totais.aprovados}, falhas=${execucao.totais.falhas}, pulados=${execucao.totais.pulados}, instáveis=${execucao.totais.instaveis} · Logs=${execucao.logs.length} · Falhas exportadas=${execucao.falhas.length}</p>`);
    if (!execucao.preparacao.ok) {
      h.push(`<div class="panel fail"><strong>Falha de preparação:</strong> ${escapeHtml(execucao.preparacao.erro || 'sem mensagem')}</div>`);
    }
    h.push(`<p class="small">Relatórios: ${link(execucao.links.relatorioExecucao, 'relatorio-execucao.json')}${execucao.links.relatorioPlaywright ? ` · ${link(execucao.links.relatorioPlaywright, 'relatorio-playwright.json')}` : ''}${execucao.links.matrizRelatorio ? ` · ${link(execucao.links.matrizRelatorio, 'matriz-relatorio.json')}` : ''}</p>`);
    if (execucao.logs.length) {
      h.push(`<details><summary>Logs sanitizados (${execucao.logs.length})</summary><ul class="small">${execucao.logs.map((l) => `<li>${link(l.href, l.nome)}</li>`).join('')}</ul></details>`);
    }
    if (execucao.falhas.length) {
      h.push('<h4>Falhas e provas anexadas</h4>');
      for (const falha of execucao.falhas) {
        h.push(`<div class="panel fail" id="${escapeHtml(falha.ancora)}">`);
        h.push(`<p><strong>${escapeHtml(falha.titulo)}</strong> ${badge('falha', falha.resultado || 'falha')}${falha.instavel ? ` ${badge('instavel', 'instável')}` : ''}${falha.tela ? ` ${badge('warn', `tela ${falha.tela}`)}` : ''}</p>`);
        h.push(`<p class="small"><code>${escapeHtml(falha.arquivo)}</code> · navegador <code>${escapeHtml(falha.navegador)}</code> · ${falha.casoJson ? link(falha.casoJson, 'caso.json') : '<span class="muted">caso.json indisponível</span>'}</p>`);
        if (falha.erro) h.push(`<div class="erro"><pre>${escapeHtml(falha.erro)}</pre></div>`);
        if (falha.imagens.length) {
          h.push('<div class="imgbox">');
          for (const [indice, img] of falha.imagens.entries()) {
            const nome = falha.imagensOriginais?.[indice] ?? img.split('/').pop();
            h.push(`<figure>${link(img, nome)}<br><img loading="lazy" src="${escapeHtml(hrefRelativo(img))}" alt="${escapeHtml(nome)}"></figure>`);
          }
          h.push('</div>');
        }
        if (falha.arquivos.length) {
          const originais = falha.arquivosOriginais ?? [];
          h.push(`<details><summary>Artefatos sanitizados (${falha.arquivos.length})</summary><ul class="small">${falha.arquivos.map((a, indice) => `<li>${link(a, originais[indice] ?? a.split('/').pop())}</li>`).join('')}</ul></details>`);
        }
        if (falha.anexosExcluidos.length) {
          h.push(`<p class="small muted">Excluídos na sanitização: ${falha.anexosExcluidos.map((x) => escapeHtml(x)).join('; ')}</p>`);
        }
        h.push('</div>');
      }
    }
    if (execucao.casos.length) {
      h.push(`<details><summary>Casos executados (${execucao.casos.length})</summary><table><thead><tr><th>Resultado</th><th>Navegador</th><th>Arquivo / título</th><th>Duração</th><th>Evidência</th></tr></thead><tbody>`);
      for (const caso of execucao.casos) {
        const evid = caso.falhaCasoJson ? link(caso.falhaCasoJson, 'falha') : '<span class="muted">relatório da execução</span>';
        h.push(`<tr><td>${badge(caso.statusClasse, caso.resultado)}${caso.instavel ? ` ${badge('instavel', 'instável')}` : ''}</td><td>${escapeHtml(caso.navegador)}</td><td><code>${escapeHtml(caso.arquivo)}</code><br>${escapeHtml(caso.titulo)}${caso.erro ? `<div class="small muted">${escapeHtml(caso.erro.slice(0, 180))}</div>` : ''}</td><td>${escapeHtml(caso.duracaoMs)} ms</td><td>${evid}</td></tr>`);
      }
      h.push('</tbody></table></details>');
    }
    h.push('</div>');
  }

  h.push('<h3>Histórico de resultados conflitantes</h3>');
  if (!modelo.conflitos.length) {
    h.push('<div class="panel ok"><p>Nenhum resultado conflitante entre execuções/navegadores nos pacotes fornecidos.</p></div>');
  } else {
    h.push('<div class="panel warn"><p>O mesmo teste teve resultados distintos; todos os lados são preservados e o pior resultado continua valendo para o aceite.</p><table><thead><tr><th>Teste</th><th>Resultados por execução/navegador</th></tr></thead><tbody>');
    for (const conflito of modelo.conflitos) {
      const lados = conflito.resultados.map((r) => `${badge(r.statusClasse, r.status)} <code>${escapeHtml(r.execucaoRotulo)}</code> / ${escapeHtml(r.navegador || 'n/d')} (${r.duracaoMs} ms)`).join('<br>');
      h.push(`<tr><td><code>${escapeHtml(conflito.arquivo)}</code><br><strong>${escapeHtml(conflito.titulo)}</strong></td><td>${lados}</td></tr>`);
    }
    h.push('</tbody></table></div>');
  }
  h.push('</section>');

  // --- Telas --------------------------------------------------------------
  h.push('<section id="telas"><h2>Telas (30)</h2><p class="small">Cada tela lista rota, exportação Stitch de referência, estados significativos, cenários da matriz que a exercitam e provas visuais quando presentes.</p><div class="grid">');
  for (const tela of modelo.telas) {
    const total = tela.cenarios.length;
    const pior = tela.situacao ?? 'gap';
    const rotuloPior = tela.situacaoRotulo ?? 'sem cenário';
    h.push(`<article class="tela" id="${escapeHtml(tela.ancora)}">`);
    h.push(`<h4>${escapeHtml(tela.id)} — ${escapeHtml(tela.nome)} ${badge(pior, rotuloPior)}</h4>`);
    h.push(`<p class="small"><strong>Rota:</strong> <code>${escapeHtml(tela.rota)}</code><br><strong>Referência Stitch:</strong> <code>${escapeHtml(tela.exportacao)}</code></p>`);
    h.push(`<p class="small"><strong>Estados significativos:</strong></p><ul class="small">${tela.estadosSignificativos.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`);
    h.push(`<p class="small"><strong>Cenários (${total}):</strong> ${Object.entries(tela.porAceite).map(([k, v]) => badge(k, `${rotuloAceite(k)}: ${v}`)).join(' ')}</p>`);
    const lacunasTela = [
      ['semTeste', 'sem teste'],
      ['naoExecutado', 'não executado'],
      ['instavel', 'instável'],
      ['bloqueado', 'bloqueado'],
      ['homologacaoPendente', 'homologação pendente'],
      ['parcial', 'parcial'],
      ['falha', 'falha'],
    ]
      .filter(([chave]) => (tela.lacunas?.[chave] ?? 0) > 0)
      .map(([chave, rotulo]) => `${rotulo}: ${tela.lacunas[chave]}`);
    if (!total) h.push('<p class="small"><strong>Lacuna:</strong> tela sem cenário vinculado na matriz.</p>');
    else if (lacunasTela.length) h.push(`<p class="small"><strong>Lacunas da tela:</strong> ${escapeHtml(lacunasTela.join(' · '))}</p>`);
    if (total) {
      h.push(`<details><summary>Cenários desta tela</summary><ul class="small">${tela.cenarios.map((c) => `<li><a href="#${escapeHtml(c.ancora)}">${escapeHtml(c.titulo)}</a> ${badge(c.aceite, rotuloAceite(c.aceite))} <span class="muted">lote ${escapeHtml(c.lote)}</span></li>`).join('')}</ul></details>`);
    }
    if (tela.provaVisual.length) {
      h.push('<div class="panel fail"><p class="small"><strong>Prova visual / divergência observada:</strong></p>');
      for (const pv of tela.provaVisual) {
        h.push(`<p class="small">${badge('falha', 'divergência visual')} <code>${escapeHtml(pv.execucaoRotulo)}</code> — ${escapeHtml(pv.titulo)} · ${pv.casoJsonRel ? link(pv.casoJsonRel, 'caso.json') : '<span class="muted">caso.json indisponível</span>'}</p>`);
        const linksImgs = pv.imagens.slice(0, 6);
        if (linksImgs.length) h.push(`<div class="imgbox">${linksImgs.map((img, indice) => { const nome = pv.imagensOriginais?.[indice] ?? img.split('/').pop(); return `<figure>${link(img, nome)}<br><img loading="lazy" src="${escapeHtml(hrefRelativo(img))}" alt="${escapeHtml(nome)}"></figure>`; }).join('')}</div>`);
        if (pv.erro) h.push(`<div class="erro"><pre>${escapeHtml(pv.erro)}</pre></div>`);
      }
      h.push('</div>');
    }
    h.push('</article>');
  }
  h.push('</div></section>');

  // --- Jornadas / lotes e cenários ---------------------------------------
  const lotes = [...new Set(modelo.cenarios.map((c) => c.lote))].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
  const entradasPorId = new Map(modelo.matriz.entradas.map((e) => [e.id, e]));
  h.push('<section id="jornadas"><h2>Jornadas, requisitos e cenários</h2><p class="small">Cada lote (jornada da change) reúne as entradas da matriz; cada cenário registra referência, papel, categoria, roteiro, esperado, vínculos, resultados observados e artefatos.</p>');
  for (const lote of lotes) {
    const cenariosLote = modelo.cenarios.filter((c) => c.lote === lote);
    const entradasLote = [...new Set(cenariosLote.map((c) => c.entradaId))];
    const comTeste = cenariosLote.filter((c) => c.links.length > 0).length;
    const semTeste = cenariosLote.length - comTeste;
    const aceitos = cenariosLote.filter((c) => c.aceite === 'aceito').length;
    h.push(`<h3 id="jornada-${escapeHtml(slug(lote))}">Jornada / lote ${escapeHtml(lote)}</h3>`);
    h.push(`<p class="small">Entradas: ${entradasLote.length} · Cenários: ${cenariosLote.length} · Com vínculo: ${comTeste} · Sem teste: ${semTeste} · Com aceite: ${aceitos}</p>`);
    for (const entradaId of entradasLote) {
      const entrada = entradasPorId.get(entradaId);
      const cs = cenariosLote.filter((c) => c.entradaId === entradaId);
      if (!entrada) continue;
      h.push(`<div class="panel" id="entrada-${escapeHtml(slug(entrada.id))}">`);
      h.push(`<h4>${escapeHtml(entrada.id)} — ${escapeHtml(entrada.titulo)}</h4>`);
      h.push(`<p class="small"><strong>Módulo/spec:</strong> <code>${escapeHtml(entrada.moduloSpec)}</code> · <code>${escapeHtml(entrada.spec)}</code> · <strong>Verificação:</strong> <code>${escapeHtml(entrada.verificacao)}</code><br><strong>Papel:</strong> ${escapeHtml(entrada.papel)} · <strong>Categoria:</strong> ${escapeHtml(entrada.categoria)} · <strong>Lote:</strong> ${escapeHtml(entrada.lote)}${entrada.telas?.length ? ` · <strong>Telas:</strong> ${entrada.telas.map((t) => `<a href="#tela-${escapeHtml(slug(t))}">${escapeHtml(t)}</a>`).join(', ')}` : ''}</p>`);
      if (entrada.observacao) h.push(`<p class="small"><strong>Observação da matriz:</strong> ${escapeHtml(entrada.observacao)}</p>`);
      for (const c of cs) {
        h.push(`<div class="cenario ${escapeHtml(c.aceite)}" id="${escapeHtml(c.ancora)}">`);
        h.push(`<p><strong>${escapeHtml(c.titulo)}</strong> ${badge(c.execucao, rotuloExecucao(c.execucao))} ${badge(c.aceite, rotuloAceite(c.aceite))}${c.instavel && c.aceite !== 'instavel' ? ' ' + badge('instavel', 'instável (não conta como aceite)') : ''}${c.parcial ? ' ' + badge('parcial', 'vínculo parcial') : ''}${c.homologacaoPendente ? ' ' + badge('warn', 'homologação pendente') : ''}${c.conflito ? ' ' + badge('warn', 'histórico conflitante') : ''}${c.excecaoAceite75 ? (c.excecaoAceite75.dispensada ? ' ' + badge('warn', 'exceção 7.5: pendência real dispensada no gate') : ' ' + badge('blocked', 'exceção 7.5: pendência real mantida no gate')) : ''}</p>`);
        h.push(`<p class="small"><strong>Referência:</strong> <code>${escapeHtml(c.spec)}</code> — ${escapeHtml(c.requisito)} · lote ${escapeHtml(c.lote)} · telas: ${c.telas.length ? c.telas.map((t) => `<a href="#tela-${escapeHtml(slug(t))}">${escapeHtml(t)}</a>`).join(', ') : 'transversal'}<br><strong>Dados sintéticos/papéis:</strong> ${escapeHtml(c.papel)} · categoria: ${escapeHtml(c.categoria)} · massa descartável da execução (ver <code>logs/seed-massa.log</code> nos pacotes)</p>`);
        h.push(`<p class="small"><strong>Roteiro (esperado das regras):</strong></p><ul class="small">${c.bullets.length ? c.bullets.map((b) => `<li><strong>${escapeHtml(b.rotulo)}</strong> ${escapeHtml(b.texto)}</li>`).join('') : `<li>${escapeHtml(c.roteiro.join(' '))} — esperado: ${escapeHtml(c.esperado.join(' '))}</li>`}</ul>`);
        if (c.links.length) {
          h.push('<p class="small"><strong>Vínculos na matriz:</strong></p><ul class="small">');
          for (const l of c.links) {
            h.push(`<li><code>${escapeHtml(l.arquivo)}</code> — ${escapeHtml(l.titulo)}${l.selecao ? ` · seleção: ${escapeHtml(l.selecao)}` : ''}${l.observacao ? ` · <em>observação:</em> ${escapeHtml(l.observacao)}` : ''}${l.homologacao ? ' · homologação: true' : ''}</li>`);
          }
          h.push('</ul>');
        } else {
          h.push('<p class="small muted">Nenhum teste vinculado na matriz para este cenário.</p>');
        }
        if (c.resultados.length) {
          h.push('<p class="small"><strong>Observado nas execuções:</strong></p><ul class="small">');
          for (const r of c.resultados) {
            const evid = r.falhaCasoJson ? ` · ${link(r.falhaCasoJson, 'caso.json da falha')}` : '';
            h.push(`<li>${badge(r.statusClasse, r.status)}${r.instavel ? ` ${badge('instavel', 'instável')}` : ''} <code>${escapeHtml(r.execucaoRotulo)}</code> · navegador <code>${escapeHtml(r.navegador || 'n/d')}</code> · ${escapeHtml(r.duracaoMs)} ms${r.erro ? ` · <span class="muted">${escapeHtml(r.erro.slice(0, 220))}</span>` : ''}${evid}</li>`);
          }
          h.push('</ul>');
        } else {
          h.push('<p class="small muted"><strong>Observado:</strong> sem resultado nas execuções fornecidas.</p>');
        }
        if (c.motivos.length) h.push(`<p class="small"><strong>Situação:</strong> ${c.motivos.map((m) => escapeHtml(m)).join(' ')}</p>`);
        if (c.resultados.some((r) => r.falhaCasoJson)) {
          const falhas = [...new Set(c.resultados.map((r) => r.falhaCasoJson).filter(Boolean))];
          h.push(`<p class="small"><strong>Artefatos:</strong> ${falhas.map((f) => { const partes = f.split('/'); return link(f, `${partes[partes.length - 2] ?? f} / caso.json`); }).join(' · ')}</p>`);
        }
        h.push('</div>');
      }
      h.push('</div>');
    }
  }
  h.push('</section>');

  // --- Índice de cenários -------------------------------------------------
  h.push('<section id="cenarios-indice"><h2>Índice de cenários da matriz</h2>');
  h.push(`<p class="small">${resumo.totalCenarios} cenários distintos; cada linha aponta para o cenário na jornada e mostra a situação e o lote.</p>`);
  h.push('<table><thead><tr><th>#</th><th>Cenário</th><th>Lote</th><th>Telas</th><th>Execução</th><th>Aceite</th></tr></thead><tbody>');
  modelo.cenarios.forEach((c, i) => {
    h.push(`<tr><td>${i + 1}</td><td><a href="#${escapeHtml(c.ancora)}">${escapeHtml(c.titulo)}</a><br><span class="small muted">${escapeHtml(c.entradaId)}</span></td><td>${escapeHtml(c.lote)}</td><td>${escapeHtml(c.telas.join(', ') || 'transversal')}</td><td>${badge(c.execucao, rotuloExecucao(c.execucao))}</td><td>${badge(c.aceite, rotuloAceite(c.aceite))}</td></tr>`);
  });
  h.push('</tbody></table></section>');

  // --- Lacunas e pendências ----------------------------------------------
  h.push('<section id="lacunas"><h2>Lacunas, bloqueios e casos não executados</h2>');
  const agrupar = (titulo, criterio, descricao) => {
    const itens = modelo.cenarios.filter(criterio);
    h.push(`<h3>${escapeHtml(titulo)} (${itens.length})</h3><p class="small">${escapeHtml(descricao)}</p>`);
    if (!itens.length) {
      h.push('<p class="small muted">Nenhum caso nesta situação.</p>');
      return;
    }
    h.push('<ul class="small">');
    for (const c of itens) {
      h.push(`<li><a href="#${escapeHtml(c.ancora)}">${escapeHtml(c.titulo)}</a> — <code>${escapeHtml(c.entradaId)}</code> (lote ${escapeHtml(c.lote)}) ${badge(c.aceite, rotuloAceite(c.aceite))} ${c.motivos.map((m) => escapeHtml(m)).join(' ')}</li>`);
    }
    h.push('</ul>');
  };
  agrupar('Lacunas SEM_TESTE', (c) => c.links.length === 0, 'Cenarios vigentes da matriz sem nenhum vínculo de teste (lacuna explícita).');
  agrupar('Casos não executados', (c) => c.execucao === 'nao_executado', 'Há vínculo, mas nenhum resultado nas execuções fornecidas (ou só parte dos vínculos foi executada).');
  agrupar('Bloqueados / pulados', (c) => c.execucao === 'bloqueado', 'Resultado skipped/bloqueado ou situação impedida nas execuções fornecidas.');
  agrupar('Falhas observadas', (c) => c.aceite === 'falha', 'Cenários com pelo menos um resultado de falha nas execuções fornecidas.');
  agrupar('Casos instáveis (não são aceite pleno)', (c) => c.instavel, 'O resultado final passou, mas houve retry/falha inicial (instavel=true); permanece pendência com diagnóstico preservado.');
  agrupar('Vínculos parciais (não são aceite pleno)', (c) => c.parcial, 'Cenário com observação limitando o que o vínculo prova.');
  agrupar('Homologação real pendente', (c) => c.homologacaoPendente, 'Cenário de entrada +homologacao sem vínculo homologacao:true; contrato local não quita.');
  const errosMatriz = modelo.matriz.comparacoes.flatMap((c) => (c.erros ?? []).map((e) => ({ execucao: c.execucaoRotulo, ...e })));
  h.push(`<h3>Erros estruturais relatados no matriz-relatorio.json (${errosMatriz.length})</h3>`);
  if (!errosMatriz.length) h.push('<p class="small muted">Nenhum erro estrutural nos relatórios de matriz fornecidos.</p>');
  else h.push(`<ul class="small">${errosMatriz.map((e) => `<li><code>${escapeHtml(e.execucao)}</code> ${escapeHtml(e.tipo ?? '')} ${escapeHtml(e.detalhe ?? '')}</li>`).join('')}</ul>`);
  h.push('</section>');

  // --- Homologação --------------------------------------------------------
  if (modelo.evidenciasAprovadas.length) {
    h.push('<section id="evidencias-aprovadas"><h2>Provas de testes aprovados</h2><p>O resultado de regressão e a decisão visual são registrados por prova.</p>');
    for (const prova of modelo.evidenciasAprovadas) {
      h.push(`<article class="panel" id="${escapeHtml(prova.ancora)}"><h3>${escapeHtml(prova.titulo || prova.id)}</h3>`);
      h.push(`<p>${escapeHtml(prova.proveniencia)} · ${escapeHtml(prova.revisao)} · ${escapeHtml(prova.data)} · ${escapeHtml(prova.resultado)}${prova.decisao ? ` · ${escapeHtml(prova.decisao)}` : ''}</p>`);
      if (prova.observacao) h.push(`<p>${escapeHtml(prova.observacao)}</p>`);
      h.push(`<ul>${prova.cenarios.map((c) => `<li><a href="#${escapeHtml(c.ancora)}">${escapeHtml(c.titulo)}</a></li>`).join('')}</ul>`);
      h.push(`<p>${prova.arquivos.map((a) => link(a, basename(a))).join(' · ')}</p></article>`);
    }
    h.push('</section>');
  }
  h.push('<section id="homologacao"><h2>Registros de homologação real (Google OAuth e Web Push)</h2>');
  const hr = modelo.homologacao.resumo;
  h.push(`<div class="panel ${hr.todosAprovados ? 'ok' : 'warn'}"><p>${badge(hr.todosAprovados ? 'APROVADO' : 'PENDENTE', hr.todosAprovados ? 'Homologação concluída' : 'Homologação pendente')} Registro em <code>${escapeHtml(modelo.homologacao.caminhoOriginal || 'docs/homologacao-e2e.md')}</code>: ${hr.total} linhas · aprovados=${hr.aprovados} · pendentes=${hr.pendentes} · bloqueados=${hr.bloqueados} · reprovados=${hr.reprovados} · divergentes=${hr.divergentes ?? 0}. Cópia sanitizada no pacote: ${link('homologacao-registro.md', 'homologacao-registro.md')}.</p><p class="small">Commit candidato: <code>${escapeHtml(modelo.homologacao.revisaoCandidata || 'não informado de forma inequívoca')}</code>. Resultado de contrato local (OAuth/Push sintéticos) é exibido como contrato na matriz e <strong>não</strong> substitui a linha real. Enquanto o registro estiver pendente, bloqueado ou obsoleto, o aceite permanece pendente, exceto na dispensa das exceções 7.5 autorizadas para pendência real; falha real, registro obsoleto, evidência inválida e IDs desconhecidos não são dispensados.</p></div>`);
  const excecoes75 = modelo.excecoesAceite75;
  const temExcecoes75 = Array.isArray(excecoes75?.codigosAutorizados) && excecoes75.codigosAutorizados.length > 0;
  if (temExcecoes75) {
    h.push('<h3 id="excecoes-aceite-7-5">Exceções de aceite 7.5 autorizadas</h3>');
    const codigos = excecoes75.codigosAutorizados.map((codigo) => `<code>${escapeHtml(codigo)}</code>`).join(', ');
    const impacto = excecoes75.homologacaoDispensada
      ? badge('warn', 'pendência real dispensada no gate 7.5')
      : badge('blocked', 'pendência real mantém o gate 7.5 bloqueado');
    const listar = (itens) => (itens.length ? escapeHtml(itens.join(', ')) : 'nenhum');
    h.push(`<div class="panel ${excecoes75.homologacaoDispensada ? 'ok' : 'warn'}"><p><strong>Códigos autorizados:</strong> ${codigos}. <strong>Impacto no gate 7.5:</strong> ${impacto} · cenários pendentes dispensados: ${excecoes75.cenariosDispensadosGate.length} · cenários pendentes mantidos: ${excecoes75.cenariosMantidosGate.length} · linhas reais dispensadas: ${excecoes75.linhasDispensadasGate.length} · linhas reais mantidas: ${excecoes75.linhasMantidasGate.length}. Homologação real continua PENDENTE (${hr.pendentes} PENDENTE, ${hr.bloqueados} BLOQUEADO, ${hr.reprovados} REPROVADO, ${hr.aprovados} APROVADO); resultados locais sintéticos não são promovidos. Falha real, registro obsoleto, evidência inválida, vínculo ausente, cobertura parcial, lacuna e decisão visual pendente não são dispensados.</p>${excecoes75.cenariosMantidosGate.length ? `<p class="small"><strong>Cenários mantidos no gate:</strong> ${listar(excecoes75.cenariosMantidosGate)}</p>` : ''}${excecoes75.linhasMantidasGate.length ? `<p class="small"><strong>Linhas reais mantidas no gate:</strong> ${listar(excecoes75.linhasMantidasGate)}</p>` : ''}</div>`);
  }
  if (modelo.homologacao.registro.length) {
    const mostrarExcecao = temExcecoes75;
    h.push(`<table><thead><tr><th>Cenário</th><th>Plataforma real</th><th>Revisão</th><th>Data</th><th>Resultado</th><th>Evidências sanitizadas</th><th>Revisão/aceite</th><th>Status</th>${mostrarExcecao ? '<th>Exceção 7.5</th>' : ''}</tr></thead><tbody>`);
    for (const l of modelo.homologacao.registro) {
      const statusBadge = l.divergenciaRevisao
        ? badge('REPROVADO', 'registro obsoleto')
        : badge(l.status, l.status);
      const exc = l.excecaoAceite75;
      let celulaExcecao = '<span class="muted">não aplicável</span>';
      if (exc?.situacao === 'aprovada') celulaExcecao = badge('aceito', 'homologação aprovada');
      else if (exc?.situacao === 'dispensada') celulaExcecao = badge('warn', 'DISPENSADA NO GATE 7.5');
      else if (exc?.situacao === 'bloqueia') {
        const detalhe = exc.codigo ? escapeHtml(EXCECOES_ACEITE_75[exc.codigo]?.nome ?? exc.codigo) : 'ID fora das exceções 7.5';
        celulaExcecao = `${badge('blocked', 'BLOQUEIA O GATE 7.5')}<br><span class="small muted">${detalhe}</span>`;
      }
      h.push(`<tr><td>${escapeHtml(l.cenario)}</td><td>${escapeHtml(l.plataforma)}</td><td>${escapeHtml(l.revisao)}</td><td>${escapeHtml(l.data)}</td><td>${escapeHtml(l.resultado)}</td><td>${escapeHtml(l.evidencias)}</td><td>${escapeHtml(l.aceite)}</td><td>${statusBadge}${l.motivoStatus ? `<br><span class="small muted">${escapeHtml(l.motivoStatus)}</span>` : ''}</td>${mostrarExcecao ? `<td>${celulaExcecao}</td>` : ''}</tr>`);
    }
    h.push('</tbody></table>');
  } else {
    h.push('<p class="small muted">Nenhuma linha de registro encontrada em docs/homologacao-e2e.md.</p>');
  }
  const pendHomolog = modelo.cenarios.filter((c) => c.homologacaoPendente);
  h.push(`<h3>Cenários da matriz aguardando homologação real (${pendHomolog.length})</h3>`);
  if (!pendHomolog.length) h.push('<p class="small muted">Nenhum cenário +homologacao pendente na matriz.</p>');
  else h.push(`<ul class="small">${pendHomolog.map((c) => `<li><a href="#${escapeHtml(c.ancora)}">${escapeHtml(c.titulo)}</a> — <code>${escapeHtml(c.entradaId)}</code> (lote ${escapeHtml(c.lote)}) ${c.links.length ? `contrato local: ${c.links.map((l) => `<code>${escapeHtml(l.arquivo)}</code>`).join(', ')}` : 'sem vínculo local'}</li>`).join('')}</ul>`);
  h.push('</section>');

  // --- Instabilidades -----------------------------------------------------
  h.push('<section id="instabilidades"><h2>Instabilidades do runner (não contam como aceite)</h2>');
  if (!modelo.instabilidades.length) {
    h.push('<p class="small muted">Nenhum caso com instavel=true nos pacotes fornecidos.</p>');
  } else {
    h.push(`<p class="small">${modelo.instabilidades.length} resultado(s) final(is) marcado(s) como instável(is) (passou após retry); o diagnóstico da primeira falha é preservado e o gate permanece bloqueado.</p>`);
    for (const inst of modelo.instabilidades) {
      h.push(`<div class="panel warn"><p>${badge('instavel', 'instável')} <strong>${escapeHtml(inst.titulo)}</strong> <code>${escapeHtml(inst.execucaoRotulo)}</code> · navegador <code>${escapeHtml(inst.navegador)}</code> · resultado final <code>${escapeHtml(inst.resultado)}</code></p>`);
      h.push(`<p class="small"><code>${escapeHtml(inst.arquivo)}</code>${inst.casoJson ? ` · ${link(inst.casoJson, 'evidência da falha inicial')}` : ''}</p>`);
      if (inst.erro) h.push(`<div class="erro"><pre>${escapeHtml(inst.erro)}</pre></div>`);
      h.push('</div>');
    }
  }
  h.push('</section>');

  // --- Divergências observadas -------------------------------------------
  h.push('<section id="divergencias"><h2>Divergências observadas nas evidências</h2>');
  if (!modelo.falhasObservadas.length) {
    h.push('<p class="small muted">Nenhuma falha observada nos pacotes fornecidos. Homologação pendente e lacunas continuam registradas nas seções próprias.</p>');
  } else {
    h.push(`<p class="small">${modelo.falhasObservadas.length} falha(s) observada(s). A seção preserva a causa e a evidência de cada uma; nenhuma é promovida a aceite.</p>`);
    for (const f of modelo.falhasObservadas) {
      h.push(`<div class="panel fail"><p><strong>${escapeHtml(f.titulo)}</strong> ${badge('falha', f.resultado)} <code>${escapeHtml(f.execucaoRotulo)}</code> · navegador <code>${escapeHtml(f.navegador)}</code></p>`);
      h.push(`<p class="small"><code>${escapeHtml(f.arquivo)}</code>${f.falhaCasoJson ? ` · ${link(f.falhaCasoJson, 'evidência da falha')}` : ''}</p>`);
      if (f.notas.length) h.push(`<ul class="small">${f.notas.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`);
      if (f.erro) h.push(`<div class="erro"><pre>${escapeHtml(f.erro)}</pre></div>`);
      h.push('</div>');
    }
  }
  const semProvaVisual = modelo.telas.filter((t) => t.provaVisual.length);
  h.push(`<h3>Provas visuais / divergências por tela (${semProvaVisual.length})</h3>`);
  if (!semProvaVisual.length) h.push('<p class="small muted">Nenhuma prova visual de falha anexada nos pacotes fornecidos.</p>');
  else h.push(`<ul class="small">${semProvaVisual.map((t) => `<li><a href="#${escapeHtml(t.ancora)}">${escapeHtml(t.id)} — ${escapeHtml(t.nome)}</a>: ${t.provaVisual.length} prova(s) (${t.provaVisual.map((p) => (p.casoJsonRel ? link(p.casoJsonRel, 'caso.json') : '<span class="muted">caso.json indisponível</span>')).join(', ')})</li>`).join('')}</ul>`);
  h.push('</section>');

  // --- Verificação do pacote ---------------------------------------------
  h.push('<section id="verificacao"><h2>Verificação do pacote</h2>');
  h.push(`<p class="small">Checagens executadas pelo gerador antes de publicar: links relativos, âncoras, contagens da matriz (${resumo.totalTelas} telas e ${resumo.totalCenarios} cenários), JSON válidos, ausência de saídas brutas/links absolutos e cópia sanitizada. Resultado em ${link('verificacao.json', 'verificacao.json')}.</p>`);
  h.push('</section>');

  h.push('</main><footer>Gerado por <code>scripts/e2e/relatorio.mjs</code> a partir de evidências sanitizadas; links sempre relativos ao pacote extraído.</footer></body></html>');
  return h.join('\n');
}

// ---------------------------------------------------------------------------
// ZIP portátil (sem dependência externa)
// ---------------------------------------------------------------------------

const TABELA_CRC = (() => {
  const tabela = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabela[n] = c >>> 0;
  }
  return tabela;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = TABELA_CRC[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dataHoraDos(d) {
  const ano = Math.max(1980, d.getFullYear());
  const hora = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1f);
  const data = (((ano - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { hora, data };
}

function criarZip(pastaRaiz, destinoZip) {
  if (existsSync(destinoZip)) throw new Error(`ZIP de destino já existe e não será sobrescrito: ${destinoZip}`);
  const linksEncontrados = [];
  const arquivos = coletarArquivos(pastaRaiz, '', linksEncontrados);
  if (linksEncontrados.length) {
    throw new Error(`pacote contém link ou junction: ${linksEncontrados.join(', ')}`);
  }
  const chunks = [];
  const centrais = [];
  let offset = 0;
  const { hora, data } = dataHoraDos(new Date());
  for (const rel of arquivos) {
    const caminho = join(pastaRaiz, rel);
    const info = lstatSync(caminho);
    if (!info.isFile() || info.isSymbolicLink()) continue;
    const nome = rel.split(sep).join('/');
    const nomeBuf = Buffer.from(nome, 'utf8');
    const bruto = readFileSync(caminho);
    const ext = extname(nome).toLowerCase();
    const comprimir = !EXT_IMAGEM.has(ext);
    const dados = comprimir ? deflateRawSync(bruto, { level: 9 }) : bruto;
    const metodo = comprimir ? 8 : 0;
    const crc = crc32(bruto);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(metodo, 8);
    local.writeUInt16LE(hora, 10);
    local.writeUInt16LE(data, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dados.length, 18);
    local.writeUInt32LE(bruto.length, 22);
    local.writeUInt16LE(nomeBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nomeBuf, dados);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(metodo, 10);
    central.writeUInt16LE(hora, 12);
    central.writeUInt16LE(data, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dados.length, 20);
    central.writeUInt32LE(bruto.length, 24);
    central.writeUInt16LE(nomeBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrais.push(central, nomeBuf);
    offset += local.length + nomeBuf.length + dados.length;
  }
  const centraisBuf = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(0, 4);
  fim.writeUInt16LE(0, 6);
  fim.writeUInt16LE(arquivos.length, 8);
  fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(centraisBuf.length, 12);
  fim.writeUInt32LE(offset, 16);
  fim.writeUInt16LE(0, 20);
  const pai = dirname(destinoZip);
  if (pai) mkdirSync(pai, { recursive: true });
  writeFileSync(destinoZip, Buffer.concat([...chunks, centraisBuf, fim]));
  return arquivos;
}

function lerZipParaExtrair(zipPath) {
  const buf = readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD do ZIP não encontrado');
  const total = buf.readUInt16LE(eocd + 10);
  const tamanhoCentral = buf.readUInt32LE(eocd + 12);
  const inicioCentral = buf.readUInt32LE(eocd + 16);
  let pos = inicioCentral;
  const entradas = [];
  for (let i = 0; i < total; i += 1) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('entrada central inválida no ZIP');
    const metodo = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const tamComp = buf.readUInt32LE(pos + 20);
    const tamBruto = buf.readUInt32LE(pos + 24);
    const nomeLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const comentLen = buf.readUInt16LE(pos + 32);
    const offsetLocal = buf.readUInt32LE(pos + 42);
    const nome = buf.subarray(pos + 46, pos + 46 + nomeLen).toString('utf8');
    pos += 46 + nomeLen + extraLen + comentLen;
    if (buf.readUInt32LE(offsetLocal) !== 0x04034b50) throw new Error(`cabeçalho local inválido em ${nome}`);
    const nomeLocalLen = buf.readUInt16LE(offsetLocal + 26);
    const extraLocalLen = buf.readUInt16LE(offsetLocal + 28);
    const inicioDados = offsetLocal + 30 + nomeLocalLen + extraLocalLen;
    const dados = buf.subarray(inicioDados, inicioDados + tamComp);
    const conteudo = metodo === 8 ? inflateRawSync(dados) : Buffer.from(dados);
    if (conteudo.length !== tamBruto || crc32(conteudo) !== crc) throw new Error(`CRC/tamanho divergente em ${nome}`);
    entradas.push({ nome, conteudo });
  }
  if (pos - inicioCentral !== tamanhoCentral) throw new Error('diretório central inconsistente no ZIP');
  return entradas;
}

function extrairZip(zipPath, destino) {
  const origemZip = resolve(zipPath);
  if (!existsSync(origemZip)) {
    throw new Error(`ZIP não encontrado: ${zipPath}`);
  }
  const infoZip = lstatSync(origemZip);
  if (infoEhLinkOuJunction(origemZip, infoZip) || !infoZip.isFile()) {
    throw new Error(`ZIP não é arquivo regular: ${zipPath}`);
  }
  // Valida o ZIP inteiro (CRC, tamanhos, caminhos e duplicatas) antes de tocar no destino.
  const entradas = lerZipParaExtrair(origemZip);
  const vistos = new Set();
  const partesPorEntrada = [];
  for (const entrada of entradas) {
    const nomeNorm = entrada.nome.replace(/\\/g, '/');
    const ehPasta = nomeNorm.endsWith('/');
    const partes = partesRelativasSeguras(ehPasta ? nomeNorm.slice(0, -1) : nomeNorm, {
      permitirPontoAtual: false,
    });
    if (!partes) throw new Error(`caminho inválido no ZIP: ${entrada.nome}`);
    const chave = partes.join('/').toLowerCase();
    if (vistos.has(chave)) throw new Error(`caminho duplicado ou vazio no ZIP: ${entrada.nome}`);
    vistos.add(chave);
    partesPorEntrada.push({ entrada, partes, ehPasta });
  }
  const alvo = destinoDiretorioNovoOuVazio(destino, 'destino da extração');
  const pai = dirname(alvo);
  if (pai) mkdirSync(pai, { recursive: true });
  const staging = criarStagingUnico(pai, '.relatorio-extracao');
  try {
    for (const { entrada, partes, ehPasta } of partesPorEntrada) {
      const caminho = join(staging, ...partes);
      if (!caminhoDentro(staging, caminho) || mesmoCaminho(staging, caminho)) {
        throw new Error(`caminho fora do destino da extração no ZIP: ${entrada.nome}`);
      }
      if (ehPasta) {
        mkdirSync(caminho, { recursive: true });
      } else {
        mkdirSync(dirname(caminho), { recursive: true });
        writeFileSync(caminho, entrada.conteudo);
      }
    }
    publicarDiretorio(staging, alvo);
    return entradas.map((e) => e.nome);
  } catch (erro) {
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
    throw erro;
  }
}

// ---------------------------------------------------------------------------
// Verificação do pacote (links, âncoras, contagens, sanitização)
// ---------------------------------------------------------------------------

function verificarPacote(pasta, esperado = null) {
  const absoluto = resolve(pasta);
  const erros = [];
  const avisos = [];
  const checagens = [];
  const checagem = (nome, ok, detalhe = '') => {
    checagens.push({ nome, ok, detalhe });
    if (!ok) erros.push(detalhe ? `${nome}: ${detalhe}` : nome);
  };
  if (existsSync(absoluto)) {
    const infoPacote = lstatSync(absoluto);
    if (infoEhLinkOuJunction(absoluto, infoPacote) || !infoPacote.isDirectory()) {
      erros.push('pacote não é diretório regular');
    }
  } else {
    erros.push('pacote ausente');
  }
  const indexPath = join(absoluto, 'index.html');
  const infoIndex = existsSync(indexPath) ? lstatSync(indexPath) : null;
  checagem(
    'index.html presente',
    Boolean(infoIndex && !infoEhLinkOuJunction(indexPath, infoIndex) && infoIndex.isFile()),
    'index.html',
  );
  const dadosPath = join(absoluto, 'indice-dados.json');
  let dados = null;
  if (existsSync(dadosPath)) {
    const infoDados = lstatSync(dadosPath);
    if (infoEhLinkOuJunction(dadosPath, infoDados) || !infoDados.isFile()) {
      erros.push('indice-dados.json não é arquivo regular');
    } else {
      try {
        dados = JSON.parse(readFileSync(dadosPath, 'utf8'));
      } catch {
        erros.push('indice-dados.json inválido');
      }
    }
  } else {
    erros.push('indice-dados.json ausente');
  }
  const alvo = esperado ?? (dados
    ? {
        telas: (dados.telas ?? []).map((t) => ({ id: t.id, ancora: t.ancora })),
        cenarios: (dados.cenarios ?? []).map((c) => ({ id: c.id, ancora: c.ancora })),
        totalTelas: dados.resumo?.totalTelas ?? (dados.telas ?? []).length,
        totalCenarios: dados.resumo?.totalCenarios ?? (dados.cenarios ?? []).length,
        caminhosProibidos: [],
      }
    : { telas: [], cenarios: [], totalTelas: 0, totalCenarios: 0, caminhosProibidos: [] });

  let html = '';
  if (existsSync(indexPath)) {
    try {
      html = readFileSync(indexPath, 'utf8');
    } catch {
      erros.push('index.html ilegível');
    }
  }
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const links = [];
  for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) links.push(m[1]);
  let linksVerificados = 0;
  for (const bruto of links) {
    if (!bruto || bruto.startsWith('#')) {
      if (bruto.startsWith('#')) {
        const id = bruto.slice(1);
        if (!ids.has(id)) erros.push(`âncora inexistente no index.html: ${bruto}`);
      }
      continue;
    }
    const linkDiag = redigirSegredos(bruto);
    if (/^(https?:|mailto:|file:)/i.test(bruto) || bruto.startsWith('/') || bruto.startsWith('\\') || /^[A-Za-z]:/.test(bruto)) {
      erros.push(`link absoluto/externo no index.html: ${linkDiag}`);
      continue;
    }
    const semHash = bruto.split('#')[0].split('?')[0];
    let rel;
    try {
      rel = decodeURIComponent(semHash);
    } catch {
      erros.push(`link com codificação inválida: ${linkDiag}`);
      continue;
    }
    const partes = partesRelativasSeguras(rel, { permitirPontoAtual: true });
    if (!partes) {
      erros.push(`link inválido ou fora do pacote: ${linkDiag}`);
      continue;
    }
    const destino = resolve(absoluto, ...partes);
    if (!caminhoDentro(absoluto, destino) || mesmoCaminho(absoluto, destino)) {
      erros.push(`link fora do pacote: ${linkDiag}`);
      continue;
    }
    let infoDestino = null;
    try {
      infoDestino = lstatSync(destino);
    } catch {
      infoDestino = null;
    }
    if (infoDestino && (infoEhLinkOuJunction(destino, infoDestino) || !infoDestino.isFile())) {
      erros.push(`link para arquivo não regular no index.html: ${linkDiag}`);
      continue;
    }
    if (infoDestino) {
      const baseReal = realpathSync(absoluto);
      const destinoReal = realpathSync(destino);
      if (!caminhoDentro(baseReal, destinoReal) || mesmoCaminho(baseReal, destinoReal)) {
        erros.push(`link fora do pacote: ${linkDiag}`);
        continue;
      }
    }
    linksVerificados += 1;
    if (!infoDestino) erros.push(`link quebrado no index.html: ${linkDiag}`);
  }
  checagem('links relativos e âncoras do index.html', erros.filter((e) => e.includes('link') || e.includes('âncora')).length === 0, `${linksVerificados} links de arquivo conferidos`);

  // Cobertura de telas e cenários da matriz nos dados e no HTML.
  if (dados) {
    const telasOk = (dados.telas ?? []).length === alvo.totalTelas && (dados.telas ?? []).length === alvo.totalTelas;
    checagem('contagem de telas', telasOk, `dados=${(dados.telas ?? []).length} esperado=${alvo.totalTelas}`);
    const cenariosOk = (dados.cenarios ?? []).length === alvo.totalCenarios;
    checagem('contagem de cenários', cenariosOk, `dados=${(dados.cenarios ?? []).length} esperado=${alvo.totalCenarios}`);
    const faltamTelas = alvo.telas.filter((t) => t.ancora && !ids.has(t.ancora)).map((t) => t.id);
    checagem('âncoras de todas as telas', faltamTelas.length === 0, faltamTelas.join(', '));
    const faltamCenarios = alvo.cenarios.filter((c) => c.ancora && !ids.has(c.ancora)).map((c) => c.id);
    checagem('âncoras de todos os cenários', faltamCenarios.length === 0, `${faltamCenarios.length} ausentes: ${faltamCenarios.slice(0, 5).join(', ')}`);
    const idsCenariosUnicos = new Set((dados.cenarios ?? []).map((c) => c.id));
    checagem('cenários distintos sem duplicação', idsCenariosUnicos.size === (dados.cenarios ?? []).length, `${idsCenariosUnicos.size}/${(dados.cenarios ?? []).length}`);
  }

  // Arquivos proibidos / links absolutos em conteúdo textual.
  const linksNoPacote = [];
  const arquivos = coletarArquivos(absoluto, '', linksNoPacote);
  if (linksNoPacote.length) {
    checagem('sem links ou junctions no pacote', false, linksNoPacote.join(', '));
  }
  const proibidos = arquivos.filter((rel) => {
    const ext = extname(rel).toLowerCase();
    if (rel === 'index.html') return false;
    return EXT_PROIBIDAS.has(ext) || ext === '.html' || ext === '.htm';
  });
  checagem('sem saídas brutas/arquivos proibidos', proibidos.length === 0, proibidos.join(', '));
  const caminhosProibidos = (alvo.caminhosProibidos ?? []).filter((c) => c && c.length > 3);
  const vazamentos = [];
  const linksAbsolutos = [];
  const residuosSegredo = [];
  for (const rel of arquivos) {
    const ext = extname(rel).toLowerCase();
    if (EXT_IMAGEM.has(ext)) continue;
    let texto = '';
    try {
      texto = readFileSync(join(absoluto, rel), 'utf8');
    } catch {
      continue;
    }
    for (const proibido of caminhosProibidos) {
      if (texto.includes(proibido)) vazamentos.push(`${rel} contém caminho absoluto da origem`);
    }
    if (/(?:href|src)="(?:[A-Za-z]:[\\/]|\/(?!\/)|file:)/i.test(texto)) linksAbsolutos.push(rel);
    if (/(^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(texto)) {
      erros.push(`caminho absoluto do Windows em arquivo do pacote: ${rel}`);
    }
    for (const padrao of PADROES_SEGREDO_RESIDUAL) {
      if (padrao.regex.test(texto)) {
        // Diagnóstico nunca repete o valor sensível encontrado.
        residuosSegredo.push(`${redigirSegredos(rel)} (${padrao.rotulo})`);
      }
    }
    if (ext === '.json') {
      try {
        const conteudoJson = JSON.parse(texto);
        if (contemCookieSessaoNaoRedigido(conteudoJson)) {
          residuosSegredo.push(`${redigirSegredos(rel)} (cookie de sessão em JSON)`);
        }
      } catch {
        erros.push(`JSON inválido no pacote: ${rel}`);
      }
    }
  }
  checagem('sem caminho absoluto da origem no pacote', vazamentos.length === 0, vazamentos.slice(0, 4).join('; '));
  checagem('sem links absolutos em arquivos do pacote', linksAbsolutos.length === 0, linksAbsolutos.slice(0, 4).join(', '));
  checagem('sem segredos residuais nos arquivos do pacote', residuosSegredo.length === 0, residuosSegredo.slice(0, 8).join('; '));

  const resultado = {
    ok: erros.length === 0,
    verificadoEm: new Date().toISOString(),
    erros,
    avisos,
    checagens,
    totais: {
      arquivos: arquivos.length,
      linksVerificados,
      telas: (dados?.telas ?? []).length,
      cenarios: (dados?.cenarios ?? []).length,
    },
  };
  return resultado;
}

// ---------------------------------------------------------------------------
// CLI, staging e publicação
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opcoes = {
    execucoes: [],
    rotulos: [],
    saida: null,
    zip: null,
    raiz: RAIZ_PADRAO,
    matriz: null,
    homologacao: null,
    conferir: null,
    extrair: null,
    runOrca: null,
    evidenciasAprovadas: [],
    pendencias: [],
    ajuda: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--ajuda' || arg === '-h' || arg === '--help') opcoes.ajuda = true;
    else if (arg === '--execucao' || arg === '-e') opcoes.execucoes.push(argv[++i]);
    else if (arg === '--saida' || arg === '-o') opcoes.saida = argv[++i];
    else if (arg === '--zip' || arg === '-z') opcoes.zip = argv[++i];
    else if (arg === '--raiz') opcoes.raiz = argv[++i];
    else if (arg === '--matriz') opcoes.matriz = argv[++i];
    else if (arg === '--homologacao') opcoes.homologacao = argv[++i];
    else if (arg === '--run-orca' || arg === '--orca-run' || arg === '--run-orca-id') opcoes.runOrca = argv[++i];
    else if (arg === '--evidencia-aprovada' || arg === '--evidencias-aprovadas') opcoes.evidenciasAprovadas.push(argv[++i]);
    else if (arg === '--pendencia') opcoes.pendencias.push(argv[++i]);
    else if (arg === '--conferir') opcoes.conferir = argv[++i];
    else if (arg === '--extrair') {
      opcoes.extrair = { zip: argv[++i], destino: argv[++i] };
    } else if (!arg.startsWith('-')) {
      opcoes.execucoes.push(arg);
    } else {
      throw new Error(`opção desconhecida: ${arg}`);
    }
  }
  return opcoes;
}

function ajuda() {
  return `Uso:
  node scripts/e2e/relatorio.mjs --execucao <pacote> [--execucao <pacote> ...] --saida <pasta-nova-ou-vazia> [--zip <arquivo-novo.zip>] [--raiz <repo>] [--matriz <pasta-cobertura>] [--homologacao <arquivo.md>] [--run-orca <run_...>] [--evidencia-aprovada <manifesto.json> ...]
  node scripts/e2e/relatorio.mjs --conferir <pasta-extraida>
  node scripts/e2e/relatorio.mjs --extrair <arquivo.zip> <pasta-nova-ou-vazia>

Destinos existentes não são apagados: --saida e --extrair exigem diretório novo ou vazio,
--zip exige arquivo novo. A extração valida o ZIP antes de publicar via staging próprio.
`;
}

function dormirSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // fallback raro (sem SharedArrayBuffer): apenas segue para a próxima tentativa.
  }
}

function comRetentativa(operacao) {
  let ultimo = null;
  for (let tentativa = 0; tentativa < 8; tentativa += 1) {
    try {
      return operacao();
    } catch (erro) {
      ultimo = erro;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(erro?.code) || tentativa === 7) throw erro;
      dormirSync(150);
    }
  }
  throw ultimo;
}

function destinoDiretorioNovoOuVazio(destino, rotulo) {
  const alvo = resolve(destino);
  if (existsSync(alvo)) {
    const item = lstatSync(alvo);
    if (item.isSymbolicLink() || !item.isDirectory()) {
      throw new Error(`${rotulo} existe e não é um diretório vazio: ${destino}`);
    }
    if (readdirSync(alvo).length > 0) {
      throw new Error(`${rotulo} já existe e não está vazio; escolha um destino novo: ${destino}`);
    }
  }
  return alvo;
}

function validarArquivoNovo(destino, rotulo) {
  const alvo = resolve(destino);
  if (existsSync(alvo)) {
    throw new Error(`${rotulo} já existe e não será sobrescrito: ${destino}`);
  }
  return alvo;
}

function criarStagingUnico(pai, prefixo) {
  for (let i = 0; i < 50; i += 1) {
    const candidato = join(pai, `${prefixo}-${process.pid}-${Date.now().toString(36)}-${i}`);
    if (existsSync(candidato)) continue;
    mkdirSync(candidato);
    return candidato;
  }
  throw new Error(`não foi possível criar um staging novo em ${pai}`);
}

function publicarArquivoNovo(origemTmp, destino) {
  if (existsSync(destino)) {
    throw new Error(`arquivo de destino já existe e não será sobrescrito: ${destino}`);
  }
  const pai = dirname(destino);
  if (pai) mkdirSync(pai, { recursive: true });
  try {
    comRetentativa(() => copyFileSync(origemTmp, destino, fsConstants.COPYFILE_EXCL));
  } finally {
    if (existsSync(origemTmp)) rmSync(origemTmp, { force: true });
  }
}

function prepararStaging(saidaFinal, raiz) {
  const alvo = destinoDiretorioNovoOuVazio(saidaFinal, 'destino do relatório');
  const raizAbs = resolve(raiz);
  const raizVolume = parsePath(alvo).root;
  if (raizVolume && mesmoCaminho(alvo, raizVolume)) throw new Error('destino do relatório não pode ser a raiz do volume');
  if (caminhoDentro(alvo, raizAbs)) throw new Error('destino do relatório não pode conter o repositório');
  const pai = dirname(alvo);
  mkdirSync(pai, { recursive: true });
  const staging = criarStagingUnico(pai, '.relatorio-preparo');
  return { alvo, staging, pai };
}

function publicarDiretorio(staging, alvo) {
  if (existsSync(alvo)) {
    const item = lstatSync(alvo);
    if (item.isSymbolicLink() || !item.isDirectory()) {
      throw new Error(`destino já existe e não é um diretório vazio: ${alvo}`);
    }
    if (readdirSync(alvo).length > 0) {
      throw new Error(`destino já existe e não está vazio; escolha um destino novo: ${alvo}`);
    }
    comRetentativa(() => rmdirSync(alvo));
  }
  comRetentativa(() => renameSync(staging, alvo));
}

function gerar(opcoes) {
  if (!opcoes.execucoes.length) throw new Error('informe ao menos uma execução com --execucao <pacote>');
  if (!opcoes.saida) throw new Error('informe --saida <pasta>');
  const raiz = resolve(opcoes.raiz || RAIZ_PADRAO);
  const caminhoMatriz = opcoes.matriz ? resolve(opcoes.matriz) : join(raiz, 'web', 'e2e', 'matriz', 'cobertura');
  const caminhoHomologacao = opcoes.homologacao ? resolve(opcoes.homologacao) : join(raiz, 'docs', 'homologacao-e2e.md');
  const saidaFinal = resolve(opcoes.saida);
  const zipFinal = resolve(opcoes.zip || `${saidaFinal}.zip`);
  if (mesmoCaminho(zipFinal, saidaFinal) || caminhoDentro(saidaFinal, zipFinal)) {
    throw new Error('o ZIP precisa ficar fora da pasta do pacote (não pode ser incluído em si mesmo)');
  }
  // Recusa destinos existentes antes de gerar qualquer coisa; nada alheio é apagado.
  destinoDiretorioNovoOuVazio(saidaFinal, 'destino do relatório');
  validarArquivoNovo(zipFinal, 'ZIP do relatório');

  const modelo = montarModelo({
    raiz,
    caminhoMatriz,
    caminhoHomologacao,
    execucoesEntrada: opcoes.execucoes.map((e) => resolve(e)),
    runOrca: opcoes.runOrca,
    evidenciasAprovadas: opcoes.evidenciasAprovadas,
    pendencias: opcoes.pendencias,
  });
  const { alvo, staging } = prepararStaging(saidaFinal, raiz);
  let zipTmp = null;
  let publicado = false;
  try {
    let candidato = null;
    for (let i = 0; i < 50; i += 1) {
      candidato = `${zipFinal}.tmp-${process.pid}-${Date.now().toString(36)}-${i}`;
      if (!existsSync(candidato)) break;
      candidato = null;
    }
    if (!candidato) throw new Error('não foi possível reservar um caminho temporário para o ZIP');
    zipTmp = candidato;
    copiarEvidenciasDasExecucoes(modelo, staging);
    const html = renderizarHtml(modelo);
    writeFileSync(join(staging, 'index.html'), html, 'utf8');
    const publico = {
      ...modelo,
      _execucoesInternas: undefined,
      _homologacaoTexto: undefined,
      _evidenciasAprovadasInternas: undefined,
      excecoesAceite75: modelo.excecoesAceite75,
      resumo: modelo.resumo,
      matriz: {
        ...modelo.matriz,
        resumo: modelo.matriz.resumoCalculado,
        telas: undefined,
        entradas: undefined,
      },
      substituicoesBase: undefined,
    };
    writeFileSync(join(staging, 'indice-dados.json'), `${JSON.stringify(publico, null, 2)}\n`, 'utf8');
    writeFileSync(
      join(staging, 'verificacao.json'),
      `${JSON.stringify({ ok: false, pendente: true }, null, 2)}\n`,
      'utf8',
    );
    const esperado = {
      telas: modelo.telas.map((t) => ({ id: t.id, ancora: t.ancora })),
      cenarios: modelo.cenarios.map((c) => ({ id: c.id, ancora: c.ancora })),
      totalTelas: modelo.telas.length,
      totalCenarios: modelo.cenarios.length,
      caminhosProibidos: [
        resolve(raiz),
        ...modelo._execucoesInternas.flatMap((e) => [e.baseEntrada, e.origemEntrada]),
        ...(modelo._evidenciasAprovadasInternas ?? []).flatMap((e) => [
          e.manifestoOrigem,
          ...e.arquivosOrigem.map((a) => a.origem),
        ]),
      ],
    };
    const verificacao = verificarPacote(staging, esperado);
    writeFileSync(join(staging, 'verificacao.json'), `${JSON.stringify(verificacao, null, 2)}\n`, 'utf8');
    const verificacaoFinal = verificarPacote(staging, esperado);
    writeFileSync(join(staging, 'verificacao.json'), `${JSON.stringify(verificacaoFinal, null, 2)}\n`, 'utf8');
    if (!verificacao.ok || !verificacaoFinal.ok) {
      throw new Error(`verificação do pacote falhou: ${[...new Set([...verificacao.erros, ...verificacaoFinal.erros])].join('; ')}`);
    }
    const arquivosZip = criarZip(staging, zipTmp);
    lerZipParaExtrair(zipTmp);
    publicarDiretorio(staging, alvo);
    publicado = true;
    publicarArquivoNovo(zipTmp, zipFinal);
    return {
      saida: alvo,
      zip: zipFinal,
      arquivosZip: arquivosZip.length,
      revisoes: [...new Set(modelo.execucoes.map((e) => e.revisao))],
      resumo: modelo.resumo,
      homologacao: modelo.homologacao.resumo,
      verificacao: verificacao.ok,
    };
  } catch (erro) {
    if (staging && existsSync(staging)) rmSync(staging, { recursive: true, force: true });
    if (zipTmp && existsSync(zipTmp)) rmSync(zipTmp, { force: true });
    if (publicado && existsSync(alvo)) rmSync(alvo, { recursive: true, force: true });
    throw erro;
  }
}

function main(argv) {
  let opcoes;
  try {
    opcoes = parseArgs(argv);
  } catch (erro) {
    console.error(`erro: ${erro.message}`);
    return 1;
  }
  if (opcoes.ajuda) {
    console.log(ajuda());
    return 0;
  }
  try {
    if (opcoes.extrair) {
      if (!opcoes.extrair.zip || !opcoes.extrair.destino) throw new Error('use --extrair <arquivo.zip> <pasta-destino>');
      const arquivos = extrairZip(opcoes.extrair.zip, opcoes.extrair.destino);
      console.log(`[relatorio] ZIP extraído em ${resolve(opcoes.extrair.destino)} (${arquivos.length} arquivos)`);
      return 0;
    }
    if (opcoes.conferir) {
      const resultado = verificarPacote(opcoes.conferir);
      console.log(JSON.stringify(resultado, null, 2));
      return resultado.ok ? 0 : 1;
    }
    const resultado = gerar(opcoes);
    console.log(`[relatorio] índice HTML: ${resultado.saida}`);
    console.log(`[relatorio] ZIP do pacote: ${resultado.zip} (${resultado.arquivosZip} arquivos)`);
    console.log(`[relatorio] revisões=${resultado.revisoes.join(', ')} telas=${resultado.resumo.totalTelas} cenários=${resultado.resumo.totalCenarios} casos=${resultado.resumo.casos} aprovados=${resultado.resumo.aprovadosCasos} falhas=${resultado.resumo.falhasCasos} pulados=${resultado.resumo.puladosCasos}`);
    console.log(`[relatorio] aceite: ${Object.entries(resultado.resumo.porAceite).map(([k, v]) => `${k}=${v}`).join(' ')}; homologação pendente=${resultado.homologacao.pendentes}/${resultado.homologacao.total}`);
    console.log(`[relatorio] verificação do pacote: ${resultado.verificacao ? 'OK' : 'FALHOU'}`);
    return 0;
  } catch (erro) {
    console.error(`[relatorio] ERRO: ${erro.message}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

export {
  carregarMatriz,
  extrairZip,
  gerar,
  main,
  montarModelo,
  parseAutorizacoesExcecoes75,
  parseHomologacao,
  sanitizarTexto,
  verificarPacote,
};
