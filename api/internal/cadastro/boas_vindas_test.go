package cadastro_test

// Testes da publicação de boas-vindas na aprovação e na liberação de B02
// (spec onboarding-atleta, cenários "Primeira ativação confirmada em B02" e
// "Decisão sem ativação ou repetição"; design D4). O contrato exercitado é o
// comportamento observável do serviço de cadastro no PostgreSQL descartável:
//
//   - Aprovar e Liberar gravam, na mesma transação da transição para "active",
//     um aviso registration_approved para o titular na categoria vigente da
//     ficha, com a chave estável do evento, e uma entrega pendente em
//     push_deliveries por instalação ativa que consentiu receber a aprovação;
//   - a entrega guarda a revisão da inscrição capturada no evento, aponta para
//     o aviso gravado e nasce sem treino e sem fase, que é o formato que o
//     executor de fila usa para o aviso de aprovação;
//   - consentimento desligado, inscrição desativada ou inscrição de outra conta
//     não geram entrega, mas o aviso em A21 continua sendo publicado;
//   - recusar, reclassificar, revisão desatualizada ou repetição da aprovação
//     não publicam um segundo aviso nem duplicam entregas;
//   - uma falha do PostgreSQL ao gravar a fila desfaz também a transição e o
//     aviso, e a repetição depois da falha publica uma única vez.
//
// O produtor e a UI de A21 não são implementados aqui: 5.4 acrescenta a
// publicação ao serviço e o destino da central. Antes disso, os testes falham
// pelo comportamento ausente (nenhuma linha em notifications/push_deliveries),
// sem depender de símbolos novos. Todo o estado é sintético.

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
)

// abrirBancoDasBoasVindas abre o banco descartável já migrado.
func abrirBancoDasBoasVindas(t *testing.T) *pgxpool.Pool {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}
	return pool
}

// criarContaDasBoasVindas grava uma conta sintética de atleta ou admin.
func criarContaDasBoasVindas(t *testing.T, pool *pgxpool.Pool, email, papel, status string) string {
	t.Helper()

	var usuarioID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', $2, $3)
RETURNING id::text`, email, papel, status).Scan(&usuarioID)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", email, err)
	}
	return usuarioID
}

// criarFichaDasBoasVindas grava a ficha da conta de atleta na categoria dada.
func criarFichaDasBoasVindas(t *testing.T, pool *pgxpool.Pool, usuarioID, categoria string) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, 'Atleta das Boas-Vindas', '2004-02-11', 'Oposta', $2)`, usuarioID, categoria); err != nil {
		t.Fatalf("criar a ficha sintética: %v", err)
	}
}

