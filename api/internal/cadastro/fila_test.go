package cadastro_test

// Testes do requisito "Filtro da fila pendente por categoria" (spec
// gestao-de-cadastros) e de D6 do design no serviço de cadastro: a fila de B02
// sem filtro e a área de gestão de recusados permanecem como estão, e o recorte
// opcional por categoria do catálogo prepara o caminho de 6.2.
//
// O contrato mínimo usado aqui e esperado de 6.2 é:
//
//   - cadastro.Servico.ListarPendentesPorCategoria(ctx context.Context,
//     categoriaID string) (cadastro.FilaDeCadastros, error) devolve somente as
//     contas athlete/pending_approval cuja categoria declarada atual da ficha é
//     a informada, com filter "pending_approval", total do recorte e a mesma
//     ordem da análise (users.created_at, users.id);
//   - a categoria é validada pela camada que conhece o catálogo (o handler
//     responde 422 "invalid_category" antes de consultar), então o serviço só
//     recebe identificadores do catálogo;
//   - ListarPendentes e ListarRecusados mantêm o comportamento atual: todos os
//     pendentes e todas as contas recusadas, respectivamente, sem estados
//     finais misturados.
//
// A interface abaixo é a única referência ao método novo, então o arquivo
// compila antes de a assinatura existir, como o contrato de EstadoDaConta
// usado no par 1.1/1.2. Todo o estado é sintético e isolado no banco
// descartável do dbtest.

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
)

// filaPendentePorCategoria é o contrato mínimo esperado do serviço de cadastro
// para o filtro de B02.
type filaPendentePorCategoria interface {
	ListarPendentesPorCategoria(ctx context.Context, categoriaID string) (cadastro.FilaDeCadastros, error)
}

// cadastroDaFilaSintetico descreve uma conta de atleta com ficha gravada direto
// no banco para a fila do cadastro.
type cadastroDaFilaSintetico struct {
	email      string
	nome       string
	nascimento string
	posicao    string
	categoria  string
	status     string
	motivo     string
	idade      time.Duration
}

// abrirBancoDaFila abre o banco descartável já migrado.
func abrirBancoDaFila(t *testing.T) *pgxpool.Pool {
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

// criarCadastroDaFila grava a conta e a ficha na mesma transação e envelhece a
// criação de acordo com a idade, para a ordem da fila ser determinística.
func criarCadastroDaFila(t *testing.T, pool *pgxpool.Pool, c cadastroDaFilaSintetico) string {
	t.Helper()

	var usuarioID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status, rejection_reason, created_at, updated_at)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', $2,
        NULLIF($3, '')::text, now() - $4::interval, now() - $4::interval)
RETURNING id::text`, c.email, c.status, c.motivo, c.idade).Scan(&usuarioID)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", c.email, err)
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id, created_at, updated_at)
VALUES ($1::uuid, $2, $3::date, $4, $5, now() - $6::interval, now() - $6::interval)`,
		usuarioID, c.nome, c.nascimento, c.posicao, c.categoria, c.idade); err != nil {
		t.Fatalf("criar a ficha sintética %q: %v", c.email, err)
	}
	return usuarioID
}

