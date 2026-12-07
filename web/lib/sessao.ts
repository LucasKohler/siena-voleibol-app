import { cookies } from 'next/headers';

// Integração de sessão do servidor do Next com a API, compartilhada pela
// entrada A01 e pela proteção do grupo administrativo (D2/D7). A API é a
// autoridade sobre a sessão: o Next encaminha somente o cookie siena_sessao e
// decide a etapa permitida a partir de GET /api/auth/session, sem cache.

export const nomeDoCookieDaSessao = 'siena_sessao';
const apiPadrao = 'http://localhost:8080';

export type Papel = 'athlete' | 'coach' | 'admin';
export type StatusDaConta = 'pending_approval' | 'active' | 'rejected';

export type EstadoDaSessao = {
  user_id: string;
  role: Papel;
  status: StatusDaConta;
};

// urlDaApi segue o destino interno de next.config.ts: API_URL sem barras
// finais e http://localhost:8080 quando a variável não está definida.
export function urlDaApi(): string {
  return (process.env.API_URL || apiPadrao).replace(/\/+$/, '');
}

// consultarSessao devolve o estado somente quando a API confirma uma
// identidade. Sem cookie, sessão recusada ou falha de rede não há estado
// confirmado: o chamador trata como visitante ou sessão ausente.
export async function consultarSessao(): Promise<EstadoDaSessao | null> {
  const cookieStore = await cookies();
  const sessao = cookieStore.get(nomeDoCookieDaSessao);
  if (!sessao?.value) {
    return null;
  }

  try {
    const resposta = await fetch(`${urlDaApi()}/api/auth/session`, {
      cache: 'no-store',
      headers: { cookie: `${nomeDoCookieDaSessao}=${sessao.value}` },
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
