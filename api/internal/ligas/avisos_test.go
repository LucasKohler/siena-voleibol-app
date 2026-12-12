package ligas_test

// Testes dos avisos de liga no serviço (Change 5, tarefa 4.1; design,
// decisão 5, e specs central-notificacoes/web-push de ligas-e-convocacao).
// As mutações existentes (Criar, Editar, Cancelar, Publicar) são chamadas
// direto, sem sessão HTTP, e o resultado é observado em notifications e na
// fila durável push_deliveries do PostgreSQL descartável.
//
// CONTRATO CONGELADO PARA 4.2
//
//   - Tipos de evento: league_stage_opened, league_stage_updated,
//     league_stage_cancelled e callup_published.
//   - Chave estável do evento (source_event_key do aviso e da entrega):
//     "<tipo>:<etapaID>" e, só para league_stage_updated,
//     "<tipo>:<etapaID>:<revisão resultante da edição>". Cada revisão de
//     logística é um evento distinto; repetir a mesma mutação não duplica
//     aviso nem entrega (dedupe por destinatário, tipo e chave).
//   - Abertura, mudança de data/horário/local e cancelamento geram um aviso
//     por atleta ativo da categoria da etapa, com category_id = categoria da
//     etapa e resource_id = ID da etapa. Mudança sem alteração de
//     data/horário/local (só vagas, só previsão ou valores iguais) não gera
//     league_stage_updated. Publicação gera aviso somente para convocados.
//     Categoria alheia e conta não ativa não recebem nada; admin não recebe.
//   - O aviso de A21 independe da preferência push_league_and_billing e da
//     existência de inscrição: todos os destinatários acima recebem.
//   - A fila guarda a intenção de push na mesma transação da mutação: um
//     item pendente por inscrição ativa de destinatário com
//     push_league_and_billing ligado, com league_stage_id = etapa, sem
//     training_id e sem phase (origem de liga explícita, distinta do treino
//     e das boas-vindas), a revisão da inscrição capturada e a mesma chave
//     do aviso. Falha ao gravar a fila desfaz a mutação inteira.
//   - O destino do aviso na central é "/convocacoes?etapa=<etapaID>".
//
// O vermelho esperado antes de 4.2 é observável pelas entradas existentes:
// as mutações funcionam, mas nenhuma linha nasce em notifications nem em
// push_deliveries (contagens zero) e a coluna league_stage_id ainda não
// existe. Nenhum símbolo novo de produção é referenciado aqui.

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

// criarAtletaAvisos41 cria conta e ficha já com as duas preferências de
// push explícitas, para separar central (independe) de push (depende).
func (a *ambienteDeLigasServico) criarAtletaAvisos41(
	t *testing.T, email, nome, categoria, status string, prefLiga, prefTreino bool,
) (string, int) {
	t.Helper()

	id, versao := a.criarConta(t, email, "athlete", status)
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id,
  push_league_and_billing, push_training_reminders
)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3, $4, $5)`,
		id, nome, categoria, prefLiga, prefTreino); err != nil {
		t.Fatalf("criar a ficha de avisos %q: %v", id, err)
	}
	return id, versao
}

// criarInscricaoAvisos41 grava uma inscrição ativa e devolve id, revisão e
// endpoint (o endpoint nunca sai da asserção, só a identidade da entrega).
func criarInscricaoAvisos41(t *testing.T, pool *pgxpool.Pool, usuarioID string) (string, int, string) {
	t.Helper()

	var (
		id       string
		revisao  int
		endpoint string
	)
	err := pool.QueryRow(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES ($1::uuid, gen_random_uuid(),
        'https://fcm.googleapis.com/fcm/send/' || gen_random_uuid()::text,
        'p256dh-sintetico', 'auth-sintetico')
RETURNING id::text, revision, endpoint`, usuarioID).Scan(&id, &revisao, &endpoint)
	if err != nil {
		t.Fatalf("criar a inscrição de avisos: %v", err)
	}
	return id, revisao, endpoint
}

func escritaAvisos41(base time.Time, revisao *int) ligas.Escrita {
	return ligas.Escrita{
		Categoria:            "fem_base",
		Liga:                 "Liga Gaúcha 2026",
		Titulo:               "Etapa dos Avisos",
		Inicio:               base.Add(7 * 24 * time.Hour),
		Local:                "Ginásio Siena",
		PrazoDisponibilidade: base.Add(3 * 24 * time.Hour),
		PrevisaoPublicacao:   base.Add(5 * 24 * time.Hour),
		Vagas:                vagasCompletasDeLigas(),
		Revisao:              revisao,
	}
}

func escritaDeEtapaAvisos41(etapa ligas.Etapa, revisao int) ligas.Escrita {
	return ligas.Escrita{
		Categoria:            etapa.Categoria,
		Liga:                 etapa.Liga,
		Titulo:               etapa.Titulo,
		Inicio:               etapa.Inicio,
		Local:                etapa.Local,
		PrazoDisponibilidade: etapa.PrazoDisponibilidade,
		PrevisaoPublicacao:   etapa.PrevisaoPublicacao,
		Vagas:                copiarVagasDeLigasServico(etapa.Vagas),
		Revisao:              revisaoPtrDeLigas(revisao),
	}
}

