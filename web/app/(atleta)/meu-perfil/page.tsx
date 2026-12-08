import { PaginaMeuPerfil } from '@/components/perfil/pagina-meu-perfil';

// Rota de A22. O grupo (atleta) já aplica a casca e a barra inferior; o proxy
// garante a sessão de atleta ativo antes desta página. A tela lê e grava a
// própria ficha pela API de mesma origem.
export default function MeuPerfil() {
  return <PaginaMeuPerfil />;
}
