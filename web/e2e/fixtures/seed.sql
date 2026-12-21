-- Massa sintetica E2E (tarefa 1.2 da cobertura-e2e-integral).
--
-- Contrato com o runner (scripts/testar-e2e.ps1):
--   * roda UMA vez, num banco recem-migrado e ainda sem a massa, depois do
--     `api seed admin` (o admin principal do smoke e pre-existente aqui);
--   * os marcadores __HASH_<chave>__ sao substituidos pelos hashes Argon2id
--     de contas-sementes.json, gerados em tempo de execucao pelo semeador
--     (web/e2e/fixtures/semeador.go); __ADMIN_PRINCIPAL_EMAIL__ recebe o
--     identificador sintetico da execucao; __PIX_CONFIGURADO__ recebe 'sim'
--     ou 'nao' (variante sem PIX configurado);
--   * as datas sao relativas ao instante da seed, para a massa ser coerente
--     em qualquer dia do mes de execucao: mesmo mes para treino+etapa+evento,
--     aniversariantes do mes corrente, vencimentos passados/futuros e, nas
--     ligas, prazo/previsao da etapa aberta entre o instante da seed e o
--     inicio dela (o job EncerrarVencidas nao pode fecha-la antes da suite)
--     e prazos passados nas fechada/publicada/cancelada, sempre com
--     prazo < previsao < inicio (CHECK da tabela);
--   * ids fixos no prefixo e2000000-... para a verificacao
--     (verificacao.spec.ts) cruzar banco, API e objetos do S3.
--
-- Nenhum dado aqui e' de producao: e-mails @siena.invalid, telefones
-- ficticios +555199999xxxx, nomes de teste e valores em centavos conhecidos.
-- O script inteiro roda numa transacao so; qualquer erro desfaz a massa.

BEGIN;

-- Ancoras da execucao: inicio do mes corrente (parede SP), instante da seed
-- e admin principal. As colunas etapa5xx_* derivam os instantes das ligas
-- do instante da seed (ver a secao de ligas): o inicio da aberta (501) e o
-- da publicada (503) ficam no mes corrente (o inicio cru do dia 18/20,
-- empurrado para agora+5d/+7d quando esse dia ja passou, sem sair do mes);
-- o prazo/previsao da 501 sao fracoes da janela (agora, inicio), futuros
-- em qualquer dia do mes; fechada (502), publicada (503) e cancelada (504)
-- tem prazo/previsao no passado, coerentes com o estado persistido.
CREATE TEMP TABLE anc AS
SELECT
  s.mes_sp,
  s.admin_id,
  s.agora,
  s.mes_inicio,
  s.mes_fim,
  s.etapa501_inicio,
  s.agora + (s.etapa501_inicio - s.agora) * 0.4 AS etapa501_prazo,
  s.agora + (s.etapa501_inicio - s.agora) * 0.7 AS etapa501_previsao,
  s.etapa503_inicio,
  s.agora - interval '4 days' AS etapa503_prazo,
  s.agora - interval '2 days' AS etapa503_previsao,
  s.agora - interval '1 day' AS etapa503_publicada,
  s.agora - interval '2 days' AS etapa502_prazo,
  s.agora - interval '1 day' AS etapa502_previsao,
  s.agora - interval '5 days' AS etapa504_prazo,
  s.agora - interval '3 days' AS etapa504_previsao,
  s.agora - interval '2 days' AS etapa504_cancelada