// avisoLido41 é a linha de notifications observada sem passar pelo produtor.
type avisoLido41 struct {
	ID        string
	Chave     string
	Recurso   sql.NullString
	Categoria sql.NullString
	Titulo    string
	Corpo     string
}

func lerAvisos41(t *testing.T, pool *pgxpool.Pool, destinatario, tipo string) []avisoLido41 {
	t.Helper()

	linhas, err := pool.Query(t.Context(), `
SELECT id::text, source_event_key, resource_id, category_id, title, body
FROM notifications
WHERE recipient_user_id = $1::uuid AND type = $2
ORDER BY source_event_key, id`, destinatario, tipo)
	if err != nil {
		t.Fatalf("ler os avisos %q de %q: %v", tipo, destinatario, err)
	}
	defer linhas.Close()

	avisos := make([]avisoLido41, 0)
	for linhas.Next() {
		var aviso avisoLido41
		if err := linhas.Scan(&aviso.ID, &aviso.Chave, &aviso.Recurso, &aviso.Categoria, &aviso.Titulo, &aviso.Corpo); err != nil {
			t.Fatalf("ler o aviso de liga: %v", err)
		}
		avisos = append(avisos, aviso)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("percorrer os avisos de liga: %v", err)
	}
	return avisos
}

func contarAvisos41(t *testing.T, pool *pgxpool.Pool, destinatario, tipo string) int {
	t.Helper()
	return len(lerAvisos41(t, pool, destinatario, tipo))
}

// exigirAvisoLiga41 exige exatamente um aviso do evento para o destinatário,
// apontando para a etapa na categoria dela, com texto legível. A contagem é
// pela chave estável (além de destinatário e tipo): revisões distintas de
// league_stage_updated são eventos distintos e coexistem, então conferir
// uma revisão não pode exigir que ela seja o único aviso do tipo. O total
// por tipo continua conferido à parte por contarAvisos41.
func exigirAvisoLiga41(t *testing.T, contexto string, pool *pgxpool.Pool, destinatario, tipo, chave, etapaID, categoria string) {
	t.Helper()

	avisos := lerAvisos41(t, pool, destinatario, tipo)
	doEvento := make([]avisoLido41, 0)
	for _, aviso := range avisos {
		if aviso.Chave == chave {
			doEvento = append(doEvento, aviso)
		}
	}
	if len(doEvento) != 1 {
		t.Errorf("%s: avisos %q da chave %q = %d (%+v), quer exatamente 1", contexto, tipo, chave, len(doEvento), doEvento)
		return
	}
	aviso := doEvento[0]
	if aviso.Chave != chave {
		t.Errorf("%s: source_event_key = %q, quer %q", contexto, aviso.Chave, chave)
	}
	if !aviso.Recurso.Valid || aviso.Recurso.String != etapaID {
		t.Errorf("%s: resource_id = %v, quer a etapa %q", contexto, aviso.Recurso, etapaID)
	}
	if !aviso.Categoria.Valid || aviso.Categoria.String != categoria {
		t.Errorf("%s: category_id = %v, quer %q", contexto, aviso.Categoria, categoria)
	}
	if strings.TrimSpace(aviso.Titulo) == "" || strings.TrimSpace(aviso.Corpo) == "" {
		t.Errorf("%s: título/corpo vazios (%q/%q); A21 precisa exibir o aviso", contexto, aviso.Titulo, aviso.Corpo)
	}
}

func exigirSemAvisoLiga41(t *testing.T, contexto string, pool *pgxpool.Pool, destinatario, tipo string) {
	t.Helper()

	if total := contarAvisos41(t, pool, destinatario, tipo); total != 0 {
		t.Errorf("%s: avisos %q = %d, quer 0", contexto, tipo, total)
	}
}

// contarAvisosDaEtapa41 conta por resource_id, sem filtrar o tipo: prova que
// uma mutação não emitiu evento de outro tipo para a mesma etapa.
func contarAvisosDaEtapa41(t *testing.T, pool *pgxpool.Pool, destinatario, etapaID string) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM notifications
WHERE recipient_user_id = $1::uuid AND resource_id = $2`, destinatario, etapaID).Scan(&total); err != nil {
		t.Fatalf("contar os avisos da etapa %q: %v", etapaID, err)
	}
	return total
}

// contarEntregasPorChave41 conta pela chave estável gravada na fila, sem
// depender da coluna de origem: é a leitura que já funciona antes de 4.2 e
// mede destinado/inscrição/evento.
func contarEntregasPorChave41(t *testing.T, pool *pgxpool.Pool, inscricaoID, chave string) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM push_deliveries
WHERE subscription_id = $1::uuid AND source_event_key = $2`, inscricaoID, chave).Scan(&total); err != nil {
		t.Fatalf("contar as entregas da chave %q: %v", chave, err)
	}
	return total
}

