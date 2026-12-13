import { rotuloDoEstadoDaCobranca } from './cobrancas-do-atleta-api';

// Selo do estado persistido da cobrança em A11/A12: o rótulo vem do
// estado da API (open/overdue/receipt_under_review/paid/cancelled) e a
// cor acompanha a leitura da tela de referência — carmim para atrasada,
// atenção para em aberto, info para em análise, sucesso para paga e
// neutro para cancelada. Estado futuro/desconhecido aparece com o
// próprio texto, com a cor neutra, nunca como um estado conhecido.
const CLASSES_DO_ESTADO: Record<string, string> = {
  open: 'bg-atencao-suave text-atencao',
  overdue: 'bg-carmim-100 text-carmim-600',
  receipt_under_review: 'bg-info-suave text-info',
  paid: 'bg-sucesso-suave text-sucesso',
  cancelled: 'bg-surface-container-low text-on-surface-variant',
};

const CLASSES_DO_PONTO: Record<string, string> = {
  open: 'bg-atencao',
  overdue: 'bg-carmim-600',
  receipt_under_review: 'bg-info',
  paid: 'bg-sucesso',
  cancelled: 'bg-on-surface-variant',
};

export function SeloDaCobranca({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full px-space-3 py-1 font-label text-label-sm font-bold ${
        CLASSES_DO_ESTADO[status] ?? 'bg-surface-container-low text-on-surface-variant'
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${CLASSES_DO_PONTO[status] ?? 'bg-on-surface-variant'}`}
      />
      {rotuloDoEstadoDaCobranca(status)}
    </span>
  );
}
