package httpapi_test

// Testes do contrato HTTP de convocação da Change 5, tarefa 3.1: candidatos
// de B05 por grupo, publicação atômica após o prazo, lista de A16 e projeção
// da agenda da 3.2, exercitados pelo roteador real com sessão de teste e
// PostgreSQL descartável. Os helpers de sessão, contas, etapas e
// disponibilidades são os de treinos*_test.go e etapas_test.go deste pacote,
// sem duplicar harness.
//
// CONTRATO HTTP ESPERADO DE 3.2 (definido por estes testes)
//
// Rotas (Cache-Control: no-store e erro no envelope único
// {"error":{"code","message"}}):
//
//   - GET  /api/admin/etapas/{id}/candidatos
//     (admin ativo) -> 200
//     {"categoria":"fem_base","estado":"closed_waiting_list","revisao":2,
//      "grupos":[{"grupo":"setter","vagas":2,"candidatos":
//        [{"id":"<uuid>","nome":"...","posicao_principal":"Levantadora",
//          "posicao_secundaria":"Central"|null,"grupo":"setter"}]}]}
//     Os seis grupos vêm sempre, na ordem do catálogo (setter,
//     outside_hitter, middle_blocker, opposite, libero, unassigned), com
//     as vagas gravadas na etapa. O decodificador também aceita o mesmo
//     objeto envelopado em {"montagem":...}. Somente atletas ativos, da
//     categoria da etapa, com disponibilidade afirmativa entram; o grupo
//     é o da posição principal normalizada (variantes masculina/feminina
//     do catálogo), e a secundária só vale quando a principal está
//     vazia. Principal não vazia sem grupo reconhecido cai em
//     unassigned mesmo com a secundária reconhecida (ex.: Treinadora
//     com secundária Central). A principal vazia não existe na produção
//     (primary_position NOT NULL com CHECK de não vazio), então esse
//     caso só é exercitado na fixture isolada do pacote ligas.
//   - POST /api/admin/etapas/{id}/publicacao
//     (admin ativo, origem do app) corpo fechado
//     {"revisao":<int>,"convocados":[{"atleta_id":"<uuid>","grupo":"setter"}]}
//     revisao é a revisão vigente da etapa e é obrigatória. Sucesso:
//     200/201 com {"etapa":{...estado "published", revisão +1...},
//     "convocados":[{"id","nome","grupo"}]}; o decodificador aceita a
//     etapa direta sem a lista, e o banco é a prova estrita (call_ups com
//     atleta e grupo persistido, published_at e estado). A publicação é
//     efetiva desde o instante do prazo, inclusive com o estado ainda
//     open_availability (job atrasado), e em closed_waiting_list; antes
//     do prazo é recusada. Seleção com indisponível, atleta de outra
//     categoria ou inativo na publicação, duplicado, grupo divergente
//     do grupo efetivo, grupo acima das vagas ou atleta inexistente é
//     recusada integralmente (400/403/409/422, envelope de erro) sem
//     gravar lista, estado ou evento. Publicar de novo, com revisão
//     obsoleta ou concorrente perdedora, é recusado (403/409/422);
//     repetir com a revisão vigente depois de publicada também não
//     altera a lista já gravada.
//   - GET /api/atleta/etapas/{id}/lista (atleta ativo, categoria da sessão)
//     -> 200 {"etapa":{...},"convocado":<bool do titular>,
//     "convocados":[{"id","nome","grupo"}]}. Convocado e não convocado
//     da mesma categoria recebem a mesma lista; o bool pessoal é a
//     única diferença. Atleta de outra categoria recebe 404 not_found
//     sem nenhum dado da lista. Etapa ainda não publicada é recusada
//     (403/404/409) sem vazar convocados.
//   - GET /api/atleta/agenda?inicio=<RFC3339>&fim=<RFC3339>
//     (atleta ativo, categoria derivada da sessão) -> 200
//     {"etapas":[{"id","liga","titulo","inicio","local"}]} somente com
//     esses campos, das etapas não canceladas com inicio em [inicio,fim)
//     (início inclusivo, fim exclusivo), ordenadas por início e id.
//     Intervalo ausente, malformado ou com fim <= início responde
//     400/422. A projeção não carrega disponibilidade, convocados nem
//     identificadores de atletas.
//
// Sem sessão, 401 unauthorized; papel errado, 403 forbidden; mutação
// sem origem do app, 403. Etapa inexistente ou malformada nas rotas de
// admin responde 404 not_found. Os avisos de publicação (fila/push) são
// da tarefa 4.1/4.2 e não são exercitados aqui.
//
// O relógio do roteador é o real: as fronteiras usam folga de minutos
// (prazo já passado com o estado persistido ainda aberto prova o job
// atrasado). A fronteira exata do instante do prazo, com o relógio
// injetado do serviço, está em api/internal/ligas/convocacao_test.go.
// Antes de 3.2 estas rotas respondem 404 e os testes falham por
// comportamento ausente — o vermelho executável da tarefa.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const caminhoDaAgendaDoAtleta31 = "/api/atleta/agenda"

func caminhoDosCandidatos31(id string) string {
	return caminhoDaEtapaDoAdminHTTP(id) + "/candidatos"
}

func caminhoDaPublicacao31(id string) string {
	return caminhoDaEtapaDoAdminHTTP(id) + "/publicacao"
}

func caminhoDaListaPublicada31(id string) string {
	return caminhoDaEtapaDoAtletaHTTP(id) + "/lista"
}

// candidato31 é um atleta elegível de B05 no grupo efetivo.
type candidato31 struct {
	ID                string  `json:"id"`
	Nome              string  `json:"nome"`
	PosicaoPrincipal  string  `json:"posicao_principal"`
	PosicaoSecundaria *string `json:"posicao_secundaria"`
	Grupo             string  `json:"grupo"`
}

// grupoDeCandidatos31 agrupa os elegíveis de um grupo com suas vagas.
type grupoDeCandidatos31 struct {
	Grupo      string        `json:"grupo"`
	Vagas      int           `json:"vagas"`
	Candidatos []candidato31 `json:"candidatos"`
}

// candidatosResposta31 é o corpo de GET .../candidatos: categoria, estado
// e revisão da etapa mais os seis grupos. Aceita também o envelope
// {"montagem":{...}} e os campos da etapa vindos de "etapa".
type candidatosResposta31 struct {
	Categoria string               `json:"categoria"`
	Estado    string               `json:"estado"`
	Revisao   int                  `json:"revisao"`
	Grupos    []grupoDeCandidatos31 `json:"grupos"`
}

func (r *candidatosResposta31) UnmarshalJSON(dados []byte) error {
	var bruto struct {
		Categoria string               `json:"categoria"`
		Estado    string               `json:"estado"`
		Revisao   int                  `json:"revisao"`
		Grupos    []grupoDeCandidatos31 `json:"grupos"`
		Etapa     *etapaNaApi          `json:"etapa"`
		Montagem  *struct {
			Categoria string               `json:"categoria"`
			Estado    string               `json:"estado"`
			Revisao   int                  `json:"revisao"`
			Grupos    []grupoDeCandidatos31 `json:"grupos"`
			Etapa     *etapaNaApi          `json:"etapa"`
		} `json:"montagem"`
	}
	if err := json.Unmarshal(dados, &bruto); err != nil {
		return err
	}
	if bruto.Grupos == nil && bruto.Montagem != nil {
		bruto.Categoria = bruto.Montagem.Categoria
		bruto.Estado = bruto.Montagem.Estado
		bruto.Revisao = bruto.Montagem.Revisao
		bruto.Grupos = bruto.Montagem.Grupos
		if bruto.Etapa == nil {
			bruto.Etapa = bruto.Montagem.Etapa
		}
	}
	*r = candidatosResposta31{
		Categoria: bruto.Categoria,
		Estado:    bruto.Estado,
		Revisao:   bruto.Revisao,
		Grupos:    bruto.Grupos,
	}
	if bruto.Etapa != nil {
		if r.Categoria == "" {
			r.Categoria = bruto.Etapa.Categoria
		}
		if r.Estado == "" {
			r.Estado = bruto.Etapa.Estado
		}
		if r.Revisao == 0 {
			r.Revisao = bruto.Etapa.Revisao
		}
	}
	return nil
}

// selecionado31 é um item do corpo de POST .../publicacao.
type selecionado31 struct {
	AtletaID string `json:"atleta_id"`
	Grupo    string `json:"grupo"`
}

// pedidoDePublicacao31 é o corpo fechado da publicação. A revisão vigente
// da etapa é obrigatória para serializar com edição/concorrência.
type pedidoDePublicacao31 struct {
	Revisao    int             `json:"revisao"`
	Convocados []selecionado31 `json:"convocados"`
}

