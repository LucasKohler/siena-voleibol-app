package main

// Testes do requisito "Seed do primeiro administrador" (spec
// gestao-de-cadastros) e da decisão D5 do design: a operação explícita
// `api seed admin` roda sobre um banco já migrado, lê as credenciais somente do
// ambiente da operação, cria a primeira conta `admin` ativa com a identidade
// normalizada e o mesmo hash Argon2id do login, e preserva as contas nas
// reexecuções e na concorrência.
//
// O contrato usado aqui e esperado de 7.2 é:
//
//   - `api seed admin` como subcomando do binário construído de api/cmd/api;
//   - SIENA_ADMIN_IDENTIFIER (e-mail ou telefone na forma digitada em A02) e
//     SIENA_ADMIN_PASSWORD vêm do ambiente da própria operação, e DATABASE_URL
//     aponta para o banco migrado;
//   - sucesso (código 0) cria uma única conta role=admin, status=active, com o
//     identificador no formato canônico de users e password_hash Argon2id; a
//     conta entra por POST /api/auth/login e alcança httpapi.ExigirAdmin;
//   - reexecutar com um admin existente é sucesso idempotente: não duplica
//     contas, não muda papel/status e não redefine a senha;
//   - identificador já usado por outra conta, sem admin prévio, termina com
//     erro genérico (código diferente de 0) e preserva a conta existente;
//   - duas execuções concorrentes com identidades diferentes deixam exatamente
//     um admin e nenhuma conta extra; a identidade perdedora continua
//     provisionável e, repetida depois, é sucesso idempotente;
//   - a saída do comando nunca repete a senha nem o hash armazenado.
//
// Cada teste executa o binário real sobre o PostgreSQL descartável do dbtest,
// com contas e credenciais sintéticas. Sem SIENA_TEST_DATABASE_URL os testes
// são pulados; com SIENA_EXIGIR_BANCO_TESTE=1 a ausência falha o teste.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	caminhoDoLogin      = "/api/auth/login"
	caminhoDaSessao     = "/api/auth/session"
	caminhoAdminDeTeste = "/teste/admin"
	origemDaWebDoSeed   = "http://localhost:3000"
	senhaDoAdminSeed    = "Siena@2026"
	marcadorDoAdmin     = "painel administrativo de teste"
	nomeDoCookie        = "siena_sessao"
)

// ambienteDoSeed reúne o binário real da API, o banco descartável e o roteador
// com as rotas reais de login e sessão mais a fixture administrativa.
type ambienteDoSeed struct {
	pool     *pgxpool.Pool
	url      string
	binario  string
	servidor http.Handler
}

// contaDoSeed é a linha de users como o seed a deixa no banco.
type contaDoSeed struct {
	ID       string
	Papel    string
	Status   string
	Email    string
	Telefone string
	Hash     string
	Versao   int
}

// estadoDaConta é o corpo de sucesso do login e da consulta de sessão.
type estadoDaConta struct {
	UsuarioID string `json:"user_id"`
	Papel     string `json:"role"`
	Status    string `json:"status"`
}

var (
	construirBinario sync.Once
	binarioDaAPI     string
	erroDoBinario    error
	diretorioBinario string
)

// TestMain constrói uma vez o binário da API e apaga o diretório temporário
// depois que todos os testes terminam.
func TestMain(m *testing.M) {
	codigo := m.Run()
	if diretorioBinario != "" {
		_ = os.RemoveAll(diretorioBinario)
	}
	os.Exit(codigo)
}

// compilarAPI constrói o binário a partir do próprio pacote cmd/api, que é o
// mesmo ponto de entrada da operação. O teste roda com o diretório do pacote
// como diretório de trabalho, como em qualquer `go test`.
func compilarAPI(t testing.TB) string {
	t.Helper()

	construirBinario.Do(func() {
		diretorio, err := os.MkdirTemp("", "siena-api-seed-")
		if err != nil {
			erroDoBinario = fmt.Errorf("criar o diretório do binário da API: %w", err)
			return
		}
		diretorioBinario = diretorio

		nome := "api"
		if runtime.GOOS == "windows" {
			nome += ".exe"
		}
		destino := filepath.Join(diretorio, nome)

		cmd := exec.Command("go", "build", "-o", destino, ".")
		if saida, err := cmd.CombinedOutput(); err != nil {
			erroDoBinario = fmt.Errorf("compilar a API: %w (saída: %s)", err, saida)
			return
		}
		binarioDaAPI = destino
	})
	if erroDoBinario != nil {
		t.Fatalf("%v", erroDoBinario)
	}
	return binarioDaAPI
}

