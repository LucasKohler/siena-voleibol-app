import { Suspense } from 'react';
import { PaginaConvocacoes } from '@/components/convocacoes/pagina-convocacoes';

// Rota de A15/A17. O grupo (atleta) já aplica a casca e a barra inferior; o
// proxy garante a sessão de atleta ativo antes desta página. A categoria, a
// elegibilidade e o estado efetivo da etapa são decididos pela API a partir
// da sessão; `?etapa=<uuid>` só escolhe qual etapa abrir. A tela observa a
// query com useSearchParams, então a página a envolve na fronteira de
// Suspense que a pré-renderização estática exige, como nas demais rotas
// com a query; o fallback é o mesmo carregamento inicial da tela.
export default function ConvocacoesDaCategoria() {
  return (
    <Suspense
      fallback={
        <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
          <p
            role="status"
            className="font-body text-body-lg text-on-surface-variant"
          >
            Carregando as suas convocações…
          </p>
        </main>
      }
    >
      <PaginaConvocacoes />
    </Suspense>
  );
}
