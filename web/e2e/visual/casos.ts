// Pilotos visuais da tarefa 2.1 (change cobertura-e2e-integral): registro dos
// casos de captura lado a lado entre a exportação do Stitch e o app.
//
// Os pilotos nascem de propósito: A01 (entrada pública) e A14 (folha de
// ausência sobre A13) na 2.1, e A07/A08, A18/A19 e A22 na 3.3. Os demais
// pares nascem nos lotes das telas, cada um no seu e2e/visual-<modulo>.spec.ts
// (caso, roteiro e teste juntos, via executarCasoVisual), para os lotes
// andarem em paralelo: não acrescente caso aqui. A revisão humana de cada
// par fica em baselines/<caso>--revisao.json.
//
// Viewport fixo em 390 × 844 CSS px com deviceScaleFactor 1 (o projeto
// Chromium da suíte usa o device Pixel 7; a captura visual NÃO herda esse
// device — ver capturar.ts). O relógio do navegador é fixado em
// INSTANTE_VISUAL_FIXO, anterior a qualquer data relativa da seed, para o
// "agora" do cliente não mover prazo, semana exibida nem destaques.

import { join } from 'node:path';

import { CONTAS, TREINO_DISTRIBUICAO } from '../fixtures/dados';

export const LARGURA_VISUAL = 390;
export const ALTURA_VISUAL = 844;

/** Instante fixado no relógio do navegador das capturas (antes da seed). */
export const INSTANTE_VISUAL_FIXO = '2025-01-06T12:00:00-03:00';

/**
 * Script do Tailwind das exportações, pinado por versão. Os HTMLs em
 * screens/ pedem https://cdn.tailwindcss.com sem versão; a captura
 * intercepta o pedido e serve esta URL exata (mesmos plugins), para a
 * referência não depender do que a CDN servir amanhã.
 */
export const URL_TAILWIND_FIXADA =
  'https://cdn.tailwindcss.com/3.4.17?plugins=forms@0.5.10,container-queries@0.1.1';

/** Projeto Stitch original, conforme a proposta do change. */
export const PROJETO_STITCH_ID = '13847326871401280708';

export interface MascaraRetangulo {
  rotulo: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CasoVisual {
  id: string;
  tela: string;
  /** Estado exercitado, na linguagem da matriz (seção telas). */
  estado: string;
  /** Exportação de referência, caminho relativo à raiz do repo. */
  exportacao: string;
  /** Rota do app que produz o estado (após o roteiro de prepararPagina). */
  rotaApp: string;
  /**
   * Regiões dinâmicas fora do conteúdo sob revisão, mascaradas no diff
   * contra a baseline do app. Os retângulos concretos são medidos na
   * geração e gravados em baselines/<id>--mascaras.json; esta lista
   * documenta o que pode entrar neles e por quê.
   */
  mascarasPlanejadas: string[];
  /** Fração máxima de pixels diferentes (renderização tolerada). */
  limiteReferencia: number;
  limiteApp: number;
}

export const CASO_A01: CasoVisual = {
  id: 'a01-boas-vindas',
  tela: 'A01',
  estado: 'visitante sem sessão na entrada pública',
  exportacao: 'screens/a01-boas-vindas/BoasVindas.html',
  rotaApp: '/',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

export const CASO_A14: CasoVisual = {
  id: 'a14-justificar-ausencia',
  tela: 'A14',
  estado:
    'folha de ausência aberta sobre A13, motivo Estudos selecionado e detalhes da referência preenchidos',
  exportacao: 'screens/a14-treino-ausencia/TreinoAusencia.html',
  // Treino 404 da massa (segunda sessão da série 4f1, +14 dias): titular
  // pendente com prazo futuro em qualquer dia de execução, logo o botão
  // "Não vou" de A13 está habilitado e abre a folha.
  rotaApp: `/treino?treino=${TREINO_DISTRIBUICAO.serieIds[1]}`,
  mascarasPlanejadas: [
    'fundo de A13 visível acima da folha (faixa da semana, cartão do treino e prazo: datas relativas à seed)',
    'subtítulo da folha com a data do treino 404 (relativa ao instante da seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

export const CASO_A07: CasoVisual = {
  id: 'a07-inicio-competicao',
  tela: 'A07',
  estado:
    'home de competição de atleta de masc_comp com resumo, cobrança em aberto, próximo treino, etapa aberta e agenda preenchidos',
  exportacao: 'screens/a07-inicio-competicao/InicioCompeticao.html',
  rotaApp: '/inicio',
  mascarasPlanejadas: [
    'data e horário do próximo treino (relativos ao instante da seed)',
    'data e horário da etapa aberta e o prazo de resposta (relativos ao instante da seed)',
    'lista de itens próximos da agenda (títulos e datas relativos ao instante da seed)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

export const CASO_A08: CasoVisual = {
  id: 'a08-inicio-base',
  tela: 'A08',
  estado:
    'home da base de atleta de fem_base com resumo, cobranças em dia, próximo treino preenchido e etapa aberta vazia',
  exportacao: 'screens/a08-inicio-base/InicioBase.html',
  rotaApp: '/inicio',
  mascarasPlanejadas: [
    'data e horário do próximo treino (relativos ao instante da seed)',
    'itens próximos da agenda (títulos e datas relativos ao instante da seed, sem mascarar o título do card nem o link Ver agenda)',
  ],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

export const CASO_A18: CasoVisual = {
  id: 'a18-o-clube-membros',
  tela: 'A18',
  estado:
    'diretório de masc_comp sem busca nem filtro, com comissão separada e elenco da categoria',
  exportacao: 'screens/a18-o-clube-membros/OClubeMembros.html',
  rotaApp: '/clube',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

export const CASO_A19: CasoVisual = {
  id: 'a19-o-clube-perfil',
  tela: 'A19',
  estado:
    'ficha de atleta da própria categoria com posições, camisa, aniversário em dia/mês e contato de WhatsApp',
  exportacao: 'screens/a19-o-clube-perfil/OClubePerfil.html',
  // Caio Menezes Rocha (mascCompTelefone): atleta de masc_comp com camisa e
  // contato cadastrados; o clique parte da sessão do titular da categoria.
  rotaApp: `/clube/membros/atleta/${CONTAS.mascCompTelefone.id}`,
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

export const CASO_A22: CasoVisual = {
  id: 'a22-meu-perfil',
  tela: 'A22',
  estado:
    'perfil próprio carregado com dados, posições, camisa vazia e preferências de push do titular',
  exportacao: 'screens/a22-meu-perfil/MeuPerfil.html',
  rotaApp: '/meu-perfil',
  mascarasPlanejadas: [],
  limiteReferencia: 0.001,
  limiteApp: 0.001,
};

export const CASOS_VISUAIS: CasoVisual[] = [CASO_A01, CASO_A14, CASO_A07, CASO_A08, CASO_A18, CASO_A19, CASO_A22];

/** web/e2e/visual (este arquivo é transpilado para CommonJS pelo Playwright). */
export const DIR_VISUAL = __dirname;
/** web/ */
export const RAIZ_WEB = join(DIR_VISUAL, '..', '..');
/** Raiz do repositório. */
export const RAIZ_REPO = join(RAIZ_WEB, '..');
/** web/e2e/visual/baselines (PNGs revisados e máscaras, versionados). */
export const DIR_BASELINES = join(DIR_VISUAL, 'baselines');
