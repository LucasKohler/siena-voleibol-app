'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  lerDetalheDoTreino,
  lerRespostaDoTreino,
  type DetalheDoTreino,
  type MotivoDaAusencia,
  type PedidoDeResposta,
  type RespostaDoTreino,
} from '../treinos/treino-api';
import type {
  ProximoTreinoDoInicio,
  RespostaDoAtletaNoTreino,
  SalvamentoDaResposta,
} from './cards/card-do-proximo-treino';
import type { EstadoDoCard } from './cards/estado-do-card';

const CAMINHO_DO_PROXIMO_TREINO = '/api/atleta/treinos/proximo';

function caminhoDaResposta(id: string): string {
  return `/api/atleta/treinos/${encodeURIComponent(id)}/resposta`;
}

function caminhoDoDetalhe(id: string): string {
  return `/api/atleta/treinos/${encodeURIComponent(id)}`;
}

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

  let revisao: number | undefined;
  if ('revisao' in dados && dados.revisao !== undefined) {
    if (
      typeof dados.revisao !== 'number' ||
      !Number.isInteger(dados.revisao) ||
      dados.revisao < 0
    ) {
      return undefined;
    }
    revisao = dados.revisao;
  }

  let prazoResposta: string | null | undefined;
  if ('prazo_resposta' in dados && dados.prazo_resposta !== undefined) {
    if (dados.prazo_resposta === null) {
      prazoResposta = null;
    } else if (instante(dados.prazo_resposta)) {
      prazoResposta = dados.prazo_resposta;
    } else {
      return undefined;
    }
  }

  let respostaAberta: boolean | undefined;
  if ('resposta_aberta' in dados && dados.resposta_aberta !== undefined) {
    if (typeof dados.resposta_aberta !== 'boolean') {
      return undefined;
    }
    respostaAberta = dados.resposta_aberta;
  }

  return {
    id,
    inicio,
    fim: fimDoTreino,
    local,
    resposta,
    ...(revisao !== undefined ? { revisao } : {}),
    ...(prazoResposta !== undefined ? { prazoResposta } : {}),
    ...(respostaAberta !== undefined ? { respostaAberta } : {}),
  };
}

async function enviarPedido(
  id: string,
  pedido: PedidoDeResposta,
): Promise<Response> {
  return fetch(caminhoDaResposta(id), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(pedido),
    cache: 'no-store',
    credentials: 'same-origin',
  });
}

