import { PaginaNotificacoes } from '@/components/notificacoes/pagina-notificacoes';

// Rota de A21 no contexto administrativo. O layout de /admin já consultou a
// sessão e garante o admin ativo; a central lê a própria caixa pessoal e o
// retorno permanece em B01, sem herdar a categoria selecionada no painel.
export default function NotificacoesDoAdmin() {
  return <PaginaNotificacoes contexto="admin" />;
}
