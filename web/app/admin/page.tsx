import { PaginaAdminPainel } from '@/components/admin/pagina-admin-painel';

// Rota de B01. O layout do grupo /admin já consultou a sessão e garante o
// admin ativo; a tela cliente lê o painel real e compartilha a categoria com
// B02. A proteção e a identidade continuam vindo do servidor.
export default function PainelAdministrativo() {
  return <PaginaAdminPainel />;
}
