-- A recusa e a liberação de conta (13.2) usam a mesma trilha mínima de
-- cadastro_decisions das decisões anteriores. A restrição existente só aceitava
-- "approve" e "reclassify"; esta migração acrescenta as duas ações do par 13.
-- +goose Up
ALTER TABLE cadastro_decisions
  DROP CONSTRAINT IF EXISTS cadastro_decisions_action_check;
ALTER TABLE cadastro_decisions
  ADD CONSTRAINT cadastro_decisions_action_check
  CHECK (action IN ('approve','reclassify','reject','release'));

-- +goose Down
-- Preserve os registros históricos de recusa e liberação e aplique a regra
-- anterior às próximas gravações. O Up volta a validar toda a tabela.
ALTER TABLE cadastro_decisions
  DROP CONSTRAINT IF EXISTS cadastro_decisions_action_check;
ALTER TABLE cadastro_decisions
  ADD CONSTRAINT cadastro_decisions_action_check
  CHECK (action IN ('approve','reclassify')) NOT VALID;
