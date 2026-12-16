// Verificador de lacunas da matriz de cobertura E2E (tarefa 1.5).
//
// Compara, a cada lote: (1) o inventário de telas de screens/ (A01-A22,
// B01-B08), (2) web/e2e/matriz/cobertura/ e (3) os cenários vigentes do
// OpenSpec e os testes Playwright REAIS — descobertos com
// `playwright test --list` (seleção normal, contrato de tempo e contrato
// OAuth com flag exclusiva só desta coleta), não por varredura de títulos
// decorados. Sem dependências instaladas ou com
// --sem-descoberta, a conferência de títulos cai para a varredura estática do
// texto dos specs (o relatório diz qual modo foi usado; nunca finge o outro).
//
// Uso (a partir de web/):
//   node e2e/matriz/verificar.mjs                  relatório; sai 1 se houver erro estrutural
//   node e2e/matriz/verificar.mjs --estrito        idem + sai 1 com qualquer lacuna SEM_TESTE/órfão/homologação pendente
//   node e2e/matriz/verificar.mjs --json relatorio.json
//   node e2e/matriz/verificar.mjs --auto-teste     demonstra lacunas e ingestão em cópias em memória
//   node e2e/matriz/verificar.mjs --sem-descoberta            (só varredura estática)
//   node e2e/matriz/verificar.mjs --resultados run.json       (JSON do reporter json de uma execução real)
//   node e2e/matriz/verificar.mjs --resultados run.json --selecao-parcial|--selecao-integral
//   node e2e/matriz/verificar.mjs --descobertos lista.json    (descoberta prévia [{arquivo,titulo}])
//   node e2e/matriz/verificar.mjs --matriz outro.json --raiz outro-diretorio
//
// Tipos de achado:
//   Erros (exit 1 sempre): TELA_SEM_MATRIZ, TELA_SEM_CENARIO, CENARIO_SEM_MATRIZ,
//   CENARIO_DUPLICADO_NA_MATRIZ, CENARIO_INEXISTENTE, CENARIO_EM_REQUISITO_ERRADO,
//   REQUISITO_INEXISTENTE, ROTA_VAZIA, ESTADOS_VAZIOS, EXPORTACAO_DIVERGE,
//   TELA_DESCONHECIDA, ID_DUPLICADO, CAMPO_VAZIO, TESTE_ARQUIVO_INEXISTENTE,
//   TESTE_CENARIO_FORA_DA_ENTRADA, REFERENCIA_NAO_DESCOBERTA (título renomeado
//   ou teste removido), REFERENCIA_NAO_LITERAL, TESTE_SKIP, TESTE_SKIP_ESTATICO
//   e COLETA_FALHOU (o `playwright test --list` falhou: a lista é inconclusiva,
//   então nenhum REFERENCIA_* é emitido — falha de coleta não se confunde com
//   título renomeado). Com --resultados, TESTE_FALHOU registra resultado
//   falho/timedOut/interrompido, instável (inclusive passed com instabilidade),
//   flaky, unexpected e status desconhecido explícito; TESTE_NAO_EXECUTADO só é emitido quando a
//   própria seleção do resultado é integral (suíte completa sem filtro) — em
//   seleção parcial/desconhecida a ausência de um teste não selecionado não
//   vira falha.
//   Lacunas planejadas (exit 1 só com --estrito): SEM_TESTE (cenário da spec
//   ainda sem caso no lote indicado), COBERTURA_PARCIAL (cenário com vínculo(s)
//   apenas parcial(is), todos com `observacao` — não é cobertura plena),
//   TESTE_ORFAO (teste descoberto sem referência na matriz, fora o próprio
//   verificador) e HOMOLOGACAO_PENDENTE (cenário de entrada `+homologacao`
//   ainda sem vínculo de homologação real: um caso local/contrato vinculado não
//   quita a pendência, 7.3/7.5). Resultados nunca apagam essas lacunas.
//   Totais são por CENÁRIO distinto (um cenário pode ter vários vínculos —
//   ex.: contrato local agora e homologação depois), nunca por número de
//   vínculos; `vinculos` no resumo guarda o total de vínculos à parte, e
//   `comTesteParcial` conta os cenários cujo vínculo traz `observacao`
//   (prova parcial, ex.: massa via API com a tela do lote ainda devida).
//   `coberturaParcial` conta os cenários SEM nenhum vínculo integral (todos os
//   vínculos têm observacao): esses reprovam no modo estrito.
//
// Esta biblioteca é importada também por e2e/matriz.spec.mts, que roda a
// mesma análise dentro do runner E2E real a cada execução da suíte. A spec
// é .mts (ESM de verdade) porque este módulo e gerar.mjs usam import.meta:
// num .ts o Playwright transpila para CommonJS e o import.meta vira
// SyntaxError na coleta; sem mudar a configuração global do Playwright.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { inventarioTelas, lerCenariosSpec, lerMatriz } from './gerar.mjs';

const aqui = dirname(fileURLToPath(import.meta.url)); // web/e2e/matriz
const raizPadrao = join(aqui, '..', '..', '..');
const caminhoEPrincipal = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const ARQUIVOS_VERIFICADOR = new Set(['e2e/matriz.spec.ts', 'e2e/matriz.spec.mts']);

