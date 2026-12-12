'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  disponibilidadeEstaAberta,
  lerDetalheDoAtleta,
  lerListaDeEtapasDoAtleta,
  type DetalheDaEtapaDoAtleta,
  type EtapaDoAdmin,
} from '../convocacoes/convocacoes-api';
import {
  estadoEfetivoDaEtapa,
  ordenarEtapas,
} from '../admin/etapas/etapa-admin-api';
import type {
  EtapaAbertaDoInicio,
  SituacaoDaEtapa,
} from './cards/card-da-etapa-aberta';
import type { EstadoDoCard } from './cards/estado-do-card';

const CAMINHO_DA_LISTA_DE_ETAPAS = '/api/atleta/etapas';

function caminhoDoDetalheDaEtapa(id: string): string {
  return `/api/atleta/etapas/${encodeURIComponent(id)}`;
}

// Candidatas da lista ao card: categoria autorizada quando a Home já a
// conhece, estado efetivo aberto no relógio local e início futuro, na
// ordem de início com desempate por ID. Isto é só a triagem da lista —
// quem decide se a disponibilidade está aberta é o detalhe da API.
function candidatasAbertas(
  etapas: readonly EtapaDoAdmin[],
  agora: Date,
  categoriaAutorizada: string | null | undefined,
): EtapaDoAdmin[] {
  return ordenarEtapas(
    etapas.filter((etapa) => {
      if (
        categoriaAutorizada &&
        etapa.categoria !== categoriaAutorizada
      ) {
        return false;
      }
      if (estadoEfetivoDaEtapa(etapa, agora) !== 'aberta') {
        return false;
      }
      const inicio = Date.parse(etapa.inicio);
      return Number.isFinite(inicio) && inicio >= agora.getTime();
    }),
  );
}

// Resumo exibido a partir do detalhe confirmado: a resposta é somente a
// do titular (null = pendente, true = disponível, false = indisponível).
function comoEtapaDoInicio(
  detalhe: DetalheDaEtapaDoAtleta,
): EtapaAbertaDoInicio {
  const { etapa, disponibilidade } = detalhe;
  const situacao: SituacaoDaEtapa =
    disponibilidade === null
      ? 'pendente'
      : disponibilidade.disponivel
        ? 'disponivel'
        : 'indisponivel';
  return {
    id: etapa.id,
    titulo: etapa.titulo,
    inicio: etapa.inicio,
    local: etapa.local,
    prazo: etapa.prazoDisponibilidade,
    situacao,
  };
}

export type EstadoDaEtapaAberta = EstadoDoCard<EtapaAbertaDoInicio>;

