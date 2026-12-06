package db_test

import (
	"strings"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
)

// TestAbrirNaoVazaSegredoNaDSNInvalida garante que o erro de DSN inválida não
// carrega o texto original, que pode conter a senha. Roda sempre: não usa banco.
func TestAbrirNaoVazaSegredoNaDSNInvalida(t *testing.T) {
	dsns := []string{
		"host=localhost password = segredo pool_max_conns=abc",
		"postgres://u:segredo@localhost:5432/db?pool_max_conns=abc",
	}
	for _, dsn := range dsns {
		pool, err := db.Abrir(t.Context(), dsn)
		if err == nil {
			pool.Close()
			t.Fatalf("Abrir(%q) = nil; esperado erro de configuração", dsn)
		}
		if strings.Contains(err.Error(), "segredo") {
			t.Fatalf("Abrir(%q) expôs a senha no erro: %v", dsn, err)
		}
	}
}
