package httpapi_test

// Testes do requisito "Cadastro do atleta em quatro etapas" (spec
// onboarding-atleta) e de D1: A03 (acesso), A04 (dados) e A05 (categoria) pela
// API real sobre o PostgreSQL descartável do teste, incluindo rascunho local e
// Google, etapa omitida, política de senha, catálogo, reenvio idempotente e
// colisão de identificador.
//
// O contrato mínimo usado aqui e esperado de 9.2 é:
//
//   - POST /api/cadastro/acesso recebe JSON
//     {"identifier","secondary_identifier","password"} e responde 200 com
//     {"stage":"dados"}; o identificador é normalizado (e-mail em minúsculas,
//     telefone em E.164 com o Brasil como padrão) e o rascunho fica na sessão
//     opaca, guardando somente o hash Argon2id da senha. Identificador já
//     registrado responde 409 com código "identifier_in_use" sem alterar a
//     conta existente; senha fora da política responde 422 com código
//     "invalid_password"; identificador/valor inválido responde 422.
//   - GET /api/cadastro/rascunho responde 200 com {"stage": ...} e os campos
//     permitidos do rascunho (identifier, secondary_identifier, email, name,
//     birth_date, primary_position, secondary_position, jersey_number), sem
//     senha nem hash. Sem rascunho, o estágio é "acesso"; depois de A03,
//     "dados"; depois de A04, "categoria".
//   - POST /api/cadastro/dados recebe
//     {"name","birth_date","primary_position","secondary_position",
//     "jersey_number"} com birth_date em YYYY-MM-DD e responde 200 com
//     {"stage":"categoria"}; etapa anterior ausente responde 409 com código
//     "incomplete_step" e valor inválido responde 422 com "invalid_data".
//   - GET /api/cadastro/categorias responde 200 com
//     {"categories":[{"id","name","gender","level","sort_order"}]} lido da
//     tabela categories.
//   - POST /api/cadastro/categoria recebe {"category_id"} e conclui a
//     transação que cria conta e perfil com status "pending_approval". A
//     primeira confirmação responde 201 e o reenvio do mesmo rascunho responde
//     200 com o mesmo atleta; categoria fora do catálogo responde 422 com
//     "invalid_category"; etapa omitida responde 409 com "incomplete_step".
//     A resposta é {"stage":"concluido","user_id","role","status","revision"}.
//   - As cinco rotas ficam em httpapi.NovoRoteadorComSessao (preservando a
//     assinatura atual), exigem Origin igual ao da web nas mutações e usam
//     Cache-Control: no-store em todas as respostas.
//   - A sessão só é promovida na conclusão de A05; antes disso
//     GET /api/auth/session responde 401 e nenhuma conta existe.
//
// A jornada de rascunho Google parte do retorno OIDC real validado pelo
// provedor simulado do par 6 (RS256 e JWKS local), sem credenciais reais. Todo
// dado é sintético e isolado no banco descartável do teste.

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	caminhoApiAcesso     = "/api/cadastro/acesso"
	caminhoApiRascunho   = "/api/cadastro/rascunho"
	caminhoApiDados      = "/api/cadastro/dados"
	caminhoApiCategorias = "/api/cadastro/categorias"
	caminhoApiCategoria  = "/api/cadastro/categoria"

	identificadorTelefone = "(51) 99812-4407"
	emailDoCadastro       = "atleta.cadastro@siena.invalid"
)

// pedidoDeAcesso é o corpo de A03. O segundo identificador é opcional.
type pedidoDeAcesso struct {
	Identificador        string `json:"identifier"`
	SegundoIdentificador string `json:"secondary_identifier,omitempty"`
	Senha                string `json:"password"`
}

// pedidoDeDados é o corpo de A04. Posição secundária e número da camisa são
// opcionais; os demais campos são obrigatórios.
type pedidoDeDados struct {
	Nome              string `json:"name"`
	Nascimento        string `json:"birth_date"`
	PosicaoPrincipal  string `json:"primary_position"`
	PosicaoSecundaria string `json:"secondary_position,omitempty"`
	NumeroDaCamisa    *int   `json:"jersey_number,omitempty"`
}

// pedidoDeCategoria é o corpo de A05.
type pedidoDeCategoria struct {
	CategoriaID string `json:"category_id"`
}

// etapaDoCadastro é o corpo de GET /api/cadastro/rascunho e o retorno das
// etapas A03/A04. Os campos opcionais omitidos chegam como zero.
type etapaDoCadastro struct {
	Etapa                string `json:"stage"`
	Identificador        string `json:"identifier"`
	SegundoIdentificador string `json:"secondary_identifier"`
	Email                string `json:"email"`
	Nome                 string `json:"name"`
	Nascimento           string `json:"birth_date"`
	PosicaoPrincipal     string `json:"primary_position"`
	PosicaoSecundaria    string `json:"secondary_position"`
	NumeroDaCamisa       *int   `json:"jersey_number"`
}

// confirmacaoDeCadastro é o retorno de A05, na primeira confirmação (201) e no
// reenvio (200).
type confirmacaoDeCadastro struct {
	Etapa     string `json:"stage"`
	UsuarioID string `json:"user_id"`
	Papel     string `json:"role"`
	Status    string `json:"status"`
	Revisao   int    `json:"revision"`
}

// categoriaDaApi é uma linha do catálogo persistido.
type categoriaDaApi struct {
	ID    string `json:"id"`
	Nome  string `json:"name"`
	Naipe string `json:"gender"`
	Nivel string `json:"level"`
	Ordem int    `json:"sort_order"`
}

type catalogoDaApi struct {
	Categorias []categoriaDaApi `json:"categories"`
}

// erroDaApi é o formato de erro já usado pela API.
type erroDaApi struct {
	Erro struct {
		Codigo   string `json:"code"`
		Mensagem string `json:"message"`
	} `json:"error"`
}

// ambienteDeCadastro reúne o roteador real com sessão, o banco descartável e,
// quando o cenário pede, o provedor OIDC simulado.
type ambienteDeCadastro struct {
	servidor http.Handler
	pool     *pgxpool.Pool
	provedor *provedorGoogleFalso
}

func novoAmbienteDeCadastro(t *testing.T, comGoogle bool) *ambienteDeCadastro {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	var (
		opcoes   []autenticacao.OpcaoDeSessao
		provedor *provedorGoogleFalso
	)
	if comGoogle {
		provedor = novoProvedorGoogle(t)
		opcoes = append(opcoes, autenticacao.ComGoogle(provedor.configuracao(origemDaWeb)))
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false, opcoes...)

	return &ambienteDeCadastro{
		servidor: httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes),
		pool:     pool,
		provedor: provedor,
	}
}

// postJSONComSessao envia uma mutação JSON com Origin e o cookie de sessão
// indicados, como o navegador faz pela origem do app.
func postJSONComSessao(t *testing.T, servidor http.Handler, caminho string, corpo any, origem string, cookie *http.Cookie) *http.Response {
	t.Helper()

	dados, err := json.Marshal(corpo)
	if err != nil {
		t.Fatalf("montar o corpo de %s: %v", caminho, err)
	}

	req := httptest.NewRequest(http.MethodPost, caminho, bytes.NewReader(dados))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, cookie)
}

// corpoDaResposta lê o corpo uma única vez. O chamador decodifica os bytes.
func corpoDaResposta(t *testing.T, resp *http.Response) []byte {
	t.Helper()
	defer resp.Body.Close()

	corpo, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler o corpo da resposta: %v", err)
	}
	return corpo
}