func exigirEntregaPorChave41(t *testing.T, contexto string, pool *pgxpool.Pool, inscricaoID, chave string) {
	t.Helper()

	if total := contarEntregasPorChave41(t, pool, inscricaoID, chave); total != 1 {
		t.Errorf("%s: entregas da chave %q para a inscrição = %d, quer 1", contexto, chave, total)
	}
}

func exigirSemEntregaPorChave41(t *testing.T, contexto string, pool *pgxpool.Pool, inscricaoID, chave string) {
	t.Helper()

	if total := contarEntregasPorChave41(t, pool, inscricaoID, chave); total != 0 {
		t.Errorf("%s: entregas da chave %q para a inscrição = %d, quer 0", contexto, chave, total)
	}
}

// exigirOrigemLiga41 confere a origem explícita da fila: exatamente este
// item traz league_stage_id = etapa, sem treino e sem fase, pendente, com a
// revisão da inscrição capturada. Antes de 4.2 a coluna não existe e este
// helper falha com o erro do PostgreSQL: é o vermelho da origem explícita.
func exigirOrigemLiga41(t *testing.T, contexto string, pool *pgxpool.Pool, etapaID, inscricaoID, chave string, revisaoInscricao int) {
	t.Helper()

	var (
		evento    string
		etapa     sql.NullString
		treino    sql.NullString
		fase      sql.NullString
		status    string
		revisao   int
		tentativa int
	)
	err := pool.QueryRow(t.Context(), `
SELECT source_event_key, league_stage_id::text, training_id::text, phase,
       status, subscription_revision, attempts
FROM push_deliveries
WHERE league_stage_id = $1::uuid AND subscription_id = $2::uuid
  AND source_event_key = $3`, etapaID, inscricaoID, chave).Scan(
		&evento, &etapa, &treino, &fase, &status, &revisao, &tentativa)
	if err != nil {
		t.Fatalf("%s: ler a entrega de liga (%q): %v", contexto, chave, err)
	}
	if !etapa.Valid || etapa.String != etapaID {
		t.Errorf("%s: league_stage_id = %v, quer %q", contexto, etapa, etapaID)
	}
	if treino.Valid || fase.Valid {
		t.Errorf("%s: entrega de liga com training_id=%v phase=%v; a origem de liga não pode virar treino",
			contexto, treino, fase)
	}
	if status != "pending" {
		t.Errorf("%s: status = %q, quer pending antes do dreno", contexto, status)
	}
	if revisao != revisaoInscricao {
		t.Errorf("%s: subscription_revision = %d, quer %d capturada no evento", contexto, revisao, revisaoInscricao)
	}
	if tentativa != 0 {
		t.Errorf("%s: attempts = %d, quer 0 antes do dreno", contexto, tentativa)
	}
}

// destino41 lê a caixa pela consulta real de A21 e exige o destino interno
// da etapa para o tipo informado.
func destino41(t *testing.T, pool *pgxpool.Pool, usuarioID string, versao int, tipo, etapaID string) {
	t.Helper()

	caixa, err := notificacoes.NovaConsulta(pool).Listar(t.Context(), usuarioID, versao, 50, "")
	if err != nil {
		t.Fatalf("listar a caixa para conferir o destino de %q: %v", tipo, err)
	}
	esperado := "/convocacoes?etapa=" + etapaID
	for _, aviso := range caixa.Avisos {
		if aviso.Tipo != tipo {
			continue
		}
		if aviso.Destino == nil || *aviso.Destino != esperado {
			t.Errorf("destino de %q = %v, quer %q", tipo, aviso.Destino, esperado)
		}
		return
	}
	t.Errorf("caixa sem aviso %q para conferir o destino %q: %+v", tipo, esperado, caixa.Avisos)
}

// instalarFalhaNaFila41 faz todo INSERT em push_deliveries falhar, para
// provar que aviso e mutação compartilham a transação da fila.
func instalarFalhaNaFila41(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION teste_falha_fila_liga41() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'falha sintética da fila de liga';
END;
$$`); err != nil {
		t.Fatalf("criar a função da falha da fila: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE TRIGGER teste_falha_fila_liga41
BEFORE INSERT ON push_deliveries
FOR EACH ROW EXECUTE FUNCTION teste_falha_fila_liga41()`); err != nil {
		t.Fatalf("criar o gatilho da falha da fila: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DROP TRIGGER IF EXISTS teste_falha_fila_liga41 ON push_deliveries`)
		_, _ = pool.Exec(context.Background(), `DROP FUNCTION IF EXISTS teste_falha_fila_liga41()`)
	})
}

func removerFalhaNaFila41(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `DROP TRIGGER IF EXISTS teste_falha_fila_liga41 ON push_deliveries`); err != nil {
		t.Fatalf("remover o gatilho da falha da fila: %v", err)
	}
}

func contarLinhas41(t *testing.T, pool *pgxpool.Pool, consulta string) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), consulta).Scan(&total); err != nil {
		t.Fatalf("contar com %q: %v", consulta, err)
	}
	return total
}