func TestFilaDoCadastroSemFiltroPreservaPendentesERecusados(t *testing.T) {
	pool := abrirBancoDaFila(t)
	servico := cadastro.NovoServico(pool)

	antigoFemBase := criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "fila.antigo.fem.base@siena.invalid", nome: "Pendente Antigo Da Base",
		nascimento: "2004-02-11", posicao: "Oposta", categoria: "fem_base",
		status: "pending_approval", idade: 2 * time.Hour,
	})
	novoFemBase := criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "fila.novo.fem.base@siena.invalid", nome: "Pendente Novo Da Base",
		nascimento: "2007-06-01", posicao: "Central", categoria: "fem_base",
		status: "pending_approval", idade: time.Hour,
	})
	pendenteMascComp := criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "fila.masc.comp@siena.invalid", nome: "Pendente Da Competição",
		nascimento: "2001-03-22", posicao: "Levantador", categoria: "masc_comp",
		status: "pending_approval", idade: 30 * time.Minute,
	})
	recusado := criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "fila.recusado.base@siena.invalid", nome: "Conta Recusada",
		nascimento: "2000-09-09", posicao: "Líbero", categoria: "masc_base",
		status: "rejected", motivo: "documento ilegível", idade: 3 * time.Hour,
	})
	ativo := criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "fila.ativo.comp@siena.invalid", nome: "Conta Ativa",
		nascimento: "1995-12-01", posicao: "Ponteiro", categoria: "fem_comp",
		status: "active", idade: 4 * time.Hour,
	})

	// A fila de pendentes continua só com pending_approval, da mais antiga para
	// a mais recente.
	fila, err := servico.ListarPendentes(t.Context())
	if err != nil {
		t.Fatalf("listar a fila de pendentes: %v", err)
	}
	if fila.Filtro != "pending_approval" {
		t.Errorf("filter = %q, quer pending_approval", fila.Filtro)
	}
	esperados := []string{antigoFemBase, novoFemBase, pendenteMascComp}
	ids := make([]string, 0, len(fila.Cadastros))
	for _, cadastro := range fila.Cadastros {
		ids = append(ids, cadastro.UsuarioID)
		if cadastro.Status != "pending_approval" {
			t.Errorf("item da fila com status %q: %s", cadastro.Status, cadastro.UsuarioID)
		}
	}
	if !slices.Equal(ids, esperados) {
		t.Errorf("ids da fila = %v, quer %v (ordem da análise)", ids, esperados)
	}
	if fila.Total != len(esperados) {
		t.Errorf("total = %d, quer %d", fila.Total, len(esperados))
	}
	if slices.Contains(ids, recusado) || slices.Contains(ids, ativo) {
		t.Errorf("a fila de pendentes incluiu estado final: %v", ids)
	}

	// A área de gestão de recusados continua devolvendo só as contas rejected,
	// com o motivo opcional gravado pela decisão.
	recusadas, err := servico.ListarRecusados(t.Context())
	if err != nil {
		t.Fatalf("listar as contas recusadas: %v", err)
	}
	if recusadas.Filtro != "rejected" {
		t.Errorf("filter = %q, quer rejected", recusadas.Filtro)
	}
	if recusadas.Total != 1 || len(recusadas.Cadastros) != 1 {
		t.Fatalf("gestão de recusados = %d itens, quer só a conta recusada", len(recusadas.Cadastros))
	}
	item := recusadas.Cadastros[0]
	if item.UsuarioID != recusado {
		t.Errorf("user_id da recusa = %q, quer %q", item.UsuarioID, recusado)
	}
	if item.MotivoDaRecusa == nil || *item.MotivoDaRecusa != "documento ilegível" {
		t.Errorf("rejection_reason = %v, quer %q", item.MotivoDaRecusa, "documento ilegível")
	}
	if item.Status != "rejected" {
		t.Errorf("status da recusa = %q, quer rejected", item.Status)
	}
}

