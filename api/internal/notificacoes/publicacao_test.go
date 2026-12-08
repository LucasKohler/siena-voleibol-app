package notificacoes_test

// Testes do contrato interno de publicação de avisos (D5) que os produtores
// dos changes seguintes vão usar: uma chave estável por evento de negócio
// torna a gravação idempotente, preserva o registro e o read_at originais e
// não mistura destinatários nem tipos.
//
// O contrato mínimo usado aqui e esperado de 5.2, no pacote notificacoes, é:
//
//   func Publicar(ctx context.Context, banco ExecutorDePublicacao, aviso NovoAviso) error
//
//   type ExecutorDePublicacao interface {
//       Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
//   }
//
//   type NovoAviso struct {
//       DestinatarioID string
//       CategoriaID    *string
//       Tipo           string
//       ChaveEvento    string
//       RecursoID      *string
//       Titulo         string
//       Corpo          string
//       CriadoEm       time.Time
//   }
//
// O pool do pgx é aceito diretamente e a mesma assinatura permite que um
// produtor futuro passe a própria transação pgx.Tx. A publicação é a única
// operação exercitada: o SQL do teste só prepara contas, estabelece read_at e
// observa o resultado no PostgreSQL descartável.
//
// Este arquivo é o vermelho esperado até 5.2: o pacote notificacoes e o
// contrato Publicar/NovoAviso/ExecutorDePublicacao ainda não existem nesta
// base. Os testes HTTP da caixa continuam em
// api/internal/httpapi/notificacoes_test.go e não dependem deste arquivo.

import (
	"database/sql"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

// O executor do contrato aceita o pool dos testes e a transação de um produtor
// futuro. As duas atribuições são checadas na compilação.
var (
	_ notificacoes.ExecutorDePublicacao = (*pgxpool.Pool)(nil)
	_ notificacoes.ExecutorDePublicacao = pgx.Tx(nil)
)

// bancoDaPublicacao abre o banco descartável e aplica as migrações reais.
func bancoDaPublicacao(t *testing.T) *pgxpool.Pool {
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

// criarContaDaPublicacao prepara um destinatário sintético. A caixa só exige
// uma conta existente; não é preciso ficha de atleta para publicar.
func criarContaDaPublicacao(t *testing.T, pool *pgxpool.Pool, email string) string {
	t.Helper()

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', 'active')
RETURNING id::text`, email).Scan(&id)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", email, err)
	}
	return id
}

// textoOpcional aponta os campos opcionais de NovoAviso.
func textoOpcional(valor string) *string {
	return &valor
}

// avisoPublicado é a linha observada no banco depois da publicação.
type avisoPublicado struct {
	ID        string
	Categoria sql.NullString
	Recurso   sql.NullString
	Titulo    string
	Corpo     string
	CriadoEm  time.Time
	Leitura   sql.NullTime
}

// lerAvisoPublicado lê o registro único do evento sem passar por Publicar.
func lerAvisoPublicado(t *testing.T, pool *pgxpool.Pool, destinatario, tipo, chave string) avisoPublicado {
	t.Helper()

	var aviso avisoPublicado
	err := pool.QueryRow(t.Context(), `
SELECT id::text, category_id, resource_id, title, body, created_at, read_at
FROM notifications
WHERE recipient_user_id = $1::uuid AND type = $2 AND source_event_key = $3`,
		destinatario, tipo, chave,
	).Scan(&aviso.ID, &aviso.Categoria, &aviso.Recurso, &aviso.Titulo, &aviso.Corpo, &aviso.CriadoEm, &aviso.Leitura)
	if err != nil {
		t.Fatalf("ler o aviso publicado (%q, %q): %v", tipo, chave, err)
	}
	return aviso
}

// contarAvisosDoEvento conta as linhas que a chave estável do evento alcança.
func contarAvisosDoEvento(t *testing.T, pool *pgxpool.Pool, destinatario, tipo, chave string) int {
	t.Helper()

	var total int
	err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM notifications
WHERE recipient_user_id = $1::uuid AND type = $2 AND source_event_key = $3`,
		destinatario, tipo, chave).Scan(&total)
	if err != nil {
		t.Fatalf("contar os avisos do evento (%q, %q): %v", tipo, chave, err)
	}
	return total
}

// contarAvisosDaPublicacao conta a caixa inteira depois das publicações.
func contarAvisosDaPublicacao(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM notifications`).Scan(&total); err != nil {
		t.Fatalf("contar os avisos publicados: %v", err)
	}
	return total
}

// marcarLeituraDaPublicacao estabelece o read_at que a repetição precisa
// preservar. É a única escrita de estado de leitura feita fora de Publicar.
func marcarLeituraDaPublicacao(t *testing.T, pool *pgxpool.Pool, id string, em time.Time) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
UPDATE notifications SET read_at = $2 WHERE id = $1::uuid`, id, em); err != nil {
		t.Fatalf("marcar a leitura do aviso %q: %v", id, err)
	}
}

