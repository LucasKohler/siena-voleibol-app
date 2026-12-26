package httpapi_test

// Testes do requisito "Entrada com Google" (spec autenticacao) e de D1: início
// do fluxo em A02, retorno com código e ID token de um provedor OIDC simulado,
// entrada de conta já vinculada pelo `sub`, rascunho do primeiro acesso para
// A04, colisão de e-mail sem vínculo automático, sessão de fluxo ausente,
// retorno inválido e reapresentação do mesmo retorno.
//
// O contrato mínimo usado aqui e esperado de 6.2 é:
//
//   - autenticacao.ConfigGoogle{ClientID, ClientSecret, RedirectURL, AuthURL,
//     TokenURL, Issuer, JWKSURL} e
//     autenticacao.ComGoogle(config ConfigGoogle) OpcaoDeSessao, passada em
//     NovasSessoes(pool, origemWeb, seguro, opcoes ...OpcaoDeSessao); os
//     endpoints são injetados para que o provedor seja simulado em httptest,
//     com chaves e respostas efêmeras, sem credenciais reais;
//   - POST /api/auth/google/start pela mesma origem responde 303 para o
//     provedor com response_type=code, client_id, redirect_uri, scope com
//     openid/email/profile, state, nonce e PKCE S256, e emite o cookie
//     siena_sessao que guarda o fluxo; Origin ausente ou divergente responde
//     403 sem redirecionar nem emitir cookie;
//   - GET /api/auth/google/callback valida state, PKCE, assinatura, emissor,
//     audiência, validade, nonce e email_verified e responde 303: para `/` numa
//     conta já vinculada ao `sub`, para `/cadastro/dados` num primeiro acesso
//     válido (rascunho com sub/email/nome na sessão, sem conta criada) e para
//     `/login?erro=google` em erro ou conflito, sem sessão autenticada e sem
//     alterar vínculos;
//   - o e-mail coincidente não vincula sozinho uma conta preexistente: a
//     autoridade é o `sub`; um retorno já consumido não pode ser reapresentado;
//   - (*Sessoes).RascunhoGoogle(ctx context.Context)
//     (RascunhoGoogle, bool), com Sub, Email e Nome, é consultado pela fixture
//     GET /teste/rascunho-google, que existe só no harness.
//
// O provedor simulado assina de verdade os ID tokens (RS256, JWKS local) para
// que a API verifique assinatura, emissor, audiência, validade e nonce como em
// produção. Todo dado é sintético e isolado pelo banco descartável do teste.

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	caminhoGoogleInicio   = "/api/auth/google/start"
	caminhoGoogleRetorno  = "/api/auth/google/callback"
	caminhoRascunhoGoogle = "/teste/rascunho-google"

	// Destinos decididos em D1: a Home recebe a conta vinculada até 15.2 e o
	// primeiro acesso segue para A04 com o rascunho em andamento.
	caminhoHome           = "/"
	caminhoCadastroDados  = "/cadastro/dados"
	caminhoLoginComErro   = "/login"
	parametroErroGoogle   = "google"
	subGoogleVinculado    = "google-sub-vinculado-sintetico"
	emailGoogleVinculado  = "google.vinculado@siena.invalid"
	emailDoTokenConflitante = "google.colisao@siena.invalid"
)

// identidadeGoogle é o conjunto de dados que o provedor simulado devolve no ID
// token. EmailVerificado é false nos cenários de retorno inválido.
type identidadeGoogle struct {
	Sub             string
	Email           string
	Nome            string
	EmailVerificado bool
}

// claimsGoogle são as reivindicações do ID token assinado pelo provedor
// simulado. exp/iat são Unix em segundos, como no OIDC.
type claimsGoogle struct {
	Emissor         string `json:"iss"`
	Audiencia       string `json:"aud"`
	Sujeito         string `json:"sub"`
	Email           string `json:"email"`
	EmailVerificado bool   `json:"email_verified"`
	Nome            string `json:"name,omitempty"`
	Nonce           string `json:"nonce"`
	EmitidoEm       int64  `json:"iat"`
	ExpiraEm        int64  `json:"exp"`
}

// autorizacaoGoogle é o pedido de autorização registrado pelo provedor
// simulado. Os testes alteram os campos opcionais para forjar cada retorno
// inválido sem tocar em chaves ou credenciais reais.
type autorizacaoGoogle struct {
	state             string
	nonce             string
	desafio           string
	identidade        identidadeGoogle
	emissor           string
	audiencia         string
	expirado          bool
	assinaturaEstranha bool
	usado             bool
}

