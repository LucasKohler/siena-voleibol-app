package httpapi_test

// Testes do contrato HTTP de treinos da Change 4, tarefa 2.1: cadastro,
// edição, autorização e projeções de B03/A13/Home exercitados pelo roteador
// real com sessão de teste e PostgreSQL descartável.
//
// O contrato mínimo usado aqui e esperado de 2.2 é:
//
//   - GET /api/atleta/treinos/proximo devolve diretamente
//     {id,inicio,fim|null,local,resposta} ou null, sem envelope.
//   - GET /api/atleta/treinos aceita a faixa civil de/ate e devolve
//     {"treinos":[{id,categoria,titulo,inicio,fim|null,local,observacoes,
//     revisao}]}; a lista do admin exige a query categoria.
//   - POST /api/admin/treinos recebe {categoria,titulo,data,hora_inicio,
//     hora_fim?,local,observacoes?,repetir_ate?,revisao?} e a chave no
//     cabeçalho Idempotency-Key, criando a série em uma transação e devolvendo
//     {"treinos":[...]}. PATCH atua no ID do caminho e rejeita revisão antiga
//     com 409. A categoria fica fixa depois da criação.
//   - GET /api/atleta/treinos/{id} e GET /api/admin/treinos/{id} devolvem a
//     sessão com prazo_resposta, resposta_aberta, totais, confirmados e, no
//     admin, ausentes e pendentes. O titular aparece em resposta. Motivo e
//     observação de terceiros só existem na visão administrativa de ausentes.
//   - As rotas do atleta usam ExigirAtletaAtivo e as do admin usam ExigirAdmin;
//     as mutações usam a proteção de origem vigente. Todas respondem
//     Cache-Control: no-store e 404 para sessão ausente, de outra categoria ou
//     fora do recorte.
//   - Os valores HTTP de justificativa são trabalho, estudos, saude, viagem,
//     lesao e outro, mesmo que o banco guarde os rótulos em inglês.
//
// Os horários civis são interpretados em America/Sao_Paulo. A base local usa
// UTC−03:00 no período dos testes (o Brasil não aplica horário de verão desde
// 2019), então o harness compara instantes com um fuso fixo, sem depender do
// banco de fusos da máquina.
//
// Enquanto 2.2 não existe, as rotas novas respondem 404 e os testes falham no
// primeiro caso de contrato — é o vermelho funcional pedido pela tarefa.

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	caminhoDoProximoTreino      = "/api/atleta/treinos/proximo"
	caminhoDosTreinosDoAtleta   = "/api/atleta/treinos"
	caminhoDosTreinosDoAdmin    = "/api/admin/treinos"
	uuidDoTreinoInexistente     = "00000000-0000-4000-8000-00000000dead"
	posicaoPadraoDoAtleta       = "Levantadora"
	localPadraoDoTreino         = "Ginásio Siena"
	tituloPadraoDoTreino        = "Treino de teste"
	observacaoDaAusencia        = "Consulta médica"
	justificativaDaAusenciaHTTP = "trabalho"
	justificativaDaAusenciaDB   = "work"
)

// fusoDoClube replica o fuso de America/Sao_Paulo no período sem horário de
// verão usado pelos fixtures. O valor é sintético e não representa o banco de
// fusos da máquina.
var fusoDoClube = time.FixedZone("America/Sao_Paulo", -3*60*60)

// treinoNaApi é o DTO de sessão compartilhado por listas e pela criação.
type treinoNaApi struct {
	ID          string  `json:"id"`
	Categoria   string  `json:"categoria"`
	Titulo      string  `json:"titulo"`
	Inicio      string  `json:"inicio"`
	Fim         *string `json:"fim"`
	Local       string  `json:"local"`
	Observacoes string  `json:"observacoes"`
	Revisao     int     `json:"revisao"`
}

// proximoTreinoNaApi é o objeto direto da Home, sem envelope e sem a categoria
// (o recorte já vem da sessão).
type proximoTreinoNaApi struct {
	ID       string  `json:"id"`
	Inicio   string  `json:"inicio"`
	Fim      *string `json:"fim"`
	Local    string  `json:"local"`
	Resposta string  `json:"resposta"`
}