// TestServicoAvisos41AberturaParaCategoriaComCentralIndependenteDoPush cobre
// a abertura: aviso para toda a categoria ativa (preferência e inscrição
// não filtram A21), nada para outra categoria, conta pendente ou admin;
// push enfileirado só para quem ligou a preferência de liga/cobranças.
func TestServicoAvisos41AberturaParaCategoriaComCentralIndependenteDoPush(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "avisos.abertura.admin@siena.invalid", "admin", "active")
	comPushID, _ := a.criarAtletaAvisos41(t, "avisos.abertura.com.push@siena.invalid",
		"Com Push Liga", "fem_base", "active", true, false)
	subComPush, revComPush, _ := criarInscricaoAvisos41(t, a.pool, comPushID)
	semPushID, versaoSemPush := a.criarAtletaAvisos41(t, "avisos.abertura.sem.push@siena.invalid",
		"Sem Push Liga", "fem_base", "active", false, false)
	subSemPush, _, _ := criarInscricaoAvisos41(t, a.pool, semPushID)
	semInscricaoID, _ := a.criarAtletaAvisos41(t, "avisos.abertura.sem.inscricao@siena.invalid",
		"Sem Inscricao", "fem_base", "active", true, false)
	outraID, _ := a.criarAtletaAvisos41(t, "avisos.abertura.outra@siena.invalid",
		"Outra Categoria", "masc_comp", "active", true, false)
	subOutra, _, _ := criarInscricaoAvisos41(t, a.pool, outraID)
	pendenteID, _ := a.criarAtletaAvisos41(t, "avisos.abertura.pendente@siena.invalid",
		"Pendente Liga", "fem_base", "pending_approval", true, false)
	subPendente, _, _ := criarInscricaoAvisos41(t, a.pool, pendenteID)

	criada, err := a.servico.Criar(ctx, adminID, versaoAdmin, escritaAvisos41(agora, nil))
	if err != nil {
		t.Fatalf("criar a etapa da abertura: %v", err)
	}
	chave := "league_stage_opened:" + criada.ID

	// Central: os três ativos da categoria, com ou sem preferência/inscrição.
	for _, caso := range []struct {
		nome, id string
	}{
		{"com preferência de liga", comPushID},
		{"sem preferência de liga", semPushID},
		{"sem inscrição", semInscricaoID},
	} {
		exigirAvisoLiga41(t, "abertura/"+caso.nome, a.pool, caso.id, "league_stage_opened", chave, criada.ID, "fem_base")
	}
	// Fora da audiência: outra categoria, conta não ativa e o próprio admin.
	exigirSemAvisoLiga41(t, "abertura/outra categoria", a.pool, outraID, "league_stage_opened")
	exigirSemAvisoLiga41(t, "abertura/conta pendente", a.pool, pendenteID, "league_stage_opened")
	exigirSemAvisoLiga41(t, "abertura/admin", a.pool, adminID, "league_stage_opened")
	if total := contarAvisosDaEtapa41(t, a.pool, outraID, criada.ID); total != 0 {
		t.Errorf("abertura: avisos da etapa para outra categoria = %d, quer 0", total)
	}

	// O destino de A21 aponta para a etapa em Convocações, mesmo para quem
	// desligou o push (a leitura é independente do opt-in).
	destino41(t, a.pool, semPushID, versaoSemPush, "league_stage_opened", criada.ID)

	// Push: só a inscrição ativa de quem ligou push_league_and_billing.
	exigirEntregaPorChave41(t, "abertura/só o opt-in de liga", a.pool, subComPush, chave)
	exigirSemEntregaPorChave41(t, "abertura/sem preferência", a.pool, subSemPush, chave)
	exigirSemEntregaPorChave41(t, "abertura/outra categoria", a.pool, subOutra, chave)
	exigirSemEntregaPorChave41(t, "abertura/conta pendente", a.pool, subPendente, chave)

	// Origem explícita na fila (coluna league_stage_id) para este item.
	exigirOrigemLiga41(t, "abertura/origem de liga", a.pool, criada.ID, subComPush, chave, revComPush)

	// Uma segunda etapa é outro evento: a chave carrega a etapa, então o
	// mesmo destinatário recebe um segundo aviso, sem colidir com o primeiro.
	segunda, err := a.servico.Criar(ctx, adminID, versaoAdmin, escritaAvisos41(agora, nil))
	if err != nil {
		t.Fatalf("criar a segunda etapa: %v", err)
	}
	if segunda.ID == criada.ID {
		t.Fatalf("a segunda etapa reutilizou o ID %q", segunda.ID)
	}
	if total := contarAvisos41(t, a.pool, comPushID, "league_stage_opened"); total != 2 {
		t.Errorf("aberturas após a segunda etapa = %d, quer 2 (uma por etapa)", total)
	}
	exigirEntregaPorChave41(t, "abertura/segunda etapa", a.pool, subComPush, "league_stage_opened:"+segunda.ID)
}

