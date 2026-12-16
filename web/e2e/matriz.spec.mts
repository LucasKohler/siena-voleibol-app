// Matriz de cobertura E2E (tarefa 1.5): a mesma análise de
// e2e/matriz/verificar.mjs roda aqui dentro do runner real, mas em modo
// ESTÁTICO: contra o inventário de screens/, as specs vigentes no disco e os
// títulos literais dos specs já escritos — esta spec NÃO executa
// `playwright test --list` nem se apresenta como descoberta real. Erro
// estrutural (tela nova sem entrada, cenário vigente sem referência, título
// literal ausente, arquivo com skip) reprova a suíte; lacuna planejada
// (cenário do lote futuro ainda sem caso ou coberto só por vínculo parcial)
// é anotada no relatório do caso, sem reprovar — o gate estrito fica para o
// aceite final da change (tarefa 7.5), via
// `node e2e/matriz/verificar.mjs --estrito`. A descoberta real é feita pela
// CLI (ou pelo passo do CI), que informa explicitamente o modo usado.
//
// Esta spec é .mts (ESM de verdade), não .ts: verificar.mjs e gerar.mjs usam
// import.meta, que num .ts — transpilado pelo Playwright para CommonJS — é
// SyntaxError na coleta ("Cannot use import.meta outside a module"). Como
// .mts o loader real do Playwright carrega o verificador como módulo ESM,
// sem mudar a configuração global. A matriz é lida do disco (fs) em vez de
// import de JSON, que em ESM exigiria atributo de importação.

import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { lerMatriz } from './matriz/gerar.mjs';
import { analisarMatriz, montarEntrada } from './matriz/verificar.mjs';

const dirSpec = dirname(fileURLToPath(import.meta.url)); // web/e2e
const raizRepo = join(dirSpec, '..', '..');
const caminhoMatriz = join(dirSpec, 'matriz', 'cobertura');

interface MatrizJson {
  cenarios?: Array<{ id?: string }>;
}

const matrizJson = lerMatriz(caminhoMatriz) as MatrizJson;

function analisar() {
  // Sem testesDescobertos: a análise usa apenas os textos literais dos specs.
  // O resultado precisa declarar modo estático e descobertaReal=false.
  return analisarMatriz(montarEntrada({ raiz: raizRepo, matriz: matrizJson, testesDescobertos: null }));
}

function contarSpecs() {
  const dirSpecs = join(raizRepo, 'openspec', 'specs');
  return readdirSync(dirSpecs).filter((nome) => {
    const caminho = join(dirSpecs, nome, 'spec.md');
    return statSync(join(dirSpecs, nome)).isDirectory() && statSync(caminho).isFile();
  }).length;
}

test('matriz: 30 telas do inventário com exportação, rota, estados e cenário', () => {
  const resultado = analisar();
  const { resumo } = resultado;

  expect(resumo.telasInventario, 'inventário de screens/ não tem 30 telas').toBe(30);
  expect(resumo.telasNaMatriz, 'seção telas da matriz não tem 30 entradas').toBe(30);
  expect(resumo.porTela.B08, 'B08 (Agenda admin) sem cenário na matriz').toBeGreaterThan(0);
  expect(resumo.porTela.A09, 'A09 (Agenda atleta) sem cenário na matriz').toBeGreaterThan(0);
  expect(resumo.porTela.A10, 'A10 (Aniversários) sem cenário na matriz').toBeGreaterThan(0);

  const deTela = resultado.erros.filter((e) =>
    ['TELA_SEM_MATRIZ', 'TELA_SEM_CENARIO', 'ROTA_VAZIA', 'ESTADOS_VAZIOS', 'EXPORTACAO_DIVERGE', 'TELA_DESCONHECIDA'].includes(e.tipo),
  );
  expect(deTela.map((e) => `${e.tipo} ${e.detalhe}`)).toEqual([]);
});

