package httpapi_test

// Testes do contrato HTTP de etapas e disponibilidade da Change 5, tarefa
// 2.1: cadastro, leitura, atualização, cancelamento e resposta do atleta
// exercitados pelo roteador real com sessão de teste e PostgreSQL
// descartável. Os helpers de sessão, contas e requisições são os de
// treinos*_test.go deste pacote (novoAmbienteDeTreinos e suas criadoras de
// conta), sem duplicar harness.
//
// CONTRATO HTTP MÍNIMO ESPERADO DE 2.2
//
// Rotas (todas com Cache-Control: no-store e erro no envelope único
// {"error":{"code","message"}}):
//
//   - GET    /api/admin/etapas?categoria=<slug>        (admin ativo)
//   - POST   /api/admin/etapas                         (admin ativo, origem)
//   - GET    /api/admin/etapas/{id}                    (admin ativo)
//   - PATCH  /api/admin/etapas/{id}                    (admin ativo, origem)
//   - POST   /api/admin/etapas/{id}/cancelamento       (admin ativo, origem)
//   - GET    /api/atleta/etapas                        (atleta ativo, da sessão)
//   - GET    /api/atleta/etapas/{id}                   (atleta ativo, da sessão)
//   - PUT    /api/atleta/etapas/{id}/disponibilidade   (atleta ativo, origem)
//
// Leituras sem sessão respondem 401 unauthorized; papel/status errado ou
// origem ausente/alheia em mutação, 403 forbidden. Recorte de outra
// categoria e ID inexistente/malformado respondem 404 not_found, sem
// revelar a etapa alheia. As guardas são as existentes ExigirAdmin e
// ExigirAtletaAtivo, com a origem do app nas mutações, como nos treinos.
//
// DTO da etapa (objeto direto na criação/edição/cancelamento/detalhe do
// admin; {"etapas":[...]} nas listas), campos em português e instantes
// RFC3339 no JSON:
//
//	{"id":"<uuid>","categoria":"fem_base","liga":"Liga Gaúcha 2026",
//	 "titulo":"Etapa 1","inicio":"2026-12-20T22:30:00Z",
//	 "local":"Ginásio Siena",
//	 "prazo_disponibilidade":"2026-12-17T22:30:00Z",
//	 "previsao_publicacao":"2026-12-19T22:30:00Z",
//	 "estado":"open_availability","revisao":1,
//	 "vagas":{"setter":1,"outside_hitter":2,"middle_blocker":2,
//	          "opposite":0,"libero":1,"unassigned":3}}
//
//   - estado usa os slugs do banco: open_availability,
//     closed_waiting_list, published, cancelled. revisao é a revisão
//     otimista inteira da etapa (1 na criação, +1 por mutação aceita).
//   - vagas é um objeto com exatamente os seis grupos estáveis do design
//     (setter, outside_hitter, middle_blocker, opposite, libero,
//     unassigned); zero é permitido, grupo ausente, desconhecido ou
//     negativo é rejeitado (400/422) sem gravar nada.
//   - A listas devolvem as etapas da categoria pedida (admin) ou da
//     categoria da ficha (atleta), incluídas as canceladas com estado
//     explícito, ordenadas por início e ID. A leitura da agenda é outra
//     projeção (só não canceladas) e não é exercitada aqui.
//
// Escrita de POST/PATCH (corpo fechado, sem campos extras): os campos do
// DTO acima, sem id/estado. POST não leva revisao; PATCH a exige (inteiro)
// e devolve a etapa atualizada. A categoria é fixa depois da criação: um
// PATCH cuja categoria do corpo difere da etapa responde 404. Validação
// (texto em branco, instante que não é RFC3339, ordem cronológica
// prazo < previsão < início, vagas) responde 400/422 sem gravar; revisão
// desatualizada responde 409 conflict sem alterar a linha.
//
// Regras de estado no PATCH, comparando com o que está gravado:
//   - Logística (liga, título, local, início) pode mudar em etapa aberta,
//     encerrada, publicada ou fechada pelo prazo com o job atrasado;
//     nunca reabre disponibilidade nem altera a lista já publicada.
//   - Vagas e prazo de disponibilidade só mudam enquanto a etapa está
//     efetivamente aberta (estado persistido open_availability e agora <
//     prazo). Fora disso, 403/409/422 e nada muda. Enviar os mesmos
//     valores vigentes não é mudança e acompanha a logística.
//   - A previsão de publicação pode mudar até publicar (aberta, fechada
//     pelo prazo/job atrasado ou closed_waiting_list), respeitando a
//     ordem cronológica; depois de publicada, não muda.
//   - Etapa cancelada não aceita edição.
//
// Cancelamento: POST /cancelamento recebe {"revisao":<int>} obrigatório,
// devolve a etapa cancelada e preserva a linha, as disponibilidades, as
// vagas e uma eventual lista publicada (call_ups e published_at ficam).
// Repetir sobre etapa já cancelada é recusado (403/409/422) sem tocar em
// cancelled_at. Não existe reabertura.
//
// Disponibilidade do atleta:
//
//   - GET /api/atleta/etapas/{id} devolve os campos da etapa no nível
//     superior, mais "disponibilidade_aberta":bool (efetiva: estado
//     persistido open_availability E agora < prazo_disponibilidade; o
//     job atrasado não mantém aberta) e "disponibilidade":null|{"disponivel":bool,"revisao":int}
//     somente do titular da sessão (revisão implícita 0 quando null).
//     Colega não vê a resposta alheia nem o seu identificador nela.
//   - PUT /api/atleta/etapas/{id}/disponibilidade recebe o corpo fechado
//     {"disponivel":<bool>,"revisao":<int>}: disponivel e revisao são
//     obrigatórios (ausência, tipo errado, campo extra, JSON malformado
//     respondem 400) e o titular nunca vem do corpo. A primeira resposta
//     usa revisão 0 implícita e grava revisão 1; cada gravação aceita
//     incrementa. Sucesso devolve o objeto da disponibilidade (direto ou
//     em {"disponibilidade":...}), 200/201, no-store.
//   - Revisão desatualizada responde 409 conflict sem alterar a linha.
//     Desde o instante do prazo (inclusive com o estado persistido ainda
//     open_availability), em closed_waiting_list, published ou cancelled,
//     responde 403/409 sem alterar a resposta original. A decisão usa o
//     relógio e o estado relidos depois do lock da etapa, antes de gravar.
//   - Duas escritas concorrentes com a mesma revisão: exatamente uma
//     vence; as demais recebem 409.
//
// ASSINATURAS MÍNIMAS DO SERVIÇO (pacote api/internal/ligas), documentadas
// em etapas_test.go daquele pacote e exercitadas lá com relógio injetável:
//
//	NovoServico(pool) / NovoServicoComRelogio(pool, func() time.Time)
//	Criar(ctx, usuarioID, versao, Escrita) (Etapa, error)
//	Editar(ctx, usuarioID, versao, etapaID, Escrita) (Etapa, error)
//	Cancelar(ctx, usuarioID, versao, etapaID, revisao int) (Etapa, error)
//	ListarDoAdmin(ctx, usuarioID, versao, categoria) ([]Etapa, error)
//	DetalheDoAdmin(ctx, usuarioID, versao, etapaID) (Etapa, error)
//	ListarDoAtleta(ctx, usuarioID, versao) ([]Etapa, error)
//	DetalheDoAtleta(ctx, usuarioID, versao, etapaID) (DetalheDoAtleta, error)
//	ResponderDisponibilidade(ctx, usuarioID, versao, etapaID, PedidoDeDisponibilidade) (Disponibilidade, error)
//	EncerrarVencidas(ctx) (int, error)
//
// Enquanto 2.2 não existe, estas rotas respondem 404 e os testes falham no
// primeiro caso de contrato — é o vermelho funcional pedido pela tarefa.
// O instante exato do prazo (um segundo antes aceito, instante do prazo
// recusado) é provado deterministicamente em api/internal/ligas com o
// relógio injetado; aqui o HTTP usa fixtures relativas ao relógio real com
// folga de minutos, porque o roteador não injeta relógio.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	caminhoDasEtapasDoAdmin    = "/api/admin/etapas"
	caminhoDasEtapasDoAtleta   = "/api/atleta/etapas"
	uuidDaEtapaInexistenteHTTP = "00000000-0000-4000-8000-00000000e7a9"
	grupoSetter                = "setter"
	grupoForaDaPosicao         = "unassigned"
)

// gruposDasEtapasHTTP são os seis grupos estáveis em ordem fixa, para
// montar fixtures e conferir as vagas gravadas sem depender de mapa.
var gruposDasEtapasHTTP = []string{
	"setter", "outside_hitter", "middle_blocker", "opposite", "libero", "unassigned",
}

// etapaNaApi é o DTO da etapa nas leituras e escritas. Instantes ficam
// como texto para a comparação RFC3339 ser explícita no teste.
type etapaNaApi struct {
	ID                   string         `json:"id"`
	Categoria            string         `json:"categoria"`
	Liga                 string         `json:"liga"`
	Titulo               string         `json:"titulo"`
	Inicio               string         `json:"inicio"`
	Local                string         `json:"local"`
	PrazoDisponibilidade string         `json:"prazo_disponibilidade"`
	PrevisaoPublicacao   string         `json:"previsao_publicacao"`
	Estado               string         `json:"estado"`
	Revisao              int            `json:"revisao"`
	Vagas                map[string]int `json:"vagas"`
}

// listaDeEtapasHTTP é o envelope {"etapas":[...]} das duas listas.
type listaDeEtapasHTTP struct {
	Etapas []etapaNaApi `json:"etapas"`
}

// escritaDeEtapaHTTP é o corpo fechado de POST/PATCH. A revisão só
// acompanha o PATCH; no POST ela é omitida.
type escritaDeEtapaHTTP struct {
	Categoria            string         `json:"categoria"`
	Liga                 string         `json:"liga"`
	Titulo               string         `json:"titulo"`
	Inicio               string         `json:"inicio"`
	Local                string         `json:"local"`
	PrazoDisponibilidade string         `json:"prazo_disponibilidade"`
	PrevisaoPublicacao   string         `json:"previsao_publicacao"`
	Vagas                map[string]int `json:"vagas"`
	Revisao              *int           `json:"revisao,omitempty"`
}

// disponibilidadeDaEtapaNaApi é a resposta do titular: {"disponivel","revisao"}.
type disponibilidadeDaEtapaNaApi struct {
	Disponivel bool `json:"disponivel"`
	Revisao    int  `json:"revisao"`
}

// pedidoDeDisponibilidadeDaEtapa é o corpo de PUT .../disponibilidade.
// Sem omitempty: "Não posso" precisa serializar `"disponivel":false`.
type pedidoDeDisponibilidadeDaEtapa struct {
	Disponivel bool `json:"disponivel"`
	Revisao    int  `json:"revisao"`
}

// detalheDeEtapaDoAtletaHTTP é a etapa no nível superior (ou envelopada
// em "etapa", como o detalhe de treino) mais a disponibilidade efetiva e
// a resposta somente do titular.
type detalheDeEtapaDoAtletaHTTP struct {
	etapaNaApi
	DisponibilidadeAberta *bool                          `json:"disponibilidade_aberta"`
	Disponibilidade       *disponibilidadeDaEtapaNaApi   `json:"disponibilidade"`
}

