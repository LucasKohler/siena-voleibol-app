'use client';

import { useRef, useState } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import {
  ContratoInvalido,
  GRUPOS_DAS_POSICOES,
  ehRespostaDePerdaDeAcesso,
  lerRespostaDeErro,
  type EstadoEfetivoDaEtapa,
  type EtapaDoAdmin,
} from '../etapas/etapa-admin-api';
import {
  lerListaPublicada,
  mesmaSelecaoDePublicacao,
  payloadDePublicacao,
  type ConvocadoParaPublicacao,
  type ResultadoDaPublicacao,
  type SelecionadoConfirmadoDaPublicacao,
} from './convocacao-admin-api';

// Confirmação explícita da publicação de B05. A seleção, a revisão e a
// etapa são capturadas na abertura e são exatamente o payload do POST
// /api/admin/etapas/{id}/publicacao: se a etapa, a revisão ou os
// convocados selecionados mudarem com a confirmação aberta (inclusive
// durante uma revalidação), o envio é bloqueado, a montagem é atualizada
// e uma nova confirmação é exigida — nunca se envia uma seleção diferente
// da exibida. Conflito de revisão, elegibilidade alterada ou estado que
// já não aguarda a lista param a confirmação do mesmo jeito. Erro de rede,
// 5xx ou resposta ilegível têm resultado incerto: a tela oferece consultar
// o estado atual, sem afirmar que nada foi gravado. Sem repetição
// automática de envio. Dispensar com qualquer pendência de releitura —
// pelo Voltar, pelo Escape ou pelo backdrop — relê etapa e montagem em
// vez de só fechar, para o CTA não reabrir sobre uma leitura vencida.

type Props = {
  categoria: string;
  nomeDaCategoria: string;
  /** Etapa capturada na abertura da confirmação. */
  etapa: EtapaDoAdmin;
  /** Convocados exibidos na abertura, com nome, na ordem dos grupos. */
  convocados: readonly SelecionadoConfirmadoDaPublicacao[];
  /** Recorte vigente enquanto a confirmação está aberta. */
  categoriaAtual: string | null;
  etapaAtual: EtapaDoAdmin | null;
  estadoEfetivoAtual: EstadoEfetivoDaEtapa | null;
  /**
   * Payload da seleção vigente sobre a última leitura válida; null
   * enquanto a seleção está sendo revalidada, com erro ou sem montagem.
   */
  convocadosAtuais: readonly ConvocadoParaPublicacao[] | null;
  /**
   * Falha assentada da releitura da etapa ou dos candidatos. False
   * enquanto qualquer uma das leituras ainda está em andamento, para a
   * tela distinguir erro de leitura em curso.
   */
  leituraComErro: boolean;
  aoFechar: () => void;
  /** Relê etapa e montagem antes de uma nova confirmação. */
  aoAtualizar: () => void;
  aoConcluir: (resultado: ResultadoDaPublicacao) => void;
  aoPerderAcesso: (status: number) => void;
};

const MENSAGEM_DE_CONFLITO =
  'A etapa mudou desde a abertura da confirmação. Atualize a montagem para ver a revisão atual antes de publicar de novo.';
const MENSAGEM_DE_MONTAGEM_MUDOU =
  'A etapa, a revisão ou os convocados selecionados mudaram desde a abertura da confirmação. Atualize a montagem para conferir a seleção atual antes de publicar.';
const MENSAGEM_NAO_ENCONTRADA =
  'A etapa não foi encontrada nesta categoria. Atualize a montagem para ver as etapas atuais.';
const MENSAGEM_ALTERACAO_NAO_PERMITIDA =
  'Esta etapa não está aguardando a lista neste momento. Atualize a montagem para ver o estado atual antes de publicar.';
const MENSAGEM_DE_ELEGIBILIDADE =
  'A seleção não pôde ser publicada porque a elegibilidade dos convocados ou as vagas mudaram. Atualize a montagem e confira os convocados de novo antes de publicar.';
const MENSAGEM_DE_ERRO_INCERTO =
  'Não foi possível confirmar a publicação. A lista pode ter sido gravada; consulte o estado atual antes de tentar de novo.';
const MENSAGEM_DE_ERRO_DE_LEITURA =
  'Não foi possível reler a etapa e os convocados. Atualize a montagem para conferir a seleção atual antes de publicar.';

