package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

// Caminhos da recuperação assistida de A20 (D4). A emissão é administrativa e
// reutiliza o ExigirAdmin de 3.2; o consumo é anônimo, exige a origem do app e
// recebe o segredo somente no corpo do POST, nunca em caminho ou query.
const (
	caminhoDaEmissaoDaRecuperacao = "/api/admin/cadastros/{user_id}/recuperacao"
	caminhoDoConsumoDaRecuperacao = "/api/auth/recuperacao"
	caminhoDaBuscaDeConta         = "/api/admin/contas/buscar"
)

// pedidoDeRecuperacao é o corpo de A20: o segredo lido do fragmento e a nova
// senha. Nenhum dos dois aparece em caminho, query ou cabeçalho.
type pedidoDeRecuperacao struct {
	Token string `json:"token"`
	Senha string `json:"password"`
}

// pedidoDeBuscaDeConta é o corpo da busca administrativa por e-mail ou
// telefone normalizado.
type pedidoDeBuscaDeConta struct {
	Identificador string `json:"identifier"`
}

// emitirAcessoDaRecuperacao pede ao módulo de autenticação o link manual de
// A20 para a conta do caminho. A identidade e a versão do admin vêm do estado
// que o ExigirAdmin acabou de validar; o serviço revalida as duas dentro da
// transação. Uma emissão nova revoga a anterior.
func emitirAcessoDaRecuperacao(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoAdminDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if estado.Papel != "admin" || estado.Status != "active" {
			EscreverErro(w, http.StatusForbidden, "forbidden", "acesso restrito à administração")
			return
		}

		usuarioID := strings.TrimSpace(r.PathValue("user_id"))
		acesso, err := sessoes.EmitirAcessoDeRecuperacao(r.Context(), estado.UsuarioID, estado.VersaoDaSessao, usuarioID)
		switch {
		case errors.Is(err, autenticacao.ErrAdminDaRecuperacaoRevogado):
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		case errors.Is(err, autenticacao.ErrAdminDaRecuperacaoSemPermissao):
			EscreverErro(w, http.StatusForbidden, "forbidden", "acesso restrito à administração")
			return
		case errors.Is(err, autenticacao.ErrContaDeRecuperacaoNaoEncontrada):
			EscreverErro(w, http.StatusNotFound, "not_found", "cadastro não encontrado")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "emitir o acesso de recuperação")
			return
		}
		escreverJSON(w, http.StatusCreated, acesso)
	})
}

// concluirRecuperacao consome o acesso e grava a nova senha. Senha fora da
// política responde 422 sem consumir o acesso; acesso desconhecido, vencido,
// usado ou substituído responde 410 sem alterar credenciais. O sucesso não
// emite cookie: o titular volta a A02 para entrar.
func concluirRecuperacao(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)

		var pedido pedidoDeRecuperacao
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		err := sessoes.RedefinirSenhaComAcesso(r.Context(), pedido.Token, pedido.Senha)
		switch {
		case errors.Is(err, autenticacao.ErrSenhaDeRecuperacaoInvalida):
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_password", "a nova senha não atende à política")
			return
		case errors.Is(err, autenticacao.ErrRecuperacaoInvalida):
			EscreverErro(w, http.StatusGone, "recovery_invalid", "link vencido, já usado ou substituído; procure a administração do clube")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "redefinir a senha")
			return
		}
		escreverJSON(w, http.StatusOK, struct {
			Status string `json:"status"`
		}{Status: "ok"})
	})
}

// buscarContaParaRecuperacao localiza a conta de atleta pelo e-mail ou
// telefone já cadastrado, inclusive uma conta ativa, para o atendimento de B02
// verificar a identidade do titular antes de emitir o acesso.
func buscarContaParaRecuperacao(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)

		var pedido pedidoDeBuscaDeConta
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		conta, err := sessoes.LocalizarContaParaRecuperacao(r.Context(), pedido.Identificador)
		switch {
		case errors.Is(err, autenticacao.ErrIdentificadorDeRecuperacaoInvalido):
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_identifier", "informe um e-mail ou telefone válido")
			return
		case errors.Is(err, autenticacao.ErrContaDeRecuperacaoNaoEncontrada):
			EscreverErro(w, http.StatusNotFound, "not_found", "conta não encontrada")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a conta")
			return
		}
		escreverJSON(w, http.StatusOK, conta)
	})
}
