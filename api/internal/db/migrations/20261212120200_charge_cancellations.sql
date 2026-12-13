-- Auditoria do cancelamento auditável de cada cobrança (change
-- financeiro-pix, D4; tarefa 2.12). As três colunas nascem NULL e são
-- preenchidas juntas, na mesma transação da transição para 'cancelled',
-- quando o admin cancela uma cobrança 'open' ou 'overdue': motivo
-- aparado, autor da sessão e horário do banco. A migração é aditiva e
-- não altera linhas existentes: cobranças históricas e fixtures
-- congeladas com status 'cancelled' sem auditoria seguem com a tripla
-- NULL (estado final simulado), sem apagar histórico. A mutação real é
-- quem garante a tripla preenchida, e a coerência abaixo recusa qualquer
-- preenchimento parcial entre as três colunas.
-- +goose Up
ALTER TABLE charges
  ADD COLUMN cancellation_reason text
    CHECK (cancellation_reason IS NULL OR btrim(cancellation_reason) <> ''),
  ADD COLUMN cancelled_by uuid REFERENCES users (id),
  ADD COLUMN cancelled_at timestamptz;

ALTER TABLE charges
  ADD CONSTRAINT charges_cancellation_null_coherence_check CHECK (
    (cancellation_reason IS NULL AND cancelled_by IS NULL AND cancelled_at IS NULL)
    OR (cancellation_reason IS NOT NULL AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)
  );

-- +goose Down
ALTER TABLE charges
  DROP CONSTRAINT IF EXISTS charges_cancellation_null_coherence_check,
  DROP COLUMN IF EXISTS cancellation_reason,
  DROP COLUMN IF EXISTS cancelled_by,
  DROP COLUMN IF EXISTS cancelled_at;
