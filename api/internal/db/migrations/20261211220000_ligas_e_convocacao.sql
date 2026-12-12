-- Etapas de liga, disponibilidades, vagas por grupo e convocações (Change 5).
-- O cancelamento é um estado da etapa (status = 'cancelled') que preserva o
-- histórico; as cascatas só valem para a exclusão física da etapa ou do atleta.
-- +goose Up
CREATE TABLE league_stages (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id               text NOT NULL REFERENCES categories (id),
  league_name               text NOT NULL CHECK (btrim(league_name) <> ''),
  title                     text NOT NULL CHECK (btrim(title) <> ''),
  starts_at                 timestamptz NOT NULL,
  location                  text NOT NULL CHECK (btrim(location) <> ''),
  availability_deadline_at  timestamptz NOT NULL,
  publication_forecast_at   timestamptz NOT NULL,
  status                    text NOT NULL DEFAULT 'open_availability'
    CHECK (status IN ('open_availability', 'closed_waiting_list', 'published', 'cancelled')),
  revision                  integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  published_at              timestamptz,
  cancelled_at              timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CHECK (availability_deadline_at < publication_forecast_at
         AND publication_forecast_at < starts_at)
);

-- Próximos eventos da categoria (Home e leitura de agenda).
CREATE INDEX league_stages_category_starts_idx
  ON league_stages (category_id, starts_at, id);

-- Encerramento das etapas vencidas pelo prazo de disponibilidade.
CREATE INDEX league_stages_deadline_idx
  ON league_stages (availability_deadline_at, id)
  WHERE status = 'open_availability';

CREATE TABLE stage_availabilities (
  stage_id   uuid NOT NULL REFERENCES league_stages (id) ON DELETE CASCADE,
  athlete_id uuid NOT NULL REFERENCES athlete_profiles (user_id) ON DELETE CASCADE,
  available  boolean NOT NULL,
  revision   integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stage_id, athlete_id)
);

CREATE TABLE league_stage_position_slots (
  stage_id       uuid NOT NULL REFERENCES league_stages (id) ON DELETE CASCADE,
  position_group text NOT NULL CHECK (position_group IN (
    'setter', 'outside_hitter', 'middle_blocker', 'opposite', 'libero', 'unassigned')),
  vacancies      integer NOT NULL CHECK (vacancies >= 0),
  PRIMARY KEY (stage_id, position_group)
);

CREATE TABLE call_ups (
  stage_id       uuid NOT NULL REFERENCES league_stages (id) ON DELETE CASCADE,
  athlete_id     uuid NOT NULL REFERENCES athlete_profiles (user_id) ON DELETE CASCADE,
  position_group text NOT NULL CHECK (position_group IN (
    'setter', 'outside_hitter', 'middle_blocker', 'opposite', 'libero', 'unassigned')),
  published_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stage_id, athlete_id)
);

-- +goose Down
DROP TABLE call_ups;
DROP TABLE stage_availabilities;
DROP TABLE league_stage_position_slots;
DROP TABLE league_stages;