// TestServicoAvisos41EdicoesDeLogisticaECancelamentoPorRevisao cobre as
// mudanças de data, horário e local como eventos distintos por revisão, a
// ausência de aviso em edição sem mudança relevante, o cancelamento para a
// categoria e a repetição recusada sem duplicar nada.
func TestServicoAvisos41EdicoesDeLogisticaECancelamentoPorRevisao(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "avisos.edicoes.admin@siena.invalid", "admin", "active")
	comPushID, _ := a.criarAtletaAvisos41(t, "avisos.edicoes.com.push@siena.invalid",
		"Com Push Edicoes", "fem_base", "active", true, false)
	subComPush, revComPush, _ := criarInscricaoAvisos41(t, a.pool, comPushID)
	semPushID, versaoSemPush := a.criarAtletaAvisos41(t, "avisos.edicoes.sem.push@siena.invalid",
		"Sem Push Edicoes", "fem_base", "active", false, true)
	subSemPush, _, _ := criarInscricaoAvisos41(t, a.pool, semPushID)
	outraID, _ := a.criarAtletaAvisos41(t, "avisos.edicoes.outra@siena.invalid",
		"Outra Edicoes", "masc_comp", "active", true, false)
	subOutra, _, _ := criarInscricaoAvisos41(t, a.pool, outraID)

	criada, err := a.servico.Criar(ctx, adminID, versaoAdmin, escritaAvisos41(agora, nil))
	if err != nil {
		t.Fatalf("criar a etapa das edições: %v", err)
	}
	id := criada.ID
	atual := criada

	editar := func(contexto string, ajustar func(*ligas.Escrita)) ligas.Etapa {
		t.Helper()

		escrita := escritaDeEtapaAvisos41(atual, atual.Revisao)
		ajustar(&escrita)
		editada, err := a.servico.Editar(ctx, adminID, versaoAdmin, id, escrita)
		if err != nil {
			t.Fatalf("%s: editar a etapa: %v", contexto, err)
		}
		atual = editada
		return editada
	}
	chaveAtualizacao := func(revisao int) string {
		return fmt.Sprintf("league_stage_updated:%s:%d", id, revisao)
	}

	// Mudança de local: revisão 1 -> 2.
	editar("local", func(escrita *ligas.Escrita) { escrita.Local = "Ginásio Novo" })
	exigirAvisoLiga41(t, "edição/local", a.pool, comPushID, "league_stage_updated", chaveAtualizacao(2), id, "fem_base")
	exigirAvisoLiga41(t, "edição/local sem push", a.pool, semPushID, "league_stage_updated", chaveAtualizacao(2), id, "fem_base")
	exigirSemAvisoLiga41(t, "edição/local outra categoria", a.pool, outraID, "league_stage_updated")

	// Mudança de data (outro dia) e de horário (mesmo dia, outra hora) são
	// eventos distintos, separados pela revisão resultante.
	editar("data", func(escrita *ligas.Escrita) { escrita.Inicio = escrita.Inicio.Add(24 * time.Hour) })
	editar("horário", func(escrita *ligas.Escrita) { escrita.Inicio = escrita.Inicio.Add(2 * time.Hour) })
	for _, revisao := range []int{3, 4} {
		exigirAvisoLiga41(t, "edição/data ou horário", a.pool, comPushID, "league_stage_updated", chaveAtualizacao(revisao), id, "fem_base")
	}
	if total := contarAvisos41(t, a.pool, comPushID, "league_stage_updated"); total != 3 {
		t.Errorf("atualizações após local+data+horário = %d, quer 3 (uma por revisão)", total)
	}

	// Editar repetindo a revisão já consumida é recusado e não duplica.
	obsoleta := escritaDeEtapaAvisos41(atual, 2)
	obsoleta.Local = "Ginásio da Repetição"
	if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, id, obsoleta); !errors.Is(err, ligas.ErrConflitoRevisao) {
		t.Errorf("repetir a edição com revisão obsoleta: erro = %v, quer ErrConflitoRevisao", err)
	}
	if total := contarAvisos41(t, a.pool, comPushID, "league_stage_updated"); total != 3 {
		t.Errorf("atualizações após a repetição recusada = %d, quer 3", total)
	}

	// Edição sem mudar valor algum bumpa a revisão, mas não é alteração:
	// nenhum aviso novo.
	editar("sem mudança", func(*ligas.Escrita) {})
	if total := contarAvisos41(t, a.pool, comPushID, "league_stage_updated"); total != 3 {
		t.Errorf("atualizações após edição idêntica = %d, quer 3", total)
	}

	// Só vagas (disponibilidade aberta) e só previsão não são mudanças de
	// data/horário/local para a categoria: nenhum league_stage_updated.
	editar("só vagas", func(escrita *ligas.Escrita) { escrita.Vagas["setter"] = 9 })
	editar("só previsão", func(escrita *ligas.Escrita) {
		escrita.PrevisaoPublicacao = escrita.PrevisaoPublicacao.Add(time.Hour)
	})
	if total := contarAvisos41(t, a.pool, comPushID, "league_stage_updated"); total != 3 {
		t.Errorf("atualizações após vagas/previsão = %d, quer 3 (não relevantes à categoria)", total)
	}
	// Push das três atualizações: só o opt-in de liga, uma por revisão.
	for _, revisao := range []int{2, 3, 4} {
		exigirEntregaPorChave41(t, "edição/push por revisão", a.pool, subComPush, chaveAtualizacao(revisao))
		exigirSemEntregaPorChave41(t, "edição/sem push por revisão", a.pool, subSemPush, chaveAtualizacao(revisao))
		exigirSemEntregaPorChave41(t, "edição/outra categoria por revisão", a.pool, subOutra, chaveAtualizacao(revisao))
	}

	// Cancelamento: aviso e push para a categoria, destino para a etapa.
	cancelada, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, id, atual.Revisao)
	if err != nil {
		t.Fatalf("cancelar a etapa das edições: %v", err)
	}
	chaveCancel := "league_stage_cancelled:" + id
	exigirAvisoLiga41(t, "cancelamento", a.pool, comPushID, "league_stage_cancelled", chaveCancel, id, "fem_base")
	exigirAvisoLiga41(t, "cancelamento sem push", a.pool, semPushID, "league_stage_cancelled", chaveCancel, id, "fem_base")
	exigirSemAvisoLiga41(t, "cancelamento/outra categoria", a.pool, outraID, "league_stage_cancelled")
	destino41(t, a.pool, semPushID, versaoSemPush, "league_stage_cancelled", id)
	exigirEntregaPorChave41(t, "cancelamento/push", a.pool, subComPush, chaveCancel)
	exigirSemEntregaPorChave41(t, "cancelamento/sem push", a.pool, subSemPush, chaveCancel)
	exigirSemEntregaPorChave41(t, "cancelamento/outra categoria", a.pool, subOutra, chaveCancel)

	// Repetir o cancelamento e editar a cancelada: recusados, sem duplicar.
	if _, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, id, cancelada.Revisao); !errors.Is(err, ligas.ErrAlteracaoNaoPermitida) {
		t.Errorf("cancelar de novo: erro = %v, quer ErrAlteracaoNaoPermitida", err)
	}
	depois := escritaDeEtapaAvisos41(cancelada, cancelada.Revisao)
	depois.Local = "Ginásio da Cancelada"
	if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, id, depois); !errors.Is(err, ligas.ErrAlteracaoNaoPermitida) {
		t.Errorf("editar a cancelada: erro = %v, quer ErrAlteracaoNaoPermitida", err)
	}
	if total := contarAvisos41(t, a.pool, comPushID, "league_stage_cancelled"); total != 1 {
		t.Errorf("cancelamentos após as repetições = %d, quer 1", total)
	}
	if total := contarAvisos41(t, a.pool, comPushID, "league_stage_updated"); total != 3 {
		t.Errorf("atualizações após cancelar = %d, quer 3 preservadas", total)
	}

	// Origem explícita nas entregas de atualização e cancelamento.
	exigirOrigemLiga41(t, "edição/origem da atualização", a.pool, id, subComPush, chaveAtualizacao(2), revComPush)
	exigirOrigemLiga41(t, "cancelamento/origem", a.pool, id, subComPush, chaveCancel, revComPush)
}

