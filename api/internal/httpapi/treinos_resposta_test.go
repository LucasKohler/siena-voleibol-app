package httpapi_test

// Testes da resposta do atleta (Change 4, tarefa 2.3) exercitados pelo
// roteador real, com sessão de teste e PostgreSQL descartável.
//
// Contrato usado aqui e esperado de 2.4:
//
//   - PUT /api/atleta/treinos/{id}/resposta recebe o mesmo objeto da resposta
//     {estado, revisao, motivo?, observacao?}, com estado em pending, going ou
//     absent. A rota é uma mutação: exige a origem do app, a sessão de atleta
//     ativo e a categoria vigente da ficha. O titular vem sempre da sessão;
//     não existe campo para responder por outra conta.
//   - A resposta bem-sucedida devolve a resposta atualizada (objeto direto ou
//     envelopado em {"resposta": ...}) e usa Cache-Control: no-store.
//   - A revisão implícita de quem não tem linha é 0. Toda gravação aceita
//     incrementa a revisão em 1. Desfazer uma confirmação grava pending sem
//     apagar a linha, para que um toast antigo nunca desfaça uma confirmação
//     posterior. Revisão desatualizada responde 409 conflict e não altera o
//     estado gravado.
//   - A janela aceita gravação somente antes de início − 3h, pelo relógio do
//     servidor. O Router existente não injeta relógio no serviço de treinos,
//     então aqui o prazo é exercitado com fixtures relativas a time.Now com
//     folga de 2 minutos; o instante exato (16:29:59 aceito, 16:30 recusado em
//     America/Sao_Paulo) é provado deterministicamente em
//     api/internal/treinos/resposta_test.go. Depois do prazo, a gravação é
//     recusada com 403 ou 409 (o contrato não fixa qual) e nenhuma linha de
//     resposta é criada ou alterada.
//   - absent exige motivo do catálogo estável trabalho, estudos, saude,
//     viagem, lesao, outro (o banco guarda work, studies, health, travel,
//     injury, other). A observação é opcional e limitada a 140 caracteres.
//     O PUT substitui a resposta inteira: omitir a observação em uma nova
//     ausência limpa a anterior, e voltar para going ou pending retira motivo
//     e observação.
//   - Uma edição administrativa do horário concorrente com a gravação precisa
//     ser serializada pelo lock da sessão: se o início passa para dentro do
//     prazo enquanto o PUT espera, a gravação é recusada e o estado anterior
//     permanece. Sem proteção, a resposta seria gravada para um treino já
//     fechado.
//
// Enquanto 2.4 não existe, a rota responde 404 e os testes falham no primeiro
// caso de contrato — é o vermelho funcional pedido pela tarefa.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// pedidoDeRespostaDoAtleta é o corpo civil de A14/A13. Motivo e observação são
// omitidos quando ausentes; o PUT interpreta o objeto como a resposta inteira.
type pedidoDeRespostaDoAtleta struct {
	Estado     string `json:"estado"`
	Revisao    int    `json:"revisao"`
	Motivo     string `json:"motivo,omitempty"`
	Observacao string `json:"observacao,omitempty"`
}

func caminhoDaRespostaDoAtleta(treinoID string) string {
	return caminhoDoTreinoDoAtleta(treinoID) + "/resposta"
}

func requisitarRespostaDoAtleta(
	t *testing.T,
	servidor http.Handler,
	treinoID string,
	pedido any,
	origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()
	return requisitarTreino(t, servidor, http.MethodPut, caminhoDaRespostaDoAtleta(treinoID),
		pedido, origem, cookie, nil)
}

// requisitarCorpoCruDaResposta envia bytes literais para os casos de JSON
// malformado e de campo fora do contrato.
func requisitarCorpoCruDaResposta(
	t *testing.T,
	servidor http.Handler,
	treinoID, corpo, origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPut, caminhoDaRespostaDoAtleta(treinoID), strings.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, cookie)
}

// resultadoDoPedidoDeResposta permite disparar PUTs em goroutines sem chamar
// t.Fatalf fora da goroutine do teste.
type resultadoDoPedidoDeResposta struct {
	Status int
	Corpo  []byte
}

func executarRespostaDoAtleta(
	servidor http.Handler,
	caminho string,
	corpo []byte,
	cookie *http.Cookie,
) resultadoDoPedidoDeResposta {
	req := httptest.NewRequest(http.MethodPut, caminho, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	req.AddCookie(cookie)

	rec := httptest.NewRecorder()
	servidor.ServeHTTP(rec, req)
	resp := rec.Result()
	defer resp.Body.Close()

	dados, _ := io.ReadAll(resp.Body)
	return resultadoDoPedidoDeResposta{Status: resp.StatusCode, Corpo: dados}
}

// decodificarRespostaDoAtleta aceita o objeto direto documentado e o envelope
// {"resposta":...} que a leitura do Next também admite. Os campos internos
// continuam sendo o contrato estrito.
func decodificarRespostaDoAtleta(t *testing.T, corpo []byte) respostaDoTitular {
	t.Helper()

	var direta respostaDoTitular
	if err := json.Unmarshal(corpo, &direta); err == nil && direta.Estado != "" {
		return direta
	}

	var envelopada struct {
		Resposta respostaDoTitular `json:"resposta"`
	}
	if err := json.Unmarshal(corpo, &envelopada); err == nil && envelopada.Resposta.Estado != "" {
		return envelopada.Resposta
	}

	t.Fatalf("resposta gravada fora do contrato: %s", corpo)
	return respostaDoTitular{}
}

// exigirRespostaDoAtletaGravada confere 2xx (200 ou 201), no-store e as
// invariantes do DTO devolvido pela gravação.
func exigirRespostaDoAtletaGravada(t *testing.T, resp *http.Response) (respostaDoTitular, []byte) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusOK, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	resposta := decodificarRespostaDoAtleta(t, corpo)

	switch resposta.Estado {
	case "pending", "going":
		if resposta.Motivo != nil || resposta.Observacao != nil {
			t.Errorf("resposta %q carregou justificativa: %s", resposta.Estado, corpo)
		}
	case "absent":
		if resposta.Motivo == nil {
			t.Errorf("resposta absent veio sem motivo: %s", corpo)
		}
	default:
		t.Fatalf("estado da resposta = %q, quer pending, going ou absent: %s", resposta.Estado, corpo)
	}
	if resposta.Revisao < 0 {
		t.Errorf("revisão da resposta = %d, quer inteiro não negativo: %s", resposta.Revisao, corpo)
	}
	return resposta, corpo
}

