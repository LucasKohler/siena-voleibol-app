import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Botao } from '@/components/ui/botao';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import { CardBase } from './card-base';
import {
  CardIndisponivel,
  CarregandoCard,
  type EstadoDoCard,
} from './estado-do-card';
import {
  formatarPeriodo,
  prazoDaRespostaDoTreino,
  respostaDoTreinoEstaAberta,
} from '../formato';

// Posição 2 da Home (D2): primeiro treino futuro elegível da categoria. O
// módulo de treinos preenche `disponivel` com data/horário em UTC, local e a
// resposta do próprio atleta. O destino carrega o ID exibido, para que abrir o
// card leve a esse treino mesmo que a seleção padrão de A13 mude enquanto o
// usuário está na Home. A resposta rápida ("Eu vou" / "Não vou") acontece
// direto no card; a justificativa de ausência reutiliza A14 e os detalhes
// continuam no fluxo de treinos.
export type RespostaDoAtletaNoTreino = 'pending' | 'going' | 'absent';

export type SalvamentoDaResposta = RespostaDoAtletaNoTreino | null;

export type ProximoTreinoDoInicio = {
  id: string;
  /** Instante de início em UTC. */
  inicio: string;
  /** Instante de término em UTC, quando o módulo informar. */
  fim: string | null;
  local: string;
  resposta: RespostaDoAtletaNoTreino;
  /** Revisão conhecida da resposta, quando a API informar. */
  revisao?: number;
  /** Prazo efetivo de resposta em UTC, quando a API informar. */
  prazoResposta?: string | null;
  /** Estado do prazo confirmado pela API, quando informado. */
  respostaAberta?: boolean;
};

const ROTULOS_DA_RESPOSTA: Record<RespostaDoAtletaNoTreino, string> = {
  pending: 'Aguardando resposta',
  going: 'Confirmado',
  absent: 'Não vou',
};

const CLASSES_DA_RESPOSTA: Record<RespostaDoAtletaNoTreino, string> = {
  pending: 'bg-atencao-suave text-atencao',
  going: 'bg-sucesso-suave text-sucesso',
  absent: 'bg-surface-container-low text-on-surface-variant',
};

type Props = {
  estado: EstadoDoCard<ProximoTreinoDoInicio>;
  salvando?: SalvamentoDaResposta;
  aoConfirmarPresenca?: () => void | Promise<unknown>;
  aoAbrirAusencia?: () => void;
  erro?: string | null;
};

export function CardDoProximoTreino({
  estado,
  salvando = null,
  aoConfirmarPresenca,
  aoAbrirAusencia,
  erro = null,
}: Props) {
  const href =
    estado.estado === 'disponivel'
      ? `/treino?treino=${encodeURIComponent(estado.dados.id)}`
      : undefined;
  const salvandoResposta = salvando !== null;
  const [versaoDoRelogio, setVersaoDoRelogio] = useState(0);
  const prazoAberto =
    estado.estado === 'disponivel'
      ? respostaDoTreinoEstaAberta(estado.dados, new Date())
      : true;

  useEffect(() => {
    if (estado.estado !== 'disponivel') {
      return;
    }
    const prazo = prazoDaRespostaDoTreino(estado.dados);
    if (prazo === null) {
      return;
    }
    const restante = Date.parse(prazo) - Date.now();
    if (!Number.isFinite(restante) || restante <= 0) {
      return;
    }
    const temporizador = window.setTimeout(
      () => setVersaoDoRelogio((valor) => valor + 1),
      Math.min(restante, 2_147_483_647),
    );
    return () => window.clearTimeout(temporizador);
  }, [estado, versaoDoRelogio]);

  return (
    <CardBase
      id="card-proximo-treino"
      cartao="proximo-treino"
      titulo="Próximo treino"
      icone="assignment"
    >
      {estado.estado === 'vazio' && (
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Nenhum treino para mostrar.
        </p>
      )}
      {estado.estado === 'carregando' && <CarregandoCard />}
      {estado.estado === 'indisponivel' && (
        <CardIndisponivel aoTentarNovamente={estado.aoTentarNovamente} />
      )}
      {estado.estado === 'disponivel' && href !== undefined && (
        <div className="flex flex-col gap-space-3">
          <Link
            href={href}
            aria-label="Próximo treino"
            className="siena-press flex flex-col gap-space-2"
          >
            <span className="font-headline text-headline-md text-on-surface tabular-nums">
              {formatarPeriodo(estado.dados.inicio, estado.dados.fim)}
            </span>
            <span className="flex items-center gap-1 font-body text-body-sm text-on-surface-variant">
              <Icone nome="location_on" className="text-[16px]" />
              {estado.dados.local}
            </span>
          </Link>

          <div className="flex flex-wrap items-center gap-space-2">
            <span
              className={cx(
                'inline-flex min-h-[32px] w-fit items-center rounded-full px-space-3 font-label text-label-lg',
                CLASSES_DA_RESPOSTA[estado.dados.resposta],
              )}
            >
              {ROTULOS_DA_RESPOSTA[estado.dados.resposta]}
            </span>
            {estado.dados.resposta !== 'pending' ? (
              <Link
                href={href}
                className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
              >
                Alterar
              </Link>
            ) : null}
          </div>

          {estado.dados.resposta === 'pending' ? (
            <div className="flex flex-col gap-space-2">
              {!prazoAberto ? (
                <p className="flex items-center gap-space-2 font-label text-label-lg text-on-surface-variant">
                  <Icone nome="schedule" className="text-[18px]" />
                  Prazo encerrado
                </p>
              ) : null}
              <div className="grid grid-cols-2 gap-space-2">
                <Botao
                  variante="primario"
                  icone="check"
                  className="bg-sucesso! text-on-sucesso!"
                  onClick={aoConfirmarPresenca}
                  carregando={salvando === 'going'}
                  disabled={salvandoResposta || !prazoAberto}
                >
                  {salvando === 'going' ? 'Confirmando…' : 'Eu vou'}
                </Botao>
                <Botao
                  variante="secundario"
                  icone="close"
                  className="border-carmim-200! text-carmim-600!"
                  onClick={aoAbrirAusencia}
                  disabled={salvandoResposta || !prazoAberto}
                >
                  Não vou
                </Botao>
              </div>
            </div>
          ) : null}

          {erro !== null ? (
            <p
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              {erro}
            </p>
          ) : null}
        </div>
      )}
    </CardBase>
  );
}
