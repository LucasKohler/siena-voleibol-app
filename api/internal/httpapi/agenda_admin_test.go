package httpapi_test

// Testes do contrato HTTP da gestão de eventos da Agenda (change agenda,
// tarefa 2.1; Requirement "Publicação de eventos em B08", "Recorrência
// semanal de eventos" e "Edição e cancelamento por ocorrência" da spec
// agenda, e "Avisos de edição e cancelamento de eventos do clube" da spec
// central-notificacoes), exercitados pelo roteador real com sessão e
// PostgreSQL descartável, nos moldes de treinos*_test.go e etapas_test.go
// deste pacote. Avisos no recorte da caixa são cobertos também em
// api/internal/notificacoes/agenda_test.go.
//
// CONTRATO CONGELADO PARA A TAREFA 2.2:
//
// Rotas (todas privadas, Cache-Control: no-store, erro no envelope único
// {"error":{"code","message"}}):
//
//   - GET    /api/admin/agenda/eventos?category_id=<slug|all>
//   - POST   /api/admin/agenda/eventos                  (admin ativo, origem)
//   - GET    /api/admin/agenda/eventos/{id}             (admin ativo)
//   - PATCH  /api/admin/agenda/eventos/{id}             (admin ativo, origem)
//   - POST   /api/admin/agenda/eventos/{id}/cancelamento (admin ativo, origem)
//
// Sem sessão válida, 401 "unauthorized"; papel/status errado ou origem
// ausente/alheia em mutação, 403 "forbidden". ID inexistente ou malformado e
// detalhe/mutação fora do banco respondem 404 "not_found".
//
// Objeto do evento (detalhe, PATCH e cancelamento devolvem o objeto direto;
// listagem e POST devolvem {"eventos":[...]}):
//
//	{"id":"<uuid>","category_id":"fem_base"|"all","tipo":"friendly",
//	 "titulo":"Amistoso","inicio":"2027-01-15T22:30:00Z",
//	 "local":"Ginásio Siena","descricao":"...|null","revisao":1,
//	 "cancelado_em":null|"2027-01-10T12:00:00Z"}
//
// category_id "all" na resposta é a audiência geral (NULL em club_events).
//
// Escrita de POST (corpo fechado, sem campos extras): category_id (slug do
// catálogo ou "all" explícito — ausente, vazio, desconhecido ou em caixa
// alta responde 400), tipo (game|friendly|tryout|social), titulo, data e
// hora civis em America/Sao_Paulo ("AAAA-MM-DD" e "HH:MM"), local, descricao
// opcional e repetir_ate opcional ("AAAA-MM-DD"). A chave de idempotência
// vai no cabeçalho Idempotency-Key (obrigatória). POST válido novo responde
// 201; reenvio da mesma chave+conteúdo responde 200 ou 201 com os mesmos
// IDs, e a mesma chave com conteúdo diferente responde 409, sem gravar.
//
// Recorrência: repetir_ate presente gera ocorrências semanais no mesmo dia
// civil e horário, da primeira até a data final INCLUSIVA, de 1 até 52
// ocorrências contando a primeira; data final antes da primeira, série
// acima de 52 ou falha de gravação rejeita a publicação inteira (nenhuma
// ocorrência nem o pedido de idempotência ficam gravados, e a mesma chave
// pode ser refeita depois da falha).
//
// Listagem do admin: category_id é obrigatório (ausente ou desconhecido,
// 400). Um slug devolve os eventos daquela categoria MAIS os gerais ("all");
// "all" devolve todos. Cancelados aparecem marcados com cancelado_em. Ordem
// por início crescente, desempate pelo ID. Lista vazia é {"eventos":[]}.
//
// PATCH (corpo fechado): tipo, titulo, data, hora, local, descricao e
// revisao obrigatória — sem category_id e sem repetir_ate (campo extra é
// 400). Audiência é preservada; só a ocorrência do caminho muda. Revisão
// desatualizada responde 409 "conflict" sem alterar nada. Gravação sem
// nenhuma mudança mantém a revisão e não gera aviso. Cancelamento recebe
// {"revisao":<int>} obrigatório, devolve a ocorrência cancelada com
// revisao+1 e cancelado_em RFC3339, preserva as demais e encerra edições e
// novo cancelamento daquela ocorrência (recusados, sem tocar o estado).
//
// Avisos: criação (inclusive série) não gera aviso nenhum. Edição efetiva e
// cancelamento geram, na mesma transação da mutação, um aviso agenda_event
// por atleta ativo da audiência — para evento geral, um por atleta ativo das
// quatro categorias, gravado na categoria vigente de cada destinatário, com
// a chave estável contendo o ID da ocorrência e a revisão resultante. Se o
// registro do aviso falhar, a mutação volta inteira (revisão e dados
// anteriores, zero avisos). Nenhum aviso de Agenda enfileira Web Push: tudo
// fica só em push_deliveries vazio, lido em A21.
//
// Sem SIENA_TEST_DATABASE_URL os testes pulam antes de montar o ambiente ou
// tocar as rotas. Com o banco, o vermelho esperado hoje é a ausência das
// rotas (404 do mux) e dos avisos: a migração 20261214120000 já existe.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	caminhoDosEventosAgendaAdmin       = "/api/admin/agenda/eventos"
	uuidDoEventoAgendaAdminInexistente = "00000000-0000-4000-8000-00000000a62d"
)

// eventoAgendaAdmin é o DTO do evento nas leituras e escritas. Instantes
// ficam como texto para a comparação RFC3339 ser explícita no teste.
type eventoAgendaAdmin struct {
	ID          string  `json:"id"`
	CategoriaID string  `json:"category_id"`
	Tipo        string  `json:"tipo"`
	Titulo      string  `json:"titulo"`
	Inicio      string  `json:"inicio"`
	Local       string  `json:"local"`
	Descricao   *string `json:"descricao"`
	Revisao     int     `json:"revisao"`
	CanceladoEm *string `json:"cancelado_em"`
}

// listaDeEventosAgendaAdmin é o envelope {"eventos":[...]} da listagem e da
// publicação seriada.
type listaDeEventosAgendaAdmin struct {
	Eventos []eventoAgendaAdmin `json:"eventos"`
}

// escritaAgendaAdmin é o corpo fechado do POST de B08. Data e hora são
// civis de America/Sao_Paulo; descricao e repetir_ate são omitidos quando
// vazios.
type escritaAgendaAdmin struct {
	CategoriaID string `json:"category_id"`
	Tipo        string `json:"tipo"`
	Titulo      string `json:"titulo"`
	Data        string `json:"data"`
	Hora        string `json:"hora"`
	Local       string `json:"local"`
	Descricao   string `json:"descricao,omitempty"`
	RepetirAte  string `json:"repetir_ate,omitempty"`
}

// exigirBancoAgendaAdmin pula o teste sem o PostgreSQL de teste configurado,
// antes de montar o ambiente ou acessar qualquer rota.
func exigirBancoAgendaAdmin(t *testing.T) {
	t.Helper()
	if os.Getenv("SIENA_TEST_DATABASE_URL") == "" {
		t.Skip("SIENA_TEST_DATABASE_URL não definida; pulando teste de integração da gestão de Agenda")
	}
}

// novoAmbienteAgendaAdmin monta o roteador real com sessão sobre o banco
// descartável, reaproveitando o harness de treinos deste pacote.
func novoAmbienteAgendaAdmin(t *testing.T) *ambienteDeTreinos {
	t.Helper()
	exigirBancoAgendaAdmin(t)
	return novoAmbienteDeTreinos(t)
}

func caminhoDoEventoAgendaAdmin(id string) string {
	return caminhoDosEventosAgendaAdmin + "/" + url.PathEscape(id)
}

func caminhoDoCancelamentoAgendaAdmin(id string) string {
	return caminhoDoEventoAgendaAdmin(id) + "/cancelamento"
}

func caminhoDaListaAgendaAdmin(categoria string) string {
	return caminhoDosEventosAgendaAdmin + "?category_id=" + url.QueryEscape(categoria)
}

// requisitarEventoAgendaAdmin envia JSON pelo roteador real reaproveitando o
// emissor de treinos (origem, cookie e cabeçalhos).
func requisitarEventoAgendaAdmin(
	t *testing.T,
	servidor http.Handler,
	metodo, caminho string,
	corpo any,
	origem string,
	cookie *http.Cookie,
	cabecalhos map[string]string,
) *http.Response {
	t.Helper()
	return requisitarTreino(t, servidor, metodo, caminho, corpo, origem, cookie, cabecalhos)
}

// requisitarCorpoCruAgendaAdmin envia bytes literais para JSON malformado,
// campo ausente e revisão nula.
func requisitarCorpoCruAgendaAdmin(
	t *testing.T,
	servidor http.Handler,
	metodo, caminho, corpo, origem string,
	cookie *http.Cookie,
	cabecalhos map[string]string,
) *http.Response {
	t.Helper()

	req := httptest.NewRequest(metodo, caminho, strings.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	for nome, valor := range cabecalhos {
		req.Header.Set(nome, valor)
	}
	return requisicao(t, servidor, req, cookie)
}

// executarRequisicaoAgendaAdmin roda uma requisição já montada sem tocar em
// t, para disparar escritas concorrentes de goroutines.
func executarRequisicaoAgendaAdmin(
	servidor http.Handler,
	metodo, caminho string,
	dados []byte,
	cookie *http.Cookie,
	cabecalhos map[string]string,
) (int, []byte) {
	req := httptest.NewRequest(metodo, caminho, bytes.NewReader(dados))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	for nome, valor := range cabecalhos {
		req.Header.Set(nome, valor)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	servidor.ServeHTTP(rec, req)
	resp := rec.Result()
	defer resp.Body.Close()
	corpo, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, corpo
}

// montarCorpoAgendaAdmin serializa um corpo na goroutine principal antes do
// disparo concorrente.
func montarCorpoAgendaAdmin(t *testing.T, corpo any) []byte {
	t.Helper()
	dados, err := json.Marshal(corpo)
	if err != nil {
		t.Fatalf("montar o corpo da requisição de Agenda: %v", err)
	}
	return dados
}

// exigirErroAgendaAdmin confere status, cache privado e o código do erro
// (código vazio aceita qualquer código, como no conflito de revisão).
func exigirErroAgendaAdmin(t *testing.T, resp *http.Response, status int, codigo string) {
	t.Helper()
	exigirErroDeTreino(t, resp, status, codigo)
}

// exigirRejeicaoAgendaAdmin aceita 400 ou 422 para escrita inválida e exige o
// envelope de erro da API. A categoria inválida do POST tem contrato próprio
// de 400 exato e é conferida à parte.
func exigirRejeicaoAgendaAdmin(t *testing.T, resp *http.Response) {
	t.Helper()
	exigirRejeicaoDeTreino(t, resp)
}

func decodificarEventosAgendaAdmin(t *testing.T, corpo []byte) []eventoAgendaAdmin {
	t.Helper()

	lista := decodificarCorpo[listaDeEventosAgendaAdmin](t, corpo)
	if lista.Eventos == nil {
		t.Fatalf("eventos veio null; quer lista (corpo: %s)", corpo)
	}
	return lista.Eventos
}

// exigirListaAgendaAdmin confere o 200 da listagem e devolve os eventos.
func exigirListaAgendaAdmin(t *testing.T, resp *http.Response) ([]eventoAgendaAdmin, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarEventosAgendaAdmin(t, corpo), corpo
}

// exigirCriacaoAgendaAdmin confere o 201 da primeira publicação e devolve a
// série envelopada.
func exigirCriacaoAgendaAdmin(t *testing.T, resp *http.Response) ([]eventoAgendaAdmin, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarEventosAgendaAdmin(t, corpo), corpo
}

// exigirReplayAgendaAdmin aceita 200 ou 201 no reenvio idempotente.
func exigirReplayAgendaAdmin(t *testing.T, resp *http.Response) ([]eventoAgendaAdmin, []byte) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusOK, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarEventosAgendaAdmin(t, corpo), corpo
}

// exigirEventoAgendaAdmin confere status e decodifica o objeto direto do
// detalhe, do PATCH e do cancelamento.
func exigirEventoAgendaAdmin(t *testing.T, resp *http.Response, status int) (eventoAgendaAdmin, []byte) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[eventoAgendaAdmin](t, corpo), corpo
}

// conferirChavesDoEventoAgendaAdmin exige os nove campos do contrato no
// corpo bruto, com descricao e cancelado_em presentes (null quando ausentes
// no domínio) em vez de omitidos.
func conferirChavesDoEventoAgendaAdmin(t *testing.T, corpo []byte) map[string]json.RawMessage {
	t.Helper()

	var campos map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &campos); err != nil {
		t.Fatalf("o objeto do evento não é JSON objeto: %v (corpo: %s)", err, corpo)
	}
	for _, chave := range []string{"id", "category_id", "tipo", "titulo", "inicio", "local", "descricao", "revisao", "cancelado_em"} {
		if _, presente := campos[chave]; !presente {
			t.Errorf("o objeto do evento não trouxe %q (corpo: %s)", chave, corpo)
		}
	}
	return campos
}