func decodificarCorpo[T any](t *testing.T, corpo []byte) T {
	t.Helper()

	var valor T
	if err := json.Unmarshal(corpo, &valor); err != nil {
		t.Fatalf("corpo não é JSON válido: %v (corpo: %s)", err, corpo)
	}
	return valor
}

// exigirEtapaDoCadastro confere 200, no-store e o estágio esperado, devolvendo
// o rascunho decodificado e o corpo bruto para as checagens de vazamento.
func exigirEtapaDoCadastro(t *testing.T, resp *http.Response, quer string) (etapaDoCadastro, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	etapa := decodificarCorpo[etapaDoCadastro](t, corpo)
	if etapa.Etapa != quer {
		t.Fatalf("stage = %q, quer %q (corpo: %s)", etapa.Etapa, quer, corpo)
	}
	return etapa, corpo
}

// exigirErroDoCadastro confere o status e o código distinguível do erro.
func exigirErroDoCadastro(t *testing.T, resp *http.Response, status int, codigo string) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if erro.Erro.Codigo != codigo {
		t.Fatalf("código do erro = %q, quer %q (corpo: %s)", erro.Erro.Codigo, codigo, corpo)
	}
	if strings.TrimSpace(erro.Erro.Mensagem) == "" {
		t.Errorf("erro %q veio sem mensagem: %s", codigo, corpo)
	}
}

// exigirConfirmacaoDoCadastro lê a confirmação de A05 e devolve a sessão
// renovada pela promoção.
func exigirConfirmacaoDoCadastro(t *testing.T, resp *http.Response, status int) (confirmacaoDeCadastro, []byte, *http.Cookie) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	confirmacao := decodificarCorpo[confirmacaoDeCadastro](t, corpo)
	if confirmacao.Etapa != "concluido" {
		t.Fatalf("stage da confirmação = %q, quer %q (corpo: %s)", confirmacao.Etapa, "concluido", corpo)
	}
	return confirmacao, corpo, cookieDaResposta(t, resp, nomeDoCookie)
}

// exigirSemVazamentoDeSenha garante que a resposta não repete a senha nem o
// hash guardado.
func exigirSemVazamentoDeSenha(t *testing.T, corpo []byte, senha, hash string) {
	t.Helper()

	if bytes.Contains(corpo, []byte(senha)) {
		t.Errorf("a resposta expôs a senha em claro: %s", corpo)
	}
	if hash != "" && bytes.Contains(corpo, []byte(hash)) {
		t.Errorf("a resposta expôs o hash armazenado: %s", corpo)
	}
	if bytes.Contains(corpo, []byte("password")) {
		t.Errorf("a resposta de cadastro expôs campo de senha: %s", corpo)
	}
}

func inteiro(valor int) *int {
	return &valor
}

func (a *ambienteDeCadastro) contarUsuarios(t *testing.T) int {
	t.Helper()

	var total int
	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM users`).Scan(&total); err != nil {
		t.Fatalf("contar as contas sintéticas: %v", err)
	}
	return total
}

func (a *ambienteDeCadastro) contarPerfis(t *testing.T) int {
	t.Helper()

	var total int
	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM athlete_profiles`).Scan(&total); err != nil {
		t.Fatalf("contar os perfis sintéticos: %v", err)
	}
	return total
}

// contaDoCadastro é a linha de users com os campos que o cadastro grava.
type contaDoCadastro struct {
	ID        string
	Email     *string
	Telefone  *string
	GoogleSub *string
	Hash      *string
	Papel     string
	Status    string
	Revisao   int
	Versao    int
}

func (a *ambienteDeCadastro) conta(t *testing.T, id string) contaDoCadastro {
	t.Helper()

	var conta contaDoCadastro
	err := a.pool.QueryRow(t.Context(), `
SELECT id::text, email, phone, google_sub, password_hash, role, status, revision, session_version
FROM users
WHERE id = $1::uuid`, id).Scan(
		&conta.ID,
		&conta.Email,
		&conta.Telefone,
		&conta.GoogleSub,
		&conta.Hash,
		&conta.Papel,
		&conta.Status,
		&conta.Revisao,
		&conta.Versao,
	)
	if err != nil {
		t.Fatalf("consultar a conta %q: %v", id, err)
	}
	return conta
}

// perfilDoCadastro é a ficha de athlete_profiles ligada à conta.
type perfilDoCadastro struct {
	Nome              string
	Nascimento        string
	PosicaoPrincipal  string
	PosicaoSecundaria *string
	NumeroDaCamisa    *int16
	CategoriaID       string
}

func (a *ambienteDeCadastro) perfil(t *testing.T, usuarioID string) perfilDoCadastro {
	t.Helper()

	var perfil perfilDoCadastro
	err := a.pool.QueryRow(t.Context(), `
SELECT name, to_char(birth_date, 'YYYY-MM-DD'), primary_position, secondary_position, jersey_number, category_id
FROM athlete_profiles
WHERE user_id = $1::uuid`, usuarioID).Scan(
		&perfil.Nome,
		&perfil.Nascimento,
		&perfil.PosicaoPrincipal,
		&perfil.PosicaoSecundaria,
		&perfil.NumeroDaCamisa,
		&perfil.CategoriaID,
	)
	if err != nil {
		t.Fatalf("consultar o perfil da conta %q: %v", usuarioID, err)
	}
	return perfil
}

// sessoesContem procura o texto nos dados serializados pelo SCS. Como o codec
// do SCS usa gob sem criptografia, a senha em claro apareceria no blob.
func (a *ambienteDeCadastro) sessoesContem(t *testing.T, texto string) bool {
	t.Helper()

	linhas, err := a.pool.Query(t.Context(), `SELECT data FROM sessions`)
	if err != nil {
		t.Fatalf("consultar as sessões: %v", err)
	}
	defer linhas.Close()

	for linhas.Next() {
		var dados []byte
		if err := linhas.Scan(&dados); err != nil {
			t.Fatalf("ler os dados da sessão: %v", err)
		}
		if bytes.Contains(dados, []byte(texto)) {
			return true
		}
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler as sessões: %v", err)
	}
	return false
}

// prepararCadastroLocalAteCategoria executa A03 e A04 e devolve a sessão que
// chegou a A05.
func (a *ambienteDeCadastro) prepararCadastroLocalAteCategoria(t *testing.T, email string) *http.Cookie {
	t.Helper()

	respAcesso := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador: email,
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirEtapaDoCadastro(t, respAcesso, "dados")

	sessao := cookieDaResposta(t, respAcesso, nomeDoCookie)
	if sessao == nil {
		t.Fatalf("A03 não emitiu o cookie %q", nomeDoCookie)
	}

	respDados := postJSONComSessao(t, a.servidor, caminhoApiDados, pedidoDeDados{
		Nome:             "Atleta Cadastro Sintético",
		Nascimento:       "1998-03-14",
		PosicaoPrincipal: "Levantador",
	}, origemDaWeb, sessao)
	exigirEtapaDoCadastro(t, respDados, "categoria")

	sessao = cookieDeContinuacao(t, respDados, sessao)
	if sessao == nil {
		t.Fatalf("A04 não manteve o cookie %q", nomeDoCookie)
	}
	return sessao
}