// listaDeTreinos é o envelope das listas e da resposta de criação.
type listaDeTreinos struct {
	Treinos []treinoNaApi `json:"treinos"`
}

// escritaDeTreino é o corpo civil das escritas de B03. A data e a hora são
// interpretadas no fuso do clube; revisao só acompanha o PATCH.
type escritaDeTreino struct {
	Categoria   string `json:"categoria"`
	Titulo      string `json:"titulo"`
	Data        string `json:"data"`
	HoraInicio  string `json:"hora_inicio"`
	HoraFim     string `json:"hora_fim,omitempty"`
	Local       string `json:"local"`
	Observacoes string `json:"observacoes,omitempty"`
	RepetirAte  string `json:"repetir_ate,omitempty"`
	Revisao     *int   `json:"revisao,omitempty"`
}

// totaisDoTreino é a distribuição sobre os atletas ativos elegíveis.
type totaisDoTreino struct {
	Going   int `json:"going"`
	Absent  int `json:"absent"`
	Pending int `json:"pending"`
	Total   int `json:"total"`
}

// respostaDoTitular é a resposta do próprio atleta dentro do detalhe.
type respostaDoTitular struct {
	Estado     string  `json:"estado"`
	Revisao    int     `json:"revisao"`
	Motivo     *string `json:"motivo"`
	Observacao *string `json:"observacao"`
}

// detalheDoTreino embute o DTO de sessão no nível superior e acrescenta as
// projeções de A13/B03.
type detalheDoTreino struct {
	treinoNaApi
	PrazoResposta  string             `json:"prazo_resposta"`
	RespostaAberta *bool              `json:"resposta_aberta"`
	Totais         *totaisDoTreino    `json:"totais"`
	Confirmados    []json.RawMessage  `json:"confirmados"`
	Ausentes       []json.RawMessage  `json:"ausentes"`
	Pendentes      []json.RawMessage  `json:"pendentes"`
	Resposta       *respostaDoTitular `json:"resposta"`
}

// UnmarshalJSON aceita a sessão no nível superior (forma descrita em D2 e usada
// pela Home) ou envelopada em "sessao"/"treino" (forma aceita pela tela de B03).
// O contrato em teste é o conteúdo, não o envelope, que a integração admite nos
// dois formatos.
func (d *detalheDoTreino) UnmarshalJSON(dados []byte) error {
	var bruto struct {
		Sessao *treinoNaApi       `json:"sessao"`
		Treino *treinoNaApi       `json:"treino"`
		Prazo  string             `json:"prazo_resposta"`
		Aberta *bool              `json:"resposta_aberta"`
		Totais *totaisDoTreino    `json:"totais"`
		Conf   []json.RawMessage  `json:"confirmados"`
		Ause   []json.RawMessage  `json:"ausentes"`
		Pend   []json.RawMessage  `json:"pendentes"`
		Resp   *respostaDoTitular `json:"resposta"`
	}
	if err := json.Unmarshal(dados, &bruto); err != nil {
		return err
	}

	var plano treinoNaApi
	if err := json.Unmarshal(dados, &plano); err != nil {
		return err
	}

	sessao := plano
	if bruto.Sessao != nil {
		sessao = *bruto.Sessao
	} else if bruto.Treino != nil {
		sessao = *bruto.Treino
	}

	*d = detalheDoTreino{
		treinoNaApi:    sessao,
		PrazoResposta:  bruto.Prazo,
		RespostaAberta: bruto.Aberta,
		Totais:         bruto.Totais,
		Confirmados:    bruto.Conf,
		Ausentes:       bruto.Ause,
		Pendentes:      bruto.Pend,
		Resposta:       bruto.Resp,
	}
	return nil
}

// ambienteDeTreinos reúne o roteador real com sessão, o banco descartável e o
// hash das contas sintéticas.
type ambienteDeTreinos struct {
	servidor http.Handler
	pool     *pgxpool.Pool
	hash     string
}

