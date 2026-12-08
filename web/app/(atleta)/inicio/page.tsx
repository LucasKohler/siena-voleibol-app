import { PaginaInicio } from '@/components/inicio/pagina-inicio';

// Rota de A07/A08. O grupo (atleta) já aplica a casca e a barra inferior; o
// proxy garante a sessão de atleta ativo antes desta página. A variante visual
// é decidida pela categoria devolvida pela API.
export default function InicioDaCategoria() {
  return <PaginaInicio />;
}
