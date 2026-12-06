package httpapi

import (
	"encoding/json"
	"net/http"
)

// erroResposta é o formato único de erro da API.
type erroResposta struct {
	Erro erroDetalhe `json:"error"`
}

type erroDetalhe struct {
	Codigo   string `json:"code"`
	Mensagem string `json:"message"`
}

// EscreverErro responde com o formato de erro padronizado da API.
func EscreverErro(w http.ResponseWriter, status int, code, message string) {
	escreverJSON(w, status, erroResposta{
		Erro: erroDetalhe{Codigo: code, Mensagem: message},
	})
}

func escreverJSON(w http.ResponseWriter, status int, corpo any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(corpo)
}
