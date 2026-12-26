import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

type VarianteCard = 'padrao' | 'alerta';

const CLASSES_POR_VARIANTE: Record<VarianteCard, string> = {
  padrao: 'border-outline bg-surface-container',
  alerta: 'border-carmim-200 bg-carmim-100',
};

const CLASSES_DO_ICONE_POR_VARIANTE: Record<VarianteCard, string> = {
  padrao: 'bg-surface-container-low text-carmim-600',
  alerta: 'bg-carmim-600 text-on-primary',
};

const CLASSES_DO_TITULO_POR_VARIANTE: Record<VarianteCard, string> = {
  padrao: 'text-on-surface-variant',
  alerta: 'text-carmim-800',
};

type Props = {
  id: string;
  titulo: string;
  icone: NomeDeIcone;
  cartao: string;
  children: ReactNode;
  href?: string;
  variante?: VarianteCard;
  className?: string;
};

// Moldura comum das quatro posições da Home. O título é o rótulo acessível do
// card; quando o módulo já tem destino entregue, a moldura inteira vira o link
// para o fluxo correspondente. A posição continua sendo uma região própria,
// então os módulos futuros só trocam o conteúdo interno. `alerta` destaca a
// faixa de pendência (cobranças) sem mudar a estrutura dos demais cards.
export function CardBase({
  id,
  titulo,
  icone,
  cartao,
  children,
  href,
  variante = 'padrao',
  className,
}: Props) {
  const classes = cx(
    'flex flex-col gap-space-3 rounded-lg border p-space-4',
    CLASSES_POR_VARIANTE[variante],
    href !== undefined && 'siena-press',
    className,
  );

  const conteudo = (
    <>
      <span className="flex items-center gap-space-2">
        <span
          className={cx(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-sm',
            CLASSES_DO_ICONE_POR_VARIANTE[variante],
          )}
        >
          <Icone nome={icone} className="text-[20px]" />
        </span>
        <h2
          id={id}
          className={cx(
            'font-label text-label-sm uppercase tracking-wide',
            CLASSES_DO_TITULO_POR_VARIANTE[variante],
          )}
        >
          {titulo}
        </h2>
        {href !== undefined ? (
          <Icone
            nome="chevron_right"
            className="ml-auto text-[20px] text-on-surface-variant"
          />
        ) : null}
      </span>
      {children}
    </>
  );

  if (href !== undefined) {
    return (
      <Link
        href={href}
        aria-labelledby={id}
        data-card={cartao}
        className={classes}
      >
        {conteudo}
      </Link>
    );
  }

  return (
    <section aria-labelledby={id} data-card={cartao} className={classes}>
      {conteudo}
    </section>
  );
}