// exigirRecusaPorPrazoDoAtleta aceita os dois status que a interface já trata
// como gravação recusada: 403 (prazo) e 409 (conflito). O contrato não fixa um
// deles; em ambos o corpo precisa ser o erro da API e a resposta não é gravada.
func exigirRecusaPorPrazoDoAtleta(t *testing.T, resp *http.Response) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusForbidden, http.StatusConflict)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if strings.TrimSpace(erro.Erro.Codigo) == "" || strings.TrimSpace(erro.Erro.Mensagem) == "" {
		t.Errorf("recusa por prazo sem código ou mensagem: %s", corpo)
	}
}

// exigirRejeicaoOuConflitoDaResposta aceita validação (400/422) ou conflito de
// revisão (409) para um corpo semanticamente inválido, sempre no formato de
// erro da API e sem cache.
func exigirRejeicaoOuConflitoDaResposta(t *testing.T, resp *http.Response) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusConflict)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if strings.TrimSpace(erro.Erro.Codigo) == "" || strings.TrimSpace(erro.Erro.Mensagem) == "" {
		t.Errorf("rejeição sem código ou mensagem: %s", corpo)
	}
}

// respostaNoBancoDoTreino é a linha bruta de training_attendance, com os
// rótulos internos em inglês.
type respostaNoBancoDoTreino struct {
	Estado     string
	Motivo     sql.NullString
	Observacao sql.NullString
	Revisao    int
}

func respostaDoBancoTexto(valor string) sql.NullString {
	return sql.NullString{String: valor, Valid: valor != ""}
}

func lerRespostaNoBanco(
	t *testing.T,
	pool *pgxpool.Pool,
	treinoID, atletaID string,
) (respostaNoBancoDoTreino, bool) {
	t.Helper()

	var linha respostaNoBancoDoTreino
	err := pool.QueryRow(t.Context(), `
SELECT status, reason, note, revision
FROM training_attendance
WHERE training_id = $1::uuid
  AND athlete_id = $2::uuid`, treinoID, atletaID).Scan(
		&linha.Estado,
		&linha.Motivo,
		&linha.Observacao,
		&linha.Revisao,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return respostaNoBancoDoTreino{}, false
	}
	if err != nil {
		t.Fatalf("consultar a resposta gravada do atleta %q: %v", atletaID, err)
	}
	return linha, true
}

func exigirRespostaNoBanco(
	t *testing.T,
	pool *pgxpool.Pool,
	treinoID, atletaID,
	estado, motivo, observacao string,
	revisao int,
) {
	t.Helper()

	linha, existe := lerRespostaNoBanco(t, pool, treinoID, atletaID)
	if !existe {
		t.Fatalf("nenhuma resposta gravada para o atleta %q no treino %q; quer %q com revisão %d",
			atletaID, treinoID, estado, revisao)
	}
	if linha.Estado != estado || linha.Revisao != revisao {
		t.Errorf("resposta no banco = %q/%d, quer %q/%d",
			linha.Estado, linha.Revisao, estado, revisao)
	}
	if linha.Motivo != respostaDoBancoTexto(motivo) {
		t.Errorf("motivo no banco = %v, quer %v", linha.Motivo, respostaDoBancoTexto(motivo))
	}
	if linha.Observacao != respostaDoBancoTexto(observacao) {
		t.Errorf("observação no banco = %v, quer %v", linha.Observacao, respostaDoBancoTexto(observacao))
	}
}

func exigirSemRespostaNoBanco(t *testing.T, pool *pgxpool.Pool, treinoID, atletaID string) {
	t.Helper()

	if linha, existe := lerRespostaNoBanco(t, pool, treinoID, atletaID); existe {
		t.Fatalf("o atleta %q tem resposta inesperada no treino %q: %+v", atletaID, treinoID, linha)
	}
}

func contarRespostasDoTreino(t *testing.T, pool *pgxpool.Pool, treinoID string) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(),
		`SELECT count(*) FROM training_attendance WHERE training_id = $1::uuid`,
		treinoID).Scan(&total); err != nil {
		t.Fatalf("contar as respostas do treino %q: %v", treinoID, err)
	}
	return total
}

// detalheDoTitular exige o detalhe completo e garante os blocos que a resposta
// do atleta usa.
func detalheDoTitular(t *testing.T, resp *http.Response) detalheDoTreino {
	t.Helper()

	detalhe, corpo := exigirDetalheDeTreino(t, resp)
	if detalhe.Resposta == nil {
		t.Fatalf("detalhe sem resposta do titular: %s", corpo)
	}
	if detalhe.RespostaAberta == nil {
		t.Fatalf("detalhe sem resposta_aberta: %s", corpo)
	}
	if detalhe.Totais == nil {
		t.Fatalf("detalhe sem totais: %s", corpo)
	}
	return detalhe
}

