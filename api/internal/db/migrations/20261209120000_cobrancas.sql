-- Cobranças do financeiro (change financeiro-pix, D1/D4). Uma cobrança por
-- atleta destinatário, com valor em centavos e vencimento como data civil.
-- O estado nasce 'open' e só muda pelas ações previstas na spec.
-- +goose Up
CREATE TABLE IF NOT EXISTS charges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id  text NOT NULL REFERENCES categories (id),
  athlete_id   uuid NOT NULL REFERENCES athlete_profiles (user_id),
  title        text NOT NULL CHECK (btrim(title) <> ''),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  due_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'overdue', 'receipt_under_review', 'paid', 'cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS charges_athlete_status_idx ON charges (athlete_id, status);
CREATE INDEX IF NOT EXISTS charges_category_status_idx ON charges (category_id, status);

-- Escopo financeiro do admin: NULL preserva os admins globais existentes
-- (todas as categorias), '{}' não autoriza nenhuma e a lista preenchida
-- autoriza somente as categorias indicadas. Sem default restritivo para
-- contas existentes; o vínculo de comissão (category_staff) não entra aqui.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS finance_category_ids text[];

-- +goose Down
ALTER TABLE users DROP COLUMN IF EXISTS finance_category_ids;
DROP TABLE IF EXISTS charges;