test('matriz: cada cenário vigente tem referência única no requisito certo', () => {
  const resultado = analisar();
  const specsVigentes = contarSpecs();

  expect(specsVigentes).toBeGreaterThan(0);
  expect(resultado.resumo.cenariosSpec).toBeGreaterThan(0);
  const ids = (matrizJson.cenarios ?? []).map((c) => c.id as string);
  expect(new Set(ids).size, 'ids de entrada duplicados na matriz').toBe(ids.length);

  const deReferencia = resultado.erros.filter((e) =>
    [
      'CENARIO_SEM_MATRIZ',
      'CENARIO_DUPLICADO_NA_MATRIZ',
      'CENARIO_INEXISTENTE',
      'CENARIO_EM_REQUISITO_ERRADO',
      'REQUISITO_INEXISTENTE',
      'ID_DUPLICADO',
      'CAMPO_VAZIO',
    ].includes(e.tipo),
  );
  expect(deReferencia.map((e) => `${e.tipo} ${e.detalhe}`)).toEqual([]);
});

test('matriz: vínculos de teste apontam para arquivo e título existentes, sem skip', () => {
  const resultado = analisar();
  expect(resultado.modoDescoberta, 'esta spec só faz varredura estática').toContain('estática');
  expect(resultado.descobertaReal, 'matriz.spec.mts não executa playwright test --list').toBe(false);

  const deTeste = resultado.erros.filter((e) =>
    [
      'TESTE_ARQUIVO_INEXISTENTE',
      'TESTE_CENARIO_FORA_DA_ENTRADA',
      'REFERENCIA_NAO_LITERAL',
      'TESTE_SKIP',
      'TESTE_SKIP_ESTATICO',
    ].includes(e.tipo),
  );
  expect(deTeste.map((e) => `${e.tipo} ${e.detalhe}`)).toEqual([]);
  // A varredura estática não pode emitir os erros exclusivos de descoberta
  // real nem declarar que a fez.
  expect(resultado.erros.some((e) => ['REFERENCIA_NAO_DESCOBERTA', 'COLETA_FALHOU'].includes(e.tipo))).toBe(false);
  expect(resultado.resumo.comTeste).toBeGreaterThan(0);
});

test('matriz: lacunas iniciais ficam explícitas por lote, sem reprovar o runner', () => {
  const resultado = analisar();
  const { resumo } = resultado;
  const semTeste = resultado.lacunas.filter((l) => l.tipo === 'SEM_TESTE');
  const parciais = resultado.lacunas.filter((l) => l.tipo === 'COBERTURA_PARCIAL');

  // Lacuna planejada exige lote dono para cobrar depois; sem dono é erro.
  for (const lacuna of [...semTeste, ...parciais]) {
    expect(lacuna.lote, `${lacuna.entradaId}/${lacuna.cenario} sem lote`).toBeTruthy();
    expect(lacuna.entradaId).toBeTruthy();
  }
  expect(semTeste.length).toBe(resumo.semTeste);
  expect(parciais.length).toBe(resumo.coberturaParcial);
  expect(resultado.descobertaReal).toBe(false);

  test.info().annotations.push(
    {
      type: 'matriz-1.5',
      description: `descoberta=estatica(descobertaReal=${resultado.descobertaReal}) cenariosSpec=${resumo.cenariosSpec} comTeste=${resumo.comTeste} comTesteParcial=${resumo.comTesteParcial} coberturaParcial=${resumo.coberturaParcial} homologacaoPendente=${resumo.homologacaoPendente} semTeste=${resumo.semTeste} entradas=${resumo.entradas} telas=${resumo.telasInventario}`,
    },
  );
  for (const [lote, info] of Object.entries(resumo.porLote).sort()) {
    console.log(
      `[matriz 1.5] lote ${lote}: entradas=${info.entradas} cenarios=${info.cenarios} comTeste=${info.comTeste} comTesteParcial=${info.comTesteParcial} coberturaParcial=${info.coberturaParcial} homologacaoPendente=${info.homologacaoPendente} semTeste=${info.cenarios - info.comTeste}`,
    );
  }
  console.log(
    `[matriz 1.5] telas: ${Object.entries(resumo.porTela).map(([id, total]) => `${id}:${total}`).join(' ')}`,
  );
});
