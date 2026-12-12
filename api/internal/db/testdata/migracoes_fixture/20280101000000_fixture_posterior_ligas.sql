-- Migração sintética dos testes da Change 5: simula uma migração independente
-- de timestamp posterior já aplicada (como a de outra branch paralela
-- implantada primeiro). O harness de overlay embute este arquivo no catálogo
-- para provar que a Change 5 pode ser aplicada fora de ordem, abaixo da
-- versão mais alta registrada, sem reaplicar a posterior. O timestamp fica
-- acima da base da Change 4 e de qualquer migração da Change 5.
-- +goose Up
CREATE TABLE fixture_posterior_ligas_teste (
  id       integer PRIMARY KEY,
  marcador text NOT NULL
);
INSERT INTO fixture_posterior_ligas_teste (id, marcador) VALUES (1, 'preservar');

-- +goose Down
DROP TABLE fixture_posterior_ligas_teste;