// UnmarshalJSON aceita a etapa no nível superior ou envelopada em
// "etapa"/"sessao"; o conteúdo interno continua sendo o contrato estrito.
func (d *detalheDeEtapaDoAtletaHTTP) UnmarshalJSON(dados []byte) error {
	var bruto struct {
		Etapa          *etapaNaApi                    `json:"etapa"`
		Sessao         *etapaNaApi                    `json:"sessao"`
		Aberta         *bool                          `json:"disponibilidade_aberta"`
		Disponibilidade *disponibilidadeDaEtapaNaApi  `json:"disponibilidade"`
		Minha          *disponibilidadeDaEtapaNaApi   `json:"minha_disponibilidade"`
	}
	if err := json.Unmarshal(dados, &bruto); err != nil {
		return err
	}
	var plano etapaNaApi
	if err := json.Unmarshal(dados, &plano); err != nil {
		return err
	}
	etapa := plano
	if bruto.Etapa != nil {
		etapa = *bruto.Etapa
	} else if bruto.Sessao != nil {
		etapa = *bruto.Sessao
	}
	disponibilidade := bruto.Disponibilidade
	if disponibilidade == nil {
		disponibilidade = bruto.Minha
	}
	*d = detalheDeEtapaDoAtletaHTTP{
		etapaNaApi:            etapa,
		DisponibilidadeAberta: bruto.Aberta,
		Disponibilidade:       disponibilidade,
	}
	return nil
}

func caminhoDaEtapaDoAdminHTTP(id string) string {
	return caminhoDasEtapasDoAdmin + "/" + url.PathEscape(id)
}

func caminhoDaEtapaDoAtletaHTTP(id string) string {
	return caminhoDasEtapasDoAtleta + "/" + url.PathEscape(id)
}

func caminhoDoCancelamentoDaEtapaHTTP(id string) string {
	return caminhoDaEtapaDoAdminHTTP(id) + "/cancelamento"
}

func caminhoDaDisponibilidadeDaEtapaHTTP(id string) string {
	return caminhoDaEtapaDoAtletaHTTP(id) + "/disponibilidade"
}

func caminhoDaListaDeEtapasDoAdminHTTP(categoria string) string {
	return caminhoDasEtapasDoAdmin + "?categoria=" + url.QueryEscape(categoria)
}

// requisitarEtapaHTTP envia JSON pelo roteador real reaproveitando o
// emissor dos treinos.
func requisitarEtapaHTTP(
	t *testing.T,
	servidor http.Handler,
	metodo, caminho string,
	corpo any,
	origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()
	return requisitarTreino(t, servidor, metodo, caminho, corpo, origem, cookie, nil)
}

// requisitarCorpoCruDeEtapaHTTP envia bytes literais para JSON malformado,
// campo ausente e tipo errado.
func requisitarCorpoCruDeEtapaHTTP(
	t *testing.T,
	servidor http.Handler,
	metodo, caminho, corpo, origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()

	req := httptest.NewRequest(metodo, caminho, strings.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, cookie)
}

func requisitarDisponibilidadeDaEtapaHTTP(
	t *testing.T,
	a *ambienteDeTreinos,
	etapaID string,
	pedido pedidoDeDisponibilidadeDaEtapa,
	origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()
	return requisitarEtapaHTTP(t, a.servidor, http.MethodPut,
		caminhoDaDisponibilidadeDaEtapaHTTP(etapaID), pedido, origem, cookie)
}

func requisitarCancelamentoDaEtapaHTTP(
	t *testing.T,
	a *ambienteDeTreinos,
	etapaID string,
	revisao int,
	origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()
	corpo := map[string]any{"revisao": revisao}
	return requisitarEtapaHTTP(t, a.servidor, http.MethodPost,
		caminhoDoCancelamentoDaEtapaHTTP(etapaID), corpo, origem, cookie)
}

// vagasPadraoDeEtapaHTTP devolve os seis grupos com um zero (opposite),
// para provar que zero vaga é valor válido na criação.
func vagasPadraoDeEtapaHTTP() map[string]int {
	return map[string]int{
		"setter":         1,
		"outside_hitter": 2,
		"middle_blocker": 2,
		"opposite":       0,
		"libero":         1,
		"unassigned":     3,
	}
}

func copiarVagasDeEtapaHTTP(origem map[string]int) map[string]int {
	copia := make(map[string]int, len(origem))
	for grupo, vagas := range origem {
		copia[grupo] = vagas
	}
	return copia
}

// instantesPadraoDeEtapaHTTP devolve início/prazo/previsão futuros, com
// folga de dias em relação ao relógio real (o roteador não injeta relógio).
func instantesPadraoDeEtapaHTTP() (inicio, prazo, previsao time.Time) {
	agora := time.Now().UTC().Truncate(time.Second)
	return agora.Add(7 * 24 * time.Hour),
		agora.Add(3 * 24 * time.Hour),
		agora.Add(5 * 24 * time.Hour)
}

func escritaValidaDeEtapaHTTP() escritaDeEtapaHTTP {
	inicio, prazo, previsao := instantesPadraoDeEtapaHTTP()
	return escritaDeEtapaHTTP{
		Categoria:            "fem_base",
		Liga:                 "Liga Gaúcha 2026",
		Titulo:               "Etapa válida",
		Inicio:               inicio.Format(time.RFC3339),
		Local:                "Ginásio Siena",
		PrazoDisponibilidade: prazo.Format(time.RFC3339),
		PrevisaoPublicacao:   previsao.Format(time.RFC3339),
		Vagas:                vagasPadraoDeEtapaHTTP(),
	}
}

// fixtureDeEtapaHTTP descreve uma etapa inserida diretamente, para
// preparar estados publicados/cancelados sem implementar a publicação.
type fixtureDeEtapaHTTP struct {
	Categoria            string
	Liga                 string
	Titulo               string
	Inicio               time.Time
	Local                string
	PrazoDisponibilidade time.Time
	PrevisaoPublicacao   time.Time
	Estado               string
	Revisao              int
	PublicadoEm          *time.Time
	CanceladoEm          *time.Time
	Vagas                map[string]int
}

func inserirEtapaDeTesteHTTP(t *testing.T, pool *pgxpool.Pool, f fixtureDeEtapaHTTP) string {
	t.Helper()

	if f.Categoria == "" {
		f.Categoria = "fem_base"
	}
	if f.Liga == "" {
		f.Liga = "Liga Gaúcha 2026"
	}
	if f.Titulo == "" {
		f.Titulo = "Etapa de teste"
	}
	if f.Local == "" {
		f.Local = "Ginásio Siena"
	}
	if f.Estado == "" {
		f.Estado = "open_availability"
	}
	if f.Revisao == 0 {
		f.Revisao = 1
	}
	vagas := f.Vagas
	if vagas == nil {
		vagas = vagasPadraoDeEtapaHTTP()
	}

	var publicado, cancelado any
	if f.PublicadoEm != nil {
		publicado = *f.PublicadoEm
	}
	if f.CanceladoEm != nil {
		cancelado = *f.CanceladoEm
	}

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO league_stages (category_id, league_name, title, starts_at, location,
                          availability_deadline_at, publication_forecast_at,
                          status, revision, published_at, cancelled_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
RETURNING id::text`,
		f.Categoria, f.Liga, f.Titulo, f.Inicio, f.Local,
		f.PrazoDisponibilidade, f.PrevisaoPublicacao,
		f.Estado, f.Revisao, publicado, cancelado).Scan(&id)
	if err != nil {
		t.Fatalf("inserir a etapa sintética: %v", err)
	}

	for _, grupo := range gruposDasEtapasHTTP {
		if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ($1::uuid, $2, $3)`, id, grupo, vagas[grupo]); err != nil {
			t.Fatalf("inserir as vagas do grupo %q da etapa sintética: %v", grupo, err)
		}
	}
	return id
}

func inserirDisponibilidadeDeTesteHTTP(t *testing.T, pool *pgxpool.Pool, etapaID, atletaID string, disponivel bool, revisao int) {
	t.Helper()

	if revisao == 0 {
		revisao = 1
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available, revision)
VALUES ($1::uuid, $2::uuid, $3, $4)`, etapaID, atletaID, disponivel, revisao); err != nil {
		t.Fatalf("inserir a disponibilidade sintética do atleta %q: %v", atletaID, err)
	}
}

func inserirConvocacaoDeTesteHTTP(t *testing.T, pool *pgxpool.Pool, etapaID, atletaID, grupo string) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO call_ups (stage_id, athlete_id, position_group)
VALUES ($1::uuid, $2::uuid, $3)`, etapaID, atletaID, grupo); err != nil {
		t.Fatalf("inserir a convocação sintética do atleta %q: %v", atletaID, err)
	}
}

// etapaNoBancoHTTP é a linha bruta de league_stages para as asserções de
// gravação/não gravação.
type etapaNoBancoHTTP struct {
	Categoria            string
	Liga                 string
	Titulo               string
	Inicio               time.Time
	Local                string
	PrazoDisponibilidade time.Time
	PrevisaoPublicacao   time.Time
	Estado               string
	Revisao              int
	Publicado            sql.NullTime
	Cancelado            sql.NullTime
}

func lerEtapaNoBancoHTTP(t *testing.T, pool *pgxpool.Pool, etapaID string) etapaNoBancoHTTP {
	t.Helper()

	var linha etapaNoBancoHTTP
	err := pool.QueryRow(t.Context(), `
SELECT category_id, league_name, title, starts_at, location,
       availability_deadline_at, publication_forecast_at,
       status, revision, published_at, cancelled_at
FROM league_stages
WHERE id = $1::uuid`, etapaID).Scan(
		&linha.Categoria, &linha.Liga, &linha.Titulo, &linha.Inicio, &linha.Local,
		&linha.PrazoDisponibilidade, &linha.PrevisaoPublicacao,
		&linha.Estado, &linha.Revisao, &linha.Publicado, &linha.Cancelado)
	if err != nil {
		t.Fatalf("ler a etapa %q no banco: %v", etapaID, err)
	}
	return linha
}

func exigirEtapaNoBancoHTTP(t *testing.T, pool *pgxpool.Pool, etapaID, estado string) etapaNoBancoHTTP {
	t.Helper()

	linha := lerEtapaNoBancoHTTP(t, pool, etapaID)
	if linha.Estado != estado {
		t.Fatalf("estado no banco = %q, quer %q (etapa %s)", linha.Estado, estado, etapaID)
	}
	return linha
}

