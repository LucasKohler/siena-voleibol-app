-- Ficha do atleta, associada à conta e à categoria do clube. A categoria
-- declarada é revisada pelo admin antes da aprovação da conta.
-- +goose Up
CREATE TABLE athlete_profiles (
  user_id            uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (btrim(name) <> ''),
  birth_date         date NOT NULL,
  primary_position   text NOT NULL CHECK (btrim(primary_position) <> ''),
  secondary_position text CHECK (secondary_position IS NULL OR btrim(secondary_position) <> ''),
  jersey_number      smallint CHECK (jersey_number IS NULL OR jersey_number BETWEEN 0 AND 99),
  category_id        text NOT NULL REFERENCES categories (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX athlete_profiles_category_idx ON athlete_profiles (category_id);

-- +goose Down
DROP TABLE athlete_profiles;
