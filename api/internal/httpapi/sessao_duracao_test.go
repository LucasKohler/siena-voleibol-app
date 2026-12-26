package httpapi_test

// Duração da sessão (spec autenticacao do change servidor-sob-demanda): conta
// autenticada, de qualquer papel, vale 30 dias a partir da entrada e sobrevive
// ao fechamento do navegador; sessão sem conta confirmada segue em 24 horas e
// termina com o navegador.

import (
	"net/http"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	duracaoDaConta    = 30 * 24 * time.Hour
	duracaoDoRascunho = 24 * time.Hour
	folgaDoRelogio    = 2 * time.Minute
)

// exigirPrazoNoBanco confere a validade da única sessão gravada.
func exigirPrazoNoBanco(t *testing.T, pool *pgxpool.Pool, quer time.Duration) {
	t.Helper()

	var total int
	var restante float64
	if err := pool.QueryRow(t.Context(), `
SELECT count(*), COALESCE(max(EXTRACT(EPOCH FROM expiry - now())), 0)::float8
FROM sessions`).Scan(&total, &restante); err != nil {
		t.Fatalf("ler a validade da sessão: %v", err)
	}
	if total != 1 {
		t.Fatalf("sessões gravadas = %d, quer 1", total)
	}
	exigirPerto(t, "validade no servidor", time.Duration(restante*float64(time.Second)), quer)
}

func exigirPerto(t *testing.T, rotulo string, veio, quer time.Duration) {
	t.Helper()
	if diferenca := (veio - quer).Abs(); diferenca > folgaDoRelogio {
		t.Errorf("%s = %v, quer %v", rotulo, veio, quer)
	}
}

func exigirCookiePersistente(t *testing.T, cookie *http.Cookie) {
	t.Helper()
	if cookie == nil {
		t.Fatal("a entrada não emitiu o cookie da sessão")
	}
	exigirPerto(t, "Max-Age do cookie", time.Duration(cookie.MaxAge)*time.Second, duracaoDaConta)
	exigirPerto(t, "Expires do cookie", time.Until(cookie.Expires), duracaoDaConta)
}

func exigirCookieDoNavegador(t *testing.T, cookie *http.Cookie) {
	t.Helper()
	if cookie == nil {
		t.Fatal("a resposta não emitiu o cookie da sessão")
	}
	if cookie.MaxAge != 0 || !cookie.Expires.IsZero() {
		t.Errorf("cookie com validade (Max-Age %d, Expires %v); quer cookie de sessão do navegador", cookie.MaxAge, cookie.Expires)
	}
}

func TestSessaoAutenticadaDuraTrintaDiasEmTodosOsPapeis(t *testing.T) {
	for _, papel := range []string{"athlete", "coach", "admin"} {
		t.Run(papel, func(t *testing.T) {
			a := novoAmbienteDeSessao(t, true)
			conta := criarConta(t, a.pool, "duracao."+papel+"@siena.invalid", papel, "active")

			cookie := abrirSessao(t, a, conta)

			exigirAtributosDoCookie(t, cookie, true)
			exigirCookiePersistente(t, cookie)
			exigirPrazoNoBanco(t, a.pool, duracaoDaConta)
		})
	}
}

func TestSessaoAutenticadaVenceNoPrazoENaoSeRenovaComOUso(t *testing.T) {
	a := novoAmbienteDeSessao(t, false)
	cookie := abrirSessao(t, a, a.atleta)

	var antes, depois time.Time
	lerValidade := func(destino *time.Time) {
		t.Helper()
		if err := a.pool.QueryRow(t.Context(), `SELECT expiry FROM sessions`).Scan(destino); err != nil {
			t.Fatalf("ler a validade: %v", err)
		}
	}
	lerValidade(&antes)
	for range 3 {
		resp := buscar(t, a.servidor, caminhoDaSessao, cookie)
		exigirStatus(t, resp, http.StatusOK)
		if novo := cookieDaResposta(t, resp, nomeDoCookie); novo != nil {
			t.Error("uma leitura reemitiu o cookie da sessão")
		}
	}
	lerValidade(&depois)
	if !antes.Equal(depois) {
		t.Errorf("o uso mudou a validade de %v para %v", antes, depois)
	}

	if _, err := a.pool.Exec(t.Context(), `UPDATE sessions SET expiry = now() - interval '1 second'`); err != nil {
		t.Fatalf("vencer a sessão: %v", err)
	}
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusUnauthorized)
}

func TestSessaoDeTrintaDiasERevogadaAntesDoPrazo(t *testing.T) {
	a := novoAmbienteDeSessao(t, false)
	cookie := abrirSessao(t, a, a.atleta)
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusOK)

	// Recusa, reclassificação e troca de senha sobem a versão da conta.
	a.avancarVersao(t, &a.atleta)

	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusUnauthorized)
}

// O rascunho de A03 pode nascer na mesma sessão que já teve uma conta com 30
// dias (aqui, revogada). A renovação do token preserva os valores da sessão, e
// a validade longa não pode vazar para o visitante.
func TestRascunhoDeCadastroSegueEmVinteEQuatroHoras(t *testing.T) {
	form := url.Values{"usuario": {"rascunho"}}
	casos := map[string]func(*testing.T, *ambienteDeSessao) *http.Cookie{
		"visitante novo": func(*testing.T, *ambienteDeSessao) *http.Cookie { return nil },
		"depois de uma conta": func(t *testing.T, a *ambienteDeSessao) *http.Cookie {
			return abrirSessao(t, a, a.atleta)
		},
	}
	for nome, preparar := range casos {
		t.Run(nome, func(t *testing.T) {
			a := novoAmbienteDeSessao(t, false)
			anterior := preparar(t, a)

			resp := enviar(t, a.servidor, caminhoDoRascunhoDeTeste, form, origemDaWeb, anterior)
			exigirStatus(t, resp, http.StatusNoContent)

			exigirCookieDoNavegador(t, cookieDaResposta(t, resp, nomeDoCookie))
			exigirPrazoNoBanco(t, a.pool, duracaoDoRascunho)
		})
	}
}

func TestLimparVencidasApagaSoSessoesVencidas(t *testing.T) {
	a := novoAmbienteDeSessao(t, false)
	valida := abrirSessao(t, a, a.atleta)
	for i := range 3 {
		if _, err := a.pool.Exec(t.Context(), `
INSERT INTO sessions (token, data, expiry) VALUES ($1, ''::bytea, now() - interval '1 minute')`,
			"vencida-"+strconv.Itoa(i)); err != nil {
			t.Fatalf("semear a sessão vencida: %v", err)
		}
	}

	apagadas, err := a.sessoes.LimparVencidas(t.Context())
	if err != nil {
		t.Fatalf("limpar as sessões vencidas: %v", err)
	}
	if apagadas != 3 {
		t.Errorf("sessões apagadas = %d, quer 3", apagadas)
	}
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, valida), http.StatusOK)

	if repetida, err := a.sessoes.LimparVencidas(t.Context()); err != nil || repetida != 0 {
		t.Errorf("repetir a limpeza devolveu %d, %v; quer 0, nil", repetida, err)
	}
}
