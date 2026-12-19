package httpapi_test

// Testes do contrato HTTP da leitura da Agenda do atleta (change agenda,
// tarefa 3.1; A09, A10 e o card Agenda da Home): calendário mensal com as
// três origens, próximos itens, detalhe de evento e aniversários,
// exercitados pelo roteador real com sessão de teste e PostgreSQL
// descartável. Os helpers de ambiente, contas, treinos e etapas são os de
// treinos*_test.go, etapas_test.go, convocacao_test.go e clube_test.go
// deste pacote, sem duplicar harness. Nenhum símbolo futuro do pacote
// agenda é referenciado: sem SIENA_TEST_DATABASE_URL o dbtest pula antes
// de qualquer acesso à rota e o gate de compilação fica verde; com o
// banco, o vermelho esperado é a rota/comportamento ainda ausentes (404).
//
// CONTRATO HTTP CONGELADO, esperado da implementação (3.2)
//
// Rotas (todas privadas, Cache-Control: no-store, erro no envelope único
// {"error":{"code","message"}}, reservadas ao atleta ativo pela sessão —
// sem sessão 401 unauthorized; admin, coach e atleta pendente/recusado
// 403 forbidden):
//
//   - GET /api/atleta/agenda/itens?mes=AAAA-MM
//     -> 200 {"mes":"AAAA-MM","itens":[{...}]}
//
//     Sem mes, o mês corrente no relógio do servidor em
//     America/Sao_Paulo. Mes malformado (fora de AAAA-MM ou mês fora de
//     01–12) responde 400 invalid_request. A janela é o mês civil do
//     clube semiaberta [dia 1 às 00:00, dia 1 do mês seguinte às 00:00)
//     em America/Sao_Paulo. Cada item tem exatamente os campos
//     {origem,id,tipo,titulo,inicio,local,destino}, com origem
//     "evento"|"treino"|"liga", inicio em RFC3339 e destino interno
//     resolvido no servidor: evento -> "/agenda?evento=<uuid>", treino
//     -> "/treino?treino=<uuid>", liga -> "/convocacoes?etapa=<uuid>".
//     O campo tipo é o slug B08 do evento ("game"|"friendly"|"tryout"|
//     "social") para origem evento, "treino" para treino e
//     "competicao" para liga. Entram somente eventos vigentes (não
//     cancelados) da categoria da sessão ou gerais (category_id nulo),
//     treinos da própria categoria e etapas não canceladas da própria
//     categoria; a categoria sai da ficha da sessão e qualquer
//     categoria enviada pelo cliente é ignorada. A ordem é início,
//     origem (string crescente: evento < liga < treino) e UUID.
//     Lista vazia chega como [] (nunca null).
//
//   - GET /api/atleta/agenda/proximos
//     -> 200 {"itens":[{...}]} no contrato de CardDaAgenda: cada item
//     tem exatamente {id,tipo,titulo,inicio,local,destino}, com tipo
//     "evento" para o evento do clube, "competicao" para a etapa de
//     liga e "treino" para o treino, destino nos mesmos moldes acima.
//     Somente itens com início estritamente futuro em relação ao
//     relógio da API, no mesmo recorte da sessão, no máximo três no
//     total (3 por origem antes de combinar), na mesma ordem do
//     calendário. Sem elegíveis, {"itens":[]}.
//
//   - GET /api/atleta/agenda/eventos/{id}
//     -> 200 {"id","tipo","titulo","inicio","local","descricao"?} do
//     evento vigente visível à sessão, com tipo no slug B08 e
//     descricao omitida quando nula. Evento inexistente, malformado,
//     cancelado ou de outra categoria responde o mesmo 404 not_found,
//     sem revelar o evento alheio. Nenhum campo interno (categoria,
//     revisão, cancelamento, pedido de publicação) aparece.
//
//   - GET /api/atleta/agenda/aniversarios
//     -> 200 {"mes":<int>,"hoje":<int>,
//     "aniversariantes":[{"nome","dia","mes"}]} com mes (número do
//     mês) e hoje (número inteiro do dia do mês) da data civil
//     corrente em America/Sao_Paulo. Entram somente
//     contas role=athlete e status=active de todo o clube (qualquer
//     categoria) nascidas no mês corrente, ordenadas por dia e nome.
//     Cada aniversariante tem exatamente {nome,dia,mes}: nunca id,
//     data completa, ano, idade, categoria ou contato. Lista vazia
//     chega como [].
//
//   - GET /api/atleta/agenda?inicio=<RFC3339>&fim=<RFC3339> (legado de
//     ligas, preservado) -> 200 {"etapas":[{"id","liga","titulo",
//     "inicio","local"}]} das etapas não canceladas da categoria da
//     sessão com início em [inicio,fim); intervalo ausente, malformado
//     ou com fim <= início responde 400 invalid_request. A mesma
//     sessão recorta os dois contratos.
//
// Se uma fonte necessária (eventos, treinos ou etapas) falhar, a
// consulta do mês e a dos próximos respondem 500 internal, sem
// devolver lista parcial; o legado de ligas e os aniversários, que não
// leem aquela fonte, seguem respondendo nos seus contratos.
//
// O relógio do roteador é o real: as fronteiras civis usam o parâmetro
// mes explícito ou folga de dias, e os aniversários usam o mês corrente
// calculado no fuso do clube. O nascimento em 29 de fevereiro mantido
// em todo fevereiro (design, decisão 4) decorre do filtro ser só pelo
// mês do nascimento; forçá-lo exigiria relógio injetado no domínio,
// fora do alcance do roteador real desta tarefa.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	caminhoDosItensDaAgenda31    = "/api/atleta/agenda/itens"
	caminhoDosProximosDaAgenda31 = "/api/atleta/agenda/proximos"
	caminhoDosAniversarios31     = "/api/atleta/agenda/aniversarios"
	uuidDoEventoInexistente31    = "00000000-0000-4000-8000-00000000a67d"
)

// caminhoDoEventoDaAgenda31 é a rota do detalhe de um evento do clube.
func caminhoDoEventoDaAgenda31(id string) string {
	return "/api/atleta/agenda/eventos/" + url.PathEscape(id)
}

// itemDaAgenda31 é um item do calendário mensal: a origem distingue a
// fonte e o tipo segue o contrato congelado no cabeçalho. Instantes
// ficam como texto para a comparação RFC3339 ser explícita.
type itemDaAgenda31 struct {
	Origem           string `json:"origem"`
	ID               string `json:"id"`
	Tipo             string `json:"tipo"`
	Titulo           string `json:"titulo"`
	Inicio           string `json:"inicio"`
	Local            string `json:"local"`
	Destino          string `json:"destino"`
	ConvocacaoAberta bool   `json:"convocacao_aberta,omitempty"`
}

// itensDoMes31 é o envelope {"mes","itens"} de GET .../agenda/itens.
type itensDoMes31 struct {
	Mes   string           `json:"mes"`
	Itens []itemDaAgenda31 `json:"itens"`
}

// itemProximo31 é um item no contrato de CardDaAgenda da Home.
type itemProximo31 struct {
	ID      string `json:"id"`
	Tipo    string `json:"tipo"`
	Titulo  string `json:"titulo"`
	Inicio  string `json:"inicio"`
	Local   string `json:"local"`
	Destino string `json:"destino"`
}

// proximos31 é o envelope {"itens"} de GET .../agenda/proximos.
type proximos31 struct {
	Itens []itemProximo31 `json:"itens"`
}

// detalheEvento31 é o corpo de GET .../agenda/eventos/{id}. Descricao
// é ponteiro para distinguir ausente/null de texto vazio.
type detalheEvento31 struct {
	ID        string  `json:"id"`
	Tipo      string  `json:"tipo"`
	Titulo    string  `json:"titulo"`
	Inicio    string  `json:"inicio"`
	Local     string  `json:"local"`
	Descricao *string `json:"descricao"`
}

// aniversariante31 é a projeção de A10: nome, dia e mês, mais a
// categoria e a posição principal opcionais para identificação.
type aniversariante31 struct {
	Nome             string `json:"nome"`
	Dia              int    `json:"dia"`
	Mes              int    `json:"mes"`
	CategoriaNome    string `json:"categoria_nome"`
	PosicaoPrincipal string `json:"posicao_principal"`
}

// aniversarios31 é o corpo de GET .../agenda/aniversarios. Hoje é o
// número inteiro do dia do mês civil corrente no clube (não objeto) e
// mes_seguinte é sempre uma lista, vazia quando não há aniversariantes.
type aniversarios31 struct {
	Mes             int                `json:"mes"`
	Hoje            int                `json:"hoje"`
	Aniversariantes []aniversariante31 `json:"aniversariantes"`
	MesSeguinte     []aniversariante31 `json:"mes_seguinte"`
}

