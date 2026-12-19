package financeiro_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// TestResumoMensalJSON confere os nomes e tipos dos campos do bloco
// resumo_mensal e que ele é omitido quando ausente.
func TestResumoMensalJSON(t *testing.T) {
	semResumo, err := json.Marshal(financeiro.ListaDeCobrancasDoAdmin{
		Cobrancas: []financeiro.CobrancaDoAdmin{},
	})
	if err != nil {
		t.Fatalf("serializar a lista sem resumo: %v", err)
	}
	if strings.Contains(string(semResumo), `"resumo_mensal"`) {
		t.Errorf("resumo_mensal deveria ser omitido quando ausente: %s", semResumo)
	}

	comResumo, err := json.Marshal(financeiro.ListaDeCobrancasDoAdmin{
		Cobrancas: []financeiro.CobrancaDoAdmin{},
		ResumoMensal: &financeiro.ResumoMensal{
			RecebidoCentavos:           120000,
			EmAbertoCentavos:           35000,
			PendentesRevisaoQuantidade: 2,
		},
	})
	if err != nil {
		t.Fatalf("serializar a lista com resumo: %v", err)
	}
	var envelope struct {
		ResumoMensal map[string]json.RawMessage `json:"resumo_mensal"`
	}
	if err := json.Unmarshal(comResumo, &envelope); err != nil {
		t.Fatalf("ler o resumo serializado: %v", err)
	}
	if len(envelope.ResumoMensal) != 3 {
		t.Fatalf("resumo_mensal = %s, quer três campos", comResumo)
	}
	if string(envelope.ResumoMensal["recebido_centavos"]) != "120000" ||
		string(envelope.ResumoMensal["em_aberto_centavos"]) != "35000" ||
		string(envelope.ResumoMensal["pendentes_revisao_quantidade"]) != "2" {
		t.Errorf("resumo_mensal = %s, quer 120000/35000/2", comResumo)
	}
}

// abrirBancoDasConsultas abre o banco descartável já migrado.
func abrirBancoDasConsultas(t *testing.T) *pgxpool.Pool {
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

// criarContaDasConsultas grava uma conta sintética e devolve id e versão.
func criarContaDasConsultas(t *testing.T, pool *pgxpool.Pool, email, papel string) (string, int) {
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

// TestListarCobrancasDoAdminResumoMensal confere o resumo por categoria:
// pagas somam recebido, open/overdue somam em aberto, em análise conta
// uma vez por cobrança e as demais categorias/estados ficam fora.
func TestListarCobrancasDoAdminResumoMensal(t *testing.T) {
	pool := abrirBancoDasConsultas(t)
	adminID, versao := criarContaDasConsultas(t, pool, "consultas.admin@siena.invalid", "admin")
	atletaID, _ := criarContaDasConsultas(t, pool, "consultas.atleta@siena.invalid", "athlete")

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, 'Atleta das Consultas', '1998-03-14', 'Levantadora', 'fem_base')`, atletaID); err != nil {
		t.Fatalf("criar a ficha da atleta: %v", err)
	}

	inserir := func(categoria, status string, valor int64) string {
		t.Helper()
		var id string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, 'Cobrança de fixture', $3, '2030-01-10'::date, $4)
RETURNING id::text`, categoria, atletaID, valor, status).Scan(&id); err != nil {
			t.Fatalf("criar a cobrança de fixture: %v", err)
		}
		return id
	}
	inserir("fem_base", "paid", 1000)
	inserir("fem_base", "open", 200)
	inserir("fem_base", "overdue", 300)
	inserir("fem_base", "receipt_under_review", 400)
	inserir("fem_base", "cancelled", 900)
	inserir("masc_comp", "paid", 5000)
	inserir("masc_comp", "open", 7000)

	servico := financeiro.NovoServico(pool, nil)
	lista, err := servico.ListarCobrancasDoAdmin(t.Context(), adminID, versao, "fem_base")
	if err != nil {
		t.Fatalf("listar cobranças administrativas: %v", err)
	}
	if len(lista.Cobrancas) != 5 {
		t.Fatalf("cobranças = %d, quer as 5 de fem_base: %+v", len(lista.Cobrancas), lista.Cobrancas)
	}
	if lista.ResumoMensal == nil {
		t.Fatal("resumo_mensal ausente")
	}
	if lista.ResumoMensal.RecebidoCentavos != 1000 ||
		lista.ResumoMensal.EmAbertoCentavos != 500 ||
		lista.ResumoMensal.PendentesRevisaoQuantidade != 1 {
		t.Errorf("resumo_mensal = %+v, quer recebido 1000, em aberto 500, pendentes 1", *lista.ResumoMensal)
	}

	if _, err := servico.ListarCobrancasDoAdmin(t.Context(), adminID, versao, "  "); err != financeiro.ErrValidacao {
		t.Errorf("categoria vazia = %v, quer ErrValidacao", err)
	}
}