// conferirEventoAgendaAdmin compara o objeto com a escrita esperada: UUID,
// audiência, tipo, título, instante RFC3339, local e descrição (nil = null).
func conferirEventoAgendaAdmin(
	t *testing.T,
	contexto string,
	obtido eventoAgendaAdmin,
	categoriaID, tipo, titulo string,
	inicio time.Time,
	local string,
	descricao *string,
) {
	t.Helper()

	exigirUUIDDeTreino(t, obtido.ID)
	if obtido.CategoriaID != categoriaID {
		t.Errorf("%s: category_id = %q, quer %q", contexto, obtido.CategoriaID, categoriaID)
	}
	if obtido.Tipo != tipo {
		t.Errorf("%s: tipo = %q, quer %q", contexto, obtido.Tipo, tipo)
	}
	if obtido.Titulo != titulo {
		t.Errorf("%s: titulo = %q, quer %q", contexto, obtido.Titulo, titulo)
	}
	exigirInstanteDoTreino(t, contexto+" inicio", obtido.Inicio, inicio.UTC())
	if obtido.Local != local {
		t.Errorf("%s: local = %q, quer %q", contexto, obtido.Local, local)
	}
	if descricao == nil {
		if obtido.Descricao != nil {
			t.Errorf("%s: descricao = %q, quer null", contexto, *obtido.Descricao)
		}
	} else if obtido.Descricao == nil || *obtido.Descricao != *descricao {
		t.Errorf("%s: descricao = %v, quer %q", contexto, obtido.Descricao, *descricao)
	}
}

// conferirCanceladoAgendaAdmin confere cancelado_em null ou RFC3339, com o
// corpo bruto acompanhando o ponteiro decodificado.
func conferirCanceladoAgendaAdmin(t *testing.T, contexto string, obtido eventoAgendaAdmin, corpo []byte, cancelado bool) {
	t.Helper()

	campos := conferirChavesDoEventoAgendaAdmin(t, corpo)
	if !cancelado {
		if obtido.CanceladoEm != nil {
			t.Errorf("%s: cancelado_em = %q, quer null", contexto, *obtido.CanceladoEm)
		}
		if string(campos["cancelado_em"]) != "null" {
			t.Errorf("%s: cancelado_em bruto = %s, quer null", contexto, campos["cancelado_em"])
		}
		return
	}
	if obtido.CanceladoEm == nil {
		t.Fatalf("%s: cancelado_em veio null, quer RFC3339", contexto)
	}
	instanteRFC3339(t, contexto+" cancelado_em", *obtido.CanceladoEm)
}

// conferirOrdemAgendaAdmin exige início crescente com desempate por ID.
func conferirOrdemAgendaAdmin(t *testing.T, contexto string, eventos []eventoAgendaAdmin) {
	t.Helper()

	for i := 1; i < len(eventos); i++ {
		anterior := instanteRFC3339(t, "inicio", eventos[i-1].Inicio)
		atual := instanteRFC3339(t, "inicio", eventos[i].Inicio)
		if atual.Before(anterior) || (atual.Equal(anterior) && eventos[i].ID < eventos[i-1].ID) {
			t.Errorf("%s: lista fora da ordem (início, id): %+v", contexto, eventos)
			return
		}
	}
}

func idsDosEventosAgendaAdmin(eventos []eventoAgendaAdmin) []string {
	ids := make([]string, 0, len(eventos))
	for _, evento := range eventos {
		ids = append(ids, evento.ID)
	}
	return ids
}

func eventoAgendaAdminPorID(eventos []eventoAgendaAdmin, id string) (eventoAgendaAdmin, bool) {
	for _, evento := range eventos {
		if evento.ID == id {
			return evento, true
		}
	}
	return eventoAgendaAdmin{}, false
}

// eventoAgendaAdminNoInstante localiza a ocorrência da série pelo início,
// sem depender da ordem da resposta.
func eventoAgendaAdminNoInstante(t *testing.T, eventos []eventoAgendaAdmin, inicio time.Time) (eventoAgendaAdmin, bool) {
	t.Helper()
	for _, evento := range eventos {
		if instanteRFC3339(t, "inicio", evento.Inicio).Equal(inicio.UTC()) {
			return evento, true
		}
	}
	return eventoAgendaAdmin{}, false
}

func exigirMesmosIDsAgendaAdmin(t *testing.T, esperados, obtidos []string) {
	t.Helper()

	if len(esperados) != len(obtidos) {
		t.Fatalf("ids obtidos = %v, quer %v", obtidos, esperados)
	}
	restantes := make(map[string]int, len(esperados))
	for _, id := range esperados {
		restantes[id]++
	}
	for _, id := range obtidos {
		restantes[id]--
	}
	for _, saldo := range restantes {
		if saldo != 0 {
			t.Fatalf("ids obtidos = %v, quer %v", obtidos, esperados)
		}
	}
}

func contarEventosAgendaAdmin(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM club_events`).Scan(&total); err != nil {
		t.Fatalf("contar os eventos de Agenda: %v", err)
	}
	return total
}

func contarPedidosAgendaAdmin(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM club_event_creation_requests`).Scan(&total); err != nil {
		t.Fatalf("contar os pedidos de publicação de Agenda: %v", err)
	}
	return total
}

func contarAvisosAgendaAdmin(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM notifications WHERE type = 'agenda_event'`).Scan(&total); err != nil {
		t.Fatalf("contar os avisos agenda_event: %v", err)
	}
	return total
}

// eventoAgendaAdminBanco é a ocorrência relida direto de club_events.
type eventoAgendaAdminBanco struct {
	PedidoID  string
	Categoria sql.NullString
	Tipo      string
	Titulo    string
	Inicio    time.Time
	Local     string
	Descricao sql.NullString
	Revisao   int
	Cancelado sql.NullTime
}

func lerEventoAgendaAdminBanco(t *testing.T, pool *pgxpool.Pool, id string) eventoAgendaAdminBanco {
	t.Helper()

	var evento eventoAgendaAdminBanco
	err := pool.QueryRow(t.Context(), `
SELECT creation_request_id::text, category_id, type, title, starts_at, location,
       description, revision, cancelled_at
FROM club_events WHERE id = $1::uuid`, id).Scan(
		&evento.PedidoID, &evento.Categoria, &evento.Tipo, &evento.Titulo, &evento.Inicio,
		&evento.Local, &evento.Descricao, &evento.Revisao, &evento.Cancelado)
	if err != nil {
		t.Fatalf("reler o evento %q no banco: %v", id, err)
	}
	return evento
}

// avisoAgendaAdminBanco é a linha de A21 relida direto de notifications.
type avisoAgendaAdminBanco struct {
	Destinatario string
	Categoria    sql.NullString
	Chave        string
	Titulo       string
	Corpo        string
}

func avisosAgendaAdminDoDestinatario(t *testing.T, pool *pgxpool.Pool, destinatario string) []avisoAgendaAdminBanco {
	t.Helper()

	linhas, err := pool.Query(t.Context(), `
SELECT recipient_user_id::text, category_id, source_event_key, title, body
FROM notifications
WHERE recipient_user_id = $1::uuid AND type = 'agenda_event'
ORDER BY created_at, id`, destinatario)
	if err != nil {
		t.Fatalf("consultar os avisos agenda_event do destinatário: %v", err)
	}
	defer linhas.Close()

	avisos := make([]avisoAgendaAdminBanco, 0)
	for linhas.Next() {
		var aviso avisoAgendaAdminBanco
		if err := linhas.Scan(&aviso.Destinatario, &aviso.Categoria, &aviso.Chave, &aviso.Titulo, &aviso.Corpo); err != nil {
			t.Fatalf("ler o aviso agenda_event: %v", err)
		}
		avisos = append(avisos, aviso)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("percorrer os avisos agenda_event: %v", err)
	}
	return avisos
}

// exigirAvisosDoEventoAgendaAdmin confere o conjunto de avisos de uma
// mutação para um destinatário: quantidade, categoria vigente gravada,
// texto legível e chave estável com o ID da ocorrência e a revisão
// resultante.
func exigirAvisosDoEventoAgendaAdmin(t *testing.T, contexto string, avisos []avisoAgendaAdminBanco, categoria string, eventoID string, revisao int) {
	t.Helper()

	for _, aviso := range avisos {
		if !aviso.Categoria.Valid || aviso.Categoria.String != categoria {
			t.Errorf("%s: category_id do aviso = %v, quer %q (categoria vigente do destinatário)", contexto, aviso.Categoria, categoria)
		}
		if !strings.Contains(aviso.Chave, eventoID) || !strings.Contains(aviso.Chave, strconv.Itoa(revisao)) {
			t.Errorf("%s: chave do aviso = %q, quer conter a ocorrência %q e a revisão %d", contexto, aviso.Chave, eventoID, revisao)
		}
		if strings.TrimSpace(aviso.Titulo) == "" || strings.TrimSpace(aviso.Corpo) == "" {
			t.Errorf("%s: aviso sem título/corpo legível: %+v", contexto, aviso)
		}
	}
}

// criarEventoAgendaAdmin publica uma escrita válida exigindo 201 e devolve
// a série criada.
func criarEventoAgendaAdmin(t *testing.T, a *ambienteDeTreinos, cookie *http.Cookie, chave string, escrita escritaAgendaAdmin) []eventoAgendaAdmin {
	t.Helper()

	eventos, corpo := exigirCriacaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor,
		http.MethodPost, caminhoDosEventosAgendaAdmin, escrita, origemDaWeb, cookie,
		map[string]string{"Idempotency-Key": chave}))
	if len(eventos) == 0 {
		t.Fatalf("a publicação %q devolveu série vazia: %s", chave, corpo)
	}
	return eventos
}

// montarEdicaoAgendaAdmin monta o corpo completo do PATCH a partir dos
// valores vigentes ou desejados. inicio é o instante civil de America/
// Sao_Paulo convertido para data/hora; descricao vazia limpa o campo.
func montarEdicaoAgendaAdmin(tipo, titulo string, inicio time.Time, local, descricao string, revisao int) map[string]any {
	return map[string]any{
		"tipo":      tipo,
		"titulo":    titulo,
		"data":      dataCivil(inicio),
		"hora":      horaCivil(inicio),
		"local":     local,
		"descricao": descricao,
		"revisao":   revisao,
	}
}

// edicaoAtualAgendaAdmin relê o detalhe e monta o PATCH sem mudança, para
// os cenários de gravação sem alteração e de revisão desatualizada.
func edicaoAtualAgendaAdmin(t *testing.T, a *ambienteDeTreinos, cookie *http.Cookie, id string) map[string]any {
	t.Helper()

	evento, _ := exigirEventoAgendaAdmin(t, buscar(t, a.servidor, caminhoDoEventoAgendaAdmin(id), cookie), http.StatusOK)
	inicioCivil := instanteRFC3339(t, "inicio", evento.Inicio).In(fusoDoClube)
	descricao := ""
	if evento.Descricao != nil {
		descricao = *evento.Descricao
	}
	return montarEdicaoAgendaAdmin(evento.Tipo, evento.Titulo, inicioCivil, evento.Local, descricao, evento.Revisao)
}

// quinta-feira civil do mês, para a série com virada de mês determinística.
func primeiraQuintaDoMesAgendaAdmin(ano int, mes time.Month) time.Time {
	primeiro := time.Date(ano, mes, 1, 19, 0, 0, 0, fusoDoClube)
	deslocamento := (int(time.Thursday) - int(primeiro.Weekday()) + 7) % 7
	return primeiro.AddDate(0, 0, deslocamento)
}

func ultimaQuintaDoMesAgendaAdmin(ano int, mes time.Month) time.Time {
	ultimo := time.Date(ano, mes+1, 0, 19, 0, 0, 0, fusoDoClube)
	deslocamento := (int(ultimo.Weekday()) - int(time.Thursday) + 7) % 7
	return ultimo.AddDate(0, 0, -deslocamento)
}

// instalarFalhaNaSegundaOcorrenciaAgendaAdmin aborta a inserção da segunda
// ocorrência da série por um trigger de fixture, sem mudar a produção.
func instalarFalhaNaSegundaOcorrenciaAgendaAdmin(t *testing.T, pool *pgxpool.Pool, instante time.Time) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
CREATE TABLE agenda_admin_segunda_com_falha (starts_at timestamptz NOT NULL)`); err != nil {
		t.Fatalf("criar a tabela de falha da série de Agenda: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO agenda_admin_segunda_com_falha (starts_at) VALUES ($1)`, instante.UTC()); err != nil {
		t.Fatalf("marcar o instante da falha da série de Agenda: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION falhar_na_segunda_ocorrencia_agenda_admin()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM agenda_admin_segunda_com_falha WHERE starts_at = NEW.starts_at) THEN
    RAISE EXCEPTION 'falha sintética na segunda ocorrência da série de Agenda';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql`); err != nil {
		t.Fatalf("criar a função de falha da série de Agenda: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE TRIGGER club_events_falha_de_teste_agenda_admin
BEFORE INSERT ON club_events
FOR EACH ROW EXECUTE FUNCTION falhar_na_segunda_ocorrencia_agenda_admin()`); err != nil {
		t.Fatalf("criar o trigger de falha da série de Agenda: %v", err)
	}
}

func removerFalhaNaSegundaOcorrenciaAgendaAdmin(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	for _, comando := range []string{
		`DROP TRIGGER IF EXISTS club_events_falha_de_teste_agenda_admin ON club_events`,
		`DROP FUNCTION IF EXISTS falhar_na_segunda_ocorrencia_agenda_admin()`,
		`DROP TABLE IF EXISTS agenda_admin_segunda_com_falha`,
	} {
		if _, err := pool.Exec(t.Context(), comando); err != nil {
			t.Fatalf("remover o fixture de falha da série de Agenda: %v", err)
		}
	}
}

// instalarFalhaNoAvisoAgendaAdmin aborta qualquer insert em notifications,
// para provar que a mutação da ocorrência volta quando o aviso falha.
func instalarFalhaNoAvisoAgendaAdmin(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION falhar_no_aviso_agenda_admin()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'falha sintética no registro do aviso de Agenda';
END;
$$ LANGUAGE plpgsql`); err != nil {
		t.Fatalf("criar a função de falha do aviso de Agenda: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE TRIGGER notifications_falha_de_teste_agenda_admin
BEFORE INSERT ON notifications
FOR EACH ROW EXECUTE FUNCTION falhar_no_aviso_agenda_admin()`); err != nil {
		t.Fatalf("criar o trigger de falha do aviso de Agenda: %v", err)
	}
}