// etapaLegada31 é o item da projeção legada de ligas
// (GET /api/atleta/agenda), com somente os cinco campos publicados.
type etapaLegada31 struct {
	ID     string `json:"id"`
	Liga   string `json:"liga"`
	Titulo string `json:"titulo"`
	Inicio string `json:"inicio"`
	Local  string `json:"local"`
}

// etapasLegadas31 é o envelope {"etapas"} do legado.
type etapasLegadas31 struct {
	Etapas []etapaLegada31 `json:"etapas"`
}

// sp31 monta um instante civil do clube (America/Sao_Paulo sem horário
// de verão no período, como fusoDoClube dos treinos).
func sp31(ano int, mes time.Month, dia, hora, minuto int) time.Time {
	return time.Date(ano, mes, dia, hora, minuto, 0, 0, fusoDoClube)
}

// fixtureEventoAgenda31 descreve uma ocorrência de club_events inserida
// direto no banco. Categoria vazia grava NULL (audiência geral) e
// Descricao vazia grava NULL (opcional).
type fixtureEventoAgenda31 struct {
	ID          string
	Categoria   string
	Tipo        string
	Titulo      string
	Inicio      time.Time
	Local       string
	Descricao   string
	CanceladoEm *time.Time
}

// inserirPedidoAgenda31 grava o pedido de publicação vínculo das
// ocorrências sintéticas, como a migração da Agenda exige.
func inserirPedidoAgenda31(t *testing.T, pool *pgxpool.Pool, adminID, chave string) string {
	t.Helper()

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, $2, $3)
RETURNING id::text`, adminID, chave, strings.Repeat("a", 64)).Scan(&id)
	if err != nil {
		t.Fatalf("inserir o pedido de publicação sintético %q: %v", chave, err)
	}
	return id
}

// inserirEventoAgenda31 grava uma ocorrência omitindo id/revisão/
// timestamps quando a fixture não os explicita.
func inserirEventoAgenda31(t *testing.T, pool *pgxpool.Pool, pedidoID string, f fixtureEventoAgenda31) string {
	t.Helper()

	if f.Tipo == "" {
		f.Tipo = "friendly"
	}
	if f.Titulo == "" {
		f.Titulo = "Evento de teste da agenda"
	}
	if f.Local == "" {
		f.Local = "Ginásio Siena"
	}
	var cancelado any
	if f.CanceladoEm != nil {
		cancelado = *f.CanceladoEm
	}

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO club_events (id, creation_request_id, category_id, type, title, starts_at, location, description, cancelled_at)
VALUES (
  COALESCE(NULLIF($1, '')::uuid, gen_random_uuid()),
  $2::uuid, NULLIF($3::text, ''), $4, $5, $6, $7, NULLIF($8::text, ''), $9
)
RETURNING id::text`,
		f.ID, pedidoID, f.Categoria, f.Tipo, f.Titulo, f.Inicio, f.Local, f.Descricao, cancelado).Scan(&id)
	if err != nil {
		t.Fatalf("inserir o evento sintético %q: %v", f.Titulo, err)
	}
	return id
}

// etapaAgenda31 insere uma etapa sintética com a cronologia mínima
// prazo < previsão < início que o banco exige, reutilizando a fixture
// das etapas.
func etapaAgenda31(t *testing.T, pool *pgxpool.Pool, categoria, titulo string, inicio time.Time, cancelada bool) string {
	t.Helper()

	f := fixtureDeEtapaHTTP{
		Categoria:            categoria,
		Titulo:               titulo,
		Inicio:               inicio,
		Local:                "Quadra da Etapa da Agenda",
		PrazoDisponibilidade: inicio.AddDate(0, 0, -10),
		PrevisaoPublicacao:   inicio.AddDate(0, 0, -5),
	}
	if cancelada {
		canceladoEm := inicio.AddDate(0, 0, -4)
		f.Estado = "cancelled"
		f.CanceladoEm = &canceladoEm
	}
	return inserirEtapaDeTesteHTTP(t, pool, f)
}

// exigirItensDaAgenda31 confere 200/no-store, decodifica o envelope e
// exige a lista não nula e os campos exatos do envelope e de cada item.
func exigirItensDaAgenda31(t *testing.T, resp *http.Response) (itensDoMes31, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo, "mes", "itens")

	var bruto struct {
		Itens []json.RawMessage `json:"itens"`
	}
	if err := json.Unmarshal(corpo, &bruto); err != nil {
		t.Fatalf("itens não é uma lista JSON: %v (%s)", err, corpo)
	}
	if bruto.Itens == nil {
		t.Fatalf("itens veio null; quer lista: %s", corpo)
	}
	for _, item := range bruto.Itens {
		var objeto map[string]json.RawMessage
		if err := json.Unmarshal(item, &objeto); err != nil {
			t.Fatalf("item da agenda não é um objeto JSON: %v (%s)", err, item)
		}
		campos := []string{"origem", "id", "tipo", "titulo", "inicio", "local", "destino"}
		if valor, presente := objeto["convocacao_aberta"]; presente {
			var origem string
			if err := json.Unmarshal(objeto["origem"], &origem); err != nil {
				t.Fatalf("origem do item não é texto: %v (%s)", err, item)
			}
			if origem != "liga" {
				t.Errorf("item de origem %q expôs convocacao_aberta: %s", origem, item)
			}
			var aberta bool
			if err := json.Unmarshal(valor, &aberta); err != nil {
				t.Errorf("convocacao_aberta não é booleano: %v (%s)", err, item)
			} else if !aberta {
				t.Errorf("convocacao_aberta=false exposto; o campo é omitempty: %s", item)
			}
			campos = append(campos, "convocacao_aberta")
		}
		exigirCampos(t, item, campos...)
	}
	return decodificarCorpo[itensDoMes31](t, corpo), corpo
}

// exigirProximos31 confere 200/no-store e os campos exatos do envelope
// e de cada item no contrato de CardDaAgenda.
func exigirProximos31(t *testing.T, resp *http.Response) (proximos31, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo, "itens")

	var bruto struct {
		Itens []json.RawMessage `json:"itens"`
	}
	if err := json.Unmarshal(corpo, &bruto); err != nil {
		t.Fatalf("itens não é uma lista JSON: %v (%s)", err, corpo)
	}
	if bruto.Itens == nil {
		t.Fatalf("itens veio null; quer lista: %s", corpo)
	}
	for _, item := range bruto.Itens {
		exigirCampos(t, item, "id", "tipo", "titulo", "inicio", "local", "destino")
	}
	return decodificarCorpo[proximos31](t, corpo), corpo
}

// exigirAniversarios31 confere 200/no-store e os campos exatos do
// envelope e de cada aniversariante; mes e hoje são inteiros (a
// decodificação para aniversarios31 rejeita objeto ou texto).
func exigirAniversarios31(t *testing.T, resp *http.Response) (aniversarios31, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo, "mes", "hoje", "aniversariantes", "mes_seguinte")

	var bruto struct {
		Aniversariantes []json.RawMessage `json:"aniversariantes"`
		MesSeguinte     []json.RawMessage `json:"mes_seguinte"`
	}
	if err := json.Unmarshal(corpo, &bruto); err != nil {
		t.Fatalf("aniversários fora do contrato: %v (%s)", err, corpo)
	}
	if bruto.Aniversariantes == nil {
		t.Fatalf("aniversariantes veio null; quer lista: %s", corpo)
	}
	if bruto.MesSeguinte == nil {
		t.Fatalf("mes_seguinte veio null; quer lista: %s", corpo)
	}
	for _, item := range bruto.Aniversariantes {
		exigirCampos(t, item, "nome", "dia", "mes", "categoria_nome", "posicao_principal")
	}
	for _, item := range bruto.MesSeguinte {
		exigirCampos(t, item, "nome", "dia", "mes", "categoria_nome", "posicao_principal")
	}
	return decodificarCorpo[aniversarios31](t, corpo), corpo
}

// exigirEtapasLegadas31 confere 200/no-store e os campos exatos da
// projeção legada de ligas.
func exigirEtapasLegadas31(t *testing.T, resp *http.Response) (etapasLegadas31, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo, "etapas")

	var bruto struct {
		Etapas []json.RawMessage `json:"etapas"`
	}
	if err := json.Unmarshal(corpo, &bruto); err != nil {
		t.Fatalf("etapas não é uma lista JSON: %v (%s)", err, corpo)
	}
	if bruto.Etapas == nil {
		t.Fatalf("etapas veio null; quer lista: %s", corpo)
	}
	for _, item := range bruto.Etapas {
		exigirCampos(t, item, "id", "liga", "titulo", "inicio", "local")
	}
	return decodificarCorpo[etapasLegadas31](t, corpo), corpo
}

