import type { RefObject } from 'react';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import {
  formatarDataLonga,
  formatarHorario,
  formatarTextoDoPrazo,
} from './formato';
import {
  rotuloDoMotivo,
  type RespostaDoTreino,
  type SessaoDeTreino,
} from './treino-api';

type EstadoDeGravacao = 'going' | 'absent' | 'pending' | null;

type Props = {
  treino: SessaoDeTreino;
  resposta: RespostaDoTreino;
  prazoResposta: string;
  agora: Date;
  aberta: boolean;
  salvando: EstadoDeGravacao;
  erro: string | null;
  statusRef: RefObject<HTMLParagraphElement | null>;
  aoConfirmar: () => void;
  aoAbrirAusencia: () => void;
  aoDesfazer: () => void;
  aoRevisarAusencia: () => void;
};

// Cartão do treino de A13 (screens/a13-treino-presenca/TreinoPresenca.html e
// D2). A resposta do titular decide as ações: "Eu vou" grava em um toque,
// "Não vou" abre A14, e depois de confirmado o atleta ainda pode alterar
// enquanto a janela estiver aberta. Nada é exibido além dos dados da sessão e
// da resposta atual; o prazo é sempre comparado com o relógio e com o estado
// devolvido pelo servidor.
export function CartaoDoTreino({
  treino,
  resposta,
  prazoResposta,
  agora,
  aberta,
  salvando,
  erro,
  statusRef,
  aoConfirmar,
  aoAbrirAusencia,
  aoDesfazer,
  aoRevisarAusencia,
}: Props) {
  const dataLonga = formatarDataLonga(treino.inicio);
  const horario = formatarHorario(treino.inicio, treino.fim);
  const ocupado = salvando !== null;
  const alterando = salvando === 'pending';
  const confirmando = salvando === 'going';

  return (
    <section
      aria-label="Treino selecionado"
      className="flex flex-col gap-space-3 rounded-xl border border-outline bg-surface-container p-space-5"
    >
      {dataLonga !== null && (
        <span className="font-label text-label-sm uppercase text-carmim-600">
          {dataLonga}
        </span>
      )}
      <h2 className="font-headline text-headline-md text-on-surface">
        {treino.titulo}
      </h2>

      <div className="flex flex-col gap-1.5 text-on-surface-variant">
        {horario !== null && (
          <span className="flex items-center gap-space-2">
            <Icone nome="schedule" className="text-[18px]" />
            <span className="font-body text-body-lg tabular-nums text-on-surface">
              {horario}
            </span>
          </span>
        )}
        <span className="flex items-center gap-space-2">
          <Icone nome="location_on" className="text-[18px]" />
          <span className="font-body text-body-lg text-on-surface">
            {treino.local}
          </span>
        </span>
      </div>

      {treino.observacoes !== null && (
        <p className="text-pretty font-body text-body-lg text-on-surface-variant">
          {treino.observacoes}
        </p>
      )}

      <p
        className={cx(
          'flex items-center gap-space-2 font-label text-label-lg tabular-nums',
          aberta ? 'text-atencao' : 'text-on-surface-variant',
        )}
      >
        <Icone nome="schedule" className="text-[18px]" />
        {aberta
          ? formatarTextoDoPrazo(prazoResposta, agora)
          : 'Prazo encerrado'}
      </p>

      {resposta.estado === 'pending' && (
        <div className="grid grid-cols-2 gap-space-3 pt-space-1">
          <button
            type="button"
            onClick={aoConfirmar}
            disabled={!aberta || ocupado}
            aria-busy={confirmando || undefined}
            className="siena-press flex min-h-[48px] items-center justify-center gap-space-2 rounded bg-sucesso px-space-4 font-label text-[15px] text-on-sucesso disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Icone
              nome={confirmando ? 'progress_activity' : 'check'}
              className={cx('text-[20px]', confirmando && 'animate-spin')}
            />
            {confirmando ? 'Confirmando…' : 'Eu vou'}
          </button>
          <button
            type="button"
            onClick={aoAbrirAusencia}
            disabled={!aberta || ocupado}
            className="siena-press flex min-h-[48px] items-center justify-center gap-space-2 rounded border border-carmim-200 bg-surface-container px-space-4 font-label text-[15px] text-carmim-600 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Icone nome="close" className="text-[20px]" />
            Não vou
          </button>
        </div>
      )}

      {resposta.estado === 'going' && (
        <div className="flex items-center justify-between gap-space-3">
          <p
            ref={statusRef}
            tabIndex={-1}
            role="status"
            data-status-resposta="going"
            className="inline-flex min-h-[40px] items-center gap-space-2 rounded-full bg-sucesso-suave px-space-4 font-label text-label-lg text-sucesso focus:outline-2 focus:-outline-offset-2 focus:outline-carmim-600"
          >
            <Icone nome="check_circle" className="text-[20px]" />
            Confirmado
          </p>
          {aberta && (
            <button
              type="button"
              onClick={aoDesfazer}
              disabled={ocupado}
              aria-busy={alterando || undefined}
              className="siena-press min-h-[44px] font-label text-label-lg text-carmim-600 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {alterando ? 'Alterando…' : 'Alterar resposta'}
            </button>
          )}
        </div>
      )}

      {resposta.estado === 'absent' && (
        <div className="flex flex-col gap-space-2">
          <div className="flex items-center justify-between gap-space-3">
            <p
              ref={statusRef}
              tabIndex={-1}
              role="status"
              data-status-resposta="absent"
              className="inline-flex min-h-[40px] items-center gap-space-2 rounded-full bg-surface-container-low px-space-4 font-label text-label-lg text-on-surface-variant focus:outline-2 focus:-outline-offset-2 focus:outline-carmim-600"
            >
              <Icone nome="event_busy" className="text-[20px]" />
              Não vou
            </p>
            {aberta && (
              <button
                type="button"
                onClick={aoRevisarAusencia}
                disabled={ocupado}
                className="siena-press min-h-[44px] font-label text-label-lg text-carmim-600 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Revisar justificativa
              </button>
            )}
          </div>

          {resposta.motivo !== null && (
            <p className="text-pretty font-body text-body-sm text-on-surface-variant">
              Justificativa: {rotuloDoMotivo(resposta.motivo)}
              {resposta.observacao !== null
                ? ` · ${resposta.observacao}`
                : ''}
            </p>
          )}

          {aberta && (
            <button
              type="button"
              onClick={aoConfirmar}
              disabled={ocupado}
              aria-busy={confirmando || undefined}
              className="siena-press min-h-[44px] rounded border border-outline bg-surface-container px-space-4 font-label text-label-lg text-on-surface disabled:cursor-not-allowed disabled:opacity-60"
            >
              {confirmando ? 'Alterando…' : 'Mudar para Eu vou'}
            </button>
          )}
        </div>
      )}

      {erro !== null && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {erro}
        </p>
      )}
    </section>
  );
}
