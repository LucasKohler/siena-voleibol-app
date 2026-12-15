// Pilotos visuais da tarefa 2.1: captura lado a lado do Stitch e do app em
// 390 × 844, com diff acionável contra as referências revisadas.
//
// Dois modos, um só caso por piloto:
//   - COMPARAR (padrão): captura referência e app de novo e compara cada
//     lado com a baseline revisada em visual/baselines/. Falha com
//     artefato de diff quando o layout muda além da tolerância de
//     renderização (limites em visual/casos.ts).
//   - GERAR (SIENA_E2E_VISUAL_ATUALIZAR=1): grava as baselines e as
//     máscaras medidas neste instante. É só o ato mecânico de gerar — a
//     aprovação continua sendo a revisão humana registrada em
//     baselines/<caso>--revisao.json, a partir do par lado a lado desta execução.
//     Sem essa revisão, baseline nova não vale como referência.
//
// Saídas de cada execução (par lado a lado, capturas, diffs e
// manifesto-execucao.json com hashes, revisão do repo e navegador) ficam
// em <SIENA_E2E_OUTPUT_DIR>/visual/<caso>/, anexadas ao caso. Comandos
// completos e onde ficam os arquivos: docs/testes-e2e.md, seção da 2.1.

import { test } from '@playwright/test';

import {
  CASO_A01,
  CASO_A07,
  CASO_A08,
  CASO_A14,
  CASO_A18,
  CASO_A19,
  CASO_A22,
} from './visual/casos';
import { executarCasoVisual } from './visual/executar';

test('visual 2.1 A01: par Stitch/app em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A01, browser, info);
});

test('visual 2.1 A14: folha de ausência sobre A13 em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A14, browser, info);
});

test('visual 3.3 A07: Home de competição em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A07, browser, info);
});

test('visual 3.3 A08: Home da base em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A08, browser, info);
});

test('visual 3.3 A18: diretório do Clube em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A18, browser, info);
});

test('visual 3.3 A19: ficha do membro em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A19, browser, info);
});

test('visual 3.3 A22: Meu Perfil em 390x844 confere com as referências revisadas', async ({
  browser,
}, info) => {
  await executarCasoVisual(CASO_A22, browser, info);
});
