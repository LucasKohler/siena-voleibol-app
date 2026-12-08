import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, type MouseEvent } from 'react';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import type { Aviso } from './central-api';
import { rotuloDoInstante } from './formato';

// Aparência por tipo de aviso da referência A21. Tipos de mudanças futuras
// caem no estilo neutro e continuam legíveis. O produtor não é escolhido pelo
// cliente: o tipo chega resolvido pela API.
const APARENCIA_POR_TIPO: Record<
  string,
  { icone: string; classes: string }
> = {
  training_reminder_24h: {
    icone: 'assignment',
    classes: 'bg-sucesso-suave text-sucesso',
  },
  training_reminder_3h: {
    icone: 'assignment',
    classes: 'bg-sucesso-suave text-sucesso',
  },
  registration_approved: {
    icone: 'how_to_reg',
    classes: 'bg-sucesso-suave text-sucesso',
  },
  charge_created: {
    icone: 'payments',
    classes: 'bg-carmim-100 text-carmim-600',
  },
  league_stage_opened: {
    icone: 'emoji_events',
    classes: 'bg-atencao-suave text-atencao',
  },
  callup_published: {
    icone: 'campaign',
    classes: 'bg-info-suave text-info',
  },
  agenda_event: {
    icone: 'event',
    classes: 'bg-info-suave text-info',
  },
  birthday: {
    icone: 'cake',
    classes: 'bg-ouro-suave text-ouro',
  },
};

const APARENCIA_NEUTRA = {
  icone: 'notifications',
  classes: 'bg-surface-container-low text-on-surface-variant',
};

function aparenciaDoTipo(tipo: string) {
  return APARENCIA_POR_TIPO[tipo] ?? APARENCIA_NEUTRA;
}

function ConteudoDoAviso({
  aviso,
  marcando,
}: {
  aviso: Aviso;
  marcando: boolean;
}) {
  const aparencia = aparenciaDoTipo(aviso.tipo);
  const naoLida = aviso.lidoEm === null;

  return (
    <>
      {marcando ? (
        <span className="sr-only">Marcando como lida. </span>
      ) : naoLida ? (
        <span className="sr-only">Não lida. </span>
      ) : null}
      <span
        aria-hidden="true"
        className={cx(
          'flex h-10 w-10 shrink-0 items-center justify-center rounded-sm',
          aparencia.classes,
        )}
      >
        <Icone nome={aparencia.icone} className="text-[20px]" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-start justify-between gap-2">
          <span className="font-label text-[14px] leading-snug font-bold text-on-surface">
            {aviso.titulo}
          </span>
          {marcando ? (
            <Icone
              nome="progress_activity"
              className="mt-1 animate-spin text-[12px] text-carmim-600"
            />
          ) : naoLida ? (
            <span
              aria-hidden="true"
              data-testid="ponto-nao-lida"
              className="mt-1 h-2 w-2 shrink-0 rounded-full bg-carmim-600"
            />
          ) : null}
        </span>
        {aviso.corpo !== '' ? (
          <span className="text-pretty font-body text-body-sm text-on-surface-variant">
            {aviso.corpo}
          </span>
        ) : null}
        <span className="mt-0.5 font-label text-[11px] text-on-surface-variant tabular-nums">
          {rotuloDoInstante(aviso.criadoEm)}
        </span>
      </span>
    </>
  );
}

const CLASSES_DA_LINHA =
  'siena-press flex w-full items-start gap-space-3 p-space-4 text-left';

// Cada linha pertence à lista da central. Com destino interno, o link continua
// levando à tela, mas um aviso não lido confirma a leitura antes de navegar:
// assim a ação individual é observável e não se perde na troca de rota. Sem
// destino, um aviso não lido continua acionável para a leitura e um aviso já
// lido é só texto, sem link quebrado ou botão inútil.
export function ItemDaNotificacao({
  aviso,
  marcando,
  bloqueado,
  aoMarcar,
}: {
  aviso: Aviso;
  marcando: boolean;
  bloqueado: boolean;
  aoMarcar: (id: string) => Promise<boolean>;
}) {
  const router = useRouter();
  const abrindo = useRef(false);
  const naoLida = aviso.lidoEm === null;
  const estado = naoLida ? 'false' : 'true';
  const destino = aviso.destino;

  async function abrirComLeitura(evento: MouseEvent<HTMLAnchorElement>) {
    if (
      destino === null ||
      !naoLida ||
      bloqueado ||
      evento.defaultPrevented ||
      evento.button !== 0 ||
      evento.metaKey ||
      evento.ctrlKey ||
      evento.shiftKey ||
      evento.altKey
    ) {
      return;
    }

    // Segura a navegação até o PATCH confirmar. Abrir em outra aba pelo
    // teclado/menu continua sendo uma navegação normal, sem bloquear.
    evento.preventDefault();
    if (abrindo.current) {
      return;
    }
    abrindo.current = true;
    try {
      if (await aoMarcar(aviso.id)) {
        router.push(destino);
      }
    } finally {
      abrindo.current = false;
    }
  }

  if (destino !== null) {
    return (
      <li data-aviso={aviso.id} data-lido={estado}>
        <Link
          href={destino}
          className={CLASSES_DA_LINHA}
          aria-busy={marcando || undefined}
          onClick={(evento) => void abrirComLeitura(evento)}
        >
          <ConteudoDoAviso aviso={aviso} marcando={marcando} />
        </Link>
      </li>
    );
  }

  if (!naoLida) {
    return (
      <li data-aviso={aviso.id} data-lido={estado}>
        <div className="flex w-full items-start gap-space-3 p-space-4 text-left">
          <ConteudoDoAviso aviso={aviso} marcando={false} />
        </div>
      </li>
    );
  }

  return (
    <li data-aviso={aviso.id} data-lido={estado}>
      <button
        type="button"
        onClick={() => void aoMarcar(aviso.id)}
        disabled={bloqueado}
        aria-busy={marcando || undefined}
        className={cx(
          CLASSES_DA_LINHA,
          'disabled:cursor-not-allowed disabled:opacity-60',
        )}
      >
        <ConteudoDoAviso aviso={aviso} marcando={marcando} />
      </button>
    </li>
  );
}
