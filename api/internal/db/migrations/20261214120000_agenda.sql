-- Eventos do clube publicados pelo admin (B08) e o pedido de publicação
-- idempotente de cada publicação, seguindo o padrão do B03 (treinos):
-- uuid com gen_random_uuid(), instantes com default now() e a chave de
-- idempotência única por admin comparada pela impressão do conteúdo
-- normalizado. category_id nulo representa audiência geral; cada
-- ocorrência da série semanal se vincula ao mesmo pedido.
-- +goose Up
CREATE TABLE club_event_creation_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id   uuid NOT NULL REFERENCES users (id),
  idempotency_key text NOT NULL
    CHECK (btrim(idempotency_key) <> '' AND length(idempotency_key) <= 200),
  content_hash    text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (admin_user_id, idempotency_key)
);

CREATE TABLE club_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creation_request_id uuid NOT NULL REFERENCES club_event_creation_requests (id),
  category_id         text REFERENCES categories (id),
  type                text NOT NULL
    CHECK (type IN ('game', 'friendly', 'tryout', 'social')),
  title               text NOT NULL CHECK (btrim(title) <> ''),
  starts_at           timestamptz NOT NULL,
  location            text NOT NULL CHECK (btrim(location) <> ''),
  description         text CHECK (description IS NULL OR btrim(description) <> ''),
  revision            integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  cancelled_at        timestamptz
);

-- Leitura do calendário mensal por categoria e início, com o id como
-- desempate, no mesmo padrão dos treinos.
CREATE INDEX club_events_category_starts_idx
  ON club_events (category_id, starts_at, id);

-- +goose Down
DROP TABLE club_events;
DROP TABLE club_event_creation_requests;
