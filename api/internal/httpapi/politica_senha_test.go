package httpapi_test

// Testes da política de senha aplicada à submissão direta à API, como pede o
// cenário "Critério de senha não atendido" do spec autenticacao: quem chamar a
// operação de senha sem passar por A03/A20 também é recusado.
//
// Os endpoints reais de A03 e A20 só chegam nos pares 9 e 14. Até lá, este
// arquivo usa uma rota de fixture exclusiva do harness, POST /teste/senha, que
// invoca o MESMO validador do módulo (autenticacao.ValidarSenha) e responde
// 422 com os critérios faltando no formato de erro da API; com a senha válida,
// responde 204. A fixture não existe no app de produção.
//
// O contrato do validador é o documentado em
// api/internal/autenticacao/senha_test.go.

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const caminhoDaPoliticaDeTeste = "/teste/senha"

type pedidoDeSenha struct {
	Senha string `json:"password"`
}

type respostaDaPolitica struct {
	Erro struct {
		Codigo    string                         `json:"code"`
		Mensagem  string                         `json:"message"`
		Criterios []autenticacao.CriterioDeSenha `json:"criteria"`
	} `json:"error"`
}

// rotaDePoliticaDeSenha é a fixture: só o validador compartilhado decide; a
// rota não grava nada.
func rotaDePoliticaDeSenha() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var pedido pedidoDeSenha
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			httpapi.EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		w.Header().Set("Cache-Control", "no-store")
		faltando := autenticacao.ValidarSenha(pedido.Senha)
		if len(faltando) > 0 {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnprocessableEntity)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{
					"code":     "invalid_password",
					"message":  "senha não atende à política",
					"criteria": faltando,
				},
			})
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

func TestPoliticaDeSenhaRejeitaSubmissaoDireta(t *testing.T) {
	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPoliticaDeTeste, rotaDePoliticaDeSenha())

	casos := []struct {
		nome     string
		senha    string
		faltando []autenticacao.CriterioDeSenha
	}{
		{
			nome:     "menos de nove caracteres",
			senha:    "Siena@20",
			faltando: []autenticacao.CriterioDeSenha{autenticacao.CriterioComprimento},
		},
		{
			nome:     "sem letra maiúscula",
			senha:    "siena@2026",
			faltando: []autenticacao.CriterioDeSenha{autenticacao.CriterioMaiuscula},
		},
		{
			nome:     "sem número",
			senha:    "Siena@abc",
			faltando: []autenticacao.CriterioDeSenha{autenticacao.CriterioNumero},
		},
		{
			nome:     "sem símbolo",
			senha:    "Siena2026x",
			faltando: []autenticacao.CriterioDeSenha{autenticacao.CriterioSimbolo},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			corpo, err := json.Marshal(pedidoDeSenha{Senha: caso.senha})
			if err != nil {
				t.Fatalf("montar o corpo da submissão de senha: %v", err)
			}
			resp := enviarJSON(t, mux, caminhoDaPoliticaDeTeste, corpo, origemDaWeb)
			exigirStatus(t, resp, http.StatusUnprocessableEntity)
			exigirSemCache(t, resp)

			corpoDaResposta, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatalf("ler a recusa da política: %v", err)
			}
			var resposta respostaDaPolitica
			if err := json.Unmarshal(corpoDaResposta, &resposta); err != nil {
				t.Fatalf("decodificar a recusa da política: %v (corpo: %s)", err, corpoDaResposta)
			}
			if resposta.Erro.Codigo != "invalid_password" {
				t.Errorf("code = %q, quer %q", resposta.Erro.Codigo, "invalid_password")
			}
			if len(resposta.Erro.Criterios) != 1 || resposta.Erro.Criterios[0] != caso.faltando[0] {
				t.Errorf("criteria = %v, quer %v", resposta.Erro.Criterios, caso.faltando)
			}
			if bytes.Contains(corpoDaResposta, []byte(caso.senha)) {
				t.Error("a recusa da política repetiu a senha enviada")
			}
		})
	}

	t.Run("senha válida", func(t *testing.T) {
		corpo, err := json.Marshal(pedidoDeSenha{Senha: senhaDeTeste})
		if err != nil {
			t.Fatalf("montar o corpo da senha válida: %v", err)
		}
		resp := enviarJSON(t, mux, caminhoDaPoliticaDeTeste, corpo, origemDaWeb)
		exigirStatus(t, resp, http.StatusNoContent)
		exigirSemCache(t, resp)
	})
}
