'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ProximoTreinoDoInicio,
  RespostaDoAtletaNoTreino,
} from './cards/card-do-proximo-treino';
import type { EstadoDoCard } from './cards/estado-do-card';

const CAMINHO_DO_PROXIMO_TREINO = '/api/atleta/treinos/proximo';

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function texto(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.trim() !== '';
}

function instante(valor: unknown): valor is string {
  return texto(valor) && !Number.isNaN(Date.parse(valor));
}

function respostaValida(valor: unknown): valor is RespostaDoAtletaNoTreino {
  return valor === 'pending' || valor === 'going' || valor === 'absent';
}

// Converte o contrato HTTP no resumo do card. `null` é sucesso sem treino
// futuro (vazio); qualquer forma fora do contrato vira `undefined` e o card
// falha fechado, com nova tentativa, em vez de inventar data, local ou resposta.
function comoProximoTreino(
  dados: unknown,
): ProximoTreinoDoInicio | null | undefined {
  if (dados === null) {
    return null;
  }
  if (!ehRegistro(dados)) {
    return undefined;
  }

  const { id, inicio, fim, local, resposta } = dados;
  if (
    !texto(id) ||
    !instante(inicio) ||
    !texto(local) ||
    !respostaValida(resposta)
  ) {
    return undefined;
  }

  let fimDoTreino: string | null;
  if (fim === null) {
    fimDoTreino = null;
  } else if (instante(fim)) {
    fimDoTreino = fim;
  } else {
    return undefined;
  }

  return {
    id,
    inicio,
    fim: fimDoTreino,
    local,
    resposta,
  };
}

export type EstadoDoProximoTreino = EstadoDoCard<ProximoTreinoDoInicio>;

// Fonte da posição 2 da Home (D2): GET /api/atleta/treinos/proximo devolve o
// primeiro treino futuro elegível da categoria, ou null. A consulta é própria
// desta posição, de mesma origem e sem cache: a falha dela não derruba a
// identidade nem os outros cards, e a resposta é revalidada ao recuperar o
// foco, ao voltar pelo histórico ou quando a aba volta a ficar visível. Assim,
// responder em A13 e voltar para a Home atualiza a resposta do mesmo ID.
export function useProximoTreino(): EstadoDoProximoTreino {
  const [estado, setEstado] = useState<EstadoDoProximoTreino>({
    estado: 'carregando',
  });
  const carregarAtual = useRef<(() => void) | null>(null);

  const tentarNovamente = useCallback(() => {
    setEstado({ estado: 'carregando' });
    carregarAtual.current?.();
  }, []);

  useEffect(() => {
    let ativo = true;
    let pedido = 0;

    async function carregar() {
      const atual = pedido + 1;
      pedido = atual;

      try {
        const resposta = await fetch(CAMINHO_DO_PROXIMO_TREINO, {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || atual !== pedido) {
          return;
        }
        if (!resposta.ok) {
          setEstado({
            estado: 'indisponivel',
            aoTentarNovamente: tentarNovamente,
          });
          return;
        }

        const dados: unknown = await resposta.json().catch(() => undefined);
        if (!ativo || atual !== pedido) {
          return;
        }

        const treino = comoProximoTreino(dados);
        if (treino === null) {
          setEstado({ estado: 'vazio' });
          return;
        }
        if (treino === undefined) {
          setEstado({
            estado: 'indisponivel',
            aoTentarNovamente: tentarNovamente,
          });
          return;
        }

        setEstado({ estado: 'disponivel', dados: treino });
      } catch {
        if (ativo && atual === pedido) {
          setEstado({
            estado: 'indisponivel',
            aoTentarNovamente: tentarNovamente,
          });
        }
      }
    }

    function revalidar() {
      void carregar();
    }

    function aoMudarVisibilidade() {
      if (document.visibilityState === 'visible') {
        revalidar();
      }
    }

    carregarAtual.current = revalidar;
    void carregar();
    window.addEventListener('focus', revalidar);
    window.addEventListener('pageshow', revalidar);
    window.addEventListener('popstate', revalidar);
    document.addEventListener('visibilitychange', aoMudarVisibilidade);

    return () => {
      carregarAtual.current = null;
      ativo = false;
      window.removeEventListener('focus', revalidar);
      window.removeEventListener('pageshow', revalidar);
      window.removeEventListener('popstate', revalidar);
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
    };
  }, [tentarNovamente]);

  return estado;
}