func removerFalhaNoAvisoAgendaAdmin(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	for _, comando := range []string{
		`DROP TRIGGER IF EXISTS notifications_falha_de_teste_agenda_admin ON notifications`,
		`DROP FUNCTION IF EXISTS falhar_no_aviso_agenda_admin()`,
	} {
		if _, err := pool.Exec(t.Context(), comando); err != nil {
			t.Fatalf("remover o fixture de falha do aviso de Agenda: %v", err)
		}
	}
}

// TestAgendaAdminRotasProtegidasSemSessao é o vermelho funcional das rotas:
// sem a gestão montada, o mux responde 404; depois de 2.2, cada acesso sem
// sessão responde 401 unauthorized, sempre no-store.
func TestAgendaAdminRotasProtegidasSemSessao(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	casos := []struct {
		nome    string
		metodo  string
		caminho string
		corpo   any
	}{
		{"lista do admin", http.MethodGet, caminhoDaListaAgendaAdmin("fem_base"), nil},
		{"criação do admin", http.MethodPost, caminhoDosEventosAgendaAdmin, map[string]any{"category_id": "fem_base"}},
		{"detalhe do admin", http.MethodGet, caminhoDoEventoAgendaAdmin(uuidDoEventoAgendaAdminInexistente), nil},
		{"edição do admin", http.MethodPatch, caminhoDoEventoAgendaAdmin(uuidDoEventoAgendaAdminInexistente), map[string]any{"revisao": 1}},
		{"cancelamento do admin", http.MethodPost, caminhoDoCancelamentoAgendaAdmin(uuidDoEventoAgendaAdminInexistente), map[string]any{"revisao": 1}},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := requisitarEventoAgendaAdmin(t, a.servidor, caso.metodo, caso.caminho, caso.corpo, origemDaWeb, nil, nil)
			exigirErroAgendaAdmin(t, resp, http.StatusUnauthorized, "unauthorized")
		})
	}
}

// TestAgendaAdminGuardasDePapelOrigemESessaoRevogada cobre a proteção da
// gestão: atleta, coach e admin inativo não leem nem escrevem; mutação sem a
// origem do app é recusada; sessão revogada (versão avançada) é recusada na
// revalidação — nada disso grava evento, pedido ou aviso.
func TestAgendaAdminGuardasDePapelOrigemESessaoRevogada(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.guardas.admin@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDoTreino(t, "agenda.guardas.admin.pendente@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDoTreino(t, "agenda.guardas.coach@siena.invalid", "coach", "active")
	atleta := a.criarAtletaDoTreino(t, "agenda.guardas.atleta@siena.invalid", "Atleta das Guardas", "fem_base", "active", posicaoPadraoDoAtleta)

	cookieAdmin := a.abrirSessao(t, admin)
	cookieAdminPendente := a.abrirSessao(t, adminPendente)
	cookieCoach := a.abrirSessao(t, coach)
	cookieAtleta := a.abrirSessao(t, atleta)

	inicio := quintaDoTreino(t, 2)
	escrita := escritaAgendaAdmin{
		CategoriaID: "fem_base",
		Tipo:        "friendly",
		Titulo:      "Amistoso das Guardas",
		Data:        dataCivil(inicio),
		Hora:        horaCivil(inicio),
		Local:       "Ginásio das Guardas",
	}

	t.Run("criação negada não grava nada", func(t *testing.T) {
		casos := []struct {
			nome   string
			cookie *http.Cookie
			origem string
			status int
			codigo string
		}{
			{"sem sessão", nil, origemDaWeb, http.StatusUnauthorized, "unauthorized"},
			{"atleta ativo", cookieAtleta, origemDaWeb, http.StatusForbidden, "forbidden"},
			{"coach ativo", cookieCoach, origemDaWeb, http.StatusForbidden, "forbidden"},
			{"admin pendente", cookieAdminPendente, origemDaWeb, http.StatusForbidden, "forbidden"},
			{"admin sem origem", cookieAdmin, "", http.StatusForbidden, "forbidden"},
			{"admin origem alheia", cookieAdmin, "http://malicioso.invalid", http.StatusForbidden, "forbidden"},
		}
		for indice, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				resp := requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost, caminhoDosEventosAgendaAdmin,
					escrita, caso.origem, caso.cookie,
					map[string]string{"Idempotency-Key": "guardas-criacao-" + strconv.Itoa(indice)})
				exigirErroAgendaAdmin(t, resp, caso.status, caso.codigo)
			})
		}
		if total := contarEventosAgendaAdmin(t, a.pool); total != 0 {
			t.Fatalf("as tentativas negadas gravaram %d evento(s)", total)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != 0 {
			t.Fatalf("as tentativas negadas gravaram %d pedido(s)", total)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 0 {
			t.Fatalf("as tentativas negadas gravaram %d aviso(s)", total)
		}
	})

	t.Run("chave de idempotência obrigatória e sessão revogada", func(t *testing.T) {
		resp := requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost, caminhoDosEventosAgendaAdmin,
			escrita, origemDaWeb, cookieAdmin, nil)
		exigirRejeicaoAgendaAdmin(t, resp)

		resp = requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost, caminhoDosEventosAgendaAdmin,
			escrita, origemDaWeb, cookieAdmin, map[string]string{"Idempotency-Key": "   "})
		exigirRejeicaoAgendaAdmin(t, resp)

		adminRevogado := a.criarContaDoTreino(t, "agenda.guardas.admin.revogado@siena.invalid", "admin", "active")
		cookieRevogado := a.abrirSessao(t, adminRevogado)
		if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, adminRevogado.ID); err != nil {
			t.Fatalf("revogar a sessão do admin sintético: %v", err)
		}
		resp = requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost, caminhoDosEventosAgendaAdmin,
			escrita, origemDaWeb, cookieRevogado, map[string]string{"Idempotency-Key": "guardas-revogado"})
		exigirErroAgendaAdmin(t, resp, http.StatusUnauthorized, "unauthorized")

		if total := contarEventosAgendaAdmin(t, a.pool); total != 0 {
			t.Fatalf("as recusas de chave/sessão gravaram %d evento(s)", total)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != 0 {
			t.Fatalf("as recusas de chave/sessão gravaram %d pedido(s)", total)
		}
	})

	criados := criarEventoAgendaAdmin(t, a, cookieAdmin, "guardas-valido", escrita)
	if len(criados) != 1 {
		t.Fatalf("a criação válida das guardas devolveu %d evento(s), quer 1", len(criados))
	}
	eventoID := criados[0].ID
	edicao := edicaoAtualAgendaAdmin(t, a, cookieAdmin, eventoID)
	edicao["local"] = "Quadra das Guardas"
	cancelamento := map[string]any{"revisao": 1}

	t.Run("leitura negada para papéis sem acesso", func(t *testing.T) {
		casos := []struct {
			nome   string
			cookie *http.Cookie
			status int
			codigo string
		}{
			{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
			{"atleta", cookieAtleta, http.StatusForbidden, "forbidden"},
			{"coach", cookieCoach, http.StatusForbidden, "forbidden"},
			{"admin pendente", cookieAdminPendente, http.StatusForbidden, "forbidden"},
		}
		for _, caso := range casos {
			t.Run("lista "+caso.nome, func(t *testing.T) {
				exigirErroAgendaAdmin(t, buscar(t, a.servidor, caminhoDaListaAgendaAdmin("fem_base"), caso.cookie), caso.status, caso.codigo)
			})
			t.Run("detalhe "+caso.nome, func(t *testing.T) {
				exigirErroAgendaAdmin(t, buscar(t, a.servidor, caminhoDoEventoAgendaAdmin(eventoID), caso.cookie), caso.status, caso.codigo)
			})
		}
	})

	t.Run("edição e cancelamento negados não alteram a ocorrência", func(t *testing.T) {
		cookies := map[string]*http.Cookie{
			"sem sessão":     nil,
			"atleta":         cookieAtleta,
			"coach":          cookieCoach,
			"admin pendente": cookieAdminPendente,
		}
		for nome, cookie := range cookies {
			status := http.StatusForbidden
			codigo := "forbidden"
			if cookie == nil {
				status, codigo = http.StatusUnauthorized, "unauthorized"
			}
			t.Run("edição "+nome, func(t *testing.T) {
				exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
					caminhoDoEventoAgendaAdmin(eventoID), edicao, origemDaWeb, cookie, nil), status, codigo)
			})
			t.Run("cancelamento "+nome, func(t *testing.T) {
				exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
					caminhoDoCancelamentoAgendaAdmin(eventoID), cancelamento, origemDaWeb, cookie, nil), status, codigo)
			})
		}
		// Origem é conferida antes da sessão nas mutações, como nas demais rotas.
		for _, origem := range []string{"", "http://malicioso.invalid"} {
			exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
				caminhoDoEventoAgendaAdmin(eventoID), edicao, origem, cookieAdmin, nil),
				http.StatusForbidden, "forbidden")
			exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
				caminhoDoCancelamentoAgendaAdmin(eventoID), cancelamento, origem, cookieAdmin, nil),
				http.StatusForbidden, "forbidden")
		}

		gravado := lerEventoAgendaAdminBanco(t, a.pool, eventoID)
		if gravado.Titulo != escrita.Titulo || gravado.Local != escrita.Local || gravado.Revisao != 1 || gravado.Cancelado.Valid {
			t.Fatalf("as mutações negadas alteraram a ocorrência: %+v", gravado)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 0 {
			t.Fatalf("as mutações negadas gravaram %d aviso(s)", total)
		}
	})
}