// criarInscricaoDasBoasVindas grava uma instalação inscrita para a conta. O
// consentimento de boas-vindas e o estado são parâmetros do cenário; a revisão
// é a geração que a fila precisa capturar.
func criarInscricaoDasBoasVindas(t *testing.T, pool *pgxpool.Pool, usuarioID, endpoint string, consentimento bool, status string, revisao int) string {
	t.Helper()

	var inscricaoID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO push_subscriptions (
  user_id, installation_id, endpoint, p256dh, auth, status, welcome_consent, revision
)
VALUES ($1::uuid, gen_random_uuid(), $2, 'chave-p256dh-sintetica', 'segredo-auth-sintetico', $3, $4, $5)
RETURNING id::text`, usuarioID, endpoint, status, consentimento, revisao).Scan(&inscricaoID)
	if err != nil {
		t.Fatalf("criar a inscrição sintética %q: %v", endpoint, err)
	}
	return inscricaoID
}

// contarDasBoasVindas executa uma contagem no banco de teste.
func contarDasBoasVindas(t *testing.T, pool *pgxpool.Pool, consulta string, argumentos ...any) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), consulta, argumentos...).Scan(&total); err != nil {
		t.Fatalf("executar a contagem das boas-vindas: %v", err)
	}
	return total
}

// avisoDeBoasVindas é a linha de registration_approved lida sem passar pelo
// serviço, para conferir exatamente o que a transação gravou.
type avisoDeBoasVindas struct {
	ID        string
	Tipo      string
	Categoria sql.NullString
	Chave     string
	Titulo    string
	Corpo     string
	Leitura   sql.NullTime
}

// lerAvisoDeBoasVindas exige um único aviso de aprovação para o titular.
func lerAvisoDeBoasVindas(t *testing.T, pool *pgxpool.Pool, usuarioID string) avisoDeBoasVindas {
	t.Helper()

	var aviso avisoDeBoasVindas
	err := pool.QueryRow(t.Context(), `
SELECT id::text, type, category_id, source_event_key, title, body, read_at
FROM notifications
WHERE recipient_user_id = $1::uuid AND type = 'registration_approved'`, usuarioID).Scan(
		&aviso.ID,
		&aviso.Tipo,
		&aviso.Categoria,
		&aviso.Chave,
		&aviso.Titulo,
		&aviso.Corpo,
		&aviso.Leitura,
	)
	if err != nil {
		t.Fatalf("ler o aviso de boas-vindas: %v", err)
	}
	return aviso
}

// entregaDeBoasVindas é uma linha de push_deliveries do evento de aprovação.
type entregaDeBoasVindas struct {
	InscricaoID    string
	NotificacaoID  sql.NullString
	Chave          string
	TreinoID       sql.NullString
	Fase           sql.NullString
	Status         string
	Tentativas     int
	RevisaoDaInscr int
}

// lerEntregasDeBoasVindas lê a fila inteira; os testes de aprovação têm só as
// linhas do evento, em um banco isolado.
func lerEntregasDeBoasVindas(t *testing.T, pool *pgxpool.Pool) []entregaDeBoasVindas {
	t.Helper()

	linhas, err := pool.Query(t.Context(), `
SELECT subscription_id::text, notification_id::text, source_event_key,
       training_id::text, phase, status, attempts, subscription_revision
FROM push_deliveries
ORDER BY subscription_id`)
	if err != nil {
		t.Fatalf("consultar as entregas de boas-vindas: %v", err)
	}
	defer linhas.Close()

	entregas := make([]entregaDeBoasVindas, 0)
	for linhas.Next() {
		var entrega entregaDeBoasVindas
		if err := linhas.Scan(
			&entrega.InscricaoID,
			&entrega.NotificacaoID,
			&entrega.Chave,
			&entrega.TreinoID,
			&entrega.Fase,
			&entrega.Status,
			&entrega.Tentativas,
			&entrega.RevisaoDaInscr,
		); err != nil {
			t.Fatalf("ler a entrega de boas-vindas: %v", err)
		}
		entregas = append(entregas, entrega)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("percorrer as entregas de boas-vindas: %v", err)
	}
	return entregas
}

// exigirFilaDoAviso confere o formato comum das entregas: uma por inscrição
// elegível, pendente, sem treino e sem fase, apontando para o aviso e com a
// revisão capturada da inscrição.
func exigirFilaDoAviso(t *testing.T, entregas []entregaDeBoasVindas, avisoID string, revisoes map[string]int) {
	t.Helper()

	if len(entregas) != len(revisoes) {
		t.Fatalf("entregas de boas-vindas = %d, quer %d (uma por instalação consentida)", len(entregas), len(revisoes))
	}
	for _, entrega := range entregas {
		revisaoEsperada, elegivel := revisoes[entrega.InscricaoID]
		if !elegivel {
			t.Errorf("entrega para a inscrição não consentida %q", entrega.InscricaoID)
			continue
		}
		if entrega.NotificacaoID.Valid && entrega.NotificacaoID.String != avisoID {
			t.Errorf("notification_id da inscrição %q = %v, quer o aviso %q quando preenchido", entrega.InscricaoID, entrega.NotificacaoID, avisoID)
		}
		if entrega.TreinoID.Valid || entrega.Fase.Valid {
			t.Errorf("entrega da aprovação com treino %v e fase %v; esperado sem treino e sem fase", entrega.TreinoID, entrega.Fase)
		}
		if entrega.Status != "pending" || entrega.Tentativas != 0 {
			t.Errorf("entrega da inscrição %q = status %q, tentativas %d; quer pending e 0",
				entrega.InscricaoID, entrega.Status, entrega.Tentativas)
		}
		if entrega.RevisaoDaInscr != revisaoEsperada {
			t.Errorf("subscription_revision da inscrição %q = %d, quer %d (a geração do consentimento)",
				entrega.InscricaoID, entrega.RevisaoDaInscr, revisaoEsperada)
		}
		if strings.TrimSpace(entrega.Chave) == "" || len(entrega.Chave) > 300 {
			t.Errorf("source_event_key da entrega = %q; quer não vazia e com até 300 caracteres", entrega.Chave)
		}
	}
}

func TestAprovacaoPublicaBoasVindasEFilaAsInstalacoesConsentidas(t *testing.T) {
	pool := abrirBancoDasBoasVindas(t)
	servico := cadastro.NovoServico(pool)

	atleta := criarContaDasBoasVindas(t, pool, "boas.vindas.aprovacao@siena.invalid", "athlete", "pending_approval")
	criarFichaDasBoasVindas(t, pool, atleta, "masc_comp")
	admin := criarContaDasBoasVindas(t, pool, "boas.vindas.admin@siena.invalid", "admin", "active")

	primeira := criarInscricaoDasBoasVindas(t, pool, atleta, "https://push.exemplo.invalid/aprovacao/1", true, "active", 1)
	segunda := criarInscricaoDasBoasVindas(t, pool, atleta, "https://push.exemplo.invalid/aprovacao/2", true, "active", 4)
	semConsentimento := criarInscricaoDasBoasVindas(t, pool, atleta, "https://push.exemplo.invalid/aprovacao/3", false, "active", 1)
	desativada := criarInscricaoDasBoasVindas(t, pool, atleta, "https://push.exemplo.invalid/aprovacao/4", true, "disabled", 1)

	outro := criarContaDasBoasVindas(t, pool, "boas.vindas.outro@siena.invalid", "athlete", "active")
	criarFichaDasBoasVindas(t, pool, outro, "masc_comp")
	criarInscricaoDasBoasVindas(t, pool, outro, "https://push.exemplo.invalid/aprovacao/5", true, "active", 1)

	decisao, err := servico.Aprovar(t.Context(), admin, 1, atleta, 1)
	if err != nil {
		t.Fatalf("aprovar o cadastro: %v", err)
	}
	if decisao.Status != "active" || decisao.Revisao != 2 {
		t.Errorf("decisão da aprovação = %+v, quer active/revisão 2", decisao)
	}

	// O aviso em A21 é independente do consentimento de push e pertence à
	// categoria vigente da ficha.
	aviso := lerAvisoDeBoasVindas(t, pool, atleta)
	if aviso.Tipo != "registration_approved" {
		t.Errorf("type do aviso = %q, quer registration_approved", aviso.Tipo)
	}
	if !aviso.Categoria.Valid || aviso.Categoria.String != "masc_comp" {
		t.Errorf("category_id do aviso = %v, quer masc_comp da ficha", aviso.Categoria)
	}
	if strings.TrimSpace(aviso.Titulo) == "" || strings.TrimSpace(aviso.Corpo) == "" {
		t.Errorf("aviso de boas-vindas com título %q e corpo %q; a central precisa exibir texto", aviso.Titulo, aviso.Corpo)
	}
	if strings.TrimSpace(aviso.Chave) == "" {
		t.Error("source_event_key do aviso vazia; a repetição não seria idempotente")
	}
	if aviso.Leitura.Valid {
		t.Errorf("read_at do aviso novo = %v; esperado nulo", aviso.Leitura.Time)
	}
	if total := contarDasBoasVindas(t, pool,
		`SELECT count(*) FROM notifications WHERE recipient_user_id = $1::uuid`, atleta); total != 1 {
		t.Fatalf("avisos do atleta = %d, quer 1", total)
	}
	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM notifications`); total != 1 {
		t.Errorf("avisos do banco = %d, quer 1 (o outro atleta não foi aprovado)", total)
	}

	exigirFilaDoAviso(t, lerEntregasDeBoasVindas(t, pool), aviso.ID, map[string]int{
		primeira: 1,
		segunda:  4,
	})
	for _, inscricao := range []string{semConsentimento, desativada} {
		if total := contarDasBoasVindas(t, pool,
			`SELECT count(*) FROM push_deliveries WHERE subscription_id = $1::uuid`, inscricao); total != 0 {
			t.Errorf("inscrição %q sem consentimento ou desativada gerou %d entrega(s)", inscricao, total)
		}
	}
}