// TestServicoAvisos41PublicacaoSomenteConvocados cobre a publicação:
// callup_published só para convocados (central para todos eles, push só
// para o opt-in de liga), nada para não convocado da mesma categoria, outra
// categoria ou conta pendente, e publicação recusada sem nenhum efeito.
func TestServicoAvisos41PublicacaoSomenteConvocados(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "avisos.publicacao.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa da Publicação de Avisos",
		Inicio:               agora.Add(48 * time.Hour),
		PrazoDisponibilidade: agora.Add(-2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		// Os três convocados são setters (Levantadora da fixture): 3 vagas.
		Vagas: vagasCompletasConvocacao31(3, 2, 1, 1, 1, 1),
	})

	convocadoPushID, _ := a.criarAtletaAvisos41(t, "avisos.publicacao.convocado.push@siena.invalid",
		"Convocada Com Push", "fem_base", "active", true, false)
	subConvocadoPush, revConvocadoPush, _ := criarInscricaoAvisos41(t, a.pool, convocadoPushID)
	convocadoSemPushID, versaoConvocadoSemPush := a.criarAtletaAvisos41(t, "avisos.publicacao.convocado.sem.push@siena.invalid",
		"Convocado Sem Push", "fem_base", "active", false, false)
	subConvocadoSemPush, _, _ := criarInscricaoAvisos41(t, a.pool, convocadoSemPushID)
	// O terceiro convocado usa a ficha padrão de Levantadora (setter) e não
	// tem inscrição: recebe o aviso, sem entrega possível.
	convocadoSemInscricaoID, _ := a.criarAtletaAvisos41(t, "avisos.publicacao.convocado.sem.inscricao@siena.invalid",
		"Convocado Sem Inscricao", "fem_base", "active", true, false)

	naoConvocadoID, _ := a.criarAtletaAvisos41(t, "avisos.publicacao.nao@siena.invalid",
		"Nao Convocada Com Push", "fem_base", "active", true, false)
	subNaoConvocado, _, _ := criarInscricaoAvisos41(t, a.pool, naoConvocadoID)
	outraID, _ := a.criarAtletaAvisos41(t, "avisos.publicacao.outra@siena.invalid",
		"Outra Convocacao", "masc_comp", "active", true, false)
	subOutra, _, _ := criarInscricaoAvisos41(t, a.pool, outraID)
	pendenteID, _ := a.criarAtletaAvisos41(t, "avisos.publicacao.pendente@siena.invalid",
		"Pendente Convocacao", "fem_base", "pending_approval", true, false)
	subPendente, _, _ := criarInscricaoAvisos41(t, a.pool, pendenteID)

	for _, atletaID := range []string{convocadoPushID, convocadoSemPushID, convocadoSemInscricaoID, naoConvocadoID, outraID, pendenteID} {
		inserirDisponibilidadeConvocacao31(t, a, etapaID, atletaID, true)
	}

	lista, err := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, ligas.PedidoDePublicacao{
		Revisao: 2,
		Convocados: []ligas.Selecionado{
			{AtletaID: convocadoPushID, Grupo: "setter"},
			{AtletaID: convocadoSemPushID, Grupo: "setter"},
			{AtletaID: convocadoSemInscricaoID, Grupo: "setter"},
		},
	})
	if err != nil {
		t.Fatalf("publicar a lista dos avisos: %v", err)
	}
	if lista.Etapa.Estado != "published" {
		t.Fatalf("etapa publicada = %+v, quer published", lista.Etapa)
	}

	chave := "callup_published:" + etapaID
	for _, caso := range []struct {
		nome, id string
	}{
		{"convocado com push", convocadoPushID},
		{"convocado sem push", convocadoSemPushID},
		{"convocado sem inscrição", convocadoSemInscricaoID},
	} {
		exigirAvisoLiga41(t, "publicação/"+caso.nome, a.pool, caso.id, "callup_published", chave, etapaID, "fem_base")
		if total := contarAvisosDaEtapa41(t, a.pool, caso.id, etapaID); total != 1 {
			t.Errorf("publicação/%s: avisos da etapa = %d, quer só o de publicação", caso.nome, total)
		}
	}
	for _, caso := range []struct {
		nome, id string
	}{
		{"não convocado da categoria", naoConvocadoID},
		{"outra categoria", outraID},
		{"conta pendente", pendenteID},
		{"admin", adminID},
	} {
		exigirSemAvisoLiga41(t, "publicação/"+caso.nome, a.pool, caso.id, "callup_published")
		if total := contarAvisosDaEtapa41(t, a.pool, caso.id, etapaID); total != 0 {
			t.Errorf("publicação/%s: avisos da etapa = %d, quer 0", caso.nome, total)
		}
	}

	destino41(t, a.pool, convocadoSemPushID, versaoConvocadoSemPush, "callup_published", etapaID)

	exigirEntregaPorChave41(t, "publicação/push do convocado opt-in", a.pool, subConvocadoPush, chave)
	exigirSemEntregaPorChave41(t, "publicação/convocado sem push", a.pool, subConvocadoSemPush, chave)
	exigirSemEntregaPorChave41(t, "publicação/não convocado", a.pool, subNaoConvocado, chave)
	exigirSemEntregaPorChave41(t, "publicação/outra categoria", a.pool, subOutra, chave)
	exigirSemEntregaPorChave41(t, "publicação/pendente", a.pool, subPendente, chave)

	// Republicar é recusado sem duplicar aviso nem entrega.
	_, erroRepetir := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, ligas.PedidoDePublicacao{
		Revisao: 2,
		Convocados: []ligas.Selecionado{
			{AtletaID: convocadoPushID, Grupo: "setter"},
		},
	})
	exigirRecusaDePublicacaoConvocacao31(t, "republicar nos avisos", erroRepetir)
	if total := contarAvisos41(t, a.pool, convocadoPushID, "callup_published"); total != 1 {
		t.Errorf("publicações após a repetição recusada = %d, quer 1", total)
	}
	if total := contarEntregasPorChave41(t, a.pool, subConvocadoPush, chave); total != 1 {
		t.Errorf("entregas após a repetição recusada = %d, quer 1", total)
	}

	// Publicação recusada (selecionado indisponível) não grava lista, aviso
	// nem entrega para ninguém da etapa.
	etapa2ID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa Recusada dos Avisos",
		Inicio:               agora.Add(48 * time.Hour),
		PrazoDisponibilidade: agora.Add(-2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		Vagas:                vagasCompletasConvocacao31(2, 1, 1, 1, 1, 1),
	})
	inserirDisponibilidadeConvocacao31(t, a, etapa2ID, convocadoPushID, true)
	inserirDisponibilidadeConvocacao31(t, a, etapa2ID, naoConvocadoID, false)
	_, erroRecusa := a.servico.Publicar(ctx, adminID, versaoAdmin, etapa2ID, ligas.PedidoDePublicacao{
		Revisao: 2,
		Convocados: []ligas.Selecionado{
			{AtletaID: convocadoPushID, Grupo: "setter"},
			{AtletaID: naoConvocadoID, Grupo: "setter"},
		},
	})
	exigirRecusaDePublicacaoConvocacao31(t, "publicação com indisponível nos avisos", erroRecusa)
	exigirPublicacaoAusenteConvocacao31(t, a.pool, etapa2ID, "closed_waiting_list", 2)
	for _, id := range []string{convocadoPushID, naoConvocadoID} {
		if total := contarAvisosDaEtapa41(t, a.pool, id, etapa2ID); total != 0 {
			t.Errorf("publicação recusada: avisos da etapa2 para %q = %d, quer 0", id, total)
		}
	}
	if total := contarEntregasPorChave41(t, a.pool, subConvocadoPush, "callup_published:"+etapa2ID); total != 0 {
		t.Errorf("publicação recusada: entregas da etapa2 = %d, quer 0", total)
	}

	// Origem explícita da entrega de publicação.
	exigirOrigemLiga41(t, "publicação/origem de liga", a.pool, etapaID, subConvocadoPush, chave, revConvocadoPush)
}

