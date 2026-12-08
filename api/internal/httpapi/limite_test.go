package httpapi_test

// Testes do requisito "Limite de tentativas com recuperação automática" (spec
// autenticacao) e de D3: janela móvel de quinze minutos, pausa de um minuto na
// décima falha, espera progressiva até o teto de quinze minutos, contador
// compartilhado pelos identificadores da conta, decisão serializada no
// PostgreSQL, `Retry-After` inteiro em segundos (arredondado para cima),
// prazo mantido durante a pausa e reset após login válido ou após trinta
// minutos sem nova falha.
//
// O contrato mínimo usado aqui e esperado de 5.2 é:
//
//   - autenticacao.ComRelogio(agora func() time.Time) OpcaoDeSessao e
//     NovasSessoes(pool, origemWeb, seguro, opcoes ...OpcaoDeSessao), com
//     time.Now como padrão; o relógio injetado governa a janela, a pausa e a
//     gravação das falhas, sem depender de espera real;
//   - a décima falha da conta em quinze minutos responde 429 com o cabeçalho
//     Retry-After e inicia a pausa de sessenta segundos; a nona falha continua
//     respondendo 401;
//   - durante a pausa toda tentativa de senha responde 429 com o tempo
//     restante arredondado para cima, sem conferir a senha, sem emitir cookie e
//     sem alterar a data de liberação;
//   - a primeira falha depois de uma pausa dobra a espera (120, 240, 480 e
//     900 segundos, mantendo 900 no teto); trinta minutos sem nova falha
//     encerram a progressão;
//   - um login válido depois da pausa zera o contador e a progressão;
//   - e-mail e telefone da mesma conta usam o mesmo contador; identificadores
//     desconhecidos usam uma contagem transitória pela forma normalizada.
//
// A rota, a conta, o banco e o roteador são os reais do app no ambiente
// descartável de teste; todos os dados são sintéticos.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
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
	emailDaContaDeLimite = "limite.login@siena.invalid"
	emailDesconhecido    = "limite.desconhecido@siena.invalid"
	outroTelefone        = "+5551998124408"
	senhaIncorreta       = "Siena@2027"
)

// relogioDeTeste é o relógio controlável entregue ao servidor de sessões. Os
// testes avançam o tempo explicitamente; nenhuma espera real é usada.
type relogioDeTeste struct {
	mu    sync.Mutex
	agora time.Time
}

func novoRelogioDeTeste() *relogioDeTeste {
	return &relogioDeTeste{
		agora: time.Date(2026, time.December, 7, 12, 0, 0, 0, time.UTC),
	}
}

func (r *relogioDeTeste) Agora() time.Time {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.agora
}

func (r *relogioDeTeste) Avancar(duracao time.Duration) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.agora = r.agora.Add(duracao)
}

// ambienteDeLimite reúne o roteador real, o banco descartável, a conta
// sintética com e-mail e telefone e o relógio controlável.
type ambienteDeLimite struct {
	servidor http.Handler
	pool     *pgxpool.Pool
	relogio  *relogioDeTeste
	conta    contaSintetica
}

func novoAmbienteDeLimite(t *testing.T) *ambienteDeLimite {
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

	// A mesma conta tem os dois identificadores: a décima falha por qualquer
	// um deles pausa o login por senha da conta.
	conta := criarContaDeLogin(t, pool, emailDaContaDeLimite, telefoneE164, "athlete", "active", hash)
	criarContaDeLogin(t, pool, "limite.outra@siena.invalid", outroTelefone, "athlete", "active", hash)

	relogio := novoRelogioDeTeste()
	sessoes := autenticacao.NovasSessoes(
		pool,
		origemDaWeb,
		false,
		autenticacao.ComRelogio(relogio.Agora),
	)

	return &ambienteDeLimite{
		servidor: httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes),
		pool:     pool,
		relogio:  relogio,
		conta:    conta,
	}
}

// reiniciar monta um novo gerenciador de sessões e roteador sobre o mesmo banco
// e o mesmo relógio. A contagem e a pausa precisam sobreviver à troca de
// instância do servidor, pois D3 exige persistência no PostgreSQL.
func (a *ambienteDeLimite) reiniciar(t *testing.T) {
	t.Helper()

	sessoes := autenticacao.NovasSessoes(
		a.pool,
		origemDaWeb,
		false,
		autenticacao.ComRelogio(a.relogio.Agora),
	)
	a.servidor = httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)
}