// TestRespostaDoAtletaRotaProtegida é o vermelho funcional: antes de 2.4 a
// rota não existe e responde 404; depois, sem sessão, responde 401 no-store.
func TestRespostaDoAtletaRotaProtegida(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	resp := requisitarRespostaDoAtleta(t, a.servidor, uuidDoTreinoInexistente,
		pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0}, origemDaWeb, nil)
	exigirErroDeTreino(t, resp, http.StatusUnauthorized, "unauthorized")
}

// TestRespostaDoAtletaAutorizacaoETitularidade cobre a matriz de sessão,
// origem, categoria, identificador e o fato de a gravação atingir somente a
// linha do titular, sem expor justificativas para colegas.
func TestRespostaDoAtletaAutorizacaoETitularidade(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "resposta.auth.admin@siena.invalid", "admin", "active")
	coach := a.criarContaDoTreino(t, "resposta.auth.coach@siena.invalid", "coach", "active")
	atletaPendente := a.criarAtletaDoTreino(t, "resposta.auth.pendente@siena.invalid",
		"Atleta Pendente da Resposta", "fem_base", "pending_approval", posicaoPadraoDoAtleta)
	atletaA := a.criarAtletaDoTreino(t, "resposta.auth.a@siena.invalid",
		"Ana da Resposta", "fem_base", "active", "Levantadora")
	atletaB := a.criarAtletaDoTreino(t, "resposta.auth.b@siena.invalid",
		"Bia da Resposta", "fem_base", "active", "Oposta")
	atletaOutraCategoria := a.criarAtletaDoTreino(t, "resposta.auth.outra@siena.invalid",
		"Olga de Outra Categoria", "masc_comp", "active", posicaoPadraoDoAtleta)

	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Titulo:    "Treino da Resposta",
		Inicio:    quintaDoTreino(t, 2),
		Local:     "Quadra da Resposta",
	})

	cookieAdmin := a.abrirSessao(t, admin)
	cookieCoach := a.abrirSessao(t, coach)
	cookiePendente := a.abrirSessao(t, atletaPendente)
	cookieA := a.abrirSessao(t, atletaA)
	cookieB := a.abrirSessao(t, atletaB)
	cookieOutraCategoria := a.abrirSessao(t, atletaOutraCategoria)

	pedidoValido := pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0}

	t.Run("sessão e papel", func(t *testing.T) {
		casos := []struct {
			nome   string
			cookie *http.Cookie
			status int
			codigo string
		}{
			{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
			{"coach", cookieCoach, http.StatusForbidden, "forbidden"},
			{"admin", cookieAdmin, http.StatusForbidden, "forbidden"},
			{"atleta pendente", cookiePendente, http.StatusForbidden, "forbidden"},
		}
		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				resp := requisitarRespostaDoAtleta(t, a.servidor, treino, pedidoValido,
					origemDaWeb, caso.cookie)
				exigirErroDeTreino(t, resp, caso.status, caso.codigo)
			})
		}
	})

	t.Run("origem", func(t *testing.T) {
		for _, origem := range []string{"", "http://malicioso.invalid"} {
			resp := requisitarRespostaDoAtleta(t, a.servidor, treino, pedidoValido, origem, cookieA)
			exigirErroDeTreino(t, resp, http.StatusForbidden, "forbidden")
		}
	})

	t.Run("recorte da sessão", func(t *testing.T) {
		exigirErroDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, treino, pedidoValido,
			origemDaWeb, cookieOutraCategoria), http.StatusNotFound, "not_found")
		exigirErroDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, uuidDoTreinoInexistente,
			pedidoValido, origemDaWeb, cookieA), http.StatusNotFound, "not_found")
		exigirErroDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, "nao-e-um-uuid",
			pedidoValido, origemDaWeb, cookieA), http.StatusNotFound, "not_found")
	})

	t.Run("corpo fora do contrato", func(t *testing.T) {
		// O identificador do atleta nunca vem do corpo: um campo a mais é
		// recusado, não usado para responder por um colega.
		corpoComAtleta := map[string]any{
			"estado":    "going",
			"revisao":   0,
			"atleta_id": atletaB.ID,
		}
		exigirRejeicaoDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, treino,
			corpoComAtleta, origemDaWeb, cookieA))

		exigirRejeicaoDeTreino(t, requisitarCorpoCruDaResposta(t, a.servidor, treino,
			`{"estado":"going",`, origemDaWeb, cookieA))
		exigirRejeicaoDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, treino,
			pedidoDeRespostaDoAtleta{Estado: "talvez", Revisao: 0}, origemDaWeb, cookieA))
		// Revisão negativa está fora do DTO; dependendo da ordem das guardas a
		// API pode tratá-la como validação ou como revisão desatualizada.
		exigirRejeicaoOuConflitoDaResposta(t, requisitarRespostaDoAtleta(t, a.servidor, treino,
			pedidoDeRespostaDoAtleta{Estado: "going", Revisao: -1}, origemDaWeb, cookieA))
	})

	if total := contarRespostasDoTreino(t, a.pool, treino); total != 0 {
		t.Fatalf("as tentativas recusadas gravaram %d resposta(s)", total)
	}

	// Gravação válida de A: somente a linha de A nasce.
	respostaA, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoValido, origemDaWeb, cookieA))
	if respostaA.Estado != "going" || respostaA.Revisao != 1 {
		t.Fatalf("primeira gravação de A = %+v, quer going/1", respostaA)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atletaA.ID, "going", "", "", 1)
	exigirSemRespostaNoBanco(t, a.pool, treino, atletaB.ID)

	// B continua com a própria revisão 0 mesmo depois da gravação de A.
	respostaB, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoValido, origemDaWeb, cookieB))
	if respostaB.Revisao != 1 {
		t.Errorf("primeira gravação de B = %+v, quer revisão 1", respostaB)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atletaB.ID, "going", "", "", 1)

	// A muda para ausente com justificativa; B não enxerga o texto de A.
	respostaA, _ = exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{
			Estado:     "absent",
			Revisao:    1,
			Motivo:     justificativaDaAusenciaHTTP,
			Observacao: observacaoDaAusencia,
		}, origemDaWeb, cookieA))
	if respostaA.Revisao != 2 || respostaA.Motivo == nil ||
		*respostaA.Motivo != justificativaDaAusenciaHTTP ||
		respostaA.Observacao == nil || *respostaA.Observacao != observacaoDaAusencia {
		t.Fatalf("ausência de A = %+v, quer absent/2 com motivo e observação", respostaA)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atletaA.ID, "absent", justificativaDaAusenciaDB,
		observacaoDaAusencia, 2)
	exigirRespostaNoBanco(t, a.pool, treino, atletaB.ID, "going", "", "", 1)

	detalheB, corpoB := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAtleta(treino), cookieB))
	if detalheB.Resposta == nil || detalheB.Resposta.Estado != "going" || detalheB.Resposta.Revisao != 1 {
		t.Errorf("resposta de B = %+v, quer a própria going/1", detalheB.Resposta)
	}
	if detalheB.Totais == nil || *detalheB.Totais != (totaisDoTreino{Going: 1, Absent: 1, Pending: 0, Total: 2}) {
		t.Errorf("totais vistos por B = %+v, quer 1/1/0/2", detalheB.Totais)
	}
	for _, proibido := range []string{observacaoDaAusencia, justificativaDaAusenciaHTTP, "Ana da Resposta"} {
		if bytes.Contains(corpoB, []byte(proibido)) {
			t.Errorf("o detalhe de B expôs %q: %s", proibido, corpoB)
		}
	}

	// A visão administrativa é a única que mostra a justificativa de A.
	detalheAdmin, corpoAdmin := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(treino), cookieAdmin))
	if detalheAdmin.Totais == nil || *detalheAdmin.Totais != (totaisDoTreino{Going: 1, Absent: 1, Pending: 0, Total: 2}) {
		t.Errorf("totais do admin = %+v, quer 1/1/0/2", detalheAdmin.Totais)
	}
	for _, esperado := range []string{"Ana da Resposta", justificativaDaAusenciaHTTP, observacaoDaAusencia} {
		if !bytes.Contains(corpoAdmin, []byte(esperado)) {
			t.Errorf("a visão administrativa não trouxe %q: %s", esperado, corpoAdmin)
		}
	}
}

