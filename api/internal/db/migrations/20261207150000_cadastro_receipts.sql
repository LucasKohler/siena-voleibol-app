-- Recibo temporário da confirmação de A05. A confirmação do mesmo rascunho,
-- inclusive de duas requisições simultâneas que compartilham o cookie anterior,
-- recupera o atleta já criado sem repetir conta, perfil nem promoção de sessão.
-- Guarda somente o hash do token SCS anterior e a conta resultante, com prazo
-- curto, sem dados do rascunho nem token em claro.
-- +goose Up
CREATE TABLE cadastro_receipts (
  token_hash text PRIMARY KEY CHECK (btrim(token_hash) <> ''),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX cadastro_receipts_expiry_idx ON cadastro_receipts (expires_at);

-- +goose Down
DROP TABLE cadastro_receipts;