func novoAmbienteDeTreinos(t *testing.T) *ambienteDeTreinos {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	mux.Handle("/", roteador)

	return &ambienteDeTreinos{servidor: mux, pool: pool, hash: hash}
}

// abrirSessao promove a conta sintética pela mesma operação do login.
func (a *ambienteDeTreinos) abrirSessao(t *testing.T, conta contaSintetica) *http.Cookie {
	t.Helper()

	form := url.Values{
		"usuario": {conta.ID},
		"versao":  {strconv.Itoa(conta.Versao)},
	}
	resp := enviar(t, a.servidor, caminhoDaPromocao, form, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusNoContent)

	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("a promoção da conta %q não emitiu o cookie %q", conta.ID, nomeDoCookie)
	}
	return cookie
}

func (a *ambienteDeTreinos) criarContaDoTreino(t *testing.T, email, papel, status string) contaSintetica {
	t.Helper()
	return criarContaDeLogin(t, a.pool, email, "", papel, status, a.hash)
}

func (a *ambienteDeTreinos) criarAtletaDoTreino(t *testing.T, email, nome, categoria, status, posicao string) contaSintetica {
	t.Helper()

	if posicao == "" {
		posicao = posicaoPadraoDoAtleta
	}
	conta := a.criarContaDoTreino(t, email, "athlete", status)
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14'::date, $3, $4)`, conta.ID, nome, posicao, categoria); err != nil {
		t.Fatalf("criar a ficha sintética da conta %q: %v", conta.ID, err)
	}
	return conta
}

// quintaDoTreino devolve uma quinta-feira às 19h30 no fuso do clube, sempre no
// futuro e longe do prazo de resposta.
func quintaDoTreino(t *testing.T, semanasAdiante int) time.Time {
	t.Helper()

	agora := time.Now().In(fusoDoClube)
	dias := (int(time.Thursday) - int(agora.Weekday()) + 7) % 7
	if dias == 0 {
		dias = 7
	}
	dia := agora.AddDate(0, 0, dias+semanasAdiante*7)
	return time.Date(dia.Year(), dia.Month(), dia.Day(), 19, 30, 0, 0, fusoDoClube)
}

func dataCivil(t time.Time) string {
	return t.In(fusoDoClube).Format("2006-01-02")
}

func horaCivil(t time.Time) string {
	return t.In(fusoDoClube).Format("15:04")
}

// fixtureDeTreino descreve uma sessão inserida diretamente para as projeções.
type fixtureDeTreino struct {
	ID          string
	Categoria   string
	Titulo      string
	Inicio      time.Time
	Fim         *time.Time
	Local       string
	Observacoes *string
	SerieID     string
}

func inserirSessaoDeTreino(t *testing.T, pool *pgxpool.Pool, f fixtureDeTreino) string {
	t.Helper()

	if f.Categoria == "" {
		f.Categoria = "fem_base"
	}
	if f.Titulo == "" {
		f.Titulo = tituloPadraoDoTreino
	}
	if f.Local == "" {
		f.Local = localPadraoDoTreino
	}

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (id, category_id, title, starts_at, ends_at, location, notes, series_id)
VALUES (
  COALESCE(NULLIF($1, '')::uuid, gen_random_uuid()),
  $2, $3, $4, $5, $6, $7, NULLIF($8, '')::uuid
)
RETURNING id::text`,
		f.ID, f.Categoria, f.Titulo, f.Inicio, f.Fim, f.Local, f.Observacoes, f.SerieID).Scan(&id)
	if err != nil {
		t.Fatalf("inserir a sessão de treino sintética: %v", err)
	}
	return id
}

func inserirRespostaDeTreino(t *testing.T, pool *pgxpool.Pool, treinoID, atletaID, estado, motivo, observacao string) {
	t.Helper()

	var motivoArg any
	if motivo != "" {
		motivoArg = motivo
	}
	var observacaoArg any
	if observacao != "" {
		observacaoArg = observacao
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status, reason, note)
VALUES ($1::uuid, $2::uuid, $3, $4, $5)`,
		treinoID, atletaID, estado, motivoArg, observacaoArg); err != nil {
		t.Fatalf("inserir a resposta sintética do atleta %q: %v", atletaID, err)
	}
}