func novoAmbienteDoSeed(t *testing.T) *ambienteDoSeed {
	t.Helper()

	binario := compilarAPI(t)

	url := dbtest.New(t)
	pool, err := db.Abrir(t.Context(), url)
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWebDoSeed, false)
	roteador := httpapi.NovoRoteadorComSessao(
		slog.New(slog.NewJSONHandler(io.Discard, nil)),
		func(context.Context) error { return nil },
		sessoes,
	)

	mux := http.NewServeMux()
	// Só a rota administrativa é montada pelo harness; a proteção é a mesma
	// que 3.2 aplica às operações reais de B02. As demais rotas são as do app.
	mux.Handle("GET "+caminhoAdminDeTeste, sessoes.Carregar(httpapi.ExigirAdmin(sessoes, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte(marcadorDoAdmin))
	}))))
	mux.Handle("/", roteador)

	return &ambienteDoSeed{
		pool:     pool,
		url:      url,
		binario:  binario,
		servidor: mux,
	}
}

// ambienteDaOperacao devolve o ambiente herdado sem as variáveis que o seed
// lê, para que só os valores sintéticos do teste cheguem ao processo.
func ambienteDaOperacao(url, identificador, senha string) []string {
	trocadas := map[string]struct{}{
		"DATABASE_URL":           {},
		"SIENA_ADMIN_IDENTIFIER": {},
		"SIENA_ADMIN_PASSWORD":   {},
	}

	ambiente := make([]string, 0, len(os.Environ())+3)
	for _, entrada := range os.Environ() {
		nome, _, _ := strings.Cut(entrada, "=")
		if _, trocada := trocadas[strings.ToUpper(nome)]; trocada {
			continue
		}
		ambiente = append(ambiente, entrada)
	}
	return append(ambiente,
		"DATABASE_URL="+url,
		"SIENA_ADMIN_IDENTIFIER="+identificador,
		"SIENA_ADMIN_PASSWORD="+senha,
	)
}

// executarSeed roda `api seed admin` e devolve a saída combinada e o erro de
// saída. Não usa *testing.T para poder ser chamado em goroutine.
func (a *ambienteDoSeed) executarSeed(ctx context.Context, identificador, senha string) (string, error) {
	cmd := exec.CommandContext(ctx, a.binario, "seed", "admin")
	cmd.Env = ambienteDaOperacao(a.url, identificador, senha)

	var saida bytes.Buffer
	cmd.Stdout = &saida
	cmd.Stderr = &saida
	err := cmd.Run()
	return saida.String(), err
}

func (a *ambienteDoSeed) rodarSeed(t *testing.T, identificador, senha string) string {
	t.Helper()

	saida, err := a.executarSeed(t.Context(), identificador, senha)
	if err != nil {
		t.Fatalf("`api seed admin` falhou: %v (saída: %s)", err, saida)
	}
	return saida
}

// contas devolve todas as linhas de users do banco descartável, já com os
// nulos convertidos para vazio.
func (a *ambienteDoSeed) contas(t *testing.T) []contaDoSeed {
	t.Helper()

	linhas, err := a.pool.Query(t.Context(), `
SELECT id::text, role, status,
       COALESCE(email, ''), COALESCE(phone, ''),
       COALESCE(password_hash, ''), session_version
FROM users
ORDER BY created_at, id`)
	if err != nil {
		t.Fatalf("consultar as contas do seed: %v", err)
	}
	defer linhas.Close()

	var contas []contaDoSeed
	for linhas.Next() {
		var conta contaDoSeed
		if err := linhas.Scan(
			&conta.ID, &conta.Papel, &conta.Status,
			&conta.Email, &conta.Telefone, &conta.Hash, &conta.Versao,
		); err != nil {
			t.Fatalf("ler a conta do seed: %v", err)
		}
		contas = append(contas, conta)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler as contas do seed: %v", err)
	}
	return contas
}

func exigirContaUnica(t *testing.T, a *ambienteDoSeed) contaDoSeed {
	t.Helper()

	contas := a.contas(t)
	if len(contas) != 1 {
		t.Fatalf("o seed deixou %d conta(s), quer exatamente 1: %+v", len(contas), contas)
	}
	return contas[0]
}

