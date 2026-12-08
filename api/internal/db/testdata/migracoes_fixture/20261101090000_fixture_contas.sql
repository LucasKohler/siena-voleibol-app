-- Migração sintética dos testes de db: independente da fixture seguinte.
-- +goose Up
CREATE TABLE fixture_contas_teste (
  id    text PRIMARY KEY,
  papel text NOT NULL CHECK (papel IN ('athlete','coach','admin'))
);
INSERT INTO fixture_contas_teste (id, papel) VALUES ('conta_sintetica', 'athlete');

-- +goose Down
DROP TABLE fixture_contas_teste;
