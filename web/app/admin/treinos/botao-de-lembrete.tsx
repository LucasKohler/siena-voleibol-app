'use client';

import { useEffect, useRef, useState } from 'react';
import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';
import {
  enviarLembreteManual,
  type ResultadoDoLembreteManual,
} from './lembrete-manual-api';

// CTA do disparo manual de B03 (D4). A ação só agenda push: a mensagem de
// sucesso informa os atletas contemplados pelo agendamento, não uma entrega
// confirmada nem a exibição no aparelho. O treino e a categoria ficam presos à
// seleção que originou a requisição; a página remonta este componente ao trocar
// de sessão e a resposta antiga é descartada mesmo que chegue depois. O 409 de
// prazo vale para o horário/revisão que originou o POST: uma leitura posterior
// do mesmo ID com nova revisão e janela aberta libera a ação.

type Feedback =
  | { tipo: 'sucesso'; agendados: number }
  | { tipo: 'limite' }
  | { tipo: 'semElegiveis' }
  | { tipo: 'prazo'; versao: string }
  | { tipo: 'falha' };

type Props = {
  treinoId: string;
  categoria: string;
  revisao: number;
  inicio: string;
  pendentes: number;
  respostaAberta: boolean;
  aoPerderAcesso: (status: number) => void;
};

function rotuloDoBotao(
  pendentes: number,
  prazoEncerrado: boolean,
  jaUsado: boolean,
  enviando: boolean,
): string {
  if (enviando) {
    return 'Enviando lembrete…';
  }
  if (prazoEncerrado) {
    return 'Prazo de resposta encerrado';
  }
  if (jaUsado) {
    return 'Lembrete manual já usado';
  }
  if (pendentes === 0) {
    return 'Todos os atletas já responderam';
  }
  return pendentes === 1
    ? 'Lembrar 1 sem resposta por push'
    : `Lembrar ${pendentes} sem resposta por push`;
}

function mensagemDoFeedback(feedback: Feedback): string | null {
  switch (feedback.tipo) {
    case 'limite':
      return 'O lembrete manual deste treino já foi usado.';
    case 'semElegiveis':
      return 'Nenhum atleta pendente tem push elegível neste treino.';
    case 'prazo':
      return 'O prazo de resposta deste treino já encerrou.';
    case 'falha':
      return 'Não foi possível enviar o lembrete. Tente novamente.';
    case 'sucesso':
      return null;
  }
}

export function BotaoDeLembrete({
  treinoId,
  categoria,
  revisao,
  inicio,
  pendentes,
  respostaAberta,
  aoPerderAcesso,
}: Props) {
  const [enviando, setEnviando] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const montado = useRef(true);
  const emVoo = useRef(false);
  const selecaoAtual = useRef(`${categoria}\u0000${treinoId}`);

  useEffect(() => {
    montado.current = true;
    selecaoAtual.current = `${categoria}\u0000${treinoId}`;
    return () => {
      montado.current = false;
    };
  }, [categoria, treinoId]);

  // O 409 de prazo vale para o horário/revisão do POST, não para sempre. Uma
  // revalidação do mesmo ID com a revisão ou o início alterado e a janela
  // aberta libera a ação; enquanto o detalhe não mudou, o erro do servidor
  // prevalece mesmo que a última leitura ainda alegasse prazo aberto. Vaga
  // consumida e envio programado continuam presos ao ID, inclusive após editar.
  const versaoDaSessao = `${revisao}|${inicio}`;
  const prazoDoPost =
    feedback?.tipo === 'prazo' && feedback.versao === versaoDaSessao;
  const feedbackVisivel =
    feedback !== null && feedback.tipo === 'prazo' && !prazoDoPost
      ? null
      : feedback;
  const prazoEncerrado = !respostaAberta || prazoDoPost;
  const jaUsado = feedback?.tipo === 'limite';
  const bloqueado = enviando || prazoEncerrado || jaUsado || pendentes === 0;
  const rotulo = rotuloDoBotao(pendentes, prazoEncerrado, jaUsado, enviando);

  async function enviar() {
    if (emVoo.current || bloqueado) {
      return;
    }

    emVoo.current = true;
    const origem = selecaoAtual.current;
    const versaoDaOrigem = versaoDaSessao;
    setEnviando(true);
    setFeedback(null);

    try {
      const resultado: ResultadoDoLembreteManual = await enviarLembreteManual(
        treinoId,
        categoria,
      );

      if (!montado.current || selecaoAtual.current !== origem) {
        // A seleção mudou enquanto a chamada estava em voo; este resultado
        // pertence a outro treino e não altera a sessão exibida agora.
        return;
      }

      switch (resultado.tipo) {
        case 'agendado':
          setFeedback({ tipo: 'sucesso', agendados: resultado.agendados });
          return;
        case 'acesso':
          montado.current = false;
          aoPerderAcesso(resultado.status);
          return;
        case 'limite':
          setFeedback({ tipo: 'limite' });
          return;
        case 'semElegiveis':
          setFeedback({ tipo: 'semElegiveis' });
          return;
        case 'prazo':
          setFeedback({ tipo: 'prazo', versao: versaoDaOrigem });
          return;
        case 'falha':
          setFeedback({ tipo: 'falha' });
          return;
      }
    } catch {
      if (montado.current && selecaoAtual.current === origem) {
        setFeedback({ tipo: 'falha' });
      }
    } finally {
      emVoo.current = false;
      if (montado.current) {
        setEnviando(false);
      }
    }
  }

  if (feedback?.tipo === 'sucesso') {
    return (
      <section
        aria-label="Lembrete manual"
        className="flex flex-col gap-space-2 rounded-lg border border-outline bg-sucesso-suave p-space-4"
      >
        <div className="flex items-center gap-space-2 text-sucesso">
          <Icone nome="check_circle" className="text-[20px]" />
          <span className="font-label text-label-lg">Envio programado</span>
        </div>
        <p
          role="status"
          className="font-body text-body-sm text-sucesso text-pretty"
        >
          {feedback.agendados === 1
            ? 'Envio programado para 1 atleta.'
            : `Envio programado para ${feedback.agendados} atletas.`}
        </p>
      </section>
    );
  }

  const mensagem =
    feedbackVisivel === null ? null : mensagemDoFeedback(feedbackVisivel);

  return (
    <div className="flex flex-col gap-space-2">
      <Botao
        variante="primario"
        type="button"
        icone="notifications_active"
        carregando={enviando}
        disabled={bloqueado}
        onClick={() => void enviar()}
        className="w-full min-h-[52px] rounded-lg"
      >
        {rotulo}
      </Botao>
      {mensagem !== null && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800 text-pretty"
        >
          {mensagem}
        </p>
      )}
    </div>
  );
}
