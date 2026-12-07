package httpapi

import (
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

// caminhoDoInicioGoogle é a rota de mutação do formulário de A02. O retorno é
// público (GET) e fica em autenticacao.CaminhoGoogleRetorno.
const caminhoDoInicioGoogle = "/api/auth/google/start"

// iniciarGoogle cria o vínculo state/nonce/PKCE na sessão e redireciona o
// navegador para o provedor. Sem configuração de Google, responde
// indisponível sem iniciar fluxo.
func iniciarGoogle(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		destino, err := sessoes.IniciarGoogle(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusServiceUnavailable, "google_unavailable", "entrada com Google indisponível")
			return
		}
		http.Redirect(w, r, destino, http.StatusSeeOther)
	})
}

// retornarGoogle consome o retorno do provedor e encaminha para o destino
// decidido pela identidade: Home para a conta vinculada, A04 para o primeiro
// acesso válido e o login com erro para falha ou conflito.
func retornarGoogle(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		resultado, err := sessoes.ConcluirGoogle(
			r.Context(),
			r.URL.Query().Get("code"),
			r.URL.Query().Get("state"),
		)
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "concluir a entrada com Google")
			return
		}
		http.Redirect(w, r, resultado.Destino, http.StatusSeeOther)
	})
}
