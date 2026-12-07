import { cookies } from 'next/headers';
import {
  consultarSessaoPeloCookie,
  nomeDoCookieDaSessao,
  type EstadoDaSessao,
} from './sessao-api';

// Integração de sessão do servidor do Next com a API, compartilhada pela
// entrada A01 e pela proteção do grupo administrativo (D2/D7). A API é a
// autoridade sobre a sessão: o Next encaminha somente o cookie siena_sessao e
// decide a etapa permitida a partir de GET /api/auth/session, sem cache. A
// leitura de `next/headers` fica aqui; a consulta em si e os tipos moram em
// sessao-api.ts, também usados pelo proxy das rotas de atleta.

export {
  consultarSessaoPeloCookie,
  nomeDoCookieDaSessao,
  urlDaApi,
} from './sessao-api';
export type { EstadoDaSessao, Papel, StatusDaConta } from './sessao-api';

// consultarSessao devolve o estado somente quando a API confirma uma
// identidade. Sem cookie, sessão recusada ou falha de rede não há estado
// confirmado: o chamador trata como visitante ou sessão ausente.
export async function consultarSessao(): Promise<EstadoDaSessao | null> {
  const cookieStore = await cookies();
  const sessao = cookieStore.get(nomeDoCookieDaSessao);
  return consultarSessaoPeloCookie(sessao?.value);
}