// provedorGoogleFalso implementa o mínimo do Google OIDC usado pelo app:
// documento de descoberta, JWKS, endpoint de autorização e endpoint de token.
// As chaves são geradas na primeira necessidade e vivem só no processo de
// teste.
type provedorGoogleFalso struct {
	servidor      *httptest.Server
	clienteID     string
	clienteSecret string
	kid           string

	mu      sync.Mutex
	codigos map[string]*autorizacaoGoogle
}

var (
	chaveDoProvedor = sync.OnceValue(func() *rsa.PrivateKey {
		chave, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			panic("gerar a chave sintética do provedor OIDC: " + err.Error())
		}
		return chave
	})
	chaveEstranha = sync.OnceValue(func() *rsa.PrivateKey {
		chave, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			panic("gerar a chave sintética fora do JWKS: " + err.Error())
		}
		return chave
	})
)

func novoProvedorGoogle(t *testing.T) *provedorGoogleFalso {
	t.Helper()

	p := &provedorGoogleFalso{
		clienteID:     "siena-teste.apps.googleusercontent.invalid",
		clienteSecret: "segredo-sintetico-do-cliente",
		kid:           "chave-sintetica-do-provedor",
		codigos:       make(map[string]*autorizacaoGoogle),
	}
	p.servidor = httptest.NewServer(http.HandlerFunc(p.atender))
	t.Cleanup(p.servidor.Close)
	return p
}

// configuracao devolve os endpoints confiáveis do provedor simulado para a
// construção das sessões. Nenhum valor real do Google é usado.
func (p *provedorGoogleFalso) configuracao(origemWeb string) autenticacao.ConfigGoogle {
	return autenticacao.ConfigGoogle{
		ClientID:     p.clienteID,
		ClientSecret: p.clienteSecret,
		RedirectURL:  origemWeb + caminhoGoogleRetorno,
		AuthURL:      p.servidor.URL + "/authorize",
		TokenURL:     p.servidor.URL + "/token",
		Issuer:       p.servidor.URL,
		JWKSURL:      p.servidor.URL + "/jwks",
	}
}

func (p *provedorGoogleFalso) atender(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/.well-known/openid-configuration":
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"issuer":                                p.servidor.URL,
			"authorization_endpoint":                p.servidor.URL + "/authorize",
			"token_endpoint":                        p.servidor.URL + "/token",
			"jwks_uri":                              p.servidor.URL + "/jwks",
			"response_types_supported":              []string{"code"},
			"subject_types_supported":               []string{"public"},
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	case "/jwks":
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{p.chavePublica()}})
	case "/token":
		p.atenderToken(w, r)
	case "/authorize":
		p.atenderAutorizacao(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (p *provedorGoogleFalso) chavePublica() map[string]string {
	publica := chaveDoProvedor().PublicKey
	return map[string]string{
		"kty": "RSA",
		"kid": p.kid,
		"use": "sig",
		"alg": "RS256",
		"n":   base64.RawURLEncoding.EncodeToString(publica.N.Bytes()),
		"e":   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(publica.E)).Bytes()),
	}
}

// atenderAutorizacao não é seguido pelo navegador nos testes: o teste lê o
// Location do 303 de /api/auth/google/start e registra o código diretamente.
// A rota existe para o provedor simulado ser um OIDC completo.
func (p *provedorGoogleFalso) atenderAutorizacao(w http.ResponseWriter, r *http.Request) {
	http.Error(w, "fluxo simulado: use o harness de teste", http.StatusBadRequest)
}

