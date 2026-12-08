package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
)

// Caminhos das decisões de B02. O identificador da solicitação vem do caminho
// e a decisão confere a revisão exibida ao admin dentro da transação.
const (
	caminhoDaAprovacaoDoCadastro       = "/api/admin/cadastros/{user_id}/aprovar"
	caminhoDaReclassificacaoDoCadastro = "/api/admin/cadastros/{user_id}/categoria"
	caminhoDaRecusaDoCadastro          = "/api/admin/cadastros/{user_id}/recusar"
	caminhoDaLiberacaoDoCadastro       = "/api/admin/cadastros/{user_id}/liberar"
)

// pedidoDeDecisao é o corpo comum das decisões. A aprovação usa só a revisão;
// a reclassificação e a liberação acrescentam a categoria escolhida no
// catálogo e a recusa acrescenta o motivo opcional.
type pedidoDeDecisao struct {
	CategoriaID string `json:"category_id"`
	Revisao     int    `json:"revision"`
	Motivo      string `json:"reason"`
}

// aprovarCadastro aplica a transição pending_approval -> active mantendo a
// categoria vigente da ficha revisada. A decisão é condicionada ao status e à
// revisão lidos pelo admin: revisão divergente responde 409 revision_conflict,
// cadastro fora da fila responde 409 review_closed e nenhuma das duas
// sobrescreve a decisão existente.
func aprovarCadastro(servico *cadastro.Servico) http.Handler {
	return decidirCadastro(func(ctx context.Context, adminID string, adminVersao int, usuarioID string, pedido pedidoDeDecisao) (cadastro.DecisaoDoCadastro, error) {
		return servico.Aprovar(ctx, adminID, adminVersao, usuarioID, pedido.Revisao)
	})
}

// reclassificarCadastro troca a categoria da ficha e mantém a conta pendente.
// A categoria precisa existir no catálogo e a revisão exibida ao admin precisa
// ser a atual; as duas verificações acontecem antes de qualquer gravação.
func reclassificarCadastro(servico *cadastro.Servico) http.Handler {
	return decidirCadastro(func(ctx context.Context, adminID string, adminVersao int, usuarioID string, pedido pedidoDeDecisao) (cadastro.DecisaoDoCadastro, error) {
		return servico.Reclassificar(ctx, adminID, adminVersao, usuarioID, pedido.CategoriaID, pedido.Revisao)
	})
}

// recusarCadastro move a pendência para rejected com o motivo opcional. A
// decisão preserva a ficha e a senha, revoga as sessões anteriores na mesma
// transação e mantém a conta bloqueada até uma liberação explícita.
func recusarCadastro(servico *cadastro.Servico) http.Handler {
	return decidirCadastro(func(ctx context.Context, adminID string, adminVersao int, usuarioID string, pedido pedidoDeDecisao) (cadastro.DecisaoDoCadastro, error) {
		return servico.Recusar(ctx, adminID, adminVersao, usuarioID, pedido.Revisao, pedido.Motivo)
	})
}

// liberarCadastro aprova uma conta recusada na categoria confirmada pelo
// admin. A conta passa a ativa, a ficha ganha a categoria revisada e o titular
// entra em uma sessão nova.
func liberarCadastro(servico *cadastro.Servico) http.Handler {
	return decidirCadastro(func(ctx context.Context, adminID string, adminVersao int, usuarioID string, pedido pedidoDeDecisao) (cadastro.DecisaoDoCadastro, error) {
		return servico.Liberar(ctx, adminID, adminVersao, usuarioID, pedido.CategoriaID, pedido.Revisao)
	})
}

// decidirCadastro concentra a leitura do corpo, a identidade validada pelo
// ExigirAdmin e a tradução dos erros de domínio em respostas da API. O estado
// vem do contexto da autorização, sem repetir a consulta ao banco; a versão da
// sessão acompanha o pedido para ser revalidada dentro da transação do serviço.
func decidirCadastro(
	aplicar func(context.Context, string, int, string, pedidoDeDecisao) (cadastro.DecisaoDoCadastro, error),
) http.Handler {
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

		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
		var pedido pedidoDeDecisao
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}
		if pedido.Revisao <= 0 {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "revisão inválida")
			return
		}

		decisao, err := aplicar(r.Context(), estado.UsuarioID, estado.VersaoDaSessao, usuarioID, pedido)
		switch {
		case errors.Is(err, cadastro.ErrSessaoDoAdminRevogada):
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		case errors.Is(err, cadastro.ErrAdminSemPermissao):
			EscreverErro(w, http.StatusForbidden, "forbidden", "acesso restrito à administração")
			return
		case errors.Is(err, cadastro.ErrCadastroNaoEncontrado):
			EscreverErro(w, http.StatusNotFound, "not_found", "cadastro não encontrado")
			return
		case errors.Is(err, cadastro.ErrAnaliseEncerrada):
			EscreverErro(w, http.StatusConflict, "review_closed", "a análise do cadastro já foi encerrada")
			return
		case errors.Is(err, cadastro.ErrRevisaoDesatualizada):
			EscreverErro(w, http.StatusConflict, "revision_conflict", "a ficha do cadastro mudou desde a abertura")
			return
		case errors.Is(err, cadastro.ErrCategoriaInvalida):
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
			return
		case errors.Is(err, cadastro.ErrDadosInvalidos):
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "revisão inválida")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "aplicar a decisão do cadastro")
			return
		}
		escreverJSON(w, http.StatusOK, decisao)
	})
}