// chavesDosItens31 resume cada item como origem/id para comparar a
// sequência inteira sem depender da formatação dos demais campos.
func chavesDosItens31(itens []itemDaAgenda31) []string {
	chaves := make([]string, 0, len(itens))
	for _, item := range itens {
		chaves = append(chaves, item.Origem+"/"+item.ID)
	}
	return chaves
}

// exigirItemDaAgenda31 confere um item do calendário contra a fixture
// que o originou: origem, tipo, título, instante, local e destino.
func exigirItemDaAgenda31(t *testing.T, contexto string, item itemDaAgenda31, origem, id, tipo, titulo, local, destino string, inicio time.Time) {
	t.Helper()

	if item.Origem != origem || item.ID != id || item.Tipo != tipo || item.Titulo != titulo || item.Local != local || item.Destino != destino {
		t.Errorf("%s: item = origem %q, id %q, tipo %q, título %q, local %q, destino %q; quer %s/%s/%s/%q/%q/%q",
			contexto, item.Origem, item.ID, item.Tipo, item.Titulo, item.Local, item.Destino,
			origem, id, tipo, titulo, local, destino)
	}
	exigirInstanteDoTreino(t, "inicio", item.Inicio, inicio.UTC())
}

// destinoDoEvento31, destinoDoTreino31 e destinoDaEtapa31 são os
// destinos internos por origem do design (decisão 3).
func destinoDoEvento31(id string) string { return "/agenda?evento=" + id }
func destinoDoTreino31(id string) string { return "/treino?treino=" + id }
func destinoDaEtapa31(id string) string  { return "/convocacoes?etapa=" + id }

// TestAgendaAtleta31RotasProtegidas: as quatro leituras novas existem
// no roteador real e são reservadas ao atleta ativo — sem sessão 401,
// admin/coach/atleta pendente 403, sempre no-store. Antes de 3.2 o
// roteador responde 404 e este caso falha pelo comportamento ausente.
func TestAgendaAtleta31RotasProtegidas(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "agenda31.rotas.admin@siena.invalid", "admin", "active")
	coach := a.criarContaDoTreino(t, "agenda31.rotas.coach@siena.invalid", "coach", "active")
	atletaPendente := a.criarAtletaDoTreino(t, "agenda31.rotas.pendente@siena.invalid",
		"Atleta Pendente da Agenda", "fem_base", "pending_approval", posicaoPadraoDoAtleta)

	rotas := []struct {
		nome    string
		caminho string
	}{
		{"itens do mes", caminhoDosItensDaAgenda31 + "?mes=2027-03"},
		{"proximos itens", caminhoDosProximosDaAgenda31},
		{"detalhe do evento", caminhoDoEventoDaAgenda31(uuidDoEventoInexistente31)},
		{"aniversarios", caminhoDosAniversarios31},
	}
	cookies := []struct {
		nome   string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
		{"admin ativo", a.abrirSessao(t, admin), http.StatusForbidden, "forbidden"},
		{"coach ativo", a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"atleta pendente", a.abrirSessao(t, atletaPendente), http.StatusForbidden, "forbidden"},
	}

	for _, rota := range rotas {
		for _, caso := range cookies {
			t.Run(rota.nome+"/"+caso.nome, func(t *testing.T) {
				exigirErroDeTreino(t, buscar(t, a.servidor, rota.caminho, caso.cookie),
					caso.status, caso.codigo)
			})
		}
	}
}

// TestAgendaAtleta31ItensTresOrigensEIsolamento cobre o cenário
// "Consulta ao calendário com três origens" e o "Acesso direto fora do
// recorte": evento geral, evento da categoria, evento cancelado, treino
// da categoria e etapas elegíveis/canceladas/da outra categoria, com o
// recorte sempre vindo da sessão (a categoria do pedido é ignorada).
func TestAgendaAtleta31ItensTresOrigensEIsolamento(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "agenda31.itens.admin@siena.invalid", "admin", "active")
	pedido := inserirPedidoAgenda31(t, a.pool, admin.ID, "itens-tres-origens")

	fem := a.criarAtletaDoTreino(t, "agenda31.itens.fem@siena.invalid",
		"Atleta Fem da Agenda", "fem_base", "active", posicaoPadraoDoAtleta)
	masc := a.criarAtletaDoTreino(t, "agenda31.itens.masc@siena.invalid",
		"Atleta Masc da Agenda", "masc_comp", "active", posicaoPadraoDoAtleta)
	cookieFem := a.abrirSessao(t, fem)
	cookieMasc := a.abrirSessao(t, masc)

	eventoFem := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "fem_base", Tipo: "game", Titulo: "Jogo da Categoria Agenda",
		Inicio: sp31(2027, time.March, 5, 20, 0), Local: "Ginásio Siena",
	})
	eventoGeral := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "", Tipo: "friendly", Titulo: "Amistoso Geral Agenda",
		Inicio: sp31(2027, time.March, 10, 19, 0), Local: "Sede do Clube",
		Descricao: "Aberto a todas as categorias",
	})
	eventoMasc := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "masc_comp", Tipo: "tryout", Titulo: "Seletiva de Outra Categoria Agenda",
		Inicio: sp31(2027, time.March, 3, 18, 0), Local: "Quadra Alheia",
	})
	canceladoEm := sp31(2027, time.March, 1, 12, 0)
	eventoCancelado := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "fem_base", Tipo: "social", Titulo: "Confraternização Cancelada Agenda",
		Inicio: sp31(2027, time.March, 4, 20, 0), Local: "Sede Cancelada", CanceladoEm: &canceladoEm,
	})
	treinoFem := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base", Titulo: "Treino Fem da Agenda",
		Inicio: sp31(2027, time.March, 7, 19, 30), Local: "Quadra do Treino Fem",
	})
	treinoMasc := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "masc_comp", Titulo: "Treino de Outra Categoria Agenda",
		Inicio: sp31(2027, time.March, 6, 19, 30), Local: "Quadra Alheia do Treino",
	})
	etapaFem := etapaAgenda31(t, a.pool, "fem_base", "Etapa Fem da Agenda",
		sp31(2027, time.March, 12, 21, 0), false)
	etapaMasc := etapaAgenda31(t, a.pool, "masc_comp", "Etapa de Outra Categoria Agenda",
		sp31(2027, time.March, 11, 21, 0), false)
	etapaCancelada := etapaAgenda31(t, a.pool, "fem_base", "Etapa Cancelada da Agenda",
		sp31(2027, time.March, 13, 21, 0), true)

	mes := caminhoDosItensDaAgenda31 + "?mes=2027-03"

	// Fem enxerga os dois eventos visíveis, o treino e a etapa da
	// própria categoria, em ordem cronológica, nada cancelado/alheio.
	itens, corpo := exigirItensDaAgenda31(t, buscar(t, a.servidor, mes, cookieFem))
	if itens.Mes != "2027-03" {
		t.Fatalf("mes = %q, quer 2027-03: %s", itens.Mes, corpo)
	}
	esperados := []string{
		"evento/" + eventoFem,
		"treino/" + treinoFem,
		"evento/" + eventoGeral,
		"liga/" + etapaFem,
	}
	if chaves := chavesDosItens31(itens.Itens); !slices.Equal(chaves, esperados) {
		t.Fatalf("itens da fem = %v, quer %v: %s", chaves, esperados, corpo)
	}
	exigirItemDaAgenda31(t, "evento da categoria", itens.Itens[0],
		"evento", eventoFem, "game", "Jogo da Categoria Agenda", "Ginásio Siena",
		destinoDoEvento31(eventoFem), sp31(2027, time.March, 5, 20, 0))
	exigirItemDaAgenda31(t, "treino da categoria", itens.Itens[1],
		"treino", treinoFem, "treino", "Treino Fem da Agenda", "Quadra do Treino Fem",
		destinoDoTreino31(treinoFem), sp31(2027, time.March, 7, 19, 30))
	exigirItemDaAgenda31(t, "evento geral", itens.Itens[2],
		"evento", eventoGeral, "friendly", "Amistoso Geral Agenda", "Sede do Clube",
		destinoDoEvento31(eventoGeral), sp31(2027, time.March, 10, 19, 0))
	exigirItemDaAgenda31(t, "etapa da categoria", itens.Itens[3],
		"liga", etapaFem, "competicao", "Etapa Fem da Agenda", "Quadra da Etapa da Agenda",
		destinoDaEtapa31(etapaFem), sp31(2027, time.March, 12, 21, 0))
	for _, proibido := range []string{
		eventoMasc, treinoMasc, etapaMasc, eventoCancelado, etapaCancelada,
		"Seletiva de Outra Categoria Agenda", "Treino de Outra Categoria Agenda",
		"Etapa de Outra Categoria Agenda", "Confraternização Cancelada Agenda",
		"Etapa Cancelada da Agenda", "Quadra Alheia", "Sede Cancelada",
	} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a agenda da fem expôs %q: %s", proibido, corpo)
		}
	}

	// Masc só enxerga o próprio recorte mais o evento geral (uma vez).
	itensMasc, corpoMasc := exigirItensDaAgenda31(t, buscar(t, a.servidor, mes, cookieMasc))
	esperadosMasc := []string{
		"evento/" + eventoMasc,
		"treino/" + treinoMasc,
		"evento/" + eventoGeral,
		"liga/" + etapaMasc,
	}
	if chaves := chavesDosItens31(itensMasc.Itens); !slices.Equal(chaves, esperadosMasc) {
		t.Fatalf("itens do masc = %v, quer %v: %s", chaves, esperadosMasc, corpoMasc)
	}
	for _, proibido := range []string{
		eventoFem, treinoFem, etapaFem,
		"Jogo da Categoria Agenda", "Treino Fem da Agenda", "Etapa Fem da Agenda",
	} {
		if bytes.Contains(corpoMasc, []byte(proibido)) {
			t.Errorf("a agenda do masc expôs %q: %s", proibido, corpoMasc)
		}
	}

	// A categoria do pedido é ignorada: a sessão da fem continua fem
	// mesmo pedindo ?categoria=masc_comp.
	itensIgnorado, corpoIgnorado := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		mes+"&categoria=masc_comp", cookieFem))
	if chaves := chavesDosItens31(itensIgnorado.Itens); !slices.Equal(chaves, esperados) {
		t.Errorf("itens com categoria alheia no pedido = %v, quer o recorte da sessão %v: %s",
			chaves, esperados, corpoIgnorado)
	}

	// Mês sem itens responde lista vazia (nunca null) com o mês ecoado.
	vazios, corpoVazio := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31+"?mes=2027-04", cookieFem))
	if vazios.Mes != "2027-04" || len(vazios.Itens) != 0 {
		t.Fatalf("mes vazio = %+v, quer 2027-04 sem itens: %s", vazios, corpoVazio)
	}
	if !bytes.Contains(corpoVazio, []byte(`"itens":[]`)) {
		t.Errorf("mes vazio não veio como lista: %s", corpoVazio)
	}

	// Mes malformado é 400, sem tocar no recorte.
	for _, invalido := range []string{"2027-13", "2027-00", "2027-3", "202703", "abc"} {
		exigirErroDeTreino(t, buscar(t, a.servidor,
			caminhoDosItensDaAgenda31+"?mes="+url.QueryEscape(invalido), cookieFem),
			http.StatusBadRequest, "invalid_request")
	}
}