func requisitarTreino(
	t *testing.T,
	servidor http.Handler,
	metodo, caminho string,
	corpo any,
	origem string,
	cookie *http.Cookie,
	cabecalhos map[string]string,
) *http.Response {
	t.Helper()

	var leitor io.Reader
	if corpo != nil {
		dados, err := json.Marshal(corpo)
		if err != nil {
			t.Fatalf("montar o corpo de %s: %v", caminho, err)
		}
		leitor = bytes.NewReader(dados)
	}

	req := httptest.NewRequest(metodo, caminho, leitor)
	if corpo != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	for nome, valor := range cabecalhos {
		req.Header.Set(nome, valor)
	}
	return requisicao(t, servidor, req, cookie)
}

func caminhoDoTreinoDoAtleta(id string) string {
	return caminhoDosTreinosDoAtleta + "/" + url.PathEscape(id)
}

// caminhoDoTreinoDoAdmin segue a chamada de B03: o detalhe e a edição usam só
// o ID; a categoria da edição vai no corpo, como no formulário da página.
func caminhoDoTreinoDoAdmin(id string) string {
	return caminhoDosTreinosDoAdmin + "/" + url.PathEscape(id)
}

func caminhoDaListaDoAdmin(categoria string) string {
	return caminhoDosTreinosDoAdmin + "?categoria=" + url.QueryEscape(categoria)
}

// exigirErroDeTreino confere status, cache privado e o código do erro.
func exigirErroDeTreino(t *testing.T, resp *http.Response, status int, codigo string) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if codigo != "" && erro.Erro.Codigo != codigo {
		t.Fatalf("código do erro = %q, quer %q (corpo: %s)", erro.Erro.Codigo, codigo, corpo)
	}
	if strings.TrimSpace(erro.Erro.Mensagem) == "" {
		t.Errorf("erro %q veio sem mensagem: %s", erro.Erro.Codigo, corpo)
	}
}

// exigirRejeicaoDeTreino aceita 400 ou 422 para uma escrita inválida e exige o
// formato de erro da API. O contrato não fixa um dos dois para toda validação.
func exigirRejeicaoDeTreino(t *testing.T, resp *http.Response) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusBadRequest, http.StatusUnprocessableEntity)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if strings.TrimSpace(erro.Erro.Codigo) == "" || strings.TrimSpace(erro.Erro.Mensagem) == "" {
		t.Errorf("rejeição sem código ou mensagem: %s", corpo)
	}
}

func exigirStatusAceito(t *testing.T, resp *http.Response, aceitos ...int) {
	t.Helper()

	for _, status := range aceitos {
		if resp.StatusCode == status {
			return
		}
	}
	corpo, _ := io.ReadAll(resp.Body)
	resp.Body = io.NopCloser(bytes.NewReader(corpo))
	t.Fatalf("status = %d, quer um de %v (corpo: %s)", resp.StatusCode, aceitos, corpo)
}

func decodificarListaDeTreinos(t *testing.T, corpo []byte) []treinoNaApi {
	t.Helper()

	lista := decodificarCorpo[listaDeTreinos](t, corpo)
	if lista.Treinos == nil {
		t.Fatalf("treinos veio null; quer lista: %s", corpo)
	}
	return lista.Treinos
}