const normalizarCaminho = (caminho) => caminho.split('\\').join('/').replace(/^\.\//, '');
const caminhoDoPlaywright = (caminho) => `e2e/${normalizarCaminho(caminho)}`;

const STATUS_APROVADO = new Set(['passed', 'pass', 'aprovado', 'aprovada', 'ok', 'expected']);
const STATUS_PULADO = new Set(['skipped', 'skip', 'pulado', 'pulada', 'bloqueado', 'bloqueada']);
const STATUS_FALHA = new Set([
  'failed', 'fail', 'timedout', 'timed-out', 'interrupted', 'error', 'errored', 'reprovado', 'reprovada',
  'flaky', 'unexpected',
]);

function classificarStatusResultado(status) {
  const s = String(status ?? '').trim().toLowerCase();
  if (!s) return null;
  if (STATUS_APROVADO.has(s)) return 'aprovado';
  if (STATUS_PULADO.has(s)) return 'pulado';
  if (STATUS_FALHA.has(s)) return 'falha';
  return 'desconhecido';
}

function valorInstavel(valor) {
  if (valor === true || valor === 1) return true;
  if (typeof valor === 'string') return /^(?:true|1|sim|yes)$/i.test(valor.trim());
  return false;
}

function resultadoInstavel(resultado) {
  if (!resultado || typeof resultado !== 'object') return false;
  return (
    valorInstavel(resultado.instavel) ||
    valorInstavel(resultado['instável']) ||
    valorInstavel(resultado.flaky)
  );
}

function itensDasSuitesPlaywright(suites) {
  const saida = [];
  const andar = (suite, arquivoHerdado = '') => {
    if (!suite || typeof suite !== 'object') return;
    const arquivoGuia = suite.file ?? arquivoHerdado;
    for (const spec of suite.specs ?? []) {
      const arquivo = caminhoDoPlaywright(spec.file ?? arquivoGuia ?? '');
      for (const teste of spec.tests ?? []) {
        const titulo = spec.title ?? teste.title ?? '';
        const statusTeste = String(teste.status ?? '').trim();
        const normalizado = statusTeste.toLowerCase();
        const instavelDoTeste = normalizado === 'flaky';
        const adicionar = (status) => {
          const registro = { arquivo, titulo, status };
          if (instavelDoTeste) registro.instavel = true;
          saida.push(registro);
        };
        // Todas as tentativas entram: a agregação na análise é quem decide
        // (skip/falha/instabilidade grudento entre navegadores/execuções),
        // não a última tentativa isolada. O status do teste também entra
        // quando é flaky/unexpected, mesmo que as tentativas não o repitam.
        const tentativas = Array.isArray(teste.results) ? teste.results : [];
        if (tentativas.length) {
          for (const tentativa of tentativas) adicionar(tentativa?.status ?? teste.status ?? '');
          if (normalizado === 'flaky' || normalizado === 'unexpected') adicionar(statusTeste);
        } else {
          adicionar(statusTeste);
        }
      }
    }
    for (const filha of suite.suites ?? []) andar(filha, arquivoGuia);
  };
  for (const suite of suites ?? []) andar(suite);
  return saida;
}

function normalizarResultados(resultados) {
  if (!resultados) return null;
  let itens = [];
  let selecao = null;
  let escopo = null;
  if (Array.isArray(resultados)) {
    itens = resultados;
  } else if (typeof resultados === 'object') {
    if (Array.isArray(resultados.itens)) itens = resultados.itens;
    else if (Array.isArray(resultados.testes)) itens = resultados.testes;
    else if (Array.isArray(resultados.casos)) itens = resultados.casos;
    else if (Array.isArray(resultados.suites)) itens = itensDasSuitesPlaywright(resultados.suites);
    if (typeof resultados.selecao === 'string') selecao = resultados.selecao;
    if (resultados.escopo === 'parcial' || resultados.escopo === 'integral') escopo = resultados.escopo;
    else if (typeof resultados.integral === 'boolean') escopo = resultados.integral ? 'integral' : 'parcial';
    else if (typeof resultados.parcial === 'boolean') escopo = resultados.parcial ? 'parcial' : 'integral';
  }
  if (!escopo) {
    const s = String(selecao ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (s && (/sem filtro/.test(s) || s === 'suite completa' || /^suite completa\b/.test(s))) escopo = 'integral';
    else if (s.trim()) escopo = 'parcial';
    else escopo = 'indefinido';
  }
  return { itens, selecao, escopo };
}

function selecaoEspecialDoVinculo(vinculo) {
  const selecao = String(vinculo?.selecao ?? '');
  return /SIENA_E2E_CONTRATO_|RelogioControlado|ProvedorPushLocal|ProvedorOAuthLocal/i.test(selecao);
}

// ---------------------------------------------------------------------------
// Núcleo puro: recebe as quatro fontes já lidas e devolve erros + lacunas.
// ---------------------------------------------------------------------------

export function analisarMatriz(entrada) {
  const {
    matriz,
    telasInventario,
    specs,
    testesDescobertos = null,
    textosDosTestes = null,
    arquivosDeTesteExistentes = null,
    resultados = null,
    falhasColeta = null,
    arquivosIgnoradosOrfaos = ARQUIVOS_VERIFICADOR,
  } = entrada;

  const erros = [];
  const lacunas = [];
  const erro = (tipo, detalhe) => erros.push({ tipo, detalhe });

  const inventarioPorId = new Map(telasInventario.map((t) => [t.id, t]));
  const idsDaMatriz = new Set();
  const cenariosPorTela = new Map();
  for (const id of inventarioPorId.keys()) cenariosPorTela.set(id, 0);

  for (const tela of matriz.telas ?? []) {
    if (idsDaMatriz.has(tela.id)) erro('ID_DUPLICADO', `tela ${tela.id} repetida na seção telas`);
    idsDaMatriz.add(tela.id);
    const inventariada = inventarioPorId.get(tela.id);
    if (!inventariada) {
      erro('TELA_SEM_MATRIZ', `tela ${tela.id} está na matriz mas não existe em screens/`);
      continue;
    }
    if (tela.exportacao !== inventariada.exportacao) {
      erro('EXPORTACAO_DIVERGE', `${tela.id}: matriz diz ${tela.exportacao || '(vazia)'}, screens/ tem ${inventariada.exportacao}`);
    }
    if (!tela.rota) erro('ROTA_VAZIA', `${tela.id}: rota vazia na matriz (tela nova em screens/? complete SCREEN_META em gerar.mjs)`);
    if (!tela.estadosSignificativos?.length) erro('ESTADOS_VAZIOS', `${tela.id}: nenhum estado significativo listado`);
  }
  for (const id of inventarioPorId.keys()) {
    if (!idsDaMatriz.has(id)) erro('TELA_SEM_MATRIZ', `tela ${id} existe em screens/ mas não tem entrada na seção telas da matriz`);
  }

  const specPorModulo = new Map(specs.map((s) => [s.modulo, s]));
  const referenciaVendida = new Map(); // "modulo/cenario" -> entradaId
  const todasAsReferencias = new Set();
  const idsDeEntrada = new Set();
  const vinculosDeTeste = [];

  for (const item of matriz.cenarios ?? []) {
    if (idsDeEntrada.has(item.id)) erro('ID_DUPLICADO', `entrada ${item.id} repetida`);
    idsDeEntrada.add(item.id);
    for (const campo of ['papel', 'categoria', 'lote', 'verificacao', 'spec']) {
      if (!item[campo]) erro('CAMPO_VAZIO', `${item.id}: campo ${campo} vazio`);
    }
    if (!item.cenariosSpec?.length) erro('CAMPO_VAZIO', `${item.id}: cenariosSpec vazio`);

    const spec = specPorModulo.get(item.moduloSpec);
    if (!spec) {
      erro('REQUISITO_INEXISTENTE', `${item.id}: moduloSpec ${item.moduloSpec} sem spec vigente`);
    } else {
      if (item.spec !== spec.caminhoRel) {
        erro('REQUISITO_INEXISTENTE', `${item.id}: spec ${item.spec} difere do caminho vigente ${spec.caminhoRel}`);
      }
      const requisito = spec.requisitos.find((r) => r.requisito === item.requisito);
      if (!requisito) {
        erro('REQUISITO_INEXISTENTE', `${item.id}: requisito "${item.requisito}" não existe em ${spec.caminhoRel}`);
      }
      for (const titulo of item.cenariosSpec ?? []) {
        const chave = `${item.moduloSpec}/${titulo}`;
        todasAsReferencias.add(chave);
        if (referenciaVendida.has(chave)) {
          erro('CENARIO_DUPLICADO_NA_MATRIZ', `"${titulo}" (${item.moduloSpec}) referenciado em ${referenciaVendida.get(chave)} e em ${item.id}`);
        }
        referenciaVendida.set(chave, item.id);
        const requisitoReal = spec.porTitulo.get(titulo);
        if (!requisitoReal) {
          erro('CENARIO_INEXISTENTE', `${item.id}: cenário "${titulo}" não existe em ${spec.caminhoRel}`);
        } else if (requisito && requisitoReal !== item.requisito) {
          erro('CENARIO_EM_REQUISITO_ERRADO', `${item.id}: cenário "${titulo}" pertence a "${requisitoReal}", não a "${item.requisito}"`);
        }
      }
    }

    for (const telaId of item.telas ?? []) {
      if (!inventarioPorId.has(telaId)) {
        erro('TELA_DESCONHECIDA', `${item.id}: tela ${telaId} não existe no inventário de screens/`);
      } else {
        cenariosPorTela.set(telaId, cenariosPorTela.get(telaId) + (item.cenariosSpec?.length ?? 0));
      }
    }

    const cenariosVinculados = new Set();
    for (const teste of item.testes ?? []) {
      if (!(item.cenariosSpec ?? []).includes(teste.cenario)) {
        erro('TESTE_CENARIO_FORA_DA_ENTRADA', `${item.id}: teste vinculado ao cenário "${teste.cenario}", que não está em cenariosSpec`);
      }
      cenariosVinculados.add(teste.cenario);
      vinculosDeTeste.push({ entradaId: item.id, lote: item.lote, ...teste });
    }
    for (const titulo of item.cenariosSpec ?? []) {
      if (!cenariosVinculados.has(titulo)) {
        lacunas.push({
          tipo: 'SEM_TESTE',
          entradaId: item.id,
          cenario: titulo,
          lote: item.lote,
          detalhe: `${item.id}: cenário "${titulo}" sem teste no lote ${item.lote} (${(item.telas ?? []).join(', ') || 'transversal'})`,
        });
        continue;
      }
      const vinculosDoCenario = (item.testes ?? []).filter((t) => t.cenario === titulo);
      if (vinculosDoCenario.length > 0 && vinculosDoCenario.every((t) => Boolean(t.observacao))) {
        lacunas.push({
          tipo: 'COBERTURA_PARCIAL',
          entradaId: item.id,
          cenario: titulo,
          lote: item.lote,
          detalhe: `${item.id}: cenário "${titulo}" coberto apenas por vínculo(s) parcial(is) no lote ${item.lote} (${(item.telas ?? []).join(', ') || 'transversal'})`,
        });
      }
    }
    // Homologação é pendência ortogonal ao vínculo local: cenário de entrada
    // `+homologacao` só sai dela com um vínculo marcado homologacao:true (a
    // evidência do provedor real, 7.3/7.5) — contrato aprovado não a quita.
    if (String(item.verificacao ?? '').includes('homologacao')) {
      for (const titulo of item.cenariosSpec ?? []) {
        const temHomologacao = (item.testes ?? []).some(
          (t) => t.cenario === titulo && t.homologacao === true,
        );
        if (!temHomologacao) {
          lacunas.push({
            tipo: 'HOMOLOGACAO_PENDENTE',
            entradaId: item.id,
            cenario: titulo,
            lote: item.lote,
            detalhe: `${item.id}: cenário "${titulo}" aguarda homologação real no lote ${item.lote} (verificacao=${item.verificacao})`,
          });
        }
      }
    }
  }

  for (const spec of specs) {
    for (const { requisito, cenarios } of spec.requisitos) {
      for (const titulo of cenarios) {
        if (!todasAsReferencias.has(`${spec.modulo}/${titulo}`)) {
          erro('CENARIO_SEM_MATRIZ', `"${titulo}" (${spec.modulo} / ${requisito}) é cenário vigente sem entrada na matriz`);
        }
      }
    }
  }
  for (const [id, total] of cenariosPorTela) {
    if (total === 0) erro('TELA_SEM_CENARIO', `tela ${id} do inventário não é referenciada por nenhum cenário da matriz`);
  }

  // Vínculos de teste: arquivo existe, título descoberto/literal, sem skip.
  const chaveDeTeste = (arquivo, titulo) => `${normalizarCaminho(arquivo)}|${titulo}`;
  const descobertosPorChave = new Map();
  if (testesDescobertos) {
    for (const t of testesDescobertos) {
      descobertosPorChave.set(chaveDeTeste(t.arquivo, t.titulo), t);
      if (t.tituloCompleto) descobertosPorChave.set(chaveDeTeste(t.arquivo, t.tituloCompleto), t);
    }
  }
  const resultadosNorm = normalizarResultados(resultados);
  const resultadosPorChave = new Map();
  if (resultadosNorm) {
    for (const r of resultadosNorm.itens) {
      const arquivo = r?.arquivo ?? r?.file;
      const titulo = r?.titulo ?? r?.title;
      if (arquivo === undefined || titulo === undefined) continue;
      const chave = chaveDeTeste(normalizarCaminho(String(arquivo)), String(titulo));
      const classe = classificarStatusResultado(r?.status ?? r?.resultado);
      const instavel = resultadoInstavel(r);
      if (!classe && !instavel) continue;
      const statusBruto = String(r?.status ?? r?.resultado ?? '').trim();
      // Conjunto de classes por teste: skip, falha, instabilidade e status
      // desconhecido são grudentos (um `passed`/`skipped`/`failed` de outro
      // navegador/execução não apaga o pior lado), e os lados coexistem.
      const registro = resultadosPorChave.get(chave) ?? { classes: new Set(), statusos: new Set() };
      if (classe) registro.classes.add(classe);
      if (instavel) registro.classes.add('instavel');
      if (statusBruto) registro.statusos.add(statusBruto);
      resultadosPorChave.set(chave, registro);
    }
  }
  const errosDeResultadoEmitidos = new Set();
  const erroDeResultado = (tipo, chave, detalhe) => {
    const id = `${tipo}|${chave}`;
    if (errosDeResultadoEmitidos.has(id)) return;
    errosDeResultadoEmitidos.add(id);
    erro(tipo, detalhe);
  };

  // Falha de coleta torna a lista inconclusiva: vira UM erro próprio
  // (COLETA_FALHOU, com seleção, código e diagnóstico) e suprime os
  // REFERENCIA_* por vínculo e os TESTE_ORFAO — senão uma lista vazia por
  // erro de sintaxe apareceria como dezenas de títulos "renomeados".
  const coletaFalhou = Boolean(falhasColeta?.length);
  if (coletaFalhou) {
    for (const falha of falhasColeta) {
      erro(
        'COLETA_FALHOU',
        `playwright test --list falhou na seleção ${falha.selecao} (código ${falha.codigo}): ${falha.diagnostico}`,
      );
    }
  }

  for (const vinculo of vinculosDeTeste) {
    const onde = `${vinculo.entradaId} "${vinculo.cenario}"`;
    if (arquivosDeTesteExistentes && !arquivosDeTesteExistentes.has(normalizarCaminho(vinculo.arquivo))) {
      erro('TESTE_ARQUIVO_INEXISTENTE', `${onde}: arquivo ${vinculo.arquivo} não existe em web/e2e`);
    }
    if (!coletaFalhou && testesDescobertos && !descobertosPorChave.has(chaveDeTeste(vinculo.arquivo, vinculo.titulo))) {
      erro('REFERENCIA_NAO_DESCOBERTA', `${onde}: teste "${vinculo.titulo}" (${vinculo.arquivo}) não foi descoberto pelo Playwright — renomeado ou removido sem atualizar a matriz`);
    } else if (!coletaFalhou && !testesDescobertos && textosDosTestes) {
      const texto = textosDosTestes.get(normalizarCaminho(vinculo.arquivo));
      if (texto !== undefined && !texto.includes(vinculo.titulo)) {
        erro('REFERENCIA_NAO_LITERAL', `${onde}: título "${vinculo.titulo}" não aparece literal em ${vinculo.arquivo} (varredura estática)`);
      }
    }
    const chave = chaveDeTeste(vinculo.arquivo, vinculo.titulo);
    const resultadoDoTeste = resultadosPorChave.get(chave);
    const statusos = resultadoDoTeste?.classes;
    const statusosBrutos = [...(resultadoDoTeste?.statusos ?? [])];
    if (statusos?.has('pulado')) {
      erroDeResultado('TESTE_SKIP', chave, `${onde}: teste "${vinculo.titulo}" foi PULADO na execução (status skipped)`);
    }
    const motivosDeFalha = [];
    if (statusos?.has('falha')) {
      const statusosDeFalha = statusosBrutos.filter((s) => STATUS_FALHA.has(s.toLowerCase()));
      motivosDeFalha.push(statusosDeFalha.length ? `status de falha (${statusosDeFalha.join(', ')})` : 'status de falha');
    }
    if (statusos?.has('instavel')) {
      const statusosAprovados = statusosBrutos.filter((s) => STATUS_APROVADO.has(s.toLowerCase()));
      motivosDeFalha.push(
        statusosAprovados.length
          ? `resultado instável (status ${statusosAprovados.join(', ')} com instabilidade marcada)`
          : 'resultado instável (instabilidade marcada sem retry aprovado)',
      );
    }
    if (statusos?.has('desconhecido')) {
      const desconhecidos = statusosBrutos.filter((s) => {
        const normalizado = s.toLowerCase();
        return !STATUS_APROVADO.has(normalizado) && !STATUS_PULADO.has(normalizado) && !STATUS_FALHA.has(normalizado);
      });
      motivosDeFalha.push(`status desconhecido (${desconhecidos.map((s) => `"${s}"`).join(', ') || 'sem classificação'})`);
    }
    if (motivosDeFalha.length) {
      erroDeResultado('TESTE_FALHOU', chave, `${onde}: teste "${vinculo.titulo}" FALHOU na execução (${motivosDeFalha.join('; ')})`);
    }
    if (resultadosNorm && resultadosNorm.escopo === 'integral' && !statusos?.size && !selecaoEspecialDoVinculo(vinculo)) {
      erroDeResultado(
        'TESTE_NAO_EXECUTADO',
        chave,
        `${onde}: teste "${vinculo.titulo}" (${vinculo.arquivo}) ausente do resultado integral (seleção completa sem filtro)`,
      );
    }
    const texto = textosDosTestes?.get(normalizarCaminho(vinculo.arquivo));
    if (texto && /\.(skip|fixme)\s*\(/.test(texto)) {
      erro('TESTE_SKIP_ESTATICO', `${onde}: ${vinculo.arquivo} contém .skip/.fixme — o vínculo não vale enquanto o arquivo tiver caso pulado`);
    }
  }

  if (!coletaFalhou && testesDescobertos) {
    const referenciados = new Set(vinculosDeTeste.map((v) => chaveDeTeste(v.arquivo, v.titulo)));
    for (const t of testesDescobertos) {
      const caminhoNormal = normalizarCaminho(t.arquivo);
      if (arquivosIgnoradosOrfaos.has(caminhoNormal)) continue;
      if (!referenciados.has(chaveDeTeste(t.arquivo, t.titulo))) {
        lacunas.push({
          tipo: 'TESTE_ORFAO',
          detalhe: `teste descoberto sem referência na matriz: "${t.titulo}" (${caminhoNormal})`,
        });
      }
    }
  }

  const porLote = {};
  const porTela = {};
  for (const [id, total] of cenariosPorTela) porTela[id] = total;
  let totalCenarios = 0;
  let comTesteTotal = 0;
  let comTesteParcialTotal = 0;
  let coberturaParcialTotal = 0;
  let homologacaoPendenteTotal = 0;
  let vinculosTotal = 0;
  for (const item of matriz.cenarios ?? []) {
    totalCenarios += item.cenariosSpec?.length ?? 0;
    const lote = porLote[item.lote] ?? (porLote[item.lote] = { entradas: 0, cenarios: 0, comTeste: 0, comTesteParcial: 0, coberturaParcial: 0, homologacaoPendente: 0, vinculos: 0 });
    lote.entradas += 1;
    lote.cenarios += item.cenariosSpec?.length ?? 0;
    // Totais por cenário DISTINTO: vários vínculos para o mesmo cenário
    // (contrato local + homologação futura) contam uma vez só em comTeste.
    const validos = new Set(item.cenariosSpec ?? []);
    const cobertos = new Set(
      (item.testes ?? []).filter((t) => validos.has(t.cenario)).map((t) => t.cenario),
    );
    const parciais = new Set(
      (item.testes ?? []).filter((t) => validos.has(t.cenario) && t.observacao).map((t) => t.cenario),
    );
    const somenteParciais = new Set(
      (item.cenariosSpec ?? []).filter((titulo) => {
        const vinculosDoCenario = (item.testes ?? []).filter((t) => t.cenario === titulo);
        return vinculosDoCenario.length > 0 && vinculosDoCenario.every((t) => Boolean(t.observacao));
      }),
    );
    const pendentesHomologacao = String(item.verificacao ?? '').includes('homologacao')
      ? (item.cenariosSpec ?? []).filter(
          (titulo) => !(item.testes ?? []).some((t) => t.cenario === titulo && t.homologacao === true),
        ).length
      : 0;
    lote.comTeste += cobertos.size;
    lote.comTesteParcial += parciais.size;
    lote.coberturaParcial += somenteParciais.size;
    lote.homologacaoPendente += pendentesHomologacao;
    lote.vinculos += item.testes?.length ?? 0;
    comTesteTotal += cobertos.size;
    comTesteParcialTotal += parciais.size;
    coberturaParcialTotal += somenteParciais.size;
    homologacaoPendenteTotal += pendentesHomologacao;
    vinculosTotal += item.testes?.length ?? 0;
  }
  const semTeste = lacunas.filter((l) => l.tipo === 'SEM_TESTE').length;
  const modoDescoberta = coletaFalhou
    ? 'falha-coleta'
    : testesDescobertos
      ? 'testes descobertos informados'
      : textosDosTestes
        ? 'estática (títulos literais, sem descoberta real)'
        : 'nenhuma';
  const descobertaReal = Boolean(testesDescobertos) && !coletaFalhou;

  const resultadosResumo = resultadosNorm
    ? { escopo: resultadosNorm.escopo, selecao: resultadosNorm.selecao, itens: resultadosNorm.itens.length }
    : null;

  return {
    erros,
    lacunas,
    modoDescoberta,
    descobertaReal,
    resumo: {
      telasInventario: telasInventario.length,
      telasNaMatriz: matriz.telas?.length ?? 0,
      entradas: matriz.cenarios?.length ?? 0,
      cenariosSpec: totalCenarios,
      comTeste: comTesteTotal,
      comTesteParcial: comTesteParcialTotal,
      coberturaParcial: coberturaParcialTotal,
      homologacaoPendente: homologacaoPendenteTotal,
      vinculos: vinculosTotal,
      semTeste,
      orfaos: lacunas.filter((l) => l.tipo === 'TESTE_ORFAO').length,
      erros: erros.length,
      resultados: resultadosResumo,
      porLote,
      porTela,
    },
  };
}

// ---------------------------------------------------------------------------
// Leituras de disco (CLI e spec do runner compartilham via montarEntrada)
// ---------------------------------------------------------------------------

function listarSpecs(raiz) {
  const lista = [];
  const dirSpecs = join(raiz, 'openspec', 'specs');
  if (existsSync(dirSpecs)) {
    for (const modulo of readdirSync(dirSpecs).sort()) {
      const caminho = join(dirSpecs, modulo, 'spec.md');
      if (existsSync(caminho) && statSync(caminho).isFile()) lista.push({ modulo, caminho });
    }
  }
  const caminhoChange = join(raiz, 'openspec', 'changes', 'cobertura-e2e-integral', 'specs', 'verificacao-ponta-a-ponta', 'spec.md');
  if (existsSync(caminhoChange)) lista.push({ modulo: 'verificacao-ponta-a-ponta', caminho: caminhoChange });
  return lista.map(({ modulo, caminho }) => ({
    modulo,
    caminhoRel: normalizarCaminho(relative(raiz, caminho)),
    ...lerCenariosSpec(caminho),
  }));
}

function listarArquivosDeTeste(webDir) {
  const encontrados = new Set();
  const andar = (dir) => {
    if (!existsSync(dir)) return;
    for (const nome of readdirSync(dir)) {
      const caminho = join(dir, nome);
      if (statSync(caminho).isDirectory()) andar(caminho);
      else if (nome.endsWith('.spec.ts') || nome.endsWith('.spec.mts')) encontrados.add(normalizarCaminho(relative(webDir, caminho)));
    }
  };
  andar(join(webDir, 'e2e'));
  return encontrados;
}

export function montarEntrada({ raiz, matriz, testesDescobertos = null, resultados = null, falhasColeta = null }) {
  const webDir = join(raiz, 'web');
  const arquivosDeTesteExistentes = listarArquivosDeTeste(webDir);
  const textosDosTestes = new Map();
  for (const item of matriz.cenarios ?? []) {
    for (const teste of item.testes ?? []) {
      const chave = normalizarCaminho(teste.arquivo);
      if (!textosDosTestes.has(chave)) {
        const caminho = join(webDir, chave);
        textosDosTestes.set(chave, existsSync(caminho) ? readFileSync(caminho, 'utf8') : undefined);
      }
    }
  }
  return {
    matriz,
    telasInventario: inventarioTelas(raiz),
    specs: listarSpecs(raiz),
    testesDescobertos,
    textosDosTestes,
    arquivosDeTesteExistentes,
    resultados,
    falhasColeta,
  };
}

// ---------------------------------------------------------------------------
// Descoberta real: `playwright test --list` (texto): seleção normal +
// contrato de tempo + contrato OAuth + contrato push (flags exclusivas da coleta)
// ---------------------------------------------------------------------------

export function analisarListagem(texto) {
  const testes = [];
  for (const linhaBruta of texto.split(/\r?\n/)) {
    if (!linhaBruta.includes(' › ')) continue;
    const linha = linhaBruta.trim().replace(/^\[[^\]]+\]\s*›\s*/, '');
    const segmentos = linha.split(' › ');
    if (segmentos.length < 2) continue;
    const arquivo = segmentos[0].replace(/:\d+:\d+$/, '').trim();
    if (!arquivo.endsWith('.spec.ts') && !arquivo.endsWith('.spec.mts')) continue;
    const titulo = segmentos[segmentos.length - 1].trim();
    testes.push({ arquivo: caminhoDoPlaywright(arquivo), titulo, tituloCompleto: segmentos.slice(1).join(' › ').trim() });
  }
  return testes;
}

function descobrirTestes(webDir) {
  const cli = join(webDir, 'node_modules', 'playwright', 'cli.js');
  if (!existsSync(cli)) return null;
  const base = process.env.SIENA_E2E_BASE_URL || 'http://127.0.0.1:3000';
  // Falha de coleta NÃO vira lista vazia: cada seleção que falha registra
  // {selecao, codigo, diagnostico} e vira erro COLETA_FALHOU na análise —
  // distinto de título renomeado, que só uma coleta bem-sucedida pode afirmar.
  const falhas = [];
  const diagnosticoDe = (texto) =>
    texto
      .split(/\r?\n/)
      .map((linha) => linha.trim())
      .filter(Boolean)
      .slice(-8)
      .join(' | ')
      .slice(0, 600) || '(sem saída)';
  const rodar = (selecao, { tempo = false, oauth = false, push = false } = {}) => {
    // Flags explícitas nas quatro seleções: nenhuma herda estado do ambiente,
    // inclusive um SIENA_E2E_CONTRATO_PUSH=1 vindo do processo pai.
    // A seleção normal revela somente o caso de configuração ausente real de
    // push.spec.ts (API sem VAPID); os casos de receptor só aparecem na
    // coleta exclusiva de push. OAuth só aparece na coleta exclusiva dele.
    const env = {
      ...process.env,
      SIENA_E2E_BASE_URL: base,
      SIENA_E2E_CONTRATO_TEMPO: tempo ? '1' : '0',
      SIENA_E2E_CONTRATO_OAUTH: oauth ? '1' : '0',
      SIENA_E2E_CONTRATO_PUSH: push ? '1' : '0',
    };
    const r = spawnSync(process.execPath, [cli, 'test', '--list'], { cwd: webDir, env, encoding: 'utf8', timeout: 180_000 });
    if (r.error) {
      falhas.push({
        selecao,
        codigo: r.error.code ?? 'erro de spawn',
        diagnostico: diagnosticoDe(`${r.error.message} ${r.stdout ?? ''} ${r.stderr ?? ''}`),
      });
      return [];
    }
    if (r.status !== 0) {
      falhas.push({ selecao, codigo: r.status, diagnostico: diagnosticoDe(`${r.stdout ?? ''}\n${r.stderr ?? ''}`) });
      return [];
    }
    return analisarListagem(`${r.stdout ?? ''}\n${r.stderr ?? ''}`);
  };
  const vistos = new Map();
  const selecoes = [
    rodar('normal'),
    rodar('contrato-tempo', { tempo: true }),
    rodar('contrato-oauth', { oauth: true }),
    rodar('contrato-push', { push: true }),
  ];
  for (const t of selecoes.flat()) {
    vistos.set(`${t.arquivo}|${t.tituloCompleto}`, t);
  }
  return { testes: [...vistos.values()], falhas };
}

// ---------------------------------------------------------------------------
// Resultados de execução (reporter json do Playwright ou lista simplificada)
// ---------------------------------------------------------------------------

function lerResultadosDeDados(dados) {
  const saida = [];
  const simplificado = (item) => {
    if (!item || typeof item !== 'object') return;
    const arquivo = item.arquivo ?? item.file;
    const titulo = item.titulo ?? item.title;
    if (arquivo === undefined || titulo === undefined) return;
    const registro = {
      arquivo: normalizarCaminho(String(arquivo)),
      titulo: String(titulo),
      status: String(item.status ?? item.resultado ?? ''),
    };
    // relatorio-playwright/relatorio-execucao trazem a instabilidade à
    // parte: retry aprovado (status passed) com instavel=true não é aprovação.
    if (resultadoInstavel(item)) registro.instavel = true;
    saida.push(registro);
  };
  let selecao = null;
  let escopo = null;
  if (dados && typeof dados === 'object' && !Array.isArray(dados)) {
    if (typeof dados.selecao === 'string') selecao = dados.selecao;
    if (dados.escopo === 'parcial' || dados.escopo === 'integral') escopo = dados.escopo;
    else if (typeof dados.integral === 'boolean') escopo = dados.integral ? 'integral' : 'parcial';
    else if (typeof dados.parcial === 'boolean') escopo = dados.parcial ? 'parcial' : 'integral';
  }
  if (Array.isArray(dados)) {
    for (const item of dados) simplificado(item);
  } else if (Array.isArray(dados?.itens)) {
    for (const item of dados.itens) simplificado(item);
  } else if (Array.isArray(dados?.testes)) {
    for (const item of dados.testes) simplificado(item);
  } else if (Array.isArray(dados?.casos)) {
    for (const item of dados.casos) simplificado(item);
  } else {
    saida.push(...itensDasSuitesPlaywright(dados?.suites ?? []));
  }
  return { itens: saida, selecao, escopo };
}

function lerResultados(caminho) {
  return lerResultadosDeDados(JSON.parse(readFileSync(caminho, 'utf8')));
}

// ---------------------------------------------------------------------------
// Auto-teste: as quatro lacunas clássicas (cenário ausente, título renomeado,
// skip, tela nova), mais skip/falha grudento, resultados aprovados/falhos/
// ausentes em seleção parcial x integral, cobertura só parcial, vínculos
// repetidos, falha de coleta, ingestão de instável/flaky/unexpected/status
// desconhecido e varredura estática sem fingir descoberta real.
// ---------------------------------------------------------------------------

function autoTeste(entradaBase) {
  const casos = [];
  const conferir = (nome, encontrada, detalheEsperado, extraOk = true) => {
    const passou = Boolean(extraOk && encontrada && encontrada.detalhe.includes(detalheEsperado));
    casos.push(passou);
    console.log(`AUTO-TESTE ${passou ? 'PASS' : 'FAIL'} ${nome}${encontrada ? `: ${encontrada.detalhe}` : ' (lacuna não apareceu)'}`);
  };
  const conferirCondicao = (nome, condicao, detalhe = '') => {
    const passou = Boolean(condicao);
    casos.push(passou);
    console.log(`AUTO-TESTE ${passou ? 'PASS' : 'FAIL'} ${nome}${detalhe ? `: ${detalhe}` : ''}`);
  };

  // A base dos casos abaixo é sempre uma coleta bem-sucedida (falhasColeta
  // nula): a falha de coleta tem caso próprio, com o erro específico.
  entradaBase = { ...entradaBase, falhasColeta: null };

  const semUmCenario = structuredClone(entradaBase.matriz);
  const tituloRemovido = semUmCenario.cenarios[0].cenariosSpec[0];
  semUmCenario.cenarios[0].cenariosSpec = semUmCenario.cenarios[0].cenariosSpec.slice(1);
  const r1 = analisarMatriz({ ...entradaBase, matriz: semUmCenario });
  conferir('cenário ausente da matriz', [...r1.erros].find((e) => e.tipo === 'CENARIO_SEM_MATRIZ'), tituloRemovido);

  const renomeado = structuredClone(entradaBase.matriz);
  const vinculo = renomeado.cenarios.flatMap((c) => c.testes).find((t) => t.arquivo === 'e2e/smoke.spec.ts');
  vinculo.titulo = `${vinculo.titulo} (renomeado)`;
  const r2 = analisarMatriz({ ...entradaBase, matriz: renomeado });
  conferir(
    'referência a título renomeado',
    [...r2.erros].find((e) => e.tipo === 'REFERENCIA_NAO_DESCOBERTA' || e.tipo === 'REFERENCIA_NAO_LITERAL'),
    vinculo.titulo,
  );
  const rEstatico = analisarMatriz({ ...entradaBase, matriz: renomeado, testesDescobertos: null });
  conferir(
    'título renomeado na varredura estática (sem descoberta real)',
    [...rEstatico.erros].find((e) => e.tipo === 'REFERENCIA_NAO_LITERAL'),
    vinculo.titulo,
    rEstatico.modoDescoberta.startsWith('estática') && rEstatico.descobertaReal === false,
  );

  const r3 = analisarMatriz({
    ...entradaBase,
    telasInventario: [...entradaBase.telasInventario, { id: 'A99', exportacao: 'screens/a99-teste/Teste.html' }],
  });
  conferir('nova tela sem entrada', [...r3.erros].find((e) => e.tipo === 'TELA_SEM_MATRIZ'), 'A99');

  const r4 = analisarMatriz({
    ...entradaBase,
    resultados: [{ arquivo: 'e2e/smoke.spec.ts', titulo: 'login sintético chega ao painel admin pela mesma origem', status: 'skipped' }],
  });
  conferir('skip na execução', [...r4.erros].find((e) => e.tipo === 'TESTE_SKIP'), 'login sintético');

  const textosComSkip = new Map(entradaBase.textosDosTestes);
  const chaveSmoke = 'e2e/smoke.spec.ts';
  textosComSkip.set(chaveSmoke, `${textosComSkip.get(chaveSmoke) ?? ''}\ntest.skip('demonstracao', () => {});\n`);
  const r5 = analisarMatriz({ ...entradaBase, textosDosTestes: textosComSkip });
  conferir('skip estático no arquivo', [...r5.erros].find((e) => e.tipo === 'TESTE_SKIP_ESTATICO'), 'smoke.spec.ts');

  // Outro navegador/execução aprovando NÃO apaga o skip: passed→skipped→passed
  // para o mesmo teste ainda tem de aparecer como TESTE_SKIP.
  const smoke = { arquivo: 'e2e/smoke.spec.ts', titulo: 'login sintético chega ao painel admin pela mesma origem' };
  const base = analisarMatriz({ ...entradaBase });
  const rAprovado = analisarMatriz({ ...entradaBase, resultados: [{ ...smoke, status: 'passed' }] });
  conferirCondicao(
    'resultado aprovado sem erro e preservando lacunas',
    rAprovado.erros.length === base.erros.length &&
      !rAprovado.erros.some((e) => ['TESTE_FALHOU', 'TESTE_SKIP', 'TESTE_NAO_EXECUTADO'].includes(e.tipo)) &&
      rAprovado.resumo.semTeste === base.resumo.semTeste &&
      rAprovado.resumo.coberturaParcial === base.resumo.coberturaParcial &&
      rAprovado.resumo.homologacaoPendente === base.resumo.homologacaoPendente,
    `erros=${rAprovado.erros.length} semTeste=${rAprovado.resumo.semTeste} coberturaParcial=${rAprovado.resumo.coberturaParcial}`,
  );
  const rFalha = analisarMatriz({ ...entradaBase, resultados: [{ ...smoke, status: 'failed' }] });
  conferir('resultado falho', [...rFalha.erros].find((e) => e.tipo === 'TESTE_FALHOU'), 'login sintético');

  const rPassouInstavel = analisarMatriz({
    ...entradaBase,
    resultados: [{ ...smoke, status: 'passed', instavel: true }],
  });
  conferir(
    'passed instável reprova a verificação',
    [...rPassouInstavel.erros].find((e) => e.tipo === 'TESTE_FALHOU' && e.detalhe.includes('instável')),
    'login sintético',
  );

  const rFlaky = analisarMatriz({ ...entradaBase, resultados: [{ ...smoke, status: 'flaky' }] });
  conferir('status flaky reprova', [...rFlaky.erros].find((e) => e.tipo === 'TESTE_FALHOU'), 'login sintético');

  const rUnexpected = analisarMatriz({ ...entradaBase, resultados: [{ ...smoke, status: 'unexpected' }] });
  conferir('status unexpected reprova', [...rUnexpected.erros].find((e) => e.tipo === 'TESTE_FALHOU'), 'login sintético');

  const rDesconhecido = analisarMatriz({
    ...entradaBase,
    resultados: {
      selecao: 'seleção parcial sintética e2e/smoke.spec.ts',
      testes: [{ ...smoke, status: 'status-inesperado' }],
    },
  });
  conferir(
    'status desconhecido explícito reprova preservando seleção parcial',
    [...rDesconhecido.erros].find((e) => e.tipo === 'TESTE_FALHOU' && e.detalhe.includes('desconhecido')),
    'login sintético',
    rDesconhecido.resumo.resultados?.escopo === 'parcial' &&
      !rDesconhecido.erros.some((e) => e.tipo === 'TESTE_NAO_EXECUTADO'),
  );

  const relatorioReduzido = lerResultadosDeDados({
    selecao: 'e2e/smoke.spec.ts',
    testes: [{ ...smoke, status: 'passed', instavel: true }],
  });
  const rRelatorioReduzido = analisarMatriz({ ...entradaBase, resultados: relatorioReduzido });
  conferir(
    'ingestão de relatorio-playwright preserva instável em passed',
    [...rRelatorioReduzido.erros].find((e) => e.tipo === 'TESTE_FALHOU' && e.detalhe.includes('instável')),
    'login sintético',
  );

  const reporterBruto = lerResultadosDeDados({
    suites: [
      {
        specs: [
          {
            file: 'smoke.spec.ts',
            title: smoke.titulo,
            tests: [
              {
                status: 'flaky',
                results: [{ status: 'failed' }, { status: 'passed' }],
              },
            ],
          },
        ],
      },
    ],
  });
  const rReporterBruto = analisarMatriz({ ...entradaBase, resultados: reporterBruto });
  conferir(
    'ingestão do reporter Playwright reprova flaky com retry aprovado',
    [...rReporterBruto.erros].find((e) => e.tipo === 'TESTE_FALHOU'),
    'login sintético',
  );

  // Seleção parcial: ausência de um teste não selecionado não é falha; as
  // lacunas planejadas continuam exatamente as mesmas e o escopo fica dito.
  const rAusenteParcial = analisarMatriz({
    ...entradaBase,
    resultados: {
      selecao: '-RelogioControlado --grep "relógio controlado" e2e/identidade.spec.ts e2e/treinos.spec.ts',
      testes: [],
    },
  });
  conferirCondicao(
    'ausência em seleção parcial não vira TESTE_NAO_EXECUTADO e preserva lacunas',
    !rAusenteParcial.erros.some((e) => e.tipo === 'TESTE_NAO_EXECUTADO') &&
      rAusenteParcial.resumo.resultados?.escopo === 'parcial' &&
      rAusenteParcial.resumo.semTeste === base.resumo.semTeste &&
      rAusenteParcial.resumo.coberturaParcial === base.resumo.coberturaParcial &&
      rAusenteParcial.resumo.homologacaoPendente === base.resumo.homologacaoPendente,
    `escopo=${rAusenteParcial.resumo.resultados?.escopo} lacunas=${rAusenteParcial.lacunas.length}`,
  );

  // Resultado integral: o vínculo ausente da suíte completa vira erro próprio.
  const rAusenteIntegral = analisarMatriz({
    ...entradaBase,
    resultados: { selecao: 'suíte completa (sem filtro)', testes: [] },
  });
  conferir(
    'resultado integral sem teste vinculado',
    [...rAusenteIntegral.erros].find((e) => e.tipo === 'TESTE_NAO_EXECUTADO' && e.detalhe.includes('login sintético')),
    'login sintético',
  );

  // Cobertura apenas parcial (todos os vínculos com observacao) é lacuna
  // própria e entra no estrito; um parcial + um integral não é só parcial.
  const parcial = structuredClone(entradaBase.matriz);
  const entradaAlvo = parcial.cenarios.find((c) => (c.testes ?? []).some((t) => (c.cenariosSpec ?? []).includes(t.cenario)));
  const cenarioAlvo = entradaAlvo.cenariosSpec.find((titulo) => entradaAlvo.testes.some((t) => t.cenario === titulo));
  for (const teste of entradaAlvo.testes.filter((t) => t.cenario === cenarioAlvo)) teste.observacao = 'parcial sintético';
  const rParcial = analisarMatriz({ ...entradaBase, matriz: parcial });
  conferir(
    'cobertura apenas parcial vira lacuna',
    [...rParcial.lacunas].find((l) => l.tipo === 'COBERTURA_PARCIAL' && l.entradaId === entradaAlvo.id && l.cenario === cenarioAlvo),
    cenarioAlvo,
  );
  conferirCondicao(
    'contagem de cobertura parcial coincide com as lacunas',
    base.resumo.coberturaParcial === base.lacunas.filter((l) => l.tipo === 'COBERTURA_PARCIAL').length,
    `resumo=${base.resumo.coberturaParcial}`,
  );
  const misto = structuredClone(entradaBase.matriz);
  const alvoMisto = misto.cenarios.find((c) => c.cenariosSpec?.some((titulo) => c.testes?.some((t) => t.cenario === titulo && !t.observacao)));
  const cenarioMisto = alvoMisto.cenariosSpec.find((titulo) => alvoMisto.testes.some((t) => t.cenario === titulo && !t.observacao));
  const vinculoIntegral = alvoMisto.testes.find((t) => t.cenario === cenarioMisto && !t.observacao);
  alvoMisto.testes.push({ ...vinculoIntegral, observacao: 'parcial misto' });
  const rMisto = analisarMatriz({ ...entradaBase, matriz: misto });
  conferirCondicao(
    'vínculo parcial + integral (e vínculo repetido) não é cobertura só parcial',
    !rMisto.lacunas.some((l) => l.tipo === 'COBERTURA_PARCIAL' && l.entradaId === alvoMisto.id && l.cenario === cenarioMisto) &&
      rMisto.resumo.vinculos === base.resumo.vinculos + 1,
    `vinculos=${rMisto.resumo.vinculos}`,
  );

  const rSkipGrudento = analisarMatriz({
    ...entradaBase,
    resultados: [
      { ...smoke, status: 'passed' },
      { ...smoke, status: 'skipped' },
      { ...smoke, status: 'passed' },
    ],
  });
  conferir('skip não sobrescrito por aprovado', [...rSkipGrudento.erros].find((e) => e.tipo === 'TESTE_SKIP'), 'login sintético');

  // Falha de coleta: UM COLETA_FALHOU com seleção/código/diagnóstico e nenhum
  // REFERENCIA_* espúrio — a lista vazia não pode fingir 26 títulos renomeados.
  const rColeta = analisarMatriz({
    ...entradaBase,
    testesDescobertos: [],
    falhasColeta: [{
      selecao: 'normal',
      codigo: 1,
      diagnostico: 'SyntaxError: Cannot use import.meta outside a module (e2e/matriz.spec.mts)',
    }],
  });
  conferir(
    'falha de coleta do Playwright',
    [...rColeta.erros].find((e) => e.tipo === 'COLETA_FALHOU'),
    'SyntaxError',
    !rColeta.erros.some((e) => e.tipo === 'REFERENCIA_NAO_DESCOBERTA' || e.tipo === 'REFERENCIA_NAO_LITERAL'),
  );

  const ok = casos.every(Boolean);
  console.log(`AUTO-TESTE ${ok ? 'PASS' : 'FAIL'}: ${casos.filter(Boolean).length}/${casos.length} demonstrações`);
  return ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function imprimirRelatorio(resultado, modo) {
  const { resumo, erros, lacunas } = resultado;
  console.log('[matriz] inventário x matriz x specs x testes');
  console.log(`[matriz] modo de descoberta de testes: ${modo}`);
  if (resumo.resultados) {
    console.log(`[matriz] resultados: seleção=${resumo.resultados.escopo} itens=${resumo.resultados.itens}${resumo.resultados.selecao ? ` (${resumo.resultados.selecao})` : ''}`);
  }
  console.log(
    `[matriz] telas=${resumo.telasInventario} entradas=${resumo.entradas} cenariosSpec=${resumo.cenariosSpec} comTeste=${resumo.comTeste} comTesteParcial=${resumo.comTesteParcial} coberturaParcial=${resumo.coberturaParcial} homologacaoPendente=${resumo.homologacaoPendente} vinculos=${resumo.vinculos} semTeste=${resumo.semTeste} orfaos=${resumo.orfaos} erros=${resumo.erros}`,
  );
  const telasResumo = resumo.telasInventario
    ? Object.entries(resumo.porTela).map(([id, total]) => `${id}:${total}`).join(' ')
    : '(inventário vazio)';
  console.log(`[matriz] cenários por tela: ${telasResumo}`);
  for (const [lote, info] of Object.entries(resumo.porLote).sort()) {
    console.log(`[matriz] lote ${lote}: entradas=${info.entradas} cenarios=${info.cenarios} comTeste=${info.comTeste} comTesteParcial=${info.comTesteParcial} coberturaParcial=${info.coberturaParcial} homologacaoPendente=${info.homologacaoPendente} vinculos=${info.vinculos} semTeste=${info.cenarios - info.comTeste}`);
  }
  if (erros.length) {
    console.log('[matriz] ERROS ESTRUTURAIS:');
    for (const e of erros) console.log(`  ERRO ${e.tipo} ${e.detalhe}`);
  }
  const semTeste = lacunas.filter((l) => l.tipo === 'SEM_TESTE');
  if (semTeste.length) {
    console.log('[matriz] LACUNAS SEM_TESTE (por lote):');
    let loteAtual = null;
    for (const l of semTeste.sort((a, b) => `${a.lote}/${a.entradaId}/${a.cenario}`.localeCompare(`${b.lote}/${b.entradaId}/${b.cenario}`))) {
      if (l.lote !== loteAtual) { loteAtual = l.lote; console.log(`  lote ${l.lote}:`); }
      console.log(`    SEM_TESTE ${l.detalhe}`);
    }
  }
  const parciais = lacunas.filter((l) => l.tipo === 'COBERTURA_PARCIAL');
  if (parciais.length) {
    console.log('[matriz] COBERTURA APENAS PARCIAL (não vale como cobertura plena):');
    for (const l of parciais) console.log(`  COBERTURA_PARCIAL ${l.detalhe}`);
  }
  const orfaos = lacunas.filter((l) => l.tipo === 'TESTE_ORFAO');
  if (orfaos.length) {
    console.log('[matriz] TESTES DESCOBERTOS SEM REFERÊNCIA:');
    for (const o of orfaos) console.log(`  TESTE_ORFAO ${o.detalhe}`);
  }
  const homologacao = lacunas.filter((l) => l.tipo === 'HOMOLOGACAO_PENDENTE');
  if (homologacao.length) {
    console.log('[matriz] HOMOLOGAÇÕES REAIS PENDENTES (contrato local não quita):');
    for (const l of homologacao) console.log(`  HOMOLOGACAO_PENDENTE ${l.detalhe}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const valorDe = (nome) => {
    const i = args.indexOf(nome);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const raiz = valorDe('--raiz') ? join(valorDe('--raiz')) : raizPadrao;
  const caminhoMatriz = valorDe('--matriz') ? join(valorDe('--matriz')) : join(raiz, 'web', 'e2e', 'matriz', 'cobertura');
  const webDir = join(raiz, 'web');

  if (args.includes('--ajuda')) {
    console.log('Uso: node e2e/matriz/verificar.mjs [--estrito] [--json <saida>] [--auto-teste] [--sem-descoberta] [--resultados <json>] [--selecao-parcial|--selecao-integral] [--descobertos <json>] [--matriz <json>] [--raiz <dir>]');
    return 0;
  }

  const matriz = lerMatriz(caminhoMatriz);
  let testesDescobertos = null;
  let falhasColeta = null;
  let modo = 'estática (sem descoberta)';
  if (valorDe('--descobertos')) {
    const dados = JSON.parse(readFileSync(valorDe('--descobertos'), 'utf8'));
    const lista = Array.isArray(dados) ? dados : dados.testes ?? [];
    testesDescobertos = lista.map((t) => ({ arquivo: normalizarCaminho(t.arquivo), titulo: t.titulo, tituloCompleto: t.tituloCompleto ?? t.titulo }));
    modo = `arquivo ${valorDe('--descobertos')}`;
  } else if (!args.includes('--sem-descoberta')) {
    const descoberta = descobrirTestes(webDir);
    if (descoberta === null) {
      modo = 'estática (Playwright não instalado — degradado)';
    } else {
      testesDescobertos = descoberta.testes;
      falhasColeta = descoberta.falhas.length ? descoberta.falhas : null;
      modo = falhasColeta
        ? 'playwright --list FALHOU (normal + contrato de tempo + contrato OAuth + contrato push) — ver COLETA_FALHOU'
        : 'playwright --list (normal + contrato de tempo + contrato OAuth + contrato push)';
    }
  }
  const resultados = valorDe('--resultados') ? lerResultados(valorDe('--resultados')) : null;
  if (resultados) {
    if (args.includes('--selecao-parcial')) resultados.escopo = 'parcial';
    else if (args.includes('--selecao-integral')) resultados.escopo = 'integral';
  }

  const entrada = montarEntrada({ raiz, matriz, testesDescobertos, resultados, falhasColeta });

  if (args.includes('--auto-teste')) return autoTeste(entrada);

  const resultado = analisarMatriz(entrada);
  imprimirRelatorio(resultado, modo);
  if (valorDe('--json')) {
    writeFileSync(
      valorDe('--json'),
      `${JSON.stringify({
        modo,
        modoDescoberta: resultado.modoDescoberta,
        descobertaReal: resultado.descobertaReal,
        resumo: resultado.resumo,
        erros: resultado.erros,
        lacunas: resultado.lacunas,
      }, null, 2)}\n`,
      'utf8',
    );
    console.log(`[matriz] relatório completo em ${valorDe('--json')}`);
  }
  if (resultado.erros.length > 0) return 1;
  if (
    args.includes('--estrito') &&
    resultado.resumo.semTeste +
      resultado.resumo.coberturaParcial +
      resultado.resumo.orfaos +
      resultado.resumo.homologacaoPendente >
      0
  ) {
    return 1;
  }
  return 0;
}

if (caminhoEPrincipal) process.exitCode = main();
