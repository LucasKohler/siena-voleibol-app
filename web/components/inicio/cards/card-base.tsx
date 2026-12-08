import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';

type Props = {
  id: string;
  titulo: string;
  icone: string;
  cartao: string;
  children: ReactNode;
  href?: string;
  className?: string;
};

// Moldura comum das quatro posições da Home. O título é o rótulo acessível do
// card; quando o módulo já tem destino entregue, a moldura inteira vira o link
// para o fluxo correspondente. A posição continua sendo uma região própria,
// então os módulos futuros só trocam o conteúdo interno.
export function CardBase({
  id,
  titulo,
  icone,
  cartao,
  children,
  href,
  className,
}: Props) {
  const classes = cx(
    'flex flex-col gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4',
    href !== undefined && 'siena-press',
    className,
  );

  const conteudo = (
    <>
      <span className="flex items-center gap-space-2">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm bg-surface-container-low text-carmim-600">
          <Icone nome={icone} className="text-[20px]" />
        </span>
        <h2
          id={id}
          className="font-label text-label-sm uppercase tracking-wide text-on-surface-variant"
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
