-- Migração sintética dos testes de db: independente da fixture anterior.
-- +goose Up
CREATE TABLE fixture_auditoria_teste (
  marcador text PRIMARY KEY
);
INSERT INTO fixture_auditoria_teste (marcador) VALUES ('preservar');

-- +goose Down
DROP TABLE fixture_auditoria_teste;
