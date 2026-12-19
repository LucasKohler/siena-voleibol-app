'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

const DURACAO_TOAST_MS = 2400;

export type AcaoToast = {
  rotulo: string;
  aoAcionar: () => void;
};

export type OpcoesToast = {
  mensagem: string;
  acao?: AcaoToast;
};

type ValorToast = {
  mostrar: (opcoes: OpcoesToast) => void;
};

const ToastContexto = createContext<ValorToast | null>(null);

/**
 * Exibe um toast por vez no topo da tela, com sumiço automático em 2,4s.
 * Montado no layout raiz; os componentes clientes disparam pelo `useToast`.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<OpcoesToast | null>(null);

  const mostrar = useCallback((opcoes: OpcoesToast) => {
    // Um objeto novo reinicia o temporizador mesmo quando o texto se repete.
    setToast({ ...opcoes });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const temporizador = window.setTimeout(() => setToast(null), DURACAO_TOAST_MS);
    return () => window.clearTimeout(temporizador);
  }, [toast]);

  const acao = toast?.acao;

  return (
    <ToastContexto.Provider value={{ mostrar }}>
      {children}
      <div role="status" aria-live="polite">
        {toast && (
          <div className="siena-toast fixed top-4 left-1/2 -translate-x-1/2 z-[60] w-max max-w-[calc(100vw-2rem)] px-space-4 py-space-3 rounded-full bg-noite text-on-primary border border-on-primary/15 shadow-sheet flex items-center gap-space-2">
            <span
              className="material-symbols-outlined shrink-0 text-[18px] text-sucesso"
              aria-hidden="true"
            >
              check_circle
            </span>
            <span className="min-w-0 font-label text-label-lg">{toast.mensagem}</span>
            {acao && (
              <button
                type="button"
                onClick={() => {
                  setToast(null);
                  acao.aoAcionar();
                }}
                className="siena-press shrink-0 min-h-[32px] px-space-2 font-label text-label-lg text-on-primary whitespace-nowrap"
              >
                {acao.rotulo}
              </button>
            )}
          </div>
        )}
      </div>
    </ToastContexto.Provider>
  );
}

/** Acesso opcional ao toast: fora do ToastProvider retorna null. */
export function useToastOpcional(): ValorToast | null {
  return useContext(ToastContexto);
}

/** Acesso ao toast a partir de um componente cliente dentro do provider. */
export function useToast(): ValorToast {
  const contexto = useContext(ToastContexto);
  if (!contexto) {
    throw new Error('useToast precisa ser usado dentro de ToastProvider');
  }
  return contexto;
}
