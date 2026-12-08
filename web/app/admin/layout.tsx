import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { consultarSessao } from '@/lib/sessao';

// Grupo administrativo: a proteção roda no servidor antes da resolução da
// página, como em D2/D5. A API é a autoridade sobre a sessão, então o layout
// reutiliza a consulta compartilhada em lib/sessao.ts e nunca renderiza para
// quem não é admin ativo.

export default async function LayoutAdministrativo({
  children,
}: {
  children: ReactNode;
}) {
  const estado = await consultarSessao();

  if (estado === null) {
    redirect('/login');
  }
  if (estado.role !== 'admin' || estado.status !== 'active') {
    redirect('/');
  }

  return <div className="min-h-dvh w-full">{children}</div>;
}
