-- +goose Up
CREATE TABLE categories (
  id         text PRIMARY KEY,
  name       text NOT NULL UNIQUE,
  gender     text NOT NULL CHECK (gender IN ('male','female')),
  level      text NOT NULL CHECK (level IN ('competition','base')),
  sort_order smallint NOT NULL UNIQUE
);
INSERT INTO categories VALUES
  ('masc_comp','Masculino Competição','male','competition',1),
  ('masc_base','Masculino Base','male','base',2),
  ('fem_comp','Feminino Competição','female','competition',3),
  ('fem_base','Feminino Base','female','base',4);

-- +goose Down
DROP TABLE categories;