// Fonte da posição 3 da Home (D2 + decisão 4): GET /api/atleta/etapas
// devolve as etapas da categoria da sessão; a primeira futura com
// disponibilidade efetivamente aberta, por início e desempate por ID, é
// conferida no detalhe GET /api/atleta/etapas/{id}, que traz a flag
// efetiva da API e a resposta do titular. Se a primeira etapa fecha — ou
// some para a sessão — entre a lista e o detalhe, a seguinte elegível é
// procurada na mesma leitura, sem expor título, local ou resposta da
// etapa não confirmada. Falha de consulta ou resposta fora do contrato
// falha fechado neste card, sem derrubar a identidade nem os outros
// cards. A leitura é revalidada ao recuperar o foco, ao voltar pelo
// histórico, quando a aba volta a ficar visível, como no treino, e
// também no instante do prazo da etapa exibida — sem esperar evento de
// janela —, retirando o card vencido e reconsultando a próxima elegível.
//
// `categoriaAutorizada` é o ID da categoria do resumo da Home, quando
// ele já foi lido: `null` aguarda o resumo (a sessão recusada nem chega
// a consultar etapas) e a lista é ainda recortada por esse ID, além do
// recorte que a API já faz pela sessão no detalhe (404 para alheia).
export function useEtapaAberta(
  categoriaAutorizada?: string | null,
): EstadoDaEtapaAberta {
  const [estado, setEstado] = useState<EstadoDaEtapaAberta>({
    estado: 'carregando',
  });
  const [agora, setAgora] = useState(() => new Date());
  const carregarAtual = useRef<(() => void) | null>(null);

  const tentarNovamente = useCallback(() => {
    setEstado({ estado: 'carregando' });
    carregarAtual.current?.();
  }, []);

  useEffect(() => {
    if (categoriaAutorizada === null) {
      return;
    }

    let ativo = true;
    let pedido = 0;

    async function carregar() {
      const atual = pedido + 1;
      pedido = atual;
      const agora = new Date();

      try {
        const respostaDaLista = await fetch(CAMINHO_DA_LISTA_DE_ETAPAS, {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || atual !== pedido) {
          return;
        }
        if (!respostaDaLista.ok) {
          setEstado({
            estado: 'indisponivel',
            aoTentarNovamente: tentarNovamente,
          });
          return;
        }

        const dadosDaLista: unknown = await respostaDaLista
          .json()
          .catch(() => null);
        if (!ativo || atual !== pedido) {
          return;
        }

        let etapas: EtapaDoAdmin[];
        try {
          etapas = lerListaDeEtapasDoAtleta(dadosDaLista);
        } catch {
          setEstado({
            estado: 'indisponivel',
            aoTentarNovamente: tentarNovamente,
          });
          return;
        }

        const candidatas = candidatasAbertas(
          etapas,
          agora,
          categoriaAutorizada,
        );
        if (candidatas.length === 0) {
          setEstado({ estado: 'vazio' });
          return;
        }

        for (const candidata of candidatas) {
          if (!ativo || atual !== pedido) {
            return;
          }

          const respostaDoDetalhe = await fetch(
            caminhoDoDetalheDaEtapa(candidata.id),
            {
              cache: 'no-store',
              credentials: 'same-origin',
            },
          );
          if (!ativo || atual !== pedido) {
            return;
          }
          // Etapa fora da sessão (ou removida entre lista e detalhe):
          // ela não é a elegível — a seguinte é procurada sem expor
          // nenhum dado dela.
          if (respostaDoDetalhe.status === 404) {
            continue;
          }
          if (!respostaDoDetalhe.ok) {
            setEstado({
              estado: 'indisponivel',
              aoTentarNovamente: tentarNovamente,
            });
            return;
          }

          const dadosDoDetalhe: unknown = await respostaDoDetalhe
            .json()
            .catch(() => null);
          if (!ativo || atual !== pedido) {
            return;
          }

          let detalhe: DetalheDaEtapaDoAtleta;
          try {
            detalhe = lerDetalheDoAtleta(dadosDoDetalhe);
          } catch {
            setEstado({
              estado: 'indisponivel',
              aoTentarNovamente: tentarNovamente,
            });
            return;
          }

          if (detalhe.etapa.id !== candidata.id) {
            setEstado({
              estado: 'indisponivel',
              aoTentarNovamente: tentarNovamente,
            });
            return;
          }
          if (
            categoriaAutorizada &&
            detalhe.etapa.categoria !== categoriaAutorizada
          ) {
            continue;
          }
          // Decisão final da API: fechou entre a lista e o detalhe,
          // procura-se a seguinte elegível em vez de exibir esta.
          if (!disponibilidadeEstaAberta(detalhe, new Date())) {
            continue;
          }

          setEstado({
            estado: 'disponivel',
            dados: comoEtapaDoInicio(detalhe),
          });
          return;
        }

        // Nenhuma candidata confirmada aberta no detalhe: ausência de
        // dados, não falha — o mesmo vazio da lista sem elegíveis.
        setEstado({ estado: 'vazio' });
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
  }, [tentarNovamente, categoriaAutorizada]);

  // O relógio local fecha a janela no instante exato do prazo da etapa
  // exibida: um timeout agendado para a fronteira, em vez de esperar o
  // próximo evento de janela (padrão de A15/A17). Ao disparar, `agora`
  // avança e o efeito reagenda apenas se o prazo ainda estiver por vir
  // (inclusive no teto de um timeout para prazos muito distantes);
  // vencido, o card com os dados vencidos sai de tela e a leitura é
  // reconsultada para a próxima etapa efetivamente aberta ou o vazio.
  // A limpeza cancela o timeout ao trocar a etapa exibida ou desmontar.
  useEffect(() => {
    if (estado.estado !== 'disponivel') {
      return;
    }
    const prazo = Date.parse(estado.dados.prazo);
    if (!Number.isFinite(prazo)) {
      return;
    }
    const restante = prazo - Date.now();
    const limiteDoTimeout = 2_147_483_647;
    const temporizador = window.setTimeout(() => {
      if (Date.now() >= prazo) {
        tentarNovamente();
      } else {
        setAgora(new Date());
      }
    }, Math.max(0, Math.min(restante, limiteDoTimeout)));
    return () => {
      window.clearTimeout(temporizador);
    };
  }, [estado, agora, tentarNovamente]);

  return estado;
}
