import { NextResponse, type NextRequest } from 'next/server';
import { destinoDaGuardaDasRotasDeAtleta } from '@/lib/guarda-atleta';
import { nomeDoCookieDaSessao } from '@/lib/sessao-api';

// Proxy das rotas funcionais do atleta (D1/D2/D7). Roda antes da resolução da
// página, na convenção proxy.ts do Next 16, e encaminha o atleta pendente a A06
// mesmo enquanto as telas de Início, O Clube, Notificações, Meu Perfil, Agenda,
// Treino, Convocações e Cobranças ainda não existem. Sem sessão confirmada pela
// API, o visitante é mandado ao login; o atleta ativo segue para a página.
export async function proxy(request: NextRequest) {
  const destino = await destinoDaGuardaDasRotasDeAtleta(
    request.cookies.get(nomeDoCookieDaSessao)?.value,
  );

  // As páginas do atleta são privadas (D2): nem o redirecionamento nem a
  // continuação podem ser reutilizados por cache compartilhado.
  if (destino === null) {
    const continuacao = NextResponse.next();
    continuacao.headers.set('Cache-Control', 'no-store');
    return continuacao;
  }

  const redirecionamento = NextResponse.redirect(
    new URL(destino, request.url),
  );
  redirecionamento.headers.set('Cache-Control', 'no-store');
  return redirecionamento;
}

// O matcher precisa de valores literais e cobre as rotas funcionais do atleta,
// inclusive subcaminhos futuros. O grupo administrativo fica de fora: B01, B02
// e /admin/notificacoes são decididos por web/app/admin/layout.tsx, e um
// redirecionamento daqui para /admin criaria laço.
export const config = {
  matcher: [
    '/inicio/:path*',
    '/clube/:path*',
    '/notificacoes/:path*',
    '/meu-perfil/:path*',
    '/agenda/:path*',
    '/treino/:path*',
    '/convocacoes/:path*',
    '/cobrancas/:path*',
  ],
};
