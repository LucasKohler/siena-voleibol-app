import {
  consultarSessaoPeloCookie,
  type EstadoDaSessao,
} from './sessao-api';

// Guarda compartilhada das rotas funcionais do atleta (D2/D7). O atleta
// pendente só pode consultar A06, corrigir a categoria e sair; qualquer acesso
// a Início, O Clube, Notificações, Meu Perfil, Agenda, Treino, Convocações ou
// Cobranças é encaminhado a A06 antes da página resolver. As rotas funcionais
// entram no app nos changes seguintes e reutilizam esta mesma decisão. A API
// continua sendo a autoridade sobre a sessão: o proxy encaminha só o cookie
// siena_sessao e falha fechado.

export const DESTINO_DO_PENDENTE = '/cadastro/em-analise';
export const DESTINO_DO_LOGIN = '/login';
export const DESTINO_DO_ADMIN = '/admin';
export const DESTINO_DO_COACH = '/';

export type DestinoDaGuarda =
  | typeof DESTINO_DO_PENDENTE
  | typeof DESTINO_DO_LOGIN
  | typeof DESTINO_DO_ADMIN
  | typeof DESTINO_DO_COACH;

// destinoPeloEstado traduz o estado confirmado pela API na etapa permitida.
// `null` significa seguir para a página pedida: só o atleta ativo tem área
// funcional. Qualquer estado sem destino definido falha fechado no login.
export function destinoPeloEstado(
  estado: EstadoDaSessao | null,
): DestinoDaGuarda | null {
  if (estado === null) {
    return DESTINO_DO_LOGIN;
  }
  if (estado.role === 'athlete') {
    if (estado.status === 'active') {
      return null;
    }
    if (estado.status === 'pending_approval') {
      return DESTINO_DO_PENDENTE;
    }
    return DESTINO_DO_LOGIN;
  }
  if (estado.role === 'admin') {
    // B01 é o destino principal do admin ativo na Change 3; B02 continua
    // acessível pelo atalho do painel e por endereço direto.
    return estado.status === 'active' ? DESTINO_DO_ADMIN : DESTINO_DO_LOGIN;
  }
  if (estado.role === 'coach') {
    // O papel ainda não tem área funcional: A01 apresenta a saída da conta.
    return estado.status === 'active' ? DESTINO_DO_COACH : DESTINO_DO_LOGIN;
  }
  return DESTINO_DO_LOGIN;
}

// destinoDaGuardaDasRotasDeAtleta consulta a API a partir do cookie da
// requisição. Sessão recusada, resposta sem identidade ou falha de rede levam
// ao login.
export async function destinoDaGuardaDasRotasDeAtleta(
  valorDoCookie: string | null | undefined,
): Promise<DestinoDaGuarda | null> {
  const estado = await consultarSessaoPeloCookie(valorDoCookie);
  return destinoPeloEstado(estado);
}