func (a *ambienteDeCadastro) iniciarFluxoGoogle(t *testing.T) (*url.URL, *http.Cookie) {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, caminhoGoogleInicio, nil)
	req.Header.Set("Origin", origemDaWeb)
	resp := requisicao(t, a.servidor, req, nil)
	exigirStatus(t, resp, http.StatusSeeOther)
	exigirSemCache(t, resp)

	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("o início do fluxo Google não emitiu o cookie %q", nomeDoCookie)
	}
	inicio, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatalf("Location do início do fluxo Google não é uma URL: %v", err)
	}
	return inicio, cookie
}

func (a *ambienteDeCadastro) retornarFluxoGoogle(t *testing.T, codigo, state string, cookie *http.Cookie) *http.Response {
	t.Helper()

	parametros := url.Values{}
	if codigo != "" {
		parametros.Set("code", codigo)
	}
	if state != "" {
		parametros.Set("state", state)
	}
	destino := caminhoGoogleRetorno
	if codificado := parametros.Encode(); codificado != "" {
		destino += "?" + codificado
	}
	return buscar(t, a.servidor, destino, cookie)
}

func TestCadastroLocalCompletoCriaUnicaPendencia(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	if total := a.contarUsuarios(t); total != 0 {
		t.Fatalf("o banco começa com %d contas, quer 0", total)
	}

	// A03 aceita o e-mail com maiúsculas/espaços e o telefone formatado; o
	// rascunho guarda a forma normalizada.
	respAcesso := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador:        "  Atleta.Cadastro@SIENA.invalid ",
		SegundoIdentificador: identificadorTelefone,
		Senha:                senhaDeTeste,
	}, origemDaWeb, nil)
	sessao := cookieDaResposta(t, respAcesso, nomeDoCookie)
	if sessao == nil {
		t.Fatalf("A03 não emitiu o cookie %q", nomeDoCookie)
	}
	etapa, corpoAcesso := exigirEtapaDoCadastro(t, respAcesso, "dados")
	if etapa.Identificador != emailDoCadastro {
		t.Errorf("identifier do rascunho = %q, quer %q", etapa.Identificador, emailDoCadastro)
	}
	if etapa.SegundoIdentificador != telefoneE164 {
		t.Errorf("secondary_identifier do rascunho = %q, quer %q", etapa.SegundoIdentificador, telefoneE164)
	}
	exigirSemVazamentoDeSenha(t, corpoAcesso, senhaDeTeste, "")

	// O rascunho é consultável pela mesma sessão, sem senha nem hash.
	respRascunho := buscar(t, a.servidor, caminhoApiRascunho, sessao)
	etapaRascunho, corpoRascunho := exigirEtapaDoCadastro(t, respRascunho, "dados")
	if etapaRascunho.Identificador != emailDoCadastro {
		t.Errorf("rascunho.identifier = %q, quer %q", etapaRascunho.Identificador, emailDoCadastro)
	}
	if etapaRascunho.SegundoIdentificador != telefoneE164 {
		t.Errorf("rascunho.secondary_identifier = %q, quer %q", etapaRascunho.SegundoIdentificador, telefoneE164)
	}
	exigirSemVazamentoDeSenha(t, corpoRascunho, senhaDeTeste, "")

	// Antes de A05 não há conta nem sessão autenticada.
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, sessao), http.StatusUnauthorized)
	if total := a.contarUsuarios(t); total != 0 {
		t.Errorf("A03 criou %d conta(s); a conta só nasce em A05", total)
	}
	if total := a.contarPerfis(t); total != 0 {
		t.Errorf("A03 criou %d perfil(is); o perfil só nasce em A05", total)
	}
	if a.sessoesContem(t, senhaDeTeste) {
		t.Error("a sessão guardou a senha em claro; o rascunho deve guardar só o hash")
	}

	// A04 grava nome, nascimento, posições e número da camisa.
	respDados := postJSONComSessao(t, a.servidor, caminhoApiDados, pedidoDeDados{
		Nome:              "Atleta Cadastro Sintético",
		Nascimento:        "1998-03-14",
		PosicaoPrincipal:  "Levantador",
		PosicaoSecundaria: "Central",
		NumeroDaCamisa:    inteiro(12),
	}, origemDaWeb, sessao)
	etapaDados, _ := exigirEtapaDoCadastro(t, respDados, "categoria")
	if etapaDados.Nome != "Atleta Cadastro Sintético" {
		t.Errorf("name do rascunho = %q, quer o nome de A04", etapaDados.Nome)
	}
	sessao = cookieDeContinuacao(t, respDados, sessao)

	// O catálogo vem do banco, com as quatro categorias do clube.
	respCategorias := buscar(t, a.servidor, caminhoApiCategorias, sessao)
	exigirStatus(t, respCategorias, http.StatusOK)
	exigirSemCache(t, respCategorias)
	catalogo := decodificarCorpo[catalogoDaApi](t, corpoDaResposta(t, respCategorias))
	ids := make([]string, 0, len(catalogo.Categorias))
	for _, categoria := range catalogo.Categorias {
		ids = append(ids, categoria.ID)
	}
	if !slices.Equal(ids, []string{"masc_comp", "masc_base", "fem_comp", "fem_base"}) {
		t.Fatalf("categorias = %v, quer as quatro do catálogo em sort_order", ids)
	}

	// A05 conclui a jornada e cria a pendência única.
	respConfirmacao := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{
		CategoriaID: "masc_comp",
	}, origemDaWeb, sessao)
	confirmacao, corpoConfirmacao, cookieRenovado := exigirConfirmacaoDoCadastro(t, respConfirmacao, http.StatusCreated)
	if confirmacao.UsuarioID == "" {
		t.Fatal("a confirmação veio sem user_id")
	}
	if confirmacao.Papel != "athlete" || confirmacao.Status != "pending_approval" {
		t.Errorf("confirmação = %+v, quer athlete/pending_approval", confirmacao)
	}
	if confirmacao.Revisao <= 0 {
		t.Errorf("revision = %d, quer maior que zero", confirmacao.Revisao)
	}
	exigirSemVazamentoDeSenha(t, corpoConfirmacao, senhaDeTeste, "")
	sessao = cookieDeContinuacao(t, respConfirmacao, sessao)
	if sessao == nil {
		t.Fatalf("A05 não manteve o cookie %q", nomeDoCookie)
	}
	if cookieRenovado == nil {
		t.Errorf("A05 não emitiu o cookie renovado %q", nomeDoCookie)
	}

	// A conta nasceu com a identidade normalizada, só o hash e o status
	// pendente; o perfil guarda os dados de A04 e a categoria escolhida.
	conta := a.conta(t, confirmacao.UsuarioID)
	if conta.Email == nil || *conta.Email != emailDoCadastro {
		t.Errorf("email da conta = %v, quer %q", conta.Email, emailDoCadastro)
	}
	if conta.Telefone == nil || *conta.Telefone != telefoneE164 {
		t.Errorf("phone da conta = %v, quer %q", conta.Telefone, telefoneE164)
	}
	if conta.Hash == nil || !strings.HasPrefix(*conta.Hash, "$argon2id$") {
		t.Fatalf("password_hash = %v, quer um PHC Argon2id", conta.Hash)
	}
	if strings.Contains(*conta.Hash, senhaDeTeste) {
		t.Error("o banco guardou a senha em claro")
	}
	if !autenticacao.ConferirSenha(senhaDeTeste, *conta.Hash) {
		t.Error("o hash gravado não confere com a senha de A03")
	}
	if conta.Papel != "athlete" || conta.Status != "pending_approval" {
		t.Errorf("conta = %+v, quer athlete/pending_approval", conta)
	}
	exigirSemVazamentoDeSenha(t, corpoConfirmacao, senhaDeTeste, *conta.Hash)

	perfil := a.perfil(t, confirmacao.UsuarioID)
	if perfil.Nome != "Atleta Cadastro Sintético" {
		t.Errorf("name do perfil = %q, quer o nome de A04", perfil.Nome)
	}
	if perfil.Nascimento != "1998-03-14" {
		t.Errorf("birth_date = %q, quer 1998-03-14", perfil.Nascimento)
	}
	if perfil.PosicaoPrincipal != "Levantador" {
		t.Errorf("primary_position = %q, quer Levantador", perfil.PosicaoPrincipal)
	}
	if perfil.PosicaoSecundaria == nil || *perfil.PosicaoSecundaria != "Central" {
		t.Errorf("secondary_position = %v, quer Central", perfil.PosicaoSecundaria)
	}
	if perfil.NumeroDaCamisa == nil || int(*perfil.NumeroDaCamisa) != 12 {
		t.Errorf("jersey_number = %v, quer 12", perfil.NumeroDaCamisa)
	}
	if perfil.CategoriaID != "masc_comp" {
		t.Errorf("category_id = %q, quer masc_comp", perfil.CategoriaID)
	}

	if total := a.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas = %d, quer 1", total)
	}
	if total := a.contarPerfis(t); total != 1 {
		t.Errorf("total de perfis = %d, quer 1", total)
	}
	if a.sessoesContem(t, senhaDeTeste) {
		t.Error("a sessão guardou a senha em claro depois da confirmação")
	}

	// A sessão só passa a autenticar depois de A05, já com o status pendente.
	estado := decodificarEstado(t, buscar(t, a.servidor, caminhoDaSessao, sessao))
	if estado.UsuarioID != confirmacao.UsuarioID {
		t.Errorf("user_id da sessão = %q, quer %q", estado.UsuarioID, confirmacao.UsuarioID)
	}
	if estado.Papel != "athlete" || estado.Status != "pending_approval" {
		t.Errorf("estado da sessão = %+v, quer athlete/pending_approval", estado)
	}
}

