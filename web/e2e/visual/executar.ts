// Execução de um par visual (Stitch × app), comum a visual.spec.ts e aos
// visual-<modulo>.spec.ts. Modos, saídas e revisão: ver visual.spec.ts.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Browser, type TestInfo } from '@playwright/test';

import {
  capturarApp,
  capturarReferencia,
  lerRevisaoGit,
  sha256,
  type RoteiroApp,
} from './capturar';
import {
  DIR_BASELINES,
  INSTANTE_VISUAL_FIXO,
  URL_TAILWIND_FIXADA,
  LARGURA_VISUAL,
  ALTURA_VISUAL,
  PROJETO_STITCH_ID,
  RAIZ_REPO,
  type CasoVisual,
  type MascaraRetangulo,
} from './casos';
import { compararCaptura, montarLadoALado, salvarArtefato } from './comparar';

interface ArquivoMascaras {
  caso: string;
  viewport: string;
  mascaras: MascaraRetangulo[];
}

function caminhoBaseline(caso: CasoVisual, sufixo: string): string {
  return join(DIR_BASELINES, `${caso.id}--${sufixo}`);
}

function lerMascaras(caso: CasoVisual): MascaraRetangulo[] {
  const caminho = caminhoBaseline(caso, 'mascaras.json');
  if (!existsSync(caminho)) {
    throw new Error(
      `máscaras da baseline ausentes (${caminho}): rode primeiro em modo GERAR ` +
        `(SIENA_E2E_VISUAL_ATUALIZAR=1) e revise o par antes de comparar.`,
    );
  }
  const lido = JSON.parse(readFileSync(caminho, 'utf8')) as ArquivoMascaras;
  return lido.mascaras ?? [];
}

/**
 * Captura e compara (ou gera) um par. `roteiro` leva o app até o estado do
 * caso e devolve as máscaras medidas: caso novo passa o seu, do próprio
 * `e2e/visual-<modulo>.spec.ts`, sem editar arquivo comum.
 */