// entrar envia a submissão de A02 pela origem do app, como o navegador.
func (a *ambienteDeLimite) entrar(t *testing.T, identificador, senha string) *http.Response {
	t.Helper()

	corpo, err := json.Marshal(pedidoDeLogin{Identificador: identificador, Senha: senha})
	if err != nil {
		t.Fatalf("montar o corpo do login: %v", err)
	}
	return enviarJSON(t, a.servidor, caminhoDoLogin, corpo, origemDaWeb)
}

// falhar exige uma falha de credenciais ainda não limitada (401 sem cookie).
func (a *ambienteDeLimite) falhar(t *testing.T, identificador string) {
	t.Helper()
	exigirFalhaDeCredenciais(t, a.entrar(t, identificador, senhaIncorreta))
}

func exigirFalhaDeCredenciais(t *testing.T, resp *http.Response) {
	t.Helper()

	exigirStatus(t, resp, http.StatusUnauthorized)
	exigirSemCache(t, resp)
	if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
		t.Errorf("a falha de credenciais emitiu o cookie %q", nomeDoCookie)
	}
}

// exigirPausaComRetryAfter exige o 429 da pausa, sem sessão e com o
// Retry-After inteiro em segundos indicado.
func exigirPausaComRetryAfter(t *testing.T, resp *http.Response, segundosEsperados int) {
	t.Helper()

	if resp == nil {
		t.Fatal("nenhuma resposta 429 foi devolvida")
	}
	exigirStatus(t, resp, http.StatusTooManyRequests)
	exigirSemCache(t, resp)
	if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie != nil {
		t.Errorf("a resposta 429 emitiu o cookie %q", nomeDoCookie)
	}

	cabecalho := resp.Header.Get("Retry-After")
	segundos, err := strconv.Atoi(cabecalho)
	if err != nil {
		t.Fatalf("Retry-After = %q, quer segundos inteiros", cabecalho)
	}
	if segundos != segundosEsperados {
		t.Errorf("Retry-After = %d, quer %d", segundos, segundosEsperados)
	}
}

// TestLimiteCompartilhadoEntreIdentificadores cobre o cenário "Limite
// compartilhado entre identificadores da conta", as tentativas durante a
// pausa, o arredondamento do Retry-After e o reset pelo login válido.
func TestLimiteCompartilhadoEntreIdentificadores(t *testing.T) {
	a := novoAmbienteDeLimite(t)

	// Nove falhas pelo telefone e a décima pelo e-mail da mesma conta. A nova
	// instância do servidor antes da décima prova que a contagem veio do
	// PostgreSQL.
	for i := 0; i < 9; i++ {
		a.falhar(t, telefoneE164)
	}
	a.reiniciar(t)
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaIncorreta), 60)

	// A pausa também sobrevive a uma nova instância. Durante ela a senha não é
	// conferida: até a senha correta recebe 429 e não emite sessão. O prazo
	// também não muda.
	a.reiniciar(t)
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaDeTeste), 60)

	// 29,5 s decorridos: restam 30,5 s, arredondados para cima.
	a.relogio.Avancar(29*time.Second + 500*time.Millisecond)
	exigirPausaComRetryAfter(t, a.entrar(t, telefoneE164, senhaDeTeste), 31)

	// 30 s exatos: restam 30 s.
	a.relogio.Avancar(500 * time.Millisecond)
	exigirPausaComRetryAfter(t, a.entrar(t, telefoneE164, senhaDeTeste), 30)

	// 59,001 s: resta menos de um segundo, apresentado como 1.
	a.relogio.Avancar(29*time.Second + time.Millisecond)
	exigirPausaComRetryAfter(t, a.entrar(t, telefoneE164, senhaDeTeste), 1)

	// A pausa expira sozinha em sessenta segundos; o login válido zera o
	// contador e emite a sessão.
	a.relogio.Avancar(999 * time.Millisecond)
	resp := a.entrar(t, emailDaContaDeLimite, senhaDeTeste)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	exigirEstadoDaConta(t, decodificarEstado(t, resp), a.conta, "athlete", "active")

	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("o login válido depois da pausa não emitiu o cookie %q", nomeDoCookie)
	}
	exigirAtributosDoCookie(t, cookie, false)
	exigirCookieOpaco(t, cookie, a.conta, emailDaContaDeLimite)

	// Contador zerado: uma nova falha começa a contagem do zero e só a décima
	// volta a pausar.
	a.falhar(t, telefoneE164)
	for i := 0; i < 8; i++ {
		a.falhar(t, emailDaContaDeLimite)
	}
	exigirPausaComRetryAfter(t, a.entrar(t, telefoneE164, senhaIncorreta), 60)
}

