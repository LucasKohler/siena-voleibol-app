-- Trilha mínima das decisões administrativas de B02. Cada aprovação ou
-- reclassificação grava, na mesma transação que altera a conta e a ficha, quem
-- decidiu, a ação, a categoria revisada e a nova revisão. A recusa e a
-- liberação do par 13 acrescentam suas próprias ações a esta tabela.
-- +goose Up
CREATE TABLE cadastro_decisions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  admin_id             uuid NOT NULL REFERENCES users (id),
  action               text NOT NULL CHECK (action IN ('approve','reclassify')),
  previous_category_id text REFERENCES categories (id),
  category_id          text REFERENCES categories (id),
  revision             integer NOT NULL CHECK (revision > 0),
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX cadastro_decisions_user_idx ON cadastro_decisions (user_id, created_at, id);

-- +goose Down
DROP TABLE cadastro_decisions;
