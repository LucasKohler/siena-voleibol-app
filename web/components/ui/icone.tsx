import { cx } from '../../lib/cx';

export type PropsIcone = {
  nome: string;
  className?: string;
};

/** Ícone Material Symbols Outlined, decorativo para leitores de tela. */
export function Icone({ nome, className }: PropsIcone) {
  return (
    <span className={cx('material-symbols-outlined', className)} aria-hidden="true">
      {nome}
    </span>
  );
}