// TestAgendaAtleta31ItensConvocacaoAberta cobre a projeção aditiva do sinal
// de convocação aberta no calendário mensal: só a etapa de liga em
// open_availability antes do prazo expõe convocacao_aberta=true; etapa com
// prazo vencido ou em closed_waiting_list fica sem o campo.
func TestAgendaAtleta31ItensConvocacaoAberta(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	fonte := a.criarAtletaDoTreino(t, "agenda31.aberta.fem@siena.invalid",
		"Atleta da Convocação Aberta", "fem_base", "active", posicaoPadraoDoAtleta)
	cookie := a.abrirSessao(t, fonte)

	agora := time.Now().UTC().Truncate(time.Second)
	agoraSP := agora.In(fusoDoClube)
	inicioBase := time.Date(agoraSP.Year(), agoraSP.Month()+2, 10, 20, 0, 0, 0, fusoDoClube)
	mes := inicioBase.Format("2006-01")
	aberta := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Liga: "Liga da Convocação", Titulo: "Etapa aberta antes do prazo",
		Inicio: inicioBase, Local: "Quadra Aberta",
		PrazoDisponibilidade: agora.Add(2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(4 * time.Hour),
		Estado:               "open_availability",
	})
	vencida := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Liga: "Liga da Convocação", Titulo: "Etapa aberta com prazo vencido",
		Inicio: inicioBase, Local: "Quadra Vencida",
		PrazoDisponibilidade: agora.Add(-3 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-2 * time.Hour),
		Estado:               "open_availability",
	})
	fechada := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Liga: "Liga da Convocação", Titulo: "Etapa em lista de espera",
		Inicio: inicioBase, Local: "Quadra Fechada",
		PrazoDisponibilidade: agora.Add(2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(4 * time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
	})

	itens, corpo := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31+"?mes="+mes, cookie))
	if len(itens.Itens) != 3 {
		t.Fatalf("itens = %d, quer as três etapas sintéticas: %s", len(itens.Itens), corpo)
	}
	porID := make(map[string]itemDaAgenda31, len(itens.Itens))
	for _, item := range itens.Itens {
		porID[item.ID] = item
	}
	if !porID[aberta].ConvocacaoAberta {
		t.Errorf("etapa aberta antes do prazo sem convocacao_aberta=true: %+v (%s)", porID[aberta], corpo)
	}
	for _, fechadaID := range []string{vencida, fechada} {
		if porID[fechadaID].ConvocacaoAberta {
			t.Errorf("etapa %q não deveria expor convocacao_aberta: %+v (%s)", fechadaID, porID[fechadaID], corpo)
		}
	}
	if !bytes.Contains(corpo, []byte(`"convocacao_aberta":true`)) {
		t.Errorf("o corpo não trouxe convocacao_aberta=true: %s", corpo)
	}
}

// TestAgendaAtleta31ItensFronteiraCivilEDefault cobre o cenário
// "Limite civil do mês": a meia-noite do primeiro dia do mês seguinte
// pertence ao mês seguinte, a última hora do mês civil do clube
// pertence ao mês atual mesmo já virado em UTC, e sem mes a consulta
// abre no mês corrente do servidor.
func TestAgendaAtleta31ItensFronteiraCivilEDefault(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "agenda31.limite.admin@siena.invalid", "admin", "active")
	pedido := inserirPedidoAgenda31(t, a.pool, admin.ID, "fronteira-civil")

	fem := a.criarAtletaDoTreino(t, "agenda31.limite.fem@siena.invalid",
		"Atleta da Fronteira", "fem_base", "active", posicaoPadraoDoAtleta)
	cookie := a.abrirSessao(t, fem)

	// 2027-03-01T02:00Z ainda é 28/02 23:00 em São Paulo: fevereiro.
	treinoFevereiro := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base", Titulo: "Treino Limite Fevereiro",
		Inicio: time.Date(2027, time.March, 1, 2, 0, 0, 0, time.UTC), Local: "Quadra Limite",
	})
	// 2027-03-01T03:00Z é exatamente meia-noite de 01/03 no clube: março.
	eventoMarco := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "fem_base", Tipo: "game", Titulo: "Evento Limite Março",
		Inicio: time.Date(2027, time.March, 1, 3, 0, 0, 0, time.UTC), Local: "Ginásio Limite",
	})
	treinoMeio := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base", Titulo: "Treino Meio de Março",
		Inicio: sp31(2027, time.March, 15, 19, 30), Local: "Quadra do Meio",
	})
	// 2027-04-01T03:00Z é meia-noite de 01/04 no clube: abril, não março.
	etapaAbril := etapaAgenda31(t, a.pool, "fem_base", "Etapa Limite Abril",
		time.Date(2027, time.April, 1, 3, 0, 0, 0, time.UTC), false)

	itensFev, corpoFev := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31+"?mes=2027-02", cookie))
	if chaves := chavesDosItens31(itensFev.Itens); !slices.Equal(chaves, []string{"treino/" + treinoFevereiro}) {
		t.Fatalf("fevereiro = %v, quer só o treino do limite civil: %s", chaves, corpoFev)
	}

	itensMar, corpoMar := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31+"?mes=2027-03", cookie))
	esperadosMar := []string{"evento/" + eventoMarco, "treino/" + treinoMeio}
	if chaves := chavesDosItens31(itensMar.Itens); !slices.Equal(chaves, esperadosMar) {
		t.Fatalf("março = %v, quer %v: %s", chaves, esperadosMar, corpoMar)
	}
	for _, proibido := range []string{treinoFevereiro, etapaAbril, "Treino Limite Fevereiro", "Etapa Limite Abril"} {
		if bytes.Contains(corpoMar, []byte(proibido)) {
			t.Errorf("março expôs o item da fronteira %q: %s", proibido, corpoMar)
		}
	}

	itensAbr, corpoAbr := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31+"?mes=2027-04", cookie))
	if chaves := chavesDosItens31(itensAbr.Itens); !slices.Equal(chaves, []string{"liga/" + etapaAbril}) {
		t.Fatalf("abril = %v, quer só a etapa da meia-noite: %s", chaves, corpoAbr)
	}

	// Sem mes, o padrão é o mês corrente do servidor no fuso do clube.
	agoraSP := time.Now().In(fusoDoClube)
	mesCorrente := agoraSP.Format("2006-01")
	eventoCorrente := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "fem_base", Tipo: "social", Titulo: "Evento do Mês Corrente",
		Inicio: time.Date(agoraSP.Year(), agoraSP.Month(), 10, 12, 0, 0, 0, fusoDoClube),
		Local:  "Sede do Clube",
	})
	itensDefault, corpoDefault := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31, cookie))
	if itensDefault.Mes != mesCorrente {
		t.Fatalf("mes sem parâmetro = %q, quer o corrente %q: %s", itensDefault.Mes, mesCorrente, corpoDefault)
	}
	encontrou := false
	for _, item := range itensDefault.Itens {
		if item.ID == eventoCorrente {
			encontrou = true
		}
	}
	if !encontrou {
		t.Errorf("o mês corrente não trouxe o evento da fixture: %s", corpoDefault)
	}
}