// TestLimiteLoginValidoZeraContador garante que uma entrada válida antes da
// pausa também zera o contador: nove falhas seguidas de um login correto não
// deixam a conta a uma falha da pausa.
func TestLimiteLoginValidoZeraContador(t *testing.T) {
	a := novoAmbienteDeLimite(t)

	for i := 0; i < 9; i++ {
		a.falhar(t, telefoneE164)
	}

	resp := a.entrar(t, emailDaContaDeLimite, senhaDeTeste)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	exigirEstadoDaConta(t, decodificarEstado(t, resp), a.conta, "athlete", "active")
	if cookie := cookieDaResposta(t, resp, nomeDoCookie); cookie == nil {
		t.Fatalf("o login válido não emitiu o cookie %q", nomeDoCookie)
	}

	// As nove falhas anteriores ao login não podem contar para a nova
	// sequência; a décima falha depois do reset é que pausa a conta.
	for i := 0; i < 9; i++ {
		a.falhar(t, telefoneE164)
	}
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaIncorreta), 60)
}

// TestLimitePorConta garante que a contagem é da conta, não do processo nem de
// um balde global: a pausa de uma conta não afeta outra.
func TestLimitePorConta(t *testing.T) {
	a := novoAmbienteDeLimite(t)

	for i := 0; i < 9; i++ {
		a.falhar(t, telefoneE164)
	}
	for i := 0; i < 8; i++ {
		a.falhar(t, outroTelefone)
	}

	// A décima falha da primeira conta pausa só ela.
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaIncorreta), 60)

	// A outra conta ainda tem oito falhas e registra a nona sem pausa; só a
	// décima dela inicia a própria pausa.
	a.falhar(t, outroTelefone)
	exigirPausaComRetryAfter(t, a.entrar(t, outroTelefone, senhaIncorreta), 60)

	// A pausa da segunda conta não muda a primeira, que segue em pausa.
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaIncorreta), 60)
}

// TestLimiteJanelaMovel garante que falhas anteriores à janela de quinze
// minutos não contam para a décima falha.
func TestLimiteJanelaMovel(t *testing.T) {
	a := novoAmbienteDeLimite(t)

	for i := 0; i < 9; i++ {
		a.falhar(t, telefoneE164)
	}

	// Uma falha depois da janela não pode completar as nove anteriores.
	a.relogio.Avancar(15*time.Minute + time.Second)
	a.falhar(t, emailDaContaDeLimite)

	// As oito falhas seguintes, todas dentro da janela, formam a nona; a
	// décima pausa a conta.
	for i := 0; i < 8; i++ {
		if i%2 == 0 {
			a.falhar(t, telefoneE164)
		} else {
			a.falhar(t, emailDaContaDeLimite)
		}
	}
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaIncorreta), 60)
}

// TestLimiteProgressaoAteTetoEReincio cobre a progressão 120, 240, 480 e 900
// segundos, o teto de quinze minutos e o encerramento da sequência após trinta
// minutos sem nova falha.
func TestLimiteProgressaoAteTetoEReincio(t *testing.T) {
	a := novoAmbienteDeLimite(t)

	for i := 0; i < 9; i++ {
		a.falhar(t, telefoneE164)
	}
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaIncorreta), 60)

	pausaAtual := 60 * time.Second
	for _, espera := range []time.Duration{
		2 * time.Minute,
		4 * time.Minute,
		8 * time.Minute,
		15 * time.Minute,
		15 * time.Minute, // 16 minutos seriam o próximo dobro; o teto é 15.
	} {
		a.relogio.Avancar(pausaAtual + time.Second)
		exigirPausaComRetryAfter(t, a.entrar(t, telefoneE164, senhaIncorreta), int(espera/time.Second))
		pausaAtual = espera
	}

	// Quarenta e cinco minutos depois da última falha: a pausa de quinze
	// minutos expirou e a sequência progressiva já terminou por inatividade.
	a.relogio.Avancar(45 * time.Minute)
	a.falhar(t, telefoneE164)

	// A nova sequência exige dez falhas na janela para voltar a pausar por um
	// minuto; o teto e a progressão anterior não são reaproveitados.
	for i := 0; i < 8; i++ {
		a.falhar(t, emailDaContaDeLimite)
	}
	exigirPausaComRetryAfter(t, a.entrar(t, telefoneE164, senhaIncorreta), 60)
}