// TestServicoAvisos41CriacaoDesfazTudoQuandoAFilaFalha prova a persistência
// atômica da abertura: se a fila de push falha dentro da transação, a etapa
// e os avisos são desfeitos; removida a falha, a mesma criação publica uma
// única vez.
func TestServicoAvisos41CriacaoDesfazTudoQuandoAFilaFalha(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "avisos.atomica.criar.admin@siena.invalid", "admin", "active")
	atletaID, _ := a.criarAtletaAvisos41(t, "avisos.atomica.criar.atleta@siena.invalid",
		"Atleta da Criacao Atomica", "fem_base", "active", true, false)
	subID, _, _ := criarInscricaoAvisos41(t, a.pool, atletaID)

	instalarFalhaNaFila41(t, a.pool)
	if _, err := a.servico.Criar(ctx, adminID, versaoAdmin, escritaAvisos41(agora, nil)); err == nil {
		t.Error("criar com a fila falhando: erro = nil, quer a falha da fila dentro da transação")
	}
	if total := contarEtapasDeLigasServico(t, a.pool); total != 0 {
		t.Errorf("etapas após a criação desfeita = %d, quer 0", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos após a criação desfeita = %d, quer 0", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 0 {
		t.Errorf("entregas após a criação desfeita = %d, quer 0", total)
	}

	removerFalhaNaFila41(t, a.pool)
	criada, err := a.servico.Criar(ctx, adminID, versaoAdmin, escritaAvisos41(agora, nil))
	if err != nil {
		t.Fatalf("recriar sem a falha da fila: %v", err)
	}
	chave := "league_stage_opened:" + criada.ID
	exigirAvisoLiga41(t, "criação refeita", a.pool, atletaID, "league_stage_opened", chave, criada.ID, "fem_base")
	exigirEntregaPorChave41(t, "criação refeita", a.pool, subID, chave)
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 1 {
		t.Errorf("entregas após a criação refeita = %d, quer 1", total)
	}
}