function rotuloDoGrupo(valor: string): string {
  return (
    GRUPOS_DAS_POSICOES.find((grupo) => grupo.valor === valor)?.rotulo ?? valor
  );
}

export function ConfirmacaoDePublicacao({
  categoria,
  nomeDaCategoria,
  etapa,
  convocados,
  categoriaAtual,
  etapaAtual,
  estadoEfetivoAtual,
  convocadosAtuais,
  leituraComErro,
  aoFechar,
  aoAtualizar,
  aoConcluir,
  aoPerderAcesso,
}: Props) {
  const [erro, setErro] = useState<string | null>(null);
  const [precisaAtualizar, setPrecisaAtualizar] = useState(false);
  const [resultadoIncerto, setResultadoIncerto] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // Trava síncrona contra envio duplo: o segundo clique no mesmo tick não
  // passa pela guarda de estado, que só vale depois do render.
  const enviandoRef = useRef(false);

  const payload = payloadDePublicacao(convocados);

  const etapaConfere =
    etapaAtual !== null &&
    etapaAtual.id === etapa.id &&
    etapaAtual.categoria === categoria &&
    etapaAtual.revisao === etapa.revisao;
  const etapaOuCategoriaMudou =
    categoriaAtual !== categoria ||
    !etapaConfere ||
    estadoEfetivoAtual !== 'aguardando_lista';
  const leituraPendente = convocadosAtuais === null;
  const selecaoMudou =
    !leituraPendente &&
    !mesmaSelecaoDePublicacao(payload, convocadosAtuais);
  const montagemMudou =
    etapaOuCategoriaMudou || leituraPendente || selecaoMudou || leituraComErro;
  const mudouDeFato = etapaOuCategoriaMudou || selecaoMudou;
  const precisaAtualizarAgora =
    precisaAtualizar || mudouDeFato || leituraComErro;
  const textoDoErro =
    erro ??
    (leituraComErro
      ? MENSAGEM_DE_ERRO_DE_LEITURA
      : mudouDeFato && !resultadoIncerto
        ? MENSAGEM_DE_MONTAGEM_MUDOU
        : null);

  function fechar() {
    if (enviandoRef.current) {
      return;
    }
    // Voltar, Escape e backdrop passam todos por aqui: com resultado
    // incerto, conflito, recusa ou leitura assentada em erro, dispensar
    // fecha e dispara a releitura autoritativa — o CTA só volta a
    // aceitar uma nova confirmação depois dela, nunca sobre o retrato
    // anterior ao POST. Sem essa pendência, fechar basta e nada é relido.
    if (resultadoIncerto || precisaAtualizarAgora) {
      aoAtualizar();
      return;
    }
    aoFechar();
  }

  async function confirmar() {
    if (enviandoRef.current || precisaAtualizar || resultadoIncerto) {
      return;
    }
    // Última conferência com os valores do render vigente: uma leitura
    // ainda não válida só bloqueia o envio; uma mudança de fato da
    // montagem desde a abertura atualiza a tela e exige nova
    // confirmação, sem POST.
    if (montagemMudou) {
      if (mudouDeFato) {
        setPrecisaAtualizar(true);
        setErro(MENSAGEM_DE_MONTAGEM_MUDOU);
      }
      return;
    }

    enviandoRef.current = true;
    setEnviando(true);
    setErro(null);

    try {
      const resposta = await fetch(
        `/api/admin/etapas/${encodeURIComponent(etapa.id)}/publicacao`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revisao: etapa.revisao, convocados: payload }),
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );

      if (!resposta.ok) {
        const erroApi = await lerRespostaDeErro(resposta);
        if (ehRespostaDePerdaDeAcesso(resposta.status, erroApi)) {
          aoPerderAcesso(resposta.status);
          return;
        }
        if (resposta.status === 409) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_DE_CONFLITO);
          return;
        }
        if (resposta.status === 404) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_NAO_ENCONTRADA);
          return;
        }
        if (resposta.status === 403) {
          // Não é perda de papel (tratada acima): a etapa já não permite
          // publicar neste estado, p.ex. prazo ainda aberto ou lista já
          // publicada por outra operação. A API é a autoridade final.
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_ALTERACAO_NAO_PERMITIDA);
          return;
        }
        if (resposta.status === 400 || resposta.status === 422) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_DE_ELEGIBILIDADE);
          return;
        }
        if (resposta.status >= 500) {
          setResultadoIncerto(true);
          setErro(MENSAGEM_DE_ERRO_INCERTO);
          return;
        }
        setErro('Não foi possível publicar a convocação. Tente novamente.');
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;
      let lista: { etapa: EtapaDoAdmin; convocados: ResultadoDaPublicacao['convocados'] };
      try {
        lista = lerListaPublicada(dados);
      } catch (falha) {
        if (falha instanceof ContratoInvalido) {
          // Publicação aceita com resposta ilegível: o resultado é
          // incerto e o caminho é reler o estado, nunca republicar.
          setResultadoIncerto(true);
          setErro(MENSAGEM_DE_ERRO_INCERTO);
          return;
        }
        throw falha;
      }
      const listaConfere =
        lista.etapa.id === etapa.id &&
        lista.etapa.categoria === categoria &&
        lista.etapa.estado === 'published' &&
        lista.etapa.revisao > etapa.revisao &&
        mesmaSelecaoDePublicacao(
          payload,
          lista.convocados.map((convocado) => ({
            atleta_id: convocado.id,
            grupo: convocado.grupo,
          })),
        );
      if (!listaConfere) {
        setResultadoIncerto(true);
        setErro(MENSAGEM_DE_ERRO_INCERTO);
        return;
      }
      aoConcluir({ categoria, etapa: lista.etapa, convocados: lista.convocados });
    } catch {
      // Falha de rede depois do envio: a gravação pode ter acontecido.
      setResultadoIncerto(true);
      setErro(MENSAGEM_DE_ERRO_INCERTO);
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
    }
  }

  return (
    <BottomSheet aberto titulo="Publicar convocação" aoFechar={fechar}>
      <div className="flex flex-col gap-space-3">
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Publicar a lista da etapa{' '}
          <strong className="text-on-surface">{etapa.titulo}</strong>?
        </p>
        <p className="font-body text-body-sm text-on-surface-variant">
          Categoria: <strong className="text-on-surface">{nomeDaCategoria}</strong>
        </p>

        <section
          aria-label="Convocados selecionados para publicação"
          className="flex flex-col gap-space-2"
        >
          <h3 className="font-title text-title-lg text-on-surface">
            {payload.length === 0
              ? 'Nenhum convocado selecionado'
              : payload.length === 1
                ? '1 convocado selecionado'
                : `${payload.length} convocados selecionados`}
          </h3>
          {payload.length === 0 ? (
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              A lista oficial será publicada vazia e ninguém será convocado
              para esta etapa.
            </p>
          ) : (
            <>
              <ul className="flex flex-col gap-space-1">
                {convocados.map((convocado) => (
                  <li
                    key={convocado.atleta_id}
                    className="font-body text-body-lg text-on-surface-variant"
                  >
                    <strong className="font-title text-on-surface">
                      {convocado.nome}
                    </strong>{' '}
                    · {rotuloDoGrupo(convocado.grupo)}
                  </li>
                ))}
              </ul>
              <p className="font-body text-body-sm text-on-surface-variant text-pretty">
                A lista publicada não pode ser alterada aqui.
              </p>
            </>
          )}
        </section>

        {textoDoErro !== null && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {textoDoErro}
          </p>
        )}

        {leituraPendente &&
          !leituraComErro &&
          !resultadoIncerto &&
          !mudouDeFato && (
          <p
            role="status"
            className="font-body text-body-sm text-on-surface-variant"
          >
            Atualizando os convocados… aguarde a leitura atual para publicar.
          </p>
        )}

        {resultadoIncerto ? (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoAtualizar}
            className="w-full min-h-[52px] rounded-lg"
          >
            Consultar estado atual
          </Botao>
        ) : precisaAtualizarAgora ? (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoAtualizar}
            className="w-full min-h-[52px] rounded-lg"
          >
            Atualizar montagem
          </Botao>
        ) : (
          <Botao
            variante="primario"
            type="button"
            icone="campaign"
            carregando={enviando}
            disabled={leituraPendente}
            onClick={confirmar}
            className="w-full min-h-[52px] rounded-lg"
          >
            Publicar convocação
          </Botao>
        )}

        <Botao
          variante="fantasma"
          type="button"
          onClick={fechar}
          disabled={enviando}
          className="w-full min-h-[52px] rounded-lg"
        >
          Voltar
        </Botao>
      </div>
    </BottomSheet>
  );
}
