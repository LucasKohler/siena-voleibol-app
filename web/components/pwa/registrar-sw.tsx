'use client';

import { useEffect } from 'react';

/**
 * Registra o service worker com escopo `/` só em build de produção,
 * como pede o design D9. Em desenvolvimento e em navegadores sem suporte,
 * não faz nada.
 */
export function RegistrarSW() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    // Registro pode falhar (janela privada do Firefox, WebView): não propaga rejeição.
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }, []);

  return null;
}
