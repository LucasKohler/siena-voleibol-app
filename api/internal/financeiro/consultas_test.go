package financeiro_test

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
	"time"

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

// inicioDoMesDasConsultas devolve o primeiro instante do mês corrente no
// fuso do clube (America/Sao_Paulo, UTC-3), para fixtures de confirmação.
func inicioDoMesDasConsultas() time.Time {
	local := time.FixedZone("America/Sao_Paulo", -3*60*60)
	agora := time.Now().In(local)
	return time.Date(agora.Year(), agora.Month(), 1, 0, 0, 0, 0, local)
}

// inserirComprovanteConfirmadoDasConsultas grava um comprovante já confirmado
// no instante de revisão pedido, sem depender do S3.
func inserirComprovanteConfirmadoDasConsultas(
	t *testing.T,
	pool *pgxpool.Pool,
	cobrancaID, remetenteID, revisorID, chave string,
	revisadoEm time.Time,
) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO charge_receipts (charge_id, sender_id, object_key, submitted_at,
                             reviewed_by, reviewed_at, review_outcome)
VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6, 'confirmed')`,
		cobrancaID, remetenteID, chave, revisadoEm.Add(-time.Hour), revisorID, revisadoEm); err != nil {
		t.Fatalf("criar o comprovante confirmado de fixture %q: %v", chave, err)
	}
}

// TestListarCobrancasDoAdminResumoMensal confere o resumo por categoria:
// pagas confirmadas no mês corrente somam recebido, open/overdue somam em
// aberto, em análise conta uma vez por cobrança e as demais
// categorias/estados ficam fora.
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
	paga := inserir("fem_base", "paid", 1000)
	inserirComprovanteConfirmadoDasConsultas(t, pool, paga, atletaID, adminID,
		"consultas/comp-provado.pdf", inicioDoMesDasConsultas().Add(12*time.Hour))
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

// TestListarCobrancasDoAdminRecebidoSoNoMesCorrente confere que recebido
// considera apenas cobranças pagas com confirmação no mês civil corrente de
// America/Sao_Paulo: o primeiro instante do mês entra, o segundo anterior
// fica de fora, assim como confirmações antigas, cobranças pagas sem
// comprovante confirmado e envios rejeitados.
func TestListarCobrancasDoAdminRecebidoSoNoMesCorrente(t *testing.T) {
	pool := abrirBancoDasConsultas(t)
	adminID, versao := criarContaDasConsultas(t, pool, "consultas.mes.admin@siena.invalid", "admin")
	atletaID, _ := criarContaDasConsultas(t, pool, "consultas.mes.atleta@siena.invalid", "athlete")

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, 'Atleta do Mês', '1998-03-14', 'Levantadora', 'fem_base')`, atletaID); err != nil {
		t.Fatalf("criar a ficha da atleta do mês: %v", err)
	}
	inserir := func(status string, valor int64) string {
		t.Helper()
		var id string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ('fem_base', $1::uuid, 'Cobrança do mês', $2, '2030-01-10'::date, $3)
RETURNING id::text`, atletaID, valor, status).Scan(&id); err != nil {
			t.Fatalf("criar a cobrança do mês: %v", err)
		}
		return id
	}

	inicioDoMes := inicioDoMesDasConsultas()
	noMes := inserir("paid", 1000)
	inserirComprovanteConfirmadoDasConsultas(t, pool, noMes, atletaID, adminID,
		"consultas/mes-inicio.pdf", inicioDoMes)
	mesAnterior := inserir("paid", 2000)
	inserirComprovanteConfirmadoDasConsultas(t, pool, mesAnterior, atletaID, adminID,
		"consultas/mes-anterior.pdf", inicioDoMes.Add(-time.Second))
	semComprovante := inserir("paid", 4000)
	_ = semComprovante
	rejeitada := inserir("paid", 8000)
	if _, err := pool.Exec(t.Context(), `
INSERT INTO charge_receipts (charge_id, sender_id, object_key, submitted_at,
                             reviewed_by, reviewed_at, review_outcome)
VALUES ($1::uuid, $2::uuid, 'consultas/mes-rejeitado.pdf', $3, $4::uuid, $5, 'rejected')`,
		rejeitada, atletaID, inicioDoMes.Add(-time.Hour), adminID, inicioDoMes.Add(time.Hour)); err != nil {
		t.Fatalf("criar o comprovante rejeitado do mês: %v", err)
	}
	inserir("open", 300)
	inserir("overdue", 400)
	inserir("receipt_under_review", 500)

	lista, err := financeiro.NovoServico(pool, nil).ListarCobrancasDoAdmin(t.Context(), adminID, versao, "fem_base")
	if err != nil {
		t.Fatalf("listar cobranças do mês: %v", err)
	}
	if lista.ResumoMensal == nil {
		t.Fatal("resumo_mensal ausente")
	}
	if lista.ResumoMensal.RecebidoCentavos != 1000 ||
		lista.ResumoMensal.EmAbertoCentavos != 700 ||
		lista.ResumoMensal.PendentesRevisaoQuantidade != 1 {
		t.Errorf("resumo_mensal = %+v, quer recebido 1000 (só confirmação no mês corrente), em aberto 700, pendentes 1", *lista.ResumoMensal)
	}
}

// TestListarCobrancasDoAdminListaEResumoSaemDaMesmaVisao prova que a lista e
// o resumo são lidos na mesma visão repetível: enquanto o resumo espera o
// bloqueio de charge_receipts, outra conexão muda uma cobrança paga para em
// aberto; a resposta ainda precisa refletir o estado anterior nos dois blocos,
// sem o resumo enxergar a alteração que a lista não viu.
func TestListarCobrancasDoAdminListaEResumoSaemDaMesmaVisao(t *testing.T) {
	pool := abrirBancoDasConsultas(t)
	adminID, versao := criarContaDasConsultas(t, pool, "consultas.visao.admin@siena.invalid", "admin")
	atletaID, _ := criarContaDasConsultas(t, pool, "consultas.visao.atleta@siena.invalid", "athlete")

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, 'Atleta da Visão', '1998-03-14', 'Levantadora', 'fem_base')`, atletaID); err != nil {
		t.Fatalf("criar a ficha da atleta da visão: %v", err)
	}
	inserir := func(titulo, status string, valor int64) string {
		t.Helper()
		var id string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ('fem_base', $1::uuid, $2, $3, '2030-01-10'::date, $4)
RETURNING id::text`, atletaID, titulo, valor, status).Scan(&id); err != nil {
			t.Fatalf("criar a cobrança da visão: %v", err)
		}
		return id
	}
	paga := inserir("Paga na visão", "paid", 1000)
	inserirComprovanteConfirmadoDasConsultas(t, pool, paga, atletaID, adminID,
		"consultas/visao-paga.pdf", inicioDoMesDasConsultas().Add(12*time.Hour))
	inserir("Aberta na visão", "open", 200)

	bloqueio, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatalf("abrir a transação de bloqueio: %v", err)
	}
	if _, err := bloqueio.Exec(t.Context(), `LOCK TABLE charge_receipts IN ACCESS EXCLUSIVE MODE`); err != nil {
		_ = bloqueio.Rollback(t.Context())
		t.Fatalf("bloquear charge_receipts: %v", err)
	}

	resultado := make(chan struct {
		lista financeiro.ListaDeCobrancasDoAdmin
		err   error
	}, 1)
	go func() {
		lista, err := financeiro.NovoServico(pool, nil).ListarCobrancasDoAdmin(t.Context(), adminID, versao, "fem_base")
		resultado <- struct {
			lista financeiro.ListaDeCobrancasDoAdmin
			err   error
		}{lista: lista, err: err}
	}()

	esperouBloqueio := false
	limite := time.Now().Add(5 * time.Second)
	for time.Now().Before(limite) {
		var bloqueada bool
		if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (
  SELECT 1
  FROM pg_stat_activity
  WHERE datname = current_database()
    AND state = 'active'
    AND wait_event_type = 'Lock'
    AND query LIKE '%charge_receipts%'
)`).Scan(&bloqueada); err != nil {
			_ = bloqueio.Rollback(t.Context())
			t.Fatalf("consultar a espera de bloqueio: %v", err)
		}
		if bloqueada {
			esperouBloqueio = true
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !esperouBloqueio {
		_ = bloqueio.Rollback(t.Context())
		t.Fatal("a consulta do resumo não ficou esperando o bloqueio de charge_receipts")
	}

	if _, err := pool.Exec(t.Context(), `
UPDATE charges SET status = 'open' WHERE id = $1::uuid`, paga); err != nil {
		_ = bloqueio.Rollback(t.Context())
		t.Fatalf("alterar a cobrança durante a leitura: %v", err)
	}
	if err := bloqueio.Rollback(t.Context()); err != nil {
		t.Fatalf("liberar o bloqueio de charge_receipts: %v", err)
	}

	var obtido struct {
		lista financeiro.ListaDeCobrancasDoAdmin
		err   error
	}
	select {
	case obtido = <-resultado:
	case <-time.After(5 * time.Second):
		t.Fatal("a listagem não terminou depois de liberar o bloqueio")
	}
	if obtido.err != nil {
		t.Fatalf("listar cobranças durante a visão repetível: %v", obtido.err)
	}
	if obtido.lista.ResumoMensal == nil {
		t.Fatal("resumo_mensal ausente")
	}
	if obtido.lista.ResumoMensal.RecebidoCentavos != 1000 ||
		obtido.lista.ResumoMensal.EmAbertoCentavos != 200 {
		t.Errorf("resumo_mensal = %+v, quer o estado anterior à alteração (recebido 1000, em aberto 200)",
			*obtido.lista.ResumoMensal)
	}
	for _, item := range obtido.lista.Cobrancas {
		if item.ID == paga && item.Status != "paid" {
			t.Errorf("cobrança paga na lista = %+v, quer status paid da visão anterior", item)
		}
	}
}