// TestAgendaAdminCriacaoContratoEValidacao cobre o POST válido (categoria,
// tipos, descrição opcional e audiência geral no banco), as rejeições sem
// gravar nada — com 400 exato para categoria inválida — e o corpo fechado.
func TestAgendaAdminCriacaoContratoEValidacao(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.criacao.admin@siena.invalid", "admin", "active")
	atleta := a.criarAtletaDoTreino(t, "agenda.criacao.atleta@siena.invalid", "Atleta da Criação", "fem_base", "active", posicaoPadraoDoAtleta)
	cookieAdmin := a.abrirSessao(t, admin)
	_ = a.abrirSessao(t, atleta)

	inicio := quintaDoTreino(t, 2)
	descricao := "Levar uniforme"
	escrita := escritaAgendaAdmin{
		CategoriaID: "fem_base",
		Tipo:        "friendly",
		Titulo:      "Amistoso de Criação",
		Data:        dataCivil(inicio),
		Hora:        horaCivil(inicio),
		Local:       "Ginásio Principal",
		Descricao:   descricao,
	}

	t.Run("publicação válida para uma categoria", func(t *testing.T) {
		eventos, corpo := exigirCriacaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor,
			http.MethodPost, caminhoDosEventosAgendaAdmin, escrita, origemDaWeb, cookieAdmin,
			map[string]string{"Idempotency-Key": "criacao-valida"}))
		if len(eventos) != 1 {
			t.Fatalf("criação devolveu %d evento(s), quer 1: %s", len(eventos), corpo)
		}
		criado := eventos[0]
		conferirEventoAgendaAdmin(t, "criação", criado, "fem_base", "friendly", escrita.Titulo, inicio, escrita.Local, &descricao)
		if criado.Revisao != 1 {
			t.Errorf("revisão da criação = %d, quer 1", criado.Revisao)
		}
		envelope := decodificarCorpo[struct {
			Eventos []json.RawMessage `json:"eventos"`
		}](t, corpo)
		conferirCanceladoAgendaAdmin(t, "criação", criado, envelope.Eventos[0], false)

		gravado := lerEventoAgendaAdminBanco(t, a.pool, criado.ID)
		if gravado.PedidoID == "" {
			t.Fatal("a ocorrência não está vinculada a um pedido de publicação")
		}
		if !gravado.Categoria.Valid || gravado.Categoria.String != "fem_base" {
			t.Errorf("category_id no banco = %v, quer fem_base", gravado.Categoria)
		}
		if !gravado.Descricao.Valid || gravado.Descricao.String != descricao {
			t.Errorf("description no banco = %v, quer %q", gravado.Descricao, descricao)
		}
		if !gravado.Inicio.Equal(inicio.UTC()) || gravado.Revisao != 1 || gravado.Cancelado.Valid {
			t.Errorf("ocorrência no banco = %+v, quer início/revisão 1 vigente", gravado)
		}
		var (
			adminGravado string
			chaveGravada string
			hashGravado  string
		)
		if err := a.pool.QueryRow(t.Context(), `
SELECT admin_user_id::text, idempotency_key, content_hash
FROM club_event_creation_requests WHERE id = $1::uuid`, gravado.PedidoID).Scan(
			&adminGravado, &chaveGravada, &hashGravado); err != nil {
			t.Fatalf("reler o pedido de publicação: %v", err)
		}
		if adminGravado != admin.ID || chaveGravada != "criacao-valida" {
			t.Errorf("pedido = admin %q chave %q, quer o admin e a chave enviados", adminGravado, chaveGravada)
		}
		if len(hashGravado) != 64 || strings.Trim(hashGravado, "0123456789abcdef") != "" {
			t.Errorf("content_hash = %q, quer 64 hex minúsculos como em B03", hashGravado)
		}
	})

	t.Run("publicação geral explícita grava NULL e devolve all", func(t *testing.T) {
		geral := escrita
		geral.CategoriaID = "all"
		geral.Tipo = "social"
		geral.Titulo = "Confraternização Geral"
		geral.Descricao = ""

		eventos := criarEventoAgendaAdmin(t, a, cookieAdmin, "criacao-geral", geral)
		if len(eventos) != 1 {
			t.Fatalf("publicação geral devolveu %d evento(s), quer 1", len(eventos))
		}
		conferirEventoAgendaAdmin(t, "geral", eventos[0], "all", "social", geral.Titulo, inicio, geral.Local, nil)

		gravado := lerEventoAgendaAdminBanco(t, a.pool, eventos[0].ID)
		if gravado.Categoria.Valid {
			t.Errorf("category_id no banco do evento geral = %q, quer NULL", gravado.Categoria.String)
		}
		if gravado.Descricao.Valid {
			t.Errorf("description no banco sem descrição = %q, quer NULL", gravado.Descricao.String)
		}
	})

	t.Run("os quatro tipos do catálogo publicam", func(t *testing.T) {
		for _, tipo := range []string{"game", "friendly", "tryout", "social"} {
			antes := contarEventosAgendaAdmin(t, a.pool)
			escritaTipo := escrita
			escritaTipo.CategoriaID = "masc_base"
			escritaTipo.Tipo = tipo
			escritaTipo.Titulo = "Evento tipo " + tipo
			escritaTipo.Descricao = ""
			eventos := criarEventoAgendaAdmin(t, a, cookieAdmin, "criacao-tipo-"+tipo, escritaTipo)
			conferirEventoAgendaAdmin(t, "tipo "+tipo, eventos[0], "masc_base", tipo, escritaTipo.Titulo, inicio, escrita.Local, nil)
			if depois := contarEventosAgendaAdmin(t, a.pool); depois != antes+1 {
				t.Errorf("tipo %q: total de eventos %d -> %d, quer +1", tipo, antes, depois)
			}
		}
	})

	t.Run("dados inválidos não gravam ocorrência nem pedido", func(t *testing.T) {
		casos := []struct {
			nome    string
			mutar   func(*escritaAgendaAdmin)
			estrito bool // categoria inválida: 400 exato do briefing
		}{
			{"título em branco", func(e *escritaAgendaAdmin) { e.Titulo = "   " }, false},
			{"tipo fora do catálogo", func(e *escritaAgendaAdmin) { e.Tipo = "training" }, false},
			{"tipo vazio", func(e *escritaAgendaAdmin) { e.Tipo = "" }, false},
			{"local em branco", func(e *escritaAgendaAdmin) { e.Local = " " }, false},
			{"data impossível", func(e *escritaAgendaAdmin) { e.Data = "2027-02-30" }, false},
			{"data malformada", func(e *escritaAgendaAdmin) { e.Data = "30/01/2027" }, false},
			{"hora impossível", func(e *escritaAgendaAdmin) { e.Hora = "25:00" }, false},
			{"hora malformada", func(e *escritaAgendaAdmin) { e.Hora = "19h30" }, false},
			{"repetir_ate antes da primeira ocorrência", func(e *escritaAgendaAdmin) {
				e.RepetirAte = dataCivil(inicio.AddDate(0, 0, -1))
			}, false},
			{"repetir_ate malformado", func(e *escritaAgendaAdmin) { e.RepetirAte = "amanha" }, false},
			{"categoria desconhecida", func(e *escritaAgendaAdmin) { e.CategoriaID = "cat_inexistente" }, true},
			{"categoria vazia", func(e *escritaAgendaAdmin) { e.CategoriaID = "" }, true},
			{"categoria em caixa alta", func(e *escritaAgendaAdmin) { e.CategoriaID = "FEM_BASE" }, true},
		}

		eventosAntes := contarEventosAgendaAdmin(t, a.pool)
		pedidosAntes := contarPedidosAgendaAdmin(t, a.pool)
		for indice, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				invalida := escrita
				caso.mutar(&invalida)
				resp := requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost, caminhoDosEventosAgendaAdmin,
					invalida, origemDaWeb, cookieAdmin,
					map[string]string{"Idempotency-Key": "criacao-invalida-" + strconv.Itoa(indice)})
				if caso.estrito {
					exigirErroAgendaAdmin(t, resp, http.StatusBadRequest, "")
				} else {
					exigirRejeicaoAgendaAdmin(t, resp)
				}
			})
		}
		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes {
			t.Fatalf("os inválidos mudaram o total de eventos para %d, quer %d", total, eventosAntes)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != pedidosAntes {
			t.Fatalf("os inválidos mudaram o total de pedidos para %d, quer %d", total, pedidosAntes)
		}
	})

	t.Run("corpo fechado: campo fora do contrato e categoria ausente", func(t *testing.T) {
		eventosAntes := contarEventosAgendaAdmin(t, a.pool)
		pedidosAntes := contarPedidosAgendaAdmin(t, a.pool)

		exigirRejeicaoAgendaAdmin(t, requisitarCorpoCruAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDosEventosAgendaAdmin, `{"category_id":"fem_base",`, origemDaWeb, cookieAdmin,
			map[string]string{"Idempotency-Key": "criacao-malformada"}))

		comRevisao := map[string]any{
			"category_id": "fem_base", "tipo": "game", "titulo": "Com revisão",
			"data": dataCivil(inicio), "hora": horaCivil(inicio), "local": "Quadra",
			"revisao": 1,
		}
		exigirRejeicaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDosEventosAgendaAdmin, comRevisao, origemDaWeb, cookieAdmin,
			map[string]string{"Idempotency-Key": "criacao-extra"}))

		// Sem o campo category_id (a opção "all" precisa ser explícita):
		// 400 exato, como as demais categorias inválidas.
		semCategoria := map[string]any{
			"tipo": "game", "titulo": "Sem categoria",
			"data": dataCivil(inicio), "hora": horaCivil(inicio), "local": "Quadra",
		}
		exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDosEventosAgendaAdmin, semCategoria, origemDaWeb, cookieAdmin,
			map[string]string{"Idempotency-Key": "criacao-sem-categoria"}), http.StatusBadRequest, "")

		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes {
			t.Fatalf("o corpo fechado mudou o total de eventos para %d, quer %d", total, eventosAntes)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != pedidosAntes {
			t.Fatalf("o corpo fechado mudou o total de pedidos para %d, quer %d", total, pedidosAntes)
		}
	})

	// Publicação inicial — inclusive a geral — não gera aviso nenhum.
	if total := contarAvisosAgendaAdmin(t, a.pool); total != 0 {
		t.Errorf("a criação gerou %d aviso(s) agenda_event, quer 0", total)
	}
}

// TestAgendaAdminRecorrenciaLimiteEAtomicidade cobre a série semanal com
// virada de mês e limite inclusivo, o teto de 52 ocorrências e o rollback da
// série inteira (sem pedido consumido) quando uma gravação falha.
func TestAgendaAdminRecorrenciaLimiteEAtomicidade(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.serie.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	t.Run("repetição com virada de mês publica as quintas inclusivas", func(t *testing.T) {
		agora := time.Now().In(fusoDoClube)
		alvo := time.Date(agora.Year(), agora.Month()+2, 1, 19, 0, 0, 0, fusoDoClube)
		ultima := ultimaQuintaDoMesAgendaAdmin(alvo.Year(), alvo.Month())
		proximoMes := time.Date(alvo.Year(), alvo.Month()+1, 1, 19, 0, 0, 0, fusoDoClube)
		segundaDoSeguinte := primeiraQuintaDoMesAgendaAdmin(proximoMes.Year(), proximoMes.Month()).AddDate(0, 0, 7)

		escritaSerie := escritaAgendaAdmin{
			CategoriaID: "fem_base",
			Tipo:        "game",
			Titulo:      "Jogo Semanal da Série",
			Data:        dataCivil(ultima),
			Hora:        horaCivil(ultima),
			Local:       "Quadra da Série",
			RepetirAte:  dataCivil(segundaDoSeguinte),
		}
		eventos := criarEventoAgendaAdmin(t, a, cookieAdmin, "serie-virada-de-mes", escritaSerie)
		if len(eventos) != 3 {
			t.Fatalf("a série devolveu %d ocorrência(s), quer 3 (última quinta + duas seguintes)", len(eventos))
		}
		for i := 0; i < 3; i++ {
			esperado := ultima.AddDate(0, 0, 7*i)
			ocorrencia, encontrada := eventoAgendaAdminNoInstante(t, eventos, esperado)
			if !encontrada {
				t.Fatalf("a série não trouxe a ocorrência de %s: %+v", dataCivil(esperado), eventos)
			}
			conferirEventoAgendaAdmin(t, "série", ocorrencia, "fem_base", "game", escritaSerie.Titulo, esperado, escritaSerie.Local, nil)
			if ocorrencia.Revisao != 1 {
				t.Errorf("ocorrência %d com revisão %d, quer 1", i, ocorrencia.Revisao)
			}
		}
		if eventos[0].ID == eventos[1].ID || eventos[1].ID == eventos[2].ID || eventos[0].ID == eventos[2].ID {
			t.Fatalf("as ocorrências da série reutilizaram IDs: %+v", eventos)
		}

		// Todas as ocorrências dividem o mesmo pedido de publicação.
		var pedidosDistintos, totalDaSerie int
		if err := a.pool.QueryRow(t.Context(), `
SELECT count(DISTINCT creation_request_id), count(*)
FROM club_events
WHERE title = $1`, escritaSerie.Titulo).Scan(&pedidosDistintos, &totalDaSerie); err != nil {
			t.Fatalf("consultar o pedido da série: %v", err)
		}
		if pedidosDistintos != 1 || totalDaSerie != 3 {
			t.Errorf("série no banco = %d pedido(s), %d ocorrência(s); quer 1 pedido e 3 ocorrências", pedidosDistintos, totalDaSerie)
		}
	})

	t.Run("data final igual à primeira e seis dias depois geram uma ocorrência", func(t *testing.T) {
		inicio := quintaDoTreino(t, 4)
		for indice, fim := range []time.Time{inicio, inicio.AddDate(0, 0, 6)} {
			escritaLimite := escritaAgendaAdmin{
				CategoriaID: "masc_base",
				Tipo:        "tryout",
				Titulo:      "Seletiva Limite " + strconv.Itoa(indice),
				Data:        dataCivil(inicio),
				Hora:        horaCivil(inicio),
				Local:       "Quadra Limite",
				RepetirAte:  dataCivil(fim),
			}
			eventos := criarEventoAgendaAdmin(t, a, cookieAdmin, "serie-limite-"+strconv.Itoa(indice), escritaLimite)
			if len(eventos) != 1 {
				t.Errorf("fim %s: série devolveu %d ocorrência(s), quer 1", dataCivil(fim), len(eventos))
			}
		}
	})

	t.Run("teto de 52 ocorrências: exato publica, acima rejeita sem gravar", func(t *testing.T) {
		inicio := quintaDoTreino(t, 2)

		exata := escritaAgendaAdmin{
			CategoriaID: "fem_comp",
			Tipo:        "game",
			Titulo:      "Série de 52",
			Data:        dataCivil(inicio),
			Hora:        horaCivil(inicio),
			Local:       "Quadra dos 52",
			RepetirAte:  dataCivil(inicio.AddDate(0, 0, 51*7)),
		}
		eventos := criarEventoAgendaAdmin(t, a, cookieAdmin, "serie-52", exata)
		if len(eventos) != 52 {
			t.Fatalf("a série exata devolveu %d ocorrência(s), quer 52", len(eventos))
		}
		if _, encontrada := eventoAgendaAdminNoInstante(t, eventos, inicio.AddDate(0, 0, 51*7)); !encontrada {
			t.Error("a série de 52 não trouxe a última ocorrência (limite inclusivo)")
		}
		var total52 int
		if err := a.pool.QueryRow(t.Context(), `
SELECT count(*) FROM club_events ce
JOIN club_event_creation_requests r ON r.id = ce.creation_request_id
WHERE r.idempotency_key = 'serie-52'`).Scan(&total52); err != nil {
			t.Fatalf("contar a série de 52 no banco: %v", err)
		}
		if total52 != 52 {
			t.Errorf("ocorrências da série de 52 no banco = %d, quer 52", total52)
		}

		eventosAntes := contarEventosAgendaAdmin(t, a.pool)
		pedidosAntes := contarPedidosAgendaAdmin(t, a.pool)
		acima := exata
		acima.Titulo = "Série de 53"
		acima.RepetirAte = dataCivil(inicio.AddDate(0, 0, 52*7))
		resp := requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost, caminhoDosEventosAgendaAdmin,
			acima, origemDaWeb, cookieAdmin, map[string]string{"Idempotency-Key": "serie-53"})
		exigirRejeicaoAgendaAdmin(t, resp)
		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes {
			t.Fatalf("a série de 53 rejeitada mudou o total para %d, quer %d", total, eventosAntes)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != pedidosAntes {
			t.Fatalf("a série de 53 rejeitada consumiu pedido: total %d, quer %d", total, pedidosAntes)
		}
	})

	t.Run("falha na segunda ocorrência desfaz a série inteira e libera a chave", func(t *testing.T) {
		primeiro := quintaDoTreino(t, 6)
		segundo := primeiro.AddDate(0, 0, 7)
		escritaFalha := escritaAgendaAdmin{
			CategoriaID: "masc_comp",
			Tipo:        "friendly",
			Titulo:      "Amistoso que Falha",
			Data:        dataCivil(primeiro),
			Hora:        horaCivil(primeiro),
			Local:       "Quadra do Rollback",
			RepetirAte:  dataCivil(segundo),
		}
		cabecalho := map[string]string{"Idempotency-Key": "serie-rollback"}

		instalarFalhaNaSegundaOcorrenciaAgendaAdmin(t, a.pool, segundo)
		eventosAntes := contarEventosAgendaAdmin(t, a.pool)
		pedidosAntes := contarPedidosAgendaAdmin(t, a.pool)

		resp := requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost, caminhoDosEventosAgendaAdmin,
			escritaFalha, origemDaWeb, cookieAdmin, cabecalho)
		exigirErroAgendaAdmin(t, resp, http.StatusInternalServerError, "internal")

		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes {
			t.Fatalf("a falha da segunda ocorrência deixou %d evento(s) novo(s)", total-eventosAntes)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != pedidosAntes {
			t.Fatalf("a falha da segunda ocorrência consumiu o pedido (total %d, quer %d)", total, pedidosAntes)
		}
		lista, corpo := exigirListaAgendaAdmin(t, buscar(t, a.servidor, caminhoDaListaAgendaAdmin("masc_comp"), cookieAdmin))
		if bytes.Contains(corpo, []byte(escritaFalha.Titulo)) {
			t.Fatalf("a lista do admin expôs a série desfeita: %s", corpo)
		}
		for _, evento := range lista {
			if evento.Titulo == escritaFalha.Titulo {
				t.Fatalf("a série desfeita ficou visível: %+v", evento)
			}
		}

		removerFalhaNaSegundaOcorrenciaAgendaAdmin(t, a.pool)

		// A chave não foi consumida: o mesmo pedido pode ser refeito.
		eventos := criarEventoAgendaAdmin(t, a, cookieAdmin, "serie-rollback", escritaFalha)
		if len(eventos) != 2 {
			t.Fatalf("o retry depois do rollback devolveu %d ocorrência(s), quer 2", len(eventos))
		}
		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes+2 {
			t.Fatalf("o retry terminou com %d evento(s), quer %d", total, eventosAntes+2)
		}
	})
}