// TestAgendaAtleta31ItensDesempateEstavel: no mesmo início, a ordem é
// origem crescente (evento < liga < treino) e, dentro da origem, UUID
// crescente — independente da ordem de inserção.
func TestAgendaAtleta31ItensDesempateEstavel(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "agenda31.empate.admin@siena.invalid", "admin", "active")
	pedido := inserirPedidoAgenda31(t, a.pool, admin.ID, "desempate")

	fem := a.criarAtletaDoTreino(t, "agenda31.empate.fem@siena.invalid",
		"Atleta do Empate", "fem_base", "active", posicaoPadraoDoAtleta)
	cookie := a.abrirSessao(t, fem)

	inicio := sp31(2027, time.March, 20, 19, 0)
	// Inseridos fora de ordem de propósito: o segundo treino (UUID
	// maior) entra antes do primeiro, e o evento tem o maior UUID.
	treinoB := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		ID: "00000000-0000-4000-8000-000000000002", Categoria: "fem_base",
		Titulo: "Treino do Empate B", Inicio: inicio, Local: "Quadra do Empate",
	})
	treinoA := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		ID: "00000000-0000-4000-8000-000000000001", Categoria: "fem_base",
		Titulo: "Treino do Empate A", Inicio: inicio, Local: "Quadra do Empate",
	})
	evento := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		ID: "00000000-0000-4000-8000-0000000000ff", Categoria: "fem_base", Tipo: "game",
		Titulo: "Evento do Empate", Inicio: inicio, Local: "Ginásio do Empate",
	})
	etapa := etapaAgenda31(t, a.pool, "fem_base", "Etapa do Empate", inicio, false)

	itens, corpo := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31+"?mes=2027-03", cookie))
	esperados := []string{
		"evento/" + evento,
		"liga/" + etapa,
		"treino/" + treinoA,
		"treino/" + treinoB,
	}
	if chaves := chavesDosItens31(itens.Itens); !slices.Equal(chaves, esperados) {
		t.Fatalf("desempate = %v, quer %v (início, origem crescente, UUID): %s", chaves, esperados, corpo)
	}
}

// TestAgendaAtleta31ProximosLimiteRecorteEAtualizacao cobre o card
// Agenda da Home: vazio consultável, até três futuros elegíveis no
// recorte da sessão com os destinos resolvidos, e a revalidação após
// edição e cancelamento refletindo o estado atual.
func TestAgendaAtleta31ProximosLimiteRecorteEAtualizacao(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "agenda31.proximos.admin@siena.invalid", "admin", "active")
	pedido := inserirPedidoAgenda31(t, a.pool, admin.ID, "proximos")

	fem := a.criarAtletaDoTreino(t, "agenda31.proximos.fem@siena.invalid",
		"Atleta dos Próximos", "fem_comp", "active", posicaoPadraoDoAtleta)
	cookie := a.abrirSessao(t, fem)

	// Sem nenhuma atividade elegível: sucesso com lista vazia própria,
	// distinta da falha (que oferece nova tentativa na tela).
	vazios, corpoVazio := exigirProximos31(t, buscar(t, a.servidor, caminhoDosProximosDaAgenda31, cookie))
	if len(vazios.Itens) != 0 {
		t.Fatalf("próximos sem fixtures = %+v, quer vazio: %s", vazios, corpoVazio)
	}
	if !bytes.Contains(corpoVazio, []byte(`"itens":[]`)) {
		t.Errorf("próximos vazio não veio como lista: %s", corpoVazio)
	}

	base := time.Now().UTC().Truncate(time.Second)
	dia := 24 * time.Hour

	treino1 := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_comp", Titulo: "Treino Próximo Um",
		Inicio: base.Add(dia), Local: "Quadra Um",
	})
	evento1 := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "fem_comp", Tipo: "friendly", Titulo: "Amistoso Próximo",
		Inicio: base.Add(2 * dia), Local: "Ginásio Próximo",
	})
	etapa1 := etapaAgenda31(t, a.pool, "fem_comp", "Etapa Próxima",
		base.Add(3*dia), false)
	eventoGeral := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "", Tipo: "social", Titulo: "Confraternização Próxima",
		Inicio: base.Add(4 * dia), Local: "Sede Próxima",
	})
	treino2 := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_comp", Titulo: "Treino Próximo Dois",
		Inicio: base.Add(5 * dia), Local: "Quadra Dois",
	})
	// Fora do card: passado, cancelado e de outra categoria.
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_comp", Titulo: "Treino Passado dos Próximos",
		Inicio: base.Add(-2 * time.Hour), Local: "Quadra Passada",
	})
	canceladoEm := base
	inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "fem_comp", Tipo: "game", Titulo: "Jogo Cancelado dos Próximos",
		Inicio: base.Add(12 * time.Hour), Local: "Ginásio Cancelado", CanceladoEm: &canceladoEm,
	})
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "masc_comp", Titulo: "Treino Alheio dos Próximos",
		Inicio: base.Add(12 * time.Hour), Local: "Quadra Alheia",
	})

	proximos, corpo := exigirProximos31(t, buscar(t, a.servidor, caminhoDosProximosDaAgenda31, cookie))
	if len(proximos.Itens) != 3 {
		t.Fatalf("próximos = %d itens, quer o máximo de três: %s", len(proximos.Itens), corpo)
	}
	esperados := []struct {
		id, tipo, titulo, local, destino string
		inicio                           time.Time
	}{
		{treino1, "treino", "Treino Próximo Um", "Quadra Um", destinoDoTreino31(treino1), base.Add(dia)},
		{evento1, "evento", "Amistoso Próximo", "Ginásio Próximo", destinoDoEvento31(evento1), base.Add(2 * dia)},
		{etapa1, "competicao", "Etapa Próxima", "Quadra da Etapa da Agenda", destinoDaEtapa31(etapa1), base.Add(3 * dia)},
	}
	for i, esperado := range esperados {
		item := proximos.Itens[i]
		if item.ID != esperado.id || item.Tipo != esperado.tipo || item.Titulo != esperado.titulo ||
			item.Local != esperado.local || item.Destino != esperado.destino {
			t.Errorf("próximo[%d] = %+v, quer id %q tipo %q título %q local %q destino %q",
				i, item, esperado.id, esperado.tipo, esperado.titulo, esperado.local, esperado.destino)
		}
		exigirInstanteDoTreino(t, "inicio", item.Inicio, esperado.inicio)
	}
	for _, proibido := range []string{
		eventoGeral, treino2, "Treino Passado dos Próximos", "Jogo Cancelado dos Próximos",
		"Treino Alheio dos Próximos", "Confraternização Próxima", "Treino Próximo Dois",
	} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("os próximos expuseram %q: %s", proibido, corpo)
		}
	}

	// Edição do treino mais próximo e cancelamento do evento seguinte:
	// a próxima consulta reflete o estado novo, com o geral e o segundo
	// treino completando o limite de três.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE training_sessions
