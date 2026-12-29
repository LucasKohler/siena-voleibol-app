'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icone } from './icone';

type BottomSheetProps = {
  aberto: boolean;
  titulo: string;
  aoFechar: () => void;
  children: ReactNode;
};

const FOCAVEIS =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function BottomSheet({ aberto, titulo, aoFechar, children }: BottomSheetProps) {
  const idTitulo = useId();
  const painelRef = useRef<HTMLElement>(null);
  const aoFecharRef = useRef(aoFechar);

  useEffect(() => {
    aoFecharRef.current = aoFechar;
  }, [aoFechar]);

  useEffect(() => {
    if (!aberto) return;

    const painel = painelRef.current;
    const anterior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const rolagemAnterior = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focaveis = painel?.querySelectorAll<HTMLElement>(FOCAVEIS);
    (focaveis?.[0] ?? painel)?.focus();

    function aoTeclar(evento: KeyboardEvent) {
      if (evento.key === 'Escape') {
        evento.preventDefault();
        aoFecharRef.current();
        return;
      }

      if (evento.key !== 'Tab' || !painelRef.current) return;

      const focaveis = Array.from(painelRef.current.querySelectorAll<HTMLElement>(FOCAVEIS));
      if (focaveis.length === 0) {
        evento.preventDefault();
        painelRef.current.focus();
        return;
      }

      const primeiro = focaveis[0];
      const ultimo = focaveis[focaveis.length - 1];

      if (!painelRef.current.contains(document.activeElement)) {
        evento.preventDefault();
        (evento.shiftKey ? ultimo : primeiro).focus();
      } else if (evento.shiftKey && document.activeElement === primeiro) {
        evento.preventDefault();
        ultimo.focus();
      } else if (!evento.shiftKey && document.activeElement === ultimo) {
        evento.preventDefault();
        primeiro.focus();
      }
    }

    document.addEventListener('keydown', aoTeclar);

    return () => {
      document.removeEventListener('keydown', aoTeclar);
      document.body.style.overflow = rolagemAnterior;
      anterior?.focus();
    };
  }, [aberto]);

  if (!aberto || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center">
      <div
        className="siena-sheet-scrim absolute inset-0 bg-noite/80"
        aria-hidden="true"
        onClick={aoFechar}
      />
      <section
        ref={painelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={idTitulo}
        tabIndex={-1}
        className="siena-sheet-panel relative z-10 w-full max-w-[390px] max-h-[90dvh] overflow-y-auto [scrollbar-color:#D9CFC9_transparent] [scrollbar-width:thin] rounded-t-xl bg-surface-container px-space-5 pt-space-3 pb-space-6 flex flex-col gap-space-4 shadow-[0_-8px_24px_rgba(22,17,15,0.2)]"
      >
        <div className="shrink-0 w-10 h-1 rounded-full bg-outline-variant mx-auto" />
        <div className="flex items-start justify-between gap-space-3">
          <h2 id={idTitulo} className="font-headline text-headline-md text-on-surface">
            {titulo}
          </h2>
          <button
            type="button"
            aria-label="Fechar"
            onClick={aoFechar}
            className="siena-press shrink-0 w-10 h-10 rounded-full bg-surface-container-low flex items-center justify-center text-on-surface"
          >
            <Icone nome="close" className="text-[20px]" />
          </button>
        </div>
        {children}
      </section>
    </div>,
    document.body,
  );
}