// exigirCriacaoDeTreinos aceita 200 ou 201 e exige o envelope {treinos:[]}.
func exigirCriacaoDeTreinos(t *testing.T, resp *http.Response) ([]treinoNaApi, []byte) {
	t.Helper()

	exigirStatusAceito(t, resp, http.StatusOK, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarListaDeTreinos(t, corpo), corpo
}

func exigirListaDeTreinos(t *testing.T, resp *http.Response) ([]treinoNaApi, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarListaDeTreinos(t, corpo), corpo
}

func exigirDetalheDeTreino(t *testing.T, resp *http.Response) (detalheDoTreino, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[detalheDoTreino](t, corpo), corpo
}

func instanteRFC3339(t *testing.T, campo, valor string) time.Time {
	t.Helper()

	instante, err := time.Parse(time.RFC3339Nano, valor)
	if err != nil {
		t.Fatalf("%s = %q não é RFC3339: %v", campo, valor, err)
	}
	return instante
}

func exigirInstanteDoTreino(t *testing.T, campo, valor string, esperado time.Time) {
	t.Helper()

	obtido := instanteRFC3339(t, campo, valor)
	if !obtido.Equal(esperado) {
		t.Errorf("%s = %s, quer %s", campo,
			obtido.UTC().Format(time.RFC3339), esperado.UTC().Format(time.RFC3339))
	}
}

func exigirUUIDDeTreino(t *testing.T, id string) {
	t.Helper()

	if len(id) != 36 || strings.Count(id, "-") != 4 {
		t.Fatalf("id = %q, quer UUID", id)
	}
	for _, caractere := range id {
		if !strings.ContainsRune("0123456789abcdef-", caractere) {
			t.Fatalf("id = %q, quer UUID em minúsculas", id)
		}
	}
}

func idsDosTreinos(treinos []treinoNaApi) []string {
	ids := make([]string, 0, len(treinos))
	for _, treino := range treinos {
		ids = append(ids, treino.ID)
	}
	return ids
}

// treinoNoInstante localiza a sessão pelo início, sem depender da ordem em que
// o servidor devolveu a série.
func treinoNoInstante(t *testing.T, treinos []treinoNaApi, instante time.Time) (treinoNaApi, bool) {
	t.Helper()

	for _, treino := range treinos {
		if instanteRFC3339(t, "inicio", treino.Inicio).Equal(instante) {
			return treino, true
		}
	}
	return treinoNaApi{}, false
}

func exigirMesmosIDs(t *testing.T, esperados, obtidos []string) {
	t.Helper()

	if len(esperados) != len(obtidos) {
		t.Fatalf("ids = %v, quer %v", obtidos, esperados)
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
			t.Fatalf("ids = %v, quer %v", obtidos, esperados)
		}
	}
}

func contarSessoesDeTreino(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM training_sessions`).Scan(&total); err != nil {
		t.Fatalf("contar as sessões de treino: %v", err)
	}
	return total
}

func contarPedidosDeCriacaoDeTreino(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM training_creation_requests`).Scan(&total); err != nil {
		t.Fatalf("contar os pedidos de criação de treino: %v", err)
	}
	return total
}

// TestTreinosContratoRotasProtegidas comprova o vermelho funcional: antes de
// 2.2 todas as rotas novas respondem 404; depois, cada leitura sem sessão
// responde 401 e as mutações sem sessão também, sempre no-store.
func TestTreinosContratoRotasProtegidas(t *testing.T) {
	a := novoAmbienteDeTreinos(t)
	servidor := a.servidor

	casos := []struct {
		nome    string
		metodo  string
		caminho string
	}{
		{"próximo treino", http.MethodGet, caminhoDoProximoTreino},
		{"lista do atleta", http.MethodGet, caminhoDosTreinosDoAtleta},
		{"detalhe do atleta", http.MethodGet, caminhoDoTreinoDoAtleta(uuidDoTreinoInexistente)},
		{"lista do admin", http.MethodGet, caminhoDaListaDoAdmin("fem_base")},
		{"detalhe do admin", http.MethodGet, caminhoDoTreinoDoAdmin(uuidDoTreinoInexistente)},
		{"criação do admin", http.MethodPost, caminhoDosTreinosDoAdmin},
		{"edição do admin", http.MethodPatch, caminhoDoTreinoDoAdmin(uuidDoTreinoInexistente)},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := requisitarTreino(t, servidor, caso.metodo, caso.caminho, nil, origemDaWeb, nil, nil)
			exigirErroDeTreino(t, resp, http.StatusUnauthorized, "unauthorized")
		})
	}
}

