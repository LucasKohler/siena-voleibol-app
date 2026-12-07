// Consulta de sessão compartilhada entre o servidor do Next e o proxy das
// rotas de atleta (D2/D7). A API é a autoridade sobre a sessão: o Next
// encaminha somente o cookie siena_sessao e decide a etapa permitida a partir
// de GET /api/auth/session, sem cache. Este módulo não usa next/headers para
// poder rodar também no proxy.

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

// consultarSessaoPeloCookie devolve o estado somente quando a API confirma uma
// identidade. Sem cookie, sessão recusada, resposta inválida ou falha de rede
// não há estado confirmado: o chamador trata como sessão ausente e falha
// fechado.
export async function consultarSessaoPeloCookie(
  valorDoCookie: string | null | undefined,
): Promise<EstadoDaSessao | null> {
  if (!valorDoCookie) {
    return null;
  }

  try {
    const resposta = await fetch(`${urlDaApi()}/api/auth/session`, {
      cache: 'no-store',
      headers: {
        cookie: `${nomeDoCookieDaSessao}=${valorDoCookie}`,
      },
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
