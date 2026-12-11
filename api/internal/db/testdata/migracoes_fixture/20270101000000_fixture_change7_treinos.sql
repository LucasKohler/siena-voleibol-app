-- Migração sintética dos testes da Change 4: simula uma migração independente
-- da Change 7 já aplicada, com timestamp maior que as migrações da Change 4.
-- O harness de overlay a embute no catálogo para provar que a Change 4 pode
-- ser aplicada fora de ordem, abaixo da versão mais alta registrada.
-- +goose Up
CREATE TABLE fixture_change7_treinos_teste (
  id       integer PRIMARY KEY,
  marcador text NOT NULL
);
INSERT INTO fixture_change7_treinos_teste (id, marcador) VALUES (1, 'preservar');

-- +goose Down
DROP TABLE fixture_change7_treinos_teste;