func (p *provedorGoogleFalso) atenderToken(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "método não permitido", http.StatusMethodNotAllowed)
		return
	}
	if err := r.ParseForm(); err != nil {
		http.Error(w, "corpo inválido", http.StatusBadRequest)
		return
	}

	p.mu.Lock()
	autorizacao, encontrado := p.codigos[r.PostForm.Get("code")]
	consumido := encontrado && autorizacao.usado
	if encontrado && !consumido {
		autorizacao.usado = true
	}
	p.mu.Unlock()

	if !encontrado || consumido {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_grant"})
		return
	}

	// Aceita as credenciais no corpo (estilo do Google) ou em HTTP Basic, para
	// não fixar o estilo de autenticação do cliente OAuth.
	clienteID := r.PostForm.Get("client_id")
	clienteSecret := r.PostForm.Get("client_secret")
	if usuario, senha, temBasic := r.BasicAuth(); temBasic {
		if clienteID == "" {
			clienteID = usuario
		}
		if clienteSecret == "" {
			clienteSecret = senha
		}
	}

	if r.PostForm.Get("grant_type") != "authorization_code" ||
		clienteID != p.clienteID ||
		clienteSecret != p.clienteSecret ||
		r.PostForm.Get("redirect_uri") != origemDaWeb+caminhoGoogleRetorno {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_client"})
		return
	}

	verificador := r.PostForm.Get("code_verifier")
	soma := sha256.Sum256([]byte(verificador))
	if base64.RawURLEncoding.EncodeToString(soma[:]) != autorizacao.desafio {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_grant"})
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"access_token": "acesso-sintetico-do-provedor",
		"token_type":   "Bearer",
		"expires_in":   3600,
		"id_token":     p.idToken(autorizacao),
	})
}

// idToken assina as reivindicações com RS256. O kid existe no JWKS nos casos
// válidos; no cenário de assinatura estranha a chave privada não corresponde à
// pública publicada.
func (p *provedorGoogleFalso) idToken(a *autorizacaoGoogle) string {
	emissor := a.emissor
	if emissor == "" {
		emissor = p.servidor.URL
	}
	audiencia := a.audiencia
	if audiencia == "" {
		audiencia = p.clienteID
	}

	agora := time.Now()
	emitidoEm := agora.Unix()
	expiraEm := agora.Add(5 * time.Minute).Unix()
	if a.expirado {
		emitidoEm = agora.Add(-time.Hour).Unix()
		expiraEm = agora.Add(-time.Minute).Unix()
	}

	claims := claimsGoogle{
		Emissor:         emissor,
		Audiencia:       audiencia,
		Sujeito:         a.identidade.Sub,
		Email:           a.identidade.Email,
		EmailVerificado: a.identidade.EmailVerificado,
		Nome:            a.identidade.Nome,
		Nonce:           a.nonce,
		EmitidoEm:       emitidoEm,
		ExpiraEm:        expiraEm,
	}
	corpo, err := json.Marshal(claims)
	if err != nil {
		panic("serializar as claims sintéticas: " + err.Error())
	}

	cabecalho := base64.RawURLEncoding.EncodeToString([]byte(
		`{"alg":"RS256","kid":"` + p.kid + `","typ":"JWT"}`,
	))
	entrada := cabecalho + "." + base64.RawURLEncoding.EncodeToString(corpo)
	soma := sha256.Sum256([]byte(entrada))

	chave := chaveDoProvedor()
	if a.assinaturaEstranha {
		chave = chaveEstranha()
	}
	assinatura, err := rsa.SignPKCS1v15(rand.Reader, chave, crypto.SHA256, soma[:])
	if err != nil {
		panic("assinar o ID token sintético: " + err.Error())
	}
	return entrada + "." + base64.RawURLEncoding.EncodeToString(assinatura)
}

// emitirCodigo registra no provedor o código que o retorno do OAuth entrega,
// vinculado ao state, ao nonce e ao desafio PKCE do início real do fluxo.
func (p *provedorGoogleFalso) emitirCodigo(
	t *testing.T,
	inicio *url.URL,
	identidade identidadeGoogle,
	ajustes ...func(*autorizacaoGoogle),
) string {
	t.Helper()

	consulta := inicio.Query()
	autorizacao := &autorizacaoGoogle{
		state:      consulta.Get("state"),
		nonce:      consulta.Get("nonce"),
		desafio:    consulta.Get("code_challenge"),
		identidade: identidade,
	}
	for _, ajuste := range ajustes {
		if ajuste != nil {
			ajuste(autorizacao)
		}
	}
	if autorizacao.state == "" || autorizacao.nonce == "" || autorizacao.desafio == "" {
		t.Fatalf("o início do fluxo não trouxe state, nonce e code_challenge: %s", inicio)
	}

	sufixo := make([]byte, 18)
	if _, err := rand.Read(sufixo); err != nil {
		t.Fatalf("gerar o código sintético: %v", err)
	}
	codigo := "codigo-" + base64.RawURLEncoding.EncodeToString(sufixo)

	p.mu.Lock()
	p.codigos[codigo] = autorizacao
	p.mu.Unlock()
	return codigo
}