func TestCadastroAceitaTelefoneComoIdentificadorPrincipal(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	const (
		telefoneFormatado = "(51) 99812-4408"
		telefonePrincipal = "+5551998124408"
	)

	respAcesso := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador: telefoneFormatado,
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	sessao := cookieDaResposta(t, respAcesso, nomeDoCookie)
	if sessao == nil {
		t.Fatalf("A03 não emitiu o cookie %q", nomeDoCookie)
	}
	etapa, _ := exigirEtapaDoCadastro(t, respAcesso, "dados")
	if etapa.Identificador != telefonePrincipal {
		t.Errorf("identifier do rascunho = %q, quer %q", etapa.Identificador, telefonePrincipal)
	}

	respDados := postJSONComSessao(t, a.servidor, caminhoApiDados, pedidoDeDados{
		Nome:             "Atleta Telefone Sintético",
		Nascimento:       "2002-07-09",
		PosicaoPrincipal: "Central",
	}, origemDaWeb, sessao)
	exigirEtapaDoCadastro(t, respDados, "categoria")
	sessao = cookieDeContinuacao(t, respDados, sessao)

	respConfirmacao := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{
		CategoriaID: "masc_base",
	}, origemDaWeb, sessao)
	confirmacao, _, _ := exigirConfirmacaoDoCadastro(t, respConfirmacao, http.StatusCreated)

	conta := a.conta(t, confirmacao.UsuarioID)
	if conta.Email != nil {
		t.Errorf("email da conta = %v, quer NULL para um cadastro só com telefone", conta.Email)
	}
	if conta.Telefone == nil || *conta.Telefone != telefonePrincipal {
		t.Errorf("phone da conta = %v, quer %q", conta.Telefone, telefonePrincipal)
	}
	if conta.Hash == nil || !autenticacao.ConferirSenha(senhaDeTeste, *conta.Hash) {
		t.Error("a conta por telefone ficou sem o hash conferido da senha de A03")
	}

	// A conta criada em A03/A05 entra pela A02 com o telefone formatado.
	respLogin := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: telefoneFormatado,
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, respLogin, http.StatusOK)
	exigirSemCache(t, respLogin)
	estado := decodificarEstado(t, respLogin)
	if estado.UsuarioID != confirmacao.UsuarioID || estado.Status != "pending_approval" {
		t.Errorf("estado do login por telefone = %+v, quer a conta pendente", estado)
	}
}

func TestCadastroPoliticaDeSenhaNaApi(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	casos := []struct {
		nome  string
		senha string
	}{
		{"menos de nove caracteres", "Siena@20"},
		{"sem letra maiúscula", "siena@2026"},
		{"sem número", "Siena@abc"},
		{"sem símbolo", "Siena2026x"},
		{"vazia", ""},
	}

	for i, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
				Identificador: fmt.Sprintf("senha.%d@siena.invalid", i),
				Senha:         caso.senha,
			}, origemDaWeb, nil)
			exigirErroDoCadastro(t, resp, http.StatusUnprocessableEntity, "invalid_password")

			if total := a.contarUsuarios(t); total != 0 {
				t.Errorf("a senha inválida criou %d conta(s)", total)
			}
		})
	}

	// A fronteira de nove caracteres passa, mesmo sem passar pela tela.
	resp := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador: "senha.limite@siena.invalid",
		Senha:         "Siena@202",
	}, origemDaWeb, nil)
	exigirEtapaDoCadastro(t, resp, "dados")
	if total := a.contarUsuarios(t); total != 0 {
		t.Errorf("A03 criou %d conta(s); a conta só nasce em A05", total)
	}
}

func TestCadastroRejeitaEtapasOmitidas(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	dadosValidos := pedidoDeDados{
		Nome:             "Atleta Etapa Omitida",
		Nascimento:       "1999-05-20",
		PosicaoPrincipal: "Ponteiro",
	}

	// A04 sem A03 e A05 sem A03 são recusados sem criar conta.
	respDados := postJSONComSessao(t, a.servidor, caminhoApiDados, dadosValidos, origemDaWeb, nil)
	exigirErroDoCadastro(t, respDados, http.StatusConflict, "incomplete_step")

	respCategoria := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{CategoriaID: "masc_comp"}, origemDaWeb, nil)
	exigirErroDoCadastro(t, respCategoria, http.StatusConflict, "incomplete_step")

	if total := a.contarUsuarios(t); total != 0 {
		t.Fatalf("as etapas omitidas criaram %d conta(s)", total)
	}

	// Com A03 feito, A05 ainda não pode pular A04.
	respAcesso := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador: "atleta.etapa@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirEtapaDoCadastro(t, respAcesso, "dados")
	sessao := cookieDaResposta(t, respAcesso, nomeDoCookie)
	if sessao == nil {
		t.Fatalf("A03 não emitiu o cookie %q", nomeDoCookie)
	}

	respCategoria = postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{CategoriaID: "masc_comp"}, origemDaWeb, sessao)
	exigirErroDoCadastro(t, respCategoria, http.StatusConflict, "incomplete_step")

	// A categoria fora do catálogo é recusada como valor inválido.
	respDados = postJSONComSessao(t, a.servidor, caminhoApiDados, dadosValidos, origemDaWeb, sessao)
	exigirEtapaDoCadastro(t, respDados, "categoria")
	sessao = cookieDeContinuacao(t, respDados, sessao)

	respCategoria = postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{CategoriaID: "juvenil"}, origemDaWeb, sessao)
	exigirErroDoCadastro(t, respCategoria, http.StatusUnprocessableEntity, "invalid_category")

	if total := a.contarUsuarios(t); total != 0 {
		t.Fatalf("a categoria inválida criou %d conta(s)", total)
	}

	// O rascunho continua no estágio de A05 e aceita a categoria válida.
	respRascunho := buscar(t, a.servidor, caminhoApiRascunho, sessao)
	exigirEtapaDoCadastro(t, respRascunho, "categoria")

	respCategoria = postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{CategoriaID: "fem_base"}, origemDaWeb, sessao)
	exigirConfirmacaoDoCadastro(t, respCategoria, http.StatusCreated)

	if total := a.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas = %d, quer 1", total)
	}
}

