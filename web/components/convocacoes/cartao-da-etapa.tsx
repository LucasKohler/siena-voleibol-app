import { Icone } from '@/components/ui/icone';
import type { EtapaDoAdmin } from '../admin/etapas/etapa-admin-api';
import {
  formatarPrevisaoPublicacao,
  formatarResumoDaEtapa,
  formatarTextoDoPrazo,
} from './formato';

// Cartão da etapa selecionada, do protótipo de A15: faixa escura com liga,
// título e linha do evento (data, hora e local), e o corpo com o prazo de
// resposta e a previsão de publicação. É o mesmo cartão nas telas A15,
// A16 e A17 e nos estados preparados de publicada/cancelada — só o
// conteúdo abaixo dele muda. `respostaAberta` recebe a resposta já
// derivada na página (aberta no servidor e ainda antes do prazo no relógio
// local).

type Props = {
  etapa: EtapaDoAdmin;
  agora: Date;
  respostaAberta: boolean;
  mostrarPrevisao: boolean;
};

export function CartaoDaEtapa({
  etapa,
  agora,
  respostaAberta,
  mostrarPrevisao,
}: Props) {
  const resumo = formatarResumoDaEtapa(etapa.inicio);
  const textoDoPrazo = formatarTextoDoPrazo(
    etapa.prazoDisponibilidade,
    agora,
  );
  const previsao = mostrarPrevisao
    ? formatarPrevisaoPublicacao(etapa.previsaoPublicacao)
    : null;

  return (
    <section
      aria-label="Etapa selecionada"
      className="flex flex-col overflow-hidden rounded-xl border border-outline bg-surface-container"
    >
      <div className="relative flex flex-col gap-space-1 overflow-hidden bg-noite p-space-5 text-on-primary">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-8 -right-8 h-40 w-40 rounded-full bg-carmim-800/45 blur-2xl"
        />
        <div className="relative z-10 flex items-center gap-1.5 text-carmim-200">
          <Icone nome="emoji_events" className="text-[16px]" />
          <span className="font-label text-label-sm uppercase">
            {etapa.liga}
          </span>
        </div>
        <h2 className="relative z-10 font-headline text-headline-lg text-on-primary">
          {etapa.titulo}
        </h2>
        {resumo !== null && (
          <span className="relative z-10 font-body text-body-sm text-pedra-300 tabular-nums">
            {resumo} · {etapa.local}
          </span>
        )}
      </div>

      <div className="flex flex-col gap-space-3 p-space-4">
        <p
          className={
            respostaAberta
              ? 'flex items-center gap-1.5 font-label text-label-lg text-atencao tabular-nums'
              : 'flex items-center gap-1.5 font-label text-label-lg text-on-surface-variant tabular-nums'
          }
        >
          <Icone nome="schedule" className="text-[18px]" />
          {respostaAberta && textoDoPrazo !== null
            ? textoDoPrazo
            : 'Prazo de disponibilidade encerrado'}
        </p>
        {previsao !== null && (
          <p className="flex items-center gap-1.5 font-body text-body-sm text-on-surface-variant tabular-nums">
            <Icone nome="campaign" className="text-[18px]" />
            {previsao}
          </p>
        )}
      </div>
    </section>
  );
}