// TestAgendaAdminIdempotenciaSequencialEConcorrente cobre o reenvio depois
// da falha de rede, o conflito da mesma chave com outro conteúdo, a chave
// por conta e a corrida de publicações idênticas simultâneas.
func TestAgendaAdminIdempotenciaSequencialEConcorrente(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	adminA := a.criarContaDoTreino(t, "agenda.idem.a@siena.invalid", "admin", "active")
	adminB := a.criarContaDoTreino(t, "agenda.idem.b@siena.invalid", "admin", "active")
	cookieA := a.abrirSessao(t, adminA)
	cookieB := a.abrirSessao(t, adminB)

	primeiro := quintaDoTreino(t, 2)
	segundo := primeiro.AddDate(0, 0, 7)
	escrita := escritaAgendaAdmin{
		CategoriaID: "fem_base",
		Tipo:        "friendly",
		Titulo:      "Amistoso Repetido",
		Data:        dataCivil(primeiro),
		Hora:        horaCivil(primeiro),
		Local:       "Quadra Repetida",
		RepetirAte:  dataCivil(segundo),
	}
	cabecalho := map[string]string{"Idempotency-Key": "replay-da-publicacao"}

	t.Run("reenvio devolve a publicação original sem duplicar", func(t *testing.T) {
		originais := criarEventoAgendaAdmin(t, a, cookieA, "replay-da-publicacao", escrita)
		if len(originais) != 2 {
			t.Fatalf("a primeira publicação devolveu %d ocorrência(s), quer 2", len(originais))
		}
		eventosAntes := contarEventosAgendaAdmin(t, a.pool)
		pedidosAntes := contarPedidosAgendaAdmin(t, a.pool)

		replay, _ := exigirReplayAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor,
			http.MethodPost, caminhoDosEventosAgendaAdmin, escrita, origemDaWeb, cookieA, cabecalho))
		exigirMesmosIDsAgendaAdmin(t, idsDosEventosAgendaAdmin(originais), idsDosEventosAgendaAdmin(replay))
		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes {
			t.Fatalf("o reenvio gravou %d evento(s) novo(s)", total-eventosAntes)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != pedidosAntes {
			t.Fatalf("o reenvio gravou %d pedido(s) novo(s)", total-pedidosAntes)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 0 {
			t.Fatalf("publicação e reenvio geraram %d aviso(s), quer 0", total)
		}
	})

	t.Run("mesma chave com conteúdo diferente é conflito sem gravar", func(t *testing.T) {
		eventosAntes := contarEventosAgendaAdmin(t, a.pool)
		pedidosAntes := contarPedidosAgendaAdmin(t, a.pool)

		divergente := escrita
		divergente.Local = "Quadra Divergente"
		exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDosEventosAgendaAdmin, divergente, origemDaWeb, cookieA, cabecalho),
			http.StatusConflict, "")

		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes {
			t.Fatalf("o conflito de chave gravou %d evento(s) novo(s)", total-eventosAntes)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != pedidosAntes {
			t.Fatalf("o conflito de chave gravou %d pedido(s) novo(s)", total-pedidosAntes)
		}
		var localGravado string
		if err := a.pool.QueryRow(t.Context(), `
SELECT location FROM club_events WHERE title = $1 ORDER BY starts_at LIMIT 1`, escrita.Titulo).Scan(&localGravado); err != nil {
			t.Fatalf("reler o local depois do conflito: %v", err)
		}
		if localGravado != escrita.Local {
			t.Errorf("local depois do conflito = %q, quer %q preservado", localGravado, escrita.Local)
		}
	})

	t.Run("a mesma chave em outra conta é outra publicação", func(t *testing.T) {
		eventosAntes := contarEventosAgendaAdmin(t, a.pool)
		outra, _ := exigirCriacaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor,
			http.MethodPost, caminhoDosEventosAgendaAdmin, escrita, origemDaWeb, cookieB, cabecalho))
		if len(outra) != 2 {
			t.Fatalf("a outra conta devolveu %d ocorrência(s), quer 2", len(outra))
		}
		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes+2 {
			t.Fatalf("a chave por conta terminou com %d evento(s), quer %d", total, eventosAntes+2)
		}
		var colisao int
		if err := a.pool.QueryRow(t.Context(), `
SELECT count(*) FROM club_events WHERE title = $1`, escrita.Titulo).Scan(&colisao); err != nil {
			t.Fatalf("contar as ocorrências das duas contas: %v", err)
		}
		if colisao != 4 {
			t.Fatalf("ocorrências das duas contas = %d, quer 4 com IDs distintos", colisao)
		}
		if _, encontrada := eventoAgendaAdminPorID(outra, idsDosEventosAgendaAdmin(outra)[0]); !encontrada {
			t.Fatal("a outra conta não devolveu as próprias ocorrências")
		}
	})

	t.Run("publicações concorrentes com a mesma chave gravam uma série só", func(t *testing.T) {
		inicioConcorrente := quintaDoTreino(t, 5)
		escritaConcorrente := escritaAgendaAdmin{
			CategoriaID: "masc_base",
			Tipo:        "game",
			Titulo:      "Jogo Concorrente",
			Data:        dataCivil(inicioConcorrente),
			Hora:        horaCivil(inicioConcorrente),
			Local:       "Quadra Concorrente",
		}
		dados := montarCorpoAgendaAdmin(t, escritaConcorrente)
		cabecalhoConcorrente := map[string]string{"Idempotency-Key": "concorrente-da-publicacao"}
		eventosAntes := contarEventosAgendaAdmin(t, a.pool)
		pedidosAntes := contarPedidosAgendaAdmin(t, a.pool)

		const tentativas = 8
		statuses := make([]int, tentativas)
		corpos := make([][]byte, tentativas)
		var grupo sync.WaitGroup
		for i := 0; i < tentativas; i++ {
			grupo.Add(1)
			go func(indice int) {
				defer grupo.Done()
				status, corpo := executarRequisicaoAgendaAdmin(a.servidor, http.MethodPost,
					caminhoDosEventosAgendaAdmin, dados, cookieA, cabecalhoConcorrente)
				statuses[indice] = status
				corpos[indice] = corpo
			}(i)
		}
		grupo.Wait()

		var idsEsperados []string
		for indice := 0; indice < tentativas; indice++ {
			if statuses[indice] != http.StatusOK && statuses[indice] != http.StatusCreated {
				t.Fatalf("tentativa %d = status %d, quer 200/201 (corpo: %s)", indice, statuses[indice], corpos[indice])
			}
			eventos := decodificarEventosAgendaAdmin(t, corpos[indice])
			if len(eventos) != 1 {
				t.Fatalf("tentativa %d devolveu %d ocorrência(s), quer a mesma única", indice, len(eventos))
			}
			if idsEsperados == nil {
				idsEsperados = idsDosEventosAgendaAdmin(eventos)
			} else {
				exigirMesmosIDsAgendaAdmin(t, idsEsperados, idsDosEventosAgendaAdmin(eventos))
			}
		}
		if total := contarEventosAgendaAdmin(t, a.pool); total != eventosAntes+1 {
			t.Fatalf("a corrida de publicações gravou %d evento(s), quer exatamente 1 novo", total-eventosAntes)
		}
		if total := contarPedidosAgendaAdmin(t, a.pool); total != pedidosAntes+1 {
			t.Fatalf("a corrida de publicações gravou %d pedido(s), quer exatamente 1 novo", total-pedidosAntes)
		}
	})
}