func TestCadastroLeCatalogoPersistido(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	// A resposta vem da tabela categories: os valores são comparados com a
	// leitura direta do banco, na ordem de sort_order.
	linhas, err := a.pool.Query(t.Context(), `
SELECT id, name, gender, level, sort_order
FROM categories
ORDER BY sort_order`)
	if err != nil {
		t.Fatalf("consultar o catálogo do banco: %v", err)
	}
	var esperado []categoriaDaApi
	for linhas.Next() {
		var categoria categoriaDaApi
		if err := linhas.Scan(&categoria.ID, &categoria.Nome, &categoria.Naipe, &categoria.Nivel, &categoria.Ordem); err != nil {
			linhas.Close()
			t.Fatalf("ler a categoria do banco: %v", err)
		}
		esperado = append(esperado, categoria)
	}
	linhas.Close()
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler o catálogo do banco: %v", err)
	}

	resp := buscar(t, a.servidor, caminhoApiCategorias, nil)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	catalogo := decodificarCorpo[catalogoDaApi](t, corpoDaResposta(t, resp))

	if !slices.Equal(catalogo.Categorias, esperado) {
		t.Fatalf("categorias da API = %+v; quer as do banco = %+v", catalogo.Categorias, esperado)
	}
	if len(catalogo.Categorias) != 4 {
		t.Errorf("total de categorias = %d, quer 4", len(catalogo.Categorias))
	}
}

func TestCadastroDadosRejeitaValoresInvalidos(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	respAcesso := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
		Identificador: "atleta.dados.invalidos@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirEtapaDoCadastro(t, respAcesso, "dados")
	sessao := cookieDaResposta(t, respAcesso, nomeDoCookie)
	if sessao == nil {
		t.Fatalf("A03 não emitiu o cookie %q", nomeDoCookie)
	}

	casos := []struct {
		nome  string
		dados pedidoDeDados
	}{
		{
			nome: "nome vazio",
			dados: pedidoDeDados{
				Nascimento:       "1998-03-14",
				PosicaoPrincipal: "Levantador",
			},
		},
		{
			nome: "data fora do formato ISO",
			dados: pedidoDeDados{
				Nome:             "Atleta Data Inválida",
				Nascimento:       "14/03/1998",
				PosicaoPrincipal: "Levantador",
			},
		},
		{
			nome: "posição principal vazia",
			dados: pedidoDeDados{
				Nome:       "Atleta Posição Inválida",
				Nascimento: "1998-03-14",
			},
		},
		{
			nome: "número da camisa fora da faixa",
			dados: pedidoDeDados{
				Nome:             "Atleta Camisa Inválida",
				Nascimento:       "1998-03-14",
				PosicaoPrincipal: "Levantador",
				NumeroDaCamisa:   inteiro(100),
			},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := postJSONComSessao(t, a.servidor, caminhoApiDados, caso.dados, origemDaWeb, sessao)
			exigirErroDoCadastro(t, resp, http.StatusUnprocessableEntity, "invalid_data")

			if total := a.contarUsuarios(t); total != 0 {
				t.Errorf("o dado inválido criou %d conta(s)", total)
			}
		})
	}

	// O mesmo rascunho continua em A04 e aceita os dados válidos.
	respRascunho := buscar(t, a.servidor, caminhoApiRascunho, sessao)
	exigirEtapaDoCadastro(t, respRascunho, "dados")

	respDados := postJSONComSessao(t, a.servidor, caminhoApiDados, pedidoDeDados{
		Nome:             "Atleta Dados Válidos",
		Nascimento:       "1998-03-14",
		PosicaoPrincipal: "Líbero",
	}, origemDaWeb, sessao)
	exigirEtapaDoCadastro(t, respDados, "categoria")
}

func TestCadastroGoogleCriaPendenciaSemSenha(t *testing.T) {
	a := novoAmbienteDeCadastro(t, true)

	const (
		subNovo   = "google-sub-cadastro-sintetico"
		emailNovo = "atleta.google.cadastro@siena.invalid"
		nomeNovo  = "Atleta Google Cadastro"
	)

	inicio, fluxo := a.iniciarFluxoGoogle(t)
	codigo := a.provedor.emitirCodigo(t, inicio, identidadeGoogle{
		Sub:             subNovo,
		Email:           emailNovo,
		Nome:            nomeNovo,
		EmailVerificado: true,
	})

	respRetorno := a.retornarFluxoGoogle(t, codigo, inicio.Query().Get("state"), fluxo)
	exigirDestino(t, respRetorno, caminhoCadastroDados)
	exigirSemCache(t, respRetorno)
	sessao := cookieDeContinuacao(t, respRetorno, fluxo)
	if sessao == nil {
		t.Fatalf("o retorno Google não manteve o cookie %q", nomeDoCookie)
	}

	// O rascunho Google não tem senha nem cria conta antes de A05.
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, sessao), http.StatusUnauthorized)
	respRascunho := buscar(t, a.servidor, caminhoApiRascunho, sessao)
	etapa, corpoRascunho := exigirEtapaDoCadastro(t, respRascunho, "dados")
	if etapa.Email != emailNovo {
		t.Errorf("email do rascunho Google = %q, quer %q", etapa.Email, emailNovo)
	}
	if etapa.Nome != nomeNovo {
		t.Errorf("name do rascunho Google = %q, quer %q", etapa.Nome, nomeNovo)
	}
	if bytes.Contains(corpoRascunho, []byte("password")) {
		t.Errorf("o rascunho Google expôs campo de senha: %s", corpoRascunho)
	}
	if total := a.contarUsuarios(t); total != 0 {
		t.Fatalf("o rascunho Google criou %d conta(s)", total)
	}

	// A04 não pede senha; A05 conclui com a conta sem hash local.
	respDados := postJSONComSessao(t, a.servidor, caminhoApiDados, pedidoDeDados{
		Nome:             nomeNovo,
		Nascimento:       "2001-09-02",
		PosicaoPrincipal: "Oposto",
	}, origemDaWeb, sessao)
	exigirEtapaDoCadastro(t, respDados, "categoria")
	sessao = cookieDeContinuacao(t, respDados, sessao)

	respConfirmacao := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{
		CategoriaID: "fem_base",
	}, origemDaWeb, sessao)
	confirmacao, _, _ := exigirConfirmacaoDoCadastro(t, respConfirmacao, http.StatusCreated)
	sessao = cookieDeContinuacao(t, respConfirmacao, sessao)
	exigirCookiePersistente(t, sessao)

	conta := a.conta(t, confirmacao.UsuarioID)
	if conta.GoogleSub == nil || *conta.GoogleSub != subNovo {
		t.Errorf("google_sub da conta = %v, quer %q", conta.GoogleSub, subNovo)
	}
	if conta.Email == nil || *conta.Email != emailNovo {
		t.Errorf("email da conta = %v, quer %q", conta.Email, emailNovo)
	}
	if conta.Hash != nil {
		t.Errorf("password_hash da conta Google = %v, quer NULL", conta.Hash)
	}
	if conta.Papel != "athlete" || conta.Status != "pending_approval" {
		t.Errorf("conta Google = %+v, quer athlete/pending_approval", conta)
	}

	perfil := a.perfil(t, confirmacao.UsuarioID)
	if perfil.Nome != nomeNovo || perfil.CategoriaID != "fem_base" {
		t.Errorf("perfil Google = %+v, quer nome e categoria de A04/A05", perfil)
	}

	estado := decodificarEstado(t, buscar(t, a.servidor, caminhoDaSessao, sessao))
	if estado.UsuarioID != confirmacao.UsuarioID || estado.Status != "pending_approval" {
		t.Errorf("estado da sessão Google = %+v, quer a conta pendente", estado)
	}

	if total := a.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas = %d, quer 1", total)
	}
	if total := a.contarPerfis(t); total != 1 {
		t.Errorf("total de perfis = %d, quer 1", total)
	}
}

