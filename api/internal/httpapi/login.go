package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"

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
// para identificador desconhecido e senha incorreta, sem cookie. Durante a
// pausa do limite de D3, responde 429 com Retry-After inteiro em segundos.
func entrarPorSenha(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)

		var pedido pedidoDeLogin
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		resultado, err := sessoes.Entrar(r.Context(), pedido.Identificador, pedido.Senha)
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "entrar")
			return
		}
		if resultado.Espera > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(autenticacao.SegundosDeEspera(resultado.Espera)))
			EscreverErro(w, http.StatusTooManyRequests, "too_many_attempts", "muitas tentativas. Aguarde para tentar novamente")
			return
		}
		// Credenciais válidas de uma conta recusada não emitem sessão: a
		// resposta é distinta da falha genérica para o app orientar o titular a
		// procurar a administração do clube.
		if resultado.Recusada {
			EscreverErro(w, http.StatusForbidden, "account_rejected", "Sua conta foi recusada. Procure a administração do clube.")
			return
		}
		if !resultado.Autenticado {
			EscreverErro(w, http.StatusUnauthorized, "invalid_credentials", "e-mail, telefone ou senha incorretos")
			return
		}

		escreverJSON(w, http.StatusOK, resultado.Estado)
	})
}