// ambienteGoogle reúne o roteador real com sessão, o banco descartável e o
// provedor OIDC simulado.
type ambienteGoogle struct {
	servidor http.Handler
	pool     *pgxpool.Pool
	provedor *provedorGoogleFalso
}

func novoAmbienteGoogle(t *testing.T) *ambienteGoogle {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	provedor := novoProvedorGoogle(t)
	sessoes := autenticacao.NovasSessoes(
		pool,
		origemDaWeb,
		false,
		autenticacao.ComGoogle(provedor.configuracao(origemDaWeb)),
	)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	// Só a fixture do rascunho é montada pelo harness; o início e o retorno do
	// fluxo Google são as rotas reais do roteador com sessão.
	mux := http.NewServeMux()
	mux.Handle("GET "+caminhoRascunhoGoogle, sessoes.Carregar(rotaDeRascunhoGoogle(sessoes)))
	mux.Handle("/", roteador)

	return &ambienteGoogle{servidor: mux, pool: pool, provedor: provedor}
}

// rotaDeRascunhoGoogle é a fixture que expõe o rascunho guardado na sessão do
// fluxo, como A04 lerá depois. Ausência de rascunho responde 204.
func rotaDeRascunhoGoogle(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rascunho, existe := sessoes.RascunhoGoogle(r.Context())
		if !existe {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{
			"sub":   rascunho.Sub,
			"email": rascunho.Email,
			"name":  rascunho.Nome,
		})
	})
}

// iniciarGoogle envia o POST de mesma origem que o formulário de A02 fará.
func (a *ambienteGoogle) iniciarGoogle(t *testing.T, origem string, cookie *http.Cookie) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, caminhoGoogleInicio, nil)
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, a.servidor, req, cookie)
}

// abrirFluxoGoogle inicia o fluxo pelo provedor simulado e devolve a URL de
// autorização e o cookie siena_sessao que guarda state, nonce e PKCE.
func (a *ambienteGoogle) abrirFluxoGoogle(t *testing.T) (*url.URL, *http.Cookie) {
	t.Helper()

	resp := a.iniciarGoogle(t, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusSeeOther)
	exigirSemCache(t, resp)

	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("o início do fluxo Google não emitiu o cookie %q", nomeDoCookie)
	}
	exigirAtributosDoCookie(t, cookie, false)

	inicio, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatalf("Location do início do fluxo Google não é uma URL: %v", err)
	}
	if inicio.Scheme == "" || inicio.Host == "" {
		t.Fatalf("Location do início do fluxo Google não é absoluto: %q", inicio)
	}
	return inicio, cookie
}

// retornarGoogle chama o callback real com o código e o state do fluxo.
func (a *ambienteGoogle) retornarGoogle(t *testing.T, codigo, state string, cookie *http.Cookie) *http.Response {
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

// cookieDeContinuacao usa o cookie emitido na resposta e, quando ela não
// rotaciona a sessão, o cookie que entrou no pedido.
func cookieDeContinuacao(t *testing.T, resp *http.Response, anterior *http.Cookie) *http.Cookie {
	t.Helper()

	if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
		return cookie
	}
	return anterior
}

// exigirDestino confere o 303 e o caminho relativo decidido pelo retorno.
func exigirDestino(t *testing.T, resp *http.Response, caminho string) *url.URL {
	t.Helper()

	exigirStatus(t, resp, http.StatusSeeOther)
	destino, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatalf("Location do retorno Google não é uma URL: %v", err)
	}
	if destino.Path != caminho {
		t.Fatalf("destino do retorno Google = %q, quer %q", destino.Path, caminho)
	}
	return destino
}

// exigirErroGoogle confere a orientação de voltar ao login sem detalhes.
func exigirErroGoogle(t *testing.T, resp *http.Response) {
	t.Helper()

	destino := exigirDestino(t, resp, caminhoLoginComErro)
	if destino.Query().Get("erro") != parametroErroGoogle {
		t.Errorf("retorno inválido foi para %q, quer /login?erro=google", destino)
	}
}

