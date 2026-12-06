package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRequisicaoSemIdentificador(t *testing.T) {
	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	roteador := NovoRoteador(log, prontoOK)

	rec := httptest.NewRecorder()
	roteador.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/healthz", nil))

	if id := rec.Header().Get("X-Request-Id"); id == "" {
		t.Error("X-Request-Id está vazio")
	}
}

func TestRequisicaoComIdentificador(t *testing.T) {
	var buffer bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buffer, nil))
	roteador := NovoRoteador(log, prontoOK)

	req := httptest.NewRequest(http.MethodGet, "/api/healthz", nil)
	req.Header.Set("X-Request-Id", "abc-123")
	rec := httptest.NewRecorder()
	roteador.ServeHTTP(rec, req)

	if id := rec.Header().Get("X-Request-Id"); id != "abc-123" {
		t.Fatalf("X-Request-Id = %q, quer %q", id, "abc-123")
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, quer %d", rec.Code, http.StatusOK)
	}

	linhas := strings.Split(strings.TrimSpace(buffer.String()), "\n")
	if len(linhas) != 1 {
		t.Fatalf("linhas de log = %d, quer 1 (log: %q)", len(linhas), buffer.String())
	}
	var registro map[string]any
	if err := json.Unmarshal([]byte(linhas[0]), &registro); err != nil {
		t.Fatalf("linha de log não é JSON válido: %v (%s)", err, linhas[0])
	}

	campos := map[string]string{
		"metodo":     http.MethodGet,
		"caminho":    "/api/healthz",
		"request_id": "abc-123",
	}
	for campo, quer := range campos {
		obtido, _ := registro[campo].(string)
		if obtido != quer {
			t.Errorf("log.%s = %q, quer %q", campo, obtido, quer)
		}
	}
	if status, ok := registro["status"].(float64); !ok || int(status) != http.StatusOK {
		t.Errorf("log.status = %v, quer %d", registro["status"], http.StatusOK)
	}
	if _, ok := registro["duracao"]; !ok {
		t.Error("log sem a duração da requisição")
	}
}

func TestPanicoEmHandler(t *testing.T) {
	var buffer bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buffer, nil))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /panico", func(http.ResponseWriter, *http.Request) {
		panic("detalhe interno que não pode vazar")
	})
	mux.HandleFunc("GET /ok", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})

	servidor := httptest.NewServer(ComMiddlewares(mux, log))
	defer servidor.Close()

	resp, err := http.Get(servidor.URL + "/panico")
	if err != nil {
		t.Fatalf("requisição ao handler com pânico: %v", err)
	}
	corpo, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil {
		t.Fatalf("leitura do corpo: %v", err)
	}

	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d, quer %d", resp.StatusCode, http.StatusInternalServerError)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, quer %q", ct, "application/json")
	}
	erro := decodificarErro(t, corpo)
	if erro.Erro.Codigo != "internal" {
		t.Errorf("error.code = %q, quer %q", erro.Erro.Codigo, "internal")
	}
	if strings.Contains(string(corpo), "detalhe interno") {
		t.Errorf("corpo expôs a mensagem do pânico: %q", corpo)
	}

	resp2, err := http.Get(servidor.URL + "/ok")
	if err != nil {
		t.Fatalf("requisição após o pânico: %v", err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusNoContent {
		t.Errorf("status após o pânico = %d, quer %d", resp2.StatusCode, http.StatusNoContent)
	}
}
