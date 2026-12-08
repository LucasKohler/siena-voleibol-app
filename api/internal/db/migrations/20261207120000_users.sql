-- Contas do clube: identidade local (e-mail ou telefone) ou Google, papel e
-- estado administrativo. A revisão serializa as decisões do admin; a versão de
-- sessão invalida tokens emitidos antes de recusa, reclassificação ou troca de
-- senha.
-- +goose Up
CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            text UNIQUE CHECK (email = lower(btrim(email)) AND email <> ''),
  phone            text UNIQUE CHECK (phone ~ '^[+][1-9][0-9]{7,14}$'),
  google_sub       text UNIQUE CHECK (btrim(google_sub) <> ''),
  password_hash    text,
  role             text NOT NULL DEFAULT 'athlete' CHECK (role IN ('athlete','coach','admin')),
  status           text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval','active','rejected')),
  revision         integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  session_version  integer NOT NULL DEFAULT 1 CHECK (session_version > 0),
  rejection_reason text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL OR google_sub IS NOT NULL)
);

-- +goose Down
DROP TABLE users;
