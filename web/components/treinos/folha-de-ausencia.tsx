'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import { cx } from '@/lib/cx';
import { formatarResumoDoTreino } from './formato';
import {
  MOTIVOS_DA_AUSENCIA,
  type MotivoDaAusencia,
  type SessaoDeTreino,
} from './treino-api';

export type ResultadoDoEnvio =
  | 'ok'
  | 'conflito'
  | 'prazo'
  | 'sessao'
  | 'erro';

type Props = {
  aberta: boolean;
  treino: SessaoDeTreino | null;
  podeResponder: boolean;
  aoFechar: () => void;
  aoEnviar: (
    motivo: MotivoDaAusencia,
    observacao: string | null,
  ) => Promise<ResultadoDoEnvio>;
};

// A14 como bottom sheet de A13 (screens/a14-treino-ausencia/TreinoAusencia.html
// e D2). Abre sempre sem motivo selecionado; o envio exige um motivo válido e
// só fecha depois da confirmação da API. Cancelar preserva a resposta atual e
// devolve o foco ao abridor pelo BottomSheet.
export function FolhaDeAusencia({
  aberta,
  treino,
  podeResponder,
  aoFechar,
  aoEnviar,
}: Props) {
  const [motivo, setMotivo] = useState<MotivoDaAusencia | null>(null);
  const [observacao, setObservacao] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const primeiroChip = useRef<HTMLButtonElement | null>(null);
  const idDoErro = useId();
  const idDaObservacao = useId();

  function fecharSePuder() {
    if (!enviando) {
      aoFechar();
    }
  }

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando) {
      return;
    }

    if (!podeResponder) {
      setErro('O prazo para responder terminou.');
      return;
    }

    if (motivo === null) {
      setErro('Escolha um motivo para justificar a ausência.');
      primeiroChip.current?.focus();
      return;
    }

    setErro(null);
    setEnviando(true);
    const texto = observacao.trim();

    try {
      const resultado = await aoEnviar(
        motivo,
        texto === '' ? null : texto,
      );
      if (resultado === 'ok') {
        // A página fecha a folha só depois da confirmação e devolve o foco ao
        // status da resposta.
        return;
      }

      setEnviando(false);
      if (resultado === 'conflito') {
        setErro(
          'Sua resposta mudou em outro dispositivo. Confira os dados e tente de novo.',
        );
      } else if (resultado === 'prazo') {
        setErro('O prazo para responder terminou.');
      } else if (resultado === 'sessao') {
        setErro('Sua sessão expirou. Entre novamente.');
      } else {
        setErro('Não foi possível enviar sua justificativa. Tente de novo.');
      }
    } catch {
      setEnviando(false);
      setErro('Não foi possível enviar sua justificativa. Tente de novo.');
    }
  }

  const resumo =
    treino === null ? null : formatarResumoDoTreino(treino.inicio);

  return (
    <BottomSheet
      aberto={aberta && treino !== null}
      titulo="Justificar ausência"
      aoFechar={fecharSePuder}
    >
      {treino !== null && (
        <form onSubmit={enviar} className="flex flex-col gap-space-4">
          {resumo !== null && (
            <p className="-mt-space-6 font-body text-body-sm tabular-nums text-on-surface-variant">
              {resumo}
            </p>
          )}

          <fieldset
            className="flex flex-col gap-space-2"
            aria-describedby={erro !== null ? idDoErro : undefined}
          >
            <legend className="font-label text-label-lg text-on-surface">
              Motivo
            </legend>
            <div className="flex flex-wrap gap-space-2">
              {MOTIVOS_DA_AUSENCIA.map((item, indice) => {
                const ativo = motivo === item.valor;
                return (
                  <button
                    key={item.valor}
                    ref={indice === 0 ? primeiroChip : undefined}
                    type="button"
                    aria-pressed={ativo}
                    aria-label={item.rotulo}
                    onClick={() => {
                      setMotivo(item.valor);
                      setErro(null);
                    }}
                    className={cx(
                      'siena-press min-h-[40px] rounded-full px-space-4 font-label text-label-lg',
                      ativo
                        ? 'border-2 border-carmim-600 bg-carmim-100 text-carmim-600'
                        : 'border border-outline bg-surface-container text-on-surface',
                    )}
                  >
                    {item.rotulo}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="flex flex-col gap-space-2">
            <label
              htmlFor={idDaObservacao}
              className="font-label text-label-lg text-on-surface"
            >
              Detalhes (opcional)
            </label>
            <div className="rounded-lg border border-outline bg-surface-container p-space-3 transition-colors duration-micro focus-within:border-carmim-600">
              <textarea
                id={idDaObservacao}
                rows={3}
                maxLength={140}
                value={observacao}
                onChange={(evento) => setObservacao(evento.target.value)}
                className="w-full resize-none border-0 bg-transparent p-0 font-body text-body-lg text-on-surface focus:ring-0 focus:outline-none"
              />
              <div className="text-right font-body text-[12px] tabular-nums text-on-surface-variant">
                {observacao.length}/140
              </div>
            </div>
          </div>

          {!podeResponder && (
            <p
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              O prazo para responder terminou.
            </p>
          )}

          {erro !== null && (
            <p
              id={idDoErro}
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              {erro}
            </p>
          )}

          <Botao
            variante="primario"
            formato="bloco"
            type="submit"
            icone="send"
            carregando={enviando}
            disabled={!podeResponder}
            className="min-h-[52px] w-full px-space-5"
          >
            {enviando ? 'Enviando…' : 'Enviar justificativa'}
          </Botao>

          <p className="text-center font-body text-body-sm text-on-surface-variant">
            A comissão vê sua justificativa e o motivo.
          </p>
        </form>
      )}
    </BottomSheet>
  );
}