// TestRespostaDoAtletaTrocaDeEstadoEaRevisao percorre pending → going →
// absent → going → pending, a troca de justificativa e o desfazer de um toast
// antigo, que precisa falhar com 409 sem tocar na resposta corrente.
func TestRespostaDoAtletaTrocaDeEstadoEaRevisao(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "resposta.estado.a@siena.invalid",
		"Atleta do Estado", "fem_base", "active", "Levantadora")
	colega := a.criarAtletaDoTreino(t, "resposta.estado.b@siena.invalid",
		"Colega Sem Resposta", "fem_base", "active", "Central")

	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    quintaDoTreino(t, 2),
	})
	cookie := a.abrirSessao(t, atleta)

	inicial := detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookie))
	if inicial.Resposta.Estado != "pending" || inicial.Resposta.Revisao != 0 {
		t.Fatalf("resposta inicial = %+v, quer pending/0", inicial.Resposta)
	}
	if inicial.Resposta.Motivo != nil || inicial.Resposta.Observacao != nil {
		t.Errorf("resposta inicial carregou justificativa: %+v", inicial.Resposta)
	}
	if !*inicial.RespostaAberta {
		t.Errorf("resposta_aberta de um treino futuro = false, quer true")
	}
	if *inicial.Totais != (totaisDoTreino{Going: 0, Absent: 0, Pending: 2, Total: 2}) {
		t.Errorf("totais iniciais = %+v, quer 0/0/2/2", *inicial.Totais)
	}

	// 1) pending implícito (revisão 0) → going.
	confirmada, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0}, origemDaWeb, cookie))
	if confirmada.Estado != "going" || confirmada.Revisao != 1 {
		t.Fatalf("confirmação = %+v, quer going/1", confirmada)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "going", "", "", 1)
	exigirSemRespostaNoBanco(t, a.pool, treino, colega.ID)

	detalhe := detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookie))
	if detalhe.Resposta.Estado != "going" || detalhe.Resposta.Revisao != 1 {
		t.Errorf("detalhe após confirmar = %+v, quer going/1", detalhe.Resposta)
	}
	if *detalhe.Totais != (totaisDoTreino{Going: 1, Absent: 0, Pending: 1, Total: 2}) {
		t.Errorf("totais após confirmar = %+v, quer 1/0/1/2", *detalhe.Totais)
	}

	// 2) going → absent com motivo e observação.
	ausente, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{
			Estado:     "absent",
			Revisao:    1,
			Motivo:     "saude",
			Observacao: observacaoDaAusencia,
		}, origemDaWeb, cookie))
	if ausente.Estado != "absent" || ausente.Revisao != 2 ||
		ausente.Motivo == nil || *ausente.Motivo != "saude" {
		t.Fatalf("ausência = %+v, quer absent/2/saude", ausente)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "absent", "health", observacaoDaAusencia, 2)

	// 3) absent → absent trocando o motivo sem observação: o PUT substitui a
	// resposta inteira e limpa a observação anterior.
	ausente, _ = exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{
			Estado:  "absent",
			Revisao: 2,
			Motivo:  "trabalho",
		}, origemDaWeb, cookie))
	if ausente.Revisao != 3 || ausente.Motivo == nil || *ausente.Motivo != "trabalho" || ausente.Observacao != nil {
		t.Fatalf("troca de motivo = %+v, quer absent/3/trabalho sem observação", ausente)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "absent", "work", "", 3)

	// 4) absent → going retira a justificativa.
	confirmada, _ = exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 3}, origemDaWeb, cookie))
	if confirmada.Revisao != 4 || confirmada.Motivo != nil || confirmada.Observacao != nil {
		t.Fatalf("retorno para going = %+v, quer going/4 sem justificativa", confirmada)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "going", "", "", 4)

	// 5) going → pending pelo toast: a linha permanece e a revisão avança para
	// que um toast antigo não desfaça uma confirmação posterior.
	desfeita, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{Estado: "pending", Revisao: 4}, origemDaWeb, cookie))
	if desfeita.Estado != "pending" || desfeita.Revisao != 5 {
		t.Fatalf("desfazer = %+v, quer pending/5", desfeita)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "pending", "", "", 5)

	detalhe = detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookie))
	if detalhe.Resposta.Estado != "pending" || detalhe.Resposta.Revisao != 5 {
		t.Errorf("detalhe após desfazer = %+v, quer pending/5", detalhe.Resposta)
	}
	if *detalhe.Totais != (totaisDoTreino{Going: 0, Absent: 0, Pending: 2, Total: 2}) {
		t.Errorf("totais após desfazer = %+v, quer 0/0/2/2", *detalhe.Totais)
	}

	// 6) confirma de novo e outra aba grava uma ausência. O desfazer do toast
	// antigo leva a revisão da confirmação anterior e precisa ser recusado.
	confirmada, _ = exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 5}, origemDaWeb, cookie))
	if confirmada.Revisao != 6 {
		t.Fatalf("segunda confirmação = %+v, quer revisão 6", confirmada)
	}
	outraAba, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{
			Estado:  "absent",
			Revisao: 6,
			Motivo:  "viagem",
		}, origemDaWeb, cookie))
	if outraAba.Revisao != 7 || outraAba.Motivo == nil || *outraAba.Motivo != "viagem" {
		t.Fatalf("gravação da outra aba = %+v, quer absent/7/viagem", outraAba)
	}

	exigirErroDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, treino,
		pedidoDeRespostaDoAtleta{Estado: "pending", Revisao: 6}, origemDaWeb, cookie),
		http.StatusConflict, "")
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "absent", "travel", "", 7)

	detalhe = detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookie))
	if detalhe.Resposta.Estado != "absent" || detalhe.Resposta.Revisao != 7 ||
		detalhe.Resposta.Motivo == nil || *detalhe.Resposta.Motivo != "viagem" {
		t.Errorf("o conflito alterou a resposta corrente: %+v", detalhe.Resposta)
	}

	// 7) Depois do conflito o titular pode consultar e escolher de novo.
	recuperada, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 7}, origemDaWeb, cookie))
	if recuperada.Revisao != 8 || recuperada.Motivo != nil {
		t.Fatalf("recuperação após conflito = %+v, quer going/8 sem motivo", recuperada)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "going", "", "", 8)
}

