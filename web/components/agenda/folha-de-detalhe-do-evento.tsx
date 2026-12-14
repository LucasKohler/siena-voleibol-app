'use client';

import { Botao } from '@/components/ui/botao';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Icone } from '@/components/ui/icone';
import type { DetalheDoEvento } from './agenda-do-atleta-api';
import {
  dataCivilDoInstante,
  diaDoInstante,
  horaDoInstante,
  rotuloCurtoDoDia,
  rotuloDaDataCivil,
  rotuloDoEvento,
} from './formato';

// Folha de detalhe de um evento do clube em A09: abre pelo item da lista ou
// pelo acesso direto /agenda?evento=<uuid>, sempre com o detalhe autorizado
// devolvido pela API. Fora do recorte, a API responde o mesmo 404 de um
// evento inexistente e a folha só diz que ele não está disponível — sem
// título, local ou qualquer dado do evento alheio.

export type EstadoDaFolha =
  | { tipo: 'carregando' }
  | { tipo: 'disponivel'; evento: DetalheDoEvento }
  | { tipo: 'indisponivel' }
  | { tipo: 'falha' };

type Props = {
  aberto: boolean;
  estado: EstadoDaFolha;
  aoFechar: () => void;
  aoTentarNovamente: () => void;
};

function linhaDaData(inicio: string): string {
  const civil = dataCivilDoInstante(inicio);
  const hora = horaDoInstante(inicio);
  if (civil === null) {
    return 'Data a confirmar';
  }
  const data = rotuloDaDataCivil(civil);
  return hora === null ? data : `${data} · ${hora}`;
}

export function FolhaDeDetalheDoEvento({
  aberto,
  estado,
  aoFechar,
  aoTentarNovamente,
}: Props) {
  const titulo =
    estado.tipo === 'disponivel' ? estado.evento.titulo : 'Evento';

  return (
    <BottomSheet aberto={aberto} titulo={titulo} aoFechar={aoFechar}>
      {estado.tipo === 'carregando' && (
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando o evento…
        </p>
      )}

      {estado.tipo === 'indisponivel' && (
        <div className="flex flex-col items-start gap-space-3">
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Este evento não está disponível para você.
          </p>
          <Botao variante="secundario" type="button" onClick={aoFechar}>
            Voltar à agenda
          </Botao>
        </div>
      )}

      {estado.tipo === 'falha' && (
        <div className="flex flex-col items-start gap-space-3">
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            Não foi possível carregar o evento. Tente novamente em instantes.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={aoTentarNovamente}
          >
            Tentar novamente
          </Botao>
        </div>
      )}

      {estado.tipo === 'disponivel' && (
        <div className="flex flex-col gap-space-4">
          <div className="flex items-center gap-space-3">
            <span className="flex min-w-[56px] flex-col items-center justify-center rounded-sm bg-surface-container-low px-space-2 py-space-2 text-on-surface">
              <span className="font-label text-[11px] font-bold tracking-wide text-on-surface-variant">
                {rotuloCurtoDoDia(estado.evento.inicio)}
              </span>
              <span className="font-headline text-headline-md tabular-nums">
                {diaDoInstante(estado.evento.inicio)}
              </span>
            </span>
            <span className="flex min-w-0 flex-col gap-space-1">
              <span className="font-body text-body-sm text-on-surface-variant">
                {rotuloDoEvento(estado.evento.tipo)}
              </span>
              <span className="font-label text-label-lg text-on-surface">
                {linhaDaData(estado.evento.inicio)}
              </span>
            </span>
          </div>

          <p className="flex items-start gap-space-2 font-body text-body-lg text-on-surface">
            <Icone
              nome="location_on"
              className="mt-0.5 shrink-0 text-[20px] text-carmim-600"
            />
            <span className="text-pretty">{estado.evento.local}</span>
          </p>

          {estado.evento.descricao !== null && (
            <p className="font-body text-body-lg text-pretty text-on-surface-variant">
              {estado.evento.descricao}
            </p>
          )}
        </div>
      )}
    </BottomSheet>
  );
}