func exigirSemSegredosNaSaida(t *testing.T, saida string, proibidos ...string) {
	t.Helper()

	for _, proibido := range proibidos {
		if proibido == "" {
			continue
		}
		if strings.Contains(saida, proibido) {
			t.Errorf("a saída do seed expõe %q: %s", proibido, saida)
		}
	}
}

func (a *ambienteDoSeed) enviarLogin(t *testing.T, identificador, senha string) *http.Response {
	t.Helper()

	corpo, err := json.Marshal(map[string]string{
		"identifier": identificador,
		"password":   senha,
	})
	if err != nil {
		t.Fatalf("montar o corpo do login: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, caminhoDoLogin, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWebDoSeed)

	rec := httptest.NewRecorder()
	a.servidor.ServeHTTP(rec, req)
	return rec.Result()
}

func (a *ambienteDoSeed) buscar(t *testing.T, caminho string, cookie *http.Cookie) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodGet, caminho, nil)
	if cookie != nil {
		req.AddCookie(cookie)
	}

	rec := httptest.NewRecorder()
	a.servidor.ServeHTTP(rec, req)
	return rec.Result()
}

func decodificarEstado(t *testing.T, resp *http.Response) estadoDaConta {
	t.Helper()

	corpo, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler o estado da conta: %v", err)
	}
	var estado estadoDaConta
	if err := json.Unmarshal(corpo, &estado); err != nil {
		t.Fatalf("estado da conta não é JSON da API: %v (corpo: %s)", err, corpo)
	}
	return estado
}

func cookieDaResposta(resp *http.Response, nome string) *http.Cookie {
	for _, cookie := range resp.Cookies() {
		if cookie.Name == nome {
			return cookie
		}
	}
	return nil
}

// exigirLoginAdmin percorre o caminho real da conta criada pelo seed: login por
// senha, consulta de sessão pelo Next e a proteção administrativa de 3.2.
func (a *ambienteDoSeed) exigirLoginAdmin(t *testing.T, identificador, senha string) {
	t.Helper()

	resp := a.enviarLogin(t, identificador, senha)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		corpo, _ := io.ReadAll(resp.Body)
		t.Fatalf("login da conta criada pelo seed: status = %d, quer %d (corpo: %s)", resp.StatusCode, http.StatusOK, corpo)
	}
	estado := decodificarEstado(t, resp)
	if estado.UsuarioID == "" || estado.Papel != "admin" || estado.Status != "active" {
		t.Fatalf("estado do login = %+v, quer admin ativo com user_id", estado)
	}

	cookie := cookieDaResposta(resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("o login da conta criada pelo seed não emitiu o cookie %q", nomeDoCookie)
	}

	respSessao := a.buscar(t, caminhoDaSessao, cookie)
	defer respSessao.Body.Close()
	if respSessao.StatusCode != http.StatusOK {
		corpo, _ := io.ReadAll(respSessao.Body)
		t.Fatalf("a sessão emitida pelo login: status = %d, quer %d (corpo: %s)", respSessao.StatusCode, http.StatusOK, corpo)
	}
	if estadoDaSessao := decodificarEstado(t, respSessao); estadoDaSessao != estado {
		t.Errorf("a sessão consultada = %+v, quer o estado do login %+v", estadoDaSessao, estado)
	}

	respAdmin := a.buscar(t, caminhoAdminDeTeste, cookie)
	defer respAdmin.Body.Close()
	if respAdmin.StatusCode != http.StatusOK {
		corpo, _ := io.ReadAll(respAdmin.Body)
		t.Fatalf("a conta criada pelo seed não alcançou a proteção administrativa: status = %d, quer %d (corpo: %s)", respAdmin.StatusCode, http.StatusOK, corpo)
	}
	corpoAdmin, err := io.ReadAll(respAdmin.Body)
	if err != nil {
		t.Fatalf("ler a resposta administrativa: %v", err)
	}
	if !strings.Contains(string(corpoAdmin), marcadorDoAdmin) {
		t.Errorf("a conta criada pelo seed não chegou ao handler administrativo: %s", corpoAdmin)
	}
}

