-- Limite de tentativas de login por chave: falhas recentes da janela móvel,
-- última falha, prazo e duração da pausa progressiva. A chave é a conta
-- (conta:<uuid>) ou a forma derivada de um identificador desconhecido
-- (ident:<sha256>), sem guardar o identificador em claro.
-- +goose Up
CREATE TABLE login_limits (
  subject         text PRIMARY KEY CHECK (btrim(subject) <> ''),
  failures        timestamptz[] NOT NULL DEFAULT ARRAY[]::timestamptz[],
  pause_until     timestamptz,
  pause_seconds   integer NOT NULL DEFAULT 0 CHECK (pause_seconds BETWEEN 0 AND 900),
  last_failure_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX login_limits_updated_idx ON login_limits (updated_at);

-- +goose Down
DROP TABLE login_limits;