SET title = 'Treino Próximo Editado', location = 'Quadra Editada'
WHERE id = $1::uuid`, treino1); err != nil {
		t.Fatalf("editar o treino próximo: %v", err)
	}
	if _, err := a.pool.Exec(t.Context(), `
UPDATE club_events SET cancelled_at = now() WHERE id = $1::uuid`, evento1); err != nil {
		t.Fatalf("cancelar o evento próximo: %v", err)
	}

	atualizados, corpoAtual := exigirProximos31(t, buscar(t, a.servidor, caminhoDosProximosDaAgenda31, cookie))
	if len(atualizados.Itens) != 3 {
		t.Fatalf("próximos após edição/cancelamento = %d itens, quer três: %s", len(atualizados.Itens), corpoAtual)
	}
	if atualizados.Itens[0].ID != treino1 || atualizados.Itens[0].Titulo != "Treino Próximo Editado" ||
		atualizados.Itens[0].Local != "Quadra Editada" {
		t.Errorf("treino editado no card = %+v, quer o título/local novos: %s", atualizados.Itens[0], corpoAtual)
	}
	if atualizados.Itens[1].ID != etapa1 || atualizados.Itens[2].ID != eventoGeral {
		t.Errorf("ordem após cancelamento = %q/%q, quer etapa %q e geral %q: %s",
			atualizados.Itens[1].ID, atualizados.Itens[2].ID, etapa1, eventoGeral, corpoAtual)
	}
	if bytes.Contains(corpoAtual, []byte(evento1)) || bytes.Contains(corpoAtual, []byte("Amistoso Próximo")) {
		t.Errorf("o evento cancelado continuou no card: %s", corpoAtual)
	}
}

// TestAgendaAtleta31ProximosEFalhaDeFonte: se uma fonte necessária
// falha, itens e próximos respondem 500 sem lista parcial; os
// aniversários, que não leem aquela fonte, seguem no seu contrato.
func TestAgendaAtleta31ProximosEFalhaDeFonte(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	fem := a.criarAtletaDoTreino(t, "agenda31.fonte.fem@siena.invalid",
		"Atleta da Fonte", "fem_base", "active", posicaoPadraoDoAtleta)
	cookie := a.abrirSessao(t, fem)

	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base", Titulo: "Treino da Fonte Falha",
		Inicio: time.Now().UTC().Add(48 * time.Hour), Local: "Quadra da Fonte",
	})

	if _, err := a.pool.Exec(t.Context(), `
ALTER TABLE training_sessions RENAME TO training_sessions_fonte_quebrada`); err != nil {
		t.Fatalf("quebrar a fonte de treinos: %v", err)
	}
	t.Cleanup(func() {
		// O banco é descartável por teste; renomear de volta só mantém o
		// encerramento limpo do pool.
		_, _ = a.pool.Exec(t.Context(), `
