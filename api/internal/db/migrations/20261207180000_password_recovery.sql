-- Acesso temporário de recuperação de senha de A20 (D4). O admin emite um
-- segredo de uso único e entrega manualmente ao titular; o banco guarda só o
-- hash do segredo, quem emitiu, para qual conta e o prazo curto de 30 minutos.
-- O índice parcial garante no máximo um acesso ativo por conta: emitir de novo
-- revoga o anterior na mesma transação.
-- +goose Up
CREATE TABLE password_recovery_accesses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  issued_by   uuid NOT NULL REFERENCES users (id),
  token_hash  text NOT NULL UNIQUE CHECK (btrim(token_hash) <> ''),
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX password_recovery_accesses_active_idx
  ON password_recovery_accesses (user_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE INDEX password_recovery_accesses_expiry_idx
  ON password_recovery_accesses (expires_at);

-- +goose Down
DROP TABLE password_recovery_accesses;
