-- Caixa de notificações interna (D5). Cada aviso pertence a uma conta e pode
-- carregar a categoria vigente; a chave estável do evento de negócio evita
-- duplicar o aviso em retries e preserva a leitura original. A categoria é
-- opcional para o aviso administrativo sem recorte de categoria.
-- +goose Up
CREATE TABLE notifications (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  category_id       text REFERENCES categories (id),
  type              text NOT NULL,
  source_event_key  text NOT NULL,
  resource_id       text,
  title             text NOT NULL,
  body              text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  read_at           timestamptz,
  UNIQUE (recipient_user_id, type, source_event_key)
);

-- Leitura da caixa por destinatário na ordem created_at DESC, id DESC.
CREATE INDEX notifications_recipient_created_idx
  ON notifications (recipient_user_id, created_at DESC, id DESC);

-- +goose Down
DROP TABLE notifications;
