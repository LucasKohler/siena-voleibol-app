import { Suspense } from 'react';
import { PaginaAgenda } from '@/components/agenda/pagina-agenda';

// Rota de A09. O grupo (atleta) já aplica a casca e a barra inferior; o
// proxy garante a sessão de atleta ativo antes desta página. A categoria, o
// mês e os destinos são decididos pela API a partir da sessão;
// `?evento=<uuid>` só escolhe qual evento abrir. A tela observa a query com
// useSearchParams, então a página a envolve na fronteira de Suspense que a
// pré-renderização estática exige, como nas demais rotas com a query; o
// fallback é o mesmo carregamento inicial da tela.
export default function AgendaDaCategoria() {
  return (
    <Suspense
      fallback={
        <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
          <p
            role="status"
            className="font-body text-body-lg text-on-surface-variant"
          >
            Carregando a agenda…
          </p>
        </main>
      }
    >
      <PaginaAgenda />
    </Suspense>
  );
}