func TestLiberacaoPublicaBoasVindasNaCategoriaLiberada(t *testing.T) {
	pool := abrirBancoDasBoasVindas(t)
	servico := cadastro.NovoServico(pool)

	atleta := criarContaDasBoasVindas(t, pool, "boas.vindas.liberacao@siena.invalid", "athlete", "rejected")
	criarFichaDasBoasVindas(t, pool, atleta, "masc_base")
	admin := criarContaDasBoasVindas(t, pool, "boas.vindas.liberacao.admin@siena.invalid", "admin", "active")
	inscricao := criarInscricaoDasBoasVindas(t, pool, atleta, "https://push.exemplo.invalid/liberacao/1", true, "active", 2)

	decisao, err := servico.Liberar(t.Context(), admin, 1, atleta, "fem_comp", 1)
	if err != nil {
		t.Fatalf("liberar a conta recusada: %v", err)
	}
	if decisao.Status != "active" || decisao.CategoriaID != "fem_comp" {
		t.Errorf("decisão da liberação = %+v, quer active em fem_comp", decisao)
	}

	aviso := lerAvisoDeBoasVindas(t, pool, atleta)
	if !aviso.Categoria.Valid || aviso.Categoria.String != "fem_comp" {
		t.Errorf("category_id do aviso = %v, quer fem_comp confirmada na liberação", aviso.Categoria)
	}
	exigirFilaDoAviso(t, lerEntregasDeBoasVindas(t, pool), aviso.ID, map[string]int{inscricao: 2})
}