async function buscarDetalheAtual(id: string): Promise<DetalheDoTreino | null> {
  try {
    const resposta = await fetch(caminhoDoDetalhe(id), {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (!resposta.ok) {
      return null;
    }
    const dados: unknown = await resposta.json().catch(() => undefined);
    try {
      return lerDetalheDoTreino(dados);
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

export type EstadoDoProximoTreino = EstadoDoCard<ProximoTreinoDoInicio>;

export type ResultadoDaAcaoDoTreino =
  | 'ok'
  | 'conflito'
  | 'prazo'
  | 'sessao'
  | 'erro';

export type AlvoDaResposta = {
  id: string;
  revisao?: number;
};

export type ControlesDoProximoTreino = {
  estado: EstadoDoProximoTreino;
  salvando: SalvamentoDaResposta;
  aoConfirmarPresenca: () => Promise<ResultadoDaAcaoDoTreino>;
  aoEnviarAusencia: (
    motivo: MotivoDaAusencia,
    observacao: string | null,
    alvo?: AlvoDaResposta,
  ) => Promise<ResultadoDaAcaoDoTreino>;
  aoDesfazerPresenca: () => Promise<ResultadoDaAcaoDoTreino>;
};

// Fonte da posição 2 da Home (D2): GET /api/atleta/treinos/proximo devolve o
// primeiro treino futuro elegível da categoria, ou null. A consulta é própria
// desta posição, de mesma origem e sem cache: a falha dela não derruba a
// identidade nem os outros cards, e a resposta é revalidada ao recuperar o
// foco, ao voltar pelo histórico ou quando a aba volta a ficar visível. Assim,
// responder em A13 e voltar para a Home atualiza a resposta do mesmo ID.
//
// A resposta rápida do card grava pela mesma mutação de A13. O resumo do
// próximo treino não traz `revisao`; a primeira tentativa usa a revisão
// conhecida (0 enquanto o titular ainda não respondeu) e, em 409, o detalhe
// confirma a revisão pendente antes de repetir uma única vez. Se a resposta
// já tiver mudado para outro estado, o card apenas reconsulta e informa o
// conflito, sem sobrescrever a escolha feita em outro dispositivo.
export function useProximoTreino(): ControlesDoProximoTreino {
  const [estado, setEstado] = useState<EstadoDoProximoTreino>({
    estado: 'carregando',
  });
  const [salvando, setSalvando] = useState<SalvamentoDaResposta>(null);
  const estadoRef = useRef(estado);
  const carregarAtual = useRef<(() => void) | null>(null);
  const revisaoAtual = useRef<{ id: string; revisao: number } | null>(null);
  const mutacaoEmAndamento = useRef(false);
  const geracao = useRef(0);
  const consultaEmVoo = useRef<AbortController | null>(null);
  const abortarConsultaEmVoo = useCallback(() => {
    const controlador = consultaEmVoo.current;
    consultaEmVoo.current = null;
    controlador?.abort();
  }, []);

  useEffect(() => {
    estadoRef.current = estado;
  }, [estado]);

  const tentarNovamente = useCallback(() => {
    setEstado({ estado: 'carregando' });
    carregarAtual.current?.();
  }, []);

  useEffect(() => {
    let ativo = true;
    let pedido = 0;

    async function carregar() {
      // Revalidações disparadas durante uma mutação (ex.: foco da janela)
      // são ignoradas: um GET/503 concorrente não pode derrubar o card antes
      // de o PUT confirmar a resposta.
      if (mutacaoEmAndamento.current) {
        return;
      }
      const atual = pedido + 1;
      pedido = atual;
      abortarConsultaEmVoo();
      const controlador = new AbortController();
      consultaEmVoo.current = controlador;
      const geracaoDaConsulta = geracao.current;

      try {
        const resposta = await fetch(CAMINHO_DO_PROXIMO_TREINO, {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: controlador.signal,
        });
        if (
          !ativo ||
          mutacaoEmAndamento.current ||
          atual !== pedido ||
          geracaoDaConsulta !== geracao.current ||
          controlador.signal.aborted
        ) {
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
        if (
          !ativo ||
          mutacaoEmAndamento.current ||
          atual !== pedido ||
          geracaoDaConsulta !== geracao.current ||
          controlador.signal.aborted
        ) {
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

        if (revisaoAtual.current?.id !== treino.id) {
          revisaoAtual.current = null;
        }
        setEstado({ estado: 'disponivel', dados: treino });
      } catch {
        if (
          ativo &&
          !mutacaoEmAndamento.current &&
          atual === pedido &&
          geracaoDaConsulta === geracao.current &&
          !controlador.signal.aborted
        ) {
          setEstado({
            estado: 'indisponivel',
            aoTentarNovamente: tentarNovamente,
          });
        }
      } finally {
        if (consultaEmVoo.current === controlador) {
          consultaEmVoo.current = null;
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
      abortarConsultaEmVoo();
      window.removeEventListener('focus', revalidar);
      window.removeEventListener('pageshow', revalidar);
      window.removeEventListener('popstate', revalidar);
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
    };
  }, [tentarNovamente, abortarConsultaEmVoo]);

  const executarAcao = useCallback(
    async (
      novoEstado: RespostaDoAtletaNoTreino,
      motivo?: MotivoDaAusencia,
      observacao?: string | null,
      alvo?: AlvoDaResposta,
    ): Promise<ResultadoDaAcaoDoTreino> => {
      const atual = estadoRef.current;
      if (mutacaoEmAndamento.current) {
        return 'erro';
      }
      if (alvo === undefined && atual.estado !== 'disponivel') {
        return 'erro';
      }

      const id =
        alvo?.id ??
        (atual.estado === 'disponivel' ? atual.dados.id : null);
      if (id === null) {
        return 'erro';
      }

      const treinoAlvo =
        atual.estado === 'disponivel' && atual.dados.id === id
          ? atual.dados
          : null;
      const pedido: PedidoDeResposta = {
        estado: novoEstado,
        revisao:
          revisaoAtual.current?.id === id
            ? revisaoAtual.current.revisao
            : alvo?.revisao ??
              (atual.estado === 'disponivel' && atual.dados.id === id
                ? (atual.dados.revisao ?? 0)
                : 0),
      };
      if (motivo !== undefined) {
        pedido.motivo = motivo;
      }
      if (observacao !== null && observacao !== undefined) {
        const textoObservacao = observacao.trim();
        if (textoObservacao !== '') {
          pedido.observacao = textoObservacao;
        }
      }

      // Qualquer GET em voo foi iniciado antes desta mutação: aborta e avança
      // a geração para que uma resposta atrasada não sobrescreva a gravação.
      geracao.current += 1;
      abortarConsultaEmVoo();
      mutacaoEmAndamento.current = true;
      setSalvando(novoEstado);

      const revalidarDepoisDaMutacao = () => {
        mutacaoEmAndamento.current = false;
        carregarAtual.current?.();
      };

      try {
        let resposta = await enviarPedido(id, pedido);

        if (resposta.status === 409) {
          const detalhe = await buscarDetalheAtual(id);
          if (detalhe === null || detalhe.resposta.estado !== 'pending') {
            revalidarDepoisDaMutacao();
            return 'conflito';
          }
          pedido.revisao = detalhe.resposta.revisao;
          resposta = await enviarPedido(id, pedido);
        }

        if (resposta.status === 401) {
          return 'sessao';
        }
        if (resposta.status === 403) {
          revalidarDepoisDaMutacao();
          return 'prazo';
        }
        if (resposta.status === 409) {
          revalidarDepoisDaMutacao();
          return 'conflito';
        }
        if (!resposta.ok) {
          revalidarDepoisDaMutacao();
          return 'erro';
        }

        const dados: unknown = await resposta.json().catch(() => undefined);
        let atualizada: RespostaDoTreino;
        try {
          atualizada = lerRespostaDoTreino(dados);
        } catch {
          revalidarDepoisDaMutacao();
          return 'erro';
        }

        geracao.current += 1;
        abortarConsultaEmVoo();
        revisaoAtual.current = { id, revisao: atualizada.revisao };
        setEstado((anterior) => {
          if (anterior.estado === 'disponivel') {
            if (anterior.dados.id !== id) {
              return anterior;
            }
            return {
              estado: 'disponivel',
              dados: {
                ...anterior.dados,
                resposta: atualizada.estado,
                revisao: atualizada.revisao,
              },
            };
          }
          if (treinoAlvo !== null) {
            return {
              estado: 'disponivel',
              dados: {
                ...treinoAlvo,
                resposta: atualizada.estado,
                revisao: atualizada.revisao,
              },
            };
          }
          return anterior;
        });
        return 'ok';
      } catch {
        revalidarDepoisDaMutacao();
        return 'erro';
      } finally {
        mutacaoEmAndamento.current = false;
        setSalvando(null);
      }
    },
    [abortarConsultaEmVoo],
  );

  const aoConfirmarPresenca = useCallback(
    () => executarAcao('going'),
    [executarAcao],
  );
  const aoEnviarAusencia = useCallback(
    (
      motivo: MotivoDaAusencia,
      observacao: string | null,
      alvo?: AlvoDaResposta,
    ) => executarAcao('absent', motivo, observacao, alvo),
    [executarAcao],
  );
  const aoDesfazerPresenca = useCallback(
    () => executarAcao('pending'),
    [executarAcao],
  );

  return {
    estado,
    salvando,
    aoConfirmarPresenca,
    aoEnviarAusencia,
    aoDesfazerPresenca,
  };
}
