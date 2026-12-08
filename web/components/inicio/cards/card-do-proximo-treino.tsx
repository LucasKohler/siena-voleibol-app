import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import { CardBase } from './card-base';
import {
  CardIndisponivel,
  CarregandoCard,
  type EstadoDoCard,
} from './estado-do-card';
import { formatarPeriodo } from '../formato';

// Posição 2 da Home (D2): primeiro treino futuro elegível da categoria. O
// módulo de treinos preenche `disponivel` com data/horário em UTC, local e a
// resposta do próprio atleta. O destino carrega o ID exibido, para que abrir o
// card leve a esse treino mesmo que a seleção padrão de A13 mude enquanto o
// usuário está na Home. Confirmar, alterar e justificar ausência continuam no
// fluxo de treinos.
export type RespostaDoAtletaNoTreino = 'pending' | 'going' | 'absent';

export type ProximoTreinoDoInicio = {
  id: string;
  /** Instante de início em UTC. */
  inicio: string;
  /** Instante de término em UTC, quando o módulo informar. */
  fim: string | null;
  local: string;
  resposta: RespostaDoAtletaNoTreino;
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
};

export function CardDoProximoTreino({ estado }: Props) {
  const href =
    estado.estado === 'disponivel'
      ? `/treino?treino=${encodeURIComponent(estado.dados.id)}`
      : undefined;

  return (
    <CardBase
      id="card-proximo-treino"
      cartao="proximo-treino"
      titulo="Próximo treino"
      icone="assignment"
      href={href}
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
      {estado.estado === 'disponivel' && (
        <div className="flex flex-col gap-space-2">
          <span className="font-headline text-headline-md text-on-surface tabular-nums">
            {formatarPeriodo(estado.dados.inicio, estado.dados.fim)}
          </span>
          <span className="flex items-center gap-1 font-body text-body-sm text-on-surface-variant">
            <Icone nome="location_on" className="text-[16px]" />
            {estado.dados.local}
          </span>
          <span
            className={cx(
              'inline-flex min-h-[32px] w-fit items-center rounded-full px-space-3 font-label text-label-lg',
              CLASSES_DA_RESPOSTA[estado.dados.resposta],
            )}
          >
            {ROTULOS_DA_RESPOSTA[estado.dados.resposta]}
          </span>
        </div>
      )}
    </CardBase>
  );
}
