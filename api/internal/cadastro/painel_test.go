package cadastro_test

import (
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
)

// TestPainelDoAdminJSONConfere os campos aditivos e os valores nulos
// explícitos do painel quando ainda não há indicadores.
func TestPainelDoAdminJSON(t *testing.T) {
	bruto, err := json.Marshal(cadastro.PainelDoAdmin{
		Categorias:            []cadastro.LinhaDoPainel{},
		ProximosCompromissos:  []cadastro.ProximoCompromisso{},
		ValorEmAbertoCentavos: 0,
	})
	if err != nil {
		t.Fatalf("serializar o painel: %v", err)
	}
	var campos map[string]json.RawMessage
	if err := json.Unmarshal(bruto, &campos); err != nil {
		t.Fatalf("ler os campos do painel: %v", err)
	}
	if string(campos["presenca_media_percentual"]) != "null" ||
		string(campos["valor_em_aberto_centavos"]) != "0" ||
		string(campos["proximos_compromissos"]) != "[]" {
		t.Errorf("painel sem indicadores = %s, quer null/0/[]", bruto)
	}

	item, err := json.Marshal(cadastro.ProximoCompromisso{
		Tipo:        "treino",
		Titulo:      "Treino da categoria",
		Inicio:      time.Date(2030, time.January, 10, 22, 0, 0, 0, time.UTC),
		CategoriaID: "fem_base",
	})
	if err != nil {
		t.Fatalf("serializar o próximo compromisso: %v", err)
	}
	var camposDoItem map[string]json.RawMessage
	if err := json.Unmarshal(item, &camposDoItem); err != nil {
		t.Fatalf("ler os campos do próximo compromisso: %v", err)
	}
	if string(camposDoItem["categoria_id"]) != `"fem_base"` {
		t.Errorf("categoria_id do próximo compromisso = %s, quer fem_base", item)
	}
}

// abrirBancoDoPainel abre o banco descartável já migrado.
func abrirBancoDoPainel(t *testing.T) *pgxpool.Pool {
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

// criarContaDoPainel grava uma conta sintética ativa e devolve id/versão.
func criarContaDoPainel(t *testing.T, pool *pgxpool.Pool, email, papel string) (string, int) {
	t.Helper()

	var id string
	var versao int
	if err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', $2, 'active')
RETURNING id::text, session_version`, email, papel).Scan(&id, &versao); err != nil {
		t.Fatalf("criar a conta %q: %v", email, err)
	}
	return id, versao
}

// criarAtletaDoPainel grava uma conta atleta ativa com ficha na categoria
// indicada e devolve o id da conta.
func criarAtletaDoPainel(t *testing.T, pool *pgxpool.Pool, email, nome, categoria string) string {
	t.Helper()

	id, _ := criarContaDoPainel(t, pool, email, "athlete")
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14', 'Levantadora', $3)`, id, nome, categoria); err != nil {
		t.Fatalf("criar a ficha da atleta %q: %v", email, err)
	}
	return id
}

// inserirCobrancaDoPainel grava uma cobrança sintética com o estado e o valor
// em centavos pedidos.
func inserirCobrancaDoPainel(t *testing.T, pool *pgxpool.Pool, atletaID, categoria, status string, valor int64) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, 'Cobrança do painel', $3, '2030-01-10'::date, $4)`,
		categoria, atletaID, valor, status); err != nil {
		t.Fatalf("criar a cobrança do painel: %v", err)
	}
}

// TestPainelCalculaIndicadoresAditivos confere presença média dos treinos
// encerrados, valor em aberto de todas as categorias e os até três
// próximos compromissos por categoria ordenados por início, sem contar
// treinos futuros na presença, treinos anteriores à entrada do atleta nem
// eventos cancelados na agenda.
func TestPainelCalculaIndicadoresAditivos(t *testing.T) {
	pool := abrirBancoDoPainel(t)
	adminID, versao := criarContaDoPainel(t, pool, "painel.indicadores.admin@siena.invalid", "admin")

	atletaA := criarAtletaDoPainel(t, pool, "painel.ind.a@siena.invalid", "Atleta A", "fem_base")
	atletaB := criarAtletaDoPainel(t, pool, "painel.ind.b@siena.invalid", "Atleta B", "fem_base")
	// A e B já estavam no clube antes do treino encerrado.
	if _, err := pool.Exec(t.Context(), `
