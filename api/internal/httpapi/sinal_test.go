package httpapi

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSinalSoDepoisDeGravacaoConcluida(t *testing.T) {
	casos := []struct {
		nome   string
		metodo string
		status int
		quer   int
	}{
		{"POST criado", http.MethodPost, http.StatusCreated, 1},
		{"PUT ok", http.MethodPut, http.StatusOK, 1},
		{"PATCH ok", http.MethodPatch, http.StatusOK, 1},
		{"DELETE sem conteúdo", http.MethodDelete, http.StatusNoContent, 1},
		{"POST sem status explícito", http.MethodPost, 0, 1},
		{"GET", http.MethodGet, http.StatusOK, 0},
		{"HEAD", http.MethodHead, http.StatusOK, 0},
		{"OPTIONS", http.MethodOptions, http.StatusNoContent, 0},
		{"POST redirecionado", http.MethodPost, http.StatusSeeOther, 0},
		{"POST recusado", http.MethodPost, http.StatusConflict, 0},
		{"POST com falha", http.MethodPost, http.StatusInternalServerError, 0},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			sinais, terminou := 0, false
			handler := comSinalDeGravacao(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if caso.status != 0 {
					w.WriteHeader(caso.status)
				}
				if sinais != 0 {
					t.Error("o sinal saiu antes do fim do handler")
				}
				terminou = true
			}), func() { sinais++ })

			handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(caso.metodo, "/api/qualquer", nil))

			if !terminou {
				t.Fatal("o handler não rodou")
			}
			if sinais != caso.quer {
				t.Errorf("sinais = %d, quer %d", sinais, caso.quer)
			}
		})
	}
}

func TestSinalDesligadoNaoMudaOHandler(t *testing.T) {
	handler := comSinalDeGravacao(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
	}), nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/qualquer", nil))
	if rec.Code != http.StatusCreated {
		t.Errorf("status = %d, quer %d", rec.Code, http.StatusCreated)
	}
}
