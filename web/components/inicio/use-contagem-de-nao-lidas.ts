'use client';

import { useEffect, useState } from 'react';

// Contagem de não lidas do sino da Home (D5). O contrato já integrado de
// GET /api/notificacoes devolve `unread_count` para todo o escopo, inclusive
// fora da página; pedimos a menor página possível e usamos só a contagem. A
// falha ou a ausência do indicador não bloqueia A07/A08: nesse caso o sino
// continua sendo o atalho para A21, sem badge. A sincronização ao voltar de
// A21 e a tela da central pertencem a 5.3.
export function useContagemDeNaoLidas(): number | null {
  const [naoLidas, setNaoLidas] = useState<number | null>(null);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const resposta = await fetch('/api/notificacoes?limit=1', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || !resposta.ok) {
          return;
        }

        const dados: unknown = await resposta.json().catch(() => null);
        if (!ativo || typeof dados !== 'object' || dados === null) {
          return;
        }
        const contagem = (dados as { unread_count?: unknown }).unread_count;
        if (
          typeof contagem === 'number' &&
          Number.isInteger(contagem) &&
          contagem >= 0
        ) {
          setNaoLidas(contagem);
        }
      } catch {
        // O indicador é opcional; a Home e o atalho para A21 continuam.
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
  }, []);

  return naoLidas;
}
