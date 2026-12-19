package cadastro_test

import (
	"encoding/json"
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

// TestPainelCalculaIndicadoresAditivos confere presença média dos treinos
// encerrados, valor em aberto de todas as categorias e os até três
// próximos compromissos ordenados por início, sem contar treinos futuros
// na presença nem eventos cancelados na agenda.
func TestPainelCalculaIndicadoresAditivos(t *testing.T) {
	pool := abrirBancoDoPainel(t)
	adminID, versao := criarContaDoPainel(t, pool, "painel.indicadores.admin@siena.invalid", "admin")

	criarAtleta := func(email, nome, categoria string) string {
		t.Helper()
		id, _ := criarContaDoPainel(t, pool, email, "athlete")
		if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14', 'Levantadora', $3)`, id, nome, categoria); err != nil {
			t.Fatalf("criar a ficha da atleta %q: %v", email, err)
		}
		return id
	}
	atletaA := criarAtleta("painel.ind.a@siena.invalid", "Atleta A", "fem_base")
	atletaB := criarAtleta("painel.ind.b@siena.invalid", "Atleta B", "fem_base")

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

	inserirCobranca := func(categoria, status string, valor int64) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, 'Cobrança do painel', $3, '2030-01-10'::date, $4)`,
			categoria, atletaA, valor, status); err != nil {
			t.Fatalf("criar a cobrança do painel: %v", err)
		}
	}
	inserirCobranca("fem_base", "open", 1000)
	inserirCobranca("fem_base", "overdue", 2000)
	inserirCobranca("fem_base", "paid", 5000)
	inserirCobranca("fem_base", "receipt_under_review", 3000)
	inserirCobranca("fem_base", "cancelled", 9000)
	inserirCobranca("masc_comp", "open", 7000)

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
		t.Fatalf("presenca_media_percentual = %v, quer 50 (1 de 2 atletas no treino encerrado)",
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
		tipo   string
		titulo string
	}{
		{"treino", "Treino futuro do painel"},
		{"evento", "Evento futuro dois"},
		{"etapa", "Etapa futura três"},
	}
	for i, esperado := range esperados {
		item := painel.ProximosCompromissos[i]
		if item.Tipo != esperado.tipo || item.Titulo != esperado.titulo {
			t.Errorf("proximo[%d] = %+v, quer %s/%q", i, item, esperado.tipo, esperado.titulo)
		}
		if item.Inicio.Before(time.Now().Add(-time.Minute)) {
			t.Errorf("proximo[%d] tem início no passado: %v", i, item.Inicio)
		}
	}
}
