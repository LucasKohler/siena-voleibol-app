//go:build contrato13

package httpapi_test

// Contrato 1.3 (cobertura-e2e-integral) — recuperação assistida (A20) na
// fronteira exata do acesso temporário, sobre o roteador real e o relógio
// já injetável de autenticacao.Sessoes (ComRelogio). Congela para a 1.4, sem
// alterar as asserções depois, a semântica EXCLUSIVA do limite:
//
//   - o acesso vale somente enquanto agora < expires_at (que é emissão +
//     30 minutos exatos, conferido por exigirAcesso);
//   - em expires_at − 1s a troca acontece e persiste (nova senha, versão de
//     sessão +1, acesso consumido uma única vez);
//   - no instante EXATO de expires_at e um segundo depois a troca é
//     recusada com 410 recovery_invalid, sem gravar senha, sem avançar a
//     versão e SEM consumir o acesso — a prova é que, recuado o relógio ao
//     último segundo válido, o MESMO acesso troca a senha (a recusa não
//     deixou efeito persistido algum).
//
// Seleção explícita (a suíte padrão, sem a tag, nem compila este arquivo e
// segue verde antes da 1.4):
//
//	go test -tags contrato13 ./internal/httpapi/ -run TestContrato13Recuperacao -count=1 -v
//
// (a partir de api/, com SIENA_TEST_DATABASE_URL apontando para o
// PostgreSQL de teste; via dbtest, como os demais testes de banco).

import (
	"net/http"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

// TestContrato13RecuperacaoLimiteExclusivoSemConsumirNaRecusa fixa o antes,
// o limite e o depois do acesso de A20 com persistência observável na conta.
func TestContrato13RecuperacaoLimiteExclusivoSemConsumirNaRecusa(t *testing.T) {
	const senhaContrato13A = "Contrato13!A1"

	a := novaRecuperacao(t)
	admin := a.entrar(t, "recuperacao.admin@siena.invalid")
	antes := a.conta(t, a.ativo.ID)
	versaoAntes := antes.Versao
	hashAntes := ""
	if antes.Hash != nil {
		hashAntes = *antes.Hash
	}

	// Emissão em T0: expires_at é exatamente T0 + 30 minutos (exigirAcesso).
	acesso, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	token := tokenDoAcesso(t, acesso)
	expiraEm := a.agora.Add(validadeDoAcessoDeRecuperacao)

	exigirContaPreservadaContrato13 := func(motivo string) {
		t.Helper()
		depois := a.conta(t, a.ativo.ID)
		hashDepois := ""
		if depois.Hash != nil {
			hashDepois = *depois.Hash
		}
		if hashDepois != hashAntes || depois.Versao != versaoAntes {
			t.Fatalf("%s: a conta mudou após a troca recusada (versão %d → %d, hash igual=%v); quer preservação integral",
				motivo, versaoAntes, depois.Versao, hashDepois == hashAntes)
		}
	}

	// NO LIMITE EXATO (agora == expires_at): exclusivo, recusa sem efeito.
	a.agora = expiraEm
	exigirErroDoCadastro(t, a.definirSenha(t, token, senhaContrato13A, origemDaWeb),
		http.StatusGone, "recovery_invalid")
	exigirContaPreservadaContrato13("troca no instante exato do vencimento")

	// DEPOIS (expires_at + 1s): recusada do mesmo jeito, sem efeito.
	a.agora = expiraEm.Add(time.Second)
	exigirErroDoCadastro(t, a.definirSenha(t, token, senhaContrato13A, origemDaWeb),
		http.StatusGone, "recovery_invalid")
	exigirContaPreservadaContrato13("troca um segundo após o vencimento")

	// ANTES (expires_at − 1s): o MESMO acesso, não consumido pelas recusas
	// acima, agora troca — e a persistência é observável na conta e no login.
	a.agora = expiraEm.Add(-time.Second)
	exigirStatus(t, a.definirSenha(t, token, senhaContrato13A, origemDaWeb), http.StatusOK)

	depois := a.conta(t, a.ativo.ID)
	if depois.Versao != versaoAntes+1 {
		t.Fatalf("versão de sessão após a troca em expires_at−1s = %d, quer %d", depois.Versao, versaoAntes+1)
	}
	if depois.Hash == nil || !autenticacao.ConferirSenha(senhaContrato13A, *depois.Hash) {
		t.Fatal("a senha gravada na troca em expires_at−1s não confere a nova senha")
	}

	// A senha anterior morreu; a nova entra (sessão nova, estado persistido).
	exigirErroDoCadastro(t, postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "recuperacao.ativo@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil), http.StatusUnauthorized, "invalid_credentials")
	exigirStatus(t, postJSONComSessao(t, a.servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "recuperacao.ativo@siena.invalid",
		Senha:         senhaContrato13A,
	}, origemDaWeb, nil), http.StatusOK)

	// Segundo ciclo completo sobre o acesso seguinte, para fixar que a
	// semântica é da fronteira e não do primeiro token: no limite exato da
	// segunda emissão recusa sem efeito; um segundo antes troca.
	versaoAposPrimeira := depois.Versao
	acesso2, _ := exigirAcesso(t, a.emitir(t, a.ativo.ID, admin), a.ativo.ID, a.agora)
	token2 := tokenDoAcesso(t, acesso2)
	expiraEm2 := a.agora.Add(validadeDoAcessoDeRecuperacao)

	a.agora = expiraEm2
	exigirErroDoCadastro(t, a.definirSenha(t, token2, senhaNovaDeTeste, origemDaWeb),
		http.StatusGone, "recovery_invalid")
	if atual := a.conta(t, a.ativo.ID); atual.Versao != versaoAposPrimeira {
		t.Fatalf("a recusa no limite da segunda emissão avançou a versão para %d, quer %d preservada",
			atual.Versao, versaoAposPrimeira)
	}

	a.agora = expiraEm2.Add(-time.Second)
	exigirStatus(t, a.definirSenha(t, token2, senhaNovaDeTeste, origemDaWeb), http.StatusOK)
	if atual := a.conta(t, a.ativo.ID); atual.Versao != versaoAposPrimeira+1 ||
		atual.Hash == nil || !autenticacao.ConferirSenha(senhaNovaDeTeste, *atual.Hash) {
		t.Fatalf("a troca em expires_at−1s da segunda emissão não persistiu: versão=%d", atual.Versao)
	}
}
