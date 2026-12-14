'use client';

import { useRef, useState } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import {
  AUDIENCIA_GERAL,
  ContratoInvalido,
  ehRespostaDePerdaDeAcesso,
  lerEvento,
  lerRespostaDeErro,
  rotuloDoTipo,
  type EventoDoAdmin,
  type ResultadoDaMutacaoDeEvento,
} from './agenda-admin-api';
import { formatarDataEHoraDoEvento } from './formato';

// Confirmação explícita do cancelamento de uma ocorrência em B08. A revisão
// capturada na abertura vai no POST /cancelamento; depois do sucesso a
// ocorrência permanece na gestão marcada como cancelada e as demais
// ocorrências da série continuam disponíveis. Conflito, ocorrência sumida
// ou estado que já não admite o cancelamento param a confirmação e pedem
// a atualização, sem repetir a mutação sozinhos.

type Props = {
  categorias: readonly { id: string; nome: string }[];
  evento: EventoDoAdmin;
  aoFechar: () => void;
  aoAtualizar: () => void;
  aoConcluir: (resultado: ResultadoDaMutacaoDeEvento) => void;
  aoPerderAcesso: (status: number) => void;
};

const MENSAGEM_DE_CONFLITO =
  'O evento mudou desde a abertura da confirmação. Atualize o evento para ver a revisão atual antes de cancelar de novo.';
const MENSAGEM_NAO_ENCONTRADO =
  'O evento não foi encontrado. Atualize a lista para ver os eventos atuais.';
const MENSAGEM_ALTERACAO_NAO_PERMITIDA =
  'Este evento não pode ser cancelado neste estado. Atualize o evento para ver o estado atual.';

export function ConfirmacaoDeCancelamento({
  categorias,
  evento,
  aoFechar,
  aoAtualizar,
  aoConcluir,
  aoPerderAcesso,
}: Props) {
  const [revisaoCapturada] = useState(() => evento.revisao);
  const [erro, setErro] = useState<string | null>(null);
  const [precisaAtualizar, setPrecisaAtualizar] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // Trava síncrona como a do formulário: dois cliques no mesmo tick
  // enxergam o mesmo estado antes do render, então a referência — erguida
  // antes do await e liberada só no fim — é quem barra o segundo POST
  // concorrente.
  const envioEmAndamento = useRef(false);

  const audiencia =
    evento.categoriaId === AUDIENCIA_GERAL
      ? 'Todas as categorias'
      : (categorias.find((categoria) => categoria.id === evento.categoriaId)
          ?.nome ?? evento.categoriaId);
  const dataEHora = formatarDataEHoraDoEvento(evento.inicio);

  // Saída comum do Voltar, do Escape, do backdrop e do X da folha: com
  // conflito ou pendência acionável, fechar relê a lista de imediato, sem
  // reenviar o cancelamento; sem pendência, fechar basta. Em envio, nada fecha.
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
        `/api/admin/agenda/eventos/${encodeURIComponent(evento.id)}/cancelamento`,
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
          setErro(MENSAGEM_NAO_ENCONTRADO);
          return;
        }
        if (resposta.status === 403) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_ALTERACAO_NAO_PERMITIDA);
          return;
        }
        setErro('Não foi possível cancelar o evento. Tente novamente.');
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;
      let cancelado: EventoDoAdmin;
      try {
        cancelado = lerEvento(dados);
      } catch (falha) {
        if (falha instanceof ContratoInvalido) {
          setErro('A resposta do servidor não pôde ser lida. Tente novamente.');
          return;
        }
        throw falha;
      }
      if (cancelado.id !== evento.id || cancelado.canceladoEm === null) {
        setPrecisaAtualizar(true);
        setErro(MENSAGEM_DE_CONFLITO);
        return;
      }
      aoConcluir({ tipo: 'cancelado', evento: cancelado });
    } catch {
      setErro('Não foi possível cancelar o evento. Tente novamente.');
    } finally {
      envioEmAndamento.current = false;
      setEnviando(false);
    }
  }

  return (
    <BottomSheet aberto titulo="Cancelar evento" aoFechar={fechar}>
      <div className="flex flex-col gap-space-3">
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Cancelar o evento{' '}
          <strong className="text-on-surface">{evento.titulo}</strong>?
        </p>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Somente esta ocorrência é cancelada; as outras ocorrências da série
          continuam na agenda. Os atletas atingidos recebem um aviso na Central
          de Notificações. Esta ação não pode ser desfeita.
        </p>
        <p className="font-body text-body-sm text-on-surface-variant">
          {rotuloDoTipo(evento.tipo)}
          {dataEHora !== null ? ` · ${dataEHora}` : ''} · {evento.local} ·{' '}
          {audiencia}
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
            Atualizar evento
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
            Cancelar evento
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
