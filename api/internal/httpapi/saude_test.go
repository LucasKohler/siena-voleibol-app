package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestLivenessProcessoVivoComBancoForaDoAr(t *testing.T) {
	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	prontoComErro := func(context.Context) error { return errors.New("banco fora do ar") }
	roteador := NovoRoteador(log, prontoComErro)

	rec := httptest.NewRecorder()
	roteador.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/healthz", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, quer %d", rec.Code, http.StatusOK)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, quer %q", ct, "application/json")
	}
	if status := statusDoCorpo(t, rec.Body.Bytes()); status != "ok" {
		t.Errorf("status do corpo = %q, quer %q", status, "ok")
	}
}

func TestReadiness(t *testing.T) {
	casos := []struct {
		nome   string
		pronto func(context.Context) error
		status int
		codigo string
	}{
		{
			nome:   "Banco disponível e migrado",
			pronto: func(context.Context) error { return nil },
			status: http.StatusOK,
		},
		{
			nome:   "Banco indisponível",
			pronto: func(context.Context) error { return errors.New("banco indisponível") },
			status: http.StatusServiceUnavailable,
			codigo: "not_ready",
		},
		{
			nome:   "Migrações pendentes",
			pronto: func(context.Context) error { return errors.New("migrações pendentes") },
			status: http.StatusServiceUnavailable,
			codigo: "not_ready",
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			log := slog.New(slog.NewJSONHandler(io.Discard, nil))
			roteador := NovoRoteador(log, caso.pronto)

			rec := httptest.NewRecorder()
			roteador.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/readyz", nil))

			if rec.Code != caso.status {
				t.Fatalf("status = %d, quer %d", rec.Code, caso.status)
			}
			if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
				t.Errorf("Content-Type = %q, quer %q", ct, "application/json")
			}
			if caso.codigo == "" {
				if status := statusDoCorpo(t, rec.Body.Bytes()); status != "ok" {
					t.Errorf("status do corpo = %q, quer %q", status, "ok")
				}
				return
			}
			erro := decodificarErro(t, rec.Body.Bytes())
			if erro.Erro.Codigo != caso.codigo {
				t.Errorf("error.code = %q, quer %q", erro.Erro.Codigo, caso.codigo)
			}
		})
	}
}

func TestProntidaoUsaTimeoutDeDoisSegundos(t *testing.T) {
	var prazo time.Duration
	pronto := func(ctx context.Context) error {
		deadline, ok := ctx.Deadline()
		if !ok {
			t.Fatal("pronto recebeu contexto sem prazo")
		}
		prazo = time.Until(deadline)
		return nil
	}

	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	roteador := NovoRoteador(log, pronto)

	rec := httptest.NewRecorder()
	roteador.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/readyz", nil))

	if prazo <= 0 || prazo > prazoDeProntidao {
		t.Errorf("prazo do contexto = %v, quer até %v", prazo, prazoDeProntidao)
	}
}

func statusDoCorpo(t *testing.T, corpo []byte) string {
	t.Helper()
	var resposta struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(corpo, &resposta); err != nil {
		t.Fatalf("corpo não é JSON válido: %v (corpo: %s)", err, corpo)
	}
	return resposta.Status
}