ALTER TABLE training_sessions_fonte_quebrada RENAME TO training_sessions`)
	})

	agoraSP := time.Now().In(fusoDoClube)
	mesCorrente := agoraSP.Format("2006-01")
	exigirErroDeTreino(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31+"?mes="+mesCorrente, cookie),
		http.StatusInternalServerError, "internal")
	exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDosProximosDaAgenda31, cookie),
		http.StatusInternalServerError, "internal")

	// Aniversários lê só perfis/contas: a fonte quebrada não o afeta.
	aniversarios, corpo := exigirAniversarios31(t, buscar(t, a.servidor, caminhoDosAniversarios31, cookie))
	if aniversarios.Mes != int(agoraSP.Month()) {
		t.Errorf("aniversários após a falha de fonte = mes %d, quer %d: %s",
			aniversarios.Mes, agoraSP.Month(), corpo)
	}
}

// TestAgendaAtleta31DetalheDoEvento cobre o acesso direto: o detalhe
// autorizado da categoria e o geral, a descrição presente ou omitida e
// o mesmo 404 para outra categoria, cancelado, inexistente e malformado.
func TestAgendaAtleta31DetalheDoEvento(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "agenda31.detalhe.admin@siena.invalid", "admin", "active")
	pedido := inserirPedidoAgenda31(t, a.pool, admin.ID, "detalhe-evento")

	fem := a.criarAtletaDoTreino(t, "agenda31.detalhe.fem@siena.invalid",
		"Atleta do Detalhe", "fem_base", "active", posicaoPadraoDoAtleta)
	masc := a.criarAtletaDoTreino(t, "agenda31.detalhe.masc@siena.invalid",
		"Atleta Masc do Detalhe", "masc_comp", "active", posicaoPadraoDoAtleta)
	cookieFem := a.abrirSessao(t, fem)
	cookieMasc := a.abrirSessao(t, masc)

	inicioFem := sp31(2027, time.March, 10, 19, 0)
	eventoFem := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "fem_base", Tipo: "friendly", Titulo: "Amistoso do Detalhe",
		Inicio: inicioFem, Local: "Ginásio do Detalhe", Descricao: "Descrição do amistoso",
	})
	eventoGeral := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "", Tipo: "social", Titulo: "Confraternização Geral do Detalhe",
		Inicio: sp31(2027, time.March, 11, 20, 0), Local: "Sede do Detalhe",
	})
	eventoMasc := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "masc_comp", Tipo: "game", Titulo: "Jogo de Outra Categoria",
		Inicio: sp31(2027, time.March, 12, 20, 0), Local: "Ginásio Alheio",
	})
	canceladoEm := sp31(2027, time.March, 1, 12, 0)
	eventoCancelado := inserirEventoAgenda31(t, a.pool, pedido, fixtureEventoAgenda31{
		Categoria: "fem_base", Tipo: "tryout", Titulo: "Seletiva Cancelada do Detalhe",
		Inicio: sp31(2027, time.March, 13, 20, 0), Local: "Ginásio do Detalhe", CanceladoEm: &canceladoEm,
	})

	resp := buscar(t, a.servidor, caminhoDoEventoDaAgenda31(eventoFem), cookieFem)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo, "id", "tipo", "titulo", "inicio", "local", "descricao")
	detalhe := decodificarCorpo[detalheEvento31](t, corpo)
	if detalhe.ID != eventoFem || detalhe.Tipo != "friendly" || detalhe.Titulo != "Amistoso do Detalhe" ||
		detalhe.Local != "Ginásio do Detalhe" {
		t.Errorf("detalhe = %+v, quer o amistoso da categoria: %s", detalhe, corpo)
	}
	if detalhe.Descricao == nil || *detalhe.Descricao != "Descrição do amistoso" {
		t.Errorf("descricao = %v, quer a descrição gravada: %s", detalhe.Descricao, corpo)
	}
	exigirInstanteDoTreino(t, "inicio", detalhe.Inicio, inicioFem.UTC())
	exigirSemVazamento(t, corpo, `"categoria"`, `"category_id"`, `"revisao"`, `"revision"`,
		`"cancelado"`, `"cancelled_at"`, `"creation_request_id"`, `"pedido"`)

	// O geral é visível a qualquer categoria; sem descrição, o campo é
	// omitido (ou null), nunca texto inventado.
	resp = buscar(t, a.servidor, caminhoDoEventoDaAgenda31(eventoGeral), cookieMasc)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo = corpoDaResposta(t, resp)
	detalheGeral := decodificarCorpo[detalheEvento31](t, corpo)
	if detalheGeral.ID != eventoGeral || detalheGeral.Tipo != "social" {
		t.Errorf("detalhe do geral = %+v, quer a confraternização geral: %s", detalheGeral, corpo)
	}
	var bruto map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &bruto); err != nil {
		t.Fatalf("detalhe do geral não é objeto JSON: %v (%s)", err, corpo)
	}
	if valor, presente := bruto["descricao"]; presente && string(valor) != "null" {
		t.Errorf("descricao do evento sem descrição = %s, quer ausente ou null: %s", valor, corpo)
	}

	// Fora do recorte, cancelado, inexistente e malformado: o mesmo 404.
	for _, caso := range []struct {
		nome    string
		caminho string
		cookie  *http.Cookie
	}{
		{"evento de outra categoria pela fem", caminhoDoEventoDaAgenda31(eventoMasc), cookieFem},
		{"evento da fem pelo masc", caminhoDoEventoDaAgenda31(eventoFem), cookieMasc},
		{"evento cancelado", caminhoDoEventoDaAgenda31(eventoCancelado), cookieFem},
		{"evento inexistente", caminhoDoEventoDaAgenda31(uuidDoEventoInexistente31), cookieFem},
		{"id malformado", caminhoDoEventoDaAgenda31("nao-e-um-uuid"), cookieFem},
	} {
		exigirErroDeTreino(t, buscar(t, a.servidor, caso.caminho, caso.cookie),
			http.StatusNotFound, "not_found")
	}
	resp = buscar(t, a.servidor, caminhoDoEventoDaAgenda31(eventoMasc), cookieFem)
	exigirStatus(t, resp, http.StatusNotFound)
	if corpo404 := corpoDaResposta(t, resp); bytes.Contains(corpo404, []byte("Jogo de Outra Categoria")) {
		t.Errorf("o 404 do detalhe alheio revelou o evento: %s", corpo404)
	}
}

// nascimento31 monta a data date de uma ficha sintética.
func nascimento31(ano, mes, dia int) string {
	return fmt.Sprintf("%04d-%02d-%02d", ano, mes, dia)
}

// TestAgendaAtleta31Aniversarios cobre A10: somente atletas ativos de
// qualquer categoria nascidos no mês corrente (SP) em aniversariantes
// e no mês seguinte em mes_seguinte, ordenados por dia e nome, com
// mes/hoje numéricos e o payload mínimo {nome,dia,mes,categoria_nome,
// posicao_principal} — sem ano, idade, id, categoria, contato ou dados
// de outros meses — e a releitura após corrigir a data de nascimento
// de outro mês para o mês atual.
func TestAgendaAtleta31Aniversarios(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	agoraSP := time.Now().In(fusoDoClube)
	mesAtual := int(agoraSP.Month())
	anoAtual := agoraSP.Year()
	hojeDia := agoraSP.Day()
	// O dia de hoje como data de nascimento válida em qualquer ano: só
	// 29/02 exige ano bissexto, e nesse caso o mês corrente é fevereiro.
	diaDeHoje := hojeDia
	anoDeHoje := anoAtual - 25
	if mesAtual == 2 && hojeDia == 29 {
		diaDeHoje = 29
		anoDeHoje = 2000
	}
	// Um mês diferente do corrente, válido em qualquer ano.
	outroMes := mesAtual%12 + 1

	criar := func(email, nome, categoria, status, nascimento string) contaSintetica {
		return criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
			Email: email, Nome: nome, Categoria: categoria, Status: status,
			Nascimento: nascimento,
		})
	}

	consulta := criar("agenda31.aniv.consulta@siena.invalid",
		"Aniversariante Consulta", "fem_base", "active",
		nascimento31(anoAtual-20, mesAtual, 1))
	criar("agenda31.aniv.quinze@siena.invalid",
		"Aniversariante Quinze", "fem_comp", "active",
		nascimento31(anoAtual-21, mesAtual, 15))
	criar("agenda31.aniv.hoje@siena.invalid",
		"Aniversariante De Hoje", "masc_comp", "active",
		nascimento31(anoDeHoje, mesAtual, diaDeHoje))
	mudaDeMes := criar("agenda31.aniv.mudanca@siena.invalid",
		"Atleta Que Muda de Mes", "masc_base", "active",
		nascimento31(anoAtual-22, outroMes, 6))
	criar("agenda31.aniv.pendente@siena.invalid",
		"Pendente Nao Aparece", "fem_base", "pending_approval",
		nascimento31(anoAtual-20, mesAtual, 2))
	criar("agenda31.aniv.rejeitada@siena.invalid",
		"Recusada Nao Aparece", "fem_base", "rejected",
		nascimento31(anoAtual-20, mesAtual, 3))
	// Comissão: conta coach com ficha não entra (só role athlete);
	// a sessão de consulta é atleta ativo, nunca a comissão.
	criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "agenda31.aniv.coach@siena.invalid", Nome: "Comissao Nao Aparece",
		Categoria: "fem_base", Papel: "coach", Status: "active",
		Nascimento: nascimento31(anoAtual-30, mesAtual, 4),
	})

	cookieFem := a.abrirSessao(t, consulta)
	// Outra categoria enxerga a mesma lista do clube inteiro. A segunda
	// sessão nasce em outroMes pelo helper local: criarAtletaDoTreino
	// grava nascimento fixo em março e poluiria a lista nesse mês.
	outra := criar("agenda31.aniv.outra@siena.invalid",
		"Atleta de Outra Categoria", "masc_comp", "active",
		nascimento31(anoAtual-20, outroMes, 10))
	cookieOutra := a.abrirSessao(t, outra)

	esperados := []aniversariante31{
		{Nome: "Aniversariante Consulta", Dia: 1, Mes: mesAtual, CategoriaNome: "Feminino Base", PosicaoPrincipal: "Levantadora"},
		{Nome: "Aniversariante Quinze", Dia: 15, Mes: mesAtual, CategoriaNome: "Feminino Competição", PosicaoPrincipal: "Levantadora"},
		{Nome: "Aniversariante De Hoje", Dia: diaDeHoje, Mes: mesAtual, CategoriaNome: "Masculino Competição", PosicaoPrincipal: "Levantadora"},
	}
	sort.Slice(esperados, func(i, j int) bool {
		if esperados[i].Dia != esperados[j].Dia {
			return esperados[i].Dia < esperados[j].Dia
		}
		return esperados[i].Nome < esperados[j].Nome
	})

	conferir := func(corpo []byte, lista aniversarios31, esperados []aniversariante31) {
		t.Helper()
		if lista.Mes != mesAtual || lista.Hoje != hojeDia {
			t.Errorf("referência = mes %d, hoje %d; quer mes %d, hoje %d (America/Sao_Paulo): %s",
				lista.Mes, lista.Hoje, mesAtual, hojeDia, corpo)
		}
		if !slices.Equal(lista.Aniversariantes, esperados) {
			t.Errorf("aniversariantes = %+v, quer %+v: %s", lista.Aniversariantes, esperados, corpo)
		}
		if lista.MesSeguinte == nil {
			t.Errorf("mes_seguinte veio null; quer lista: %s", corpo)
		}
		proibidos := []string{
			`"id"`, `"birth_date"`, `"nascimento"`, `"idade"`, `"age"`, `"ano"`,
			`"categoria"`, `"category"`, `"email"`, `"phone"`, `"telefone"`,
			"Pendente Nao Aparece", "Recusada Nao Aparece", "Comissao Nao Aparece",
		}
		exigirSemVazamento(t, corpo, proibidos...)
		// Nenhum ano de nascimento vaza: os anos sintéticos das fixtures
		// não podem repetir no corpo.
		for _, ano := range []string{
			fmt.Sprintf("%04d", anoAtual-20), fmt.Sprintf("%04d", anoAtual-21),
			fmt.Sprintf("%04d", anoDeHoje),
		} {
			if bytes.Contains(corpo, []byte(ano)) {
				t.Errorf("o payload expôs o ano de nascimento %s: %s", ano, corpo)
			}
		}
	}

	lista, corpo := exigirAniversarios31(t, buscar(t, a.servidor, caminhoDosAniversarios31, cookieFem))
	// O aniversariante do mês seguinte não entra em aniversariantes (mês
	// atual), mas entra em mes_seguinte; a igualdade exata abaixo prova
	// presença e ausência nos dois recortes.
	conferir(corpo, lista, esperados)
	esperadosSeguinte := []aniversariante31{
		{Nome: "Atleta Que Muda de Mes", Dia: 6, Mes: outroMes, CategoriaNome: "Masculino Base", PosicaoPrincipal: "Levantadora"},
		{Nome: "Atleta de Outra Categoria", Dia: 10, Mes: outroMes, CategoriaNome: "Masculino Competição", PosicaoPrincipal: "Levantadora"},
	}
	if !slices.Equal(lista.MesSeguinte, esperadosSeguinte) {
		t.Errorf("mes_seguinte = %+v, quer %+v: %s", lista.MesSeguinte, esperadosSeguinte, corpo)
	}

	listaOutra, corpoOutra := exigirAniversarios31(t, buscar(t, a.servidor, caminhoDosAniversarios31, cookieOutra))
	conferir(corpoOutra, listaOutra, esperados)
	if !slices.Equal(listaOutra.MesSeguinte, esperadosSeguinte) {
		t.Errorf("mes_seguinte da outra sessão = %+v, quer %+v: %s", listaOutra.MesSeguinte, esperadosSeguinte, corpoOutra)
	}

	// A atleta corrige o nascimento (A22) de outro mês para o dia 6 do
	// mês atual: a próxima consulta traz o novo dia/mês, sem o ano.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles SET birth_date = $2::date WHERE user_id = $1::uuid`,
		mudaDeMes.ID, nascimento31(anoAtual-22, mesAtual, 6)); err != nil {
		t.Fatalf("corrigir a data de nascimento: %v", err)
	}
	esperados = append(esperados, aniversariante31{Nome: "Atleta Que Muda de Mes", Dia: 6, Mes: mesAtual, CategoriaNome: "Masculino Base", PosicaoPrincipal: "Levantadora"})
	sort.Slice(esperados, func(i, j int) bool {
		if esperados[i].Dia != esperados[j].Dia {
			return esperados[i].Dia < esperados[j].Dia
		}
		return esperados[i].Nome < esperados[j].Nome
	})
	listaAtual, corpoAtual := exigirAniversarios31(t, buscar(t, a.servidor, caminhoDosAniversarios31, cookieFem))
	conferir(corpoAtual, listaAtual, esperados)
	esperadosSeguinte = []aniversariante31{
		{Nome: "Atleta de Outra Categoria", Dia: 10, Mes: outroMes, CategoriaNome: "Masculino Competição", PosicaoPrincipal: "Levantadora"},
	}
	if !slices.Equal(listaAtual.MesSeguinte, esperadosSeguinte) {
		t.Errorf("mes_seguinte após correção = %+v, quer %+v: %s", listaAtual.MesSeguinte, esperadosSeguinte, corpoAtual)
	}
}