// TestAgendaAdminLeituraRecorteDetalheEOrdem cobre a leitura do admin: lista
// vazia como [], recorte por categoria selecionada incluindo os gerais,
// "all" com todos, ordem por início/ID e detalhe com 404 fechado.
func TestAgendaAdminLeituraRecorteDetalheEOrdem(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.leitura.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	t.Run("lista vazia é envelope com [] e não null", func(t *testing.T) {
		eventos, corpo := exigirListaAgendaAdmin(t, buscar(t, a.servidor, caminhoDaListaAgendaAdmin("all"), cookieAdmin))
		if len(eventos) != 0 {
			t.Fatalf("a lista inicial devolveu %d evento(s), quer 0: %s", len(eventos), corpo)
		}
		if !bytes.Contains(corpo, []byte(`"eventos":[]`)) {
			t.Errorf("a lista vazia não trouxe \"eventos\":[]: %s", corpo)
		}
		if bytes.Contains(corpo, []byte(`"eventos":null`)) {
			t.Errorf("a lista vazia veio null: %s", corpo)
		}
	})

	base := quintaDoTreino(t, 2)
	geral := escritaAgendaAdmin{
		CategoriaID: "all", Tipo: "social", Titulo: "Evento Geral da Leitura",
		Data: dataCivil(base), Hora: horaCivil(base), Local: "Sede do Clube",
	}
	fem := escritaAgendaAdmin{
		CategoriaID: "fem_base", Tipo: "friendly", Titulo: "Amistoso da Leitura",
		Data: dataCivil(base.AddDate(0, 0, 2)), Hora: horaCivil(base.AddDate(0, 0, 2)), Local: "Ginásio Feminino",
	}
	masc := escritaAgendaAdmin{
		CategoriaID: "masc_comp", Tipo: "game", Titulo: "Jogo da Leitura",
		Data: dataCivil(base.AddDate(0, 0, 4)), Hora: horaCivil(base.AddDate(0, 0, 4)), Local: "Ginásio Masculino",
	}
	eventoGeral := criarEventoAgendaAdmin(t, a, cookieAdmin, "leitura-geral", geral)[0]
	eventoFem := criarEventoAgendaAdmin(t, a, cookieAdmin, "leitura-fem", fem)[0]
	eventoMasc := criarEventoAgendaAdmin(t, a, cookieAdmin, "leitura-masc", masc)[0]

	t.Run("recorte da categoria selecionada inclui os gerais e exclui as outras", func(t *testing.T) {
		casos := []struct {
			categoria string
			querIDs   []string
		}{
			{"fem_base", []string{eventoGeral.ID, eventoFem.ID}},
			{"masc_comp", []string{eventoGeral.ID, eventoMasc.ID}},
			{"masc_base", []string{eventoGeral.ID}},
			{"all", []string{eventoGeral.ID, eventoFem.ID, eventoMasc.ID}},
		}
		for _, caso := range casos {
			eventos, corpo := exigirListaAgendaAdmin(t, buscar(t, a.servidor, caminhoDaListaAgendaAdmin(caso.categoria), cookieAdmin))
			exigirMesmosIDsAgendaAdmin(t, caso.querIDs, idsDosEventosAgendaAdmin(eventos))
			conferirOrdemAgendaAdmin(t, "lista "+caso.categoria, eventos)
			if caso.categoria != "all" {
				// O evento da outra categoria não aparece nem como resíduo.
				proibido := eventoMasc.ID
				if caso.categoria == "masc_comp" {
					proibido = eventoFem.ID
				}
				if bytes.Contains(corpo, []byte(proibido)) {
					t.Errorf("a lista %s expôs o evento alheio %q: %s", caso.categoria, proibido, corpo)
				}
			}
		}

		// Sem category_id ou com slug desconhecido, a leitura é recusada.
		exigirErroAgendaAdmin(t, buscar(t, a.servidor, caminhoDosEventosAgendaAdmin, cookieAdmin),
			http.StatusBadRequest, "")
		exigirErroAgendaAdmin(t, buscar(t, a.servidor, caminhoDaListaAgendaAdmin("cat_inexistente"), cookieAdmin),
			http.StatusBadRequest, "")
	})

	t.Run("desempate pelo ID em horários iguais", func(t *testing.T) {
		mesmoInicio := base.AddDate(0, 0, -2)
		escritaA := fem
		escritaA.Titulo = "Empate A"
		escritaA.Data, escritaA.Hora = dataCivil(mesmoInicio), horaCivil(mesmoInicio)
		escritaB := masc
		escritaB.Titulo = "Empate B"
		escritaB.Data, escritaB.Hora = dataCivil(mesmoInicio), horaCivil(mesmoInicio)
		criarEventoAgendaAdmin(t, a, cookieAdmin, "leitura-empate-a", escritaA)
		criarEventoAgendaAdmin(t, a, cookieAdmin, "leitura-empate-b", escritaB)

		eventos, _ := exigirListaAgendaAdmin(t, buscar(t, a.servidor, caminhoDaListaAgendaAdmin("all"), cookieAdmin))
		conferirOrdemAgendaAdmin(t, "lista com empate", eventos)
	})

	t.Run("detalhe devolve o objeto e fecha o 404", func(t *testing.T) {
		detalhe, corpo := exigirEventoAgendaAdmin(t, buscar(t, a.servidor, caminhoDoEventoAgendaAdmin(eventoFem.ID), cookieAdmin), http.StatusOK)
		conferirEventoAgendaAdmin(t, "detalhe", detalhe, "fem_base", "friendly", fem.Titulo,
			base.AddDate(0, 0, 2), fem.Local, nil)
		conferirCanceladoAgendaAdmin(t, "detalhe", detalhe, corpo, false)

		detalheGeral, _ := exigirEventoAgendaAdmin(t, buscar(t, a.servidor, caminhoDoEventoAgendaAdmin(eventoGeral.ID), cookieAdmin), http.StatusOK)
		if detalheGeral.CategoriaID != "all" {
			t.Errorf("detalhe do geral: category_id = %q, quer all", detalheGeral.CategoriaID)
		}

		exigirErroAgendaAdmin(t, buscar(t, a.servidor, caminhoDoEventoAgendaAdmin(uuidDoEventoAgendaAdminInexistente), cookieAdmin),
			http.StatusNotFound, "not_found")
		exigirErroAgendaAdmin(t, buscar(t, a.servidor, caminhoDoEventoAgendaAdmin("nao-e-uuid"), cookieAdmin),
			http.StatusNotFound, "not_found")
	})
}

// TestAgendaAdminEdicaoUmaOcorrenciaRevisaoEAvisos cobre a edição por
// ocorrência de uma série: audiência preservada, demais ocorrências
// intactas, revisão otimista, gravação sem mudança sem revisão nem aviso,
// corpo fechado do PATCH e um aviso agenda_event por atleta ativo atingido.
func TestAgendaAdminEdicaoUmaOcorrenciaRevisaoEAvisos(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.edicao.admin@siena.invalid", "admin", "active")
	femA := a.criarAtletaDoTreino(t, "agenda.edicao.fema@siena.invalid", "Atleta A da Edição", "fem_base", "active", posicaoPadraoDoAtleta)
	femB := a.criarAtletaDoTreino(t, "agenda.edicao.femb@siena.invalid", "Atleta B da Edição", "fem_base", "active", posicaoPadraoDoAtleta)
	femPendente := a.criarAtletaDoTreino(t, "agenda.edicao.femp@siena.invalid", "Pendente da Edição", "fem_base", "pending_approval", posicaoPadraoDoAtleta)
	femRecusada := a.criarAtletaDoTreino(t, "agenda.edicao.femr@siena.invalid", "Recusada da Edição", "fem_base", "rejected", posicaoPadraoDoAtleta)
	masc := a.criarAtletaDoTreino(t, "agenda.edicao.masc@siena.invalid", "Atleta de Outra", "masc_comp", "active", posicaoPadraoDoAtleta)
	cookieAdmin := a.abrirSessao(t, admin)

	primeiro := quintaDoTreino(t, 2)
	segundo := primeiro.AddDate(0, 0, 7)
	terceiro := primeiro.AddDate(0, 0, 14)
	escritaSerie := escritaAgendaAdmin{
		CategoriaID: "fem_base",
		Tipo:        "friendly",
		Titulo:      "Amistoso da Série",
		Data:        dataCivil(primeiro),
		Hora:        horaCivil(primeiro),
		Local:       "Quadra Original",
		RepetirAte:  dataCivil(terceiro),
	}
	serie := criarEventoAgendaAdmin(t, a, cookieAdmin, "edicao-serie", escritaSerie)
	if len(serie) != 3 {
		t.Fatalf("a série da edição devolveu %d ocorrência(s), quer 3", len(serie))
	}
	ocorrencia1, _ := eventoAgendaAdminNoInstante(t, serie, primeiro)
	ocorrencia2, _ := eventoAgendaAdminNoInstante(t, serie, segundo)
	ocorrencia3, _ := eventoAgendaAdminNoInstante(t, serie, terceiro)
	if total := contarAvisosAgendaAdmin(t, a.pool); total != 0 {
		t.Fatalf("a publicação da série gerou %d aviso(s), quer 0", total)
	}

	// Nova data/local da segunda ocorrência: sexta às 20h no fuso do clube.
	novoInicio := time.Date(segundo.Year(), segundo.Month(), segundo.Day()+1, 20, 0, 0, 0, fusoDoClube)
	novaDescricao := "Concentração às 19h"
	edicao := montarEdicaoAgendaAdmin("game", "Amistoso Corrigido", novoInicio, "Ginásio Novo", novaDescricao, 1)

	t.Run("edição efetiva muda só a ocorrência e avisa os ativos da categoria", func(t *testing.T) {
		editada, corpo := exigirEventoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), edicao, origemDaWeb, cookieAdmin, nil), http.StatusOK)
		conferirEventoAgendaAdmin(t, "edição", editada, "fem_base", "game", "Amistoso Corrigido", novoInicio, "Ginásio Novo", &novaDescricao)
		if editada.Revisao != 2 {
			t.Errorf("revisão da edição = %d, quer 2", editada.Revisao)
		}
		conferirCanceladoAgendaAdmin(t, "edição", editada, corpo, false)
		if bytes.Contains(corpo, []byte(`"eventos"`)) {
			t.Errorf("o PATCH devolveu envelope de lista em vez do objeto: %s", corpo)
		}

		for _, vizinha := range []struct {
			id     string
			inicio time.Time
		}{{ocorrencia1.ID, primeiro}, {ocorrencia3.ID, terceiro}} {
			gravada := lerEventoAgendaAdminBanco(t, a.pool, vizinha.id)
			if gravada.Titulo != escritaSerie.Titulo || gravada.Local != escritaSerie.Local ||
				gravada.Revisao != 1 || !gravada.Inicio.Equal(vizinha.inicio.UTC()) || gravada.Cancelado.Valid {
				t.Errorf("a edição alterou a vizinha %q: %+v", vizinha.id, gravada)
			}
		}
		gravada2 := lerEventoAgendaAdminBanco(t, a.pool, ocorrencia2.ID)
		if !gravada2.Categoria.Valid || gravada2.Categoria.String != "fem_base" {
			t.Errorf("audiência depois da edição = %v, quer fem_base preservada", gravada2.Categoria)
		}

		for nome, atleta := range map[string]contaSintetica{"femA": femA, "femB": femB} {
			avisos := avisosAgendaAdminDoDestinatario(t, a.pool, atleta.ID)
			if len(avisos) != 1 {
				t.Fatalf("%s: avisos da edição = %d, quer 1", nome, len(avisos))
			}
			exigirAvisosDoEventoAgendaAdmin(t, "edição/"+nome, avisos, "fem_base", ocorrencia2.ID, 2)
		}
		for nome, atleta := range map[string]contaSintetica{"pendente": femPendente, "recusada": femRecusada, "outra categoria": masc} {
			if avisos := avisosAgendaAdminDoDestinatario(t, a.pool, atleta.ID); len(avisos) != 0 {
				t.Errorf("%s: recebeu %d aviso(s) da edição, quer 0", nome, len(avisos))
			}
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 2 {
			t.Fatalf("avisos agenda_event no banco = %d, quer só os 2 da edição", total)
		}
	})

	t.Run("gravação sem mudança mantém a revisão e não avisa", func(t *testing.T) {
		semMudanca := edicaoAtualAgendaAdmin(t, a, cookieAdmin, ocorrencia2.ID)
		inalterada, _ := exigirEventoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), semMudanca, origemDaWeb, cookieAdmin, nil), http.StatusOK)
		if inalterada.Revisao != 2 {
			t.Errorf("revisão depois da gravação sem mudança = %d, quer 2 preservada", inalterada.Revisao)
		}
		if gravada := lerEventoAgendaAdminBanco(t, a.pool, ocorrencia2.ID); gravada.Revisao != 2 {
			t.Errorf("revisão no banco depois da gravação sem mudança = %d, quer 2", gravada.Revisao)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 2 {
			t.Errorf("a gravação sem mudança gerou avisos: total %d, quer 2", total)
		}
	})

	t.Run("revisão velha, revisão ausente e corpo fechado não alteram nada", func(t *testing.T) {
		atual := edicaoAtualAgendaAdmin(t, a, cookieAdmin, ocorrencia2.ID)

		obsoleta := map[string]any{}
		for chave, valor := range atual {
			obsoleta[chave] = valor
		}
		obsoleta["local"] = "Ginásio do Conflito"
		obsoleta["revisao"] = 1
		exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), obsoleta, origemDaWeb, cookieAdmin, nil),
			http.StatusConflict, "")

		semRevisao := map[string]any{}
		for chave, valor := range atual {
			if chave != "revisao" {
				semRevisao[chave] = valor
			}
		}
		exigirRejeicaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), semRevisao, origemDaWeb, cookieAdmin, nil))

		comCategoria := map[string]any{}
		for chave, valor := range atual {
			comCategoria[chave] = valor
		}
		comCategoria["category_id"] = "masc_comp"
		exigirRejeicaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), comCategoria, origemDaWeb, cookieAdmin, nil))

		comRepeticao := map[string]any{}
		for chave, valor := range atual {
			comRepeticao[chave] = valor
		}
		comRepeticao["repetir_ate"] = dataCivil(terceiro)
		exigirRejeicaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), comRepeticao, origemDaWeb, cookieAdmin, nil))

		invalida := map[string]any{}
		for chave, valor := range atual {
			invalida[chave] = valor
		}
		invalida["titulo"] = "   "
		exigirRejeicaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), invalida, origemDaWeb, cookieAdmin, nil))

		gravada := lerEventoAgendaAdminBanco(t, a.pool, ocorrencia2.ID)
		if gravada.Local != "Ginásio Novo" || gravada.Titulo != "Amistoso Corrigido" || gravada.Revisao != 2 {
			t.Fatalf("as recusas de edição alteraram a ocorrência: %+v", gravada)
		}
		if !gravada.Categoria.Valid || gravada.Categoria.String != "fem_base" {
			t.Fatalf("o PATCH com category_id mudou a audiência: %v", gravada.Categoria)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 2 {
			t.Fatalf("as recusas de edição geraram avisos: total %d, quer 2", total)
		}

		exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(uuidDoEventoAgendaAdminInexistente), atual, origemDaWeb, cookieAdmin, nil),
			http.StatusNotFound, "not_found")
		exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin("nao-e-uuid"), atual, origemDaWeb, cookieAdmin, nil),
			http.StatusNotFound, "not_found")
	})

	t.Run("limpar a descrição é edição efetiva com nova revisão e aviso", func(t *testing.T) {
		atual := edicaoAtualAgendaAdmin(t, a, cookieAdmin, ocorrencia2.ID)
		atual["descricao"] = ""
		limpa, _ := exigirEventoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), atual, origemDaWeb, cookieAdmin, nil), http.StatusOK)
		if limpa.Revisao != 3 || limpa.Descricao != nil {
			t.Errorf("edição que limpa a descrição = revisão %d descricao %v, quer 3/null", limpa.Revisao, limpa.Descricao)
		}
		if gravada := lerEventoAgendaAdminBanco(t, a.pool, ocorrencia2.ID); gravada.Descricao.Valid || gravada.Revisao != 3 {
			t.Fatalf("banco depois de limpar a descrição: %+v, quer nula/revisão 3", gravada)
		}
		if avisos := avisosAgendaAdminDoDestinatario(t, a.pool, femA.ID); len(avisos) != 2 {
			t.Errorf("avisos da femA depois da limpeza = %d, quer 2 (revisões 2 e 3)", len(avisos))
		}
	})
}

