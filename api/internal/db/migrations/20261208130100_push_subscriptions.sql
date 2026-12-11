-- Inscrições Web Push por instalação e destino (D3). A inscrição pertence a um
-- único titular ativo por destino e por instalação; o vínculo de sessão é
-- opaco e serve para revogar a inscrição no logout da instalação, sem guardar
-- o valor da credencial. A revisão é a geração capturada pela fila de disparo,
-- impedindo entregar eventos da conta anterior após uma reatribuição.
-- +goose Up
CREATE TABLE push_subscriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  installation_id uuid NOT NULL,
  endpoint        text NOT NULL
    CHECK (endpoint LIKE 'https://%' AND length(endpoint) <= 2048),
  p256dh          text NOT NULL CHECK (length(p256dh) <= 200),
  auth            text NOT NULL CHECK (length(auth) <= 100),
  status          text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  welcome_consent boolean NOT NULL DEFAULT false,
  session_binding text CHECK (session_binding IS NULL OR btrim(session_binding) <> ''),
  revision        integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (endpoint, installation_id)
);

-- Um único titular ativo por destino e uma única inscrição ativa por
-- instalação; desativar libera o destino e a instalação para uma nova inscrição.
CREATE UNIQUE INDEX push_subscriptions_endpoint_ativo_idx
  ON push_subscriptions (endpoint) WHERE status = 'active';
CREATE UNIQUE INDEX push_subscriptions_installation_ativo_idx
  ON push_subscriptions (installation_id) WHERE status = 'active';

-- Revogação no logout da instalação pelo vínculo opaco da sessão.
CREATE INDEX push_subscriptions_session_binding_idx
  ON push_subscriptions (session_binding) WHERE session_binding IS NOT NULL;

-- Seleção das inscrições elegíveis de uma conta.
CREATE INDEX push_subscriptions_user_status_idx
  ON push_subscriptions (user_id, status);

-- +goose Down
DROP TABLE push_subscriptions;
