import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { ProvedorDoAdmin } from '@/components/admin/contexto-admin';
import { BarraInferior } from '@/components/ui/barra-inferior';
import { consultarSessao } from '@/lib/sessao';

// Grupo administrativo: a proteção roda no servidor antes da resolução da
// página, como em D2/D5. A API é a autoridade sobre a sessão, então o layout
// reutiliza a consulta compartilhada em lib/sessao.ts e nunca renderiza para
// quem não é admin ativo. A barra inferior fica aqui para acompanhar o painel
// e as telas auxiliares, que mantêm o retorno a B01 sem renderizar outra. A
// identidade confirmada também alimenta a chave por conta da categoria
// compartilhada entre B01, B02, B03 e a consulta de etapas de B04 (D2/D6),
// acessível pelo painel como tela auxiliar dele, sem item próprio na barra.
// O Financeiro (B06/B07) é módulo próprio da barra desde a entrega de
// A11/A12; a guarda e o escopo financeiro de cada categoria continuam
// decididos pela API a cada pedido. A Agenda (B08) entra na barra com a
// mesma guarda do layout: a categoria compartilhada e o recorte de cada
// leitura e mutação continuam decididos pela API a cada pedido.

export default async function LayoutAdministrativo({
  children,
}: {
  children: ReactNode;
}) {
  const estado = await consultarSessao();

  if (estado === null) {
    redirect('/login');
  }
  if (estado.role !== 'admin' || estado.status !== 'active') {
    redirect('/');
  }

  return (
    <ProvedorDoAdmin adminId={estado.user_id}>
      <div className="flex min-h-dvh w-full flex-col">
        {children}
        <BarraInferior
          variante="admin"
          modulosDisponiveis={['/admin', '/admin/agenda', '/admin/treinos', '/admin/convocacoes', '/admin/financeiro']}
        />
      </div>
    </ProvedorDoAdmin>
  );
}
