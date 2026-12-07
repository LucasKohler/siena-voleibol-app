package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

const caminhoDoLogin = "/api/auth/login"

// pedidoDeLogin é o corpo de A02: um único identificador (e-mail ou telefone)
// e a senha, sem repetir o hash nem qualquer dado da conta.
type pedidoDeLogin struct {
	Identificador string `json:"identifier"`
	Senha         string `json:"password"`
}

// entrarPorSenha autentica a conta local e, só depois de as credenciais
// conferirem, promove a sessão pela mesma operação do cadastro. A resposta de
// sucesso é o estado que o Next usa em GET /api/auth/session; a falha é a mesma
// para identificador desconhecido e senha incorreta, sem cookie.
func entrarPorSenha(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)

		var pedido pedidoDeLogin
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		estado, autenticado, err := sessoes.Entrar(r.Context(), pedido.Identificador, pedido.Senha)
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "entrar")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "invalid_credentials", "e-mail, telefone ou senha incorretos")
			return
		}

		escreverJSON(w, http.StatusOK, estado)
	})
}