// TestPublicarDeduplicaPelaChaveDoEvento cobre o cenário "Repetição de um
// evento por destinatário": a segunda publicação do mesmo
// (destinatário, tipo, chave) não cria linha nova, não sobrescreve o conteúdo
// original nem o read_at e não retorna erro. A mesma chave em outro
// destinatário ou tipo é outro evento.
func TestPublicarDeduplicaPelaChaveDoEvento(t *testing.T) {
	pool := bancoDaPublicacao(t)
	atleta := criarContaDaPublicacao(t, pool, "publicacao.atleta@siena.invalid")
	outro := criarContaDaPublicacao(t, pool, "publicacao.outro@siena.invalid")
	base := time.Date(2026, 12, 8, 16, 0, 0, 0, time.UTC)

	original := notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("masc_comp"),
		Tipo:           "training_reminder_24h",
		ChaveEvento:    "treino-1",
		RecursoID:      textoOpcional("treino-1"),
		Titulo:         "Primeiro título",
		Corpo:          "Primeiro corpo",
		CriadoEm:       base,
	}
	if err := notificacoes.Publicar(t.Context(), pool, original); err != nil {
		t.Fatalf("publicar o aviso: %v", err)
	}

	publicado := lerAvisoPublicado(t, pool, atleta, original.Tipo, original.ChaveEvento)
	if publicado.Leitura.Valid {
		t.Errorf("read_at = %v no aviso novo; esperado nulo", publicado.Leitura.Time)
	}
	if publicado.Titulo != "Primeiro título" || publicado.Corpo != "Primeiro corpo" {
		t.Errorf("conteúdo inicial = %q/%q, quer o enviado na primeira publicação",
			publicado.Titulo, publicado.Corpo)
	}
	if !publicado.CriadoEm.Equal(base) {
		t.Errorf("created_at = %v, quer %v", publicado.CriadoEm, base)
	}

	instanteDaLeitura := base.Add(2 * time.Hour)
	marcarLeituraDaPublicacao(t, pool, publicado.ID, instanteDaLeitura)

	// Repetir o mesmo evento com outro conteúdo não pode criar nem alterar
	// o registro original, e o produtor não pode receber erro.
	repetido := original
	repetido.Titulo = "Título da repetição"
	repetido.Corpo = "Corpo da repetição"
	repetido.CategoriaID = textoOpcional("fem_base")
	repetido.RecursoID = textoOpcional("outro-recurso")
	repetido.CriadoEm = base.Add(time.Hour)
	if err := notificacoes.Publicar(t.Context(), pool, repetido); err != nil {
		t.Fatalf("republicar o mesmo evento: %v", err)
	}

	if total := contarAvisosDaPublicacao(t, pool); total != 1 {
		t.Fatalf("total de avisos depois da repetição = %d, quer 1", total)
	}
	depois := lerAvisoPublicado(t, pool, atleta, original.Tipo, original.ChaveEvento)
	if depois.ID != publicado.ID {
		t.Errorf("id do aviso depois da repetição = %q, quer %q preservado", depois.ID, publicado.ID)
	}
	if depois.Titulo != "Primeiro título" || depois.Corpo != "Primeiro corpo" {
		t.Errorf("conteúdo depois da repetição = %q/%q, quer o da primeira publicação",
			depois.Titulo, depois.Corpo)
	}
	if !depois.Categoria.Valid || depois.Categoria.String != "masc_comp" {
		t.Errorf("category_id depois da repetição = %v, quer masc_comp da primeira publicação", depois.Categoria)
	}
	if !depois.Recurso.Valid || depois.Recurso.String != "treino-1" {
		t.Errorf("resource_id depois da repetição = %v, quer treino-1 da primeira publicação", depois.Recurso)
	}
	if !depois.CriadoEm.Equal(base) {
		t.Errorf("created_at depois da repetição = %v, quer %v preservado", depois.CriadoEm, base)
	}
	if !depois.Leitura.Valid || !depois.Leitura.Time.Equal(instanteDaLeitura) {
		t.Errorf("read_at depois da repetição = %v, quer %v preservado", depois.Leitura.Time, instanteDaLeitura)
	}

	// A mesma chave em outro destinatário é outro evento.
	outroDestinatario := original
	outroDestinatario.DestinatarioID = outro
	outroDestinatario.Titulo = "Treino do outro"
	if err := notificacoes.Publicar(t.Context(), pool, outroDestinatario); err != nil {
		t.Fatalf("publicar o mesmo evento para outro destinatário: %v", err)
	}

	// A mesma chave em outro tipo também é outro evento.
	outroTipo := original
	outroTipo.Tipo = "league_stage_opened"
	outroTipo.Titulo = "Etapa aberta"
	if err := notificacoes.Publicar(t.Context(), pool, outroTipo); err != nil {
		t.Fatalf("publicar a mesma chave em outro tipo: %v", err)
	}

	if total := contarAvisosDaPublicacao(t, pool); total != 3 {
		t.Errorf("total de avisos com a mesma chave em outro destinatário e tipo = %d, quer 3", total)
	}
	for _, caso := range []struct {
		nome         string
		destinatario string
		tipo         string
	}{
		{"destinatário original, tipo original", atleta, "training_reminder_24h"},
		{"outro destinatário", outro, "training_reminder_24h"},
		{"outro tipo", atleta, "league_stage_opened"},
	} {
		if total := contarAvisosDoEvento(t, pool, caso.destinatario, caso.tipo, original.ChaveEvento); total != 1 {
			t.Errorf("%s: avisos do evento = %d, quer 1", caso.nome, total)
		}
	}
}