func TestAprovacaoSemConsentimentoPublicaAvisoNaCentral(t *testing.T) {
	pool := abrirBancoDasBoasVindas(t)
	servico := cadastro.NovoServico(pool)

	atleta := criarContaDasBoasVindas(t, pool, "boas.vindas.sem.push@siena.invalid", "athlete", "pending_approval")
	criarFichaDasBoasVindas(t, pool, atleta, "fem_base")
	admin := criarContaDasBoasVindas(t, pool, "boas.vindas.sem.push.admin@siena.invalid", "admin", "active")

	decisao, err := servico.Aprovar(t.Context(), admin, 1, atleta, 1)
	if err != nil {
		t.Fatalf("aprovar o cadastro sem push: %v", err)
	}
	if decisao.Status != "active" {
		t.Errorf("status da aprovação = %q, quer active", decisao.Status)
	}

	aviso := lerAvisoDeBoasVindas(t, pool, atleta)
	if total := contarDasBoasVindas(t, pool,
		`SELECT count(*) FROM push_deliveries WHERE notification_id = $1::uuid`, aviso.ID); total != 0 {
		t.Errorf("entregas sem inscrição consentida = %d, quer 0", total)
	}
	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM push_deliveries`); total != 0 {
		t.Errorf("fila do banco = %d, quer 0", total)
	}
}

func TestDecisaoSemAtivacaoNaoPublicaBoasVindas(t *testing.T) {
	pool := abrirBancoDasBoasVindas(t)
	servico := cadastro.NovoServico(pool)
	admin := criarContaDasBoasVindas(t, pool, "boas.vindas.sem.ativacao.admin@siena.invalid", "admin", "active")

	reclassificado := criarContaDasBoasVindas(t, pool, "boas.vindas.reclassificado@siena.invalid", "athlete", "pending_approval")
	criarFichaDasBoasVindas(t, pool, reclassificado, "masc_comp")
	criarInscricaoDasBoasVindas(t, pool, reclassificado, "https://push.exemplo.invalid/sem-ativacao/1", true, "active", 1)
	if _, err := servico.Reclassificar(t.Context(), admin, 1, reclassificado, "fem_comp", 1); err != nil {
		t.Fatalf("reclassificar o cadastro pendente: %v", err)
	}

	recusado := criarContaDasBoasVindas(t, pool, "boas.vindas.recusado@siena.invalid", "athlete", "pending_approval")
	criarFichaDasBoasVindas(t, pool, recusado, "fem_base")
	criarInscricaoDasBoasVindas(t, pool, recusado, "https://push.exemplo.invalid/sem-ativacao/2", true, "active", 1)
	if _, err := servico.Recusar(t.Context(), admin, 1, recusado, 1, "documento ilegível"); err != nil {
		t.Fatalf("recusar o cadastro pendente: %v", err)
	}

	desatualizado := criarContaDasBoasVindas(t, pool, "boas.vindas.desatualizado@siena.invalid", "athlete", "pending_approval")
	criarFichaDasBoasVindas(t, pool, desatualizado, "masc_base")
	criarInscricaoDasBoasVindas(t, pool, desatualizado, "https://push.exemplo.invalid/sem-ativacao/3", true, "active", 1)
	if _, err := servico.Aprovar(t.Context(), admin, 1, desatualizado, 99); !errors.Is(err, cadastro.ErrRevisaoDesatualizada) {
		t.Fatalf("aprovar com revisão divergente devolveu %v, quer ErrRevisaoDesatualizada", err)
	}

	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos depois de decisões sem ativação = %d, quer 0", total)
	}
	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM push_deliveries`); total != 0 {
		t.Errorf("entregas depois de decisões sem ativação = %d, quer 0", total)
	}

	// A conta reclassificada continua pendente e a revisão desatualizada
	// também não mudou de estado.
	for _, conta := range []string{reclassificado, desatualizado} {
		var status string
		if err := pool.QueryRow(t.Context(), `SELECT status FROM users WHERE id = $1::uuid`, conta).Scan(&status); err != nil {
			t.Fatalf("reler o estado da conta sem ativação: %v", err)
		}
		if status != "pending_approval" {
			t.Errorf("status da conta %q = %q, quer pending_approval", conta, status)
		}
	}
}