func contarEtapasDeTesteHTTP(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM league_stages`).Scan(&total); err != nil {
		t.Fatalf("contar as etapas: %v", err)
	}
	return total
}

func lerVagasDaEtapaHTTP(t *testing.T, pool *pgxpool.Pool, etapaID string) map[string]int {
	t.Helper()

	linhas, err := pool.Query(t.Context(), `
SELECT position_group, vacancies
FROM league_stage_position_slots
WHERE stage_id = $1::uuid`, etapaID)
	if err != nil {
		t.Fatalf("ler as vagas da etapa %q: %v", etapaID, err)
	}
	defer linhas.Close()

	vagas := make(map[string]int)
	for linhas.Next() {
		var (
			grupo  string
			quant  int
		)
		if err := linhas.Scan(&grupo, &quant); err != nil {
			t.Fatalf("ler a vaga de um grupo da etapa %q: %v", etapaID, err)
		}
		vagas[grupo] = quant
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler as vagas da etapa %q: %v", etapaID, err)
	}
	return vagas
}

func exigirVagasIguaisDeEtapaHTTP(t *testing.T, contexto string, obtidas, queridas map[string]int) {
	t.Helper()

	if len(obtidas) != len(queridas) {
		t.Fatalf("%s: vagas = %v, quer %v (todos os seis grupos)", contexto, obtidas, queridas)
	}
	for _, grupo := range gruposDasEtapasHTTP {
		obtida, presente := obtidas[grupo]
		if !presente || obtida != queridas[grupo] {
			t.Errorf("%s: vagas[%q] = %d (presente=%t), quer %d", contexto, grupo, obtida, presente, queridas[grupo])
		}
	}
}

func lerDisponibilidadeNoBancoHTTP(t *testing.T, pool *pgxpool.Pool, etapaID, atletaID string) (disponivel bool, revisao int, existe bool) {
	t.Helper()

	err := pool.QueryRow(t.Context(), `
SELECT available, revision
FROM stage_availabilities
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid`, etapaID, atletaID).Scan(&disponivel, &revisao)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, 0, false
	}
	if err != nil {
		t.Fatalf("ler a disponibilidade do atleta %q na etapa %q: %v", atletaID, etapaID, err)
	}
	return disponivel, revisao, true
}

func exigirDisponibilidadeNoBancoHTTP(t *testing.T, pool *pgxpool.Pool, etapaID, atletaID string, disponivel bool, revisao int) {
	t.Helper()

	obtida, obtidaRevisao, existe := lerDisponibilidadeNoBancoHTTP(t, pool, etapaID, atletaID)
	if !existe {
		t.Fatalf("nenhuma disponibilidade gravada para o atleta %q na etapa %q; quer %t/%d",
			atletaID, etapaID, disponivel, revisao)
	}
	if obtida != disponivel || obtidaRevisao != revisao {
		t.Errorf("disponibilidade no banco = %t/%d, quer %t/%d", obtida, obtidaRevisao, disponivel, revisao)
	}
}

func exigirSemDisponibilidadeNoBancoHTTP(t *testing.T, pool *pgxpool.Pool, etapaID, atletaID string) {
	t.Helper()

	if disponivel, revisao, existe := lerDisponibilidadeNoBancoHTTP(t, pool, etapaID, atletaID); existe {
		t.Fatalf("o atleta %q tem disponibilidade inesperada na etapa %q: %t/%d", atletaID, etapaID, disponivel, revisao)
	}
}

func contarDisponibilidadesDaEtapaHTTP(t *testing.T, pool *pgxpool.Pool, etapaID string) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(),
		`SELECT count(*) FROM stage_availabilities WHERE stage_id = $1::uuid`, etapaID).Scan(&total); err != nil {
		t.Fatalf("contar as disponibilidades da etapa %q: %v", etapaID, err)
	}
	return total
}

func contarConvocacoesDaEtapaHTTP(t *testing.T, pool *pgxpool.Pool, etapaID string) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(),
		`SELECT count(*) FROM call_ups WHERE stage_id = $1::uuid`, etapaID).Scan(&total); err != nil {
		t.Fatalf("contar as convocações da etapa %q: %v", etapaID, err)
	}
	return total
}

// decodificarEtapaHTTP aceita o objeto direto do contrato e o envelope
// {"etapa":...}; os campos internos são conferidos estritamente à frente.
func decodificarEtapaHTTP(t *testing.T, corpo []byte) etapaNaApi {
	t.Helper()

	var direta etapaNaApi
	if err := json.Unmarshal(corpo, &direta); err == nil && direta.ID != "" {
		return direta
	}
	var envelopada struct {
		Etapa etapaNaApi `json:"etapa"`
	}
	if err := json.Unmarshal(corpo, &envelopada); err == nil && envelopada.Etapa.ID != "" {
		return envelopada.Etapa
	}
	t.Fatalf("etapa fora do contrato: %s", corpo)
	return etapaNaApi{}
}

func decodificarListaDeEtapasHTTP(t *testing.T, corpo []byte) []etapaNaApi {
	t.Helper()

	var envelope listaDeEtapasHTTP
	if err := json.Unmarshal(corpo, &envelope); err == nil && envelope.Etapas != nil {
		return envelope.Etapas
	}
	var direta []etapaNaApi
	if err := json.Unmarshal(corpo, &direta); err == nil && direta != nil {
		return direta
	}
	t.Fatalf("lista de etapas fora do contrato: %s", corpo)
	return nil
}

// exigirEtapaGravadaHTTP confere 200/201, no-store e decodifica a etapa.
func exigirEtapaGravadaHTTP(t *testing.T, resp *http.Response) (etapaNaApi, []byte) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusOK, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarEtapaHTTP(t, corpo), corpo
}

func exigirListaDeEtapasHTTP(t *testing.T, resp *http.Response) ([]etapaNaApi, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarListaDeEtapasHTTP(t, corpo), corpo
}

func exigirDetalheDeEtapaDoAdminHTTP(t *testing.T, resp *http.Response) (etapaNaApi, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarEtapaHTTP(t, corpo), corpo
}

// exigirDetalheDeEtapaDoAtletaHTTP confere o detalhe completo e exige que
// disponibilidade_aberta venha presente (true ou false), não omitida.
func exigirDetalheDeEtapaDoAtletaHTTP(t *testing.T, resp *http.Response) (detalheDeEtapaDoAtletaHTTP, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	detalhe := decodificarCorpo[detalheDeEtapaDoAtletaHTTP](t, corpo)
	if detalhe.ID == "" {
		t.Fatalf("detalhe do atleta sem a etapa: %s", corpo)
	}
	if detalhe.DisponibilidadeAberta == nil {
		t.Fatalf("detalhe do atleta sem disponibilidade_aberta: %s", corpo)
	}
	return detalhe, corpo
}

// exigirRecusaDeEtapaHTTP aceita as recusas de estado/prazo que a
// interface trata como gravação negada: 403, 409 ou 422, sempre no formato
// de erro da API. O contrato não fixa um dos três para toda recusa de
// estado; já a revisão obsoleta é 409 estrito (exigirErroDeTreino).
func exigirRecusaDeEtapaHTTP(t *testing.T, resp *http.Response) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusForbidden, http.StatusConflict, http.StatusUnprocessableEntity)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if strings.TrimSpace(erro.Erro.Codigo) == "" || strings.TrimSpace(erro.Erro.Mensagem) == "" {
		t.Errorf("recusa de etapa sem código ou mensagem: %s", corpo)
	}
}

// decodificarDisponibilidadeHTTP aceita o objeto direto e o envelope
// {"disponibilidade":...}; os campos internos são o contrato estrito.
func decodificarDisponibilidadeHTTP(t *testing.T, corpo []byte) disponibilidadeDaEtapaNaApi {
	t.Helper()

	var direta disponibilidadeDaEtapaNaApi
	var bruto map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &bruto); err == nil {
		if _, presente := bruto["disponivel"]; presente {
			if err := json.Unmarshal(corpo, &direta); err == nil {
				return direta
			}
		}
	}
	var envelopada struct {
		Disponibilidade disponibilidadeDaEtapaNaApi `json:"disponibilidade"`
	}
	if err := json.Unmarshal(corpo, &envelopada); err == nil {
		return envelopada.Disponibilidade
	}
	t.Fatalf("disponibilidade gravada fora do contrato: %s", corpo)
	return disponibilidadeDaEtapaNaApi{}
}

func exigirDisponibilidadeGravadaHTTP(t *testing.T, resp *http.Response) (disponibilidadeDaEtapaNaApi, []byte) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusOK, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarDisponibilidadeHTTP(t, corpo), corpo
}

// exigirEtapaDaEscritaHTTP confere um DTO devolvido contra a escrita
// enviada: textos, os três instantes RFC3339, estado e vagas completas.
func exigirEtapaDaEscritaHTTP(t *testing.T, contexto string, etapa etapaNaApi, escrita escritaDeEtapaHTTP, estado string) {
	t.Helper()

	exigirUUIDDeTreino(t, etapa.ID)
	if etapa.Categoria != escrita.Categoria || etapa.Liga != escrita.Liga ||
		etapa.Titulo != escrita.Titulo || etapa.Local != escrita.Local {
		t.Errorf("%s: etapa = categoria %q, liga %q, título %q, local %q; quer a escrita enviada",
			contexto, etapa.Categoria, etapa.Liga, etapa.Titulo, etapa.Local)
	}
	if estado != "" && etapa.Estado != estado {
		t.Errorf("%s: estado = %q, quer %q", contexto, etapa.Estado, estado)
	}
	exigirInstanteDoTreino(t, "inicio", etapa.Inicio, instanteRFC3339(t, "inicio", escrita.Inicio))
	exigirInstanteDoTreino(t, "prazo_disponibilidade", etapa.PrazoDisponibilidade,
		instanteRFC3339(t, "prazo_disponibilidade", escrita.PrazoDisponibilidade))
	exigirInstanteDoTreino(t, "previsao_publicacao", etapa.PrevisaoPublicacao,
		instanteRFC3339(t, "previsao_publicacao", escrita.PrevisaoPublicacao))
	exigirVagasIguaisDeEtapaHTTP(t, contexto, etapa.Vagas, escrita.Vagas)
}

func idsDasEtapasHTTP(etapas []etapaNaApi) []string {
	ids := make([]string, 0, len(etapas))
	for _, etapa := range etapas {
		ids = append(ids, etapa.ID)
	}
	return ids
}

// etapaDoAdminHTTP relê a etapa pela visão administrativa, para montar a
// próxima escrita sempre com a revisão e os instantes vigentes.
func etapaDoAdminHTTP(t *testing.T, a *ambienteDeTreinos, cookie *http.Cookie, etapaID string) etapaNaApi {
	t.Helper()

	etapa, _ := exigirDetalheDeEtapaDoAdminHTTP(t,
		buscar(t, a.servidor, caminhoDaEtapaDoAdminHTTP(etapaID), cookie))
	return etapa
}

// escritaAPartirDeEtapaHTTP monta o corpo completo do PATCH a partir da
// etapa vigente, com a revisão informada.
func escritaAPartirDeEtapaHTTP(etapa etapaNaApi, revisao int) escritaDeEtapaHTTP {
	return escritaDeEtapaHTTP{
		Categoria:            etapa.Categoria,
		Liga:                 etapa.Liga,
		Titulo:               etapa.Titulo,
		Inicio:               etapa.Inicio,
		Local:                etapa.Local,
		PrazoDisponibilidade: etapa.PrazoDisponibilidade,
		PrevisaoPublicacao:   etapa.PrevisaoPublicacao,
		Vagas:                copiarVagasDeEtapaHTTP(etapa.Vagas),
		Revisao:              &revisao,
	}
}

func escritaAtualDeEtapaHTTP(t *testing.T, a *ambienteDeTreinos, cookie *http.Cookie, etapaID string) escritaDeEtapaHTTP {
	t.Helper()

	atual := etapaDoAdminHTTP(t, a, cookie, etapaID)
	return escritaAPartirDeEtapaHTTP(atual, atual.Revisao)
}

func requisitarEdicaoDeEtapaHTTP(
	t *testing.T,
	a *ambienteDeTreinos,
	etapaID string,
	escrita escritaDeEtapaHTTP,
	origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()
	return requisitarEtapaHTTP(t, a.servidor, http.MethodPatch,
		caminhoDaEtapaDoAdminHTTP(etapaID), escrita, origem, cookie)
}

// resultadoDeDisponibilidadeHTTP permite disparar PUTs em goroutines sem
// chamar t.Fatalf fora da goroutine do teste.
type resultadoDeDisponibilidadeHTTP struct {
	Status     int
	Corpo      []byte
	Disponivel bool
}

func executarDisponibilidadeDeEtapaHTTP(
	servidor http.Handler,
	caminho string,
	corpo []byte,
	disponivel bool,
	cookie *http.Cookie,
) resultadoDeDisponibilidadeHTTP {
	req := httptest.NewRequest(http.MethodPut, caminho, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	req.AddCookie(cookie)

	rec := httptest.NewRecorder()
	servidor.ServeHTTP(rec, req)
	resp := rec.Result()
	defer resp.Body.Close()

	dados, _ := io.ReadAll(resp.Body)
	return resultadoDeDisponibilidadeHTTP{Status: resp.StatusCode, Corpo: dados, Disponivel: disponivel}
}

// TestEtapasContratoRotasProtegidas é o vermelho funcional: antes de 2.2
// todas as rotas novas respondem 404; depois, cada acesso sem sessão
// responde 401 unauthorized, sempre no-store.
func TestEtapasContratoRotasProtegidas(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	casos := []struct {
		nome    string
		metodo  string
		caminho string
		corpo   any
	}{
		{"lista do admin", http.MethodGet, caminhoDaListaDeEtapasDoAdminHTTP("fem_base"), nil},
		{"criação do admin", http.MethodPost, caminhoDasEtapasDoAdmin, escritaValidaDeEtapaHTTP()},
		{"detalhe do admin", http.MethodGet, caminhoDaEtapaDoAdminHTTP(uuidDaEtapaInexistenteHTTP), nil},
		{"edição do admin", http.MethodPatch, caminhoDaEtapaDoAdminHTTP(uuidDaEtapaInexistenteHTTP), escritaValidaDeEtapaHTTP()},
		{"cancelamento do admin", http.MethodPost, caminhoDoCancelamentoDaEtapaHTTP(uuidDaEtapaInexistenteHTTP), map[string]any{"revisao": 1}},
		{"lista do atleta", http.MethodGet, caminhoDasEtapasDoAtleta, nil},
		{"detalhe do atleta", http.MethodGet, caminhoDaEtapaDoAtletaHTTP(uuidDaEtapaInexistenteHTTP), nil},
		{"disponibilidade do atleta", http.MethodPut, caminhoDaDisponibilidadeDaEtapaHTTP(uuidDaEtapaInexistenteHTTP),
			pedidoDeDisponibilidadeDaEtapa{Disponivel: true, Revisao: 0}},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := requisitarEtapaHTTP(t, a.servidor, caso.metodo, caso.caminho, caso.corpo, origemDaWeb, nil)
			exigirErroDeTreino(t, resp, http.StatusUnauthorized, "unauthorized")
		})
	}
}

// TestEtapasAdminCriacaoAutorizacaoEValidacao cobre: admin ativo cria
// etapa válida com os seis grupos (zero permitido); atleta, coach e admin
// inativo não criam; mutação sem origem é recusada; requisição inválida
// não grava etapa nem vagas.
func TestEtapasAdminCriacaoAutorizacaoEValidacao(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "etapas.criacao.admin@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDoTreino(t, "etapas.criacao.admin.pendente@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDoTreino(t, "etapas.criacao.coach@siena.invalid", "coach", "active")
	atleta := a.criarAtletaDoTreino(t, "etapas.criacao.atleta@siena.invalid",
		"Atleta da Criação", "fem_base", "active", posicaoPadraoDoAtleta)

	cookieAdmin := a.abrirSessao(t, admin)
	cookieAdminPendente := a.abrirSessao(t, adminPendente)
	cookieCoach := a.abrirSessao(t, coach)
	cookieAtleta := a.abrirSessao(t, atleta)

	valida := escritaValidaDeEtapaHTTP()

	t.Run("autorização e origem não gravam", func(t *testing.T) {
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
			{"admin inativo", cookieAdminPendente, origemDaWeb, http.StatusForbidden, "forbidden"},
			{"admin sem origem", cookieAdmin, "", http.StatusForbidden, "forbidden"},
			{"admin origem alheia", cookieAdmin, "http://malicioso.invalid", http.StatusForbidden, "forbidden"},
		}
		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				resp := requisitarEtapaHTTP(t, a.servidor, http.MethodPost,
					caminhoDasEtapasDoAdmin, valida, caso.origem, caso.cookie)
				exigirErroDeTreino(t, resp, caso.status, caso.codigo)
			})
		}
		if total := contarEtapasDeTesteHTTP(t, a.pool); total != 0 {
			t.Fatalf("as tentativas negadas gravaram %d etapa(s)", total)
		}
	})

	t.Run("admin ativo cria com todos os grupos", func(t *testing.T) {
		criada, _ := exigirEtapaGravadaHTTP(t, requisitarEtapaHTTP(t, a.servidor, http.MethodPost,
			caminhoDasEtapasDoAdmin, valida, origemDaWeb, cookieAdmin))
		exigirEtapaDaEscritaHTTP(t, "criação", criada, valida, "open_availability")
		if criada.Revisao != 1 {
			t.Errorf("revisão da etapa criada = %d, quer 1", criada.Revisao)
		}
		if criada.Vagas["opposite"] != 0 {
			t.Errorf("vagas opposite da criada = %d, quer 0 permitido e devolvido", criada.Vagas["opposite"])
		}

		gravada := exigirEtapaNoBancoHTTP(t, a.pool, criada.ID, "open_availability")
		if gravada.Categoria != valida.Categoria || gravada.Liga != valida.Liga ||
			gravada.Titulo != valida.Titulo || gravada.Local != valida.Local || gravada.Revisao != 1 {
			t.Errorf("etapa no banco = %+v, quer a escrita válida com revisão 1", gravada)
		}
		if !gravada.PrazoDisponibilidade.Equal(instanteRFC3339(t, "prazo_disponibilidade", valida.PrazoDisponibilidade)) ||
			!gravada.PrevisaoPublicacao.Equal(instanteRFC3339(t, "previsao_publicacao", valida.PrevisaoPublicacao)) ||
			!gravada.Inicio.Equal(instanteRFC3339(t, "inicio", valida.Inicio)) {
			t.Errorf("instantes no banco = %v/%v/%v, quer os da escrita", gravada.Inicio, gravada.PrazoDisponibilidade, gravada.PrevisaoPublicacao)
		}
		if gravada.Publicado.Valid || gravada.Cancelado.Valid {
			t.Errorf("etapa criada com published_at/cancelled_at preenchidos: %+v", gravada)
		}
		exigirVagasIguaisDeEtapaHTTP(t, "banco da criada", lerVagasDaEtapaHTTP(t, a.pool, criada.ID), valida.Vagas)
		if total := contarEtapasDeTesteHTTP(t, a.pool); total != 1 {
			t.Fatalf("a criação válida gravou %d etapa(s), quer 1", total)
		}
	})

	t.Run("requisição inválida não grava nada", func(t *testing.T) {
		casos := []struct {
			nome  string
			mutar func(*escritaDeEtapaHTTP)
		}{
			{"categoria fora do catálogo", func(e *escritaDeEtapaHTTP) { e.Categoria = "cat_inexistente" }},
			{"liga em branco", func(e *escritaDeEtapaHTTP) { e.Liga = "   " }},
			{"título em branco", func(e *escritaDeEtapaHTTP) { e.Titulo = "" }},
			{"local em branco", func(e *escritaDeEtapaHTTP) { e.Local = " " }},
			{"início que não é RFC3339", func(e *escritaDeEtapaHTTP) { e.Inicio = "20/12/2026 19:30" }},
			{"prazo que não é RFC3339", func(e *escritaDeEtapaHTTP) { e.PrazoDisponibilidade = "amanhã" }},
			{"prazo igual à previsão", func(e *escritaDeEtapaHTTP) { e.PrazoDisponibilidade = e.PrevisaoPublicacao }},
			{"previsão igual ao início", func(e *escritaDeEtapaHTTP) { e.PrevisaoPublicacao = e.Inicio }},
			{"prazo depois do início", func(e *escritaDeEtapaHTTP) {
				e.PrazoDisponibilidade = e.Inicio
				e.PrevisaoPublicacao = e.Inicio
			}},
			{"grupo ausente nas vagas", func(e *escritaDeEtapaHTTP) { delete(e.Vagas, "libero") }},
			{"vagas ausentes", func(e *escritaDeEtapaHTTP) { e.Vagas = nil }},
			{"vagas negativas", func(e *escritaDeEtapaHTTP) { e.Vagas["setter"] = -1 }},
			{"grupo desconhecido nas vagas", func(e *escritaDeEtapaHTTP) { e.Vagas["diretor"] = 1 }},
		}
		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				escrita := escritaValidaDeEtapaHTTP()
				// Cada caso usa instantes próprios (relógio real), então um
				// título distinto prova que nenhuma linha nova nasceu.
				escrita.Titulo = "Inválida: " + caso.nome
				caso.mutar(&escrita)
				resp := requisitarEtapaHTTP(t, a.servidor, http.MethodPost,
					caminhoDasEtapasDoAdmin, escrita, origemDaWeb, cookieAdmin)
				exigirRejeicaoDeTreino(t, resp)
			})
		}

		// JSON malformado e campo fora do corpo fechado também são 400.
		exigirRejeicaoDeTreino(t, requisitarCorpoCruDeEtapaHTTP(t, a.servidor, http.MethodPost,
			caminhoDasEtapasDoAdmin, `{"categoria":"fem_base",`, origemDaWeb, cookieAdmin))
		corpoComCampoExtra := map[string]any{
			"categoria": valida.Categoria, "liga": valida.Liga, "titulo": "Com campo extra",
			"inicio": valida.Inicio, "local": valida.Local,
			"prazo_disponibilidade": valida.PrazoDisponibilidade,
			"previsao_publicacao":   valida.PrevisaoPublicacao,
			"vagas":                 valida.Vagas, "estado": "published",
		}
		exigirRejeicaoDeTreino(t, requisitarEtapaHTTP(t, a.servidor, http.MethodPost,
			caminhoDasEtapasDoAdmin, corpoComCampoExtra, origemDaWeb, cookieAdmin))

		if total := contarEtapasDeTesteHTTP(t, a.pool); total != 1 {
			t.Fatalf("as requisições inválidas gravaram etapas: total = %d, quer 1 (só a válida)", total)
		}
	})
}

// TestEtapasLeituraPorCategoriaEAutorizacao cobre a matriz de papéis das
// leituras e o recorte pela categoria da sessão do atleta.
func TestEtapasLeituraPorCategoriaEAutorizacao(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "etapas.leitura.admin@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDoTreino(t, "etapas.leitura.admin.pendente@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDoTreino(t, "etapas.leitura.coach@siena.invalid", "coach", "active")
	atletaA := a.criarAtletaDoTreino(t, "etapas.leitura.a@siena.invalid",
		"Ana da Leitura", "fem_base", "active", "Levantadora")
	atletaB := a.criarAtletaDoTreino(t, "etapas.leitura.b@siena.invalid",
		"Bia Colega", "fem_base", "active", "Oposta")
	atletaPendente := a.criarAtletaDoTreino(t, "etapas.leitura.pendente@siena.invalid",
		"Atleta Pendente", "fem_base", "pending_approval", posicaoPadraoDoAtleta)
	atletaOutra := a.criarAtletaDoTreino(t, "etapas.leitura.outra@siena.invalid",
		"Olga de Outra Categoria", "masc_comp", "active", posicaoPadraoDoAtleta)

	inicio, prazo, previsao := instantesPadraoDeEtapaHTTP()
	etapaFem := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Titulo: "Etapa da Leitura", Inicio: inicio,
		Local: "Quadra da Leitura", PrazoDisponibilidade: prazo, PrevisaoPublicacao: previsao,
	})
	etapaMasc := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "masc_comp", Titulo: "Etapa de Outra Categoria", Inicio: inicio,
		Local: "Quadra Alheia", PrazoDisponibilidade: prazo, PrevisaoPublicacao: previsao,
	})
	// A já respondeu; B não pode ver a resposta (nem o identificador) de A.
	inserirDisponibilidadeDeTesteHTTP(t, a.pool, etapaFem, atletaA.ID, true, 2)

	cookieAdmin := a.abrirSessao(t, admin)
	cookieAdminPendente := a.abrirSessao(t, adminPendente)
	cookieCoach := a.abrirSessao(t, coach)
	cookieA := a.abrirSessao(t, atletaA)
	cookieB := a.abrirSessao(t, atletaB)
	cookiePendente := a.abrirSessao(t, atletaPendente)
	cookieOutra := a.abrirSessao(t, atletaOutra)

	t.Run("lista do admin", func(t *testing.T) {
		casos := []struct {
			nome   string
			cookie *http.Cookie
			status int
			codigo string
		}{
			{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
			{"atleta", cookieA, http.StatusForbidden, "forbidden"},
			{"coach", cookieCoach, http.StatusForbidden, "forbidden"},
			{"admin pendente", cookieAdminPendente, http.StatusForbidden, "forbidden"},
		}
		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaListaDeEtapasDoAdminHTTP("fem_base"), caso.cookie),
					caso.status, caso.codigo)
			})
		}

		etapas, _ := exigirListaDeEtapasHTTP(t, buscar(t, a.servidor, caminhoDaListaDeEtapasDoAdminHTTP("fem_base"), cookieAdmin))
		if len(etapas) != 1 || etapas[0].ID != etapaFem {
			t.Fatalf("lista do admin = %+v, quer só a etapa fem_base %q", etapas, etapaFem)
		}
		outra, _ := exigirListaDeEtapasHTTP(t, buscar(t, a.servidor, caminhoDaListaDeEtapasDoAdminHTTP("masc_comp"), cookieAdmin))
		if len(outra) != 1 || outra[0].ID != etapaMasc {
			t.Fatalf("lista da outra categoria = %+v, quer só %q", outra, etapaMasc)
		}
		exigirRejeicaoDeTreino(t, buscar(t, a.servidor, caminhoDasEtapasDoAdmin, cookieAdmin))
		exigirRejeicaoDeTreino(t, buscar(t, a.servidor, caminhoDaListaDeEtapasDoAdminHTTP("cat_inexistente"), cookieAdmin))
	})

	t.Run("lista e detalhe do atleta", func(t *testing.T) {
		casos := []struct {
			nome   string
			cookie *http.Cookie
			status int
			codigo string
		}{
			{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
			{"admin", cookieAdmin, http.StatusForbidden, "forbidden"},
			{"coach", cookieCoach, http.StatusForbidden, "forbidden"},
			{"atleta pendente", cookiePendente, http.StatusForbidden, "forbidden"},
		}
		for _, caso := range casos {
			t.Run("lista "+caso.nome, func(t *testing.T) {
				exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDasEtapasDoAtleta, caso.cookie), caso.status, caso.codigo)
			})
			t.Run("detalhe "+caso.nome, func(t *testing.T) {
				exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaFem), caso.cookie), caso.status, caso.codigo)
			})
		}

		etapas, _ := exigirListaDeEtapasHTTP(t, buscar(t, a.servidor, caminhoDasEtapasDoAtleta, cookieA))
		if len(etapas) != 1 || etapas[0].ID != etapaFem {
			t.Fatalf("lista do atleta = %+v, quer só a etapa da própria categoria %q", etapas, etapaFem)
		}
		etapasOutra, _ := exigirListaDeEtapasHTTP(t, buscar(t, a.servidor, caminhoDasEtapasDoAtleta, cookieOutra))
		if len(etapasOutra) != 1 || etapasOutra[0].ID != etapaMasc {
			t.Fatalf("lista de outra categoria = %+v, quer só %q", etapasOutra, etapaMasc)
		}

		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaMasc), cookieA),
			http.StatusNotFound, "not_found")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(uuidDaEtapaInexistenteHTTP), cookieA),
			http.StatusNotFound, "not_found")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP("nao-e-um-uuid"), cookieA),
			http.StatusNotFound, "not_found")

		detalheA, corpoA := exigirDetalheDeEtapaDoAtletaHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaFem), cookieA))
		if detalheA.ID != etapaFem || !*detalheA.DisponibilidadeAberta {
			t.Errorf("detalhe de A = %+v, quer a etapa aberta da sua categoria", detalheA)
		}
		if detalheA.Disponibilidade == nil || !detalheA.Disponibilidade.Disponivel || detalheA.Disponibilidade.Revisao != 2 {
			t.Errorf("disponibilidade de A no detalhe = %+v, quer a própria true/2", detalheA.Disponibilidade)
		}
		for _, proibido := range []string{atletaB.ID, "Bia Colega"} {
			if bytes.Contains(corpoA, []byte(proibido)) {
				t.Errorf("o detalhe de A expôs %q: %s", proibido, corpoA)
			}
		}

		detalheB, corpoB := exigirDetalheDeEtapaDoAtletaHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaFem), cookieB))
		if detalheB.Disponibilidade != nil {
			t.Errorf("detalhe de B vazou a resposta alheia: %+v", detalheB.Disponibilidade)
		}
		for _, proibido := range []string{atletaA.ID, "Ana da Leitura"} {
			if bytes.Contains(corpoB, []byte(proibido)) {
				t.Errorf("o detalhe de B expôs %q: %s", proibido, corpoB)
			}
		}
	})

	t.Run("detalhe do admin", func(t *testing.T) {
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaEtapaDoAdminHTTP(etapaFem), nil),
			http.StatusUnauthorized, "unauthorized")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaEtapaDoAdminHTTP(etapaFem), cookieA),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaEtapaDoAdminHTTP(etapaFem), cookieAdminPendente),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDaEtapaDoAdminHTTP(uuidDaEtapaInexistenteHTTP), cookieAdmin),
			http.StatusNotFound, "not_found")

		etapa, _ := exigirDetalheDeEtapaDoAdminHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAdminHTTP(etapaFem), cookieAdmin))
		if etapa.ID != etapaFem || etapa.Categoria != "fem_base" || etapa.Estado != "open_availability" {
			t.Errorf("detalhe do admin = %+v, quer a etapa fem_base aberta", etapa)
		}
		exigirVagasIguaisDeEtapaHTTP(t, "detalhe do admin", etapa.Vagas, vagasPadraoDeEtapaHTTP())
	})
}

// TestEtapasAdminAtualizacaoLogisticaVagasPrazosEPrevisao cobre o PATCH:
// guardas, revisão otimista, categoria fixa, logística em qualquer estado
// não cancelado, vagas/prazo só enquanto aberto, previsão até publicar e
// cronologia sempre respeitada — sem tocar em lista publicada.
func TestEtapasAdminAtualizacaoLogisticaVagasPrazosEPrevisao(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "etapas.edicao.admin@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDoTreino(t, "etapas.edicao.admin.pendente@siena.invalid", "admin", "pending_approval")
	atleta := a.criarAtletaDoTreino(t, "etapas.edicao.atleta@siena.invalid",
		"Atleta da Edição", "fem_base", "active", posicaoPadraoDoAtleta)

	cookieAdmin := a.abrirSessao(t, admin)
	cookieAdminPendente := a.abrirSessao(t, adminPendente)
	cookieAtleta := a.abrirSessao(t, atleta)

	inicio, prazo, previsao := instantesPadraoDeEtapaHTTP()
	etapaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Titulo: "Etapa Editável", Inicio: inicio, Local: "Quadra Original",
		PrazoDisponibilidade: prazo, PrevisaoPublicacao: previsao,
	})

	t.Run("guardas, revisão e categoria fixa", func(t *testing.T) {
		valida := escritaAtualDeEtapaHTTP(t, a, cookieAdmin, etapaID)

		exigirErroDeTreino(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, valida, origemDaWeb, nil),
			http.StatusUnauthorized, "unauthorized")
		exigirErroDeTreino(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, valida, origemDaWeb, cookieAtleta),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, valida, origemDaWeb, cookieAdminPendente),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, valida, "", cookieAdmin),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, requisitarEdicaoDeEtapaHTTP(t, a, uuidDaEtapaInexistenteHTTP, valida, origemDaWeb, cookieAdmin),
			http.StatusNotFound, "not_found")

		obsoleta := valida
		revisaoObsoleta := 999
		obsoleta.Local = "Quadra do Conflito"
		obsoleta.Revisao = &revisaoObsoleta
		exigirErroDeTreino(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, obsoleta, origemDaWeb, cookieAdmin),
			http.StatusConflict, "")
		if gravada := lerEtapaNoBancoHTTP(t, a.pool, etapaID); gravada.Local != "Quadra Original" || gravada.Revisao != 1 {
			t.Fatalf("o conflito de revisão alterou a etapa: %+v", gravada)
		}

		outraCategoria := valida
		outraCategoria.Categoria = "masc_comp"
		outraCategoria.Local = "Quadra de Outra Categoria"
		exigirErroDeTreino(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, outraCategoria, origemDaWeb, cookieAdmin),
			http.StatusNotFound, "not_found")
		if gravada := lerEtapaNoBancoHTTP(t, a.pool, etapaID); gravada.Local != "Quadra Original" || gravada.Categoria != "fem_base" {
			t.Fatalf("a troca de categoria no PATCH alterou a etapa: %+v", gravada)
		}
	})

	t.Run("logística, vagas, prazo e previsão enquanto aberto", func(t *testing.T) {
		escrita := escritaAtualDeEtapaHTTP(t, a, cookieAdmin, etapaID)
		escrita.Local = "Quadra Nova"
		escrita.Titulo = "Etapa Editada"
		editada, _ := exigirEtapaGravadaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, escrita, origemDaWeb, cookieAdmin))
		if editada.Revisao != 2 || editada.Local != "Quadra Nova" || editada.Estado != "open_availability" {
			t.Fatalf("edição de logística = %+v, quer revisão 2 na Quadra Nova", editada)
		}
		exigirEtapaDaEscritaHTTP(t, "edição de logística", editada, escrita, "open_availability")

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, etapaID)
		escrita.Vagas[grupoSetter] = 9
		editada, _ = exigirEtapaGravadaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, escrita, origemDaWeb, cookieAdmin))
		if editada.Revisao != 3 || editada.Vagas[grupoSetter] != 9 {
			t.Fatalf("edição de vagas aberta = %+v, quer setter 9 (revisão 3)", editada)
		}
		exigirVagasIguaisDeEtapaHTTP(t, "banco após editar vagas", lerVagasDaEtapaHTTP(t, a.pool, etapaID), escrita.Vagas)

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, etapaID)
		novoPrazo := instanteRFC3339(t, "prazo_disponibilidade", escrita.PrazoDisponibilidade).Add(12 * time.Hour)
		escrita.PrazoDisponibilidade = novoPrazo.Format(time.RFC3339)
		editada, _ = exigirEtapaGravadaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, escrita, origemDaWeb, cookieAdmin))
		if editada.Revisao != 4 {
			t.Fatalf("edição do prazo aberta = %+v, quer revisão 4", editada)
		}
		exigirInstanteDoTreino(t, "prazo_disponibilidade", editada.PrazoDisponibilidade, novoPrazo)
		if gravada := lerEtapaNoBancoHTTP(t, a.pool, etapaID); !gravada.PrazoDisponibilidade.Equal(novoPrazo) {
			t.Errorf("prazo no banco = %v, quer %v", gravada.PrazoDisponibilidade, novoPrazo)
		}

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, etapaID)
		novaPrevisao := instanteRFC3339(t, "previsao_publicacao", escrita.PrevisaoPublicacao).Add(-12 * time.Hour)
		escrita.PrevisaoPublicacao = novaPrevisao.Format(time.RFC3339)
		editada, _ = exigirEtapaGravadaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, escrita, origemDaWeb, cookieAdmin))
		if editada.Revisao != 5 {
			t.Fatalf("edição da previsão aberta = %+v, quer revisão 5", editada)
		}
		exigirInstanteDoTreino(t, "previsao_publicacao", editada.PrevisaoPublicacao, novaPrevisao)

		// Cronologia quebrada é validação, não edição: nada muda.
		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, etapaID)
		escrita.PrevisaoPublicacao = escrita.Inicio
		exigirRejeicaoDeTreino(t, requisitarEdicaoDeEtapaHTTP(t, a, etapaID, escrita, origemDaWeb, cookieAdmin))
		gravada := lerEtapaNoBancoHTTP(t, a.pool, etapaID)
		if gravada.Revisao != 5 || !gravada.PrevisaoPublicacao.Equal(novaPrevisao) {
			t.Errorf("a edição inválida alterou a etapa: %+v", gravada)
		}
	})

	t.Run("prazo vencido com job atrasado: vagas e prazo travam, previsão e logística seguem", func(t *testing.T) {
		agora := time.Now().UTC().Truncate(time.Second)
		atrasadaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
			Categoria: "fem_base", Titulo: "Etapa do Job Atrasado", Local: "Quadra Atrasada",
			Inicio:               agora.Add(3 * time.Hour),
			PrazoDisponibilidade: agora.Add(-10 * time.Minute),
			PrevisaoPublicacao:   agora.Add(time.Hour),
			Estado:               "open_availability",
		})
		antes := lerEtapaNoBancoHTTP(t, a.pool, atrasadaID)

		escrita := escritaAtualDeEtapaHTTP(t, a, cookieAdmin, atrasadaID)
		escrita.Vagas[grupoSetter] = 7
		exigirRecusaDeEtapaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, atrasadaID, escrita, origemDaWeb, cookieAdmin))

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, atrasadaID)
		escrita.PrazoDisponibilidade = agora.Add(-5 * time.Minute).Format(time.RFC3339)
		exigirRecusaDeEtapaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, atrasadaID, escrita, origemDaWeb, cookieAdmin))

		depois := lerEtapaNoBancoHTTP(t, a.pool, atrasadaID)
		if depois.Revisao != antes.Revisao || !depois.PrazoDisponibilidade.Equal(antes.PrazoDisponibilidade) {
			t.Fatalf("vagas/prazo mudaram depois do prazo efetivo: antes %+v, depois %+v", antes, depois)
		}
		exigirVagasIguaisDeEtapaHTTP(t, "vagas da atrasada", lerVagasDaEtapaHTTP(t, a.pool, atrasadaID), vagasPadraoDeEtapaHTTP())

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, atrasadaID)
		escrita.PrevisaoPublicacao = agora.Add(90 * time.Minute).Format(time.RFC3339)
		editada, _ := exigirEtapaGravadaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, atrasadaID, escrita, origemDaWeb, cookieAdmin))
		if editada.Estado != "open_availability" {
			t.Errorf("mudar a previsão reabriu/alterou o estado persistido: %+v", editada)
		}

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, atrasadaID)
		escrita.Local = "Quadra Atrasada Nova"
		editada, _ = exigirEtapaGravadaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, atrasadaID, escrita, origemDaWeb, cookieAdmin))
		if editada.Local != "Quadra Atrasada Nova" {
			t.Errorf("logística depois do prazo = %+v, quer o novo local", editada)
		}
	})

	t.Run("publicada: logística preserva a lista; vagas, prazo e previsão travam", func(t *testing.T) {
		agora := time.Now().UTC().Truncate(time.Second)
		publicadoEm := agora.Add(-24 * time.Hour)
		publicadaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
			Categoria: "fem_base", Titulo: "Etapa Publicada", Local: "Quadra Publicada",
			Inicio:               agora.Add(5 * 24 * time.Hour),
			PrazoDisponibilidade: agora.Add(-48 * time.Hour),
			PrevisaoPublicacao:   agora.Add(-24 * time.Hour),
			Estado:               "published", Revisao: 3, PublicadoEm: &publicadoEm,
		})
		inserirDisponibilidadeDeTesteHTTP(t, a.pool, publicadaID, atleta.ID, true, 1)
		inserirConvocacaoDeTesteHTTP(t, a.pool, publicadaID, atleta.ID, grupoSetter)
		antes := lerEtapaNoBancoHTTP(t, a.pool, publicadaID)

		escrita := escritaAtualDeEtapaHTTP(t, a, cookieAdmin, publicadaID)
		escrita.Local = "Quadra Publicada Nova"
		editada, _ := exigirEtapaGravadaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, publicadaID, escrita, origemDaWeb, cookieAdmin))
		if editada.Estado != "published" || editada.Local != "Quadra Publicada Nova" {
			t.Fatalf("edição de logística da publicada = %+v, quer published no novo local", editada)
		}

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, publicadaID)
		escrita.Vagas[grupoSetter] = 8
		exigirRecusaDeEtapaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, publicadaID, escrita, origemDaWeb, cookieAdmin))

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, publicadaID)
		escrita.PrazoDisponibilidade = agora.Add(-47 * time.Hour).Format(time.RFC3339)
		exigirRecusaDeEtapaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, publicadaID, escrita, origemDaWeb, cookieAdmin))

		escrita = escritaAtualDeEtapaHTTP(t, a, cookieAdmin, publicadaID)
		escrita.PrevisaoPublicacao = agora.Add(-23 * time.Hour).Format(time.RFC3339)
		exigirRecusaDeEtapaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, publicadaID, escrita, origemDaWeb, cookieAdmin))

		depois := lerEtapaNoBancoHTTP(t, a.pool, publicadaID)
		if !depois.Publicado.Valid || !depois.Publicado.Time.Equal(antes.Publicado.Time) {
			t.Errorf("published_at mudou na edição recusada: antes %v, depois %v", antes.Publicado, depois.Publicado)
		}
		if depois.Revisao != antes.Revisao+1 {
			t.Errorf("revisão da publicada = %d, quer só o incremento da logística (%d)", depois.Revisao, antes.Revisao+1)
		}
		if total := contarConvocacoesDaEtapaHTTP(t, a.pool, publicadaID); total != 1 {
			t.Errorf("a lista publicada tem %d convocação(ões), quer 1 preservada", total)
		}
		exigirDisponibilidadeNoBancoHTTP(t, a.pool, publicadaID, atleta.ID, true, 1)
		exigirVagasIguaisDeEtapaHTTP(t, "vagas da publicada", lerVagasDaEtapaHTTP(t, a.pool, publicadaID), vagasPadraoDeEtapaHTTP())
	})

	t.Run("cancelada não aceita edição", func(t *testing.T) {
		agora := time.Now().UTC().Truncate(time.Second)
		canceladoEm := agora.Add(-time.Hour)
		canceladaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
			Categoria: "fem_base", Titulo: "Etapa Cancelada", Local: "Quadra Cancelada",
			Inicio:               agora.Add(5 * 24 * time.Hour),
			PrazoDisponibilidade: agora.Add(2 * 24 * time.Hour),
			PrevisaoPublicacao:   agora.Add(3 * 24 * time.Hour),
			Estado:               "cancelled", CanceladoEm: &canceladoEm,
		})
		antes := lerEtapaNoBancoHTTP(t, a.pool, canceladaID)

		escrita := escritaAtualDeEtapaHTTP(t, a, cookieAdmin, canceladaID)
		escrita.Local = "Quadra Reaberta"
		exigirRecusaDeEtapaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, canceladaID, escrita, origemDaWeb, cookieAdmin))

		depois := lerEtapaNoBancoHTTP(t, a.pool, canceladaID)
		if depois.Local != antes.Local || depois.Revisao != antes.Revisao || depois.Estado != "cancelled" {
			t.Errorf("a edição da cancelada alterou a etapa: antes %+v, depois %+v", antes, depois)
		}
	})
}

// TestEtapasAdminCancelamentoPreservaHistorico cobre o POST de
// cancelamento: guardas, revisão, preservação de disponibilidade/vagas e
// de lista publicada, estado explícito para o atleta e recusa de repetir.
func TestEtapasAdminCancelamentoPreservaHistorico(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "etapas.cancelamento.admin@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDoTreino(t, "etapas.cancelamento.admin.pendente@siena.invalid", "admin", "pending_approval")
	atleta := a.criarAtletaDoTreino(t, "etapas.cancelamento.atleta@siena.invalid",
		"Atleta do Cancelamento", "fem_base", "active", posicaoPadraoDoAtleta)

	cookieAdmin := a.abrirSessao(t, admin)
	cookieAdminPendente := a.abrirSessao(t, adminPendente)
	cookieAtleta := a.abrirSessao(t, atleta)

	inicio, prazo, previsao := instantesPadraoDeEtapaHTTP()
	abertaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Titulo: "Etapa a Cancelar", Inicio: inicio, Local: "Quadra do Cancelamento",
		PrazoDisponibilidade: prazo, PrevisaoPublicacao: previsao,
	})
	inserirDisponibilidadeDeTesteHTTP(t, a.pool, abertaID, atleta.ID, false, 2)

	t.Run("guardas e revisão obsoleta não cancelam", func(t *testing.T) {
		atual := etapaDoAdminHTTP(t, a, cookieAdmin, abertaID)

		casos := []struct {
			nome   string
			cookie *http.Cookie
			origem string
			status int
			codigo string
		}{
			{"sem sessão", nil, origemDaWeb, http.StatusUnauthorized, "unauthorized"},
			{"atleta", cookieAtleta, origemDaWeb, http.StatusForbidden, "forbidden"},
			{"admin pendente", cookieAdminPendente, origemDaWeb, http.StatusForbidden, "forbidden"},
			{"admin sem origem", cookieAdmin, "", http.StatusForbidden, "forbidden"},
		}
		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				resp := requisitarEtapaHTTP(t, a.servidor, http.MethodPost,
					caminhoDoCancelamentoDaEtapaHTTP(abertaID),
					map[string]any{"revisao": atual.Revisao}, caso.origem, caso.cookie)
				exigirErroDeTreino(t, resp, caso.status, caso.codigo)
			})
		}

		exigirErroDeTreino(t, requisitarCancelamentoDaEtapaHTTP(t, a, uuidDaEtapaInexistenteHTTP, atual.Revisao, origemDaWeb, cookieAdmin),
			http.StatusNotFound, "not_found")
		exigirErroDeTreino(t, requisitarCancelamentoDaEtapaHTTP(t, a, abertaID, 999, origemDaWeb, cookieAdmin),
			http.StatusConflict, "")
		// Sem revisão no corpo, o cancelamento é inválido.
		exigirRejeicaoDeTreino(t, requisitarCorpoCruDeEtapaHTTP(t, a.servidor, http.MethodPost,
			caminhoDoCancelamentoDaEtapaHTTP(abertaID), `{}`, origemDaWeb, cookieAdmin))

		gravada := exigirEtapaNoBancoHTTP(t, a.pool, abertaID, "open_availability")
		if gravada.Cancelado.Valid {
			t.Errorf("cancelled_at preenchido depois das recusas: %+v", gravada)
		}
	})

	t.Run("cancelar aberta preserva histórico e fecha a disponibilidade", func(t *testing.T) {
		atual := etapaDoAdminHTTP(t, a, cookieAdmin, abertaID)
		cancelada, _ := exigirEtapaGravadaHTTP(t, requisitarCancelamentoDaEtapaHTTP(t, a, abertaID, atual.Revisao, origemDaWeb, cookieAdmin))
		if cancelada.Estado != "cancelled" || cancelada.Revisao != atual.Revisao+1 {
			t.Fatalf("cancelamento = %+v, quer cancelled com revisão %d", cancelada, atual.Revisao+1)
		}

		gravada := exigirEtapaNoBancoHTTP(t, a.pool, abertaID, "cancelled")
		if !gravada.Cancelado.Valid {
			t.Errorf("cancelled_at nulo depois do cancelamento: %+v", gravada)
		}
		exigirDisponibilidadeNoBancoHTTP(t, a.pool, abertaID, atleta.ID, false, 2)
		exigirVagasIguaisDeEtapaHTTP(t, "vagas da cancelada", lerVagasDaEtapaHTTP(t, a.pool, abertaID), vagasPadraoDeEtapaHTTP())

		// Estado explícito na leitura do atleta, sem disponibilidade aberta.
		detalhe, _ := exigirDetalheDeEtapaDoAtletaHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(abertaID), cookieAtleta))
		if detalhe.Estado != "cancelled" || *detalhe.DisponibilidadeAberta {
			t.Errorf("detalhe da cancelada = %+v, quer cancelled fechada", detalhe)
		}
		if detalhe.Disponibilidade == nil || detalhe.Disponibilidade.Disponivel || detalhe.Disponibilidade.Revisao != 2 {
			t.Errorf("disponibilidade preservada no detalhe = %+v, quer a própria false/2", detalhe.Disponibilidade)
		}
		etapas, _ := exigirListaDeEtapasHTTP(t, buscar(t, a.servidor, caminhoDasEtapasDoAtleta, cookieAtleta))
		encontrou := false
		for _, id := range idsDasEtapasHTTP(etapas) {
			if id == abertaID {
				encontrou = true
			}
		}
		if !encontrou {
			t.Errorf("a lista do atleta não traz a etapa cancelada com estado explícito: %v", idsDasEtapasHTTP(etapas))
		}

		exigirRecusaDeEtapaHTTP(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, abertaID,
			pedidoDeDisponibilidadeDaEtapa{Disponivel: true, Revisao: 2}, origemDaWeb, cookieAtleta))
		exigirDisponibilidadeNoBancoHTTP(t, a.pool, abertaID, atleta.ID, false, 2)

		// Repetir o cancelamento não toca em cancelled_at nem na revisão.
		antes := lerEtapaNoBancoHTTP(t, a.pool, abertaID)
		exigirRecusaDeEtapaHTTP(t, requisitarCancelamentoDaEtapaHTTP(t, a, abertaID, antes.Revisao, origemDaWeb, cookieAdmin))
		depois := lerEtapaNoBancoHTTP(t, a.pool, abertaID)
		if !depois.Cancelado.Time.Equal(antes.Cancelado.Time) || depois.Revisao != antes.Revisao {
			t.Errorf("repetir o cancelamento alterou a etapa: antes %+v, depois %+v", antes, depois)
		}
	})

	t.Run("publicada muda o local, cancela com a revisão vigente e preserva a lista", func(t *testing.T) {
		agora := time.Now().UTC().Truncate(time.Second)
		publicadoEm := agora.Add(-24 * time.Hour)
		publicadaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
			Categoria: "fem_base", Titulo: "Etapa Publicada Cancelável", Local: "Quadra Publicada",
			Inicio:               agora.Add(5 * 24 * time.Hour),
			PrazoDisponibilidade: agora.Add(-48 * time.Hour),
			PrevisaoPublicacao:   agora.Add(-24 * time.Hour),
			Estado:               "published", PublicadoEm: &publicadoEm,
		})
		inserirDisponibilidadeDeTesteHTTP(t, a.pool, publicadaID, atleta.ID, true, 1)
		inserirConvocacaoDeTesteHTTP(t, a.pool, publicadaID, atleta.ID, grupoSetter)

		antesDaEdicao := etapaDoAdminHTTP(t, a, cookieAdmin, publicadaID)
		escrita := escritaAPartirDeEtapaHTTP(antesDaEdicao, antesDaEdicao.Revisao)
		escrita.Local = "Quadra Publicada Nova"
		editada, _ := exigirEtapaGravadaHTTP(t, requisitarEdicaoDeEtapaHTTP(t, a, publicadaID, escrita, origemDaWeb, cookieAdmin))
		if editada.Local != "Quadra Publicada Nova" || editada.Estado != "published" {
			t.Fatalf("local da publicada = %+v, quer atualizado sem perder o estado", editada)
		}

		// A revisão de antes da edição não cancela mais.
		exigirErroDeTreino(t, requisitarCancelamentoDaEtapaHTTP(t, a, publicadaID, antesDaEdicao.Revisao, origemDaWeb, cookieAdmin),
			http.StatusConflict, "")

		cancelada, _ := exigirEtapaGravadaHTTP(t, requisitarCancelamentoDaEtapaHTTP(t, a, publicadaID, editada.Revisao, origemDaWeb, cookieAdmin))
		if cancelada.Estado != "cancelled" {
			t.Fatalf("cancelamento da publicada = %+v, quer cancelled", cancelada)
		}
		gravada := exigirEtapaNoBancoHTTP(t, a.pool, publicadaID, "cancelled")
		if !gravada.Publicado.Valid || !gravada.Publicado.Time.Equal(publicadoEm) || !gravada.Cancelado.Valid {
			t.Errorf("cancelamento apagou a publicação: %+v", gravada)
		}
		if total := contarConvocacoesDaEtapaHTTP(t, a.pool, publicadaID); total != 1 {
			t.Errorf("o cancelamento apagou a lista: %d convocação(ões), quer 1", total)
		}
		exigirDisponibilidadeNoBancoHTTP(t, a.pool, publicadaID, atleta.ID, true, 1)
	})
}

// TestDisponibilidadeDoAtletaFluxoRevisaoETitularidade cobre Posso ir/Não
// posso, a troca de resposta, a revisão obsoleta, a titularidade pela
// sessão e o corpo fechado do PUT.
func TestDisponibilidadeDoAtletaFluxoRevisaoETitularidade(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "disponibilidade.admin@siena.invalid", "admin", "active")
	coach := a.criarContaDoTreino(t, "disponibilidade.coach@siena.invalid", "coach", "active")
	atletaA := a.criarAtletaDoTreino(t, "disponibilidade.a@siena.invalid",
		"Ana Disponível", "fem_base", "active", "Levantadora")
	atletaB := a.criarAtletaDoTreino(t, "disponibilidade.b@siena.invalid",
		"Bia Disponível", "fem_base", "active", "Oposta")
	atletaPendente := a.criarAtletaDoTreino(t, "disponibilidade.pendente@siena.invalid",
		"Atleta Pendente", "fem_base", "pending_approval", posicaoPadraoDoAtleta)
	atletaOutra := a.criarAtletaDoTreino(t, "disponibilidade.outra@siena.invalid",
		"Olga de Outra Categoria", "masc_comp", "active", posicaoPadraoDoAtleta)

	inicio, prazo, previsao := instantesPadraoDeEtapaHTTP()
	etapaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Titulo: "Etapa da Disponibilidade", Inicio: inicio, Local: "Quadra da Disponibilidade",
		PrazoDisponibilidade: prazo, PrevisaoPublicacao: previsao,
	})

	cookieAdmin := a.abrirSessao(t, admin)
	cookieCoach := a.abrirSessao(t, coach)
	cookieA := a.abrirSessao(t, atletaA)
	cookieB := a.abrirSessao(t, atletaB)
	cookiePendente := a.abrirSessao(t, atletaPendente)
	cookieOutra := a.abrirSessao(t, atletaOutra)

	inicial, _ := exigirDetalheDeEtapaDoAtletaHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaID), cookieA))
	if inicial.Disponibilidade != nil || !*inicial.DisponibilidadeAberta {
		t.Fatalf("detalhe inicial de A = %+v, quer sem resposta e aberta", inicial)
	}

	valido := pedidoDeDisponibilidadeDaEtapa{Disponivel: true, Revisao: 0}

	t.Run("sessão, papel, origem e recorte", func(t *testing.T) {
		casos := []struct {
			nome   string
			cookie *http.Cookie
			status int
			codigo string
		}{
			{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
			{"admin", cookieAdmin, http.StatusForbidden, "forbidden"},
			{"coach", cookieCoach, http.StatusForbidden, "forbidden"},
			{"atleta pendente", cookiePendente, http.StatusForbidden, "forbidden"},
		}
		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				exigirErroDeTreino(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID, valido, origemDaWeb, caso.cookie),
					caso.status, caso.codigo)
			})
		}
		for _, origem := range []string{"", "http://malicioso.invalid"} {
			exigirErroDeTreino(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID, valido, origem, cookieA),
				http.StatusForbidden, "forbidden")
		}
		exigirErroDeTreino(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID, valido, origemDaWeb, cookieOutra),
			http.StatusNotFound, "not_found")
		exigirErroDeTreino(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, uuidDaEtapaInexistenteHTTP, valido, origemDaWeb, cookieA),
			http.StatusNotFound, "not_found")
		exigirErroDeTreino(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, "nao-e-um-uuid", valido, origemDaWeb, cookieA),
			http.StatusNotFound, "not_found")
	})

	t.Run("corpo fechado", func(t *testing.T) {
		corposCrus := []struct {
			nome string
			corpo string
		}{
			{"sem disponivel", `{"revisao":0}`},
			{"sem revisao", `{"disponivel":true}`},
			{"disponivel como texto", `{"disponivel":"true","revisao":0}`},
			{"revisao como texto", `{"disponivel":true,"revisao":"0"}`},
			{"json malformado", `{"disponivel":true,`},
		}
		for _, caso := range corposCrus {
			t.Run(caso.nome, func(t *testing.T) {
				exigirRejeicaoDeTreino(t, requisitarCorpoCruDeEtapaHTTP(t, a.servidor, http.MethodPut,
					caminhoDaDisponibilidadeDaEtapaHTTP(etapaID), caso.corpo, origemDaWeb, cookieA))
			})
		}

		// O atleta nunca vem do corpo: campo extra é recusado, não usado
		// para responder pelo colega.
		comAtleta := map[string]any{"disponivel": true, "revisao": 0, "atleta_id": atletaB.ID}
		exigirRejeicaoDeTreino(t, requisitarEtapaHTTP(t, a.servidor, http.MethodPut,
			caminhoDaDisponibilidadeDaEtapaHTTP(etapaID), comAtleta, origemDaWeb, cookieA))

		// Revisão negativa está fora do DTO: validação ou conflito, sem gravar.
		exigirStatusAceito(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID,
			pedidoDeDisponibilidadeDaEtapa{Disponivel: true, Revisao: -1}, origemDaWeb, cookieA),
			http.StatusBadRequest, http.StatusUnprocessableEntity, http.StatusConflict)
	})

	if total := contarDisponibilidadesDaEtapaHTTP(t, a.pool, etapaID); total != 0 {
		t.Fatalf("as tentativas recusadas gravaram %d disponibilidade(s)", total)
	}

	// 1) A: "Não posso" com a revisão implícita 0.
	resposta, corpo := exigirDisponibilidadeGravadaHTTP(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID,
		pedidoDeDisponibilidadeDaEtapa{Disponivel: false, Revisao: 0}, origemDaWeb, cookieA))
	if resposta.Disponivel || resposta.Revisao != 1 {
		t.Fatalf("primeira resposta de A = %+v, quer false/1 (corpo: %s)", resposta, corpo)
	}
	if !bytes.Contains(corpo, []byte(`"disponivel":false`)) {
		t.Errorf("o corpo da gravação omitiu o false: %s", corpo)
	}
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atletaA.ID, false, 1)
	exigirSemDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atletaB.ID)

	detalhe, _ := exigirDetalheDeEtapaDoAtletaHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaID), cookieA))
	if detalhe.Disponibilidade == nil || detalhe.Disponibilidade.Disponivel || detalhe.Disponibilidade.Revisao != 1 ||
		!*detalhe.DisponibilidadeAberta {
		t.Errorf("detalhe de A após Não posso = %+v, quer false/1 aberta", detalhe.Disponibilidade)
	}
	detalheB, _ := exigirDetalheDeEtapaDoAtletaHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaID), cookieB))
	if detalheB.Disponibilidade != nil {
		t.Errorf("o detalhe de B vazou a resposta de A: %+v", detalheB.Disponibilidade)
	}

	// 2) A muda para "Posso ir" com a revisão corrente.
	resposta, _ = exigirDisponibilidadeGravadaHTTP(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID,
		pedidoDeDisponibilidadeDaEtapa{Disponivel: true, Revisao: 1}, origemDaWeb, cookieA))
	if !resposta.Disponivel || resposta.Revisao != 2 {
		t.Fatalf("mudança de A = %+v, quer true/2", resposta)
	}
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atletaA.ID, true, 2)

	// 3) Uma aba antiga com revisão 1 é recusada sem tocar na linha.
	exigirErroDeTreino(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID,
		pedidoDeDisponibilidadeDaEtapa{Disponivel: false, Revisao: 1}, origemDaWeb, cookieA),
		http.StatusConflict, "")
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atletaA.ID, true, 2)

	// 4) B responde com a própria revisão implícita, independente de A.
	resposta, _ = exigirDisponibilidadeGravadaHTTP(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID,
		pedidoDeDisponibilidadeDaEtapa{Disponivel: true, Revisao: 0}, origemDaWeb, cookieB))
	if resposta.Revisao != 1 {
		t.Fatalf("primeira resposta de B = %+v, quer revisão 1", resposta)
	}
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atletaB.ID, true, 1)
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atletaA.ID, true, 2)

	// 5) A tenta responder por B injetando o campo: recusado, B intacta.
	comAtleta := map[string]any{"disponivel": false, "revisao": 1, "atleta_id": atletaB.ID}
	exigirRejeicaoDeTreino(t, requisitarEtapaHTTP(t, a.servidor, http.MethodPut,
		caminhoDaDisponibilidadeDaEtapaHTTP(etapaID), comAtleta, origemDaWeb, cookieA))
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atletaB.ID, true, 1)
}

// TestDisponibilidadePrazoEfetivoComJobAtrasado cobre o encerramento
// efetivo pelo prazo no HTTP: estado persistido ainda aberto mas prazo
// vencido, closed_waiting_list, published e cancelled recusam a gravação
// preservando a resposta original. O segundo exato é do serviço.
func TestDisponibilidadePrazoEfetivoComJobAtrasado(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "disponibilidade.prazo.atleta@siena.invalid",
		"Atleta do Prazo Efetivo", "fem_base", "active", posicaoPadraoDoAtleta)
	cookie := a.abrirSessao(t, atleta)

	agora := time.Now().UTC().Truncate(time.Second)
	casos := []struct {
		nome     string
		fixture  fixtureDeEtapaHTTP
	}{
		{
			nome: "prazo vencido com estado ainda aberto no banco",
			fixture: fixtureDeEtapaHTTP{
				Titulo: "Job Atrasado", Inicio: agora.Add(3 * time.Hour),
				PrazoDisponibilidade: agora.Add(-2 * time.Minute),
				PrevisaoPublicacao:   agora.Add(time.Hour),
				Estado:               "open_availability",
			},
		},
		{
			nome: "encerrada aguardando lista",
			fixture: fixtureDeEtapaHTTP{
				Titulo: "Fechada", Inicio: agora.Add(3 * time.Hour),
				PrazoDisponibilidade: agora.Add(-2 * time.Minute),
				PrevisaoPublicacao:   agora.Add(time.Hour),
				Estado:               "closed_waiting_list",
			},
		},
		{
			nome: "publicada",
			fixture: fixtureDeEtapaHTTP{
				Titulo: "Publicada", Inicio: agora.Add(3 * time.Hour),
				PrazoDisponibilidade: agora.Add(-2 * time.Minute),
				PrevisaoPublicacao:   agora.Add(time.Hour),
				Estado:               "published",
			},
		},
		{
			nome: "cancelada",
			fixture: fixtureDeEtapaHTTP{
				Titulo: "Cancelada", Inicio: agora.Add(3 * time.Hour),
				PrazoDisponibilidade: agora.Add(time.Hour),
				PrevisaoPublicacao:   agora.Add(2 * time.Hour),
				Estado:               "cancelled",
			},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			fixture := caso.fixture
			fixture.Categoria = "fem_base"
			fixture.Local = "Quadra do Prazo"
			etapaID := inserirEtapaDeTesteHTTP(t, a.pool, fixture)
			inserirDisponibilidadeDeTesteHTTP(t, a.pool, etapaID, atleta.ID, true, 2)

			detalhe, _ := exigirDetalheDeEtapaDoAtletaHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaID), cookie))
			if *detalhe.DisponibilidadeAberta {
				t.Errorf("disponibilidade_aberta = true numa etapa fechada (%s)", caso.nome)
			}
			if detalhe.Disponibilidade == nil || !detalhe.Disponibilidade.Disponivel || detalhe.Disponibilidade.Revisao != 2 {
				t.Errorf("resposta original no detalhe = %+v, quer a própria true/2", detalhe.Disponibilidade)
			}

			exigirRecusaDeEtapaHTTP(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID,
				pedidoDeDisponibilidadeDaEtapa{Disponivel: false, Revisao: 2}, origemDaWeb, cookie))
			exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atleta.ID, true, 2)
		})
	}

	// E uma etapa com o prazo a dois minutos ainda aceita a gravação.
	abertaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Titulo: "Quase no Prazo", Local: "Quadra Quase",
		Inicio:               agora.Add(3 * time.Hour),
		PrazoDisponibilidade: agora.Add(2 * time.Minute),
		PrevisaoPublicacao:   agora.Add(time.Hour),
	})
	resposta, _ := exigirDisponibilidadeGravadaHTTP(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, abertaID,
		pedidoDeDisponibilidadeDaEtapa{Disponivel: true, Revisao: 0}, origemDaWeb, cookie))
	if resposta.Revisao != 1 {
		t.Errorf("gravação antes do prazo = %+v, quer revisão 1", resposta)
	}
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, abertaID, atleta.ID, true, 1)
}

// TestDisponibilidadeConcorrenciaMesmaRevisaoUmVencedor dispara escritas
// concorrentes com a mesma revisão esperada e valores opostos: exatamente
// uma vence, as demais recebem 409 e o banco guarda a resposta vencedora.
func TestDisponibilidadeConcorrenciaMesmaRevisaoUmVencedor(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "disponibilidade.corrida.atleta@siena.invalid",
		"Atleta da Corrida", "fem_base", "active", posicaoPadraoDoAtleta)
	inicio, prazo, previsao := instantesPadraoDeEtapaHTTP()
	etapaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Titulo: "Etapa da Corrida", Inicio: inicio, Local: "Quadra da Corrida",
		PrazoDisponibilidade: prazo, PrevisaoPublicacao: previsao,
	})
	cookie := a.abrirSessao(t, atleta)
	caminho := caminhoDaDisponibilidadeDaEtapaHTTP(etapaID)

	const abas = 6
	inicioDasAbas := make(chan struct{})
	resultados := make(chan resultadoDeDisponibilidadeHTTP, abas)
	var espera sync.WaitGroup
	for i := 0; i < abas; i++ {
		corpo, err := json.Marshal(pedidoDeDisponibilidadeDaEtapa{Disponivel: i%2 == 0, Revisao: 0})
		if err != nil {
			t.Fatalf("montar o corpo da aba %d: %v", i, err)
		}
		espera.Add(1)
		go func(corpo []byte, disponivel bool) {
			defer espera.Done()
			<-inicioDasAbas
			resultados <- executarDisponibilidadeDeEtapaHTTP(a.servidor, caminho, corpo, disponivel, cookie)
		}(corpo, i%2 == 0)
	}
	close(inicioDasAbas)
	espera.Wait()
	close(resultados)

	sucessos := 0
	conflitos := 0
	var vencedor *resultadoDeDisponibilidadeHTTP
	for resultado := range resultados {
		copia := resultado
		switch resultado.Status {
		case http.StatusOK, http.StatusCreated:
			sucessos++
			vencedor = &copia
		case http.StatusConflict:
			conflitos++
		default:
			t.Errorf("status concorrente inesperado = %d (corpo: %s)", resultado.Status, resultado.Corpo)
		}
	}
	if sucessos != 1 || conflitos != abas-1 {
		t.Fatalf("abas concorrentes = %d sucesso(s) e %d conflito(s), quer 1 e %d", sucessos, conflitos, abas-1)
	}
	if vencedor == nil {
		t.Fatal("nenhuma aba concorrente venceu")
	}
	vencedora, _ := func() (disponibilidadeDaEtapaNaApi, []byte) {
		return decodificarDisponibilidadeHTTP(t, vencedor.Corpo), vencedor.Corpo
	}()
	if vencedora.Disponivel != vencedor.Disponivel || vencedora.Revisao != 1 {
		t.Fatalf("resposta vencedora = %+v, quer o valor enviado %t com revisão 1 (corpo: %s)",
			vencedora, vencedor.Disponivel, vencedor.Corpo)
	}
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atleta.ID, vencedor.Disponivel, 1)

	// A revisão vencedora continua utilizável para a próxima alteração.
	alterada, _ := exigirDisponibilidadeGravadaHTTP(t, requisitarDisponibilidadeDaEtapaHTTP(t, a, etapaID,
		pedidoDeDisponibilidadeDaEtapa{Disponivel: !vencedor.Disponivel, Revisao: 1}, origemDaWeb, cookie))
	if alterada.Revisao != 2 {
		t.Errorf("alteração após a corrida = %+v, quer revisão 2", alterada)
	}
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atleta.ID, !vencedor.Disponivel, 2)
}

// TestDisponibilidadeNaoGravaDepoisDoPrazoDuranteEsperaDoLock segura a
// linha da etapa em uma transação do teste, dispara o PUT e, enquanto ele
// espera, move o prazo para o passado. A gravação só pode terminar
// recusada, com relógio e estado revalidados depois do lock e a resposta
// original preservada; sem essa revalidação, gravaria depois do prazo.
func TestDisponibilidadeNaoGravaDepoisDoPrazoDuranteEsperaDoLock(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "disponibilidade.lock.atleta@siena.invalid",
		"Atleta do Lock", "fem_base", "active", posicaoPadraoDoAtleta)
	cookie := a.abrirSessao(t, atleta)

	agora := time.Now().UTC().Truncate(time.Second)
	etapaID := inserirEtapaDeTesteHTTP(t, a.pool, fixtureDeEtapaHTTP{
		Categoria: "fem_base", Titulo: "Etapa do Lock", Local: "Quadra do Lock",
		Inicio:               agora.Add(3 * time.Hour),
		PrazoDisponibilidade: agora.Add(10 * time.Minute),
		PrevisaoPublicacao:   agora.Add(90 * time.Minute),
	})
	inserirDisponibilidadeDeTesteHTTP(t, a.pool, etapaID, atleta.ID, false, 1)

	ctx := t.Context()
	transacao, err := a.pool.Begin(ctx)
	if err != nil {
		t.Fatalf("abrir a transação que segura a etapa: %v", err)
	}
	transacaoAberta := true
	defer func() {
		if transacaoAberta {
			_ = transacao.Rollback(ctx)
		}
	}()

	var trava string
	if err := transacao.QueryRow(ctx,
		`SELECT id::text FROM league_stages WHERE id = $1::uuid FOR UPDATE`,
		etapaID).Scan(&trava); err != nil {
		t.Fatalf("travar a etapa antes do PUT: %v", err)
	}

	corpo, err := json.Marshal(pedidoDeDisponibilidadeDaEtapa{Disponivel: true, Revisao: 1})
	if err != nil {
		t.Fatalf("montar o corpo do PUT concorrente: %v", err)
	}
	resultado := make(chan resultadoDeDisponibilidadeHTTP, 1)
	go func() {
		resultado <- executarDisponibilidadeDeEtapaHTTP(a.servidor,
			caminhoDaDisponibilidadeDaEtapaHTTP(etapaID), corpo, true, cookie)
	}()

	// Confirma que o pedido chegou a esperar por um lock no banco. A
	// checagem é apenas informativa: se o PUT não bloquear, a verificação
	// final ainda falha porque a gravação teria sido aceita.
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
		t.Log("o PUT da disponibilidade não apareceu bloqueado na linha; a verificação final decide")
	}

	// O prazo passa enquanto o PUT está bloqueado no lock da etapa.
	if _, err := transacao.Exec(ctx, `
UPDATE league_stages
SET availability_deadline_at = now() - interval '1 minute',
    revision = revision + 1,
    updated_at = now()
WHERE id = $1::uuid`, etapaID); err != nil {
		t.Errorf("mover o prazo na transação concorrente: %v", err)
	}
	if err := transacao.Commit(ctx); err != nil {
		t.Errorf("confirmar a mudança concorrente do prazo: %v", err)
	}
	transacaoAberta = false

	var final resultadoDeDisponibilidadeHTTP
	select {
	case final = <-resultado:
	case <-time.After(10 * time.Second):
		t.Fatal("o PUT da disponibilidade não retornou após a mudança concorrente do prazo")
	}

	if final.Status != http.StatusForbidden && final.Status != http.StatusConflict &&
		final.Status != http.StatusUnprocessableEntity {
		t.Errorf("status após o prazo concorrente = %d, quer 403/409/422 (corpo: %s)", final.Status, final.Corpo)
	}
	exigirDisponibilidadeNoBancoHTTP(t, a.pool, etapaID, atleta.ID, false, 1)

	detalhe, _ := exigirDetalheDeEtapaDoAtletaHTTP(t, buscar(t, a.servidor, caminhoDaEtapaDoAtletaHTTP(etapaID), cookie))
	if *detalhe.DisponibilidadeAberta {
		t.Errorf("disponibilidade_aberta após o prazo concorrente = true, quer false")
	}
	if detalhe.Disponibilidade == nil || detalhe.Disponibilidade.Disponivel || detalhe.Disponibilidade.Revisao != 1 {
		t.Errorf("resposta após a recusa concorrente = %+v, quer a original false/1", detalhe.Disponibilidade)
	}
}
