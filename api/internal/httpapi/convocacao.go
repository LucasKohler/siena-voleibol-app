package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

// caminhoDaAgendaDoAtleta é a projeção da agenda da categoria da sessão,
// exposta ao Next sem nenhum dado de participação.
const caminhoDaAgendaDoAtleta = "/api/atleta/agenda"

// candidatosRespostaHTTP é o corpo de GET .../candidatos: categoria, estado
// e revisão da etapa no nível superior, mais os seis grupos de B05.
type candidatosRespostaHTTP struct {
	Categoria string                    `json:"categoria"`
	Estado    string                    `json:"estado"`
	Revisao   int                       `json:"revisao"`
	Grupos    []ligas.GrupoDeCandidatos `json:"grupos"`
}

// listarCandidatosDaEtapa devolve a montagem de B05 da etapa do caminho.
// A rota é reservada ao admin ativo pela guarda da sessão; a revalidação
// transacional da conta acontece no serviço.
func listarCandidatosDaEtapa(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		montagem, err := servico.Candidatos(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		grupos := montagem.Grupos
		if grupos == nil {
			grupos = make([]ligas.GrupoDeCandidatos, 0)
		}
		escreverJSON(w, http.StatusOK, candidatosRespostaHTTP{
			Categoria: montagem.Etapa.Categoria,
			Estado:    montagem.Etapa.Estado,
			Revisao:   montagem.Etapa.Revisao,
			Grupos:    grupos,
		})
	})
}

// selecionadoDePublicacaoHTTP é um item do corpo fechado da publicação.
type selecionadoDePublicacaoHTTP struct {
	AtletaID string `json:"atleta_id"`
	Grupo    string `json:"grupo"`
}

// pedidoDePublicacaoHTTP é o corpo de POST .../publicacao. A revisão
// vigente da etapa é obrigatória e viaja como ponteiro para distinguir
// ausência de zero.
type pedidoDePublicacaoHTTP struct {
	Revisao    *int                          `json:"revisao"`
	Convocados []selecionadoDePublicacaoHTTP `json:"convocados"`
}

// publicarEtapa grava a lista oficial da etapa do caminho e devolve a
// etapa publicada com os convocados. A rota exige a origem do app e o
// admin ativo, revalidados na transação do serviço; a recusa de seleção
// não grava nada.
func publicarEtapa(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		pedido, ok := lerPedidoDePublicacao(w, r)
		if !ok {
			return
		}

		selecionados := make([]ligas.Selecionado, 0, len(pedido.Convocados))
		for _, selecionado := range pedido.Convocados {
			selecionados = append(selecionados, ligas.Selecionado{
				AtletaID: selecionado.AtletaID,
				Grupo:    selecionado.Grupo,
			})
		}

		lista, err := servico.Publicar(r.Context(), usuarioID, versaoDaSessao,
			r.PathValue("id"), ligas.PedidoDePublicacao{
				Revisao:    *pedido.Revisao,
				Convocados: selecionados,
			})
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		if lista.Convocados == nil {
			lista.Convocados = make([]ligas.Convocado, 0)
		}
		escreverJSON(w, http.StatusOK, lista)
	})
}

// lerPedidoDePublicacao decodifica o corpo fechado da publicação. Campo
// fora do contrato, corpo malformado, tipo errado, excesso de tamanho ou
// revisão/convocados ausentes respondem 400 antes de qualquer acesso ao
// banco.
func lerPedidoDePublicacao(w http.ResponseWriter, r *http.Request) (pedidoDePublicacaoHTTP, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	decodificador := json.NewDecoder(r.Body)
	decodificador.DisallowUnknownFields()

	var pedido pedidoDePublicacaoHTTP
	if err := decodificador.Decode(&pedido); err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDePublicacaoHTTP{}, false
	}
	if err := decodificador.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
		return pedidoDePublicacaoHTTP{}, false
	}
	if pedido.Revisao == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "revisão obrigatória")
		return pedidoDePublicacaoHTTP{}, false
	}
	if pedido.Convocados == nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "convocados obrigatórios")
		return pedidoDePublicacaoHTTP{}, false
	}
	return pedido, true
}

// consultarListaDaEtapa devolve a lista publicada de A16 da etapa do
// caminho, com o grupo congelado e o indicador pessoal do titular. A
// categoria sai da ficha da sessão, nunca do pedido.
func consultarListaDaEtapa(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		lista, err := servico.ListaDoAtleta(r.Context(), usuarioID, versaoDaSessao, r.PathValue("id"))
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		if lista.Convocados == nil {
			lista.Convocados = make([]ligas.Convocado, 0)
		}
		escreverJSON(w, http.StatusOK, lista)
	})
}

// agendaRespostaHTTP é o envelope {"etapas":[...]} da projeção da agenda.
type agendaRespostaHTTP struct {
	Etapas []ligas.EtapaDaAgenda `json:"etapas"`
}

// listarAgendaDoAtleta projeta as etapas não canceladas da categoria da
// sessão com início em [inicio, fim). Os dois instantes são obrigatórios
// em RFC3339; intervalo ausente, malformado, vazio ou invertido responde
// 400.
func listarAgendaDoAtleta(sessoes *autenticacao.Sessoes, servico *ligas.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		usuarioID, versaoDaSessao, autenticado := sessoes.IdentidadeDaSessao(r.Context())
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		inicioTexto := strings.TrimSpace(r.URL.Query().Get("inicio"))
		fimTexto := strings.TrimSpace(r.URL.Query().Get("fim"))
		if inicioTexto == "" || fimTexto == "" {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "intervalo é obrigatório")
			return
		}
		inicio, err := time.Parse(time.RFC3339Nano, inicioTexto)
		if err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "início inválido")
			return
		}
		fim, err := time.Parse(time.RFC3339Nano, fimTexto)
		if err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "fim inválido")
			return
		}

		etapas, err := servico.AgendaDoAtleta(r.Context(), usuarioID, versaoDaSessao, inicio.UTC(), fim.UTC())
		if err != nil {
			falhaDeEtapa(w, err)
			return
		}
		if etapas == nil {
			etapas = make([]ligas.EtapaDaAgenda, 0)
		}
		escreverJSON(w, http.StatusOK, agendaRespostaHTTP{Etapas: etapas})
	})
}
