-- Configuração global do clube (change financeiro-pix, D2): o código PIX
-- copia-e-cola único (ClubSettings.pixCopyPaste), com a autoria e o horário
-- da edição. A tabela é um singleton do clube: a linha id=1 nasce com nulls
-- (PIX ainda não configurado) e a primeira edição a preenche; o CHECK em id
-- impede uma segunda configuração paralela.
-- +goose Up
CREATE TABLE IF NOT EXISTS club_settings (
  id             integer PRIMARY KEY CHECK (id = 1),
  pix_copy_paste text,
  updated_by     uuid REFERENCES users (id),
  updated_at     timestamptz
);

INSERT INTO club_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- +goose Down
DROP TABLE IF EXISTS club_settings;
