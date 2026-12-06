import type { ElementType, HTMLAttributes } from 'react';
import { cx } from '../../lib/cx';

export type VarianteCard = 'padrao' | 'destaque';

const CLASSES_BASE = 'rounded-lg p-space-4';

const CLASSES_POR_VARIANTE: Record<VarianteCard, string> = {
  padrao: 'bg-surface-container border border-outline',
  destaque: 'bg-noite text-on-secondary',
};

export type PropsCard = HTMLAttributes<HTMLElement> & {
  variante?: VarianteCard;
  as?: ElementType;
};

export function Card({
  variante = 'padrao',
  as: Elemento = 'div',
  className,
  children,
  ...resto
}: PropsCard) {
  return (
    <Elemento className={cx(CLASSES_BASE, CLASSES_POR_VARIANTE[variante], className)} {...resto}>
      {children}
    </Elemento>
  );
}
