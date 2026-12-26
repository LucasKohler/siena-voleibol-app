import type { ButtonHTMLAttributes } from 'react';
import { cx } from '../../lib/cx';
import { Icone } from './icone';
import type { NomeDeIcone } from './icones-usados';

export type VarianteBotao = 'primario' | 'secundario' | 'fantasma';
export type FormatoBotao = 'bloco' | 'pilula';

const CLASSES_BASE =
  'siena-press min-h-[44px] inline-flex items-center justify-center gap-1.5 font-label text-label-lg disabled:opacity-60 disabled:cursor-not-allowed';

const CLASSES_POR_FORMATO: Record<FormatoBotao, string> = {
  bloco: 'rounded-md',
  pilula: 'rounded-full',
};

const CLASSES_POR_VARIANTE: Record<VarianteBotao, string> = {
  primario: 'px-space-4 bg-carmim-600 text-on-primary',
  secundario: 'px-space-4 bg-surface-container border border-outline text-on-surface',
  fantasma: 'px-space-2 text-on-surface-variant',
};

export type PropsBotao = ButtonHTMLAttributes<HTMLButtonElement> & {
  variante: VarianteBotao;
  formato?: FormatoBotao;
  icone?: NomeDeIcone;
  carregando?: boolean;
};

export function Botao({
  variante,
  formato = 'bloco',
  icone,
  carregando = false,
  className,
  disabled,
  type = 'button',
  children,
  ...resto
}: PropsBotao) {
  return (
    <button
      {...resto}
      type={type}
      className={cx(
        CLASSES_BASE,
        CLASSES_POR_FORMATO[formato],
        CLASSES_POR_VARIANTE[variante],
        className,
      )}
      aria-busy={carregando || undefined}
      disabled={disabled || carregando}
    >
      {carregando ? (
        <Icone nome="progress_activity" className="animate-spin text-[18px]" />
      ) : icone ? (
        <Icone nome={icone} className="text-[18px]" />
      ) : null}
      {children}
    </button>
  );
}
