package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

type respostaErro struct {
	Erro struct {
		Codigo   string `json:"code"`
		Mensagem string `json:"message"`
	} `json:"error"`
}

func TestEscreverErro(t *testing.T) {
	rec := httptest.NewRecorder()

	EscreverErro(rec, http.StatusBadRequest, "codigo_teste", "mensagem de teste")

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, quer %d", rec.Code, http.StatusBadRequest)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, quer %q", ct, "application/json")
	}
	erro := decodificarErro(t, rec.Body.Bytes())
	if erro.Erro.Codigo != "codigo_teste" {
		t.Errorf("error.code = %q, quer %q", erro.Erro.Codigo, "codigo_teste")
	}
	if erro.Erro.Mensagem != "mensagem de teste" {
		t.Errorf("error.message = %q, quer %q", erro.Erro.Mensagem, "mensagem de teste")
	}
}

func decodificarErro(t *testing.T, corpo []byte) respostaErro {
	t.Helper()
	var resposta respostaErro
	if err := json.Unmarshal(corpo, &resposta); err != nil {
		t.Fatalf("corpo de erro não é JSON válido: %v (corpo: %s)", err, corpo)
	}
	return resposta
}