// TestListarCobrancasDoAdminClampaSomasExtremas confere que tanto o
// recebido confirmado quanto o em aberto saturam em MaxInt64 quando a soma
// passa do bigint, sem derrubar a consulta.
func TestListarCobrancasDoAdminClampaSomasExtremas(t *testing.T) {
	pool := abrirBancoDasConsultas(t)
	adminID, versao := criarContaDasConsultas(t, pool, "consultas.overflow.admin@siena.invalid", "admin")
	atletaID, _ := criarContaDasConsultas(t, pool, "consultas.overflow.atleta@siena.invalid", "athlete")

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, 'Atleta do Overflow', '1998-03-14', 'Levantadora', 'fem_base')`, atletaID); err != nil {
		t.Fatalf("criar a ficha da atleta do overflow: %v", err)
	}
	inserir := func(status string, valor int64) string {
		t.Helper()
		var id string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ('fem_base', $1::uuid, 'Cobrança extrema', $2, '2030-01-10'::date, $3)
RETURNING id::text`, atletaID, valor, status).Scan(&id); err != nil {
			t.Fatalf("criar a cobrança extrema: %v", err)
		}
		return id
	}
	inicioDoMes := inicioDoMesDasConsultas()
	for i := 0; i < 2; i++ {
		paga := inserir("paid", math.MaxInt64)
		inserirComprovanteConfirmadoDasConsultas(t, pool, paga, atletaID, adminID,
			"consultas/extremo-"+string(rune('a'+i))+".pdf", inicioDoMes)
	}
	inserir("open", math.MaxInt64)
	inserir("overdue", math.MaxInt64)

	lista, err := financeiro.NovoServico(pool, nil).ListarCobrancasDoAdmin(t.Context(), adminID, versao, "fem_base")
	if err != nil {
		t.Fatalf("listar cobranças com somas extremas: %v", err)
	}
	if lista.ResumoMensal == nil {
		t.Fatal("resumo_mensal ausente")
	}
	if lista.ResumoMensal.RecebidoCentavos != math.MaxInt64 ||
		lista.ResumoMensal.EmAbertoCentavos != math.MaxInt64 {
		t.Errorf("resumo_mensal = %+v, quer recebido e em aberto saturados em %d", *lista.ResumoMensal, int64(math.MaxInt64))
	}
}
