-- Fluxos Google de uso único: guarda só o SHA-256 do state e o prazo curto do
-- retorno. O state, o nonce e o verificador PKCE continuam na sessão SCS; a
-- linha aqui serializa a reivindicação entre retornos simultâneos.
-- +goose Up
CREATE TABLE google_flows (
  state_hash bytea PRIMARY KEY CHECK (octet_length(state_hash) = 32),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX google_flows_expires_at_idx ON google_flows (expires_at);

-- +goose Down
DROP TABLE google_flows;