// convocado31 é um convocado da resposta da publicação e da lista de A16.
type convocado31 struct {
	ID    string `json:"id"`
	Nome  string `json:"nome"`
	Grupo string `json:"grupo"`
}

// listaPublicada31 aceita a etapa envelopada em "etapa" ou plana, e o
// indicador pessoal em "convocado", "eu_convocado" ou "minha_convocacao".
type listaPublicada31 struct {
	Etapa     etapaNaApi
	Convocado bool
	Convocados []convocado31
}

func (l *listaPublicada31) UnmarshalJSON(dados []byte) error {
	var bruto struct {
		Etapa           *etapaNaApi   `json:"etapa"`
		Convocado       *bool         `json:"convocado"`
		EuConvocado     *bool         `json:"eu_convocado"`
		MinhaConvocacao *bool         `json:"minha_convocacao"`
		Convocados      []convocado31 `json:"convocados"`
	}
	if err := json.Unmarshal(dados, &bruto); err != nil {
		return err
	}
	etapa := bruto.Etapa
	if etapa == nil {
		var plana etapaNaApi
		if err := json.Unmarshal(dados, &plana); err != nil {
			return err
		}
		etapa = &plana
	}
	pessoal := false
	for _, ponteiro := range []*bool{bruto.Convocado, bruto.EuConvocado, bruto.MinhaConvocacao} {
		if ponteiro != nil {
			pessoal = *ponteiro
			break
		}
	}
	*l = listaPublicada31{Etapa: *etapa, Convocado: pessoal, Convocados: bruto.Convocados}
	return nil
}

// etapaDaAgenda31 é o item da projeção da agenda: só identidade, liga,
// título, início e local, sem nenhum dado de participação.
type etapaDaAgenda31 struct {
	ID     string `json:"id"`
	Liga   string `json:"liga"`
	Titulo string `json:"titulo"`
	Inicio string `json:"inicio"`
	Local  string `json:"local"`
}

type agendaResposta31 struct {
	Etapas []etapaDaAgenda31 `json:"etapas"`
}

func ptrTextoConvocacao31(valor string) *string {
	return &valor
}

// criarAtletaConvocacao31 cria a conta e a ficha com principal e
// secundária explícitas, para exercitar o agrupamento de B05.
func criarAtletaConvocacao31(
	t *testing.T,
	a *ambienteDeTreinos,
	email, nome, categoria, status, principal string,
	secundaria *string,
) contaSintetica {
	t.Helper()

	conta := a.criarContaDoTreino(t, email, "athlete", status)
	var secundariaSQL any
	if secundaria != nil {
		secundariaSQL = *secundaria
	}
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, secondary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14'::date, $3, $4, $5)`,
		conta.ID, nome, principal, secundariaSQL, categoria); err != nil {
		t.Fatalf("criar a ficha %q: %v", email, err)
	}
	return conta
}

func disponivelConvocacao31(t *testing.T, a *ambienteDeTreinos, etapaID, atletaID string, disponivel bool) {
	t.Helper()
	inserirDisponibilidadeDeTesteHTTP(t, a.pool, etapaID, atletaID, disponivel, 1)
}

// vagasConvocacao31 monta o mapa completo dos seis grupos.
func vagasConvocacao31(setter, outside, middle, opposite, libero, unassigned int) map[string]int {
	return map[string]int{
		"setter":         setter,
		"outside_hitter": outside,
		"middle_blocker": middle,
		"opposite":       opposite,
		"libero":         libero,
		"unassigned":     unassigned,
	}
}

// instantesFechados31 devolve início futuro com prazo e previsão já
// passados em relação ao relógio real do roteador HTTP.
func instantesFechados31() (inicio, prazo, previsao time.Time) {
	agora := time.Now().UTC().Truncate(time.Second)
	return agora.Add(48 * time.Hour), agora.Add(-2 * time.Hour), agora.Add(-time.Hour)
}

func etapaConvocacao31(
	t *testing.T,
	a *ambienteDeTreinos,
	titulo, categoria, estado string,
	revisao int,
	inicio, prazo, previsao time.Time,
	vagas map[string]int,
) string {
	t.Helper()

	return inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria:            categoria,
		Titulo:               titulo,
		Inicio:               inicio,
		Local:                "Quadra " + titulo,
		PrazoDisponibilidade: prazo,
		PrevisaoPublicacao:   previsao,
		Estado:               estado,
		Revisao:              revisao,
		Vagas:                vagas,
	})
}

// lerConvocacoes31 devolve atleta -> grupo persistido em call_ups.
func lerConvocacoes31(t *testing.T, pool *pgxpool.Pool, etapaID string) map[string]string {
	t.Helper()

	linhas, err := pool.Query(t.Context(), `
SELECT athlete_id::text, position_group
FROM call_ups
WHERE stage_id = $1::uuid
ORDER BY athlete_id`, etapaID)
	if err != nil {
		t.Fatalf("ler as convocações da etapa %q: %v", etapaID, err)
	}
	defer linhas.Close()

	convocados := make(map[string]string)
	for linhas.Next() {
		var (
			atletaID string
			grupo    string
		)
		if err := linhas.Scan(&atletaID, &grupo); err != nil {
			t.Fatalf("ler a convocação da etapa %q: %v", etapaID, err)
		}
		if _, duplicado := convocados[atletaID]; duplicado {
			t.Fatalf("convocação duplicada para o atleta %q na etapa %q", atletaID, etapaID)
		}
		convocados[atletaID] = grupo
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler as convocações da etapa %q: %v", etapaID, err)
	}
	return convocados
}

func exigirConvocacoes31(t *testing.T, contexto string, pool *pgxpool.Pool, etapaID string, esperado map[string]string) {
	t.Helper()

	obtidas := lerConvocacoes31(t, pool, etapaID)
	if len(obtidas) != len(esperado) {
		t.Fatalf("%s: convocações no banco = %v, quer exatamente %v", contexto, obtidas, esperado)
	}
	for atletaID, grupo := range esperado {
		if obtidas[atletaID] != grupo {
			t.Errorf("%s: grupo persistido do atleta %q = %q, quer %q", contexto, atletaID, obtidas[atletaID], grupo)
		}
	}
}

// exigirPublicacaoAusente31 prova a rejeição integral: nenhuma linha em
// call_ups, estado e revisão intactos e nenhum published_at.
func exigirPublicacaoAusente31(t *testing.T, pool *pgxpool.Pool, etapaID, estado string, revisao int) {
	t.Helper()

	if total := contarConvocacoesDaEtapaHTTP(t, pool, etapaID); total != 0 {
		t.Fatalf("a publicação recusada gravou %d convocação(ões) na etapa %q", total, etapaID)
	}
	gravada := exigirEtapaNoBancoHTTP(t, pool, etapaID, estado)
	if gravada.Revisao != revisao {
		t.Errorf("revisão da etapa recusada = %d, quer %d intacta", gravada.Revisao, revisao)
	}
	if gravada.Publicado.Valid {
		t.Errorf("published_at preenchido numa publicação recusada: %v", gravada.Publicado.Time)
	}
}

func requisitarPublicacao31(
	t *testing.T,
	a *ambienteDeTreinos,
	etapaID string,
	pedido pedidoDePublicacao31,
	origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()
	return requisitarEtapaHTTP(t, a.servidor, http.MethodPost,
		caminhoDaPublicacao31(etapaID), pedido, origem, cookie)
}

// exigirPublicacaoRecusada31 aceita qualquer recusa de domínio da
// publicação (400/403/409/422) no envelope único de erro; 404 e 500 não
// são recusas de seleção.
func exigirPublicacaoRecusada31(t *testing.T, resp *http.Response) {
	t.Helper()

	exigirStatusAceito(t, resp,
		http.StatusBadRequest, http.StatusForbidden,
		http.StatusConflict, http.StatusUnprocessableEntity)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if strings.TrimSpace(erro.Erro.Codigo) == "" || strings.TrimSpace(erro.Erro.Mensagem) == "" {
		t.Errorf("recusa de publicação sem código ou mensagem: %s", corpo)
	}
}

func exigirCandidatos31(t *testing.T, resp *http.Response) (candidatosResposta31, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	resposta := decodificarCorpo[candidatosResposta31](t, corpo)
	if resposta.Grupos == nil {
		t.Fatalf("candidatos sem os grupos: %s", corpo)
	}
	return resposta, corpo
}

func decodificarPublicacao31(t *testing.T, resp *http.Response) (listaPublicada31, []byte) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusOK, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	resposta := decodificarCorpo[listaPublicada31](t, corpo)
	if resposta.Etapa.ID == "" {
		t.Fatalf("publicação sem a etapa no corpo: %s", corpo)
	}
	return resposta, corpo
}

