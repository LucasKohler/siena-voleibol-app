import { PaginaTreino } from '@/components/treinos/pagina-treino';

// Rota de A13. O grupo (atleta) já aplica a casca e a barra inferior; o proxy
// garante a sessão de atleta ativo antes desta página. A semana, o treino e o
// recorte de categoria são decididos pela API a partir da sessão.
export default function TreinoDaCategoria() {
  return <PaginaTreino />;
}