func TestAprovacaoRepetidaPreservaAvisoEFila(t *testing.T) {
	pool := abrirBancoDasBoasVindas(t)
	servico := cadastro.NovoServico(pool)

	atleta := criarContaDasBoasVindas(t, pool, "boas.vindas.repeticao@siena.invalid", "athlete", "pending_approval")
	criarFichaDasBoasVindas(t, pool, atleta, "masc_comp")
	admin := criarContaDasBoasVindas(t, pool, "boas.vindas.repeticao.admin@siena.invalid", "admin", "active")
	inscricao := criarInscricaoDasBoasVindas(t, pool, atleta, "https://push.exemplo.invalid/repeticao/1", true, "active", 3)

	if _, err := servico.Aprovar(t.Context(), admin, 1, atleta, 1); err != nil {
		t.Fatalf("aprovar o cadastro: %v", err)
	}
	aviso := lerAvisoDeBoasVindas(t, pool, atleta)
	entregas := lerEntregasDeBoasVindas(t, pool)
	exigirFilaDoAviso(t, entregas, aviso.ID, map[string]int{inscricao: 3})

	// A segunda decisão da mesma aprovação não publica outro aviso nem outra
	// entrega: a análise já foi encerrada.
	if _, err := servico.Aprovar(t.Context(), admin, 1, atleta, 2); !errors.Is(err, cadastro.ErrAnaliseEncerrada) {
		t.Fatalf("repetir a aprovação devolveu %v, quer ErrAnaliseEncerrada", err)
	}

	if total := contarDasBoasVindas(t, pool,
		`SELECT count(*) FROM notifications WHERE recipient_user_id = $1::uuid`, atleta); total != 1 {
		t.Errorf("avisos depois da repetição = %d, quer 1", total)
	}
	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM push_deliveries`); total != 1 {
		t.Errorf("entregas depois da repetição = %d, quer 1", total)
	}
	if relido := lerAvisoDeBoasVindas(t, pool, atleta); relido.ID != aviso.ID {
		t.Errorf("id do aviso depois da repetição = %q, quer %q preservado", relido.ID, aviso.ID)
	}
	if relidas := lerEntregasDeBoasVindas(t, pool); len(relidas) != 1 || relidas[0].InscricaoID != entregas[0].InscricaoID {
		t.Errorf("fila depois da repetição = %+v, quer a mesma entrega preservada", relidas)
	}
}

func TestAprovacaoDesfazAvisoEFilaQuandoOPostgresFalha(t *testing.T) {
	pool := abrirBancoDasBoasVindas(t)
	servico := cadastro.NovoServico(pool)

	atleta := criarContaDasBoasVindas(t, pool, "boas.vindas.rollback@siena.invalid", "athlete", "pending_approval")
	criarFichaDasBoasVindas(t, pool, atleta, "masc_comp")
	admin := criarContaDasBoasVindas(t, pool, "boas.vindas.rollback.admin@siena.invalid", "admin", "active")
	primeira := criarInscricaoDasBoasVindas(t, pool, atleta, "https://push.exemplo.invalid/rollback/1", true, "active", 1)
	segunda := criarInscricaoDasBoasVindas(t, pool, atleta, "https://push.exemplo.invalid/rollback/2", true, "active", 2)

	// A falha sintética acontece depois da publicação do aviso, no momento de
	// gravar a fila. A transação inteira precisa desfazer aviso, entrega e
	// transição.
	if _, err := pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION teste_falha_fila_boas_vindas() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'falha sintética da fila de boas-vindas';
END;
$$`); err != nil {
		t.Fatalf("criar a função da falha sintética: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE TRIGGER teste_falha_fila_boas_vindas
BEFORE INSERT ON push_deliveries
FOR EACH ROW EXECUTE FUNCTION teste_falha_fila_boas_vindas()`); err != nil {
		t.Fatalf("criar o gatilho da falha sintética: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DROP TRIGGER IF EXISTS teste_falha_fila_boas_vindas ON push_deliveries`)
		_, _ = pool.Exec(context.Background(), `DROP FUNCTION IF EXISTS teste_falha_fila_boas_vindas()`)
	})

	if _, err := servico.Aprovar(t.Context(), admin, 1, atleta, 1); err == nil {
		t.Fatal("a aprovação não devolveu erro com a fila falhando")
	}

	var status string
	var revisao int
	if err := pool.QueryRow(t.Context(), `SELECT status, revision FROM users WHERE id = $1::uuid`, atleta).Scan(&status, &revisao); err != nil {
		t.Fatalf("reler a conta depois da falha: %v", err)
	}
	if status != "pending_approval" || revisao != 1 {
		t.Errorf("conta depois da falha = %s/revisão %d, quer pending_approval/revisão 1", status, revisao)
	}
	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos depois da falha = %d, quer 0 (rollback do aviso)", total)
	}
	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM push_deliveries`); total != 0 {
		t.Errorf("entregas depois da falha = %d, quer 0 (rollback da fila)", total)
	}
	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM cadastro_decisions`); total != 0 {
		t.Errorf("decisões depois da falha = %d, quer 0 (rollback da trilha)", total)
	}

	// Removido o gatilho, a repetição com a mesma revisão publica uma única vez.
	if _, err := pool.Exec(t.Context(), `DROP TRIGGER teste_falha_fila_boas_vindas ON push_deliveries`); err != nil {
		t.Fatalf("remover o gatilho da falha: %v", err)
	}
	if _, err := servico.Aprovar(t.Context(), admin, 1, atleta, 1); err != nil {
		t.Fatalf("repetir a aprovação depois do rollback: %v", err)
	}
	aviso := lerAvisoDeBoasVindas(t, pool, atleta)
	exigirFilaDoAviso(t, lerEntregasDeBoasVindas(t, pool), aviso.ID, map[string]int{
		primeira: 1,
		segunda:  2,
	})
	if total := contarDasBoasVindas(t, pool, `SELECT count(*) FROM notifications`); total != 1 {
		t.Errorf("avisos depois da repetição = %d, quer 1", total)
	}
}
