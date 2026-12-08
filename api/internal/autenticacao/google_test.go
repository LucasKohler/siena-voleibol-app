package autenticacao_test

// Testes do módulo de autenticação para a "Entrada com Google" (spec
// autenticacao, design D1). O contrato mínimo usado aqui e esperado de 6.2 é
// (*Sessoes).RascunhoGoogle(ctx context.Context) (RascunhoGoogle, bool), com
// Sub, Email e Nome, que guarda o rascunho do primeiro acesso na sessão do
// fluxo e não pelo estado da conta. Sem fluxo Google em andamento ele devolve
// o valor zero e false, inclusive numa sessão carregada pelo SCS e sem
// autenticação.
//
// O banco é o descartável do teste e todos os dados são sintéticos.

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
)

func TestRascunhoGoogleVazioSemFluxo(t *testing.T) {
	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	sessoes := autenticacao.NovasSessoes(pool, "http://localhost:3000", false)

	consultado := false
	servidor := sessoes.Carregar(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		consultado = true

		rascunho, existe := sessoes.RascunhoGoogle(r.Context())
		if existe {
			t.Errorf("RascunhoGoogle existe = true numa sessão sem fluxo Google")
		}
		if rascunho != (autenticacao.RascunhoGoogle{}) {
			t.Errorf("RascunhoGoogle = %+v, quer o valor zero", rascunho)
		}
		if sessoes.Autenticado(r.Context()) {
			t.Error("a sessão sem fluxo Google está autenticada")
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	rec := httptest.NewRecorder()
	servidor.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/teste/rascunho-google", nil))

	if !consultado {
		t.Fatal("o handler de verificação do rascunho não executou")
	}
	if rec.Code != http.StatusNoContent {
		t.Errorf("status = %d, quer %d", rec.Code, http.StatusNoContent)
	}
}
