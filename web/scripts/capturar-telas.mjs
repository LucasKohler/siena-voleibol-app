// Captura local das telas-chave para o gate visual da fábrica.
// Uso (em web/): npm run telas:captura
// Não entra no CI e não substitui o E2E visual manual.
//
// Sobe o Next local se a origem ainda não responder, fotografa em 390×844
// cada caso do manifesto de baselines e grava PNGs + lado a lado com as
// baselines revisadas em web/.telas-captura/.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';
import sharp from 'sharp';

const RAIZ_WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const RAIZ_REPO = join(RAIZ_WEB, '..');
const DIR_BASELINES = join(RAIZ_WEB, 'e2e', 'visual', 'baselines');
const CAMINHO_MANIFESTO = join(DIR_BASELINES, 'manifesto.json');
const DIR_SAIDA = process.env.SIENA_TELAS_SAIDA
  ? process.env.SIENA_TELAS_SAIDA
  : join(RAIZ_WEB, '.telas-captura');

const LARGURA = 390;
const ALTURA = 844;
const INSTANTE_FIXO = '2025-01-06T12:00:00-03:00';
const BASE_PADRAO = 'http://127.0.0.1:3000';

const IDS_PUBLICOS = new Set([
  'a01-boas-vindas',
  'a02-login',
  'a03-cadastro-acesso',
  'a20-recuperar-senha',
]);

const IDS_ADMIN = new Set([
  'b01-admin-painel',
  'b02-admin-cadastros',
  'b03-admin-treinos',
  'b04-admin-etapa',
  'b05-admin-convocacao',
  'b06-admin-financeiro',
  'b07-admin-cobranca',
  'b08-admin-evento',
]);

function sha256(conteudo) {
  return createHash('sha256').update(conteudo).digest('hex');
}

function lerArgumentos(argv) {
  return {
    somentePublicas: argv.includes('--somente-publicas'),
    semSubir: argv.includes('--sem-subir'),
    comparar: argv.includes('--comparar'),
  };
}

function origemDaCaptura() {
  const bruta = process.env.SIENA_TELAS_BASE_URL || BASE_PADRAO;
  const url = new URL(bruta);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error('SIENA_TELAS_BASE_URL precisa ser HTTP de loopback.');
  }
  return url.origin;
}

function rotaEfetiva(caso) {
  if (typeof caso.rotaApp === 'string' && caso.rotaApp.includes('<')) {
    return '/treino';
  }
  return caso.rotaApp;
}

function papelDoCaso(id) {
  if (IDS_PUBLICOS.has(id)) return 'publico';
  if (IDS_ADMIN.has(id)) return 'admin';
  return 'atleta';
}

function credenciais(papel) {
  if (papel === 'admin') {
    const identificador = process.env.SIENA_TELAS_ADMIN || '';
    const senha = process.env.SIENA_TELAS_ADMIN_SENHA || '';
    return identificador && senha ? { identificador, senha } : null;
  }
  if (papel === 'atleta') {
    const identificador = process.env.SIENA_TELAS_ATLETA || '';
    const senha = process.env.SIENA_TELAS_ATLETA_SENHA || '';
    return identificador && senha ? { identificador, senha } : null;
  }
  return null;
}