func exigirListaPublicada31(t *testing.T, resp *http.Response) (listaPublicada31, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	resposta := decodificarCorpo[listaPublicada31](t, corpo)
	if resposta.Etapa.ID == "" {
		t.Fatalf("lista sem a etapa no corpo: %s", corpo)
	}
	if resposta.Convocados == nil {
		t.Fatalf("lista publicada com convocados null: %s", corpo)
	}
	return resposta, corpo
}

func exigirConvocadosNaResposta31(t *testing.T, contexto string, resposta listaPublicada31, esperado map[string]string) {
	t.Helper()

	if len(resposta.Convocados) != len(esperado) {
		t.Fatalf("%s: convocados na resposta = %+v, quer exatamente %v", contexto, resposta.Convocados, esperado)
	}
	for _, convocado := range resposta.Convocados {
		grupo, presente := esperado[convocado.ID]
		if !presente {
			t.Errorf("%s: convocado inesperado %q (%s)", contexto, convocado.ID, convocado.Nome)
			continue
		}
		if convocado.Grupo != grupo {
			t.Errorf("%s: grupo do convocado %q = %q, quer %q", contexto, convocado.ID, convocado.Grupo, grupo)
		}
		if strings.TrimSpace(convocado.Nome) == "" {
			t.Errorf("%s: convocado %q sem nome na resposta", contexto, convocado.ID)
		}
	}
}

func gruposDosCandidatos31(t *testing.T, resposta candidatosResposta31, grupo string) []candidato31 {
	t.Helper()

	for _, g := range resposta.Grupos {
		if g.Grupo == grupo {
			return g.Candidatos
		}
	}
	t.Fatalf("grupo %q ausente nos candidatos: %+v", grupo, resposta.Grupos)
	return nil
}

func exigirCandidatosDoGrupo31(
	t *testing.T,
	contexto string,
	resposta candidatosResposta31,
	grupo string,
	esperado map[string]string, // atleta -> nome
) {
	t.Helper()

	candidatos := gruposDosCandidatos31(t, resposta, grupo)
	if len(candidatos) != len(esperado) {
		t.Fatalf("%s: candidatos do grupo %q = %+v, quer exatamente %v como id->nome", contexto, grupo, candidatos, esperado)
	}
	for _, candidato := range candidatos {
		nome, presente := esperado[candidato.ID]
		if !presente {
			t.Errorf("%s: candidato inesperado no grupo %q: %q (%q)", contexto, grupo, candidato.ID, candidato.Nome)
			continue
		}
		if candidato.Nome != nome {
			t.Errorf("%s: candidato %q = nome %q, quer %q", contexto, candidato.ID, candidato.Nome, nome)
		}
		if candidato.Grupo != grupo {
			t.Errorf("%s: grupo do candidato %q = %q, quer o grupo %q da listagem", contexto, candidato.ID, candidato.Grupo, grupo)
		}
		exigirUUIDDeTreino(t, candidato.ID)
	}
	for atletaID := range esperado {
		encontrado := false
		for _, candidato := range candidatos {
			if candidato.ID == atletaID {
				encontrado = true
				break
			}
		}
		if !encontrado {
			t.Errorf("%s: candidato esperado %q ausente do grupo %q", contexto, atletaID, grupo)
		}
	}
}

func encontrarCandidato31(t *testing.T, resposta candidatosResposta31, atletaID string) candidato31 {
	t.Helper()

	for _, grupo := range resposta.Grupos {
		for _, candidato := range grupo.Candidatos {
			if candidato.ID == atletaID {
				return candidato
			}
		}
	}
	t.Fatalf("candidato %q não está na resposta de B05", atletaID)
	return candidato31{}
}

func mesmaListaDeConvocados31(a, b []convocado31) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// resultadoDePublicacao31 permite disparar publicações em goroutines sem
// chamar t.Fatalf fora da goroutine do teste.
type resultadoDePublicacao31 struct {
	Status int
	Corpo  []byte
}

func executarPublicacao31(servidor http.Handler, caminho string, corpo []byte, cookie *http.Cookie) resultadoDePublicacao31 {
	req := httptest.NewRequest(http.MethodPost, caminho, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	req.AddCookie(cookie)

	rec := httptest.NewRecorder()
	servidor.ServeHTTP(rec, req)
	resp := rec.Result()
	defer resp.Body.Close()
	dados, _ := io.ReadAll(resp.Body)
	return resultadoDePublicacao31{Status: resp.StatusCode, Corpo: dados}
}

// TestConvocacaoRotasProtegidas é o vermelho de contrato: antes de 3.2
// as rotas novas respondem 404; depois, sem sessão é 401 e papel errado
// é 403, sempre no-store.
func TestConvocacaoRotasProtegidas(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "convocacao.rotas.admin@siena.invalid", "admin", "active")
	atleta := a.criarAtletaDoTreino(t, "convocacao.rotas.atleta@siena.invalid",
		"Atleta das Rotas", "fem_base", "active", posicaoPadraoDoAtleta)
	cookieAdmin := a.abrirSessao(t, admin)
	cookieAtleta := a.abrirSessao(t, atleta)

	id := uuidDaEtapaInexistenteHTTP
	pedido := pedidoDePublicacao31{
		Revisao:    1,
		Convocados: []selecionado31{{AtletaID: atleta.ID, Grupo: "setter"}},
	}
	agenda := caminhoDaAgendaDoAtleta31 + "?inicio=2026-12-20T00:00:00Z&fim=2026-12-27T00:00:00Z"

	t.Run("sem sessão", func(t *testing.T) {
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDosCandidatos31(id), nil),
			http.StatusUnauthorized, "unauthorized")
		exigirErroDeTreino(t, requisitarPublicacao31(t, a, id, pedido, origemDaWeb, nil),
			http.StatusUnauthorized, "unauthorized")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaListaPublicada31(id), nil),
			http.StatusUnauthorized, "unauthorized")
		exigirErroDeTreino(t, buscar(t, a.servidor, agenda, nil),
			http.StatusUnauthorized, "unauthorized")
	})

	t.Run("papel errado", func(t *testing.T) {
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDosCandidatos31(id), cookieAtleta),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, requisitarPublicacao31(t, a, id, pedido, origemDaWeb, cookieAtleta),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaListaPublicada31(id), cookieAdmin),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, buscar(t, a.servidor, agenda, cookieAdmin),
			http.StatusForbidden, "forbidden")
	})

	t.Run("mutação sem origem do app", func(t *testing.T) {
		exigirErroDeTreino(t, requisitarPublicacao31(t, a, id, pedido, "", cookieAdmin),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, requisitarPublicacao31(t, a, id, pedido, "http://malicioso.invalid", cookieAdmin),
			http.StatusForbidden, "forbidden")
	})
}