// TestPublicarRejeitaCamposObrigatoriosVazios cobre a validação do contrato
// interno: tipo, chave do evento, título e corpo vazios, inclusive só com
// espaços, falham antes de qualquer escrita. A repetição de um evento válido
// continua idempotente e sem erro.
func TestPublicarRejeitaCamposObrigatoriosVazios(t *testing.T) {
	pool := bancoDaPublicacao(t)
	atleta := criarContaDaPublicacao(t, pool, "publicacao.vazios@siena.invalid")
	base := notificacoes.NovoAviso{
		DestinatarioID: atleta,
		Tipo:           "training_reminder_24h",
		ChaveEvento:    "evento-de-campos-vazios",
		Titulo:         "Título do evento",
		Corpo:          "Corpo do evento",
		CriadoEm:       time.Date(2026, 12, 8, 17, 0, 0, 0, time.UTC),
	}

	casos := []struct {
		nome    string
		ajustar func(*notificacoes.NovoAviso)
	}{
		{"tipo vazio", func(aviso *notificacoes.NovoAviso) { aviso.Tipo = "" }},
		{"tipo só com espaços", func(aviso *notificacoes.NovoAviso) { aviso.Tipo = " \t " }},
		{"chave do evento vazia", func(aviso *notificacoes.NovoAviso) { aviso.ChaveEvento = "" }},
		{"chave do evento só com espaços", func(aviso *notificacoes.NovoAviso) { aviso.ChaveEvento = "   " }},
		{"título vazio", func(aviso *notificacoes.NovoAviso) { aviso.Titulo = "" }},
		{"título só com espaços", func(aviso *notificacoes.NovoAviso) { aviso.Titulo = " \n " }},
		{"corpo vazio", func(aviso *notificacoes.NovoAviso) { aviso.Corpo = "" }},
		{"corpo só com espaços", func(aviso *notificacoes.NovoAviso) { aviso.Corpo = "\t  " }},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			aviso := base
			caso.ajustar(&aviso)

			if err := notificacoes.Publicar(t.Context(), pool, aviso); err == nil {
				t.Fatalf("Publicar aceitou %s", caso.nome)
			}
			if total := contarAvisosDaPublicacao(t, pool); total != 0 {
				t.Fatalf("total de avisos depois de %s = %d, quer 0", caso.nome, total)
			}
		})
	}

	// O evento válido continua publicável e a repetição preserva a linha.
	for tentativa := 1; tentativa <= 2; tentativa++ {
		if err := notificacoes.Publicar(t.Context(), pool, base); err != nil {
			t.Fatalf("publicar o evento válido (tentativa %d): %v", tentativa, err)
		}
	}
	if total := contarAvisosDaPublicacao(t, pool); total != 1 {
		t.Errorf("total de avisos depois da repetição válida = %d, quer 1", total)
	}
}
