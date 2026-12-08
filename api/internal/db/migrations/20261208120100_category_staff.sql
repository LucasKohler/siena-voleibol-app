-- Vínculos explícitos da comissão por categoria (D3). O profissional não é
-- conta de login: o vínculo guarda apenas o nome de exibição e a função do
-- clube, e o mesmo profissional pode ter um vínculo em cada categoria que
-- atende. Os registros são provisionados com os dados reais do clube.
-- +goose Up
CREATE TABLE category_staff (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id    text NOT NULL REFERENCES categories (id),
  display_name   text NOT NULL CHECK (btrim(display_name) <> ''),
  function_label text NOT NULL CHECK (btrim(function_label) <> ''),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX category_staff_category_idx
  ON category_staff (category_id, display_name, id);

-- +goose Down
DROP TABLE category_staff;