// TestConvocacaoCandidatosB05AgrupamentoEElegibilidade cobre a montagem
// de B05: somente ativos da categoria com disponibilidade afirmativa,
// agrupados pelo grupo efetivo (principal válida com prioridade sobre
// a secundária, secundária somente com a principal vazia, principal
// não vazia sem grupo reconhecido em Sem posição, variantes
// masculino/feminino do catálogo) com as vagas de cada grupo.
func TestConvocacaoCandidatosB05AgrupamentoEElegibilidade(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "convocacao.candidatos.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	inicio, prazo, previsao := instantesFechados31()
	vagas := vagasConvocacao31(2, 2, 1, 1, 1, 1)
	etapaID := etapaConvocacao31(t, a, "Etapa B05", "fem_base", "closed_waiting_list", 2,
		inicio, prazo, previsao, vagas)

	setterPrincipal := criarAtletaConvocacao31(t, a, "convocacao.cand.setter@siena.invalid",
		"Setter Principal", "fem_base", "active", "Levantadora", ptrTextoConvocacao31("Central"))
	ponteiroMasc := criarAtletaConvocacao31(t, a, "convocacao.cand.ponteiro@siena.invalid",
		"Ponteiro Masc", "fem_base", "active", "Ponteiro", nil)
	ponteiraFem := criarAtletaConvocacao31(t, a, "convocacao.cand.ponteira.fem@siena.invalid",
		"Ponteira Fem", "fem_base", "active", "Ponteira", nil)
	opostaFem := criarAtletaConvocacao31(t, a, "convocacao.cand.oposta@siena.invalid",
		"Oposta Fem", "fem_base", "active", "Oposta", nil)
	libero := criarAtletaConvocacao31(t, a, "convocacao.cand.libero@siena.invalid",
		"Libero Titular", "fem_base", "active", "Líbero", nil)
	centralValida := criarAtletaConvocacao31(t, a, "convocacao.cand.central@siena.invalid",
		"Central Valida", "fem_base", "active", "Central", nil)
	treinadoraComCentral := criarAtletaConvocacao31(t, a, "convocacao.cand.treinadora.central@siena.invalid",
		"Treinadora Com Central", "fem_base", "active", "Treinadora", ptrTextoConvocacao31("Central"))
	semPosicao := criarAtletaConvocacao31(t, a, "convocacao.cand.sem.posicao@siena.invalid",
		"Sem Posicao Definida", "fem_base", "active", "Diretora", nil)
	indisponivel := criarAtletaConvocacao31(t, a, "convocacao.cand.indisponivel@siena.invalid",
		"Indisponivel Setter", "fem_base", "active", "Levantadora", nil)
	semResposta := criarAtletaConvocacao31(t, a, "convocacao.cand.sem.resposta@siena.invalid",
		"Sem Resposta Ponteira", "fem_base", "active", "Ponteira", nil)
	pendente := criarAtletaConvocacao31(t, a, "convocacao.cand.pendente@siena.invalid",
		"Pendente Central", "fem_base", "pending_approval", "Central", nil)
	outraCategoria := criarAtletaConvocacao31(t, a, "convocacao.cand.outra@siena.invalid",
		"Outra Categoria Setter", "masc_comp", "active", "Levantadora", nil)

	disponivelConvocacao31(t, a, etapaID, setterPrincipal.ID, true)
	disponivelConvocacao31(t, a, etapaID, ponteiroMasc.ID, true)
	disponivelConvocacao31(t, a, etapaID, ponteiraFem.ID, true)
	disponivelConvocacao31(t, a, etapaID, opostaFem.ID, true)
	disponivelConvocacao31(t, a, etapaID, libero.ID, true)
	disponivelConvocacao31(t, a, etapaID, centralValida.ID, true)
	disponivelConvocacao31(t, a, etapaID, treinadoraComCentral.ID, true)
	disponivelConvocacao31(t, a, etapaID, semPosicao.ID, true)
	disponivelConvocacao31(t, a, etapaID, indisponivel.ID, false)
	disponivelConvocacao31(t, a, etapaID, pendente.ID, true)
	disponivelConvocacao31(t, a, etapaID, outraCategoria.ID, true)
	// semResposta não tem linha em stage_availabilities.

	resposta, corpo := exigirCandidatos31(t,
		buscar(t, a.servidor, caminhoDosCandidatos31(etapaID), cookieAdmin))

	if resposta.Categoria != "fem_base" || resposta.Estado != "closed_waiting_list" || resposta.Revisao != 2 {
		t.Errorf("montagem = categoria %q, estado %q, revisão %d; quer fem_base/closed_waiting_list/2",
			resposta.Categoria, resposta.Estado, resposta.Revisao)
	}
	if len(resposta.Grupos) != len(gruposDasEtapasHTTP) {
		t.Fatalf("grupos = %+v, quer os seis do catálogo", resposta.Grupos)
	}
	for i, grupo := range gruposDasEtapasHTTP {
		if resposta.Grupos[i].Grupo != grupo {
			t.Errorf("grupos[%d] = %q, quer %q na ordem do catálogo", i, resposta.Grupos[i].Grupo, grupo)
		}
		if resposta.Grupos[i].Vagas != vagas[grupo] {
			t.Errorf("vagas do grupo %q = %d, quer %d", grupo, resposta.Grupos[i].Vagas, vagas[grupo])
		}
	}

	exigirCandidatosDoGrupo31(t, "B05", resposta, "setter", map[string]string{
		setterPrincipal.ID: "Setter Principal",
	})
	exigirCandidatosDoGrupo31(t, "B05", resposta, "outside_hitter", map[string]string{
		ponteiroMasc.ID: "Ponteiro Masc",
		ponteiraFem.ID: "Ponteira Fem",
	})
	exigirCandidatosDoGrupo31(t, "B05", resposta, "middle_blocker", map[string]string{
		centralValida.ID: "Central Valida",
	})
	exigirCandidatosDoGrupo31(t, "B05", resposta, "opposite", map[string]string{
		opostaFem.ID: "Oposta Fem",
	})
	exigirCandidatosDoGrupo31(t, "B05", resposta, "libero", map[string]string{
		libero.ID: "Libero Titular",
	})
	exigirCandidatosDoGrupo31(t, "B05", resposta, "unassigned", map[string]string{
		semPosicao.ID:          "Sem Posicao Definida",
		treinadoraComCentral.ID: "Treinadora Com Central",
	})

	// A principal válida prevalece sobre a secundária; principal não
	// vazia sem grupo reconhecido vai para Sem posição e a secundária
	// reconhecida não muda isso (ela só vale com a principal vazia,
	// caso que a produção impede e que o pacote ligas cobre isolado).
	principal := encontrarCandidato31(t, resposta, setterPrincipal.ID)
	if principal.PosicaoPrincipal != "Levantadora" || principal.PosicaoSecundaria == nil || *principal.PosicaoSecundaria != "Central" {
		t.Errorf("candidato setter = principal %q, secundária %v; quer Levantadora/Central preservadas",
			principal.PosicaoPrincipal, principal.PosicaoSecundaria)
	}
	if principal.Grupo != "setter" {
		t.Errorf("a principal válida não prevaleceu: grupo = %q, quer setter", principal.Grupo)
	}
	secundaria := encontrarCandidato31(t, resposta, treinadoraComCentral.ID)
	if secundaria.PosicaoPrincipal != "Treinadora" || secundaria.PosicaoSecundaria == nil || *secundaria.PosicaoSecundaria != "Central" {
		t.Errorf("candidato sem grupo = principal %q, secundária %v; quer Treinadora/Central preservadas",
			secundaria.PosicaoPrincipal, secundaria.PosicaoSecundaria)
	}
	if secundaria.Grupo != "unassigned" {
		t.Errorf("principal não vazia sem grupo reconhecido = grupo %q, quer unassigned (a secundária Central não vale)", secundaria.Grupo)
	}

	// Excluídos não aparecem nem pelo id nem pelo nome.
	for _, excluido := range []contaSintetica{indisponivel, semResposta, pendente, outraCategoria} {
		if bytes.Contains(corpo, []byte(excluido.ID)) {
			t.Errorf("B05 expôs o id do atleta excluído %q: %s", excluido.ID, corpo)
		}
	}
	for _, nome := range []string{"Indisponivel Setter", "Sem Resposta Ponteira", "Pendente Central", "Outra Categoria Setter"} {
		if bytes.Contains(corpo, []byte(nome)) {
			t.Errorf("B05 expôs o nome do atleta excluído %q: %s", nome, corpo)
		}
	}

	exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDosCandidatos31(uuidDaEtapaInexistenteHTTP), cookieAdmin),
		http.StatusNotFound, "not_found")
	exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDosCandidatos31("nao-e-um-uuid"), cookieAdmin),
		http.StatusNotFound, "not_found")
}