func TestFilaPendenteFiltradaPorCategoria(t *testing.T) {
	pool := abrirBancoDaFila(t)
	servico := cadastro.NovoServico(pool)

	antigoFemBase := criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "filtro.antigo.fem.base@siena.invalid", nome: "Pendente Antigo Da Base",
		nascimento: "2004-02-11", posicao: "Oposta", categoria: "fem_base",
		status: "pending_approval", idade: 2 * time.Hour,
	})
	novoFemBase := criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "filtro.novo.fem.base@siena.invalid", nome: "Pendente Novo Da Base",
		nascimento: "2007-06-01", posicao: "Central", categoria: "fem_base",
		status: "pending_approval", idade: time.Hour,
	})
	pendenteMascComp := criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "filtro.masc.comp@siena.invalid", nome: "Pendente Da Competição",
		nascimento: "2001-03-22", posicao: "Levantador", categoria: "masc_comp",
		status: "pending_approval", idade: 30 * time.Minute,
	})
	_ = criarCadastroDaFila(t, pool, cadastroDaFilaSintetico{
		email: "filtro.recusado.fem.comp@siena.invalid", nome: "Recusada Da Competição",
		nascimento: "2002-08-18", posicao: "Ponteiro", categoria: "fem_comp",
		status: "rejected", motivo: "documento ilegível", idade: 3 * time.Hour,
	})

	leitor, ok := any(servico).(filaPendentePorCategoria)
	if !ok {
		t.Fatalf("cadastro.Servico.ListarPendentesPorCategoria deve aceitar (ctx context.Context, categoriaID string) e devolver (cadastro.FilaDeCadastros, error)")
	}

	// Duas pendências na base saem na ordem da análise, só com a categoria
	// pedida.
	femBase, err := leitor.ListarPendentesPorCategoria(t.Context(), "fem_base")
	if err != nil {
		t.Fatalf("listar os pendentes de fem_base: %v", err)
	}
	if femBase.Filtro != "pending_approval" {
		t.Errorf("filter do recorte = %q, quer pending_approval", femBase.Filtro)
	}
	ids := make([]string, 0, len(femBase.Cadastros))
	for _, cadastro := range femBase.Cadastros {
		ids = append(ids, cadastro.UsuarioID)
		if cadastro.CategoriaID != "fem_base" {
			t.Errorf("item em %q no recorte de fem_base: %s", cadastro.CategoriaID, cadastro.UsuarioID)
		}
		if cadastro.Status != "pending_approval" {
			t.Errorf("item com status %q no recorte de pendentes: %s", cadastro.Status, cadastro.UsuarioID)
		}
	}
	esperados := []string{antigoFemBase, novoFemBase}
	if !slices.Equal(ids, esperados) {
		t.Errorf("ids do recorte de fem_base = %v, quer %v", ids, esperados)
	}
	if femBase.Total != len(esperados) {
		t.Errorf("total do recorte de fem_base = %d, quer %d", femBase.Total, len(esperados))
	}

	// Uma categoria com uma pendência recorta só ela.
	mascComp, err := leitor.ListarPendentesPorCategoria(t.Context(), "masc_comp")
	if err != nil {
		t.Fatalf("listar os pendentes de masc_comp: %v", err)
	}
	if mascComp.Total != 1 || len(mascComp.Cadastros) != 1 || mascComp.Cadastros[0].UsuarioID != pendenteMascComp {
		t.Errorf("recorte de masc_comp = %+v, quer só %q", mascComp.Cadastros, pendenteMascComp)
	}

	// Uma categoria sem pendências devolve a fila vazia, não a fila inteira.
	mascBase, err := leitor.ListarPendentesPorCategoria(t.Context(), "masc_base")
	if err != nil {
		t.Fatalf("listar os pendentes de masc_base: %v", err)
	}
	if mascBase.Total != 0 || len(mascBase.Cadastros) != 0 {
		t.Errorf("recorte de masc_base = %+v, quer vazio", mascBase.Cadastros)
	}

	// Os recortes de fem_base e masc_comp juntos são exatamente a fila sem
	// filtro: o filtro não inventa nem esconde pendências.
	todos, err := servico.ListarPendentes(t.Context())
	if err != nil {
		t.Fatalf("listar a fila sem filtro: %v", err)
	}
	semFiltro := make([]string, 0, len(todos.Cadastros))
	for _, cadastro := range todos.Cadastros {
		semFiltro = append(semFiltro, cadastro.UsuarioID)
	}
	recortados := append(slices.Clone(ids), mascComp.Cadastros[0].UsuarioID)
	slices.Sort(semFiltro)
	slices.Sort(recortados)
	if !slices.Equal(recortados, semFiltro) {
		t.Errorf("união dos recortes = %v, quer a fila sem filtro %v", recortados, semFiltro)
	}
}
