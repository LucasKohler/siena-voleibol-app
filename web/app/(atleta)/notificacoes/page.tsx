import { PaginaNotificacoes } from '@/components/notificacoes/pagina-notificacoes';

// Rota de A21 no contexto do atleta. O grupo (atleta) já aplica a casca e a
// barra inferior; o proxy garante a sessão de atleta ativo antes da página. O
// mesmo componente usado pelo admin mantém o retorno para /inicio.
export default function NotificacoesDoAtleta() {
  return <PaginaNotificacoes contexto="atleta" />;
}