export async function executarCasoVisual(
  caso: CasoVisual,
  browser: Browser,
  info: TestInfo,
  roteiro?: RoteiroApp,
): Promise<void> {
  const atualizar = process.env.SIENA_E2E_VISUAL_ATUALIZAR === '1';
  const dirSaida = join(
    process.env.SIENA_E2E_OUTPUT_DIR ?? info.outputDir,
    'visual',
    caso.id,
  );

  const referencia = await capturarReferencia(browser, caso);
  expect(
    referencia.errosDeRecurso,
    'recursos estabilizados da referência falharam (Tailwind pinado/fontes locais)',
  ).toEqual([]);
  expect(
    referencia.bloqueadas,
    'referência pediu recurso externo não estabilizado',
  ).toEqual([]);

  const app = await capturarApp(browser, caso, roteiro);
  for (const mascara of app.mascaras) {
    expect(
      mascara.width > 0 && mascara.height > 0,
      `${caso.id}: máscara "${mascara.rotulo}" sem retângulo visível (${mascara.width}x${mascara.height})`,
    ).toBe(true);
    expect(
      mascara.x >= 0 &&
        mascara.y >= 0 &&
        mascara.x + mascara.width <= LARGURA_VISUAL &&
        mascara.y + mascara.height <= ALTURA_VISUAL,
      `${caso.id}: máscara "${mascara.rotulo}" fora da viewport ${LARGURA_VISUAL}x${ALTURA_VISUAL}`,
    ).toBe(true);
  }

  const par = await montarLadoALado(referencia.png, app.png);
  const caminhos = {
    referencia: await salvarArtefato(dirSaida, 'referencia-stitch.png', referencia.png),
    app: await salvarArtefato(dirSaida, 'app.png', app.png),
    par: await salvarArtefato(dirSaida, 'lado-a-lado.png', par),
  };
  await info.attach('referencia do Stitch capturada', {
    path: caminhos.referencia,
    contentType: 'image/png',
  });
  await info.attach('app capturado', { path: caminhos.app, contentType: 'image/png' });
  await info.attach('par lado a lado (Stitch à esquerda, app à direita)', {
    path: caminhos.par,
    contentType: 'image/png',
  });

  const htmlReferencia = readFileSync(join(RAIZ_REPO, caso.exportacao), 'utf8').replace(/\r\n/g, '\n');
  const manifestoExecucao = {
    caso: caso.id,
    tela: caso.tela,
    estado: caso.estado,
    referencia: {
      exportacao: caso.exportacao,
      projetoStitch: PROJETO_STITCH_ID,
      sha256Html: sha256(htmlReferencia),
      urlTailwindPinada: URL_TAILWIND_FIXADA,
      recursosBloqueados: referencia.bloqueadas,
    },
    app: { rota: caso.rotaApp },
    viewport: `${LARGURA_VISUAL}x${ALTURA_VISUAL}`,
    deviceScaleFactor: 1,
    instanteDeRelogioFixo: INSTANTE_VISUAL_FIXO,
    modo: atualizar ? 'gerar' : 'comparar',
    revisaoGit: lerRevisaoGit(),
    navegador: browser.version(),
    sha256ReferenciaPng: sha256(referencia.png),
    sha256AppPng: sha256(app.png),
    mascarasDoApp: app.mascaras,
    geradoEm: new Date().toISOString(),
  };
  const caminhoManifesto = await salvarArtefato(
    dirSaida,
    'manifesto-execucao.json',
    `${JSON.stringify(manifestoExecucao, null, 2)}\n`,
  );
  await info.attach('manifesto da execução visual', {
    path: caminhoManifesto,
    contentType: 'application/json',
  });
  console.log(
    `[visual 2.1] ${caso.id}: modo=${manifestoExecucao.modo} ` +
      `ref=${manifestoExecucao.sha256ReferenciaPng.slice(0, 12)} ` +
      `app=${manifestoExecucao.sha256AppPng.slice(0, 12)} artefatos=${dirSaida}`,
  );

  if (atualizar) {
    await salvarArtefato(DIR_BASELINES, `${caso.id}--stitch.png`, referencia.png);
    await salvarArtefato(DIR_BASELINES, `${caso.id}--app.png`, app.png);
    const mascaras: ArquivoMascaras = {
      caso: caso.id,
      viewport: `${LARGURA_VISUAL}x${ALTURA_VISUAL}`,
      mascaras: app.mascaras,
    };
    await salvarArtefato(
      DIR_BASELINES,
      `${caso.id}--mascaras.json`,
      `${JSON.stringify(mascaras, null, 2)}\n`,
    );
    console.log(
      `[visual 2.1] ${caso.id}: baselines gravadas em ${DIR_BASELINES} — ` +
        'revise o par lado a lado e registre a decisão em baselines/<caso>--revisao.json ' +
        'antes de tratar os PNGs como referência.',
    );
    return;
  }

  const caminhoBaseStitch = caminhoBaseline(caso, 'stitch.png');
  const caminhoBaseApp = caminhoBaseline(caso, 'app.png');
  if (!existsSync(caminhoBaseStitch) || !existsSync(caminhoBaseApp)) {
    throw new Error(
      `baseline do caso ${caso.id} ausente em ${DIR_BASELINES}: rode em modo GERAR ` +
        '(SIENA_E2E_VISUAL_ATUALIZAR=1) e revise o par antes de comparar.',
    );
  }
  const baseStitch = readFileSync(caminhoBaseStitch);
  const baseApp = readFileSync(caminhoBaseApp);
  const caminhoRevisao = caminhoBaseline(caso, 'revisao.json');
  const revisao = existsSync(caminhoRevisao)
    ? (JSON.parse(readFileSync(caminhoRevisao, 'utf8')) as { revisao: Record<string, string | null> }).revisao
    : undefined;
  const arquivoMascaras = readFileSync(caminhoBaseline(caso, 'mascaras.json'), 'utf8');
  expect(revisao, `${caso.id}: registre a revisão das baselines e máscaras geradas`).toMatchObject({
    status: 'revisada',
    sha256Html: manifestoExecucao.referencia.sha256Html,
    sha256ReferenciaPng: sha256(baseStitch),
    sha256AppPng: sha256(baseApp),
    sha256Mascaras: sha256(arquivoMascaras.replace(/\r\n/g, '\n')),
  });
  const mascaraApp = lerMascaras(caso);

  const diffReferencia = await compararCaptura(
    baseStitch,
    referencia.png,
    [],
  );
  const caminhoDiffRef = await salvarArtefato(
    dirSaida,
    'diff-referencia-vs-baseline.png',
    diffReferencia.diffPng,
  );
  await info.attach('diff referência capturada vs baseline do Stitch', {
    path: caminhoDiffRef,
    contentType: 'image/png',
  });
  expect(
    diffReferencia.fracaoDiferente,
    `${caso.id}: referência do Stitch divergiu da baseline revisada ` +
      `(${diffReferencia.pixelsDiferentes}/${diffReferencia.totalPixels} pixels; ` +
      `limite ${caso.limiteReferencia}). Veja diff-referencia-vs-baseline.png em ${dirSaida}.`,
  ).toBeLessThanOrEqual(caso.limiteReferencia);

  const diffApp = await compararCaptura(
    baseApp,
    app.png,
    mascaraApp,
  );
  const caminhoDiffApp = await salvarArtefato(
    dirSaida,
    'diff-app-vs-baseline.png',
    diffApp.diffPng,
  );
  await info.attach('diff app vs baseline revisada', {
    path: caminhoDiffApp,
    contentType: 'image/png',
  });
  expect(
    diffApp.fracaoDiferente,
    `${caso.id}: app divergiu da baseline revisada ` +
      `(${diffApp.pixelsDiferentes}/${diffApp.totalPixels} pixels fora das máscaras; ` +
      `limite ${caso.limiteApp}). Veja diff-app-vs-baseline.png em ${dirSaida}.`,
  ).toBeLessThanOrEqual(caso.limiteApp);
}
