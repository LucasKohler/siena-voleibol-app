package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/perfil"
)

// caminhoDoMeuPerfil é a ficha do próprio atleta em A22. A leitura é privada e
// a edição exige a origem do app, como as demais mutações.
const caminhoDoMeuPerfil = "/api/atleta/meu-perfil"

// pedidoDeMeuPerfil é a lista fechada de A22. Os ponteiros dos opcionais
// distinguem null (limpar) de um valor presente; as preferências são
// obrigatórias para o formulário completo não desligar uma opção por omissão.
type pedidoDeMeuPerfil struct {
	Revisao           int     `json:"revision"`
	Nome              string  `json:"name"`
	Nascimento        string  `json:"birth_date"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
	NumeroDaCamisa    *int    `json:"jersey_number"`
	Contato           *string `json:"contact_phone"`
	LembretesDeTreino *bool   `json:"push_training_reminders"`
	LigaECobranca     *bool   `json:"push_league_and_billing"`
}

// detalheDoErroDeCampo é o detalhe de erro dos 422 de A22: mantém o código e a
// mensagem existentes e acrescenta o nome JSON estável do campo rejeitado.
type detalheDoErroDeCampo struct {
	Codigo   string `json:"code"`
	Mensagem string `json:"message"`
	Campo    string `json:"field"`
}

type respostaDeErroDeCampo struct {
	Erro detalheDoErroDeCampo `json:"error"`
}

// escreverErroDeCampo responde o 422 de validação de A22 com o campo que o
// formulário deve destacar, sem alterar o status, error.code ou error.message.
func escreverErroDeCampo(w http.ResponseWriter, campo string) {
	escreverJSON(w, http.StatusUnprocessableEntity, respostaDeErroDeCampo{
		Erro: detalheDoErroDeCampo{
			Codigo:   "invalid_data",
			Mensagem: "dados do perfil inválidos",
			Campo:    campo,
		},
	})
}

// consultarMeuPerfil devolve os dados do titular, a categoria de leitura, as
// preferências e a revisão. O recorte vem sempre da sessão, nunca de um ID
// enviado na URL. Sem ficha para uma conta ativa, falha fechado com 500.
func consultarMeuPerfil(sessoes *autenticacao.Sessoes, consulta *perfil.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		atual, err := consulta.LerMeuPerfil(r.Context(), usuarioID, versaoDaSessao)
		if falhaDoMeuPerfil(w, err) {
			return
		}
		escreverJSON(w, http.StatusOK, atual)
	})
}

// editarMeuPerfil grava a lista fechada de A22 em uma transação com a conta
// ativa, a versão de sessão e a revisão atual como precondições. A resposta é
// a mesma leitura da ficha já com a revisão incrementada.
func editarMeuPerfil(sessoes *autenticacao.Sessoes, consulta *perfil.Consulta) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerPedidoDeMeuPerfil(w, r)
		if !ok {
			return
		}

		atualizado, err := consulta.EditarMeuPerfil(r.Context(), usuarioID, versaoDaSessao, perfil.Edicao{
			Revisao:           pedido.Revisao,
			Nome:              pedido.Nome,
			Nascimento:        pedido.Nascimento,
			PosicaoPrincipal:  pedido.PosicaoPrincipal,
			PosicaoSecundaria: pedido.PosicaoSecundaria,
			NumeroDaCamisa:    pedido.NumeroDaCamisa,
			Contato:           pedido.Contato,
			LembretesDeTreino: *pedido.LembretesDeTreino,
			LigaECobranca:     *pedido.LigaECobranca,
		})
		if falhaDoMeuPerfil(w, err) {
			return
		}
		escreverJSON(w, http.StatusOK, atualizado)
	})
}

// lerPedidoDeMeuPerfil decodifica a lista fechada. Campo fora do contrato,
// corpo malformado, tipo errado ou excesso de tamanho respondem 400; campo
// obrigatório ausente ou revisão inválida respondem 422 com error.field. Nada
// é lido do banco antes de o corpo estar totalmente validado.
func lerPedidoDeMeuPerfil(w http.ResponseWriter, r *http.Request) (pedidoDeMeuPerfil, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido pedidoDeMeuPerfil
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDeMeuPerfil{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDeMeuPerfil{}, false
	}

	campoAusente := ""
	switch {
	case pedido.Revisao <= 0:
		campoAusente = perfil.CampoRevisao
	case strings.TrimSpace(pedido.Nome) == "":
		campoAusente = perfil.CampoNome
	case strings.TrimSpace(pedido.Nascimento) == "":
		campoAusente = perfil.CampoNascimento
	case strings.TrimSpace(pedido.PosicaoPrincipal) == "":
		campoAusente = perfil.CampoPosicaoPrincipal
	case pedido.LembretesDeTreino == nil:
		campoAusente = perfil.CampoPushTreino
	case pedido.LigaECobranca == nil:
		campoAusente = perfil.CampoPushLigaECobranca
	}
	if campoAusente != "" {
		escreverErroDeCampo(w, campoAusente)
		return pedidoDeMeuPerfil{}, false
	}

	return pedido, true
}

// falhaDoMeuPerfil traduz os erros da leitura e da edição. A revogação responde
// 401, o papel sem permissão 403, a revisão desatualizada 409, os dados
// inválidos 422 com o campo rejeitado e a ficha ausente ou a falha de
// persistência 500 sem dados.
func falhaDoMeuPerfil(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, perfil.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, perfil.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação reservada a atleta ativo")
	case errors.Is(err, perfil.ErrRevisaoConflito):
		EscreverErro(w, http.StatusConflict, "revision_conflict", "o perfil mudou desde a abertura")
	case errors.Is(err, perfil.ErrDadosInvalidos):
		var erroDeCampo *perfil.ErroDeCampo
		campo := ""
		if errors.As(err, &erroDeCampo) {
			campo = erroDeCampo.Campo
		}
		escreverErroDeCampo(w, campo)
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o perfil")
	}
	return true
}