// TestConvocacaoPublicacaoAposPrazoComJobAtrasado publica com o estado
// persistido ainda open_availability mas o prazo já passado: o
// encerramento é efetivo pelo relógio e a lista grava uma vez só, com
// estado, published_at, revisão e grupos persistidos conferidos.
func TestConvocacaoPublicacaoAposPrazoComJobAtrasado(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "convocacao.publicacao.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	inicio, prazo, previsao := instantesFechados31()
	etapaID := etapaConvocacao31(t, a, "Etapa Job Atrasado", "fem_base", "open_availability", 1,
		inicio, prazo, previsao, vagasConvocacao31(1, 1, 1, 1, 1, 1))

	setter := criarAtletaConvocacao31(t, a, "convocacao.pub.setter@siena.invalid",
		"Setter Publicado", "fem_base", "active", "Levantadora", nil)
	libero := criarAtletaConvocacao31(t, a, "convocacao.pub.libero@siena.invalid",
		"Libero Publicado", "fem_base", "active", "Líbero", nil)
	disponivelConvocacao31(t, a, etapaID, setter.ID, true)
	disponivelConvocacao31(t, a, etapaID, libero.ID, true)

	esperado := map[string]string{setter.ID: "setter", libero.ID: "libero"}
	pedido := pedidoDePublicacao31{
		Revisao: 1,
		Convocados: []selecionado31{
			{AtletaID: setter.ID, Grupo: "setter"},
			{AtletaID: libero.ID, Grupo: "libero"},
		},
	}

	janelaInicio := time.Now().UTC().Add(-time.Minute)
	resposta, _ := decodificarPublicacao31(t,
		requisitarPublicacao31(t, a, etapaID, pedido, origemDaWeb, cookieAdmin))
	janelaFim := time.Now().UTC().Add(time.Minute)

	if resposta.Etapa.ID != etapaID || resposta.Etapa.Estado != "published" || resposta.Etapa.Revisao != 2 {
		t.Errorf("publicação = id %q, estado %q, revisão %d; quer a etapa published com revisão 2",
			resposta.Etapa.ID, resposta.Etapa.Estado, resposta.Etapa.Revisao)
	}
	if len(resposta.Convocados) > 0 {
		exigirConvocadosNaResposta31(t, "publicação com job atrasado", resposta, esperado)
	}

	gravada := exigirEtapaNoBancoHTTP(t, a.pool, etapaID, "published")
	if !gravada.Publicado.Valid {
		t.Fatalf("etapa publicada sem published_at no banco: %+v", gravada)
	}
	if gravada.Publicado.Time.Before(janelaInicio) || gravada.Publicado.Time.After(janelaFim) {
		t.Errorf("published_at = %v, fora da janela da publicação %v..%v",
			gravada.Publicado.Time, janelaInicio, janelaFim)
	}
	if gravada.Revisao != 2 {
		t.Errorf("revisão publicada = %d, quer 2 (1 + a publicação)", gravada.Revisao)
	}
	exigirConvocacoes31(t, "publicação com job atrasado", a.pool, etapaID, esperado)

	// Repetir a mesma publicação não grava de novo nem move o registro.
	exigirPublicacaoRecusada31(t, requisitarPublicacao31(t, a, etapaID, pedido, origemDaWeb, cookieAdmin))
	depois := exigirEtapaNoBancoHTTP(t, a.pool, etapaID, "published")
	if !depois.Publicado.Time.Equal(gravada.Publicado.Time) || depois.Revisao != 2 {
		t.Errorf("repetir a publicação alterou a etapa: antes %+v, depois %+v", gravada, depois)
	}
	exigirConvocacoes31(t, "repetição da publicação", a.pool, etapaID, esperado)

	t.Run("caminho normal em closed_waiting_list", func(t *testing.T) {
		etapaFechada := etapaConvocacao31(t, a, "Etapa Fechada Normal", "fem_base", "closed_waiting_list", 3,
			inicio, prazo, previsao, vagasConvocacao31(1, 1, 1, 1, 1, 1))
		ponteira := criarAtletaConvocacao31(t, a, "convocacao.pub.ponteira@siena.invalid",
			"Ponteira Publicada", "fem_base", "active", "Ponteira", nil)
		disponivelConvocacao31(t, a, etapaFechada, ponteira.ID, true)

		resp := requisitarPublicacao31(t, a, etapaFechada, pedidoDePublicacao31{
			Revisao:    3,
			Convocados: []selecionado31{{AtletaID: ponteira.ID, Grupo: "outside_hitter"}},
		}, origemDaWeb, cookieAdmin)
		publicada, _ := decodificarPublicacao31(t, resp)
		if publicada.Etapa.ID != etapaFechada || publicada.Etapa.Estado != "published" || publicada.Etapa.Revisao != 4 {
			t.Errorf("publicação fechada = %+v, quer published com revisão 4", publicada.Etapa)
		}
		gravadaFechada := exigirEtapaNoBancoHTTP(t, a.pool, etapaFechada, "published")
		if !gravadaFechada.Publicado.Valid || gravadaFechada.Revisao != 4 {
			t.Errorf("etapa fechada publicada no banco = %+v, quer published_at e revisão 4", gravadaFechada)
		}
		exigirConvocacoes31(t, "publicação fechada normal", a.pool, etapaFechada,
			map[string]string{ponteira.ID: "outside_hitter"})
	})
}

// TestConvocacaoPublicacaoAntesDoPrazoRejeita prova que publicar antes
// do prazo de disponibilidade é recusado sem nenhum efeito.
func TestConvocacaoPublicacaoAntesDoPrazoRejeita(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "convocacao.antes.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	inicio, prazo, previsao := instantesPadraoDeEtapaHTTP()
	etapaID := etapaConvocacao31(t, a, "Etapa Antes do Prazo", "fem_base", "open_availability", 1,
		inicio, prazo, previsao, vagasConvocacao31(1, 1, 1, 1, 1, 1))

	setter := criarAtletaConvocacao31(t, a, "convocacao.antes.setter@siena.invalid",
		"Setter Antes", "fem_base", "active", "Levantadora", nil)
	disponivelConvocacao31(t, a, etapaID, setter.ID, true)

	exigirPublicacaoRecusada31(t, requisitarPublicacao31(t, a, etapaID, pedidoDePublicacao31{
		Revisao:    1,
		Convocados: []selecionado31{{AtletaID: setter.ID, Grupo: "setter"}},
	}, origemDaWeb, cookieAdmin))
	exigirPublicacaoAusente31(t, a.pool, etapaID, "open_availability", 1)
}