// exigirNaoAutenticado confere que a sessão resultante não autoriza a consulta
// de identidade do Next.
func (a *ambienteGoogle) exigirNaoAutenticado(t *testing.T, cookie *http.Cookie) {
	t.Helper()

	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusUnauthorized)
}

func (a *ambienteGoogle) criarContaGoogle(t *testing.T, email, sub, papel, status string) contaSintetica {
	t.Helper()

	var conta contaSintetica
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO users (email, google_sub, role, status)
VALUES ($1, NULLIF($2, '')::text, $3, $4)
RETURNING id::text, session_version`, email, sub, papel, status).Scan(&conta.ID, &conta.Versao)
	if err != nil {
		t.Fatalf("criar a conta sintética do Google %q: %v", email, err)
	}
	return conta
}

func (a *ambienteGoogle) googleSub(t *testing.T, conta contaSintetica) string {
	t.Helper()

	var sub *string
	if err := a.pool.QueryRow(t.Context(),
		`SELECT google_sub FROM users WHERE id = $1`, conta.ID).Scan(&sub); err != nil {
		t.Fatalf("consultar o google_sub da conta %q: %v", conta.ID, err)
	}
	if sub == nil {
		return ""
	}
	return *sub
}

func (a *ambienteGoogle) contarUsuarios(t *testing.T) int {
	t.Helper()

	var total int
	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM users`).Scan(&total); err != nil {
		t.Fatalf("contar as contas sintéticas: %v", err)
	}
	return total
}

func (a *ambienteGoogle) contarContasComGoogleSub(t *testing.T) int {
	t.Helper()

	var total int
	if err := a.pool.QueryRow(t.Context(),
		`SELECT count(*) FROM users WHERE google_sub IS NOT NULL`).Scan(&total); err != nil {
		t.Fatalf("contar as contas vinculadas ao Google: %v", err)
	}
	return total
}

// rascunhoDaGoogle é o corpo da fixture do rascunho.
type rascunhoDaGoogle struct {
	Sub   string `json:"sub"`
	Email string `json:"email"`
	Nome  string `json:"name"`
}

func (a *ambienteGoogle) lerRascunho(t *testing.T, cookie *http.Cookie) rascunhoDaGoogle {
	t.Helper()

	resp := buscar(t, a.servidor, caminhoRascunhoGoogle, cookie)
	exigirStatus(t, resp, http.StatusOK)
	defer resp.Body.Close()

	corpo, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler o rascunho Google da fixture: %v", err)
	}
	var rascunho rascunhoDaGoogle
	if err := json.Unmarshal(corpo, &rascunho); err != nil {
		t.Fatalf("rascunho Google não é JSON válido: %v (corpo: %s)", err, corpo)
	}
	return rascunho
}

func TestGoogleInicioMontaFluxoNoProvedorSimulado(t *testing.T) {
	a := novoAmbienteGoogle(t)

	inicio, cookie := a.abrirFluxoGoogle(t)

	if inicio.Path != "/authorize" {
		t.Errorf("caminho do provedor = %q, quer %q", inicio.Path, "/authorize")
	}
	hostDoProvedor, err := url.Parse(a.provedor.servidor.URL)
	if err != nil {
		t.Fatalf("parsear a URL do provedor simulado: %v", err)
	}
	if inicio.Host != hostDoProvedor.Host {
		t.Errorf("host do provedor = %q, quer %q", inicio.Host, hostDoProvedor.Host)
	}

	consulta := inicio.Query()
	if resposta := consulta.Get("response_type"); resposta != "code" {
		t.Errorf("response_type = %q, quer %q", resposta, "code")
	}
	if cliente := consulta.Get("client_id"); cliente != a.provedor.clienteID {
		t.Errorf("client_id = %q, quer %q", cliente, a.provedor.clienteID)
	}
	if redirect := consulta.Get("redirect_uri"); redirect != origemDaWeb+caminhoGoogleRetorno {
		t.Errorf("redirect_uri = %q, quer %q", redirect, origemDaWeb+caminhoGoogleRetorno)
	}
	escopos := strings.Fields(consulta.Get("scope"))
	for _, exigido := range []string{"openid", "email", "profile"} {
		if !contem(escopos, exigido) {
			t.Errorf("scope = %q, quer conter %q", consulta.Get("scope"), exigido)
		}
	}

	state := consulta.Get("state")
	nonce := consulta.Get("nonce")
	if len(state) < 20 {
		t.Errorf("state = %q; quer um valor aleatório com pelo menos 20 caracteres", state)
	}
	if len(nonce) < 20 {
		t.Errorf("nonce = %q; quer um valor aleatório com pelo menos 20 caracteres", nonce)
	}
	if consulta.Get("code_challenge_method") != "S256" {
		t.Errorf("code_challenge_method = %q, quer %q", consulta.Get("code_challenge_method"), "S256")
	}
	if desafio := consulta.Get("code_challenge"); len(desafio) != 43 {
		t.Errorf("code_challenge = %q; quer o SHA-256 em base64url com 43 caracteres", desafio)
	}

	// O segredo do cliente fica no servidor; o navegador só vê a URL pública.
	if consulta.Get("client_secret") != "" {
		t.Error("a URL de autorização expôs o segredo do cliente")
	}
	if strings.Contains(inicio.RawQuery, a.provedor.clienteSecret) {
		t.Error("a URL de autorização contém o segredo do cliente")
	}

	// O cookie do fluxo é opaco: state e nonce ficam guardados no servidor.
	for _, proibido := range []string{state, nonce} {
		if proibido != "" && strings.Contains(cookie.Value, proibido) {
			t.Errorf("cookie %q contém um valor do fluxo; a sessão deve ser opaca", cookie.Value)
		}
	}
}