// TestAgendaAdminEdicaoGeralRecorteDosAvisos cobre a edição de evento para
// todas as categorias: audiência geral preservada no banco e um aviso por
// atleta ativo das quatro categorias, cada um gravado na categoria vigente
// do destinatário.
func TestAgendaAdminEdicaoGeralRecorteDosAvisos(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.geral.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	atletasPorCategoria := make(map[string]contaSintetica)
	for _, categoria := range []string{"fem_base", "fem_comp", "masc_base", "masc_comp"} {
		atletasPorCategoria[categoria] = a.criarAtletaDoTreino(t,
			"agenda.geral."+categoria+"@siena.invalid", "Atleta "+categoria, categoria, "active", posicaoPadraoDoAtleta)
	}
	pendente := a.criarAtletaDoTreino(t, "agenda.geral.pendente@siena.invalid", "Pendente Geral", "fem_base", "pending_approval", posicaoPadraoDoAtleta)

	inicio := quintaDoTreino(t, 3)
	geral := escritaAgendaAdmin{
		CategoriaID: "all",
		Tipo:        "social",
		Titulo:      "Confraternização Geral",
		Data:        dataCivil(inicio),
		Hora:        horaCivil(inicio),
		Local:       "Sede Original",
	}
	criado := criarEventoAgendaAdmin(t, a, cookieAdmin, "geral-editavel", geral)[0]

	edicao := montarEdicaoAgendaAdmin("social", geral.Titulo, inicio, "Sede Nova", "", 1)
	editada, _ := exigirEventoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
		caminhoDoEventoAgendaAdmin(criado.ID), edicao, origemDaWeb, cookieAdmin, nil), http.StatusOK)
	if editada.CategoriaID != "all" || editada.Revisao != 2 {
		t.Fatalf("edição do geral = category_id %q revisão %d, quer all/2", editada.CategoriaID, editada.Revisao)
	}
	if gravada := lerEventoAgendaAdminBanco(t, a.pool, criado.ID); gravada.Categoria.Valid {
		t.Fatalf("a edição restringiu a audiência geral: category_id = %q, quer NULL", gravada.Categoria.String)
	}

	for categoria, atleta := range atletasPorCategoria {
		avisos := avisosAgendaAdminDoDestinatario(t, a.pool, atleta.ID)
		if len(avisos) != 1 {
			t.Fatalf("%s: avisos da edição geral = %d, quer 1", categoria, len(avisos))
		}
		exigirAvisosDoEventoAgendaAdmin(t, "edição geral/"+categoria, avisos, categoria, criado.ID, 2)
	}
	if avisos := avisosAgendaAdminDoDestinatario(t, a.pool, pendente.ID); len(avisos) != 0 {
		t.Errorf("a pendente recebeu %d aviso(s) da edição geral, quer 0", len(avisos))
	}
	if total := contarAvisosAgendaAdmin(t, a.pool); total != 4 {
		t.Fatalf("avisos da edição geral = %d, quer 1 por categoria ativa", total)
	}

	// Reenviar a mesma edição com a revisão já consumida é conflito e não
	// duplica aviso nenhum.
	exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
		caminhoDoEventoAgendaAdmin(criado.ID), edicao, origemDaWeb, cookieAdmin, nil),
		http.StatusConflict, "")
	if total := contarAvisosAgendaAdmin(t, a.pool); total != 4 {
		t.Errorf("o reenvio da edição gerou avisos: total %d, quer 4", total)
	}
}

// TestAgendaAdminCancelamento cobre o cancelamento confirmado de uma
// ocorrência da série: visível no admin, avisos da audiência, revisão
// otimista e encerramento de novas mutações sobre a ocorrência.
func TestAgendaAdminCancelamento(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.cancel.admin@siena.invalid", "admin", "active")
	femA := a.criarAtletaDoTreino(t, "agenda.cancel.fema@siena.invalid", "Atleta A do Cancelamento", "fem_base", "active", posicaoPadraoDoAtleta)
	femB := a.criarAtletaDoTreino(t, "agenda.cancel.femb@siena.invalid", "Atleta B do Cancelamento", "fem_base", "active", posicaoPadraoDoAtleta)
	femPendente := a.criarAtletaDoTreino(t, "agenda.cancel.pendente@siena.invalid", "Pendente do Cancelamento", "fem_base", "pending_approval", posicaoPadraoDoAtleta)
	masc := a.criarAtletaDoTreino(t, "agenda.cancel.masc@siena.invalid", "Atleta de Outra", "masc_comp", "active", posicaoPadraoDoAtleta)
	cookieAdmin := a.abrirSessao(t, admin)

	primeiro := quintaDoTreino(t, 2)
	segundo := primeiro.AddDate(0, 0, 7)
	terceiro := primeiro.AddDate(0, 0, 14)
	serie := criarEventoAgendaAdmin(t, a, cookieAdmin, "cancelamento-serie", escritaAgendaAdmin{
		CategoriaID: "fem_base",
		Tipo:        "game",
		Titulo:      "Jogo da Série Cancelável",
		Data:        dataCivil(primeiro),
		Hora:        horaCivil(primeiro),
		Local:       "Quadra do Cancelamento",
		RepetirAte:  dataCivil(terceiro),
	})
	if len(serie) != 3 {
		t.Fatalf("a série do cancelamento devolveu %d ocorrência(s), quer 3", len(serie))
	}
	ocorrencia1, _ := eventoAgendaAdminNoInstante(t, serie, primeiro)
	ocorrencia2, _ := eventoAgendaAdminNoInstante(t, serie, segundo)
	ocorrencia3, _ := eventoAgendaAdminNoInstante(t, serie, terceiro)

	t.Run("revisão velha ou ausente não cancela nem avisa", func(t *testing.T) {
		exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDoCancelamentoAgendaAdmin(ocorrencia2.ID), map[string]any{"revisao": 99}, origemDaWeb, cookieAdmin, nil),
			http.StatusConflict, "")
		exigirRejeicaoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDoCancelamentoAgendaAdmin(ocorrencia2.ID), map[string]any{}, origemDaWeb, cookieAdmin, nil))
		exigirRejeicaoAgendaAdmin(t, requisitarCorpoCruAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDoCancelamentoAgendaAdmin(ocorrencia2.ID), `{"revisao":null}`, origemDaWeb, cookieAdmin, nil))
		exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDoCancelamentoAgendaAdmin(uuidDoEventoAgendaAdminInexistente), map[string]any{"revisao": 1}, origemDaWeb, cookieAdmin, nil),
			http.StatusNotFound, "not_found")

		gravada := lerEventoAgendaAdminBanco(t, a.pool, ocorrencia2.ID)
		if gravada.Revisao != 1 || gravada.Cancelado.Valid {
			t.Fatalf("as recusas de cancelamento alteraram a ocorrência: %+v", gravada)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 0 {
			t.Fatalf("as recusas de cancelamento geraram %d aviso(s)", total)
		}
	})

	var canceladaEmBanco sql.NullTime
	t.Run("cancelamento confirmado marca a ocorrência e avisa a audiência", func(t *testing.T) {
		cancelado, corpo := exigirEventoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDoCancelamentoAgendaAdmin(ocorrencia2.ID), map[string]any{"revisao": 1}, origemDaWeb, cookieAdmin, nil), http.StatusOK)
		conferirEventoAgendaAdmin(t, "cancelamento", cancelado, "fem_base", "game", "Jogo da Série Cancelável", segundo, "Quadra do Cancelamento", nil)
		if cancelado.Revisao != 2 {
			t.Errorf("revisão do cancelamento = %d, quer 2", cancelado.Revisao)
		}
		conferirCanceladoAgendaAdmin(t, "cancelamento", cancelado, corpo, true)
		if bytes.Contains(corpo, []byte(`"eventos"`)) {
			t.Errorf("o cancelamento devolveu envelope de lista em vez do objeto: %s", corpo)
		}

		gravada := lerEventoAgendaAdminBanco(t, a.pool, ocorrencia2.ID)
		if !gravada.Cancelado.Valid || gravada.Revisao != 2 {
			t.Fatalf("banco depois do cancelamento: %+v, quer cancelado/revisão 2", gravada)
		}
		canceladaEmBanco = gravada.Cancelado

		for _, vizinha := range []string{ocorrencia1.ID, ocorrencia3.ID} {
			irma := lerEventoAgendaAdminBanco(t, a.pool, vizinha)
			if irma.Cancelado.Valid || irma.Revisao != 1 {
				t.Errorf("o cancelamento atingiu a vizinha %q: %+v", vizinha, irma)
			}
		}

		for nome, atleta := range map[string]contaSintetica{"femA": femA, "femB": femB} {
			avisos := avisosAgendaAdminDoDestinatario(t, a.pool, atleta.ID)
			if len(avisos) != 1 {
				t.Fatalf("%s: avisos do cancelamento = %d, quer 1", nome, len(avisos))
			}
			exigirAvisosDoEventoAgendaAdmin(t, "cancelamento/"+nome, avisos, "fem_base", ocorrencia2.ID, 2)
		}
		for nome, atleta := range map[string]contaSintetica{"pendente": femPendente, "outra categoria": masc} {
			if avisos := avisosAgendaAdminDoDestinatario(t, a.pool, atleta.ID); len(avisos) != 0 {
				t.Errorf("%s: recebeu %d aviso(s) do cancelamento, quer 0", nome, len(avisos))
			}
		}
	})

	t.Run("gestão mostra a cancelada marcada e as irmãs vigentes", func(t *testing.T) {
		eventos, _ := exigirListaAgendaAdmin(t, buscar(t, a.servidor, caminhoDaListaAgendaAdmin("fem_base"), cookieAdmin))
		marcada, encontrada := eventoAgendaAdminPorID(eventos, ocorrencia2.ID)
		if !encontrada || marcada.CanceladoEm == nil {
			t.Fatalf("a gestão não mostrou a ocorrência cancelada marcada: %+v", eventos)
		}
		detalhe, corpo := exigirEventoAgendaAdmin(t, buscar(t, a.servidor, caminhoDoEventoAgendaAdmin(ocorrencia2.ID), cookieAdmin), http.StatusOK)
		conferirCanceladoAgendaAdmin(t, "detalhe da cancelada", detalhe, corpo, true)
	})

	t.Run("repetir o cancelamento e editar a cancelada são recusados sem tocar o estado", func(t *testing.T) {
		// Com a revisão vigente e com a velha: nenhum dos dois muda o
		// instante de cancelamento, a revisão ou os avisos.
		resp := requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDoCancelamentoAgendaAdmin(ocorrencia2.ID), map[string]any{"revisao": 2}, origemDaWeb, cookieAdmin, nil)
		exigirStatusAceito(t, resp, http.StatusConflict, http.StatusUnprocessableEntity)
		exigirErroAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPost,
			caminhoDoCancelamentoAgendaAdmin(ocorrencia2.ID), map[string]any{"revisao": 1}, origemDaWeb, cookieAdmin, nil),
			http.StatusConflict, "")

		atual := edicaoAtualAgendaAdmin(t, a, cookieAdmin, ocorrencia2.ID)
		atual["local"] = "Quadra Pós-Cancelamento"
		resp = requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
			caminhoDoEventoAgendaAdmin(ocorrencia2.ID), atual, origemDaWeb, cookieAdmin, nil)
		exigirStatusAceito(t, resp, http.StatusForbidden, http.StatusConflict, http.StatusUnprocessableEntity)

		gravada := lerEventoAgendaAdminBanco(t, a.pool, ocorrencia2.ID)
		if !gravada.Cancelado.Valid || !gravada.Cancelado.Time.Equal(canceladaEmBanco.Time) || gravada.Revisao != 2 {
			t.Fatalf("as recusas pós-cancelamento mexeram no estado: %+v", gravada)
		}
		if gravada.Local == "Quadra Pós-Cancelamento" {
			t.Fatalf("a edição sobre a cancelada foi gravada: %+v", gravada)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 2 {
			t.Fatalf("as recusas pós-cancelamento geraram avisos: total %d, quer 2", total)
		}
	})
}