// TestTreinosContratoAutorizacaoDeLeitura cobre a matriz de papéis das rotas
// de leitura e o recorte por categoria do detalhe.
func TestTreinosContratoAutorizacaoDeLeitura(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "treinos.leitura.admin@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDoTreino(t, "treinos.leitura.admin.pendente@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDoTreino(t, "treinos.leitura.coach@siena.invalid", "coach", "active")
	atleta := a.criarAtletaDoTreino(t, "treinos.leitura.atleta@siena.invalid", "Atleta da Leitura", "fem_base", "active", posicaoPadraoDoAtleta)
	atletaPendente := a.criarAtletaDoTreino(t, "treinos.leitura.pendente@siena.invalid", "Atleta Pendente da Leitura", "fem_base", "pending_approval", posicaoPadraoDoAtleta)
	outraCategoria := a.criarAtletaDoTreino(t, "treinos.leitura.outra@siena.invalid", "Atleta de Outra Categoria", "masc_comp", "active", posicaoPadraoDoAtleta)

	inicio := quintaDoTreino(t, 2)
	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    inicio,
		Local:     "Quadra da Leitura",
	})
	treinoDeOutraCategoria := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "masc_comp",
		Inicio:    inicio,
		Local:     "Quadra de Outra Categoria",
	})

	cookieAdmin := a.abrirSessao(t, admin)
	cookieAdminPendente := a.abrirSessao(t, adminPendente)
	cookieCoach := a.abrirSessao(t, coach)
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAtletaPendente := a.abrirSessao(t, atletaPendente)
	cookieOutraCategoria := a.abrirSessao(t, outraCategoria)

	t.Run("lista do admin", func(t *testing.T) {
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
			t.Run(caso.nome, func(t *testing.T) {
				resp := buscar(t, a.servidor, caminhoDaListaDoAdmin("fem_base"), caso.cookie)
				exigirErroDeTreino(t, resp, caso.status, caso.codigo)
			})
		}

		treinos, _ := exigirListaDeTreinos(t, buscar(t, a.servidor, caminhoDaListaDoAdmin("fem_base"), cookieAdmin))
		if len(treinos) != 1 || treinos[0].ID != treino {
			t.Fatalf("lista do admin = %+v, quer só o treino %q", treinos, treino)
		}

		outraLista, _ := exigirListaDeTreinos(t, buscar(t, a.servidor, caminhoDaListaDoAdmin("masc_comp"), cookieAdmin))
		if len(outraLista) != 1 || outraLista[0].ID != treinoDeOutraCategoria {
			t.Fatalf("lista da outra categoria = %+v, quer só o treino %q", outraLista, treinoDeOutraCategoria)
		}

		resp := buscar(t, a.servidor, caminhoDosTreinosDoAdmin, cookieAdmin)
		exigirStatusAceito(t, resp, http.StatusBadRequest, http.StatusUnprocessableEntity)
		exigirSemCache(t, resp)
	})

	t.Run("próximo treino", func(t *testing.T) {
		casos := []struct {
			nome   string
			cookie *http.Cookie
			status int
			codigo string
		}{
			{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
			{"coach", cookieCoach, http.StatusForbidden, "forbidden"},
			{"atleta pendente", cookieAtletaPendente, http.StatusForbidden, "forbidden"},
			{"admin", cookieAdmin, http.StatusForbidden, "forbidden"},
		}
		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoProximoTreino, caso.cookie), caso.status, caso.codigo)
			})
		}

		resp := buscar(t, a.servidor, caminhoDoProximoTreino, cookieAtleta)
		exigirStatus(t, resp, http.StatusOK)
		exigirSemCache(t, resp)
	})

	t.Run("detalhe do atleta", func(t *testing.T) {
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), nil),
			http.StatusUnauthorized, "unauthorized")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookieCoach),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookieAdmin),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookieOutraCategoria),
			http.StatusNotFound, "not_found")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(uuidDoTreinoInexistente), cookieAtleta),
			http.StatusNotFound, "not_found")

		detalhe, _ := exigirDetalheDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treino), cookieAtleta))
		if detalhe.ID != treino {
			t.Errorf("id = %q, quer %q", detalhe.ID, treino)
		}
		exigirInstanteDoTreino(t, "inicio", detalhe.Inicio, inicio)
	})

	t.Run("detalhe do admin", func(t *testing.T) {
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAdmin(treino), nil),
			http.StatusUnauthorized, "unauthorized")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAdmin(treino), cookieAtleta),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAdmin(uuidDoTreinoInexistente), cookieAdmin),
			http.StatusNotFound, "not_found")

		detalhe, _ := exigirDetalheDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAdmin(treino), cookieAdmin))
		if detalhe.ID != treino {
			t.Errorf("id = %q, quer %q", detalhe.ID, treino)
		}
	})
}

