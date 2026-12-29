package httpapi_test

// Testes do requisito "Credenciais locais e política de senha" (spec
// autenticacao) e de D1: entrada em A02 com e-mail ou telefone cadastrado,
// falha genérica indistinguível, persistência apenas do hash e emissão de
// sessão pela mesma origem.
//
// O contrato mínimo usado aqui e esperado de 4.2 é:
//
//   - POST /api/auth/login, já ligado por httpapi.NovoRoteadorComSessao,
//     recebe JSON {"identifier": "...", "password": "..."} e responde 200 com
//     o mesmo corpo de GET /api/auth/session ({"user_id","role","status"});
//   - o sucesso emite o cookie siena_sessao pela operação Sessoes.Promover,
//     com os atributos de D2/D4;
//   - o identificador aceita e-mail normalizado para minúsculas e telefone
//     normalizado para E.164 com o Brasil como padrão (o cadastro guarda
//     +55...; a tela A02 envia o formato brasileiro);
//   - identificador desconhecido e senha incorreta respondem 401 com o mesmo
//     corpo, sem Set-Cookie e sem identificar a causa;
//   - a mutação exige Origin igual à origem web configurada (403 caso
//     contrário) e todas as respostas de login usam Cache-Control: no-store;
//   - o login apenas confere o hash Argon2id armazenado em users.password_hash:
//     nunca grava a senha em claro nem reescreve o hash, e a política de senha
//     não é reaplicada no login (uma senha anterior continua entrando até ser
//     trocada por A20).
//
// A rota e as contas são as reais do app sobre o banco descartável do teste;
// todos os dados são sintéticos.

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	caminhoDoLogin = "/api/auth/login"
	senhaDeTeste   = "Siena@2026"
	telefoneE164   = "+5551998124407"
)

// pedidoDeLogin é o corpo JSON da A02: um único identificador (e-mail ou
// telefone) e a senha.
type pedidoDeLogin struct {
	Identificador string `json:"identifier"`
	Senha         string `json:"password"`
}

// ambienteDeLogin reúne o roteador real com sessão, o banco descartável e as
// contas sintéticas com hash Argon2id.
type ambienteDeLogin struct {
	servidor    http.Handler
	pool        *pgxpool.Pool
	hash        string
	porEmail    contaSintetica
	porTelefone contaSintetica
}

func novoAmbienteDeLogin(t *testing.T) *ambienteDeLogin {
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
		t.Fatalf("gerar o hash da senha sintética: %v", err)
	}

	a := &ambienteDeLogin{
		pool:        pool,
		hash:        hash,
		porEmail:    criarContaDeLogin(t, pool, "login.email@siena.invalid", "", "athlete", "active", hash),
		porTelefone: criarContaDeLogin(t, pool, "", telefoneE164, "athlete", "active", hash),
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	a.servidor = httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	return a
}