// TestRespostaDoAtletaMotivosEObservacao fixa o catálogo HTTP de motivos, a
// obrigatoriedade em absent e o limite de 140 caracteres da observação.
func TestRespostaDoAtletaMotivosEObservacao(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "resposta.motivos@siena.invalid",
		"Atleta dos Motivos", "fem_base", "active", "Levantadora")
	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    quintaDoTreino(t, 2),
	})
	cookie := a.abrirSessao(t, atleta)

	confirmada, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0}, origemDaWeb, cookie))
	if confirmada.Revisao != 1 {
		t.Fatalf("confirmação inicial = %+v, quer revisão 1", confirmada)
	}

	casos := []struct {
		api   string
		banco string
	}{
		{"trabalho", "work"},
		{"estudos", "studies"},
		{"saude", "health"},
		{"viagem", "travel"},
		{"lesao", "injury"},
		{"outro", "other"},
	}

	revisao := 1
	for _, caso := range casos {
		resposta, corpo := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
			treino, pedidoDeRespostaDoAtleta{
				Estado:  "absent",
				Revisao: revisao,
				Motivo:  caso.api,
			}, origemDaWeb, cookie))
		revisao++
		if resposta.Revisao != revisao {
			t.Errorf("revisão após motivo %q = %d, quer %d: %s", caso.api, resposta.Revisao, revisao, corpo)
		}
		if resposta.Motivo == nil || *resposta.Motivo != caso.api {
			t.Errorf("motivo = %v, quer %q: %s", resposta.Motivo, caso.api, corpo)
		}
		if resposta.Observacao != nil {
			t.Errorf("motivo %q veio com observação não enviada: %s", caso.api, corpo)
		}
		exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "absent", caso.banco, "", revisao)
	}

	// Motivo fora do catálogo, motivo ausente e observação longa são recusados
	// sem mudar a revisão nem a justificativa corrente.
	exigirRejeicaoDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, treino,
		pedidoDeRespostaDoAtleta{Estado: "absent", Revisao: revisao, Motivo: "preguica"},
		origemDaWeb, cookie))
	exigirRejeicaoDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, treino,
		pedidoDeRespostaDoAtleta{Estado: "absent", Revisao: revisao}, origemDaWeb, cookie))
	exigirRejeicaoDeTreino(t, requisitarRespostaDoAtleta(t, a.servidor, treino,
		pedidoDeRespostaDoAtleta{
			Estado:     "absent",
			Revisao:    revisao,
			Motivo:     "trabalho",
			Observacao: strings.Repeat("a", 141),
		}, origemDaWeb, cookie))
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "absent", "other", "", revisao)

	// 140 caracteres são aceitos e devolvidos sem truncamento.
	observacaoMaxima := strings.Repeat("a", 140)
	resposta, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{
			Estado:     "absent",
			Revisao:    revisao,
			Motivo:     "trabalho",
			Observacao: observacaoMaxima,
		}, origemDaWeb, cookie))
	revisao++
	if resposta.Revisao != revisao {
		t.Errorf("revisão após observação máxima = %d, quer %d", resposta.Revisao, revisao)
	}
	if resposta.Observacao == nil || *resposta.Observacao != observacaoMaxima {
		t.Errorf("observação de 140 caracteres não voltou inteira: %v", resposta.Observacao)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "absent", "work", observacaoMaxima, revisao)
}