// TestAgendaAdminConcorrenciaEdicaoCancelamentoEEdicoes disputa a mesma
// revisão entre mutações simultâneas: exatamente uma vence, as demais
// recebem 409, o banco fica com o estado do vencedor e só os avisos do
// vencedor existem.
func TestAgendaAdminConcorrenciaEdicaoCancelamentoEEdicoes(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.disputa.admin@siena.invalid", "admin", "active")
	femA := a.criarAtletaDoTreino(t, "agenda.disputa.fema@siena.invalid", "Atleta A da Disputa", "fem_base", "active", posicaoPadraoDoAtleta)
	femB := a.criarAtletaDoTreino(t, "agenda.disputa.femb@siena.invalid", "Atleta B da Disputa", "fem_base", "active", posicaoPadraoDoAtleta)
	cookieAdmin := a.abrirSessao(t, admin)

	// O *testing.T do subtest entra por parâmetro: falhas do helper têm de
	// ser reportadas no subtest que chamou, nunca no teste pai.
	criarSimples := func(t *testing.T, titulo, chave string) eventoAgendaAdmin {
		t.Helper()
		inicio := quintaDoTreino(t, 2)
		return criarEventoAgendaAdmin(t, a, cookieAdmin, chave, escritaAgendaAdmin{
			CategoriaID: "fem_base",
			Tipo:        "friendly",
			Titulo:      titulo,
			Data:        dataCivil(inicio),
			Hora:        horaCivil(inicio),
			Local:       "Quadra da Disputa",
		})[0]
	}

	t.Run("edição contra cancelamento com a mesma revisão: um vencedor", func(t *testing.T) {
		evento := criarSimples(t, "Evento da Disputa", "disputa-edicao-cancelamento")
		inicioCivil := quintaDoTreino(t, 2)
		corpoEdicao := montarCorpoAgendaAdmin(t, montarEdicaoAgendaAdmin("friendly", evento.Titulo, inicioCivil, "Quadra Vencedora da Edição", "", 1))
		corpoCancelamento := montarCorpoAgendaAdmin(t, map[string]any{"revisao": 1})

		type resultado struct {
			acao   string
			status int
			corpo  []byte
		}
		resultados := make([]resultado, 2)
		var grupo sync.WaitGroup
		grupo.Add(2)
		go func() {
			defer grupo.Done()
			status, corpo := executarRequisicaoAgendaAdmin(a.servidor, http.MethodPatch,
				caminhoDoEventoAgendaAdmin(evento.ID), corpoEdicao, cookieAdmin, nil)
			resultados[0] = resultado{acao: "edicao", status: status, corpo: corpo}
		}()
		go func() {
			defer grupo.Done()
			status, corpo := executarRequisicaoAgendaAdmin(a.servidor, http.MethodPost,
				caminhoDoCancelamentoAgendaAdmin(evento.ID), corpoCancelamento, cookieAdmin, nil)
			resultados[1] = resultado{acao: "cancelamento", status: status, corpo: corpo}
		}()
		grupo.Wait()

		vencedores := 0
		conflitos := 0
		var acaoVencedora string
		var corpoVencedor []byte
		for _, resultado := range resultados {
			switch resultado.status {
			case http.StatusOK:
				vencedores++
				acaoVencedora = resultado.acao
				corpoVencedor = resultado.corpo
			case http.StatusConflict:
				conflitos++
			default:
				t.Fatalf("%s = status %d, quer 200 para a vencedora e 409 para a outra (corpo: %s)", resultado.acao, resultado.status, resultado.corpo)
			}
		}
		if vencedores != 1 || conflitos != 1 {
			t.Fatalf("vencedores = %d, conflitos = %d, quer 1 e 1", vencedores, conflitos)
		}

		vencedor := decodificarCorpo[eventoAgendaAdmin](t, corpoVencedor)
		gravado := lerEventoAgendaAdminBanco(t, a.pool, evento.ID)
		if gravado.Revisao != 2 {
			t.Fatalf("revisão depois da disputa = %d, quer 2 (uma mutação)", gravado.Revisao)
		}
		switch acaoVencedora {
		case "edicao":
			if gravado.Cancelado.Valid || gravado.Local != "Quadra Vencedora da Edição" {
				t.Fatalf("a edição venceu a disputa mas o banco é %+v", gravado)
			}
			if vencedor.CanceladoEm != nil {
				t.Fatalf("a resposta da edição vencedora veio cancelada: %+v", vencedor)
			}
		case "cancelamento":
			if !gravado.Cancelado.Valid || gravado.Local != "Quadra da Disputa" {
				t.Fatalf("o cancelamento venceu a disputa mas o banco é %+v", gravado)
			}
			if vencedor.CanceladoEm == nil {
				t.Fatalf("a resposta do cancelamento vencedor não veio cancelada: %+v", vencedor)
			}
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != 2 {
			t.Fatalf("avisos depois da disputa = %d, quer só os 2 do vencedor (um por atleta ativo)", total)
		}
		for _, atleta := range []contaSintetica{femA, femB} {
			avisos := avisosAgendaAdminDoDestinatario(t, a.pool, atleta.ID)
			if len(avisos) != 1 {
				t.Fatalf("destinatário %q com %d aviso(s) depois da disputa, quer 1 do vencedor", atleta.ID, len(avisos))
			}
			exigirAvisosDoEventoAgendaAdmin(t, "disputa", avisos, "fem_base", evento.ID, 2)
		}
	})

	t.Run("edições concorrentes com a mesma revisão: uma vencedora", func(t *testing.T) {
		evento := criarSimples(t, "Evento das Edições", "disputa-edicoes")
		inicioCivil := quintaDoTreino(t, 2)
		avisosAntes := contarAvisosAgendaAdmin(t, a.pool)

		const tentativas = 6
		statuses := make([]int, tentativas)
		corpos := make([][]byte, tentativas)
		var grupo sync.WaitGroup
		for i := 0; i < tentativas; i++ {
			corpo := montarCorpoAgendaAdmin(t, montarEdicaoAgendaAdmin("friendly", evento.Titulo, inicioCivil,
				"Quadra Concorrente "+strconv.Itoa(i), "", 1))
			grupo.Add(1)
			go func(indice int, dados []byte) {
				defer grupo.Done()
				status, resposta := executarRequisicaoAgendaAdmin(a.servidor, http.MethodPatch,
					caminhoDoEventoAgendaAdmin(evento.ID), dados, cookieAdmin, nil)
				statuses[indice] = status
				corpos[indice] = resposta
			}(i, corpo)
		}
		grupo.Wait()

		vencedores := 0
		var localVencedor string
		for indice := 0; indice < tentativas; indice++ {
			switch statuses[indice] {
			case http.StatusOK:
				vencedores++
				localVencedor = decodificarCorpo[eventoAgendaAdmin](t, corpos[indice]).Local
			case http.StatusConflict:
			default:
				t.Fatalf("edição %d = status %d, quer 200/409 (corpo: %s)", indice, statuses[indice], corpos[indice])
			}
		}
		if vencedores != 1 {
			t.Fatalf("edições vencedoras = %d, quer exatamente 1", vencedores)
		}
		gravado := lerEventoAgendaAdminBanco(t, a.pool, evento.ID)
		if gravado.Revisao != 2 || gravado.Local != localVencedor {
			t.Fatalf("banco depois das edições concorrentes = %+v, quer revisão 2 no local vencedor %q", gravado, localVencedor)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != avisosAntes+2 {
			t.Fatalf("avisos das edições concorrentes = %d novos, quer só os 2 do vencedor", total-avisosAntes)
		}
	})

	t.Run("cancelamentos concorrentes: um vencedor e um conjunto de avisos", func(t *testing.T) {
		evento := criarSimples(t, "Evento dos Cancelamentos", "disputa-cancelamentos")
		corpo := montarCorpoAgendaAdmin(t, map[string]any{"revisao": 1})
		avisosAntes := contarAvisosAgendaAdmin(t, a.pool)

		const tentativas = 4
		statuses := make([]int, tentativas)
		var grupo sync.WaitGroup
		for i := 0; i < tentativas; i++ {
			grupo.Add(1)
			go func(indice int) {
				defer grupo.Done()
				status, _ := executarRequisicaoAgendaAdmin(a.servidor, http.MethodPost,
					caminhoDoCancelamentoAgendaAdmin(evento.ID), corpo, cookieAdmin, nil)
				statuses[indice] = status
			}(i)
		}
		grupo.Wait()

		vencedores := 0
		for indice, status := range statuses {
			switch status {
			case http.StatusOK:
				vencedores++
			case http.StatusConflict, http.StatusUnprocessableEntity:
			default:
				t.Fatalf("cancelamento %d = status %d, quer 200 ou recusa da revisão já consumida", indice, status)
			}
		}
		if vencedores != 1 {
			t.Fatalf("cancelamentos vencedores = %d, quer exatamente 1", vencedores)
		}
		gravado := lerEventoAgendaAdminBanco(t, a.pool, evento.ID)
		if gravado.Revisao != 2 || !gravado.Cancelado.Valid {
			t.Fatalf("banco depois dos cancelamentos concorrentes = %+v, quer revisão 2 cancelado", gravado)
		}
		if total := contarAvisosAgendaAdmin(t, a.pool); total != avisosAntes+2 {
			t.Fatalf("avisos dos cancelamentos concorrentes = %d novos, quer só os 2 do vencedor", total-avisosAntes)
		}
	})
}

// TestAgendaAdminRollbackQuandoOAvisoFalha cobre o cenário "Falha ao
// registrar o aviso" em nível HTTP: com o insert de notifications derrubado
// por trigger, a edição responde 500, a ocorrência mantém título e revisão
// e nenhum aviso fica; sem o trigger, a mesma edição (mesma revisão) grava
// e avisa uma vez por atleta atingido, sem Web Push.
func TestAgendaAdminRollbackQuandoOAvisoFalha(t *testing.T) {
	a := novoAmbienteAgendaAdmin(t)

	admin := a.criarContaDoTreino(t, "agenda.rollback.admin@siena.invalid", "admin", "active")
	fem := a.criarAtletaDoTreino(t, "agenda.rollback.fem@siena.invalid", "Atleta do Rollback", "fem_base", "active", posicaoPadraoDoAtleta)
	masc := a.criarAtletaDoTreino(t, "agenda.rollback.masc@siena.invalid", "Atleta de Outra", "masc_comp", "active", posicaoPadraoDoAtleta)
	cookieAdmin := a.abrirSessao(t, admin)

	inicio := quintaDoTreino(t, 2)
	criado := criarEventoAgendaAdmin(t, a, cookieAdmin, "rollback-aviso", escritaAgendaAdmin{
		CategoriaID: "fem_base",
		Tipo:        "friendly",
		Titulo:      "Amistoso do Rollback",
		Data:        dataCivil(inicio),
		Hora:        horaCivil(inicio),
		Local:       "Quadra Original",
	})[0]

	edicao := montarEdicaoAgendaAdmin("friendly", criado.Titulo, inicio, "Quadra Nova", "", 1)

	instalarFalhaNoAvisoAgendaAdmin(t, a.pool)
	defer removerFalhaNoAvisoAgendaAdmin(t, a.pool)

	resp := requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
		caminhoDoEventoAgendaAdmin(criado.ID), edicao, origemDaWeb, cookieAdmin, nil)
	exigirErroAgendaAdmin(t, resp, http.StatusInternalServerError, "internal")

	gravado := lerEventoAgendaAdminBanco(t, a.pool, criado.ID)
	if gravado.Titulo != criado.Titulo || gravado.Local != "Quadra Original" || gravado.Revisao != 1 {
		t.Fatalf("a falha do aviso alterou a ocorrência: %+v", gravado)
	}
	if total := contarAvisosAgendaAdmin(t, a.pool); total != 0 {
		t.Fatalf("a falha do aviso deixou %d aviso(s) gravado(s)", total)
	}
	detalhe, _ := exigirEventoAgendaAdmin(t, buscar(t, a.servidor, caminhoDoEventoAgendaAdmin(criado.ID), cookieAdmin), http.StatusOK)
	if detalhe.Local != "Quadra Original" || detalhe.Revisao != 1 {
		t.Fatalf("o detalhe depois do rollback = %+v, quer o original na revisão 1", detalhe)
	}

	removerFalhaNoAvisoAgendaAdmin(t, a.pool)

	editada, _ := exigirEventoAgendaAdmin(t, requisitarEventoAgendaAdmin(t, a.servidor, http.MethodPatch,
		caminhoDoEventoAgendaAdmin(criado.ID), edicao, origemDaWeb, cookieAdmin, nil), http.StatusOK)
	if editada.Revisao != 2 || editada.Local != "Quadra Nova" {
		t.Fatalf("a edição refeita = %+v, quer revisão 2 na Quadra Nova", editada)
	}
	avisos := avisosAgendaAdminDoDestinatario(t, a.pool, fem.ID)
	if len(avisos) != 1 {
		t.Fatalf("avisos da edição refeita para a atleta = %d, quer 1", len(avisos))
	}
	exigirAvisosDoEventoAgendaAdmin(t, "rollback/retry", avisos, "fem_base", criado.ID, 2)
	if avisosMasc := avisosAgendaAdminDoDestinatario(t, a.pool, masc.ID); len(avisosMasc) != 0 {
		t.Errorf("a atleta de outra categoria recebeu %d aviso(s), quer 0", len(avisosMasc))
	}

	var entregas int
	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM push_deliveries`).Scan(&entregas); err != nil {
		t.Fatalf("contar as entregas push: %v", err)
	}
	if entregas != 0 {
		t.Errorf("a edição enfileirou %d entrega(s) Web Push, quer 0 (só A21)", entregas)
	}
}
