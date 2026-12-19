'use client';

import { Icone } from '@/components/ui/icone';
import type { DetalheDoTreino, SessaoDeTreino } from './treino-admin-api';
import {
  formatarDataDoTreino,
  formatarHorario,
  formatarTextoDoPrazo,
  textoDosContadores,
} from './formato';

// Cartão de resumo de B03: o mesmo treino selecionado nas abas e na edição.
// Enquanto o detalhe não chega, o cartão mostra só o que a lista já confirmou,
// sem contadores inventados; a distribuição usa o elenco ativo devolvido pela
// API e a barra fica decorativa porque os números também são texto.

type Props = {
  sessao: SessaoDeTreino;
  detalhe: DetalheDoTreino | null;
  carregando: boolean;
  agora: Date;
  aoEditar: () => void;
};

export function ResumoDoTreino({
  sessao,
  detalhe,
  carregando,
  agora,
  aoEditar,
}: Props) {
  const data = formatarDataDoTreino(sessao.inicio, agora);
  const horario = formatarHorario(sessao.inicio, sessao.fim);
  const totais = detalhe?.totais ?? null;
  const proporcaoVao =
    totais !== null && totais.total > 0
      ? (totais.going / totais.total) * 100
      : 0;
  const proporcaoAusente =
    totais !== null && totais.total > 0
      ? (totais.absent / totais.total) * 100
      : 0;

  return (
    <section
      aria-label="Resumo do treino"
      className="flex flex-col gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4 shadow-sm"
    >
      <div className="flex items-start justify-between gap-space-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          {data !== null && (
            <span className="font-label text-label-sm uppercase text-carmim-600 tabular-nums">
              {data}
            </span>
          )}
          <h2 className="font-headline text-headline-md text-on-surface">
            {sessao.titulo}
          </h2>
          <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
            {[horario, sessao.local].filter(Boolean).join(' · ')}
          </span>
          {sessao.observacoes !== null && (
            <span className="font-body text-body-sm text-on-surface-variant text-pretty">
              {sessao.observacoes}
            </span>
          )}
        </div>
        <button
          type="button"
          aria-label="Editar treino"
          onClick={aoEditar}
          className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-container-low text-on-surface"
        >
          <Icone nome="edit" className="text-[18px]" />
        </button>
      </div>

      {detalhe === null ? (
        carregando && (
          <p
            role="status"
            className="font-body text-body-sm text-on-surface-variant"
          >
            Carregando o acompanhamento…
          </p>
        )
      ) : (
        <>
          <div
            aria-hidden="true"
            className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-surface-container-low"
          >
            <div
              className="h-full rounded-full bg-sucesso"
              style={{ width: `${proporcaoVao}%` }}
            />
            <div
              className="h-full rounded-full bg-carmim-600"
              style={{ width: `${proporcaoAusente}%` }}
            />
          </div>
          <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
            {textoDosContadores(detalhe.totais)}
          </span>
          <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
            {formatarTextoDoPrazo(
              detalhe.prazoResposta,
              detalhe.respostaAberta,
              agora,
            )}
          </span>
        </>
      )}
    </section>
  );
}