// TestRespostaDoAtletaRelogioDeSaoPauloEEdicaoDeHorario cria o treino pela
// escrita civil de B03 (19h30 em São Paulo), confere o prazo de 16h30 e move o
// início para dentro do prazo com um PATCH administrativo; a gravação do
// atleta precisa passar a ser recusada.
func TestRespostaDoAtletaRelogioDeSaoPauloEEdicaoDeHorario(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "resposta.prazo.admin@siena.invalid", "admin", "active")
	atleta := a.criarAtletaDoTreino(t, "resposta.prazo.atleta@siena.invalid",
		"Atleta do Prazo", "fem_base", "active", "Levantadora")
	cookieAdmin := a.abrirSessao(t, admin)
	cookieAtleta := a.abrirSessao(t, atleta)

	inicio := quintaDoTreino(t, 2)
	criacao := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     "Treino das 19h30",
		Data:       dataCivil(inicio),
		HoraInicio: horaCivil(inicio),
		Local:      "Ginásio do Prazo",
	}
	criados, corpoCriacao := exigirCriacaoDeTreinos(t, requisitarTreino(t, a.servidor,
		http.MethodPost, caminhoDosTreinosDoAdmin, criacao, origemDaWeb, cookieAdmin,
		map[string]string{"Idempotency-Key": "resposta-prazo"}))
	if len(criados) != 1 {
		t.Fatalf("criação devolveu %d treino(s), quer 1: %s", len(criados), corpoCriacao)
	}
	treino := criados[0].ID

	detalhe := detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookieAtleta))
	prazo := instanteRFC3339(t, "prazo_resposta", detalhe.PrazoResposta)
	if !prazo.Equal(inicio.Add(-3 * time.Hour)) {
		t.Errorf("prazo_resposta = %s, quer início − 3h (%s)",
			prazo.Format(time.RFC3339), inicio.Add(-3*time.Hour).Format(time.RFC3339))
	}
	// 19h30 − 3h = 16h30 no fuso do clube, independente do fuso da máquina.
	if civil := prazo.In(fusoDoClube); civil.Format("15:04") != "16:30" || civil.Format("2006-01-02") != dataCivil(inicio) {
		t.Errorf("prazo no fuso do clube = %s, quer 16:30 de %s", civil.Format(time.RFC3339), dataCivil(inicio))
	}
	if !*detalhe.RespostaAberta {
		t.Errorf("resposta_aberta antes do prazo = false, quer true")
	}

	// A gravação antes do prazo é aceita.
	confirmada, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0}, origemDaWeb, cookieAtleta))
	if confirmada.Revisao != 1 {
		t.Fatalf("confirmação antes do prazo = %+v, quer revisão 1", confirmada)
	}

	// B03 move o início para daqui a uma hora, já dentro do fechamento.
	alvo := time.Now().In(fusoDoClube).Add(time.Hour)
	novoInicio := time.Date(alvo.Year(), alvo.Month(), alvo.Day(), alvo.Hour(), alvo.Minute(), 0, 0, fusoDoClube)
	revisaoDoTreino := detalhe.Revisao
	edicao := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     detalhe.Titulo,
		Data:       dataCivil(novoInicio),
		HoraInicio: horaCivil(novoInicio),
		Local:      detalhe.Local,
		Revisao:    &revisaoDoTreino,
	}
	respEdicao := requisitarTreino(t, a.servidor, http.MethodPatch, caminhoDoTreinoDoAdmin(treino),
		edicao, origemDaWeb, cookieAdmin, nil)
	exigirStatus(t, respEdicao, http.StatusOK)
	exigirSemCache(t, respEdicao)

	detalhe = detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookieAtleta))
	novoInicioNaApi := instanteRFC3339(t, "inicio", detalhe.Inicio)
	if !novoInicioNaApi.Equal(novoInicio) {
		t.Errorf("inicio após a edição = %s, quer %s", novoInicioNaApi.Format(time.RFC3339), novoInicio.Format(time.RFC3339))
	}
	if detalhe.RespostaAberta == nil || *detalhe.RespostaAberta {
		t.Errorf("resposta_aberta após mover o início para 1h = false, quer true ausente/false")
	}
	if novoPrazo := instanteRFC3339(t, "prazo_resposta", detalhe.PrazoResposta); !novoPrazo.Equal(novoInicio.Add(-3 * time.Hour)) {
		t.Errorf("prazo após a edição = %s, quer início − 3h (%s)",
			novoPrazo.Format(time.RFC3339), novoInicio.Add(-3*time.Hour).Format(time.RFC3339))
	}

	// Nenhuma das mutações permitidas antes do fechamento pode gravar depois.
	for _, pedido := range []pedidoDeRespostaDoAtleta{
		{Estado: "absent", Revisao: 1, Motivo: "trabalho"},
		{Estado: "pending", Revisao: 1},
		{Estado: "going", Revisao: 1},
	} {
		exigirRecusaPorPrazoDoAtleta(t, requisitarRespostaDoAtleta(t, a.servidor, treino,
			pedido, origemDaWeb, cookieAtleta))
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "going", "", "", 1)

	detalhe = detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookieAtleta))
	if detalhe.Resposta.Estado != "going" || detalhe.Resposta.Revisao != 1 {
		t.Errorf("o fechamento alterou a resposta gravada: %+v", detalhe.Resposta)
	}
}

