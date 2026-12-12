-- Origem explícita de liga na fila durável de push (Change 5, tarefa 4.2).
-- A nova coluna é nula nas linhas existentes: treino continua com
-- training_id + phase e boas-vindas com os três nulos. A restrição nova só
-- proíbe misturar a origem de liga com a de treino; a restrição anterior de
-- treino/fase permanece valendo.
-- +goose Up
ALTER TABLE push_deliveries
  ADD COLUMN league_stage_id uuid REFERENCES league_stages (id) ON DELETE CASCADE,
  ADD CONSTRAINT push_deliveries_liga_exclusiva_check
    CHECK (league_stage_id IS NULL OR (training_id IS NULL AND phase IS NULL));

-- +goose Down
ALTER TABLE push_deliveries
  DROP CONSTRAINT push_deliveries_liga_exclusiva_check,
  DROP COLUMN league_stage_id;