// TestTreinosContratoAutorizacaoDeEscrita cobre origem, papel admin ativo,
// Idempotency-Key e a edição restrita ao ID selecionado.
func TestTreinosContratoAutorizacaoDeEscrita(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "treinos.escrita.admin@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDoTreino(t, "treinos.escrita.admin.pendente@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDoTreino(t, "treinos.escrita.coach@siena.invalid", "coach", "active")
	atleta := a.criarAtletaDoTreino(t, "treinos.escrita.atleta@siena.invalid", "Atleta da Escrita", "fem_base", "active", posicaoPadraoDoAtleta)

	cookieAdmin := a.abrirSessao(t, admin)
	cookieAdminPendente := a.abrirSessao(t, adminPendente)
	cookieCoach := a.abrirSessao(t, coach)
	cookieAtleta := a.abrirSessao(t, atleta)

	inicio := quintaDoTreino(t, 2)
	pedido := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     "Treino da Escrita",
		Data:       dataCivil(inicio),
		HoraInicio: horaCivil(inicio),
		Local:      "Quadra da Escrita",
	}

	t.Run("criação", func(t *testing.T) {
		casos := []struct {
			nome        string
			cookie      *http.Cookie
			origem      string
			idempotency string
			status      int
			codigo      string
		}{
			{"sem sessão", nil, origemDaWeb, "escrita-sem-sessao", http.StatusUnauthorized, "unauthorized"},
			{"atleta", cookieAtleta, origemDaWeb, "escrita-atleta", http.StatusForbidden, "forbidden"},
			{"coach", cookieCoach, origemDaWeb, "escrita-coach", http.StatusForbidden, "forbidden"},
			{"admin pendente", cookieAdminPendente, origemDaWeb, "escrita-admin-pendente", http.StatusForbidden, "forbidden"},
			{"admin sem origem", cookieAdmin, "", "escrita-sem-origem", http.StatusForbidden, "forbidden"},
			{"admin origem alheia", cookieAdmin, "http://malicioso.invalid", "escrita-origem-alheia", http.StatusForbidden, "forbidden"},
		}

		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDosTreinosDoAdmin, pedido, caso.origem, caso.cookie,
					map[string]string{"Idempotency-Key": caso.idempotency})
				exigirErroDeTreino(t, resp, caso.status, caso.codigo)
			})
		}

		if total := contarSessoesDeTreino(t, a.pool); total != 0 {
			t.Fatalf("as tentativas negadas gravaram %d treino(s)", total)
		}

		resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDosTreinosDoAdmin, pedido, origemDaWeb, cookieAdmin, nil)
		exigirRejeicaoDeTreino(t, resp)
		if total := contarSessoesDeTreino(t, a.pool); total != 0 {
			t.Fatalf("a criação sem Idempotency-Key gravou %d treino(s)", total)
		}

		resp = requisitarTreino(t, a.servidor, http.MethodPost, caminhoDosTreinosDoAdmin, pedido, origemDaWeb, cookieAdmin,
			map[string]string{"Idempotency-Key": "escrita-valida"})
		treinos, _ := exigirCriacaoDeTreinos(t, resp)
		if len(treinos) != 1 {
			t.Fatalf("criação devolveu %d treino(s), quer 1", len(treinos))
		}
		if total := contarSessoesDeTreino(t, a.pool); total != 1 {
			t.Fatalf("a criação válida gravou %d treino(s), quer 1", total)
		}
	})

	treinos, _ := exigirListaDeTreinos(t, buscar(t, a.servidor, caminhoDaListaDoAdmin("fem_base"), cookieAdmin))
	if len(treinos) != 1 {
		t.Fatalf("lista do admin devolveu %d treino(s), quer 1", len(treinos))
	}
	criado := treinos[0]
	revisao := criado.Revisao
	edicao := escritaDeTreino{
		Categoria:   "fem_base",
		Titulo:      criado.Titulo,
		Data:        dataCivil(inicio),
		HoraInicio:  horaCivil(inicio),
		Local:       "Quadra Editada",
		Observacoes: "Edição sintética",
		Revisao:     &revisao,
	}

	t.Run("edição", func(t *testing.T) {
		exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPatch,
			caminhoDoTreinoDoAdmin(criado.ID), edicao, origemDaWeb, nil, nil),
			http.StatusUnauthorized, "unauthorized")
		exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPatch,
			caminhoDoTreinoDoAdmin(criado.ID), edicao, origemDaWeb, cookieAtleta, nil),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPatch,
			caminhoDoTreinoDoAdmin(criado.ID), edicao, "", cookieAdmin, nil),
			http.StatusForbidden, "forbidden")
		exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPatch,
			caminhoDoTreinoDoAdmin(uuidDoTreinoInexistente), edicao, origemDaWeb, cookieAdmin, nil),
			http.StatusNotFound, "not_found")

		resp := requisitarTreino(t, a.servidor, http.MethodPatch,
			caminhoDoTreinoDoAdmin(criado.ID), edicao, origemDaWeb, cookieAdmin, nil)
		exigirStatusAceito(t, resp, http.StatusOK, http.StatusNoContent)
		exigirSemCache(t, resp)

		_, corpo := exigirDetalheDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAdmin(criado.ID), cookieAdmin))
		if !bytes.Contains(corpo, []byte("Quadra Editada")) {
			t.Errorf("a edição não persistiu o local: %s", corpo)
		}

		atual, _ := exigirDetalheDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAdmin(criado.ID), cookieAdmin))
		revisaoAtual := atual.Revisao
		conflito := escritaDeTreino{
			Categoria:  "fem_base",
			Titulo:     atual.Titulo,
			Data:       dataCivil(inicio),
			HoraInicio: horaCivil(inicio),
			Local:      "Quadra do Conflito",
			Revisao:    &revisao,
		}
		exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPatch,
			caminhoDoTreinoDoAdmin(criado.ID), conflito, origemDaWeb, cookieAdmin, nil),
			http.StatusConflict, "")

		_, corpo = exigirDetalheDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAdmin(criado.ID), cookieAdmin))
		if bytes.Contains(corpo, []byte("Quadra do Conflito")) {
			t.Errorf("o conflito de revisão alterou o treino: %s", corpo)
		}

		// A categoria selecionada acompanha a escrita no corpo: um ID de outra
		// categoria não pode ser editado sob a seleção atual.
		outraCategoria := escritaDeTreino{
			Categoria:  "masc_comp",
			Titulo:     atual.Titulo,
			Data:       dataCivil(inicio),
			HoraInicio: horaCivil(inicio),
			Local:      "Quadra de Outra Categoria",
			Revisao:    &revisaoAtual,
		}
		exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPatch,
			caminhoDoTreinoDoAdmin(criado.ID), outraCategoria, origemDaWeb, cookieAdmin, nil),
			http.StatusNotFound, "not_found")

		_, corpo = exigirDetalheDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAdmin(criado.ID), cookieAdmin))
		if bytes.Contains(corpo, []byte("Quadra de Outra Categoria")) {
			t.Errorf("a troca de categoria no PATCH alterou o treino: %s", corpo)
		}
	})
}
