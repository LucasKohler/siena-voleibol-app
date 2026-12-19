import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import type { EtapaDoAdmin } from '../admin/etapas/etapa-admin-api';
import type { DisponibilidadeDoAtleta } from './convocacoes-api';
import { formatarDataEHora, formatarDiaMes } from './formato';

// A17 · depois da resposta (dentro do prazo) ou com o prazo encerrado
// (com ou sem resposta): a lista ainda não saiu, a previsão de publicação
// vem do detalhe e a resposta do titular aparece com a opção de alterar
// somente enquanto a janela estiver aberta. O botão "Lembrar quando
// publicar" do protótipo tem feedback local acessível (aria-pressed e
// aviso na cor de sucesso) sem criar assinatura no servidor; o estado do
// lembrete é elevado à página por etapa para não se perder ao alternar as
// abas. A publicação continua entrando na Central dos convocados
// independentemente de preferência — a preferência de liga e cobranças é
// só de push.

type Props = {
  etapa: EtapaDoAdmin;
  disponibilidade: DisponibilidadeDoAtleta | null;
  podeAlterar: boolean;
  erro: string | null;
  aoAlterar: () => void;
  lembreteAtivado: boolean;
  aoAlternarLembrete: () => void;
};

export function EstadoEmBreve({
  etapa,
  disponibilidade,
  podeAlterar,
  erro,
  aoAlterar,
  lembreteAtivado,
  aoAlternarLembrete,
}: Props) {
  const previsao = formatarDataEHora(etapa.previsaoPublicacao);
  const diaDaPrevisao = formatarDiaMes(etapa.previsaoPublicacao);
  const diaDoPrazo = formatarDiaMes(etapa.prazoDisponibilidade);
  const disponivel = disponibilidade?.disponivel ?? null;
  const textoDoLembrete = lembreteAtivado
    ? diaDaPrevisao !== null
      ? `Lembrete ativado para ${diaDaPrevisao}`
      : 'Lembrete ativado'
    : 'Lembrar quando publicar';

  let textoDaResposta: string;
  if (disponivel === null) {
    textoDaResposta = 'Sua resposta: não registrada';
  } else if (disponivel) {
    textoDaResposta = 'Sua resposta: disponível';
  } else {
    textoDaResposta = 'Sua resposta: indisponível';
  }

  let textoDoPrazo: string;
  if (podeAlterar && diaDoPrazo !== null) {
    textoDoPrazo =
      disponivel === null
        ? `Responda até ${diaDoPrazo}`
        : `Pode alterar até ${diaDoPrazo}`;
  } else if (disponivel === null) {
    textoDoPrazo = 'O prazo para responder encerrou.';
  } else {
    textoDoPrazo = 'O prazo para alterar encerrou.';
  }

  return (
    <>
      <section className="flex flex-col items-center gap-space-4 py-space-4 text-center">
        <div className="flex h-24 w-24 items-center justify-center rounded-full border border-outline bg-surface-container">
          <Icone nome="campaign" className="text-[40px] text-carmim-600" />
        </div>
        <span className="rounded-full bg-noite px-space-3 py-1 font-label text-[11px] font-extrabold tracking-wider text-on-secondary uppercase">
          Lista em breve
        </span>
        <div className="flex flex-col gap-space-2">
          <h2 className="font-headline text-headline-md text-on-surface">
            Lista ainda não publicada
          </h2>
          <p className="max-w-[300px] font-body text-body-lg text-pretty text-on-surface-variant">
            {previsao !== null
              ? `A comissão publica os convocados de ${etapa.titulo} com previsão para ${previsao}.`
              : `A comissão publica os convocados de ${etapa.titulo} depois que a disponibilidade fechar.`}
          </p>
        </div>
      </section>

      {erro !== null && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {erro}
        </p>
      )}

      <div className="rounded-lg border border-outline bg-surface-container p-space-4">
        <div className="flex items-center justify-between gap-space-3">
          <div className="flex items-center gap-space-3">
            <Icone
              nome={disponivel === false ? 'cancel' : 'check_circle'}
              className={cx(
                'text-[24px]',
                disponivel === false
                  ? 'text-carmim-600'
                  : disponivel === true
                    ? 'text-sucesso'
                    : 'text-on-surface-variant',
              )}
            />
            <div className="flex flex-col">
              <span
                role="status"
                data-status-resposta={
                  disponivel === null
                    ? 'sem-resposta'
                    : disponivel
                      ? 'disponivel'
                      : 'indisponivel'
                }
                className="font-title text-title-lg text-on-surface"
              >
                {textoDaResposta}
              </span>
              <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                {textoDoPrazo}
              </span>
            </div>
          </div>
          {podeAlterar && disponibilidade !== null && (
            <button
              type="button"
              onClick={aoAlterar}
              className="siena-press min-h-[44px] font-label text-label-lg text-carmim-600"
            >
              Alterar
            </button>
          )}
        </div>
      </div>

      <Botao
        variante="secundario"
        formato="bloco"
        type="button"
        icone={lembreteAtivado ? 'notifications_active' : 'notifications'}
        aria-pressed={lembreteAtivado}
        onClick={aoAlternarLembrete}
        className={cx(
          'w-full',
          lembreteAtivado &&
            'border-sucesso! bg-sucesso-suave! text-sucesso!',
        )}
      >
        {textoDoLembrete}
      </Botao>
      <span role="status" className="sr-only">
        {lembreteAtivado
          ? diaDaPrevisao !== null
            ? `Lembrete local ativado para ${diaDaPrevisao}.`
            : 'Lembrete local ativado.'
          : ''}
      </span>
    </>
  );
}