// TestLimiteConcorrencia registra duas falhas em paralelo com oito falhas
// recentes e falhas antigas fora da janela. As duas concorrentes contam uma
// vez cada: uma recebe 401 e a outra, a décima, recebe 429. A falha depois da
// pausa prova que as duas foram contadas.
func TestLimiteConcorrencia(t *testing.T) {
	a := novoAmbienteDeLimite(t)

	// Cinco falhas anteriores à janela, que não podem influenciar a decisão.
	for i := 0; i < 5; i++ {
		a.falhar(t, telefoneE164)
	}
	a.relogio.Avancar(16 * time.Minute)

	// Oito falhas dentro da janela, alternando os identificadores da conta.
	for i := 0; i < 8; i++ {
		if i%2 == 0 {
			a.falhar(t, telefoneE164)
		} else {
			a.falhar(t, emailDaContaDeLimite)
		}
	}

	respostas := make(chan *http.Response, 2)
	inicio := make(chan struct{})
	var prontos, espera sync.WaitGroup
	prontos.Add(2)
	espera.Add(2)
	for i := 0; i < 2; i++ {
		identificador := telefoneE164
		if i == 1 {
			identificador = emailDaContaDeLimite
		}

		go func(id string) {
			defer espera.Done()

			prontos.Done()
			<-inicio

			corpo, _ := json.Marshal(pedidoDeLogin{Identificador: id, Senha: senhaIncorreta})
			req := httptest.NewRequest(http.MethodPost, caminhoDoLogin, bytes.NewReader(corpo))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", origemDaWeb)

			gravador := httptest.NewRecorder()
			a.servidor.ServeHTTP(gravador, req)
			respostas <- gravador.Result()
		}(identificador)
	}
	prontos.Wait()
	close(inicio)
	espera.Wait()
	close(respostas)

	status := make([]int, 0, 2)
	respostasColetadas := make([]*http.Response, 0, 2)
	var pausa *http.Response
	for resp := range respostas {
		respostasColetadas = append(respostasColetadas, resp)
		status = append(status, resp.StatusCode)
		if resp.StatusCode == http.StatusTooManyRequests {
			pausa = resp
		}
	}
	slices.Sort(status)
	if !slices.Equal(status, []int{http.StatusUnauthorized, http.StatusTooManyRequests}) {
		t.Fatalf("status das duas falhas concorrentes = %v, quer [401 429]", status)
	}
	exigirPausaComRetryAfter(t, pausa, 60)
	for _, resp := range respostasColetadas {
		resp.Body.Close()
	}

	// Tentativas durante a pausa mantêm o prazo.
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaIncorreta), 60)
	a.relogio.Avancar(30 * time.Second)
	exigirPausaComRetryAfter(t, a.entrar(t, telefoneE164, senhaIncorreta), 30)

	// A primeira falha depois da pausa dobra a espera para dois minutos. Se
	// uma das concorrentes tivesse sido perdida, esta seria apenas a décima
	// falha e a pausa reiniciaria em sessenta segundos.
	a.relogio.Avancar(31 * time.Second)
	exigirPausaComRetryAfter(t, a.entrar(t, emailDaContaDeLimite, senhaIncorreta), 120)
}

// TestLimiteIdentificadorDesconhecido cobre a contagem transitória de D3: a
// forma normalizada compartilha o contador, outro identificador desconhecido
// tem contagem própria e a conta conhecida não é afetada.
func TestLimiteIdentificadorDesconhecido(t *testing.T) {
	a := novoAmbienteDeLimite(t)

	for i := 0; i < 9; i++ {
		identificador := emailDesconhecido
		if i%2 == 1 {
			identificador = "LIMITE.DESCONHECIDO@SIENA.INVALID"
		}
		a.falhar(t, identificador)
	}

	// A conta conhecida tem contador independente do identificador
	// desconhecido.
	a.falhar(t, emailDaContaDeLimite)

	// A décima falha do identificador desconhecido, em outra grafia da mesma
	// forma normalizada, pausa apenas essa contagem transitória.
	exigirPausaComRetryAfter(t, a.entrar(t, "Limite.Desconhecido@Siena.Invalid", senhaIncorreta), 60)
	exigirPausaComRetryAfter(t, a.entrar(t, emailDesconhecido, senhaDeTeste), 60)

	// Outro identificador desconhecido continua livre.
	a.falhar(t, "outro.desconhecido@siena.invalid")

	// Passados mais de trinta minutos, a pausa e a progressão terminaram e as
	// entradas transitórias antigas não contam.
	a.relogio.Avancar(31 * time.Minute)
	a.falhar(t, emailDesconhecido)
	for i := 0; i < 8; i++ {
		a.falhar(t, emailDesconhecido)
	}
	exigirPausaComRetryAfter(t, a.entrar(t, emailDesconhecido, senhaIncorreta), 60)
}