func TestGoogleInicioExigeOrigemDoApp(t *testing.T) {
	a := novoAmbienteGoogle(t)

	for _, origem := range []string{"", "http://malicioso.invalid", "http://localhost:3001"} {
		t.Run("origem "+origem, func(t *testing.T) {
			resp := a.iniciarGoogle(t, origem, nil)
			exigirStatus(t, resp, http.StatusForbidden)
			exigirSemCache(t, resp)

			if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
				t.Errorf("início com Origin %q emitiu o cookie %q", origem, nomeDoCookie)
			}
			if destino := resp.Header.Get("Location"); destino != "" {
				t.Errorf("início com Origin %q redirecionou para %q", origem, destino)
			}
		})
	}
}

func TestGoogleContaVinculadaEntraPelaIdentidadeDoProvedor(t *testing.T) {
	a := novoAmbienteGoogle(t)

	// A identidade recorrente é o `sub`: o e-mail do token pode ter mudado no
	// provedor sem trocar a conta do app.
	vinculada := a.criarContaGoogle(t, emailGoogleVinculado, subGoogleVinculado, "athlete", "active")
	const emailAtualDoProvedor = "email.novo.do.provedor@siena.invalid"

	inicio, fluxo := a.abrirFluxoGoogle(t)
	codigo := a.provedor.emitirCodigo(t, inicio, identidadeGoogle{
		Sub:             subGoogleVinculado,
		Email:           emailAtualDoProvedor,
		Nome:            "Atleta Vinculado Sintético",
		EmailVerificado: true,
	})

	resp := a.retornarGoogle(t, codigo, inicio.Query().Get("state"), fluxo)
	exigirDestino(t, resp, caminhoHome)
	exigirSemCache(t, resp)

	sessao := cookieDeContinuacao(t, resp, fluxo)
	if sessao == nil {
		t.Fatalf("a entrada vinculada não emitiu o cookie %q", nomeDoCookie)
	}
	exigirAtributosDoCookie(t, sessao, false)
	exigirCookiePersistente(t, sessao)

	estado := decodificarEstado(t, buscar(t, a.servidor, caminhoDaSessao, sessao))
	if estado.UsuarioID != vinculada.ID {
		t.Errorf("user_id = %q, quer a conta vinculada %q", estado.UsuarioID, vinculada.ID)
	}
	if estado.Papel != "athlete" || estado.Status != "active" {
		t.Errorf("estado = %+v, quer athlete/active", estado)
	}

	if sub := a.googleSub(t, vinculada); sub != subGoogleVinculado {
		t.Errorf("google_sub da conta vinculada = %q, quer %q", sub, subGoogleVinculado)
	}
	if total := a.contarUsuarios(t); total != 1 {
		t.Errorf("total de contas = %d, quer 1 (o e-mail atual do provedor não cria conta)", total)
	}
}

