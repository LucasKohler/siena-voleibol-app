'use client';

import { useEffect, useRef, useState } from 'react';
import {
  CHAVE_DE_NOTIFICACOES,
  EVENTO_DE_NOTIFICACOES,
} from './eventos';
import { useRevalidacao } from '@/lib/use-revalidacao';

// Contagem de não lidas do sino (D5). O contrato de GET /api/notificacoes
// devolve unread_count para todo o escopo, inclusive fora da página; pedimos a
// menor página possível e usamos só a contagem. A falha ou a ausência do
// indicador não bloqueia a tela: o sino continua sendo o atalho para A21, sem
// badge. A contagem é revalidada ao recuperar o foco, ao voltar pelo histórico,
// quando outra aba grava a chave de atualização e depois de uma leitura em A21.
export function useContagemDeNaoLidas(): number | null {
  const [naoLidas, setNaoLidas] = useState<number | null>(null);
  const carregarAtual = useRef<(() => void) | null>(null);

  useEffect(() => {
    let ativo = true;
    let pedido = 0;

    async function carregar() {
      const atual = pedido + 1;
      pedido = atual;

      try {
        const resposta = await fetch('/api/notificacoes?limit=1', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || atual !== pedido || !resposta.ok) {
          return;
        }

        const dados: unknown = await resposta.json().catch(() => null);
        if (
          !ativo ||
          atual !== pedido ||
          typeof dados !== 'object' ||
          dados === null
        ) {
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
        // O indicador é opcional; a tela e o atalho para A21 continuam.
      }
    }

    function revalidar() {
      void carregar();
    }

    function aoMudarArmazenamento(evento: StorageEvent) {
      if (evento.key === CHAVE_DE_NOTIFICACOES || evento.key === null) {
        revalidar();
      }
    }

    carregarAtual.current = revalidar;
    void carregar();
    window.addEventListener(EVENTO_DE_NOTIFICACOES, revalidar);
    window.addEventListener('storage', aoMudarArmazenamento);

    return () => {
      carregarAtual.current = null;
      ativo = false;
      window.removeEventListener(EVENTO_DE_NOTIFICACOES, revalidar);
      window.removeEventListener('storage', aoMudarArmazenamento);
    };
  }, []);

  useRevalidacao(() => carregarAtual.current?.(), { historico: true });

  return naoLidas;
}