async function origemResponde(origem) {
  try {
    const resposta = await fetch(origem, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
    return resposta.status > 0;
  } catch {
    return false;
  }
}

function portaLivre(porta) {
  return new Promise((resolve) => {
    const servidor = createServer();
    servidor.once('error', () => resolve(false));
    servidor.listen(porta, '127.0.0.1', () => {
      servidor.close(() => resolve(true));
    });
  });
}

async function esperarOrigem(origem, prazoMs) {
  const limite = Date.now() + prazoMs;
  while (Date.now() < limite) {
    if (await origemResponde(origem)) return;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`o servidor em ${origem} não respondeu a tempo`);
}

async function garantirServidor(origem, semSubir) {
  if (await origemResponde(origem)) {
    return null;
  }
  if (semSubir) {
    throw new Error(
      `nada responde em ${origem}. Suba o web (npm run dev ou npm run start) ou omita --sem-subir.`,
    );
  }
  const url = new URL(origem);
  const porta = Number(url.port || '80');
  if (!(await portaLivre(porta))) {
    throw new Error(`a porta ${porta} está ocupada, mas ${origem} não respondeu HTTP`);
  }
  const temBuild = existsSync(join(RAIZ_WEB, '.next', 'BUILD_ID'));
  const args = temBuild
    ? ['run', 'start', '--', '-H', '127.0.0.1', '-p', String(porta)]
    : ['run', 'dev', '--', '-H', '127.0.0.1', '-p', String(porta)];
  const filho = spawn('npm', args, {
    cwd: RAIZ_WEB,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    env: { ...process.env, PORT: String(porta) },
  });
  let saida = '';
  filho.stdout.on('data', (bloco) => {
    saida += String(bloco);
  });
  filho.stderr.on('data', (bloco) => {
    saida += String(bloco);
  });
  filho.on('exit', (codigo) => {
    if (codigo && codigo !== 0) {
      saida += `\nnext encerrou com código ${codigo}`;
    }
  });
  try {
    await esperarOrigem(origem, temBuild ? 30_000 : 90_000);
  } catch (erro) {
    encerrarServidor(filho);
    throw new Error(`${erro instanceof Error ? erro.message : erro}\n${saida.slice(-2000)}`);
  }
  return filho;
}

function encerrarServidor(filho) {
  if (!filho?.pid) return;
  try {
    if (process.platform !== 'win32') {
      process.kill(-filho.pid, 'SIGTERM');
    } else {
      filho.kill('SIGTERM');
    }
  } catch {
    try {
      filho.kill('SIGTERM');
    } catch {
      // o processo já tinha encerrado
    }
  }
}

async function ladoALado(esquerda, direita) {
  return sharp({
    create: {
      width: LARGURA * 2 + 16,
      height: ALTURA,
      channels: 4,
      background: '#666666',
    },
  })
    .composite([
      { input: esquerda, left: 0, top: 0 },
      { input: direita, left: LARGURA + 16, top: 0 },
    ])
    .png()
    .toBuffer();
}

async function fracaoDiferente(esperada, atual) {
  const a = await sharp(esperada).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const b = await sharp(atual).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (a.info.width !== LARGURA || a.info.height !== ALTURA || b.info.width !== LARGURA || b.info.height !== ALTURA) {
    return 1;
  }
  let diferentes = 0;
  const total = LARGURA * ALTURA;
  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    const delta = Math.max(
      Math.abs(a.data[o] - b.data[o]),
      Math.abs(a.data[o + 1] - b.data[o + 1]),
      Math.abs(a.data[o + 2] - b.data[o + 2]),
    );
    if (delta > 8) diferentes += 1;
  }
  return diferentes / total;
}

async function esperarEstavel(pagina) {
  await pagina.evaluate(async () => {
    await Promise.all([
      document.fonts.ready,
      ...[...document.images].map((img) => img.decode().catch(() => undefined)),
    ]);
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  // O overlay do next dev ("Compiling...") não faz parte da tela.
  await pagina.evaluate(() => {
    document.querySelectorAll('nextjs-portal').forEach((no) => no.remove());
  });
}

async function entrar(pagina, conta) {
  await pagina.goto('/login', { waitUntil: 'domcontentloaded' });
  await pagina.getByRole('heading', { name: 'Entrar no Siena' }).waitFor({ timeout: 20_000 });
  await pagina.getByLabel('E-mail ou telefone').fill(conta.identificador);
  await pagina.getByLabel('Senha', { exact: true }).fill(conta.senha);
  await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
  await pagina.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20_000 });
}

