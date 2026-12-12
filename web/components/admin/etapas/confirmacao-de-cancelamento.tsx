'use client';

import { useRef, useState } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import {
  ContratoInvalido,
  ehRespostaDePerdaDeAcesso,
  lerEtapa,
  lerRespostaDeErro,
  type EtapaDoAdmin,
  type ResultadoDaMutacaoDeEtapa,
} from './etapa-admin-api';

// Confirmação explícita do cancelamento de B04. A revisão capturada na
// abertura vai no POST /cancelamento; depois do sucesso a etapa permanece na
// lista e no detalhe como cancelada, com o histórico preservado. Conflito,
// etapa sumida ou estado que já não admite o cancelamento param a confirmação
// e pedem a atualização, sem repetir a mutação sozinhos.

type Props = {
  categoria: string;
  nomeDaCategoria: string;
  etapa: EtapaDoAdmin;
  aoFechar: () => void;
  aoAtualizar: () => void;
  aoConcluir: (resultado: ResultadoDaMutacaoDeEtapa) => void;
  aoPerderAcesso: (status: number) => void;
};

const MENSAGEM_DE_CONFLITO =
  'A etapa mudou desde a abertura da confirmação. Atualize a etapa para ver a revisão atual antes de cancelar de novo.';
const MENSAGEM_NAO_ENCONTRADA =
  'A etapa não foi encontrada nesta categoria. Atualize a lista para ver as etapas atuais.';
const MENSAGEM_ALTERACAO_NAO_PERMITIDA =
  'Esta etapa não pode ser cancelada neste estado. Atualize a etapa para ver o estado atual.';

export function ConfirmacaoDeCancelamento({
  categoria,
  nomeDaCategoria,
  etapa,
  aoFechar,
  aoAtualizar,
  aoConcluir,
  aoPerderAcesso,
}: Props) {
  const [revisaoCapturada] = useState(() => etapa.revisao);
  const [erro, setErro] = useState<string | null>(null);
  const [precisaAtualizar, setPrecisaAtualizar] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // Trava síncrona como a do formulário: dois cliques no mesmo tick
  // enxergam o mesmo estado antes do render, então a referência —
  // erguida antes do await e liberada só no fim — é quem barra o
  // segundo POST concorrente.
  const envioEmAndamento = useRef(false);

  // Saída comum do Voltar, do Escape, do backdrop e do X da folha: com
  // conflito ou pendência acionável, fechar relê lista e detalhe de
  // imediato, sem reenviar o cancelamento; sem pendência, fechar basta.
  // Em envio, nada fecha.
  function fechar() {
    if (enviando || envioEmAndamento.current) {
      return;
    }
    if (precisaAtualizar) {
      aoAtualizar();
      return;
    }
    aoFechar();
  }

  async function confirmar() {
    if (enviando || envioEmAndamento.current || precisaAtualizar) {
      return;
    }
    envioEmAndamento.current = true;
    setEnviando(true);
    setErro(null);

    try {
      const resposta = await fetch(
        `/api/admin/etapas/${encodeURIComponent(etapa.id)}/cancelamento`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revisao: revisaoCapturada }),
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
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_ALTERACAO_NAO_PERMITIDA);
          return;
        }
        setErro('Não foi possível cancelar a etapa. Tente novamente.');
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;
      let atual: EtapaDoAdmin;
      try {
        atual = lerEtapa(dados);
      } catch (falha) {
        if (falha instanceof ContratoInvalido) {
          setErro('A resposta do servidor não pôde ser lida. Tente novamente.');
          return;
        }
        throw falha;
      }
      if (
        atual.categoria !== categoria ||
        atual.id !== etapa.id ||
        atual.estado !== 'cancelled'
      ) {
        setPrecisaAtualizar(true);
        setErro(MENSAGEM_DE_CONFLITO);
        return;
      }
      aoConcluir({ tipo: 'cancelada', categoria, etapa: atual });
    } catch {
      setErro('Não foi possível cancelar a etapa. Tente novamente.');
    } finally {
      envioEmAndamento.current = false;
      setEnviando(false);
    }
  }

  return (
    <BottomSheet
      aberto
      titulo="Cancelar etapa"
      aoFechar={fechar}
    >
      <div className="flex flex-col gap-space-3">
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Cancelar a etapa{' '}
          <strong className="text-on-surface">{etapa.titulo}</strong>?
        </p>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          A etapa fica cancelada e sai das projeções de aberta e da agenda,
          mas o registro é preservado. Esta ação não pode ser desfeita.
        </p>
        <p className="font-body text-body-sm text-on-surface-variant">
          Categoria:{' '}
          <strong className="text-on-surface">{nomeDaCategoria}</strong> · a
          categoria não muda depois da criação.
        </p>

        {erro !== null && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erro}
          </p>
        )}

        {precisaAtualizar ? (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoAtualizar}
            className="w-full rounded"
          >
            Atualizar etapa
          </Botao>
        ) : (
          <Botao
            variante="primario"
            type="button"
            icone="cancel"
            carregando={enviando}
            onClick={confirmar}
            className="w-full rounded"
          >
            Cancelar etapa
          </Botao>
        )}

        <Botao
          variante="fantasma"
          type="button"
          onClick={fechar}
          disabled={enviando}
          className="w-full rounded"
        >
          Voltar
        </Botao>
      </div>
    </BottomSheet>
  );
}