UPDATE users
SET created_at = now() - interval '10 days'
WHERE id = $1::uuid OR id = $2::uuid`, atletaA, atletaB); err != nil {
		t.Fatalf("retroagir a entrada das atletas do painel: %v", err)
	}
	// A novata entrou depois do treino encerrado: mesmo com uma resposta
	// pendente no treino antigo, ele não pode entrar no denominador dela.
	atletaNovata := criarAtletaDoPainel(t, pool, "painel.ind.novata@siena.invalid", "Atleta Novata", "fem_base")

	var treinoEncerrado string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location)
VALUES ('fem_base', 'Treino encerrado', now() - interval '3 days',
        now() - interval '3 days' + interval '1 hour', 'Quadra do Painel')
RETURNING id::text`).Scan(&treinoEncerrado); err != nil {
		t.Fatalf("criar o treino encerrado: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, $2::uuid, 'going')`, treinoEncerrado, atletaA); err != nil {
		t.Fatalf("registrar a presença da atleta A: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, $2::uuid, 'pending')`, treinoEncerrado, atletaB); err != nil {
		t.Fatalf("registrar a pendência da atleta B: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, $2::uuid, 'pending')`, treinoEncerrado, atletaNovata); err != nil {
		t.Fatalf("registrar a pendência da atleta novata: %v", err)
	}

	// Um treino futuro com todos confirmados não pode alterar a presença
	// média dos treinos já encerrados, mas entra nos próximos compromissos.
	var treinoFuturo string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location)
VALUES ('fem_base', 'Treino futuro do painel', now() + interval '1 day',
        now() + interval '1 day' + interval '1 hour', 'Quadra do Painel')
RETURNING id::text`).Scan(&treinoFuturo); err != nil {
		t.Fatalf("criar o treino futuro: %v", err)
	}
	_ = treinoFuturo
	for _, atleta := range []string{atletaA, atletaB} {
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
SELECT id, $1::uuid, 'going' FROM training_sessions WHERE title = 'Treino futuro do painel'`,
			atleta); err != nil {
			t.Fatalf("confirmar presença no treino futuro: %v", err)
		}
	}

	inserirCobrancaDoPainel(t, pool, atletaA, "fem_base", "open", 1000)
	inserirCobrancaDoPainel(t, pool, atletaA, "fem_base", "overdue", 2000)
	inserirCobrancaDoPainel(t, pool, atletaA, "fem_base", "paid", 5000)
	inserirCobrancaDoPainel(t, pool, atletaA, "fem_base", "receipt_under_review", 3000)
	inserirCobrancaDoPainel(t, pool, atletaA, "fem_base", "cancelled", 9000)
	inserirCobrancaDoPainel(t, pool, atletaA, "masc_comp", "open", 7000)

	var pedidoID string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO club_event_creation_requests (idempotency_key, admin_user_id, content_hash)
VALUES ('painel-indicadores', $1::uuid, repeat('a', 64))
RETURNING id::text`, adminID).Scan(&pedidoID); err != nil {
		t.Fatalf("criar o pedido de evento do painel: %v", err)
	}
	inserirEvento := func(titulo string, dias int) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location)
VALUES ($1::uuid, 'fem_base', 'friendly', $2,
        now() + make_interval(days => $3::int), 'Ginásio do Painel')`,
			pedidoID, titulo, dias); err != nil {
			t.Fatalf("criar o evento %q do painel: %v", titulo, err)
		}
	}
	inserirEvento("Evento futuro dois", 2)
	inserirEvento("Evento futuro quatro", 4)

	if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stages (category_id, league_name, title, starts_at, location,
                           availability_deadline_at, publication_forecast_at, status)