function contextoVisual(navegador, origem) {
  return navegador.newContext({
    baseURL: origem,
    viewport: { width: LARGURA, height: ALTURA },
    deviceScaleFactor: 1,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
}

async function capturarCaso(navegador, origem, caso) {
  const papel = papelDoCaso(caso.id);
  const conta = credenciais(papel);
  const contexto = await contextoVisual(navegador, origem);
  try {
    const pagina = await contexto.newPage();
    if (papel !== 'publico') {
      if (!conta) {
        throw new Error(
          `${caso.id}: defina ${
            papel === 'admin' ? 'SIENA_TELAS_ADMIN e SIENA_TELAS_ADMIN_SENHA' : 'SIENA_TELAS_ATLETA e SIENA_TELAS_ATLETA_SENHA'
          } (API local precisa estar no ar).`,
        );
      }
      await entrar(pagina, conta);
    }
    await pagina.clock.install({ time: new Date(INSTANTE_FIXO) });
    const rota = rotaEfetiva(caso);
    await pagina.goto(rota, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await esperarEstavel(pagina);
    const urlFinal = pagina.url();
    const caminho = new URL(urlFinal).pathname;
    if (papel !== 'publico' && caminho.endsWith('/login')) {
      throw new Error(`${caso.id}: a rota ${rota} redirecionou ao login`);
    }
    const png = await pagina.screenshot({ animations: 'disabled', caret: 'hide' });
    return { png, urlFinal, rota };
  } finally {
    await contexto.close();
  }
}

async function main() {
  const opcoes = lerArgumentos(process.argv.slice(2));
  const origem = origemDaCaptura();
  const manifesto = JSON.parse(readFileSync(CAMINHO_MANIFESTO, 'utf8'));
  const casos = (manifesto.baselines || []).filter((caso) =>
    opcoes.somentePublicas ? IDS_PUBLICOS.has(caso.id) : true,
  );
  if (casos.length === 0) {
    throw new Error('nenhum caso para capturar');
  }

  mkdirSync(DIR_SAIDA, { recursive: true });
  const servidor = await garantirServidor(origem, opcoes.semSubir);
  const navegador = await chromium.launch({ headless: true });
  const resultados = [];
  let falhas = 0;

  try {
    for (const caso of casos) {
      const dirCaso = join(DIR_SAIDA, caso.id);
      mkdirSync(dirCaso, { recursive: true });
      try {
        const captura = await capturarCaso(navegador, origem, caso);
        const arquivoApp = join(dirCaso, 'app.png');
        writeFileSync(arquivoApp, captura.png);

        const baselineApp = join(DIR_BASELINES, `${caso.id}--app.png`);
        const baselineStitch = join(DIR_BASELINES, `${caso.id}--stitch.png`);
        let fracaoVsBaseline = null;
        if (existsSync(baselineApp)) {
          const baseApp = readFileSync(baselineApp);
          writeFileSync(join(dirCaso, 'lado-a-lado-baseline-app.png'), await ladoALado(baseApp, captura.png));
          fracaoVsBaseline = await fracaoDiferente(baseApp, captura.png);
        }
        if (existsSync(baselineStitch)) {
          const baseStitch = readFileSync(baselineStitch);
          writeFileSync(
            join(dirCaso, 'lado-a-lado-baseline-stitch.png'),
            await ladoALado(baseStitch, captura.png),
          );
        }

        const item = {
          id: caso.id,
          tela: caso.tela,
          estado: caso.estado,
          rota: captura.rota,
          urlFinal: captura.urlFinal,
          sha256App: sha256(captura.png),
          fracaoVsBaselineApp: fracaoVsBaseline,
          ok: true,
        };
        if (opcoes.comparar && fracaoVsBaseline !== null && fracaoVsBaseline > 0.001) {
          item.ok = false;
          falhas += 1;
          console.error(
            `[telas] ${caso.id}: divergiu da baseline do app (${(fracaoVsBaseline * 100).toFixed(2)}%)`,
          );
        } else {
          console.log(`[telas] ${caso.id}: ${captura.rota} -> ${arquivoApp}`);
        }
        resultados.push(item);
      } catch (erro) {
        falhas += 1;
        const mensagem = erro instanceof Error ? erro.message : String(erro);
        console.error(`[telas] ${caso.id}: ${mensagem}`);
        resultados.push({ id: caso.id, tela: caso.tela, ok: false, erro: mensagem });
      }
    }
  } finally {
    await navegador.close();
    if (servidor) {
      encerrarServidor(servidor);
    }
  }

  const relatorio = {
    geradoEm: new Date().toISOString(),
    origem,
    viewport: `${LARGURA}x${ALTURA}`,
    somentePublicas: opcoes.somentePublicas,
    comparar: opcoes.comparar,
    total: resultados.length,
    falhas,
    casos: resultados,
    baselines: DIR_BASELINES.replace(`${RAIZ_REPO}/`, ''),
  };
  const caminhoRelatorio = join(DIR_SAIDA, 'relatorio.json');
  writeFileSync(caminhoRelatorio, `${JSON.stringify(relatorio, null, 2)}\n`);
  console.log(`[telas] relatório em ${caminhoRelatorio}`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((erro) => {
  console.error(`[telas] ${erro instanceof Error ? erro.message : erro}`);
  process.exit(1);
});