func TestAdminSeedCriaContaEConcedeLogin(t *testing.T) {
	casos := []struct {
		nome          string
		identificador string
		email         string
		telefone      string
	}{
		{
			nome:          "e-mail com maiúsculas e espaços",
			identificador: "  Seed.Admin@Siena.Invalid  ",
			email:         "seed.admin@siena.invalid",
		},
		{
			nome:          "telefone no formato brasileiro",
			identificador: "(51) 99812-4407",
			telefone:      "+5551998124407",
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbienteDoSeed(t)

			saida := a.rodarSeed(t, caso.identificador, senhaDoAdminSeed)
			exigirSemSegredosNaSaida(t, saida, senhaDoAdminSeed)

			conta := exigirContaUnica(t, a)
			if conta.Papel != "admin" {
				t.Errorf("role = %q, quer %q", conta.Papel, "admin")
			}
			if conta.Status != "active" {
				t.Errorf("status = %q, quer %q", conta.Status, "active")
			}
			if conta.Email != caso.email {
				t.Errorf("email = %q, quer %q", conta.Email, caso.email)
			}
			if conta.Telefone != caso.telefone {
				t.Errorf("phone = %q, quer %q", conta.Telefone, caso.telefone)
			}
			if !strings.HasPrefix(conta.Hash, "$argon2id$") {
				t.Errorf("password_hash = %q, quer o PHC Argon2id do login", conta.Hash)
			}
			if strings.Contains(conta.Hash, senhaDoAdminSeed) {
				t.Errorf("o banco guardou a senha do seed em claro: %q", conta.Hash)
			}
			if !autenticacao.ConferirSenha(senhaDoAdminSeed, conta.Hash) {
				t.Error("o hash gravado pelo seed não confere com a senha fornecida")
			}
			// A operação também não pode imprimir o hash que gravou.
			exigirSemSegredosNaSaida(t, saida, conta.Hash)

			a.exigirLoginAdmin(t, caso.identificador, senhaDoAdminSeed)
		})
	}
}

func TestAdminSeedReexecucaoPreservaConta(t *testing.T) {
	a := novoAmbienteDoSeed(t)

	a.rodarSeed(t, "seed.reexecucao@siena.invalid", senhaDoAdminSeed)
	antes := exigirContaUnica(t, a)

	// A reexecução repete a operação com outra senha no ambiente. O seed não
	// pode redefinir a conta existente: idempotência preserva o hash original.
	const outraSenha = "Siena@2030"
	saida := a.rodarSeed(t, "seed.reexecucao@siena.invalid", outraSenha)
	exigirSemSegredosNaSaida(t, saida, senhaDoAdminSeed, outraSenha, antes.Hash)

	depois := exigirContaUnica(t, a)
	if depois != antes {
		t.Fatalf("a reexecução alterou a conta existente: %+v -> %+v", antes, depois)
	}

	// A conta continua entrando com a senha original.
	a.exigirLoginAdmin(t, "seed.reexecucao@siena.invalid", senhaDoAdminSeed)

	// E a senha fornecida só na reexecução não foi adotada.
	resp := a.enviarLogin(t, "seed.reexecucao@siena.invalid", outraSenha)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("login com a senha da reexecução: status = %d, quer %d", resp.StatusCode, http.StatusUnauthorized)
	}
	if cookie := cookieDaResposta(resp, nomeDoCookie); cookie != nil {
		t.Errorf("a senha da reexecução abriu sessão; o seed redefiniu a conta existente")
	}
}

