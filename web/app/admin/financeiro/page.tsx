import { ConfiguracaoDoPix } from '@/components/financeiro/configuracao-do-pix';

// Rota de B06 · Financeiro. O layout do grupo /admin já consultou a sessão e
// garante o admin ativo; a proteção e a identidade continuam vindo do
// servidor, e a API é a autoridade sobre quem edita o PIX global. Nesta
// tarefa o painel recebe as Configurações do financeiro (o código PIX global
// do clube, D2); a fila de comprovantes e a revisão entram nas tarefas
// próprias de B06.
export default function PaginaAdminFinanceiro() {
  return (
    <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
      <main className="flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
        <header className="flex flex-col gap-space-1">
          <span className="font-label text-label-sm uppercase text-carmim-600">
            Gestão
          </span>
          <h1 className="font-headline text-headline-lg text-on-surface">
            Financeiro
          </h1>
        </header>

        <ConfiguracaoDoPix />
      </main>
    </div>
  );
}
