import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

// Grupo administrativo: a proteção roda no servidor antes da resolução da
// página, como em D2/D5. A API é a autoridade sobre a sessão, então o layout
// reutiliza GET /api/auth/session e nunca renderiza para quem não é admin ativo.

const nomeDoCookie = 'siena_sessao';
const apiPadrao = 'http://localhost:8080';

type EstadoDaSessao = {
  user_id: string;
  role: 'athlete' | 'coach' | 'admin';
  status: 'pending_approval' | 'active' | 'rejected';
};

// urlDaApi segue o destino interno de next.config.ts: API_URL sem barras
// finais e http://localhost:8080 quando a variável não está definida.
function urlDaApi(): string {
  return (process.env.API_URL || apiPadrao).replace(/\/+$/, '');
}

// consultarSessao encaminha somente o cookie da sessão para a API e mantém a
// resposta fora de cache compartilhado. Sem cookie, sessão recusada ou falha
// de rede não há estado confirmado: o acesso é negado como sessão ausente.
async function consultarSessao(): Promise<EstadoDaSessao | null> {
  const cookieStore = await cookies();
  const sessao = cookieStore.get(nomeDoCookie);
  if (!sessao?.value) {
    return null;
  }

  try {
    const resposta = await fetch(`${urlDaApi()}/api/auth/session`, {
      cache: 'no-store',
      headers: { cookie: `${nomeDoCookie}=${sessao.value}` },
    });
    if (!resposta.ok) {
      return null;
    }
    const estado: EstadoDaSessao | null = await resposta.json();
    return typeof estado?.user_id === 'string' && estado.user_id !== ''
      ? estado
      : null;
  } catch {
    return null;
  }
}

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