VALUES ('fem_base', 'Liga do Painel', 'Etapa futura três',
        now() + interval '3 days', 'Quadra da Liga',
        now() + interval '1 day', now() + interval '2 days', 'published')`); err != nil {
		t.Fatalf("criar a etapa futura do painel: %v", err)
	}

	servico := cadastro.NovoServico(pool)
	painel, err := servico.Painel(t.Context(), adminID, versao)
	if err != nil {
		t.Fatalf("consultar o painel: %v", err)
	}
	if len(painel.Categorias) != 4 {
		t.Fatalf("categorias do painel = %d, quer 4", len(painel.Categorias))
	}
	if painel.PresencaMediaPercentual == nil || *painel.PresencaMediaPercentual != 50 {
		t.Fatalf("presenca_media_percentual = %v, quer 50 (1 de 2 atletas elegíveis no treino encerrado; a novata não conta)",
			painel.PresencaMediaPercentual)
	}
	if painel.ValorEmAbertoCentavos != 10000 {
		t.Errorf("valor_em_aberto_centavos = %d, quer 10000 (open/overdue de todas as categorias)",
			painel.ValorEmAbertoCentavos)
	}
	if len(painel.ProximosCompromissos) != 3 {
		t.Fatalf("proximos_compromissos = %+v, quer até três itens", painel.ProximosCompromissos)
	}
	esperados := []struct {
		tipo      string
		titulo    string
		categoria string
	}{
		{"treino", "Treino futuro do painel", "fem_base"},
		{"evento", "Evento futuro dois", "fem_base"},
		{"etapa", "Etapa futura três", "fem_base"},
	}
	for i, esperado := range esperados {
		item := painel.ProximosCompromissos[i]
		if item.Tipo != esperado.tipo || item.Titulo != esperado.titulo || item.CategoriaID != esperado.categoria {
			t.Errorf("proximo[%d] = %+v, quer %s/%q/%s", i, item, esperado.tipo, esperado.titulo, esperado.categoria)
		}
		if item.Inicio.Before(time.Now().Add(-time.Minute)) {
			t.Errorf("proximo[%d] tem início no passado: %v", i, item.Inicio)
		}
	}
}

// TestPainelValorEmAbertoRespeitaEscopoFinanceiro confere que o valor em
// aberto do painel usa o mesmo escopo financeiro do admin: lista restrita
// soma só as categorias autorizadas, lista vazia soma zero e NULL (admin
// global) soma todas.
func TestPainelValorEmAbertoRespeitaEscopoFinanceiro(t *testing.T) {
	pool := abrirBancoDoPainel(t)
	adminID, versao := criarContaDoPainel(t, pool, "painel.escopo.admin@siena.invalid", "admin")
	atletaID := criarAtletaDoPainel(t, pool, "painel.escopo.atleta@siena.invalid", "Atleta do Escopo", "fem_base")

	inserirCobrancaDoPainel(t, pool, atletaID, "fem_base", "open", 1200)
	inserirCobrancaDoPainel(t, pool, atletaID, "fem_base", "overdue", 300)
	inserirCobrancaDoPainel(t, pool, atletaID, "masc_comp", "open", 4000)
	inserirCobrancaDoPainel(t, pool, atletaID, "masc_comp", "overdue", 5000)
	inserirCobrancaDoPainel(t, pool, atletaID, "fem_base", "paid", 7000)
	inserirCobrancaDoPainel(t, pool, atletaID, "fem_base", "receipt_under_review", 800)

	servico := cadastro.NovoServico(pool)
	definirEscopo := func(categorias string) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), `
UPDATE users
SET finance_category_ids = `+categorias+`
WHERE id = $1::uuid`, adminID); err != nil {
			t.Fatalf("definir o escopo financeiro do admin: %v", err)
		}
	}
	lerValor := func() int64 {
		t.Helper()
		painel, err := servico.Painel(t.Context(), adminID, versao)
		if err != nil {
			t.Fatalf("consultar o painel com escopo: %v", err)
		}
		return painel.ValorEmAbertoCentavos
	}

	definirEscopo("ARRAY['fem_base']::text[]")
	if valor := lerValor(); valor != 1500 {
		t.Errorf("valor_em_aberto_centavos restrito a fem_base = %d, quer 1500 (open/overdue de fem_base)", valor)
	}
	definirEscopo("ARRAY[]::text[]")
	if valor := lerValor(); valor != 0 {
		t.Errorf("valor_em_aberto_centavos sem categorias = %d, quer 0", valor)
	}
	definirEscopo("NULL")
	if valor := lerValor(); valor != 10500 {
		t.Errorf("valor_em_aberto_centavos global = %d, quer 10500 (open/overdue de todas as categorias)", valor)
	}
}

// TestPainelProximosCompromissosPorCategoria confere que o limite de três
// itens futuros é aplicado por categoria: uma categoria com quatro treinos
// não esconde os compromissos das demais, eventos de audiência geral usam
// a categoria "all" e a resposta global continua ordenada por início.
func TestPainelProximosCompromissosPorCategoria(t *testing.T) {
	pool := abrirBancoDoPainel(t)
	adminID, versao := criarContaDoPainel(t, pool, "painel.compromissos.admin@siena.invalid", "admin")

	var pedidoID string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO club_event_creation_requests (idempotency_key, admin_user_id, content_hash)
VALUES ('painel-compromissos-por-categoria', $1::uuid, repeat('b', 64))
RETURNING id::text`, adminID).Scan(&pedidoID); err != nil {
		t.Fatalf("criar o pedido do evento geral: %v", err)
	}

	inserirTreino := func(categoria, titulo string, horas int) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location)
