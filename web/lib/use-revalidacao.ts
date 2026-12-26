'use client';

import { useEffect, useRef } from 'react';

const JANELA_DA_VOLTA_MS = 1_000;
const INTERACOES = ['pointerdown', 'keydown', 'wheel', 'touchmove', 'scroll'] as const;

type OpcoesDeRevalidacao = {
  /** Busca periódica, só com a tela visível e em uso. */
  intervaloMs?: number;
  /** Tempo sem interação que pausa a busca periódica. */
  ociosoMs?: number;
  /** Também busca ao voltar ou avançar no histórico (popstate). */
  historico?: boolean;
};

/**
 * Busca de novo os dados quando o usuário volta à tela. O navegador emite
 * vários eventos para a mesma volta: o primeiro busca na hora e os seguintes,
 * dentro de 1 segundo, são ignorados, assim como os que chegam com a página
 * escondida. A primeira carga continua sendo da própria tela.
 */
export function useRevalidacao(
  revalidar: () => void,
  { intervaloMs, ociosoMs = 600_000, historico = false }: OpcoesDeRevalidacao = {},
): void {
  const revalidarAtual = useRef(revalidar);
  useEffect(() => {
    revalidarAtual.current = revalidar;
  });

  useEffect(() => {
    let ultimaVolta: number | null = null;
    let ultimaInteracao = Date.now();
    let ciclo: number | undefined;

    function pararCiclo() {
      window.clearInterval(ciclo);
      ciclo = undefined;
    }

    function iniciarCiclo() {
      pararCiclo();
      if (intervaloMs === undefined || document.visibilityState === 'hidden') {
        return;
      }
      ciclo = window.setInterval(() => {
        if (Date.now() - ultimaInteracao >= ociosoMs) {
          pararCiclo();
          return;
        }
        revalidarAtual.current();
      }, intervaloMs);
    }

    function aoVoltar(evento: Event) {
      if (document.visibilityState === 'hidden') {
        pararCiclo();
        return;
      }
      // pageshow sem cache de navegação é a própria abertura da página, que a
      // tela já carregou.
      if (evento.type === 'pageshow' && (evento as PageTransitionEvent).persisted === false) {
        return;
      }
      const agora = Date.now();
      ultimaInteracao = agora;
      const passou = ultimaVolta === null ? JANELA_DA_VOLTA_MS : agora - ultimaVolta;
      if (passou >= 0 && passou < JANELA_DA_VOLTA_MS) {
        if (ciclo === undefined) {
          iniciarCiclo();
        }
        return;
      }
      ultimaVolta = agora;
      iniciarCiclo();
      revalidarAtual.current();
    }

    function aoInteragir() {
      ultimaInteracao = Date.now();
      if (ciclo === undefined && document.visibilityState !== 'hidden') {
        ultimaVolta = ultimaInteracao;
        iniciarCiclo();
        revalidarAtual.current();
      }
    }

    iniciarCiclo();
    window.addEventListener('focus', aoVoltar);
    window.addEventListener('pageshow', aoVoltar);
    document.addEventListener('visibilitychange', aoVoltar);
    if (historico) {
      window.addEventListener('popstate', aoVoltar);
    }
    if (intervaloMs !== undefined) {
      for (const tipo of INTERACOES) {
        window.addEventListener(tipo, aoInteragir, { capture: true, passive: true });
      }
    }

    return () => {
      pararCiclo();
      window.removeEventListener('focus', aoVoltar);
      window.removeEventListener('pageshow', aoVoltar);
      document.removeEventListener('visibilitychange', aoVoltar);
      window.removeEventListener('popstate', aoVoltar);
      for (const tipo of INTERACOES) {
        window.removeEventListener(tipo, aoInteragir, { capture: true });
      }
    };
  }, [intervaloMs, ociosoMs, historico]);
}