func TestCadastroReenvioDevolveOMesmoAtleta(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)
	sessao := a.prepararCadastroLocalAteCategoria(t, "atleta.reenvio@siena.invalid")

	// Duas confirmações simultâneas do mesmo rascunho: uma cria (201), a outra
	// devolve o resultado já registrado (200), sem duplicar conta nem perfil.
	type resultado struct {
		status int
		corpo  []byte
		cookie *http.Cookie
		erro   error
	}

	pedido, err := json.Marshal(pedidoDeCategoria{CategoriaID: "masc_base"})
	if err != nil {
		t.Fatalf("montar o corpo do reenvio: %v", err)
	}

	resultados := make([]resultado, 2)
	partida := make(chan struct{})
	var espera sync.WaitGroup
	for i := range resultados {
		espera.Add(1)
		go func(i int) {
			defer espera.Done()
			<-partida

			req := httptest.NewRequest(http.MethodPost, caminhoApiCategoria, bytes.NewReader(pedido))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", origemDaWeb)
			req.AddCookie(sessao)

			rec := httptest.NewRecorder()
			a.servidor.ServeHTTP(rec, req)
			resp := rec.Result()
			corpo, erroLeitura := io.ReadAll(resp.Body)
			resp.Body.Close()

			var renovado *http.Cookie
			for _, cookie := range resp.Cookies() {
				if cookie.Name == nomeDoCookie {
					renovado = cookie
					break
				}
			}
			resultados[i] = resultado{status: resp.StatusCode, corpo: corpo, cookie: renovado, erro: erroLeitura}
		}(i)
	}
	close(partida)
	espera.Wait()

	status := []int{resultados[0].status, resultados[1].status}
	criou := (status[0] == http.StatusCreated && status[1] == http.StatusOK) ||
		(status[0] == http.StatusOK && status[1] == http.StatusCreated)
	if !criou {
		t.Fatalf("status do reenvio concorrente = %v, quer {201, 200} (corpos: %s | %s)",
			status, resultados[0].corpo, resultados[1].corpo)
	}

	var confirmacoes []confirmacaoDeCadastro
	var sessaoRenovada *http.Cookie
	for i, resultado := range resultados {
		if resultado.erro != nil {
			t.Fatalf("ler a resposta %d do reenvio: %v", i, resultado.erro)
		}
		confirmacao := decodificarCorpo[confirmacaoDeCadastro](t, resultado.corpo)
		if confirmacao.UsuarioID == "" {
			t.Fatalf("resposta %d do reenvio veio sem user_id: %s", i, resultado.corpo)
		}
		confirmacoes = append(confirmacoes, confirmacao)
		if resultado.status == http.StatusCreated {
			sessaoRenovada = resultado.cookie
		}
	}
	if confirmacoes[0].UsuarioID != confirmacoes[1].UsuarioID {
		t.Fatalf("o reenvio devolveu atletas diferentes: %q != %q", confirmacoes[0].UsuarioID, confirmacoes[1].UsuarioID)
	}

	if total := a.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas depois do reenvio = %d, quer 1", total)
	}
	if total := a.contarPerfis(t); total != 1 {
		t.Errorf("total de perfis depois do reenvio = %d, quer 1", total)
	}

	if sessaoRenovada == nil {
		t.Fatalf("a confirmação que criou a conta não emitiu o cookie %q", nomeDoCookie)
	}

	// Uma terceira submissão, agora com a sessão renovada, também devolve 200
	// e o mesmo atleta.
	resp := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{CategoriaID: "masc_base"}, origemDaWeb, sessaoRenovada)
	repetida, _, _ := exigirConfirmacaoDoCadastro(t, resp, http.StatusOK)
	if repetida.UsuarioID != confirmacoes[0].UsuarioID {
		t.Errorf("user_id da terceira submissão = %q, quer %q", repetida.UsuarioID, confirmacoes[0].UsuarioID)
	}
}