func TestGooglePrimeiroAcessoValidoGuardaRascunhoParaA04(t *testing.T) {
	a := novoAmbienteGoogle(t)
	antes := a.contarUsuarios(t)

	const (
		subNovo   = "google-sub-novo-sintetico"
		emailNovo = "atleta.google.novo@siena.invalid"
		nomeNovo  = "Atleta Google Novo"
	)

	inicio, fluxo := a.abrirFluxoGoogle(t)
	codigo := a.provedor.emitirCodigo(t, inicio, identidadeGoogle{
		Sub:             subNovo,
		Email:           emailNovo,
		Nome:            nomeNovo,
		EmailVerificado: true,
	})

	resp := a.retornarGoogle(t, codigo, inicio.Query().Get("state"), fluxo)
	exigirDestino(t, resp, caminhoCadastroDados)
	exigirSemCache(t, resp)

	sessao := cookieDeContinuacao(t, resp, fluxo)
	if sessao == nil {
		t.Fatalf("o primeiro acesso válido não manteve o cookie %q", nomeDoCookie)
	}

	// A conta só nasce ao confirmar A05; antes disso não há sessão autenticada.
	exigirCookieDoNavegador(t, sessao)
	a.exigirNaoAutenticado(t, sessao)

	rascunho := a.lerRascunho(t, sessao)
	if rascunho.Sub != subNovo || rascunho.Email != emailNovo || rascunho.Nome != nomeNovo {
		t.Errorf("rascunho = %+v, quer sub/email/nome do provedor", rascunho)
	}

	if depois := a.contarUsuarios(t); depois != antes {
		t.Errorf("total de contas = %d, quer %d (o rascunho não cria conta)", depois, antes)
	}
	if vinculadas := a.contarContasComGoogleSub(t); vinculadas != 0 {
		t.Errorf("contas com google_sub = %d, quer 0 antes da confirmação do cadastro", vinculadas)
	}
}

func TestGoogleEmailCoincidenteNaoVinculaContaExistente(t *testing.T) {
	a := novoAmbienteGoogle(t)

	local := a.criarContaGoogle(t, emailDoTokenConflitante, "", "athlete", "active")
	antes := a.contarUsuarios(t)

	inicio, fluxo := a.abrirFluxoGoogle(t)
	codigo := a.provedor.emitirCodigo(t, inicio, identidadeGoogle{
		Sub:             "google-sub-em-conflito",
		Email:           emailDoTokenConflitante,
		Nome:            "Atleta Em Conflito",
		EmailVerificado: true,
	})

	resp := a.retornarGoogle(t, codigo, inicio.Query().Get("state"), fluxo)
	exigirErroGoogle(t, resp)
	exigirSemCache(t, resp)

	sessao := cookieDeContinuacao(t, resp, fluxo)
	a.exigirNaoAutenticado(t, sessao)

	if sub := a.googleSub(t, local); sub != "" {
		t.Errorf("a colisão de e-mail vinculou a conta preexistente: google_sub = %q", sub)
	}
	if depois := a.contarUsuarios(t); depois != antes {
		t.Errorf("total de contas = %d, quer %d (a colisão não cria conta)", depois, antes)
	}
	if rascunho := a.rascunhoOuVazio(t, sessao); rascunho.Sub != "" {
		t.Errorf("a colisão guardou rascunho de cadastro: %+v", rascunho)
	}
}

// rascunhoOuVazio devolve o rascunho quando a fixture responde 200 e o valor
// zero quando a sessão não tem fluxo em andamento (204).
func (a *ambienteGoogle) rascunhoOuVazio(t *testing.T, cookie *http.Cookie) rascunhoDaGoogle {
	t.Helper()

	resp := buscar(t, a.servidor, caminhoRascunhoGoogle, cookie)
	if resp.StatusCode == http.StatusNoContent {
		return rascunhoDaGoogle{}
	}
	exigirStatus(t, resp, http.StatusOK)
	defer resp.Body.Close()

	var rascunho rascunhoDaGoogle
	if err := json.NewDecoder(resp.Body).Decode(&rascunho); err != nil {
		t.Fatalf("ler o rascunho Google da fixture: %v", err)
	}
	return rascunho
}

