import { PaginaConvocacoes } from '@/components/convocacoes/pagina-convocacoes';

// Rota de A15/A17. O grupo (atleta) já aplica a casca e a barra inferior; o
// proxy garante a sessão de atleta ativo antes desta página. A categoria, a
// elegibilidade e o estado efetivo da etapa são decididos pela API a partir
// da sessão; `?etapa=<uuid>` só escolhe qual etapa abrir.
export default function ConvocacoesDaCategoria() {
  return <PaginaConvocacoes />;
}
