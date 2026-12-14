import type { ReactNode } from 'react';
import { BarraInferior } from '@/components/ui/barra-inferior';

// Casca das rotas funcionais do atleta (D1). A guarda continua no proxy.ts;
// este layout só fixa a coluna, deixa o conteúdo rolar até o fim e mantém a
// barra inferior presente também nas telas auxiliares, onde ela é o retorno
// para a Home. As páginas do grupo não repetem a barra nem a altura mínima.
export default function LayoutDoAtleta({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh w-full flex-col">
      {children}
      <BarraInferior
        variante="atleta"
        modulosDisponiveis={['/inicio', '/agenda', '/treino', '/convocacoes', '/cobrancas']}
      />
    </div>
  );
}
