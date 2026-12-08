package httpapi_test

// Regressão defensiva do achado Web Push 1: a identidade é carregada pelo
// ExigirAtletaDePush e a mutação acontece depois. Se a sessão expirar, a versão
// mudar ou a conta for recusada nesse intervalo, o handler não pode gravar uma
// inscrição ativa baseado no estado antigo. A invalidação do teste roda na
// primeira leitura do corpo, portanto é determinística: já aconteceu depois da
// carga da identidade e antes de Servico.Inscrever, sem corrida temporal. O
// mesmo ponto cobre o logout explícito: uma ativação pendente não pode deixar
// inscrição ativa para o vínculo da sessão encerrada.
//
// Nenhum serviço externo é consultado: o endpoint usa o host reservado
// .invalid, cuja resolução falha e é tolerada pela validação do handler.

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

// corpoComGancho executa a invalidação no primeiro Read. O handler lê o JSON
// depois de ExigirAtletaDePush ter carregado a identidade e antes de chamar o
// serviço de persistência.
type corpoComGancho struct {
	leitor *bytes.Reader
	gancho func()
}

func (c *corpoComGancho) Read(p []byte) (int, error) {
	if c.gancho != nil {
		c.gancho()
		c.gancho = nil
	}
	return c.leitor.Read(p)
}

func (c *corpoComGancho) Close() error { return nil }

func TestPushNaoInscreveComSessaoInvalidadaAntesDaMutacao(t *testing.T) {
	casos := []struct {
		nome         string
		slug         string
		sql          string
		comArgumento bool
	}{
		{
			nome: "sessão expirada",
			slug: "expirada",
			sql:  `UPDATE sessions SET expiry = now() - interval '1 hour'`,
		},
		{
			nome:         "versão da sessão alterada",
			slug:         "versao",
			sql:          `UPDATE users SET session_version = session_version + 1, updated_at = now() WHERE id = $1::uuid`,
			comArgumento: true,
		},
		{
			nome:         "conta recusada",
			slug:         "recusada",
			sql:          `UPDATE users SET status = 'rejected', updated_at = now() WHERE id = $1::uuid`,
			comArgumento: true,
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbienteDePushHTTP(t, true)
			atleta := criarAtletaPushHTTP(t, a.pool,
				"push.http.sessao.invalida."+caso.slug+"@siena.invalid", "active")
			cookie := a.abrirSessaoPush(t, atleta)

			endpoint := "https://push.exemplo.invalid/envio/sessao-invalida-" + caso.slug
			corpo := corpoPadraoDeInscricao(t, endpoint, true)
			req := httptest.NewRequest(http.MethodPut, caminhoPushSubscription, nil)
			req.Body = &corpoComGancho{
				leitor: bytes.NewReader(corpo),
				gancho: func() {
					var err error
					if caso.comArgumento {
						_, err = a.pool.Exec(t.Context(), caso.sql, atleta.ID)
					} else {
						_, err = a.pool.Exec(t.Context(), caso.sql)
					}
					if err != nil {
						t.Errorf("invalidar a sessão no ponto do corpo: %v", err)
					}
				},
			}
			req.ContentLength = int64(len(corpo))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", origemDaWeb)
			req.Header.Set(cabecalhoPushInstalacao, instalacaoA)

			resp := requisicao(t, a.servidor, req, cookie)
			defer resp.Body.Close()

			if resp.StatusCode < http.StatusBadRequest {
				t.Errorf("a mutação respondeu %d com a sessão já inválida; querer erro", resp.StatusCode)
			}
			if ativas := linhasAtivasDaInstalacao(t, a.pool, instalacaoA); len(ativas) != 0 {
				t.Errorf("a sessão invalidada criou %d inscrição(ões) ativa(s)", len(ativas))
			}
		})
	}
}

// contarAtivasDoVinculo consulta com prazo as inscrições ativas do vínculo
// opaco gravado pela aplicação. O vínculo é o dado que o logout usa para
// revogar as inscrições da sessão encerrada.
func contarAtivasDoVinculo(t *testing.T, a *ambienteDePushHTTP, vinculo string) int {
	t.Helper()

	ctx, cancelar := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelar()

	var ativas int
	if err := a.pool.QueryRow(ctx, `
SELECT count(*)
FROM push_subscriptions
WHERE session_binding = $1
  AND status = 'active'`, vinculo).Scan(&ativas); err != nil {
		t.Fatalf("consultar as inscrições ativas do vínculo: %v", err)
	}
	return ativas
}

