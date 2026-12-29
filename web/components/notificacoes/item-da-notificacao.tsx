import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, type MouseEvent } from 'react';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import type { Aviso } from './central-api';
import { rotuloDoInstante } from './formato';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

// Aparência por tipo de aviso da referência A21. Tipos de mudanças futuras
// caem no estilo neutro e continuam legíveis. O produtor não é escolhido pelo
// cliente: o tipo chega resolvido pela API.
const APARENCIA_POR_TIPO: Record<
  string,
  { icone: NomeDeIcone; classes: string }
> = {
  training_reminder_24h: {
    icone: 'assignment',
    classes: 'bg-sucesso-suave text-sucesso',
  },
  training_reminder_5h: {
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

// A linha recebe foco programático quando o controle individual de leitura
// desaparece; o contorno mantém a continuidade visível sem entrar na tabulação.
const CLASSES_DO_ITEM =
  'focus:outline-2 focus:-outline-offset-2 focus:outline-carmim-600';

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
  const linha = useRef<HTMLLIElement | null>(null);
  const focoNoControle = useRef(false);
  const tentando = useRef(false);
  const naoLida = aviso.lidoEm === null;
  const eraNaoLida = useRef(naoLida);
  const estado = naoLida ? 'false' : 'true';
  const destino = aviso.destino;

  // Ao ler um aviso sem destino, o botão que tinha o foco sai da árvore. Se o
  // foco ficou órfão no documento, ele volta para a própria linha lida; se o
  // usuário já o moveu para outro controle, esse destino é preservado.
  useEffect(() => {
    const era = eraNaoLida.current;
    eraNaoLida.current = naoLida;
    if (destino !== null || !era || naoLida || !focoNoControle.current) {
      return;
    }
    focoNoControle.current = false;
    const ativo = document.activeElement;
    if (ativo !== null && ativo !== document.body) {
      return;
    }
    linha.current?.focus();
  }, [destino, naoLida]);

  // Uma leitura que falhou deixa o aviso não lido: o pedido de foco expira
  // para não ser aplicado por engano numa marcação posterior.
  useEffect(() => {
    if (!marcando && naoLida) {
      focoNoControle.current = false;
    }
  }, [marcando, naoLida]);

  async function abrirComLeitura(evento: MouseEvent<HTMLAnchorElement>) {
    if (
      destino === null ||
      !naoLida ||
      evento.defaultPrevented ||
      evento.button !== 0 ||
      evento.metaKey ||
      evento.ctrlKey ||
      evento.shiftKey ||
      evento.altKey
    ) {
      return;
    }

    // A navegação nativa é segurada antes de consultar o bloqueio. Assim um
    // clique repetido ou em outro aviso durante uma mutação não abre a tela
    // nem dispara outro PATCH. Abrir em outra aba e links já lidos continuam
    // sendo navegações normais.
    evento.preventDefault();
    if (bloqueado || abrindo.current) {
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
      <li
        ref={linha}
        tabIndex={-1}
        data-aviso={aviso.id}
        data-lido={estado}
        className={CLASSES_DO_ITEM}
      >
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
      <li
        ref={linha}
        tabIndex={-1}
        data-aviso={aviso.id}
        data-lido={estado}
        className={CLASSES_DO_ITEM}
      >
        <div className="flex w-full items-start gap-space-3 p-space-4 text-left">
          <ConteudoDoAviso aviso={aviso} marcando={false} />
        </div>
      </li>
    );
  }

  return (
    <li
      ref={linha}
      tabIndex={-1}
      data-aviso={aviso.id}
      data-lido={estado}
      className={CLASSES_DO_ITEM}
    >
      <button
        type="button"
        onClick={() => {
          if (tentando.current) {
            return;
          }
          tentando.current = true;
          focoNoControle.current = true;
          void aoMarcar(aviso.id).then((lida) => {
            tentando.current = false;
            if (!lida) {
              focoNoControle.current = false;
            }
          });
        }}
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
