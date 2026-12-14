'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgendaDoInicio,
  ItemDaAgendaDoInicio,
  TipoDaAgenda,
} from './cards/card-da-agenda';
import type { EstadoDoCard } from './cards/estado-do-card';

const CAMINHO_DOS_PROXIMOS_ITENS = '/api/atleta/agenda/proximos';

// O contrato HTTP de GET /api/atleta/agenda/proximos é o envelope
// {itens} no contrato do card da Home: no máximo três atividades futuras
// elegíveis da categoria da sessão — tipo "evento" para o evento do
// clube, "competicao" para a etapa de liga e "treino" para a sessão —,
// já ordenadas pela API por início, origem e UUID, com o destino interno
// resolvido no servidor a partir do UUID. Aniversário não vem desta
// consulta (fica na aba A10), então não é um tipo válido aqui.
const TIPOS_DOS_PROXIMOS: readonly TipoDaAgenda[] = [
  'treino',
  'competicao',
  'evento',
];

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function texto(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.trim() !== '';
}

function instante(valor: unknown): valor is string {
  return texto(valor) && !Number.isNaN(Date.parse(valor));
}

function tipoValido(valor: unknown): valor is TipoDaAgenda {
  return (
    typeof valor === 'string' &&
    TIPOS_DOS_PROXIMOS.includes(valor as TipoDaAgenda)
  );
}

function comoItemDaAgenda(valor: unknown): ItemDaAgendaDoInicio | null {
  if (!ehRegistro(valor)) {
    return null;
  }
  const { id, tipo, titulo, inicio, local, destino } = valor;
  if (
    !texto(id) ||
    !tipoValido(tipo) ||
    !texto(titulo) ||
    !instante(inicio) ||
    !texto(local) ||
    !texto(destino)
  ) {
    return null;
  }
  return { id, tipo, titulo, inicio, local, destino };
}

// Converte o contrato HTTP no resumo do card. A lista vazia é sucesso sem
// atividades (vazio, com "Ver agenda"); qualquer forma fora do contrato
// — envelope sem lista, item sem campo obrigatório, tipo desconhecido ou
// instante inválido — invalida a leitura inteira e o card falha fechado,
// com nova tentativa, em vez de inventar título, data ou destino. A
// ordem devolvida pela API é preservada; o limite de três é do contrato
// e o card também o impõe na apresentação.
function comoAgendaDoInicio(dados: unknown): AgendaDoInicio | null {
  if (!ehRegistro(dados) || !Array.isArray(dados.itens)) {
    return null;
  }
  const itens: ItemDaAgendaDoInicio[] = [];
  for (const bruto of dados.itens) {
    const item = comoItemDaAgenda(bruto);
    if (item === null) {
      return null;
    }
    itens.push(item);
  }
  return { itens: itens.slice(0, 3) };
}

export type EstadoDosProximosItensDaAgenda = EstadoDoCard<AgendaDoInicio>;

// Fonte da posição 4 da Home (D2, tarefa 4.2): GET
// /api/atleta/agenda/proximos devolve até três próximas atividades no
// recorte da categoria aprovada da sessão, de mesma origem e sem cache —
// a tela nunca envia categoria. A consulta é própria desta posição: a
// falha dela não derruba a identidade nem os outros cards, e a resposta
// é revalidada ao recuperar o foco, ao voltar pelo histórico ou quando a
// aba volta a ficar visível, como nas demais posições. Assim, publicar,
// editar ou cancelar um evento do clube aparece na próxima consulta ao
// voltar para a Home, com a ordem e os destinos atuais.
export function useProximosItensDaAgenda(): EstadoDosProximosItensDaAgenda {
  const [estado, setEstado] = useState<EstadoDosProximosItensDaAgenda>({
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
        const resposta = await fetch(CAMINHO_DOS_PROXIMOS_ITENS, {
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

        const agenda = comoAgendaDoInicio(dados);
        if (agenda === null) {
          setEstado({
            estado: 'indisponivel',
            aoTentarNovamente: tentarNovamente,
          });
          return;
        }
        if (agenda.itens.length === 0) {
          setEstado({ estado: 'vazio' });
          return;
        }

        setEstado({ estado: 'disponivel', dados: agenda });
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
