-- Recibo de A05 com a versão original e a resposta original mínima. O reenvio
-- por um cookie anterior devolve o mesmo papel, status e revisão sem ler o
-- estado vivo da conta; a versão de sessão gravada é a checagem que recusa,
-- reclassificação ou reset invalidam. A sessão que promoveu o cadastro guarda
-- só o hash da chave primária para o logout retirar exatamente este recibo. Os
-- recibos anteriores a esta migração são temporários e não têm vínculo
-- verificável com a versão, então são descartados.
-- +goose Up
DELETE FROM cadastro_receipts;

ALTER TABLE cadastro_receipts
  ADD COLUMN session_version integer NOT NULL CHECK (session_version > 0),
  ADD COLUMN role text NOT NULL CHECK (role IN ('athlete', 'coach', 'admin')),
  ADD COLUMN status text NOT NULL CHECK (status IN ('pending_approval', 'active', 'rejected')),
  ADD COLUMN revision integer NOT NULL CHECK (revision > 0);

-- +goose Down
-- A migração anterior não conhece a versão original e voltaria a aceitar estes
-- recibos transitórios; descarte-os ao reverter.
DELETE FROM cadastro_receipts;

ALTER TABLE cadastro_receipts
  DROP COLUMN revision,
  DROP COLUMN status,
  DROP COLUMN role,
  DROP COLUMN session_version;