FROM (
  SELECT
    date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AS mes_sp,
    (SELECT id FROM users WHERE email = '__ADMIN_PRINCIPAL_EMAIL__') AS admin_id,
    now() AS agora,
    (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') AS mes_inicio,
    ((date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') + interval '1 month') AS mes_fim,
    GREATEST(
      (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') + interval '17 days' + interval '10 hours',
      LEAST(now() + interval '5 days', (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') + interval '1 month' - interval '6 hours')
    ) AS etapa501_inicio,
    GREATEST(
      (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') + interval '19 days' + interval '10 hours',
      LEAST(now() + interval '7 days', (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') + interval '1 month' - interval '6 hours')
    ) AS etapa503_inicio
) s;

-- ---------------------------------------------------------------------------
-- Contas nao-atleta: segundo admin ativo (escopo financeiro restrito a
-- masc_comp), admin inativo (pendente: autentica, mas nao e' admin ativo) e
-- coach ativo. O admin principal vem do `api seed admin` do runner.
-- ---------------------------------------------------------------------------
INSERT INTO users (id, email, password_hash, role, status, finance_category_ids) VALUES
  ('e2000000-0000-4000-8000-000000000101', 'admin2.e2e@siena.invalid', '__HASH_admin2__', 'admin', 'active', ARRAY['masc_comp']::text[]),
  ('e2000000-0000-4000-8000-000000000102', 'admin.inativo.e2e@siena.invalid', '__HASH_adminInativo__', 'admin', 'pending_approval', NULL),
  ('e2000000-0000-4000-8000-000000000103', 'coach.e2e@siena.invalid', '__HASH_coach__', 'coach', 'active', NULL)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Elenco: quatro categorias, cada uma com ativos (login local e por telefone),
-- pendente e recusado. Casos de borda da tabela do design: nome longo com
-- acentos, posicao secundaria, camisa nula, contato presente/ausente,
-- identidade externa (Google) sem senha local e aniversariante de 29/02.
-- ---------------------------------------------------------------------------
INSERT INTO users (id, email, phone, google_sub, password_hash, role, status, rejection_reason) VALUES
  -- masc_comp
  ('e2000000-0000-4000-8000-000000000111', 'masc.comp.titular@siena.invalid', NULL, NULL, '__HASH_mascCompTitular__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000112', 'masc.comp.segundo@siena.invalid', NULL, NULL, '__HASH_mascCompSegundo__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000113', NULL, '+5551999990113', NULL, '__HASH_mascCompTelefone__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000114', 'masc.comp.pendente@siena.invalid', NULL, NULL, '__HASH_mascCompPendente__', 'athlete', 'pending_approval', NULL),
  ('e2000000-0000-4000-8000-000000000115', 'masc.comp.recusado@siena.invalid', NULL, NULL, '__HASH_mascCompRecusado__', 'athlete', 'rejected', 'Cadastro ficticio recusado na massa E2E'),
  ('e2000000-0000-4000-8000-000000000116', NULL, NULL, 'e2e-google-masc-comp', NULL, 'athlete', 'active', NULL),
  -- masc_base
  ('e2000000-0000-4000-8000-000000000121', 'masc.base.titular@siena.invalid', NULL, NULL, '__HASH_mascBaseTitular__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000122', 'masc.base.segundo@siena.invalid', NULL, NULL, '__HASH_mascBaseSegundo__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000123', 'masc.base.pendente@siena.invalid', NULL, NULL, '__HASH_mascBasePendente__', 'athlete', 'pending_approval', NULL),
  ('e2000000-0000-4000-8000-000000000124', 'masc.base.recusado@siena.invalid', NULL, NULL, '__HASH_mascBaseRecusado__', 'athlete', 'rejected', 'Cadastro ficticio recusado na massa E2E'),
  -- fem_comp
  ('e2000000-0000-4000-8000-000000000131', 'fem.comp.titular@siena.invalid', NULL, NULL, '__HASH_femCompTitular__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000132', 'fem.comp.segunda@siena.invalid', NULL, NULL, '__HASH_femCompSegunda__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000133', 'fem.comp.pendente@siena.invalid', NULL, NULL, '__HASH_femCompPendente__', 'athlete', 'pending_approval', NULL),
  ('e2000000-0000-4000-8000-000000000134', 'fem.comp.recusado@siena.invalid', NULL, NULL, '__HASH_femCompRecusado__', 'athlete', 'rejected', 'Cadastro ficticio recusado na massa E2E'),
  -- fem_base
  ('e2000000-0000-4000-8000-000000000141', 'fem.base.titular@siena.invalid', NULL, NULL, '__HASH_femBaseTitular__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000142', NULL, '+5551999990142', NULL, '__HASH_femBaseSegundoTelefone__', 'athlete', 'active', NULL),
  ('e2000000-0000-4000-8000-000000000143', 'fem.base.pendente@siena.invalid', NULL, NULL, '__HASH_femBasePendente__', 'athlete', 'pending_approval', NULL),
  ('e2000000-0000-4000-8000-000000000144', 'fem.base.recusado@siena.invalid', NULL, NULL, '__HASH_femBaseRecusado__', 'athlete', 'rejected', 'Cadastro ficticio recusado na massa E2E')
ON CONFLICT (id) DO NOTHING;

INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, secondary_position, jersey_number, category_id, contact_phone, push_training_reminders, push_league_and_billing) VALUES
  -- masc_comp: titular com nome longo acentuado; aniversariante do mes corrente (dia 5)
  ('e2000000-0000-4000-8000-000000000111', 'José María Fernández de los Ángeles Júnior', (((SELECT mes_sp FROM anc) + interval '4 days') - interval '20 years')::date, 'Ponta', 'Líbero', 7, 'masc_comp', '+5551999990111', true, true),
  ('e2000000-0000-4000-8000-000000000112', 'Rafael Souza Lima', '1999-03-15', 'Levantador', NULL, NULL, 'masc_comp', NULL, true, false),
  ('e2000000-0000-4000-8000-000000000113', 'Caio Menezes Rocha', '2001-11-02', 'Central', 'Oposto', 12, 'masc_comp', '+5551999990113', false, false),
  ('e2000000-0000-4000-8000-000000000114', 'Pedro Pendente Masc Comp', '2003-05-20', 'Ponta', NULL, NULL, 'masc_comp', NULL, false, false),
  ('e2000000-0000-4000-8000-000000000115', 'Rui Recusado Masc Comp', (((SELECT mes_sp FROM anc) + interval '4 days') - interval '16 years')::date, 'Oposto', NULL, NULL, 'masc_comp', NULL, false, false),
  ('e2000000-0000-4000-8000-000000000116', 'Google Masc Comp', '2000-08-25', 'Oposto', NULL, 9, 'masc_comp', NULL, false, true),
  -- masc_base: titular aniversariante do mes corrente (dia 12)
  ('e2000000-0000-4000-8000-000000000121', 'Base Titular Masc', (((SELECT mes_sp FROM anc) + interval '11 days') - interval '18 years')::date, 'Levantador', 'Ponta', 1, 'masc_base', '+5551999990121', true, true),
  ('e2000000-0000-4000-8000-000000000122', 'Base Segundo Masc', '2002-07-30', 'Central', NULL, NULL, 'masc_base', NULL, false, false),
  ('e2000000-0000-4000-8000-000000000123', 'Base Pendente Masc', '2004-01-18', 'Líbero', NULL, NULL, 'masc_base', NULL, false, false),
  ('e2000000-0000-4000-8000-000000000124', 'Base Recusado Masc', '2003-09-09', 'Ponta', NULL, NULL, 'masc_base', NULL, false, false),
  -- fem_comp: titular com nome longo e nascimento em 29/02 (ano bissexto)
  ('e2000000-0000-4000-8000-000000000131', 'María Clara Rodrigues de Almeida Santos', '2000-02-29', 'Oposta', 'Ponta', 10, 'fem_comp', '+5551999990131', true, true),
  ('e2000000-0000-4000-8000-000000000132', 'Beatriz Lima Duarte', '2002-12-08', 'Líbero', NULL, NULL, 'fem_comp', NULL, true, false),
  ('e2000000-0000-4000-8000-000000000133', 'Pendente Fem Comp', '2005-04-27', 'Levantadora', NULL, NULL, 'fem_comp', NULL, false, false),
  ('e2000000-0000-4000-8000-000000000134', 'Recusada Fem Comp', '2001-06-14', 'Ponta', NULL, NULL, 'fem_comp', NULL, false, false),
  -- fem_base: titular aniversariante do mes corrente (dia 20); segundo por telefone
  ('e2000000-0000-4000-8000-000000000141', 'Base Titular Fem', (((SELECT mes_sp FROM anc) + interval '19 days') - interval '19 years')::date, 'Central', 'Oposta', 5, 'fem_base', '+5551999990141', true, true),
  ('e2000000-0000-4000-8000-000000000142', 'Base Segundo Fem Telefone', '2003-10-03', 'Ponta', NULL, 3, 'fem_base', '+5551999990142', false, false),
  ('e2000000-0000-4000-8000-000000000143', 'Base Pendente Fem', '2006-02-17', 'Líbero', NULL, NULL, 'fem_base', NULL, false, false),
  ('e2000000-0000-4000-8000-000000000144', 'Base Recusado Fem', '2002-08-21', 'Oposta', NULL, NULL, 'fem_base', NULL, false, false)
ON CONFLICT (user_id) DO NOTHING;

-- Comissao: vinculos explicitos por categoria; a mesma pessoa pode atender
-- mais de uma categoria com vinculos separados (ids 0a01/0a02).
INSERT INTO category_staff (id, category_id, display_name, function_label) VALUES
  ('e2000000-0000-4000-8000-000000000a01', 'masc_comp', 'Comissão E2E Compartilhada', 'Técnico'),
  ('e2000000-0000-4000-8000-000000000a02', 'masc_comp', 'Auxiliar E2E Masc Comp', 'Auxiliar técnico'),
  ('e2000000-0000-4000-8000-000000000a03', 'masc_base', 'Comissão E2E Masc Base', 'Técnico'),
  ('e2000000-0000-4000-8000-000000000a04', 'fem_comp', 'Comissão E2E Compartilhada', 'Técnico'),
  ('e2000000-0000-4000-8000-000000000a05', 'fem_base', 'Comissão E2E Fem Base', 'Preparadora física')
ON CONFLICT (id) DO NOTHING;

-- Categoria fixture sem elegiveis: linha propria no catalogo, sem nenhuma
-- ficha de atleta. Existe so para o treino 406 ser um caso genuino de
-- sessao sem elegiveis (totais zerados), sem esvaziar nenhuma das quatro
-- categorias oficiais, que seguem populadas nas demais linhas da massa.
INSERT INTO categories (id, name, gender, level, sort_order) VALUES
  ('e2e_sem_elegiveis', 'Categoria E2E Sem Elegíveis', 'female', 'base', 99)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Treinos: passado/futuro, avulso e serie recorrente (mesmo series_id),
-- distribuicao conhecida no treino 402 (1 going, 2 absent, 1 pending sobre
-- os 4 ativos de masc_comp), ausente com e sem observacao, e sessao sem
-- elegiveis na categoria fixture vazia (406). O treino 402 ancora no dia
-- 10 do mes corrente para dividir o mes com a etapa 501 e o evento 601.
-- ---------------------------------------------------------------------------
INSERT INTO training_sessions (id, category_id, title, starts_at, ends_at, location, notes, series_id, revision) VALUES
  ('e2000000-0000-4000-8000-000000000401', 'masc_comp', 'Treino E2E Passado Masc Comp', date_trunc('hour', now()) - interval '2 days', date_trunc('hour', now()) - interval '2 days' + interval '2 hours', 'Ginásio E2E', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000402', 'masc_comp', 'Treino E2E Distribuicao Masc Comp', (((SELECT mes_sp FROM anc) + interval '9 days' + interval '19 hours') AT TIME ZONE 'America/Sao_Paulo'), (((SELECT mes_sp FROM anc) + interval '9 days' + interval '21 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Ginásio E2E', 'Massa de distribuicao conhecida', NULL, 1),
  ('e2000000-0000-4000-8000-000000000403', 'masc_comp', 'Treino E2E Serie Masc Comp', date_trunc('hour', now()) + interval '7 days', date_trunc('hour', now()) + interval '7 days' + interval '2 hours', 'Ginásio E2E', NULL, 'e2000000-0000-4000-8000-0000000004f1', 2),
  ('e2000000-0000-4000-8000-000000000404', 'masc_comp', 'Treino E2E Serie Masc Comp', date_trunc('hour', now()) + interval '14 days', date_trunc('hour', now()) + interval '14 days' + interval '2 hours', 'Ginásio E2E', NULL, 'e2000000-0000-4000-8000-0000000004f1', 1),
  ('e2000000-0000-4000-8000-000000000405', 'fem_comp', 'Treino E2E Fem Comp', date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days' + interval '2 hours', 'Ginásio E2E', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000406', 'e2e_sem_elegiveis', 'Treino E2E Sem Elegiveis', date_trunc('hour', now()) + interval '4 days', date_trunc('hour', now()) + interval '4 days' + interval '2 hours', 'Ginásio E2E', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000407', 'fem_comp', 'Treino E2E Passado Fem Comp', date_trunc('hour', now()) - interval '5 days', date_trunc('hour', now()) - interval '5 days' + interval '2 hours', 'Ginásio E2E', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000408', 'fem_base', 'Treino E2E Fem Base', date_trunc('hour', now()) + interval '6 days', date_trunc('hour', now()) + interval '6 days' + interval '2 hours', 'Ginásio E2E', NULL, NULL, 1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO training_attendance (training_id, athlete_id, status, reason, note, revision) VALUES
  ('e2000000-0000-4000-8000-000000000401', 'e2000000-0000-4000-8000-000000000112', 'going', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000401', 'e2000000-0000-4000-8000-000000000111', 'absent', 'travel', 'Viagem de teste E2E', 1),
  ('e2000000-0000-4000-8000-000000000402', 'e2000000-0000-4000-8000-000000000111', 'going', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000402', 'e2000000-0000-4000-8000-000000000112', 'absent', 'work', 'Turno no trabalho (teste E2E)', 1),
  ('e2000000-0000-4000-8000-000000000402', 'e2000000-0000-4000-8000-000000000113', 'absent', 'studies', NULL, 1),
  ('e2000000-0000-4000-8000-000000000403', 'e2000000-0000-4000-8000-000000000111', 'going', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000405', 'e2000000-0000-4000-8000-000000000131', 'going', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000407', 'e2000000-0000-4000-8000-000000000131', 'absent', 'health', 'Consulta medica (teste E2E)', 1),
  ('e2000000-0000-4000-8000-000000000407', 'e2000000-0000-4000-8000-000000000132', 'going', NULL, NULL, 1),
  ('e2000000-0000-4000-8000-000000000408', 'e2000000-0000-4000-8000-000000000141', 'going', NULL, NULL, 1)
ON CONFLICT (training_id, athlete_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Ligas: os quatro estados do ciclo (aberta, fechada aguardando lista,
-- publicada, cancelada), vagas por grupo e respostas positivas/negativas.
-- Datas derivadas do instante da seed (ancora anc): a aberta (501) tem
-- prazo/previsao futuros entre agora e o inicio, no mes corrente, para o
-- job de encerramento nao fecha-la antes da verificacao; a fechada (502)
-- comeca no mes seguinte e tem prazo/previsao passados; a publicada (503)
-- tambem comeca no mes corrente, com prazo/previsao/publicacao passados;
-- a cancelada (504) comeca no mes seguinte, cancelada apos a previsao.
-- Na publicada (503): convocada 131, elegivel fora da lista 132 e
-- inelegiveis pelas fichas pendente/recusada de fem_comp.
-- ---------------------------------------------------------------------------
INSERT INTO league_stages (id, category_id, league_name, title, starts_at, location, availability_deadline_at, publication_forecast_at, status, revision, published_at, cancelled_at) VALUES
  ('e2000000-0000-4000-8000-000000000501', 'masc_comp', 'Liga E2E', 'Etapa E2E Aberta Masc Comp',
    (SELECT etapa501_inicio FROM anc),
    'Arena E2E',
    (SELECT etapa501_prazo FROM anc),
    (SELECT etapa501_previsao FROM anc),
    'open_availability', 1, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000502', 'masc_comp', 'Liga E2E', 'Etapa E2E Fechada Masc Comp',
    (((SELECT mes_sp FROM anc) + interval '1 month' + interval '5 days' + interval '10 hours') AT TIME ZONE 'America/Sao_Paulo'),
    'Arena E2E',
    (SELECT etapa502_prazo FROM anc),
    (SELECT etapa502_previsao FROM anc),
    'closed_waiting_list', 1, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000503', 'fem_comp', 'Liga E2E', 'Etapa E2E Publicada Fem Comp',
    (SELECT etapa503_inicio FROM anc),
    'Arena E2E',
    (SELECT etapa503_prazo FROM anc),
    (SELECT etapa503_previsao FROM anc),
    'published', 2,
    (SELECT etapa503_publicada FROM anc), NULL),
  ('e2000000-0000-4000-8000-000000000504', 'fem_base', 'Liga E2E', 'Etapa E2E Cancelada Fem Base',
    (((SELECT mes_sp FROM anc) + interval '1 month' + interval '10 days' + interval '10 hours') AT TIME ZONE 'America/Sao_Paulo'),
    'Arena E2E',
    (SELECT etapa504_prazo FROM anc),
    (SELECT etapa504_previsao FROM anc),
    'cancelled', 1, NULL,
    (SELECT etapa504_cancelada FROM anc))
ON CONFLICT (id) DO NOTHING;

INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies) VALUES
  ('e2000000-0000-4000-8000-000000000501', 'setter', 1),
  ('e2000000-0000-4000-8000-000000000501', 'outside_hitter', 2),
  ('e2000000-0000-4000-8000-000000000501', 'middle_blocker', 1),
  ('e2000000-0000-4000-8000-000000000501', 'opposite', 1),
  ('e2000000-0000-4000-8000-000000000501', 'libero', 1),
  ('e2000000-0000-4000-8000-000000000501', 'unassigned', 0),
  ('e2000000-0000-4000-8000-000000000502', 'setter', 2),
  ('e2000000-0000-4000-8000-000000000502', 'outside_hitter', 0),
  ('e2000000-0000-4000-8000-000000000502', 'middle_blocker', 0),
  ('e2000000-0000-4000-8000-000000000502', 'opposite', 1),
  ('e2000000-0000-4000-8000-000000000502', 'libero', 0),
  ('e2000000-0000-4000-8000-000000000502', 'unassigned', 0),
  ('e2000000-0000-4000-8000-000000000503', 'setter', 1),
  ('e2000000-0000-4000-8000-000000000503', 'outside_hitter', 0),
  ('e2000000-0000-4000-8000-000000000503', 'middle_blocker', 0),
  ('e2000000-0000-4000-8000-000000000503', 'opposite', 1),
  ('e2000000-0000-4000-8000-000000000503', 'libero', 0),
  ('e2000000-0000-4000-8000-000000000503', 'unassigned', 0),
  ('e2000000-0000-4000-8000-000000000504', 'setter', 0),
  ('e2000000-0000-4000-8000-000000000504', 'outside_hitter', 0),
  ('e2000000-0000-4000-8000-000000000504', 'middle_blocker', 2),
  ('e2000000-0000-4000-8000-000000000504', 'opposite', 0),
  ('e2000000-0000-4000-8000-000000000504', 'libero', 0),
  ('e2000000-0000-4000-8000-000000000504', 'unassigned', 0)
ON CONFLICT (stage_id, position_group) DO NOTHING;

INSERT INTO stage_availabilities (stage_id, athlete_id, available, revision) VALUES
  ('e2000000-0000-4000-8000-000000000501', 'e2000000-0000-4000-8000-000000000111', true, 1),
  ('e2000000-0000-4000-8000-000000000501', 'e2000000-0000-4000-8000-000000000112', false, 1),
  ('e2000000-0000-4000-8000-000000000501', 'e2000000-0000-4000-8000-000000000113', true, 1),
  ('e2000000-0000-4000-8000-000000000501', 'e2000000-0000-4000-8000-000000000116', true, 1),
  ('e2000000-0000-4000-8000-000000000502', 'e2000000-0000-4000-8000-000000000111', true, 1),
  ('e2000000-0000-4000-8000-000000000502', 'e2000000-0000-4000-8000-000000000112', true, 1),
  ('e2000000-0000-4000-8000-000000000503', 'e2000000-0000-4000-8000-000000000131', true, 1),
  ('e2000000-0000-4000-8000-000000000503', 'e2000000-0000-4000-8000-000000000132', true, 1),
  ('e2000000-0000-4000-8000-000000000504', 'e2000000-0000-4000-8000-000000000141', true, 1)
ON CONFLICT (stage_id, athlete_id) DO NOTHING;

INSERT INTO call_ups (stage_id, athlete_id, position_group, published_at) VALUES
  ('e2000000-0000-4000-8000-000000000503', 'e2000000-0000-4000-8000-000000000131', 'opposite',
    (SELECT etapa503_publicada FROM anc))
ON CONFLICT (stage_id, athlete_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Agenda: evento geral e por categoria no mesmo mes do treino 402 e da
-- etapa 501 (dia 10), serie recorrente semanal (601-603, mesmo pedido),
-- ocorrencia editada (revisao 2), evento editado geral (604, revisao 3),
-- cancelado (605) e o item do dia 2 do mes seguinte (606, virada de mes).
-- Nenhum item cai no mes anterior ao corrente (mes vazio consultavel).
-- ---------------------------------------------------------------------------
INSERT INTO club_event_creation_requests (id, admin_user_id, idempotency_key, content_hash) VALUES
  ('e2000000-0000-4000-8000-000000000701', (SELECT admin_id FROM anc), 'e2e-evento-geral', md5('e2e-evento-geral') || md5('siena')),
  ('e2000000-0000-4000-8000-000000000702', (SELECT admin_id FROM anc), 'e2e-jogo-masc-comp', md5('e2e-jogo-masc-comp') || md5('siena')),
  ('e2000000-0000-4000-8000-000000000703', (SELECT admin_id FROM anc), 'e2e-seletiva-fem-comp', md5('e2e-seletiva-fem-comp') || md5('siena')),
  ('e2000000-0000-4000-8000-000000000704', (SELECT admin_id FROM anc), 'e2e-evento-editado', md5('e2e-evento-editado') || md5('siena')),
  ('e2000000-0000-4000-8000-000000000705', (SELECT admin_id FROM anc), 'e2e-evento-cancelado', md5('e2e-evento-cancelado') || md5('siena')),
  ('e2000000-0000-4000-8000-000000000706', (SELECT admin_id FROM anc), 'e2e-virada-de-mes', md5('e2e-virada-de-mes') || md5('siena'))
ON CONFLICT (id) DO NOTHING;

INSERT INTO club_events (id, creation_request_id, category_id, type, title, starts_at, location, description, revision, cancelled_at) VALUES
  ('e2000000-0000-4000-8000-000000000601', 'e2000000-0000-4000-8000-000000000701', NULL, 'social', 'Evento Geral E2E',
    (((SELECT mes_sp FROM anc) + interval '9 days' + interval '15 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Salão E2E', 'Evento geral da massa E2E', 1, NULL),
  ('e2000000-0000-4000-8000-000000000602', 'e2000000-0000-4000-8000-000000000702', 'masc_comp', 'game', 'Jogo E2E Masc Comp',
    (((SELECT mes_sp FROM anc) + interval '9 days' + interval '17 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Arena E2E', NULL, 1, NULL),
  ('e2000000-0000-4000-8000-000000000611', 'e2000000-0000-4000-8000-000000000703', 'fem_comp', 'tryout', 'Seletiva E2E Fem Comp',
    (((SELECT mes_sp FROM anc) + interval '11 days' + interval '14 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Arena E2E', 'Primeira ocorrencia da serie', 1, NULL),
  ('e2000000-0000-4000-8000-000000000612', 'e2000000-0000-4000-8000-000000000703', 'fem_comp', 'tryout', 'Seletiva E2E Fem Comp (editada)',
    (((SELECT mes_sp FROM anc) + interval '18 days' + interval '14 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Arena E2E', 'Segunda ocorrencia editada', 2, NULL),
  ('e2000000-0000-4000-8000-000000000613', 'e2000000-0000-4000-8000-000000000703', 'fem_comp', 'tryout', 'Seletiva E2E Fem Comp',
    (((SELECT mes_sp FROM anc) + interval '25 days' + interval '14 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Arena E2E', NULL, 1, NULL),
  ('e2000000-0000-4000-8000-000000000604', 'e2000000-0000-4000-8000-000000000704', NULL, 'friendly', 'Amistoso Geral E2E',
    (((SELECT mes_sp FROM anc) + interval '20 days' + interval '16 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Arena E2E', 'Evento geral editado duas vezes', 3, NULL),
  ('e2000000-0000-4000-8000-000000000605', 'e2000000-0000-4000-8000-000000000705', 'fem_base', 'social', 'Evento Cancelado E2E Fem Base',
    (((SELECT mes_sp FROM anc) + interval '14 days' + interval '15 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Salão E2E', NULL, 1,
    (((SELECT mes_sp FROM anc) + interval '1 day') AT TIME ZONE 'America/Sao_Paulo')),
  ('e2000000-0000-4000-8000-000000000606', 'e2000000-0000-4000-8000-000000000706', 'masc_base', 'game', 'Jogo E2E Virada de Mes',
    (((SELECT mes_sp FROM anc) + interval '1 month' + interval '1 day' + interval '18 hours') AT TIME ZONE 'America/Sao_Paulo'), 'Arena E2E', NULL, 1, NULL)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Financeiro: PIX sintetico configuravel pela execucao (token abaixo) e
-- cobrancas em todos os estados, valores em centavos conhecidos e
-- vencimentos relativos. Cada envio com arquivo aponta para o objeto de
-- mesmo id em manifesto-objetos.json (bytes conferidos antes da suite).
-- ---------------------------------------------------------------------------
UPDATE club_settings
SET pix_copy_paste = '00020126580014BR.GOV.BCB.PIX0136e2e00000000-0000-4000-8000-0000000000005204000053039865802BR5914SIENA E2E TESTE6009SAO PAULO62290525E2E0000000000006304BEEF',
    updated_by = (SELECT admin_id FROM anc),
    updated_at = now()
WHERE id = 1 AND '__PIX_CONFIGURADO__' = 'sim';

INSERT INTO charges (id, category_id, athlete_id, title, amount_cents, due_date, status, cancellation_reason, cancelled_by, cancelled_at) VALUES
  ('e2000000-0000-4000-8000-000000000201', 'masc_comp', 'e2000000-0000-4000-8000-000000000111', 'Mensalidade E2E', 15000, ((now() AT TIME ZONE 'America/Sao_Paulo')::date + interval '10 days')::date, 'open', NULL, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000202', 'masc_comp', 'e2000000-0000-4000-8000-000000000112', 'Mensalidade E2E Atrasada', 12000, ((now() AT TIME ZONE 'America/Sao_Paulo')::date - interval '3 days')::date, 'overdue', NULL, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000203', 'masc_comp', 'e2000000-0000-4000-8000-000000000111', 'Mensalidade E2E em Analise', 15000, ((now() AT TIME ZONE 'America/Sao_Paulo')::date + interval '5 days')::date, 'receipt_under_review', NULL, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000204', 'masc_comp', 'e2000000-0000-4000-8000-000000000113', 'Mensalidade E2E Paga', 9000, ((now() AT TIME ZONE 'America/Sao_Paulo')::date - interval '20 days')::date, 'paid', NULL, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000205', 'fem_comp', 'e2000000-0000-4000-8000-000000000131', 'Mensalidade E2E em Analise Fem', 20000, ((now() AT TIME ZONE 'America/Sao_Paulo')::date + interval '7 days')::date, 'receipt_under_review', NULL, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000206', 'fem_comp', 'e2000000-0000-4000-8000-000000000131', 'Mensalidade E2E Reenviada Fem', 20000, ((now() AT TIME ZONE 'America/Sao_Paulo')::date + interval '12 days')::date, 'receipt_under_review', NULL, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000207', 'fem_base', 'e2000000-0000-4000-8000-000000000141', 'Mensalidade E2E Cancelada', 8000, ((now() AT TIME ZONE 'America/Sao_Paulo')::date - interval '10 days')::date, 'cancelled', 'Cancelamento ficticio da massa E2E', (SELECT admin_id FROM anc), now() - interval '1 day'),
  ('e2000000-0000-4000-8000-000000000208', 'fem_comp', 'e2000000-0000-4000-8000-000000000132', 'Taxa E2E Sem Arquivo', 5000, ((now() AT TIME ZONE 'America/Sao_Paulo')::date + interval '20 days')::date, 'open', NULL, NULL, NULL)
ON CONFLICT (id) DO NOTHING;

INSERT INTO charge_receipts (id, charge_id, sender_id, object_key, submitted_at, reviewed_by, reviewed_at, review_outcome) VALUES
  ('e2000000-0000-4000-8000-000000000301', 'e2000000-0000-4000-8000-000000000203', 'e2000000-0000-4000-8000-000000000111',
   'cobrancas/e2000000-0000-4000-8000-000000000203/e2000000-0000-4000-8000-000000000301.pdf', now() - interval '1 day', NULL, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000302', 'e2000000-0000-4000-8000-000000000204', 'e2000000-0000-4000-8000-000000000113',
   'cobrancas/e2000000-0000-4000-8000-000000000204/e2000000-0000-4000-8000-000000000302.png', now() - interval '2 days', (SELECT admin_id FROM anc), now() - interval '12 hours', 'confirmed'),
  ('e2000000-0000-4000-8000-000000000303', 'e2000000-0000-4000-8000-000000000205', 'e2000000-0000-4000-8000-000000000131',
   'cobrancas/e2000000-0000-4000-8000-000000000205/e2000000-0000-4000-8000-000000000303.jpg', now() - interval '1 day', NULL, NULL, NULL),
  ('e2000000-0000-4000-8000-000000000304', 'e2000000-0000-4000-8000-000000000206', 'e2000000-0000-4000-8000-000000000131',
   'cobrancas/e2000000-0000-4000-8000-000000000206/e2000000-0000-4000-8000-000000000304.png', now() - interval '4 days', (SELECT admin_id FROM anc), now() - interval '3 days', 'rejected'),
  ('e2000000-0000-4000-8000-000000000305', 'e2000000-0000-4000-8000-000000000206', 'e2000000-0000-4000-8000-000000000131',
   'cobrancas/e2000000-0000-4000-8000-000000000206/e2000000-0000-4000-8000-000000000305.pdf', now() - interval '1 day', NULL, NULL, NULL)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Notificacoes e push: aviso nao lido, aviso lido e aviso restrito a outra
-- categoria para o titular de masc_comp; aviso nao lido para fem_comp.
-- Inscricoes: ativa do titular, ativa da fem_comp e uma desativada (expirada).
-- ---------------------------------------------------------------------------
INSERT INTO notifications (id, recipient_user_id, category_id, type, source_event_key, resource_id, title, body, created_at, read_at) VALUES
  ('e2000000-0000-4000-8000-000000000801', 'e2000000-0000-4000-8000-000000000111', 'masc_comp', 'charge_created', 'e2e-notif-cobranca-201', 'e2000000-0000-4000-8000-000000000201', 'Cobrança E2E criada', 'Nova cobrança fictícia da massa E2E.', now() - interval '2 hours', NULL),
  ('e2000000-0000-4000-8000-000000000802', 'e2000000-0000-4000-8000-000000000111', 'masc_comp', 'training_reminder', 'e2e-notif-treino-402-24h', 'e2000000-0000-4000-8000-000000000402', 'Lembrete E2E lido', 'Aviso já lido da massa E2E.', now() - interval '2 days', now() - interval '1 day'),
  ('e2000000-0000-4000-8000-000000000803', 'e2000000-0000-4000-8000-000000000111', 'fem_comp', 'charge_created', 'e2e-notif-outra-categoria', 'e2000000-0000-4000-8000-000000000205', 'Aviso de outra categoria', 'Não deve aparecer na caixa de masc_comp.', now() - interval '3 hours', NULL),
  ('e2000000-0000-4000-8000-000000000804', 'e2000000-0000-4000-8000-000000000131', 'fem_comp', 'charge_created', 'e2e-notif-cobranca-205', 'e2000000-0000-4000-8000-000000000205', 'Cobrança E2E criada fem', 'Nova cobrança fictícia da massa E2E.', now() - interval '4 hours', NULL)
ON CONFLICT (recipient_user_id, type, source_event_key) DO NOTHING;

INSERT INTO push_subscriptions (id, user_id, installation_id, endpoint, p256dh, auth, status, welcome_consent) VALUES
  ('e2000000-0000-4000-8000-000000000901', 'e2000000-0000-4000-8000-000000000111', 'e2000000-0000-4000-8000-000000000911', 'https://push.e2e.invalid/masc-comp-titular', 'p256dh-sintetico-e2e-111', 'auth-sintetico-e2e-111', 'active', true),
  ('e2000000-0000-4000-8000-000000000902', 'e2000000-0000-4000-8000-000000000131', 'e2000000-0000-4000-8000-000000000912', 'https://push.e2e.invalid/fem-comp-titular', 'p256dh-sintetico-e2e-131', 'auth-sintetico-e2e-131', 'active', true),
  ('e2000000-0000-4000-8000-000000000903', 'e2000000-0000-4000-8000-000000000112', 'e2000000-0000-4000-8000-000000000913', 'https://push.e2e.invalid/masc-comp-segundo-expirada', 'p256dh-sintetico-e2e-112', 'auth-sintetico-e2e-112', 'disabled', false)
ON CONFLICT (id) DO NOTHING;

COMMIT;