func TestGoogleRetornoInvalidoNaoAutentica(t *testing.T) {
	casos := []struct {
		nome          string
		iniciar       bool
		ajustar       func(*autorizacaoGoogle)
		stateForcado  string
		codigoForcado string
	}{
		{
			nome:          "sessão de fluxo ausente",
			iniciar:       false,
			stateForcado:  "estado-orfao",
			codigoForcado: "codigo-orfao",
		},
		{
			nome:         "state fora do fluxo iniciado",
			iniciar:      true,
			stateForcado: "estado-adulterado",
		},
		{
			nome:          "código desconhecido no provedor",
			iniciar:       true,
			codigoForcado: "codigo-desconhecido",
		},
		{
			nome:    "assinatura de outra chave",
			iniciar: true,
			ajustar: func(a *autorizacaoGoogle) { a.assinaturaEstranha = true },
		},
		{
			nome:    "emissor divergente",
			iniciar: true,
			ajustar: func(a *autorizacaoGoogle) { a.emissor = "https://emissor.invalido" },
		},
		{
			nome:    "audiência divergente",
			iniciar: true,
			ajustar: func(a *autorizacaoGoogle) { a.audiencia = "outro-cliente.apps.googleusercontent.invalid" },
		},
		{
			nome:    "ID token expirado",
			iniciar: true,
			ajustar: func(a *autorizacaoGoogle) { a.expirado = true },
		},
		{
			nome:    "e-mail não verificado",
			iniciar: true,
			ajustar: func(a *autorizacaoGoogle) { a.identidade.EmailVerificado = false },
		},
		{
			nome:    "nonce divergente",
			iniciar: true,
			ajustar: func(a *autorizacaoGoogle) { a.nonce = "nonce-adulterado" },
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbienteGoogle(t)

			// A conta vinculada é a prova de que nenhum caminho inválido pode
			// promover sessão nem reescrever o vínculo existente.
			conta := a.criarContaGoogle(t, emailGoogleVinculado, subGoogleVinculado, "athlete", "active")

			var (
				codigo string
				fluxo  *http.Cookie
				state  = caso.stateForcado
			)
			if caso.iniciar {
				inicio, cookie := a.abrirFluxoGoogle(t)
				fluxo = cookie
				codigo = a.provedor.emitirCodigo(t, inicio, identidadeGoogle{
					Sub:             subGoogleVinculado,
					Email:           emailGoogleVinculado,
					Nome:            "Atleta Vinculado Sintético",
					EmailVerificado: true,
				}, caso.ajustar)
				if state == "" {
					state = inicio.Query().Get("state")
				}
				if caso.codigoForcado != "" {
					codigo = caso.codigoForcado
				}
			} else {
				codigo = caso.codigoForcado
			}

			resp := a.retornarGoogle(t, codigo, state, fluxo)
			exigirErroGoogle(t, resp)
			exigirSemCache(t, resp)

			a.exigirNaoAutenticado(t, cookieDeContinuacao(t, resp, fluxo))

			if sub := a.googleSub(t, conta); sub != subGoogleVinculado {
				t.Errorf("google_sub da conta = %q, quer o vínculo original %q", sub, subGoogleVinculado)
			}
			if total := a.contarUsuarios(t); total != 1 {
				t.Errorf("total de contas = %d, quer 1 (nenhuma conta nova)", total)
			}
		})
	}
}

func TestGoogleRetornoNaoPodeSerReapresentado(t *testing.T) {
	a := novoAmbienteGoogle(t)

	inicio, fluxo := a.abrirFluxoGoogle(t)
	codigo := a.provedor.emitirCodigo(t, inicio, identidadeGoogle{
		Sub:             "google-sub-repetido",
		Email:           "atleta.google.repetido@siena.invalid",
		Nome:            "Atleta Repetido",
		EmailVerificado: true,
	})
	state := inicio.Query().Get("state")

	primeiro := a.retornarGoogle(t, codigo, state, fluxo)
	exigirDestino(t, primeiro, caminhoCadastroDados)
	sessao := cookieDeContinuacao(t, primeiro, fluxo)
	if sessao == nil {
		t.Fatalf("o primeiro retorno não manteve o cookie %q", nomeDoCookie)
	}

	segundo := a.retornarGoogle(t, codigo, state, sessao)
	exigirErroGoogle(t, segundo)
	exigirSemCache(t, segundo)

	a.exigirNaoAutenticado(t, cookieDeContinuacao(t, segundo, sessao))
}

// contem informa se a lista contém o valor.
func contem(lista []string, valor string) bool {
	for _, item := range lista {
		if item == valor {
			return true
		}
	}
	return false
}