// TestConvocacaoPublicacaoSelecaoInvalidaRejeitaTudo cobre cada motivo
// de revalidação transacional: a mistura com um atleta válido nunca
// persiste parcialmente.
func TestConvocacaoPublicacaoSelecaoInvalidaRejeitaTudo(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "convocacao.invalida.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	inicio, prazo, previsao := instantesFechados31()

	valido := criarAtletaConvocacao31(t, a, "convocacao.inv.valido@siena.invalid",
		"Setter Valido", "fem_base", "active", "Levantadora", nil)
	outroSetter := criarAtletaConvocacao31(t, a, "convocacao.inv.outro.setter@siena.invalid",
		"Outro Setter", "fem_base", "active", "Levantador", nil)
	indisponivel := criarAtletaConvocacao31(t, a, "convocacao.inv.indisponivel@siena.invalid",
		"Setter Indisponivel", "fem_base", "active", "Levantadora", nil)
	outraCategoria := criarAtletaConvocacao31(t, a, "convocacao.inv.outra@siena.invalid",
		"Setter Outra Categoria", "masc_comp", "active", "Levantadora", nil)
	inativoDepois := criarAtletaConvocacao31(t, a, "convocacao.inv.inativo@siena.invalid",
		"Setter Inativo Depois", "fem_base", "active", "Levantadora", nil)

	casos := []struct {
		nome     string
		vagas    map[string]int
		preparar func(t *testing.T, etapaID string) []selecionado31
	}{
		{
			nome:  "indisponível recusa a lista inteira",
			vagas: vagasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(t *testing.T, etapaID string) []selecionado31 {
				disponivelConvocacao31(t, a, etapaID, valido.ID, true)
				disponivelConvocacao31(t, a, etapaID, indisponivel.ID, false)
				return []selecionado31{
					{AtletaID: valido.ID, Grupo: "setter"},
					{AtletaID: indisponivel.ID, Grupo: "setter"},
				}
			},
		},
		{
			nome:  "outra categoria recusa a lista inteira",
			vagas: vagasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(t *testing.T, etapaID string) []selecionado31 {
				disponivelConvocacao31(t, a, etapaID, valido.ID, true)
				disponivelConvocacao31(t, a, etapaID, outraCategoria.ID, true)
				return []selecionado31{
					{AtletaID: valido.ID, Grupo: "setter"},
					{AtletaID: outraCategoria.ID, Grupo: "setter"},
				}
			},
		},
		{
			nome:  "duplicado recusa a lista inteira",
			vagas: vagasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(t *testing.T, etapaID string) []selecionado31 {
				disponivelConvocacao31(t, a, etapaID, valido.ID, true)
				return []selecionado31{
					{AtletaID: valido.ID, Grupo: "setter"},
					{AtletaID: valido.ID, Grupo: "setter"},
				}
			},
		},
		{
			nome:  "grupo acima das vagas recusa a lista inteira",
			vagas: vagasConvocacao31(1, 1, 1, 1, 1, 1),
			preparar: func(t *testing.T, etapaID string) []selecionado31 {
				disponivelConvocacao31(t, a, etapaID, valido.ID, true)
				disponivelConvocacao31(t, a, etapaID, outroSetter.ID, true)
				return []selecionado31{
					{AtletaID: valido.ID, Grupo: "setter"},
					{AtletaID: outroSetter.ID, Grupo: "setter"},
				}
			},
		},
		{
			nome:  "grupo divergente do efetivo recusa a lista inteira",
			vagas: vagasConvocacao31(1, 1, 1, 1, 1, 1),
			preparar: func(t *testing.T, etapaID string) []selecionado31 {
				disponivelConvocacao31(t, a, etapaID, valido.ID, true)
				return []selecionado31{{AtletaID: valido.ID, Grupo: "middle_blocker"}}
			},
		},
		{
			nome:  "atleta inexistente recusa a lista inteira",
			vagas: vagasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(t *testing.T, etapaID string) []selecionado31 {
				disponivelConvocacao31(t, a, etapaID, valido.ID, true)
				return []selecionado31{
					{AtletaID: valido.ID, Grupo: "setter"},
					{AtletaID: uuidDaEtapaInexistenteHTTP, Grupo: "setter"},
				}
			},
		},
		{
			nome:  "inativo na revalidação recusa a lista inteira",
			vagas: vagasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(t *testing.T, etapaID string) []selecionado31 {
				disponivelConvocacao31(t, a, etapaID, valido.ID, true)
				disponivelConvocacao31(t, a, etapaID, inativoDepois.ID, true)
				// A conta deixou de estar ativa entre a resposta e a
				// publicação: a revalidação transacional precisa vê-la.
				if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET status = 'pending_approval' WHERE id = $1::uuid`, inativoDepois.ID); err != nil {
					t.Fatalf("inativar a conta de teste: %v", err)
				}
				return []selecionado31{
					{AtletaID: valido.ID, Grupo: "setter"},
					{AtletaID: inativoDepois.ID, Grupo: "setter"},
				}
			},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			etapaID := etapaConvocacao31(t, a, "Etapa "+caso.nome, "fem_base", "closed_waiting_list", 2,
				inicio, prazo, previsao, caso.vagas)
			selecao := caso.preparar(t, etapaID)

			exigirPublicacaoRecusada31(t, requisitarPublicacao31(t, a, etapaID, pedidoDePublicacao31{
				Revisao:    2,
				Convocados: selecao,
			}, origemDaWeb, cookieAdmin))
			exigirPublicacaoAusente31(t, a.pool, etapaID, "closed_waiting_list", 2)
		})
	}
}

// TestConvocacaoPublicacaoConcorrenteUmVencedor dispara duas
// publicações simultâneas da mesma etapa por admins diferentes: uma
// vence, a outra é recusada, e o banco guarda exatamente uma lista.
func TestConvocacaoPublicacaoConcorrenteUmVencedor(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin1 := a.criarContaDoTreino(t, "convocacao.corrida.admin1@siena.invalid", "admin", "active")
	admin2 := a.criarContaDoTreino(t, "convocacao.corrida.admin2@siena.invalid", "admin", "active")
	cookies := []*http.Cookie{a.abrirSessao(t, admin1), a.abrirSessao(t, admin2)}

	inicio, prazo, previsao := instantesFechados31()
	etapaID := etapaConvocacao31(t, a, "Etapa da Corrida", "fem_base", "closed_waiting_list", 2,
		inicio, prazo, previsao, vagasConvocacao31(2, 2, 1, 1, 1, 1))

	setter := criarAtletaConvocacao31(t, a, "convocacao.corrida.setter@siena.invalid",
		"Setter da Corrida", "fem_base", "active", "Levantadora", nil)
	ponteira := criarAtletaConvocacao31(t, a, "convocacao.corrida.ponteira@siena.invalid",
		"Ponteira da Corrida", "fem_base", "active", "Ponteira", nil)
	libero := criarAtletaConvocacao31(t, a, "convocacao.corrida.libero@siena.invalid",
		"Libero da Corrida", "fem_base", "active", "Líbero", nil)
	for _, atleta := range []contaSintetica{setter, ponteira, libero} {
		disponivelConvocacao31(t, a, etapaID, atleta.ID, true)
	}
	esperado := map[string]string{
		setter.ID:   "setter",
		ponteira.ID: "outside_hitter",
		libero.ID:   "libero",
	}

	corpo, err := json.Marshal(pedidoDePublicacao31{
		Revisao: 2,
		Convocados: []selecionado31{
			{AtletaID: setter.ID, Grupo: "setter"},
			{AtletaID: ponteira.ID, Grupo: "outside_hitter"},
			{AtletaID: libero.ID, Grupo: "libero"},
		},
	})
	if err != nil {
		t.Fatalf("serializar a publicação concorrente: %v", err)
	}

	resultados := make(chan resultadoDePublicacao31, 2)
	inicioCorrida := make(chan struct{})
	var espera sync.WaitGroup
	for _, cookie := range cookies {
		espera.Add(1)
		go func(cookie *http.Cookie) {
			defer espera.Done()
			<-inicioCorrida
			resultados <- executarPublicacao31(a.servidor, caminhoDaPublicacao31(etapaID), corpo, cookie)
		}(cookie)
	}
	close(inicioCorrida)
	espera.Wait()
	close(resultados)

	vitorias := 0
	for resultado := range resultados {
		switch resultado.Status {
		case http.StatusOK, http.StatusCreated:
			vitorias++
		case http.StatusForbidden, http.StatusConflict, http.StatusUnprocessableEntity:
			// A perdedora é recusada sem efeitos; o banco prova abaixo.
		default:
			t.Errorf("publicação concorrente = status %d, quer uma vitória e uma recusa 403/409/422 (corpo: %s)",
				resultado.Status, resultado.Corpo)
		}
	}
	if vitorias != 1 {
		t.Fatalf("publicações vencedoras = %d, quer exatamente 1", vitorias)
	}

	gravada := exigirEtapaNoBancoHTTP(t, a.pool, etapaID, "published")
	if gravada.Revisao != 3 {
		t.Errorf("revisão após a corrida = %d, quer 3 (2 + uma única publicação)", gravada.Revisao)
	}
	if !gravada.Publicado.Valid {
		t.Errorf("etapa da corrida publicada sem published_at: %+v", gravada)
	}
	exigirConvocacoes31(t, "publicação concorrente", a.pool, etapaID, esperado)
}

// TestConvocacaoPublicacaoRollbackQuandoGravacaoFalha instala um
// gatilho local de teste que derruba a inserção do segundo convocado:
// a falha interna de gravação volta 500 (não é rejeição de entrada),
// a publicação inteira volta atrás (estado, revisão, published_at e
// call_ups intactos), sem lista parcial; removido o gatilho, o mesmo
// pedido publica com sucesso.
func TestConvocacaoPublicacaoRollbackQuandoGravacaoFalha(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "convocacao.rollback.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	inicio, prazo, previsao := instantesFechados31()
	etapaID := etapaConvocacao31(t, a, "Etapa do Rollback", "fem_base", "closed_waiting_list", 3,
		inicio, prazo, previsao, vagasConvocacao31(1, 1, 1, 1, 1, 1))

	setter := criarAtletaConvocacao31(t, a, "convocacao.rollback.setter@siena.invalid",
		"Setter do Rollback", "fem_base", "active", "Levantadora", nil)
	ponteira := criarAtletaConvocacao31(t, a, "convocacao.rollback.ponteira@siena.invalid",
		"Ponteira Vitima", "fem_base", "active", "Ponteira", nil)
	libero := criarAtletaConvocacao31(t, a, "convocacao.rollback.libero@siena.invalid",
		"Libero do Rollback", "fem_base", "active", "Líbero", nil)
	for _, atleta := range []contaSintetica{setter, ponteira, libero} {
		disponivelConvocacao31(t, a, etapaID, atleta.ID, true)
	}

	exigirUUIDDeTreino(t, ponteira.ID)
	ctx := context.Background()
	if _, err := a.pool.Exec(ctx, `
CREATE OR REPLACE FUNCTION falhar_convocacao_teste31() RETURNS trigger
LANGUAGE plpgsql AS $func$
BEGIN
  RAISE EXCEPTION 'falha sintética de gravação no teste de convocação';
END;
$func$`); err != nil {
		t.Fatalf("criar a função de falha do teste: %v", err)
	}
	// O UUID interpolado é o da fixture, conferido acima como UUID.
	gatilho := fmt.Sprintf(`
CREATE TRIGGER falhar_convocacao_teste31
BEFORE INSERT ON call_ups
FOR EACH ROW WHEN (NEW.athlete_id = '%s'::uuid)
EXECUTE FUNCTION falhar_convocacao_teste31()`, ponteira.ID)
	if _, err := a.pool.Exec(ctx, gatilho); err != nil {
		t.Fatalf("criar o gatilho de falha do teste: %v", err)
	}
	t.Cleanup(func() {
		_, _ = a.pool.Exec(context.Background(), `DROP TRIGGER IF EXISTS falhar_convocacao_teste31 ON call_ups`)
		_, _ = a.pool.Exec(context.Background(), `DROP FUNCTION IF EXISTS falhar_convocacao_teste31()`)
	})

	pedido := pedidoDePublicacao31{
		Revisao: 3,
		Convocados: []selecionado31{
			{AtletaID: setter.ID, Grupo: "setter"},
			{AtletaID: ponteira.ID, Grupo: "outside_hitter"},
			{AtletaID: libero.ID, Grupo: "libero"},
		},
	}

	// A falha de gravação é erro interno (500), distinguível de uma
	// rejeição de entrada; é ela que exige o rollback transacional.
	exigirErroDeTreino(t, requisitarPublicacao31(t, a, etapaID, pedido, origemDaWeb, cookieAdmin),
		http.StatusInternalServerError, "")

	exigirPublicacaoAusente31(t, a.pool, etapaID, "closed_waiting_list", 3)
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, setter.ID, true, 1)
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, ponteira.ID, true, 1)
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, libero.ID, true, 1)

	// Removido o gatilho, o mesmo pedido publica: a recusa era a
	// gravação falhando no meio, não a entrada inválida.
	if _, err := a.pool.Exec(ctx, `DROP TRIGGER IF EXISTS falhar_convocacao_teste31 ON call_ups`); err != nil {
		t.Fatalf("remover o gatilho de falha do teste: %v", err)
	}
	publicada, _ := decodificarPublicacao31(t,
		requisitarPublicacao31(t, a, etapaID, pedido, origemDaWeb, cookieAdmin))
	if publicada.Etapa.ID != etapaID || publicada.Etapa.Estado != "published" || publicada.Etapa.Revisao != 4 {
		t.Errorf("publicação após remover o gatilho = %+v, quer a etapa published com revisão 4", publicada.Etapa)
	}
	gravadaDepois := exigirEtapaNoBancoHTTP(t, a.pool, etapaID, "published")
	if !gravadaDepois.Publicado.Valid || gravadaDepois.Revisao != 4 {
		t.Errorf("etapa após o rollback e a nova publicação = %+v, quer published_at e revisão 4", gravadaDepois)
	}
	exigirConvocacoes31(t, "publicação após remover o gatilho", a.pool, etapaID, map[string]string{
		setter.ID: "setter", ponteira.ID: "outside_hitter", libero.ID: "libero",
	})
}

// TestConvocacaoListaPublicadaA16 publica de verdade e depois lê a
// lista como convocado, como não convocado da mesma categoria (mesma
// lista, indicador pessoal diferente) e como atleta de outra categoria
// (404 sem nenhum dado).
func TestConvocacaoListaPublicadaA16(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "convocacao.a16.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	inicio, prazo, previsao := instantesFechados31()
	etapaID := etapaConvocacao31(t, a, "Etapa A16", "fem_base", "closed_waiting_list", 2,
		inicio, prazo, previsao, vagasConvocacao31(1, 2, 1, 1, 1, 1))

	convocadoSetter := criarAtletaConvocacao31(t, a, "convocacao.a16.setter@siena.invalid",
		"Setter Convocado", "fem_base", "active", "Levantadora", nil)
	naoConvocado := criarAtletaConvocacao31(t, a, "convocacao.a16.nao@siena.invalid",
		"Ponteira Nao Convocada", "fem_base", "active", "Ponteira", nil)
	convocadoLibero := criarAtletaConvocacao31(t, a, "convocacao.a16.libero@siena.invalid",
		"Libero Convocado", "fem_base", "active", "Líbero", nil)
	outraCategoria := criarAtletaConvocacao31(t, a, "convocacao.a16.outra@siena.invalid",
		"Atleta Outra Categoria", "masc_comp", "active", "Levantadora", nil)
	for _, atleta := range []contaSintetica{convocadoSetter, naoConvocado, convocadoLibero} {
		disponivelConvocacao31(t, a, etapaID, atleta.ID, true)
	}

	esperado := map[string]string{
		convocadoSetter.ID: "setter",
		convocadoLibero.ID: "libero",
	}
	decodificarPublicacao31(t, requisitarPublicacao31(t, a, etapaID, pedidoDePublicacao31{
		Revisao: 2,
		Convocados: []selecionado31{
			{AtletaID: convocadoSetter.ID, Grupo: "setter"},
			{AtletaID: convocadoLibero.ID, Grupo: "libero"},
		},
	}, origemDaWeb, cookieAdmin))

	cookieConvocado := a.abrirSessao(t, convocadoSetter)
	cookieNaoConvocado := a.abrirSessao(t, naoConvocado)
	cookieOutra := a.abrirSessao(t, outraCategoria)

	listaConvocado, _ := exigirListaPublicada31(t,
		buscar(t, a.servidor, caminhoDaListaPublicada31(etapaID), cookieConvocado))
	if listaConvocado.Etapa.ID != etapaID || listaConvocado.Etapa.Estado != "published" {
		t.Errorf("A16 do convocado = etapa %+v, quer a etapa publicada", listaConvocado.Etapa)
	}
	if !listaConvocado.Convocado {
		t.Errorf("A16 do convocado sem o indicador pessoal de convocado: %+v", listaConvocado)
	}
	exigirConvocadosNaResposta31(t, "A16 do convocado", listaConvocado, esperado)

	listaNaoConvocado, _ := exigirListaPublicada31(t,
		buscar(t, a.servidor, caminhoDaListaPublicada31(etapaID), cookieNaoConvocado))
	if listaNaoConvocado.Convocado {
		t.Errorf("A16 do não convocado com o indicador pessoal ligado: %+v", listaNaoConvocado)
	}
	if !mesmaListaDeConvocados31(listaConvocado.Convocados, listaNaoConvocado.Convocados) {
		t.Errorf("A16 diverge entre convocado e não convocado da mesma categoria:\nconvocado=%+v\nnão convocado=%+v",
			listaConvocado.Convocados, listaNaoConvocado.Convocados)
	}
	if listaNaoConvocado.Etapa.ID != listaConvocado.Etapa.ID {
		t.Errorf("A16 do não convocado é de outra etapa: %+v", listaNaoConvocado.Etapa)
	}

	// Outra categoria: 404 e nenhum dado da lista no corpo.
	respOutra := buscar(t, a.servidor, caminhoDaListaPublicada31(etapaID), cookieOutra)
	exigirStatus(t, respOutra, http.StatusNotFound)
	exigirSemCache(t, respOutra)
	corpoOutra := corpoDaResposta(t, respOutra)
	for _, proibido := range []string{
		convocadoSetter.ID, convocadoLibero.ID,
		"Setter Convocado", "Libero Convocado", `"convocados"`,
	} {
		if bytes.Contains(corpoOutra, []byte(proibido)) {
			t.Errorf("A16 de outra categoria expôs %q: %s", proibido, corpoOutra)
		}
	}

	t.Run("etapa não publicada não tem lista", func(t *testing.T) {
		etapaAberta := etapaConvocacao31(t, a, "Etapa Sem Lista", "fem_base", "closed_waiting_list", 1,
			inicio, prazo, previsao, vagasConvocacao31(1, 1, 1, 1, 1, 1))
		inserirConvocacaoDeTesteHTTP(t, a.pool, etapaAberta, naoConvocado.ID, "setter")

		resp := buscar(t, a.servidor, caminhoDaListaPublicada31(etapaAberta), cookieNaoConvocado)
		exigirStatusAceito(t, resp,
			http.StatusForbidden, http.StatusNotFound, http.StatusConflict)
		exigirSemCache(t, resp)
		corpo := corpoDaResposta(t, resp)
		if bytes.Contains(corpo, []byte(naoConvocado.ID)) || bytes.Contains(corpo, []byte("Ponteira Nao Convocada")) {
			t.Errorf("A16 não publicada vazou convocado sintético: %s", corpo)
		}
	})
}

// TestAgendaProjecaoPorCategoriaEIntervalo cobre o contrato de leitura
// da agenda da 3.2: categoria derivada da sessão, intervalo [inicio,fim)
// sobre o início, canceladas fora, e nenhum dado de participação.
func TestAgendaProjecaoPorCategoriaEIntervalo(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atletaSessao := criarAtletaConvocacao31(t, a, "agenda.sessao@siena.invalid",
		"Atleta da Agenda", "fem_base", "active", "Levantadora", nil)
	outroAtleta := criarAtletaConvocacao31(t, a, "agenda.outro@siena.invalid",
		"Outro da Agenda", "fem_base", "active", "Ponteira", nil)
	atletaMasc := criarAtletaConvocacao31(t, a, "agenda.masc@siena.invalid",
		"Atleta Masc Agenda", "masc_comp", "active", "Levantador", nil)
	cookieSessao := a.abrirSessao(t, atletaSessao)
	cookieMasc := a.abrirSessao(t, atletaMasc)

	agora := time.Now().UTC().Truncate(time.Hour)
	janelaInicio := agora.Add(-24 * time.Hour)
	janelaFim := janelaInicio.Add(72 * time.Hour)

	novaEtapa := func(titulo, categoria, estado string, revisao int, inicioEtapa time.Time) string {
		return etapaConvocacao31(t, a, titulo, categoria, estado, revisao,
			inicioEtapa, inicioEtapa.Add(-72*time.Hour), inicioEtapa.Add(-48*time.Hour),
			vagasConvocacao31(1, 1, 1, 1, 1, 1))
	}

	noInicio := novaEtapa("Agenda No Inicio", "fem_base", "open_availability", 1, janelaInicio)
	dentro := novaEtapa("Agenda Dentro", "fem_base", "closed_waiting_list", 2, janelaInicio.Add(24*time.Hour))
	publicadaEm := agora.Add(-time.Hour)
	publicada := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria:            "fem_base",
		Titulo:               "Agenda Publicada",
		Inicio:               janelaInicio.Add(48 * time.Hour),
		Local:                "Quadra Agenda Publicada",
		PrazoDisponibilidade: janelaInicio.Add(-24 * time.Hour),
		PrevisaoPublicacao:   janelaInicio,
		Estado:               "published",
		Revisao:              3,
		PublicadoEm:          &publicadaEm,
		Vagas:                vagasConvocacao31(1, 1, 1, 1, 1, 1),
	})
	canceladoEm := agora.Add(-time.Hour)
	cancelada := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria:            "fem_base",
		Titulo:               "Agenda Cancelada",
		Inicio:               janelaInicio.Add(24 * time.Hour),
		Local:                "Quadra Agenda Cancelada",
		PrazoDisponibilidade: janelaInicio.Add(-48 * time.Hour),
		PrevisaoPublicacao:   janelaInicio.Add(-24 * time.Hour),
		Estado:               "cancelled",
		Revisao:              2,
		CanceladoEm:          &canceladoEm,
		Vagas:                vagasConvocacao31(1, 1, 1, 1, 1, 1),
	})
	depoisDoFim := novaEtapa("Agenda Depois", "fem_base", "open_availability", 1, janelaFim)
	antesDoInicio := novaEtapa("Agenda Antes", "fem_base", "open_availability", 1, janelaInicio.Add(-time.Hour))
	outraCategoria := novaEtapa("Agenda Outra Categoria", "masc_comp", "open_availability", 1, janelaInicio.Add(24*time.Hour))

	// Participação existe no banco para a etapa do meio, mas a projeção
	// da agenda não pode carregá-la.
	disponivelConvocacao31(t, a, dentro, atletaSessao.ID, true)
	disponivelConvocacao31(t, a, dentro, outroAtleta.ID, true)
	inserirConvocacaoDeTesteHTTP(t, a.pool, dentro, outroAtleta.ID, "setter")

	caminho := caminhoDaAgendaDoAtleta31 +
		"?inicio=" + url.QueryEscape(janelaInicio.Format(time.RFC3339)) +
		"&fim=" + url.QueryEscape(janelaFim.Format(time.RFC3339))

	resp := buscar(t, a.servidor, caminho, cookieSessao)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	agenda := decodificarCorpo[agendaResposta31](t, corpo)
	if agenda.Etapas == nil {
		t.Fatalf("agenda com etapas null: %s", corpo)
	}

	esperados := []etapaDaAgenda31{
		{ID: noInicio, Liga: "Liga Gaúcha 2026", Titulo: "Agenda No Inicio", Local: "Quadra Agenda No Inicio"},
		{ID: dentro, Liga: "Liga Gaúcha 2026", Titulo: "Agenda Dentro", Local: "Quadra Agenda Dentro"},
		{ID: publicada, Liga: "Liga Gaúcha 2026", Titulo: "Agenda Publicada", Local: "Quadra Agenda Publicada"},
	}
	instantesEsperados := map[string]time.Time{
		noInicio:  janelaInicio,
		dentro:    janelaInicio.Add(24 * time.Hour),
		publicada: janelaInicio.Add(48 * time.Hour),
	}
	if len(agenda.Etapas) != len(esperados) {
		t.Fatalf("agenda = %+v, quer exatamente as elegíveis %v (cancelada, fora do intervalo e de outra categoria fora)",
			agenda.Etapas, idsDasEtapasHTTP([]etapaNaApi{{ID: noInicio}, {ID: dentro}, {ID: publicada}}))
	}
	for i, esperado := range esperados {
		obtida := agenda.Etapas[i]
		if obtida.ID != esperado.ID || obtida.Liga != esperado.Liga ||
			obtida.Titulo != esperado.Titulo || obtida.Local != esperado.Local {
			t.Errorf("agenda[%d] = %+v, quer %+v (ordenada por início)", i, obtida, esperado)
		}
		exigirInstanteDoTreino(t, "inicio", obtida.Inicio, instantesEsperados[esperado.ID])
	}
	for _, proibido := range []string{cancelada, depoisDoFim, antesDoInicio, outraCategoria} {
		for _, etapa := range agenda.Etapas {
			if etapa.ID == proibido {
				t.Errorf("agenda incluiu a etapa fora do recorte %q", proibido)
			}
		}
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("agenda vazou o id da etapa fora do recorte %q: %s", proibido, corpo)
		}
	}

	// Cada item tem exatamente id, liga, titulo, inicio e local.
	var bruto struct {
		Etapas []map[string]json.RawMessage `json:"etapas"`
	}
	if err := json.Unmarshal(corpo, &bruto); err != nil {
		t.Fatalf("agenda fora do envelope: %v (%s)", err, corpo)
	}
	for i, item := range bruto.Etapas {
		if len(item) != 5 {
			t.Errorf("agenda[%d] tem %d campos %v, quer exatamente id/liga/titulo/inicio/local", i, len(item), item)
		}
		for _, campo := range []string{"id", "liga", "titulo", "inicio", "local"} {
			if _, presente := item[campo]; !presente {
				t.Errorf("agenda[%d] sem o campo %q: %v", i, campo, item)
			}
		}
	}

	// Nenhum dado de participação vaza para a projeção.
	for _, proibido := range []string{
		atletaSessao.ID, outroAtleta.ID,
		"Atleta da Agenda", "Outro da Agenda",
		`"disponibilidade"`, `"disponivel"`, `"convocados"`, `"atleta"`,
	} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("agenda expôs dado de participação %q: %s", proibido, corpo)
		}
	}

	t.Run("categoria derivada da sessão", func(t *testing.T) {
		respMasc := buscar(t, a.servidor, caminho, cookieMasc)
		exigirStatus(t, respMasc, http.StatusOK)
		exigirSemCache(t, respMasc)
		corpoMasc := corpoDaResposta(t, respMasc)
		agendaMasc := decodificarCorpo[agendaResposta31](t, corpoMasc)
		if len(agendaMasc.Etapas) != 1 || agendaMasc.Etapas[0].ID != outraCategoria {
			t.Fatalf("agenda do atleta masc_comp = %+v, quer só a etapa da própria categoria %q",
				agendaMasc.Etapas, outraCategoria)
		}
		if bytes.Contains(corpoMasc, []byte(noInicio)) {
			t.Errorf("agenda de outra categoria vazou a etapa alheia: %s", corpoMasc)
		}
	})

	t.Run("intervalo inválido", func(t *testing.T) {
		invalidos := []string{
			caminhoDaAgendaDoAtleta31 + "?inicio=" + url.QueryEscape(janelaInicio.Format(time.RFC3339)),
			caminhoDaAgendaDoAtleta31 + "?fim=" + url.QueryEscape(janelaFim.Format(time.RFC3339)),
			caminhoDaAgendaDoAtleta31 + "?inicio=" + url.QueryEscape(janelaInicio.Format(time.RFC3339)) +
				"&fim=" + url.QueryEscape(janelaInicio.Format(time.RFC3339)),
			caminhoDaAgendaDoAtleta31 + "?inicio=" + url.QueryEscape(janelaFim.Format(time.RFC3339)) +
				"&fim=" + url.QueryEscape(janelaInicio.Format(time.RFC3339)),
			caminhoDaAgendaDoAtleta31 + "?inicio=amanha&fim=" + url.QueryEscape(janelaFim.Format(time.RFC3339)),
		}
		for _, caminhoInvalido := range invalidos {
			respInvalida := buscar(t, a.servidor, caminhoInvalido, cookieSessao)
			exigirStatusAceito(t, respInvalida, http.StatusBadRequest, http.StatusUnprocessableEntity)
			exigirSemCache(t, respInvalida)
			_ = corpoDaResposta(t, respInvalida)
		}
	})
}