VALUES ($1, $2, now() + make_interval(hours => $3::int),
        now() + make_interval(hours => $3::int) + interval '1 hour', 'Quadra do Painel')`,
			categoria, titulo, horas); err != nil {
			t.Fatalf("criar o treino futuro %q: %v", titulo, err)
		}
	}
	for _, item := range []struct {
		titulo string
		horas  int
	}{
		{"Fem 10", 10}, {"Fem 20", 20}, {"Fem 30", 30}, {"Fem 40", 40},
	} {
		inserirTreino("fem_base", item.titulo, item.horas)
	}
	for _, item := range []struct {
		titulo string
		horas  int
	}{
		{"Masc 15", 15}, {"Masc 25", 25}, {"Masc 35", 35}, {"Masc 45", 45},
	} {
		inserirTreino("masc_comp", item.titulo, item.horas)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location)
VALUES ($1::uuid, NULL, 'social', 'Evento geral do painel',
        now() + interval '12 hours', 'Sede do Clube')`, pedidoID); err != nil {
		t.Fatalf("criar o evento geral do painel: %v", err)
	}

	painel, err := cadastro.NovoServico(pool).Painel(t.Context(), adminID, versao)
	if err != nil {
		t.Fatalf("consultar o painel de compromissos: %v", err)
	}
	esperados := []struct {
		titulo    string
		categoria string
	}{
		{"Fem 10", "fem_base"},
		{"Evento geral do painel", "all"},
		{"Masc 15", "masc_comp"},
		{"Fem 20", "fem_base"},
		{"Masc 25", "masc_comp"},
		{"Fem 30", "fem_base"},
		{"Masc 35", "masc_comp"},
	}
	if len(painel.ProximosCompromissos) != len(esperados) {
		t.Fatalf("proximos_compromissos = %+v, quer %d itens (até 3 por categoria)",
			painel.ProximosCompromissos, len(esperados))
	}
	for i, esperado := range esperados {
		item := painel.ProximosCompromissos[i]
		if item.Titulo != esperado.titulo || item.CategoriaID != esperado.categoria {
			t.Errorf("proximo[%d] = %s/%s, quer %s/%s", i, item.Titulo, item.CategoriaID, esperado.titulo, esperado.categoria)
		}
	}
	for _, item := range painel.ProximosCompromissos {
		if item.Titulo == "Fem 40" || item.Titulo == "Masc 45" {
			t.Errorf("o quarto item da categoria vazou para os próximos compromissos: %+v", item)
		}
	}
}

// TestPainelClampaValorEmAbertoExtremo confere que a soma das cobranças em
// aberto não derruba o cast bigint quando passa do máximo do tipo: o valor
// satura em MaxInt64.
func TestPainelClampaValorEmAbertoExtremo(t *testing.T) {
	pool := abrirBancoDoPainel(t)
	adminID, versao := criarContaDoPainel(t, pool, "painel.overflow.admin@siena.invalid", "admin")
	atletaID := criarAtletaDoPainel(t, pool, "painel.overflow.atleta@siena.invalid", "Atleta do Overflow", "fem_base")

	inserirCobrancaDoPainel(t, pool, atletaID, "fem_base", "open", math.MaxInt64)
	inserirCobrancaDoPainel(t, pool, atletaID, "fem_base", "overdue", math.MaxInt64)

	painel, err := cadastro.NovoServico(pool).Painel(t.Context(), adminID, versao)
	if err != nil {
		t.Fatalf("consultar o painel com soma extrema: %v", err)
	}
	if painel.ValorEmAbertoCentavos != math.MaxInt64 {
		t.Errorf("valor_em_aberto_centavos = %d, quer o teto %d", painel.ValorEmAbertoCentavos, int64(math.MaxInt64))
	}
}