func TestAdminSeedConflitaComIdentidadeExistente(t *testing.T) {
	a := novoAmbienteDoSeed(t)

	const (
		emailDoAtleta = "seed.conflito@siena.invalid"
		senhaDoAtleta = "Atleta@2026"
	)
	hashDoAtleta, err := autenticacao.GerarHashDeSenha(senhaDoAtleta)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética existente: %v", err)
	}
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, $2, 'athlete', 'active')`, emailDoAtleta, hashDoAtleta); err != nil {
		t.Fatalf("criar a conta sintética que ocupa a identidade: %v", err)
	}
	atleta := exigirContaUnica(t, a)

	saida, err := a.executarSeed(t.Context(), emailDoAtleta, senhaDoAdminSeed)
	if err == nil {
		t.Fatalf("`api seed admin` aceitou uma identidade já cadastrada: %s", saida)
	}
	// Erro genérico: não repete a identidade, a senha nem o hash existente.
	exigirSemSegredosNaSaida(t, saida, emailDoAtleta, senhaDoAdminSeed, senhaDoAtleta, hashDoAtleta)

	// O erro do conflito não pode ser de infraestrutura: a mesma operação
	// continua criando o admin para outra identidade no mesmo banco.
	const emailDoControle = "seed.controle@siena.invalid"
	saidaControle := a.rodarSeed(t, emailDoControle, senhaDoAdminSeed)
	exigirSemSegredosNaSaida(t, saidaControle, senhaDoAdminSeed)

	contas := a.contas(t)
	if len(contas) != 2 {
		t.Fatalf("o seed deixou %d conta(s) depois do conflito e do controle, quer 2: %+v", len(contas), contas)
	}

	var atletaDepois contaDoSeed
	var admins []contaDoSeed
	for _, conta := range contas {
		if conta.ID == atleta.ID {
			atletaDepois = conta
		}
		if conta.Papel == "admin" {
			admins = append(admins, conta)
		}
	}
	if atletaDepois != atleta {
		t.Errorf("o conflito alterou a conta existente: %+v -> %+v", atleta, atletaDepois)
	}
	if len(admins) != 1 {
		t.Fatalf("o seed deixou %d admin(s), quer só o do controle: %+v", len(admins), admins)
	}
	if admins[0].Email != emailDoControle || admins[0].Status != "active" {
		t.Errorf("admin do controle = %+v, quer %q ativo", admins[0], emailDoControle)
	}
}

func TestAdminSeedExecucaoConcorrente(t *testing.T) {
	a := novoAmbienteDoSeed(t)

	identidades := []string{
		"seed.corrida.a@siena.invalid",
		"seed.corrida.b@siena.invalid",
	}

	// As duas operações partem juntas, como dois provisionamentos disparados ao
	// mesmo tempo contra o mesmo banco.
	ctx := t.Context()
	saidas := make([]string, len(identidades))
	erros := make([]error, len(identidades))
	var grupo sync.WaitGroup
	for i := range identidades {
		grupo.Add(1)
		go func(i int) {
			defer grupo.Done()
			saidas[i], erros[i] = a.executarSeed(ctx, identidades[i], senhaDoAdminSeed)
		}(i)
	}
	grupo.Wait()

	sucessos := 0
	for i := range identidades {
		if erros[i] == nil {
			sucessos++
		}
		exigirSemSegredosNaSaida(t, saidas[i], senhaDoAdminSeed)
		if erros[i] != nil && strings.TrimSpace(saidas[i]) == "" {
			t.Fatalf("seed concorrente %q falhou sem mensagem: %v", identidades[i], erros[i])
		}
	}
	if sucessos == 0 {
		t.Fatalf("as duas execuções concorrentes falharam: %q -> %v; %q -> %v",
			identidades[0], erros[0], identidades[1], erros[1])
	}

	conta := exigirContaUnica(t, a)
	if conta.Papel != "admin" || conta.Status != "active" {
		t.Fatalf("conta resultante da corrida = %+v, quer admin ativo", conta)
	}
	if conta.Email != identidades[0] && conta.Email != identidades[1] {
		t.Fatalf("admin da corrida = %q, quer uma das identidades %v", conta.Email, identidades)
	}
	for _, identidade := range identidades {
		if identidade == conta.Email {
			continue
		}
		var existe bool
		if err := a.pool.QueryRow(t.Context(), `SELECT EXISTS (SELECT 1 FROM users WHERE email = $1)`, identidade).Scan(&existe); err != nil {
			t.Fatalf("conferir a identidade perdedora %q: %v", identidade, err)
		}
		if existe {
			t.Errorf("a execução concorrente criou conta extra para %q", identidade)
		}
	}

	// A identidade perdedora pode ser provisionada depois: com um admin já
	// existente, a repetição é sucesso idempotente e não altera a conta.
	perdedora := identidades[0]
	if conta.Email == identidades[0] {
		perdedora = identidades[1]
	}
	saida := a.rodarSeed(t, perdedora, senhaDoAdminSeed)
	exigirSemSegredosNaSaida(t, saida, senhaDoAdminSeed)

	if depois := exigirContaUnica(t, a); depois != conta {
		t.Fatalf("a repetição depois da corrida alterou a conta: %+v -> %+v", conta, depois)
	}
	a.exigirLoginAdmin(t, conta.Email, senhaDoAdminSeed)
}