// TestServicoAvisos41PublicacaoDesfazTudoQuandoAFilaFalha prova a mesma
// atomicidade na publicação: falha na fila desfaz lista, estado, avisos e
// entregas; a repetição sem a falha publica uma única vez.
func TestServicoAvisos41PublicacaoDesfazTudoQuandoAFilaFalha(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "avisos.atomica.publicar.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa da Publicação Atômica",
		Inicio:               agora.Add(48 * time.Hour),
		PrazoDisponibilidade: agora.Add(-2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		Vagas:                vagasCompletasConvocacao31(2, 1, 1, 1, 1, 1),
	})
	atletaID, _ := a.criarAtletaAvisos41(t, "avisos.atomica.publicar.atleta@siena.invalid",
		"Convocada Atomica", "fem_base", "active", true, false)
	subID, _, _ := criarInscricaoAvisos41(t, a.pool, atletaID)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, atletaID, true)

	pedido := ligas.PedidoDePublicacao{
		Revisao:    2,
		Convocados: []ligas.Selecionado{{AtletaID: atletaID, Grupo: "setter"}},
	}

	instalarFalhaNaFila41(t, a.pool)
	if _, err := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, pedido); err == nil {
		t.Error("publicar com a fila falhando: erro = nil, quer a falha da fila dentro da transação")
	}
	exigirPublicacaoAusenteConvocacao31(t, a.pool, etapaID, "closed_waiting_list", 2)
	if total := contarAvisosDaEtapa41(t, a.pool, atletaID, etapaID); total != 0 {
		t.Errorf("avisos após a publicação desfeita = %d, quer 0", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 0 {
		t.Errorf("entregas após a publicação desfeita = %d, quer 0", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos no banco após a publicação desfeita = %d, quer 0", total)
	}

	removerFalhaNaFila41(t, a.pool)
	if _, err := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, pedido); err != nil {
		t.Fatalf("republicar sem a falha da fila: %v", err)
	}
	exigirConvocacoesConvocacao31(t, "publicação refeita", a.pool, etapaID, map[string]string{atletaID: "setter"})
	chave := "callup_published:" + etapaID
	exigirAvisoLiga41(t, "publicação refeita", a.pool, atletaID, "callup_published", chave, etapaID, "fem_base")
	exigirEntregaPorChave41(t, "publicação refeita", a.pool, subID, chave)
}
