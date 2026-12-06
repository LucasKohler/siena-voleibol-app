import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/plus-jakarta-sans/800.css';
import 'material-symbols/outlined.css';
import './globals.css';
import { RegistrarSW } from '../components/pwa/registrar-sw';
import { ToastProvider } from '../components/ui/toast';

export const metadata: Metadata = {
  title: 'A.E. Siena Voleibol',
  icons: {
    apple: '/icons/icon-180.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#F7F3EF',
};

export default function LayoutRaiz({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body className="bg-surface text-on-surface font-body antialiased">
        <RegistrarSW />
        <ToastProvider>
          <div className="min-h-dvh w-full max-w-[390px] mx-auto bg-surface">{children}</div>
        </ToastProvider>
      </body>
    </html>
  );
}
