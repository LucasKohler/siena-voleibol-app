'use client';

import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';

// A15 (e o modo de alteração vindo de A17): as duas opções do protótipo —
// "Estou disponível" / "Não estarei disponível" — marcadas como botões de
// alternância e confirmadas num envio explícito, porque a gravação carrega
// a revisão otimista lida no detalhe. No modo de alteração a resposta atual
// já vem marcada e confirmar sem trocar fica desabilitado: regravar o mesmo
// valor só gastaria uma revisão. O aviso de publicação só aparece ao
// responder, não na alteração, e vale só para quem for convocado: a
// publicação entra na Central dos convocados (o push deles depende ainda
// da preferência de liga e cobranças), não de todos os atletas.

type ModoDoFormulario = 'responder' | 'alterar';

type Props = {
  modo: ModoDoFormulario;
  escolha: boolean | null;
  respostaAtual: boolean | null;
  salvando: boolean;
  // Estado canônico ainda não confirmado após resposta incerta/409/403:
  // o formulário fica congelado (sem escolher nem enviar) até a releitura
  // bem-sucedida; a escolha feita continua marcada e visível.
  confirmacaoPendente: boolean;
  erro: string | null;
  aoEscolher: (disponivel: boolean) => void;
  aoConfirmar: () => void;
  aoCancelarAlteracao: (() => void) | null;
};

export function FormularioDeDisponibilidade({
  modo,
  escolha,
  respostaAtual,
  salvando,
  confirmacaoPendente,
  erro,
  aoEscolher,
  aoConfirmar,
  aoCancelarAlteracao,
}: Props) {
  const naoMudou =
    modo === 'alterar' && respostaAtual !== null && escolha === respostaAtual;
  const podeConfirmar =
    !salvando && !confirmacaoPendente && escolha !== null && !naoMudou;
  const bloqueado = salvando || confirmacaoPendente;

  return (
    <section
      aria-label="Responder à disponibilidade"
      className="flex flex-col gap-space-3 rounded-xl border border-outline bg-surface-container p-space-4"
    >
      <h3 className="font-title text-title-lg text-on-surface">
        {modo === 'alterar'
          ? 'Alterar sua disponibilidade'
          : 'Você estará disponível para esta etapa?'}
      </h3>

      <div
        role="group"
        aria-label="Sua disponibilidade"
        className="flex flex-col gap-space-3"
      >
        <OpcaoDeDisponibilidade
          rotulo="Estou disponível"
          marcada={escolha === true}
          positiva
          desabilitada={bloqueado}
          aoEscolher={() => aoEscolher(true)}
        />
        <OpcaoDeDisponibilidade
          rotulo="Não estarei disponível"
          marcada={escolha === false}
          positiva={false}
          desabilitada={bloqueado}
          aoEscolher={() => aoEscolher(false)}
        />
      </div>

      {erro !== null && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {erro}
        </p>
      )}

      <Botao
        variante="primario"
        type="button"
        onClick={aoConfirmar}
        disabled={!podeConfirmar}
        carregando={salvando}
        className="w-full rounded"
      >
        {salvando
          ? 'Salvando…'
          : modo === 'alterar'
            ? 'Salvar alteração'
            : 'Confirmar disponibilidade'}
      </Botao>

      {modo === 'alterar' && aoCancelarAlteracao !== null && (
        <button
          type="button"
          onClick={aoCancelarAlteracao}
          disabled={bloqueado}
          className="siena-press inline-flex min-h-[44px] items-center justify-center font-label text-label-lg text-carmim-600 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Cancelar alteração
        </button>
      )}

      {modo === 'responder' && (
        <div className="flex items-center gap-space-3 rounded-lg border border-outline bg-surface-container-low p-space-4 text-on-surface-variant">
          <Icone nome="notifications" className="shrink-0 text-[20px]" />
          <span className="font-body text-body-sm">
            Se você for convocado, avisaremos quando a lista for publicada.
          </span>
        </div>
      )}
    </section>
  );
}

type PropsOpcao = {
  rotulo: string;
  marcada: boolean;
  positiva: boolean;
  desabilitada: boolean;
  aoEscolher: () => void;
};

function OpcaoDeDisponibilidade({
  rotulo,
  marcada,
  positiva,
  desabilitada,
  aoEscolher,
}: PropsOpcao) {
  return (
    <button
      type="button"
      aria-pressed={marcada}
      disabled={desabilitada}
      onClick={aoEscolher}
      className={cx(
        'siena-press flex min-h-14 items-center justify-between gap-space-3 rounded-lg px-space-4 transition-colors duration-padrao disabled:cursor-not-allowed disabled:opacity-60',
        marcada && positiva
          ? 'border-2 border-sucesso bg-sucesso-suave'
          : marcada && !positiva
            ? 'border-2 border-carmim-600 bg-carmim-100'
            : 'border border-outline bg-surface-container',
      )}
    >
      <span className="flex items-center gap-space-3">
        <span
          aria-hidden="true"
          className={cx(
            'h-5 w-5 rounded-full',
            marcada && positiva
              ? 'border-4 border-carmim-600 bg-surface-container'
              : marcada && !positiva
                ? 'border-4 border-carmim-600 bg-surface-container'
                : 'border border-outline-variant bg-surface-container',
          )}
        />
        <span
          className={cx(
            'font-label text-[15px] font-bold',
            marcada && positiva
              ? 'text-sucesso'
              : marcada && !positiva
                ? 'text-carmim-800'
                : 'text-on-surface',
          )}
        >
          {rotulo}
        </span>
      </span>
      {positiva ? (
        <Icone
          nome="check_circle"
          className={cx(
            'text-[20px] text-sucesso',
            !marcada && 'text-outline-variant',
          )}
        />
      ) : (
        <Icone
          nome="cancel"
          className={cx(
            'text-[20px] text-carmim-600',
            !marcada && 'text-outline-variant',
          )}
        />
      )}
    </button>
  );
}
