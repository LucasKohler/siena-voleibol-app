-- Envios de comprovante PIX de uma cobrança (change financeiro-pix, D3/D4).
-- Uma linha por envio, preservando o histórico quando a cobrança volta a
-- 'open' após uma recusa e recebe novo arquivo: o vínculo é do envio, não
-- da cobrança. O objeto fica no bucket privado comprovantes sob a chave
-- gerada pelo servidor (object_key, única); esta tabela não guarda URL nem
-- credencial, e a leitura assinada é autorizada a cada emissão.
-- +goose Up
CREATE TABLE IF NOT EXISTS charge_receipts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_id    uuid NOT NULL REFERENCES charges (id),
  sender_id    uuid NOT NULL REFERENCES users (id),
  object_key   text NOT NULL UNIQUE CHECK (btrim(object_key) <> ''),
  submitted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS charge_receipts_charge_submitted_idx
  ON charge_receipts (charge_id, submitted_at);

-- +goose Down
DROP TABLE IF EXISTS charge_receipts;
