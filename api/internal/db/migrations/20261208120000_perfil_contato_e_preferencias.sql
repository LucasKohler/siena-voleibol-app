-- Ficha do atleta ganha o contato de WhatsApp, a revisão e as preferências de
-- push da Change 3 (D4). O contato nasce copiado do identificador de login e
-- pode ser removido sem afetar users.phone; a revisão da ficha é separada da
-- revisão da análise de cadastro e serializa as edições do titular.
-- +goose Up
ALTER TABLE athlete_profiles
  ADD COLUMN contact_phone text
    CHECK (contact_phone IS NULL OR contact_phone ~ '^[+][1-9][0-9]{7,14}$'),
  ADD COLUMN profile_revision integer NOT NULL DEFAULT 1
    CHECK (profile_revision > 0),
  ADD COLUMN push_training_reminders boolean NOT NULL DEFAULT false,
  ADD COLUMN push_league_and_billing boolean NOT NULL DEFAULT false;

-- Perfis existentes herdam o telefone já usado no login; contas por e-mail ou
-- Google continuam sem contato.
UPDATE athlete_profiles AS p
SET contact_phone = u.phone
FROM users AS u
WHERE u.id = p.user_id AND u.phone IS NOT NULL;

-- +goose Down
ALTER TABLE athlete_profiles
  DROP COLUMN contact_phone,
  DROP COLUMN profile_revision,
  DROP COLUMN push_training_reminders,
  DROP COLUMN push_league_and_billing;
