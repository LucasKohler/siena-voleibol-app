// Pilotos visuais da tarefa 2.1 (change cobertura-e2e-integral): registro dos
// casos de captura lado a lado entre a exportação do Stitch e o app.
//
// Só dois pilotos existem de propósito — A01 (entrada pública) e A14 (folha
// de ausência sobre A13). Os outros 28 pares nascem nos lotes das telas, com
// as suas próprias baselines revisadas; este arquivo é o lugar onde cada
// par registra referência, estado e viewport antes de qualquer PNG ser
// gerado. A revisão humana de cada par fica em baselines/manifesto.json.
//
// Viewport fixo em 390 × 844 CSS px com deviceScaleFactor 1 (o projeto
// Chromium da suíte usa o device Pixel 7; a captura visual NÃO herda esse
// device — ver capturar.ts). O relógio do navegador é fixado em
// INSTANTE_VISUAL_FIXO, anterior a qualquer data relativa da seed, para o
// "agora" do cliente não mover prazo, semana exibida nem destaques.

import { join } from 'node:path';

import { TREINO_DISTRIBUICAO } from '../fixtures/dados';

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

export const CASOS_VISUAIS: CasoVisual[] = [CASO_A01, CASO_A14];

/** web/e2e/visual (este arquivo é transpilado para CommonJS pelo Playwright). */
export const DIR_VISUAL = __dirname;
/** web/ */
export const RAIZ_WEB = join(DIR_VISUAL, '..', '..');
/** Raiz do repositório. */
export const RAIZ_REPO = join(RAIZ_WEB, '..');
/** web/e2e/visual/baselines (PNGs revisados e máscaras, versionados). */
export const DIR_BASELINES = join(DIR_VISUAL, 'baselines');
