package httpapi

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func prontoOK(context.Context) error { return nil }

func TestFormatoDeErroPadronizado(t *testing.T) {
	casos := []struct {
		nome    string
		metodo  string
		caminho string
		status  int
		codigo  string
	}{
		{
			nome:    "Rota inexistente",
			metodo:  http.MethodGet,
			caminho: "/api/nao-existe",
			status:  http.StatusNotFound,
			codigo:  "not_found",
		},
		{
			nome:    "Método não permitido",
			metodo:  http.MethodPost,
			caminho: "/api/healthz",
			status:  http.StatusMethodNotAllowed,
			codigo:  "method_not_allowed",
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			log := slog.New(slog.NewJSONHandler(io.Discard, nil))
			roteador := NovoRoteador(log, prontoOK)

			rec := httptest.NewRecorder()
			roteador.ServeHTTP(rec, httptest.NewRequest(caso.metodo, caso.caminho, nil))

			if rec.Code != caso.status {
				t.Fatalf("status = %d, quer %d", rec.Code, caso.status)
			}
			if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
				t.Errorf("Content-Type = %q, quer %q", ct, "application/json")
			}
			corpo := rec.Body.String()
			if strings.Contains(corpo, "page not found") || strings.Contains(corpo, "Method Not Allowed") {
				t.Errorf("corpo manteve o texto puro do ServeMux: %q", corpo)
			}
			erro := decodificarErro(t, rec.Body.Bytes())
			if erro.Erro.Codigo != caso.codigo {
				t.Errorf("error.code = %q, quer %q", erro.Erro.Codigo, caso.codigo)
			}
			if erro.Erro.Mensagem == "" {
				t.Error("error.message está vazio")
			}
		})
	}
}

func TestMetodoNaoPermitidoInformaMetodosAceitos(t *testing.T) {
	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	roteador := NovoRoteador(log, prontoOK)

	rec := httptest.NewRecorder()
	roteador.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/healthz", nil))

	if allow := rec.Header().Get("Allow"); !strings.Contains(allow, http.MethodGet) {
		t.Errorf("Allow = %q, quer conter %q", allow, http.MethodGet)
	}
}

func TestErroJSONDoHandlerNaoEReescrito(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/x", func(w http.ResponseWriter, _ *http.Request) {
		EscreverErro(w, http.StatusNotFound, "athlete_not_found", "atleta não encontrado")
	})
	rec := httptest.NewRecorder()
	comErrosJSON(mux).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/x", nil))
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "athlete_not_found") {
		t.Fatalf("erro do handler foi reescrito: %d %s", rec.Code, rec.Body.String())
	}
}