// TestRespostaDoAtletaPrazoDeTresHoras exercita o limiar com fixtures
// relativas ao relógio real: um treino cujo início está a mais de três horas
// de distância continua aberto; um cujo início está a menos de três horas já
// está fechado. O segundo exato do limiar está em
// api/internal/treinos/resposta_test.go.
func TestRespostaDoAtletaPrazoDeTresHoras(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "resposta.limiar@siena.invalid",
		"Atleta do Limiar", "fem_base", "active", "Levantadora")
	cookie := a.abrirSessao(t, atleta)

	// PostgreSQL guarda timestamptz com precisão de microssegundos; o
	// truncamento mantém a comparação do prazo independente dos nanossegundos
	// do relógio da máquina.
	aberto := time.Now().Add(3*time.Hour + 2*time.Minute).Truncate(time.Microsecond)
	fechado := time.Now().Add(3*time.Hour - 2*time.Minute).Truncate(time.Microsecond)

	treinoAberto := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    aberto,
		Local:     "Quadra Antes do Limiar",
	})
	treinoFechado := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    fechado,
		Local:     "Quadra Depois do Limiar",
	})

	detalheAberto := detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treinoAberto), cookie))
	if !*detalheAberto.RespostaAberta {
		t.Errorf("resposta_aberta com início em 3h02 = false, quer true")
	}
	if prazo := instanteRFC3339(t, "prazo_resposta", detalheAberto.PrazoResposta); !prazo.Equal(aberto.Add(-3 * time.Hour)) {
		t.Errorf("prazo do treino aberto = %s, quer início − 3h", prazo.Format(time.RFC3339))
	}

	resposta, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treinoAberto, pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0}, origemDaWeb, cookie))
	if resposta.Revisao != 1 {
		t.Errorf("gravação no treino aberto = %+v, quer revisão 1", resposta)
	}
	exigirRespostaNoBanco(t, a.pool, treinoAberto, atleta.ID, "going", "", "", 1)

	detalheFechado := detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treinoFechado), cookie))
	if *detalheFechado.RespostaAberta {
		t.Errorf("resposta_aberta com início em 2h58 = true, quer false")
	}
	if prazo := instanteRFC3339(t, "prazo_resposta", detalheFechado.PrazoResposta); !prazo.Equal(fechado.Add(-3 * time.Hour)) {
		t.Errorf("prazo do treino fechado = %s, quer início − 3h", prazo.Format(time.RFC3339))
	}
	if detalheFechado.Resposta.Estado != "pending" || detalheFechado.Resposta.Revisao != 0 {
		t.Errorf("resposta de um treino fechado sem gravação = %+v, quer pending/0", detalheFechado.Resposta)
	}

	exigirRecusaPorPrazoDoAtleta(t, requisitarRespostaDoAtleta(t, a.servidor, treinoFechado,
		pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0}, origemDaWeb, cookie))
	exigirSemRespostaNoBanco(t, a.pool, treinoFechado, atleta.ID)
}

// TestRespostaDoAtletaDuasAbasComAMesmaRevisao dispara gravações concorrentes
// com a mesma revisão esperada. Exatamente uma vence; as demais recebem 409 e
// não sobrescrevem a linha vencedora.
func TestRespostaDoAtletaDuasAbasComAMesmaRevisao(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "resposta.corrida@siena.invalid",
		"Atleta da Corrida", "fem_base", "active", "Levantadora")
	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    quintaDoTreino(t, 2),
	})
	cookie := a.abrirSessao(t, atleta)
	caminho := caminhoDaRespostaDoAtleta(treino)

	corpo, err := json.Marshal(pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0})
	if err != nil {
		t.Fatalf("montar o corpo das abas concorrentes: %v", err)
	}

	const abas = 6
	inicio := make(chan struct{})
	resultados := make(chan resultadoDoPedidoDeResposta, abas)
	var espera sync.WaitGroup

	for i := 0; i < abas; i++ {
		espera.Add(1)
		go func() {
			defer espera.Done()
			<-inicio
			resultados <- executarRespostaDoAtleta(a.servidor, caminho, corpo, cookie)
		}()
	}
	close(inicio)
	espera.Wait()
	close(resultados)

	sucessos := 0
	conflitos := 0
	for resultado := range resultados {
		switch resultado.Status {
		case http.StatusOK, http.StatusCreated:
			sucessos++
		case http.StatusConflict:
			conflitos++
		default:
			t.Errorf("status concorrente inesperado = %d (corpo: %s)", resultado.Status, resultado.Corpo)
		}
	}
	if sucessos != 1 || conflitos != abas-1 {
		t.Errorf("abas concorrentes = %d sucesso(s) e %d conflito(s), quer 1 e %d",
			sucessos, conflitos, abas-1)
	}

	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "going", "", "", 1)

	// A revisão vencedora continua utilizável para a próxima alteração.
	alterada, _ := exigirRespostaDoAtletaGravada(t, requisitarRespostaDoAtleta(t, a.servidor,
		treino, pedidoDeRespostaDoAtleta{Estado: "absent", Revisao: 1, Motivo: "estudos"},
		origemDaWeb, cookie))
	if alterada.Revisao != 2 || alterada.Motivo == nil || *alterada.Motivo != "estudos" {
		t.Errorf("alteração após a corrida = %+v, quer absent/2/estudos", alterada)
	}
	exigirRespostaNoBanco(t, a.pool, treino, atleta.ID, "absent", "studies", "", 2)
}

