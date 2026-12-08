-- Sessões de treino, respostas de presença e idempotência da criação (D1).
-- B03 cria a série inteira na mesma transação; a chave por admin evita
-- duplicar a criação em retries. A categoria fica fixa na sessão para manter
-- o recorte das respostas e dos avisos, e os horários são timestamptz em UTC.
-- +goose Up
CREATE TABLE training_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id text NOT NULL REFERENCES categories (id),
  title       text NOT NULL CHECK (btrim(title) <> ''),
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz CHECK (ends_at IS NULL OR ends_at > starts_at),
  location    text NOT NULL CHECK (btrim(location) <> ''),
  notes       text CHECK (notes IS NULL OR btrim(notes) <> ''),
  series_id   uuid,
  revision    integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Próximo treino e listas por categoria na mesma ordenação de Home e A13.
CREATE INDEX training_sessions_category_starts_idx
  ON training_sessions (category_id, starts_at, id);

CREATE TABLE training_creation_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  idempotency_key text NOT NULL
    CHECK (btrim(idempotency_key) <> '' AND length(idempotency_key) <= 200),
  content_hash    text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  series_id       uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (admin_user_id, idempotency_key)
);

CREATE TABLE training_attendance (
  training_id uuid NOT NULL REFERENCES training_sessions (id) ON DELETE CASCADE,
  athlete_id  uuid NOT NULL REFERENCES athlete_profiles (user_id) ON DELETE CASCADE,
  status      text NOT NULL CHECK (status IN ('pending', 'going', 'absent')),
  reason      text CHECK (
    reason IS NULL OR reason IN ('work', 'studies', 'health', 'travel', 'injury', 'other')
  ),
  note        text CHECK (
    note IS NULL OR (btrim(note) <> '' AND char_length(note) <= 140)
  ),
  revision    integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (training_id, athlete_id),
  CHECK (status = 'absent' OR (reason IS NULL AND note IS NULL)),
  CHECK (status <> 'absent' OR reason IS NOT NULL)
);

CREATE INDEX training_attendance_athlete_idx ON training_attendance (athlete_id);

-- +goose Down
DROP TABLE training_attendance;
DROP TABLE training_creation_requests;
DROP TABLE training_sessions;
