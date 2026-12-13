import { PaginaDoFinanceiro } from '@/components/financeiro/pagina-do-financeiro';

// Rota de B06 · Financeiro. O layout do grupo /admin já consultou a sessão e
// garante o admin ativo; a proteção e a identidade continuam vindo do
// servidor, e a API é a autoridade sobre sessão, escopo financeiro de cada
// categoria e edição do PIX global. A composição mantém a configuração do
// PIX do clube e monta a fila de comprovantes em análise recortada pela
// categoria compartilhada, com o destino para B07 (Nova cobrança).
export default function PaginaAdminFinanceiro() {
  return <PaginaDoFinanceiro />;
}