// criarContaDeLogin grava a conta sintética com o hash já calculado, como o
// cadastro e o seed farão pela mesma operação de hash.
func criarContaDeLogin(t *testing.T, pool *pgxpool.Pool, email, telefone, papel, status, hash string) contaSintetica {
	t.Helper()

	var conta contaSintetica
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, phone, password_hash, role, status)
VALUES (NULLIF($1, '')::text, NULLIF($2, '')::text, $3, $4, $5)
RETURNING id::text, session_version`, email, telefone, hash, papel, status).Scan(&conta.ID, &conta.Versao)
	if err != nil {
		t.Fatalf("criar a conta sintética (email %q, telefone %q): %v", email, telefone, err)
	}
	return conta
}

// entrar envia a submissão de A02 como o navegador faria pela origem do app:
// JSON para /api/auth/login com o cabeçalho Origin.
func (a *ambienteDeLogin) entrar(t *testing.T, identificador, senha, origem string) *http.Response {
	t.Helper()

	corpo, err := json.Marshal(pedidoDeLogin{Identificador: identificador, Senha: senha})
	if err != nil {
		t.Fatalf("montar o corpo do login: %v", err)
	}
	return enviarJSON(t, a.servidor, caminhoDoLogin, corpo, origem)
}

// enviarJSON é o harness comum das rotas JSON de autenticação: POST, corpo do
// pedido e Origin opcional (vazio deixa o cabeçalho ausente).
func enviarJSON(t *testing.T, servidor http.Handler, caminho string, corpo []byte, origem string) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, caminho, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, nil)
}

func (a *ambienteDeLogin) hashArmazenado(t *testing.T, conta contaSintetica) string {
	t.Helper()

	var hash string
	if err := a.pool.QueryRow(t.Context(), `SELECT password_hash FROM users WHERE id = $1`, conta.ID).Scan(&hash); err != nil {
		t.Fatalf("consultar o hash da conta %q: %v", conta.ID, err)
	}
	return hash
}

func exigirEstadoDaConta(t *testing.T, estado estadoDaSessao, conta contaSintetica, papel, status string) {
	t.Helper()

	if estado.UsuarioID != conta.ID {
		t.Errorf("user_id = %q, quer %q", estado.UsuarioID, conta.ID)
	}
	if estado.Papel != papel {
		t.Errorf("role = %q, quer %q", estado.Papel, papel)
	}
	if estado.Status != status {
		t.Errorf("status = %q, quer %q", estado.Status, status)
	}
}

func TestLoginPorEmailETelefone(t *testing.T) {
	a := novoAmbienteDeLogin(t)

	casos := []struct {
		nome          string
		identificador string
		conta         contaSintetica
	}{
		{"e-mail cadastrado", "login.email@siena.invalid", a.porEmail},
		{"e-mail com maiúsculas", "LOGIN.EMAIL@SIENA.INVALID", a.porEmail},
		{"telefone em E.164", telefoneE164, a.porTelefone},
		{"telefone no formato brasileiro da A02", "(51) 99812-4407", a.porTelefone},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := a.entrar(t, caso.identificador, senhaDeTeste, origemDaWeb)
			exigirStatus(t, resp, http.StatusOK)
			exigirSemCache(t, resp)

			estado := decodificarEstado(t, resp)
			exigirEstadoDaConta(t, estado, caso.conta, "athlete", "active")

			cookie := cookieDaResposta(t, resp, nomeDoCookie)
			if cookie == nil {
				t.Fatalf("o login da conta %q não emitiu o cookie %q", caso.conta.ID, nomeDoCookie)
			}
			exigirAtributosDoCookie(t, cookie, false)
			exigirCookiePersistente(t, cookie)
			exigirCookieOpaco(t, cookie, caso.conta, caso.identificador)

			// A sessão emitida pelo login é a mesma consultada pelo Next.
			respSessao := buscar(t, a.servidor, caminhoDaSessao, cookie)
			exigirStatus(t, respSessao, http.StatusOK)
			exigirEstadoDaConta(t, decodificarEstado(t, respSessao), caso.conta, "athlete", "active")
		})
	}
}

func TestLoginFalhaGenerica(t *testing.T) {
	a := novoAmbienteDeLogin(t)

	casos := []struct {
		nome          string
		identificador string
		senha         string
	}{
		{"e-mail desconhecido", "nao.existe@siena.invalid", senhaDeTeste},
		{"telefone desconhecido", "+5551990000000", senhaDeTeste},
		{"senha incorreta no e-mail", "login.email@siena.invalid", "Siena@2027"},
		{"senha incorreta no telefone", telefoneE164, "Siena@2027"},
	}

	var corpos [][]byte
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := a.entrar(t, caso.identificador, caso.senha, origemDaWeb)
			exigirStatus(t, resp, http.StatusUnauthorized)
			exigirSemCache(t, resp)
			if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
				t.Errorf("a falha de credenciais emitiu o cookie %q", nomeDoCookie)
			}

			corpo, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatalf("ler o corpo da falha de login: %v", err)
			}
			if bytes.Contains(corpo, []byte(caso.identificador)) {
				t.Errorf("a resposta 401 repete o identificador da tentativa: %s", corpo)
			}
			if bytes.Contains(corpo, []byte(caso.senha)) {
				t.Errorf("a resposta 401 repete a senha enviada: %s", corpo)
			}
			var erro struct {
				Erro struct {
					Codigo   string `json:"code"`
					Mensagem string `json:"message"`
				} `json:"error"`
			}
			if err := json.Unmarshal(corpo, &erro); err != nil {
				t.Fatalf("corpo da falha de login não é JSON da API: %v (corpo: %s)", err, corpo)
			}
			if erro.Erro.Codigo == "" || erro.Erro.Mensagem == "" {
				t.Errorf("falha de login sem código/mensagem genérica: %s", corpo)
			}
			corpos = append(corpos, corpo)
		})
	}

	if len(corpos) < 2 {
		t.Fatal("menos de duas falhas de credenciais executadas")
	}
	for i := 1; i < len(corpos); i++ {
		if !bytes.Equal(corpos[0], corpos[i]) {
			t.Errorf("a falha %d devolveu corpo diferente da primeira: %s != %s", i, corpos[i], corpos[0])
		}
	}
}

func TestLoginPersisteSomenteHashArgon2id(t *testing.T) {
	a := novoAmbienteDeLogin(t)

	antes := a.hashArmazenado(t, a.porEmail)
	if antes == "" {
		t.Fatal("a conta sintética ficou sem hash de senha")
	}
	if antes != a.hash {
		t.Errorf("password_hash = %q, quer o hash gerado %q", antes, a.hash)
	}
	if strings.Contains(antes, senhaDeTeste) {
		t.Errorf("o banco guardou a senha em claro: %q", antes)
	}
	if !strings.HasPrefix(antes, "$argon2id$") {
		t.Errorf("password_hash = %q, quer começar com %q", antes, "$argon2id$")
	}

	resp := a.entrar(t, "login.email@siena.invalid", senhaDeTeste, origemDaWeb)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)

	corpo, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler o corpo do login: %v", err)
	}
	if bytes.Contains(corpo, []byte(antes)) {
		t.Errorf("a resposta do login expôs o hash armazenado: %s", corpo)
	}
	if bytes.Contains(corpo, []byte(senhaDeTeste)) {
		t.Errorf("a resposta do login expôs a senha em claro: %s", corpo)
	}

	depois := a.hashArmazenado(t, a.porEmail)
	if depois != antes {
		t.Errorf("o login reescreveu o hash armazenado: %q -> %q", antes, depois)
	}
	if strings.Contains(depois, senhaDeTeste) {
		t.Errorf("após o login o banco guardou a senha em claro: %q", depois)
	}
}

func TestLoginAceitaHashAnteriorAosCriterios(t *testing.T) {
	a := novoAmbienteDeLogin(t)

	const senhaAntiga = "Siena@20" // oito caracteres: falha só no comprimento
	hash, err := autenticacao.GerarHashDeSenha(senhaAntiga)
	if err != nil {
		t.Fatalf("gerar o hash da senha sintética anterior à política: %v", err)
	}
	conta := criarContaDeLogin(t, a.pool, "senha.antiga@siena.invalid", "", "athlete", "active", hash)

	resp := a.entrar(t, "senha.antiga@siena.invalid", senhaAntiga, origemDaWeb)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	exigirEstadoDaConta(t, decodificarEstado(t, resp), conta, "athlete", "active")
}

func TestLoginExigeOrigemDoApp(t *testing.T) {
	a := novoAmbienteDeLogin(t)

	for _, origem := range []string{"", "http://malicioso.invalid", "http://localhost:3001"} {
		t.Run("origem "+origem, func(t *testing.T) {
			resp := a.entrar(t, "login.email@siena.invalid", senhaDeTeste, origem)
			exigirStatus(t, resp, http.StatusForbidden)
			exigirSemCache(t, resp)
			if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
				t.Errorf("login com Origin %q emitiu o cookie %q", origem, nomeDoCookie)
			}
		})
	}

	resp := a.entrar(t, "login.email@siena.invalid", senhaDeTeste, origemDaWeb)
	exigirStatus(t, resp, http.StatusOK)
	if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie == nil {
		t.Fatalf("o login pela origem do app não emitiu o cookie %q", nomeDoCookie)
	}
}