func TestCadastroColisaoPreservaContaExistente(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta existente: %v", err)
	}

	contaEmail := criarContaDeLogin(t, a.pool, "colisao.cadastro@siena.invalid", "", "athlete", "active", hash)
	contaTelefone := criarContaDeLogin(t, a.pool, "", telefoneE164, "athlete", "active", hash)
	for _, id := range []string{contaEmail.ID, contaTelefone.ID} {
		if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET revision = 7, session_version = 9
WHERE id = $1::uuid`, id); err != nil {
			t.Fatalf("preparar a conta existente %q: %v", id, err)
		}
	}

	casos := []struct {
		nome          string
		identificador string
		conta         contaSintetica
	}{
		{"e-mail já registrado em outra caixa", "Colisao.Cadastro@SIENA.invalid", contaEmail},
		{"telefone já registrado em outro formato", "(51) 99812-4407", contaTelefone},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
				Identificador: caso.identificador,
				Senha:         senhaDeTeste,
			}, origemDaWeb, nil)
			exigirErroDoCadastro(t, resp, http.StatusConflict, "identifier_in_use")

			// Nenhum rascunho foi aberto e a conta existente não mudou.
			sessao := cookieDaResposta(t, resp, nomeDoCookie)
			respRascunho := buscar(t, a.servidor, caminhoApiRascunho, sessao)
			exigirEtapaDoCadastro(t, respRascunho, "acesso")
			exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, sessao), http.StatusUnauthorized)

			conta := a.conta(t, caso.conta.ID)
			if conta.Hash == nil || *conta.Hash != hash {
				t.Errorf("o cadastro reescreveu o hash da conta existente: %v", conta.Hash)
			}
			if conta.Status != "active" || conta.Papel != "athlete" {
				t.Errorf("o cadastro mudou o estado da conta existente: %+v", conta)
			}
			if conta.Revisao != 7 || conta.Versao != 9 {
				t.Errorf("revision/session_version = %d/%d, quer 7/9", conta.Revisao, conta.Versao)
			}
		})
	}

	if total := a.contarUsuarios(t); total != 2 {
		t.Errorf("total de contas = %d, quer as 2 existentes", total)
	}
	if total := a.contarPerfis(t); total != 0 {
		t.Errorf("a colisão criou %d perfil(is)", total)
	}
}

func TestCadastroExigeOrigemECachePrivado(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	// Consultas seguras não exigem Origin e continuam privadas.
	respRascunhoInicial := buscar(t, a.servidor, caminhoApiRascunho, nil)
	exigirStatus(t, respRascunhoInicial, http.StatusOK)
	exigirSemCache(t, respRascunhoInicial)

	respCatalogo := buscar(t, a.servidor, caminhoApiCategorias, nil)
	exigirStatus(t, respCatalogo, http.StatusOK)
	exigirSemCache(t, respCatalogo)

	// Mutação sem Origin ou com origem estranha é recusada antes do handler.
	for _, origem := range []string{"", "http://malicioso.invalid", "http://localhost:3001"} {
		resp := postJSONComSessao(t, a.servidor, caminhoApiAcesso, pedidoDeAcesso{
			Identificador: "atleta.origem@siena.invalid",
			Senha:         senhaDeTeste,
		}, origem, nil)
		exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
		if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
			t.Errorf("A03 com Origin %q emitiu o cookie %q", origem, nomeDoCookie)
		}
	}

	respRascunho := buscar(t, a.servidor, caminhoApiRascunho, nil)
	exigirEtapaDoCadastro(t, respRascunho, "acesso")

	// Um rascunho válido não avança com Origin ausente ou estranho.
	sessao := a.prepararCadastroLocalAteCategoria(t, "atleta.origem.sessao@siena.invalid")

	for _, origem := range []string{"", "http://malicioso.invalid"} {
		resp := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{CategoriaID: "masc_comp"}, origem, sessao)
		exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
	}

	respRascunho = buscar(t, a.servidor, caminhoApiRascunho, sessao)
	exigirEtapaDoCadastro(t, respRascunho, "categoria")

	if total := a.contarUsuarios(t); total != 0 {
		t.Fatalf("as mutações com origem recusada criaram %d conta(s)", total)
	}

	// Pela origem do app, a mesma confirmação conclui.
	resp := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{CategoriaID: "masc_comp"}, origemDaWeb, sessao)
	exigirConfirmacaoDoCadastro(t, resp, http.StatusCreated)
}

// hashDoSessaoSintetica reproduz o hash usado pelo SCS no recibo. O valor do
// cookie nunca é exibido: o teste só compara o hash guardado no banco.
func hashDoSessaoSintetica(cookie *http.Cookie) string {
	resumo := sha256.Sum256([]byte(cookie.Value))
	return base64.RawURLEncoding.EncodeToString(resumo[:])
}

// TestCadastroLogoutInvalidaReciboEPreservaOutrasSessoes cobre o achado de API
// 2 da revisão de autenticacao-e-onboarding. A confirmação concorrente já
// coberta mantém {201,200}, uma conta, um perfil e uma única sessão promovida.
// Depois do logout normal dessa sessão, o recibo temporário do rascunho perde
// validade ou é removido e as outras sessões da mesma conta continuam válidas.
//
// O vínculo do recibo à conta e à versão original é conferido pelo estado
// persistido e pelo serviço de domínio, sem reapresentar o cookie anterior em
// HTTP. Todos os dados são sintéticos e isolados no banco descartável.
func TestCadastroLogoutInvalidaReciboEPreservaOutrasSessoes(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)

	const email = "atleta.recibo.logout@siena.invalid"
	sessaoDoRascunho := a.prepararCadastroLocalAteCategoria(t, email)
	hashDoRascunho := hashDoSessaoSintetica(sessaoDoRascunho)

	type resultadoDaConfirmacao struct {
		status int
		corpo  []byte
		cookie *http.Cookie
		erro   error
	}

	pedido, err := json.Marshal(pedidoDeCategoria{CategoriaID: "masc_comp"})
	if err != nil {
		t.Fatalf("montar o corpo da confirmação: %v", err)
	}

	resultados := make([]resultadoDaConfirmacao, 2)
	partida := make(chan struct{})
	var espera sync.WaitGroup
	for i := range resultados {
		espera.Add(1)
		go func(i int) {
			defer espera.Done()
			<-partida

			req := httptest.NewRequest(http.MethodPost, caminhoApiCategoria, bytes.NewReader(pedido))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", origemDaWeb)
			req.AddCookie(sessaoDoRascunho)

			rec := httptest.NewRecorder()
			a.servidor.ServeHTTP(rec, req)
			resp := rec.Result()
			corpo, erroLeitura := io.ReadAll(resp.Body)
			resp.Body.Close()

			var renovado *http.Cookie
			for _, cookie := range resp.Cookies() {
				if cookie.Name == nomeDoCookie {
					renovado = cookie
					break
				}
			}
			resultados[i] = resultadoDaConfirmacao{status: resp.StatusCode, corpo: corpo, cookie: renovado, erro: erroLeitura}
		}(i)
	}
	close(partida)
	espera.Wait()

	status := []int{resultados[0].status, resultados[1].status}
	criou := (status[0] == http.StatusCreated && status[1] == http.StatusOK) ||
		(status[0] == http.StatusOK && status[1] == http.StatusCreated)
	if !criou {
		t.Fatalf("status da confirmação concorrente = %v, quer {201, 200} (corpos: %s | %s)",
			status, resultados[0].corpo, resultados[1].corpo)
	}

	var confirmacao confirmacaoDeCadastro
	var sessaoPromovida *http.Cookie
	for i, resultado := range resultados {
		if resultado.erro != nil {
			t.Fatalf("ler a resposta %d da confirmação: %v", i, resultado.erro)
		}
		atual := decodificarCorpo[confirmacaoDeCadastro](t, resultado.corpo)
		if atual.UsuarioID == "" {
			t.Fatalf("resposta %d da confirmação veio sem user_id: %s", i, resultado.corpo)
		}
		if confirmacao.UsuarioID == "" {
			confirmacao = atual
		} else if atual.UsuarioID != confirmacao.UsuarioID {
			t.Fatalf("a confirmação concorrente devolveu atletas diferentes: %q != %q",
				atual.UsuarioID, confirmacao.UsuarioID)
		}
		if resultado.status == http.StatusCreated {
			sessaoPromovida = resultado.cookie
		}
	}
	if sessaoPromovida == nil {
		t.Fatalf("a confirmação que criou a conta não emitiu o cookie %q", nomeDoCookie)
	}

	// A concorrência terminou com uma conta, um perfil e só a sessão promovida.
	if total := a.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas depois da confirmação = %d, quer 1", total)
	}
	if total := a.contarPerfis(t); total != 1 {
		t.Errorf("total de perfis depois da confirmação = %d, quer 1", total)
	}
	var sessoesDaConta int
	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM sessions`).Scan(&sessoesDaConta); err != nil {
		t.Fatalf("contar as sessões promovidas: %v", err)
	}
	if sessoesDaConta != 1 {
		t.Errorf("total de sessões depois da confirmação = %d, quer 1", sessoesDaConta)
	}

	// O recibo existe, aponta para a conta criada e para a versão original
	// dela. A consulta persistida é a fonte do vínculo; nenhum cookie é
	// reapresentado.
	var (
		reciboUsuario string
		reciboVersao  int
		reciboValido  bool
	)
	err = a.pool.QueryRow(t.Context(), `
SELECT r.user_id::text, u.session_version, r.expires_at > now()
FROM cadastro_receipts r
JOIN users u ON u.id = r.user_id
WHERE r.token_hash = $1`, hashDoRascunho).Scan(&reciboUsuario, &reciboVersao, &reciboValido)
	if err != nil {
		t.Fatalf("consultar o recibo sintético da confirmação: %v", err)
	}
	if !reciboValido {
		t.Error("o recibo nasceu vencido antes do logout")
	}
	if reciboUsuario != confirmacao.UsuarioID {
		t.Errorf("user_id do recibo = %q, quer %q", reciboUsuario, confirmacao.UsuarioID)
	}
	contaOriginal := a.conta(t, confirmacao.UsuarioID)
	if reciboVersao != contaOriginal.Versao {
		t.Errorf("versão do recibo = %d, quer a versão original da conta %d", reciboVersao, contaOriginal.Versao)
	}

	servicoDeCadastro := cadastro.NovoServico(a.pool)
	recuperada, encontrado, err := servicoDeCadastro.Recibo(t.Context(), hashDoRascunho)
	if err != nil {
		t.Fatalf("ler o recibo pelo serviço antes do logout: %v", err)
	}
	if !encontrado {
		t.Fatal("o serviço não reconheceu o recibo válido antes do logout")
	}
	if recuperada.UsuarioID != confirmacao.UsuarioID || recuperada.VersaoDaSessao != contaOriginal.Versao {
		t.Errorf("recibo do serviço = %+v, quer a conta %q na versão %d",
			recuperada, confirmacao.UsuarioID, contaOriginal.Versao)
	}

	// Uma segunda sessão da mesma conta, pela rota real de login, serve de
	// testemunha de que o logout não revoga as demais sessões.
	respLogin := postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: email,
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, respLogin, http.StatusOK)
	exigirSemCache(t, respLogin)
	outraSessao := cookieDaResposta(t, respLogin, nomeDoCookie)
	if outraSessao == nil {
		t.Fatalf("o login não emitiu o cookie %q", nomeDoCookie)
	}

	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, sessaoPromovida), http.StatusOK)
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, outraSessao), http.StatusOK)

	// Sair de um login independente preserva o recibo da promoção de A05.
	exigirStatus(t, enviar(t, a.servidor, caminhoDoLogout, nil, origemDaWeb, outraSessao), http.StatusNoContent)
	if _, encontrado, err := servicoDeCadastro.Recibo(t.Context(), hashDoRascunho); err != nil || !encontrado {
		t.Fatalf("recibo da promoção após logout de outra sessão: encontrado=%t, erro=%v", encontrado, err)
	}
	respLogin = postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{Identificador: email, Senha: senhaDeTeste}, origemDaWeb, nil)
	exigirStatus(t, respLogin, http.StatusOK)
	outraSessao = cookieDaResposta(t, respLogin, nomeDoCookie)

	// O logout normal da sessão promovida encerra só ela.
	respLogout := enviar(t, a.servidor, caminhoDoLogout, nil, origemDaWeb, sessaoPromovida)
	exigirStatus(t, respLogout, http.StatusNoContent)
	exigirSemCache(t, respLogout)

	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, sessaoPromovida), http.StatusUnauthorized)
	respOutra := buscar(t, a.servidor, caminhoDaSessao, outraSessao)
	exigirStatus(t, respOutra, http.StatusOK)
	estadoOutra := decodificarEstado(t, respOutra)
	if estadoOutra.UsuarioID != confirmacao.UsuarioID {
		t.Errorf("user_id da outra sessão = %q, quer %q", estadoOutra.UsuarioID, confirmacao.UsuarioID)
	}

	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM sessions`).Scan(&sessoesDaConta); err != nil {
		t.Fatalf("contar as sessões depois do logout: %v", err)
	}
	if sessoesDaConta != 1 {
		t.Errorf("total de sessões depois do logout = %d, quer a outra sessão preservada", sessoesDaConta)
	}
	if contaDepois := a.conta(t, confirmacao.UsuarioID); contaDepois.Versao != contaOriginal.Versao {
		t.Errorf("logout avançou a versão da conta de %d para %d; as outras sessões devem seguir válidas",
			contaOriginal.Versao, contaDepois.Versao)
	}

	// Pós-condição do achado: o recibo temporário não pode continuar válido
	// depois do logout. Removido ou vencido, os dois estados satisfazem.
	var recibosValidos int
	err = a.pool.QueryRow(t.Context(), `
