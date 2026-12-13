-- Auditoria da revisão manual de cada envio de comprovante (change
-- financeiro-pix, D4/D5; tarefa 2.10). Uma linha por envio em
-- charge_receipts: os três campos nascem NULL (envio pendente) e são
-- preenchidos juntos, na mesma transação da transição da cobrança, quando
-- o admin confirma ('confirmed' -> cobrança 'paid') ou recusa
-- ('rejected' -> cobrança 'open'). Envios já existentes ficam pendentes,
-- sem apagar histórico nem objetos guardados.
-- +goose Up
ALTER TABLE charge_receipts
  ADD COLUMN reviewed_by uuid REFERENCES users (id),
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN review_outcome text
    CHECK (review_outcome IN ('confirmed', 'rejected'));

ALTER TABLE charge_receipts
  ADD CONSTRAINT charge_receipts_review_null_coherence_check CHECK (
    (reviewed_by IS NULL AND reviewed_at IS NULL AND review_outcome IS NULL)
    OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_outcome IS NOT NULL)
  );

-- +goose Down
ALTER TABLE charge_receipts
  DROP CONSTRAINT IF EXISTS charge_receipts_review_null_coherence_check,
  DROP COLUMN IF EXISTS reviewed_by,
  DROP COLUMN IF EXISTS reviewed_at,
  DROP COLUMN IF EXISTS review_outcome;
