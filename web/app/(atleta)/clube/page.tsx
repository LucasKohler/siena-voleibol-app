import { PaginaClube } from '@/components/clube/pagina-clube';

// Rota de A18. O grupo (atleta) já aplica a casca e a barra inferior; o proxy
// garante a sessão de atleta ativo antes desta página.
export default function OClube() {
  return <PaginaClube />;
}