SELECT count(*)
FROM cadastro_receipts
WHERE token_hash = $1 AND expires_at > now()`, hashDoRascunho).Scan(&recibosValidos)
	if err != nil {
		t.Fatalf("consultar o recibo depois do logout: %v", err)
	}
	if recibosValidos != 0 {
		t.Errorf("o recibo temporário continua válido depois do logout")
	}

	recuperada, encontrado, err = servicoDeCadastro.Recibo(t.Context(), hashDoRascunho)
	if err != nil {
		t.Fatalf("ler o recibo pelo serviço depois do logout: %v", err)
	}
	if encontrado {
		t.Errorf("o serviço ainda reconhece o recibo depois do logout: %+v", recuperada)
	}

	if total := a.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas depois do logout = %d, quer 1", total)
	}
	if total := a.contarPerfis(t); total != 1 {
		t.Errorf("total de perfis depois do logout = %d, quer 1", total)
	}
}

// TestCadastroReenvioConcluidoComVersaoObsoletaRespondeUnauthorized cobre o
// contrato HTTP do achado de API 3: quando a conta ou a versão confirmados já
// não existem, a releitura autenticada do reenvio traduz a ausência em 401, e
// não em 500. A sessão obsoleta é revogada pela mesma versão de sessão, sem
// reapresentar cookie anterior nem expor token.
func TestCadastroReenvioConcluidoComVersaoObsoletaRespondeUnauthorized(t *testing.T) {
	a := novoAmbienteDeCadastro(t, false)
	sessao := a.prepararCadastroLocalAteCategoria(t, "atleta.reenvio.obsoleto@siena.invalid")

	resp := postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{
		CategoriaID: "fem_comp",
	}, origemDaWeb, sessao)
	confirmacao, _, _ := exigirConfirmacaoDoCadastro(t, resp, http.StatusCreated)
	sessao = cookieDeContinuacao(t, resp, sessao)

	// Com a versão confirmada, o reenvio concluído responde 200.
	resp = postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{
		CategoriaID: "fem_comp",
	}, origemDaWeb, sessao)
	repetida, _, _ := exigirConfirmacaoDoCadastro(t, resp, http.StatusOK)
	if repetida.UsuarioID != confirmacao.UsuarioID {
		t.Errorf("user_id do reenvio = %q, quer %q", repetida.UsuarioID, confirmacao.UsuarioID)
	}

	// Uma revogação da versão de sessão também torna a releitura autenticada
	// impossível; o handler responde 401, como para sessão ausente.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1
WHERE id = $1::uuid`, confirmacao.UsuarioID); err != nil {
		t.Fatalf("revogar a versão sintética da sessão: %v", err)
	}

	resp = postJSONComSessao(t, a.servidor, caminhoApiCategoria, pedidoDeCategoria{
		CategoriaID: "fem_comp",
	}, origemDaWeb, sessao)
	exigirErroDoCadastro(t, resp, http.StatusUnauthorized, "unauthorized")

	if total := a.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas depois da releitura recusada = %d, quer 1", total)
	}
}