// TestPushLogoutExplicitoRevogaAtivacaoPendente cobre a coordenação entre a
// ativação e o logout explícito da mesma sessão. O controle positivo ativa
// normalmente uma conta pendente e confirma o vínculo gravado; depois, a
// segunda ativação fica pendente na leitura do corpo, quando a identidade já
// foi carregada e a mutação ainda não aconteceu, enquanto o logout real encerra
// a sessão. Nenhuma inscrição ativa pode sobrar para esse vínculo, inclusive a
// que a ativação pendente tentaria gravar.
//
// A ordenação vem do gancho de leitura e dos canais da fixture, com prazos para
// não prender o teste; não há sleep como evidência. O endpoint sintético usa o
// host reservado .invalid da allowlist de teste, sem servidor externo.
func TestPushLogoutExplicitoRevogaAtivacaoPendente(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atleta := criarAtletaPushHTTP(t, a.pool,
		"push.http.logout.ativacao.pendente@siena.invalid", "pending_approval")
	cookie := a.abrirSessaoPush(t, atleta)

	// Controle positivo: a ativação normal da instalação de controle grava uma
	// inscrição ativa e revela o vínculo que o logout precisa revogar.
	endpointDeControle := "https://push.exemplo.invalid/envio/controle-logout"
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointDeControle, true), origemDaWeb, cookie, instalacaoB),
		true)
	ativaDeControle := exigirInscricaoAtiva(t, a.pool, instalacaoB, atleta.ID, endpointDeControle)
	vinculo := vinculoDaInscricao(t, ativaDeControle)
	if ativas := contarAtivasDoVinculo(t, a, vinculo); ativas != 1 {
		t.Fatalf("controle positivo deixou %d inscrição(ões) ativa(s) para o vínculo; querer 1", ativas)
	}

	// A ativação da outra instalação para na leitura do corpo, depois da carga
	// da identidade e antes de Servico.Inscrever. O teste principal encerra a
	// sessão pelo fluxo real nesse intervalo e só então libera a mutação.
	endpointDaCorrida := "https://push.exemplo.invalid/envio/logout-ativacao-pendente"
	corpo := corpoPadraoDeInscricao(t, endpointDaCorrida, true)
	identidadeCarregada := make(chan struct{})
	logoutConcluido := make(chan struct{})
	var liberarUmaVez sync.Once
	liberarAtivacao := func() { liberarUmaVez.Do(func() { close(logoutConcluido) }) }
	defer liberarAtivacao()
	req := httptest.NewRequest(http.MethodPut, caminhoPushSubscription, nil)
	req.Body = &corpoComGancho{
		leitor: bytes.NewReader(corpo),
		gancho: func() {
			close(identidadeCarregada)
			select {
			case <-logoutConcluido:
			case <-time.After(10 * time.Second):
			}
		},
	}
	req.ContentLength = int64(len(corpo))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	req.Header.Set(cabecalhoPushInstalacao, instalacaoA)

	respostas := make(chan *http.Response, 1)
	go func() {
		respostas <- requisicao(t, a.servidor, req, cookie)
	}()

	select {
	case <-identidadeCarregada:
	case <-time.After(10 * time.Second):
		t.Fatal("a ativação pendente não chegou à leitura do corpo")
	}

	respLogout := enviar(t, a.servidor, caminhoDoLogout, nil, origemDaWeb, cookie)
	exigirStatus(t, respLogout, http.StatusNoContent)
	exigirSemCache(t, respLogout)
	liberarAtivacao()

	var respAtivacao *http.Response
	select {
	case respAtivacao = <-respostas:
	case <-time.After(10 * time.Second):
		t.Fatal("a ativação pendente não terminou depois do logout")
	}
	defer respAtivacao.Body.Close()

	if respAtivacao.StatusCode < http.StatusBadRequest {
		t.Errorf("a ativação respondeu %d com a sessão já encerrada; querer erro",
			respAtivacao.StatusCode)
	}
	if ativas := contarAtivasDoVinculo(t, a, vinculo); ativas != 0 {
		t.Errorf("a sessão encerrada deixou %d inscrição(ões) ativa(s) para o vínculo", ativas)
	}
	exigirSemInscricaoAtiva(t, a.pool, instalacaoA)
	exigirSemInscricaoAtiva(t, a.pool, instalacaoB)

	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusUnauthorized)
}
