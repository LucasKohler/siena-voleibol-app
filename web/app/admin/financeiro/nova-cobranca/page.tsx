import { PaginaDaNovaCobranca } from '@/components/financeiro/pagina-da-nova-cobranca';

// Rota de B07 · Nova cobrança, sob o Financeiro do admin. O layout do grupo
// /admin já consultou a sessão e garante o admin ativo; a API revalida
// papel, versão de sessão e escopo financeiro da categoria do corpo na
// transação do lote. A categoria é a compartilhada com B01/B02/B03/B06 e o
// retorno volta a B06.
export default function PaginaAdminNovaCobranca() {
  return <PaginaDaNovaCobranca />;
}