// TestRespostaDoAtletaNaoGravaDepoisDeEdicaoConcorrenteDeHorario segura a
// linha da sessão em uma transação do teste, dispara o PUT e, enquanto ele
// espera, move o início para dentro do prazo. A gravação só pode terminar
// recusada e sem linha de resposta; sem o lock da sessão, o PUT gravaria para
// um treino já fechado.
func TestRespostaDoAtletaNaoGravaDepoisDeEdicaoConcorrenteDeHorario(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "resposta.concorrente@siena.invalid",
		"Atleta da Edição Concorrente", "fem_base", "active", "Levantadora")
	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    time.Now().Add(5 * time.Hour),
		Local:     "Quadra da Edição Concorrente",
	})
	cookie := a.abrirSessao(t, atleta)

	ctx := t.Context()
	transacao, err := a.pool.Begin(ctx)
	if err != nil {
		t.Fatalf("abrir a transação que segura o horário: %v", err)
	}
	transacaoAberta := true
	defer func() {
		if transacaoAberta {
			_ = transacao.Rollback(ctx)
		}
	}()

	var trava string
	if err := transacao.QueryRow(ctx,
		`SELECT id::text FROM training_sessions WHERE id = $1::uuid FOR UPDATE`,
		treino).Scan(&trava); err != nil {
		t.Fatalf("travar a sessão de treino antes do PUT: %v", err)
	}

	corpo, err := json.Marshal(pedidoDeRespostaDoAtleta{
		Estado:  "absent",
		Revisao: 0,
		Motivo:  "trabalho",
	})
	if err != nil {
		t.Fatalf("montar o corpo do PUT concorrente: %v", err)
	}

	resultado := make(chan resultadoDoPedidoDeResposta, 1)
	go func() {
		resultado <- executarRespostaDoAtleta(a.servidor, caminhoDaRespostaDoAtleta(treino), corpo, cookie)
	}()

	// Confirma que o pedido chegou a esperar por um lock no banco. A checagem
	// é apenas informativa: se o PUT não bloquear, a verificação final ainda
	// falha porque a gravação teria sido aceita.
	esperou := false
	limiteDaEspera := time.Now().Add(2 * time.Second)
	for time.Now().Before(limiteDaEspera) {
		var bloqueado bool
		err := a.pool.QueryRow(ctx, `
SELECT EXISTS (
  SELECT 1
  FROM pg_locks l
  JOIN pg_stat_activity atividade ON atividade.pid = l.pid
  WHERE NOT l.granted
    AND atividade.datname = current_database()
)`).Scan(&bloqueado)
		if err != nil {
			t.Logf("consultar pg_locks durante o PUT concorrente: %v", err)
			break
		}
		if bloqueado {
			esperou = true
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !esperou {
		t.Log("o PUT da resposta não apareceu bloqueado na linha; a verificação final decide")
	}

	// A edição administrativa acontece enquanto o PUT está bloqueado.
	if _, err := transacao.Exec(ctx, `
UPDATE training_sessions
SET starts_at = now() + interval '30 minutes',
    revision = revision + 1,
    updated_at = now()
WHERE id = $1::uuid`, treino); err != nil {
		t.Errorf("mover o horário na transação concorrente: %v", err)
	}
	if err := transacao.Commit(ctx); err != nil {
		t.Errorf("confirmar a edição concorrente do horário: %v", err)
	}
	transacaoAberta = false

	var final resultadoDoPedidoDeResposta
	select {
	case final = <-resultado:
	case <-time.After(10 * time.Second):
		t.Fatal("o PUT da resposta não retornou após a edição concorrente do horário")
	}

	if final.Status != http.StatusForbidden && final.Status != http.StatusConflict {
		t.Errorf("status após a edição concorrente = %d, quer 403 ou 409 (corpo: %s)", final.Status, final.Corpo)
	}
	exigirSemRespostaNoBanco(t, a.pool, treino, atleta.ID)

	detalhe := detalheDoTitular(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookie))
	if detalhe.RespostaAberta == nil || *detalhe.RespostaAberta {
		t.Errorf("resposta_aberta após a edição concorrente = %v, quer false", detalhe.RespostaAberta)
	}
	if detalhe.Resposta.Estado != "pending" || detalhe.Resposta.Revisao != 0 {
		t.Errorf("resposta após a recusa concorrente = %+v, quer pending/0", detalhe.Resposta)
	}
}
