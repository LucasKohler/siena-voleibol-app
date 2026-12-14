import { PaginaAniversarios } from '@/components/agenda/pagina-aniversarios';

// Rota de A10. O grupo (atleta) já aplica a casca e a barra inferior — o
// item Agenda permanece ativo neste subcaminho —; o proxy garante a sessão
// de atleta ativo antes desta página. A API devolve só nome, dia e mês de
// cada aniversariante ativo do mês corrente no fuso do clube.
export default function AgendaAniversariosDaCategoria() {
  return <PaginaAniversarios />;
}
