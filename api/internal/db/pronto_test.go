package db_test

import (
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
)

// TestProntoNaoCriaTabelaDeVersoes garante que a sonda de prontidão é só de
// leitura: num banco vazio ela falha sem criar a goose_db_version.
func TestProntoNaoCriaTabelaDeVersoes(t *testing.T) {
	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Fatal("Pronto retornou nil num banco sem migrações; esperado erro")
	}

	var tabelaExiste bool
	if err := pool.QueryRow(t.Context(), `SELECT to_regclass('goose_db_version') IS NOT NULL`).Scan(&tabelaExiste); err != nil {
		t.Fatalf("consultar to_regclass('goose_db_version'): %v", err)
	}
	if tabelaExiste {
		t.Fatal("Pronto criou a tabela goose_db_version; a sonda deve ser só de leitura")
	}

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações: %v", err)
	}
	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Fatalf("Pronto depois de migrar: %v", err)
	}
}