// TestAgendaAtleta31AniversariosVazio: mês civil sem aniversariantes
// ativos devolve lista vazia própria, com mes/hoje ainda presentes.
func TestAgendaAtleta31AniversariosVazio(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	agoraSP := time.Now().In(fusoDoClube)
	mesAtual := int(agoraSP.Month())
	outroMes := mesAtual%12 + 1

	consulta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "agenda31.anivvazio.consulta@siena.invalid", Nome: "Atleta Sem Aniversario no Mes",
		Categoria: "fem_base", Status: "active",
		Nascimento: nascimento31(agoraSP.Year()-20, outroMes, 10),
	})
	cookie := a.abrirSessao(t, consulta)

	lista, corpo := exigirAniversarios31(t, buscar(t, a.servidor, caminhoDosAniversarios31, cookie))
	if lista.Mes != mesAtual || lista.Hoje != agoraSP.Day() {
		t.Fatalf("referência do mês vazio = %+v: %s", lista, corpo)
	}
	if len(lista.Aniversariantes) != 0 {
		t.Fatalf("aniversariantes = %+v, quer vazio: %s", lista.Aniversariantes, corpo)
	}
	if !bytes.Contains(corpo, []byte(`"aniversariantes":[]`)) {
		t.Errorf("lista vazia não veio como []: %s", corpo)
	}
	esperadosSeguinte := []aniversariante31{
		{Nome: "Atleta Sem Aniversario no Mes", Dia: 10, Mes: outroMes, CategoriaNome: "Feminino Base", PosicaoPrincipal: "Levantadora"},
	}
	if !slices.Equal(lista.MesSeguinte, esperadosSeguinte) {
		t.Errorf("mes_seguinte = %+v, quer %+v: %s", lista.MesSeguinte, esperadosSeguinte, corpo)
	}
}

// TestAgendaAtleta31LegadoLigasMesmaSessao: a projeção anterior de
// etapas (GET /api/atleta/agenda) continua no seu contrato, recortada
// pela mesma sessão que recorta o calendário unificado — as etapas do
// legado são as mesmas que aparecem como origem liga em itens.
func TestAgendaAtleta31LegadoLigasMesmaSessao(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	fem := a.criarAtletaDoTreino(t, "agenda31.legado.fem@siena.invalid",
		"Atleta do Legado", "fem_base", "active", posicaoPadraoDoAtleta)
	masc := a.criarAtletaDoTreino(t, "agenda31.legado.masc@siena.invalid",
		"Atleta Masc do Legado", "masc_comp", "active", posicaoPadraoDoAtleta)
	cookieFem := a.abrirSessao(t, fem)
	cookieMasc := a.abrirSessao(t, masc)

	etapa1 := etapaAgenda31(t, a.pool, "fem_base", "Etapa Um do Legado",
		sp31(2027, time.March, 10, 21, 0), false)
	etapa2 := etapaAgenda31(t, a.pool, "fem_base", "Etapa Dois do Legado",
		sp31(2027, time.March, 20, 21, 0), false)
	etapaCancelada := etapaAgenda31(t, a.pool, "fem_base", "Etapa Cancelada do Legado",
		sp31(2027, time.March, 15, 21, 0), true)
	etapaMasc := etapaAgenda31(t, a.pool, "masc_comp", "Etapa Masc do Legado",
		sp31(2027, time.March, 12, 21, 0), false)
	etapaFora := etapaAgenda31(t, a.pool, "fem_base", "Etapa Fora da Janela do Legado",
		sp31(2027, time.April, 2, 21, 0), false)

	janela := "?inicio=" + url.QueryEscape("2027-03-01T00:00:00Z") +
		"&fim=" + url.QueryEscape("2027-04-01T00:00:00Z")

	legado, corpo := exigirEtapasLegadas31(t, buscar(t, a.servidor, caminhoDaAgendaDoAtleta31+janela, cookieFem))
	if len(legado.Etapas) != 2 || legado.Etapas[0].ID != etapa1 || legado.Etapas[1].ID != etapa2 {
		t.Fatalf("legado = %+v, quer as etapas em [início,fim) da fem em ordem: %s", legado.Etapas, corpo)
	}
	if legado.Etapas[0].Titulo != "Etapa Um do Legado" || legado.Etapas[0].Local != "Quadra da Etapa da Agenda" {
		t.Errorf("primeira etapa do legado = %+v: %s", legado.Etapas[0], corpo)
	}
	exigirInstanteDoTreino(t, "inicio", legado.Etapas[0].Inicio, sp31(2027, time.March, 10, 21, 0).UTC())
	for _, proibido := range []string{
		etapaCancelada, etapaMasc, etapaFora,
		"Etapa Cancelada do Legado", "Etapa Masc do Legado", "Etapa Fora da Janela do Legado",
	} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("o legado expôs %q: %s", proibido, corpo)
		}
	}

	// A sessão do masc só enxerga a etapa da própria categoria no legado.
	legadoMasc, _ := exigirEtapasLegadas31(t, buscar(t, a.servidor, caminhoDaAgendaDoAtleta31+janela, cookieMasc))
	if len(legadoMasc.Etapas) != 1 || legadoMasc.Etapas[0].ID != etapaMasc {
		t.Fatalf("legado do masc = %+v, quer só a etapa masc %q", legadoMasc.Etapas, etapaMasc)
	}

	// O intervalo do legado continua validado como antes da Agenda.
	for _, caminho := range []string{
		caminhoDaAgendaDoAtleta31,
		caminhoDaAgendaDoAtleta31 + "?fim=2027-04-01T00:00:00Z",
		caminhoDaAgendaDoAtleta31 + "?inicio=amanha&fim=2027-04-01T00:00:00Z",
		caminhoDaAgendaDoAtleta31 + "?inicio=2027-04-01T00:00:00Z&fim=2027-03-01T00:00:00Z",
		caminhoDaAgendaDoAtleta31 + "?inicio=2027-03-01T00:00:00Z&fim=2027-03-01T00:00:00Z",
	} {
		exigirErroDeTreino(t, buscar(t, a.servidor, caminho, cookieFem),
			http.StatusBadRequest, "invalid_request")
	}

	// Mesma sessão, contrato novo: as mesmas etapas aparecem como
	// origem liga no calendário mensal.
	itens, corpoItens := exigirItensDaAgenda31(t, buscar(t, a.servidor,
		caminhoDosItensDaAgenda31+"?mes=2027-03", cookieFem))
	idsNoCalendario := map[string]bool{}
	for _, item := range itens.Itens {
		if item.Origem == "liga" {
			idsNoCalendario[item.ID] = true
			if item.Tipo != "competicao" || item.Destino != destinoDaEtapa31(item.ID) {
				t.Errorf("etapa %q no calendário = tipo %q destino %q, quer competicao/%q: %s",
					item.ID, item.Tipo, item.Destino, destinoDaEtapa31(item.ID), corpoItens)
			}
		}
	}
	if !idsNoCalendario[etapa1] || !idsNoCalendario[etapa2] {
		t.Errorf("o calendário não trouxe as etapas do legado %q/%q: %s", etapa1, etapa2, corpoItens)
	}
	if idsNoCalendario[etapaCancelada] || idsNoCalendario[etapaMasc] {
		t.Errorf("o calendário trouxe etapa cancelada/alheia do legado: %s", corpoItens)
	}
}
