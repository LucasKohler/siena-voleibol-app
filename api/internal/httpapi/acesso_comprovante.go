package httpapi

import (
	"errors"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// Caminhos da leitura temporária do comprovante guardado: {id} é a cobrança
// e {envio} é o id do envio devolvido pelo upload. São GETs privados como as
// demais leituras do roteador — sessão e guarda de papel, sem Origin; a
// posse e o escopo são decididos a cada requisição no serviço.
const (
	caminhoDoAcessoAoComprovanteDoAtleta = "/api/atleta/cobrancas/{id}/comprovantes/{envio}"
	caminhoDoAcessoAoComprovanteDoAdmin  = "/api/admin/cobrancas/{id}/comprovantes/{envio}"
)

// acessarComprovanteDoAtleta emite a URL temporária do arquivo que a própria
// atleta enviou. A rota usa ExigirAtletaAtivo; o serviço revalida conta,
// status e versão da sessão e exige sender_id e vínculo com a cobrança do
// caminho a cada emissão. Outro autor e vínculo errado são o mesmo 404.
func acessarComprovanteDoAtleta(sessoes *autenticacao.Sessoes, servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		acesso, err := servico.AcessarComprovanteDoAtleta(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao, r.PathValue("id"), r.PathValue("envio"))
		if err != nil {
			falhaDoAcessoAoComprovante(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, acesso)
	})
}

// acessarComprovanteDoAdmin emite a URL temporária do arquivo para o admin.
// A rota usa ExigirAdmin; o serviço revalida conta, status, versão da sessão
// e o escopo financeiro da categoria da cobrança a cada emissão.
func acessarComprovanteDoAdmin(servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoAdminDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		acesso, err := servico.AcessarComprovanteDoAdmin(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao, r.PathValue("id"), r.PathValue("envio"))
		if err != nil {
			falhaDoAcessoAoComprovante(w, err)
			return
		}
		escreverJSON(w, http.StatusOK, acesso)
	})
}

// falhaDoAcessoAoComprovante traduz os erros do acesso para o formato único
// da API. Nenhum erro carrega url, expira_em ou assinatura: acesso negado
// não assina nada.
func falhaDoAcessoAoComprovante(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, financeiro.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, financeiro.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, financeiro.ErrComprovanteNaoEncontrado),
		errors.Is(err, financeiro.ErrObjetoNaoEncontrado):
		EscreverErro(w, http.StatusNotFound, "not_found", "comprovante não encontrado")
	case errors.Is(err, financeiro.ErrArmazenamentoIndisponivel):
		EscreverErro(w, http.StatusInternalServerError, "internal", "armazenamento do comprovante indisponível")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "acessar o comprovante")
	}
}
