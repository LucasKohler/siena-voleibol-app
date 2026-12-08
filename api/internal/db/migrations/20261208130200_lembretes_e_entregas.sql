-- Fases de lembrete e fila durável de disparos (D4). A fase consumida é a vaga
-- do disparo por treino; a fila registra um item por evento e inscrição, com a
-- revisão da inscrição capturada no evento e o resultado da tentativa. As
-- réplicas reservam itens pendentes na ordem de criação.
-- +goose Up
CREATE TABLE training_reminder_phases (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  training_id uuid NOT NULL REFERENCES training_sessions (id) ON DELETE CASCADE,
  phase       text NOT NULL CHECK (phase IN ('24h', '5h', 'manual')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (training_id, phase)
);

CREATE TABLE push_deliveries (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_event_key      text NOT NULL
    CHECK (btrim(source_event_key) <> '' AND length(source_event_key) <= 300),
  subscription_id       uuid NOT NULL REFERENCES push_subscriptions (id) ON DELETE CASCADE,
  notification_id       uuid REFERENCES notifications (id) ON DELETE SET NULL,
  training_id           uuid REFERENCES training_sessions (id) ON DELETE CASCADE,
  phase                 text CHECK (phase IS NULL OR phase IN ('24h', '5h', 'manual')),
  status                text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'uncertain')),
  attempts              integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  subscription_revision integer NOT NULL DEFAULT 1 CHECK (subscription_revision > 0),
  last_attempt_at       timestamptz,
  sent_at               timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_event_key, subscription_id),
  CHECK ((training_id IS NULL) = (phase IS NULL))
);

-- Reserva das réplicas na ordem de criação, sem varrer itens já concluídos.
CREATE INDEX push_deliveries_pendentes_idx
  ON push_deliveries (created_at, id) WHERE status = 'pending';

-- Revogação e limpeza por inscrição.
CREATE INDEX push_deliveries_subscription_idx
  ON push_deliveries (subscription_id);

-- +goose Down
DROP TABLE push_deliveries;
DROP TABLE training_reminder_phases;
