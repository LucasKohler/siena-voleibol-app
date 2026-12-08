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

// Destino comum da área funcional do atleta ativo (D7). A entrada A01, a tela
// A06 e o login A02 usam o mesmo caminho para não divergir quando a aprovação
// chega por uma sessão já emitida.
export const DESTINO_DO_INICIO = '/inicio';

// destinoPosAutenticacao traduz o estado devolvido por uma autenticação
// recém-concluída no caminho que a tela deve abrir (D7): o atleta ativo vai a
// /inicio, o pendente a A06, o admin ativo a B01 e o coach a A01, onde
// encontra a saída da conta. `null` mantém a tela atual, para estados sem
// destino definido ou respostas sem identidade confirmada. B01 é o destino
// principal do admin na Change 3; B02 continua acessível por atalho e endereço
// direto.
export function destinoPosAutenticacao(
  estado: Pick<EstadoDaSessao, 'role' | 'status'> | null,
): string | null {
  if (estado === null) {
    return null;
  }
  if (estado.role === 'athlete') {
    if (estado.status === 'active') {
      return DESTINO_DO_INICIO;
    }
    if (estado.status === 'pending_approval') {
      return '/cadastro/em-analise';
    }
    return null;
  }
  if (estado.role === 'admin') {
    return estado.status === 'active' ? '/admin' : null;
  }
  if (estado.role === 'coach') {
    return estado.status === 'active' ? '/' : null;
  }
  return null;
}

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
