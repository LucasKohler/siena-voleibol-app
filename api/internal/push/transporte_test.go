package push_test

// Testes do transporte Web Push (spec web-push, "Entrega VAPID e inscrições
// inválidas", e D3). O contrato mínimo esperado de 4.2 é:
//
//   - push.Destino{Endpoint, P256DH, Auth}; push.ValidarDestino(endpoint,
//     provedores) aceita só HTTPS de host da lista, sem credenciais, com
//     endpoint de até 2048 caracteres, e recusa localhost, loopback, IP
//     privado, porta diferente de 443 e host fora da lista.
//   - push.Resultado{Status, Erro, Indeterminado}; os erros sentinela são
//     ErrDestinoInvalido, ErrInscricaoExpirada, ErrEnvioTemporario,
//     ErrInscricaoInvalida, ErrMensagemInvalida e ErrIndisponivel. 404 e 410
//     viram ErrInscricaoExpirada; 408, 429 e 5xx viram ErrEnvioTemporario.
//   - push.Transporte.Enviar(ctx, destino, mensagem, ttl) Resultado e
//     push.NovoTransporteVAPID(cfg, cliente) fornece a implementação VAPID. O
//     cliente injetado é reutilizado, para o teste desviar o transporte HTTP
//     para um provedor simulado em httptest, sem rede real.
//   - a chamada é POST no endpoint, com TTL em segundos, Content-Encoding
//     aes128gcm e Authorization VAPID com JWT (t=) e chave pública (k=). O
//     corpo é cifrado e não contém o tipo nem o ID do treino em claro.
//   - redirecionamento não é seguido e vira ErrDestinoInvalido; estouro de
//     prazo vira Resultado{Indeterminado: true} porque a entrega pode ter
//     chegado ao provedor.
//
// O vermelho esperado antes de 4.2 é a falha de compilação do pacote push,
// ainda ausente, e depois as asserções de resposta do provedor simulado.

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

const (
	provedorDeTeste = "push.exemplo.invalid"
	endpointDeTeste = "https://" + provedorDeTeste + "/envio/abc123"
)

type pedidoAoProvedor struct {
	Metodo     string
	Caminho    string
	Cabecalhos http.Header
	Corpo      []byte
}

type provedorPushSimulado struct {
	servidor *httptest.Server
	endereco string

	resposta int
	bloquear bool

	mu      sync.Mutex
	pedidos []pedidoAoProvedor
}

func novoProvedorPushSimulado(t *testing.T, resposta int) *provedorPushSimulado {
	t.Helper()

	p := &provedorPushSimulado{resposta: resposta}
	p.servidor = httptest.NewServer(http.HandlerFunc(p.atender))
	p.endereco = strings.TrimPrefix(p.servidor.URL, "http://")
	t.Cleanup(p.servidor.Close)
	return p
}

func (p *provedorPushSimulado) atender(w http.ResponseWriter, r *http.Request) {
	corpo, _ := io.ReadAll(r.Body)

	p.mu.Lock()
	p.pedidos = append(p.pedidos, pedidoAoProvedor{
		Metodo:     r.Method,
		Caminho:    r.URL.Path,
		Cabecalhos: r.Header.Clone(),
		Corpo:      corpo,
	})
	p.mu.Unlock()

	if p.bloquear {
		<-r.Context().Done()
		return
	}
	if p.resposta == http.StatusFound {
		w.Header().Set("Location", "https://outro.exemplo.invalid/destino")
	}
	w.WriteHeader(p.resposta)
}

func (p *provedorPushSimulado) cliente(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		Transport: rodadaDeTeste(func(req *http.Request) (*http.Response, error) {
			alvo := *req.URL
			alvo.Scheme = "http"
			alvo.Host = p.endereco

			copia := req.Clone(req.Context())
			copia.URL = &alvo
			copia.Host = ""
			return http.DefaultTransport.RoundTrip(copia)
		}),
	}
}

func (p *provedorPushSimulado) pedidosRegistrados() []pedidoAoProvedor {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]pedidoAoProvedor(nil), p.pedidos...)
}

type rodadaDeTeste func(*http.Request) (*http.Response, error)

func (r rodadaDeTeste) RoundTrip(req *http.Request) (*http.Response, error) {
	return r(req)
}

func chavesDeInscricaoDeTeste(t *testing.T) (p256dh, auth string) {
	t.Helper()

	chave, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gerar a chave de inscrição sintética: %v", err)
	}
	segredo := make([]byte, 16)
	if _, err := rand.Read(segredo); err != nil {
		t.Fatalf("gerar o auth sintético: %v", err)
	}
	publica, err := chave.PublicKey.Bytes()
	if err != nil {
		t.Fatalf("serializar a chave pública de inscrição: %v", err)
	}
	return base64.RawURLEncoding.EncodeToString(publica),
		base64.RawURLEncoding.EncodeToString(segredo)
}

func destinoDeTeste(t *testing.T) push.Destino {
	t.Helper()

	p256dh, auth := chavesDeInscricaoDeTeste(t)
	return push.Destino{Endpoint: endpointDeTeste, P256DH: p256dh, Auth: auth}
}

func novoTransporteDeTeste(t *testing.T, p *provedorPushSimulado, provedores ...string) *push.TransporteVAPID {
	t.Helper()

	return novoTransporteComConfig(t, p, configuracaoDeTeste(t, provedores...), 2*time.Second)
}

func novoTransporteComConfig(t *testing.T, p *provedorPushSimulado, cfg push.Configuracao, timeout time.Duration) *push.TransporteVAPID {
	t.Helper()

	transporte, err := push.NovoTransporteVAPID(cfg, p.cliente(timeout))
	if err != nil {
		t.Fatalf("NovoTransporteVAPID() erro inesperado: %v", err)
	}
	return transporte
}

func TestTransporteEnviaAoProvedorSimulado(t *testing.T) {
	p := novoProvedorPushSimulado(t, http.StatusCreated)
	cfg := configuracaoDeTeste(t, provedorDeTeste)
	transporte := novoTransporteComConfig(t, p, cfg, 2*time.Second)
	destino := destinoDeTeste(t)
	mensagem := push.Mensagem{
		Tipo:     "training_reminder_24h",
		TreinoID: "2b0f4b7e-8f6f-4d0b-b8a9-8f7f1f2a3c4d",
	}
	ttl := 20 * time.Minute

	resultado := transporte.Enviar(t.Context(), destino, mensagem, ttl)
	if resultado.Erro != nil {
		t.Fatalf("Enviar() erro inesperado: %v (status %d)", resultado.Erro, resultado.Status)
	}
	if resultado.Status != http.StatusCreated {
		t.Errorf("Status = %d; querer %d", resultado.Status, http.StatusCreated)
	}
	if resultado.Indeterminado {
		t.Error("Indeterminado = true numa resposta confirmada do provedor")
	}

	pedidos := p.pedidosRegistrados()
	if len(pedidos) != 1 {
		t.Fatalf("provedor recebeu %d pedidos; querer 1", len(pedidos))
	}
	pedido := pedidos[0]
	if pedido.Metodo != http.MethodPost {
		t.Errorf("método = %q; querer POST", pedido.Metodo)
	}
	if pedido.Caminho != "/envio/abc123" {
		t.Errorf("caminho = %q; querer o do endpoint", pedido.Caminho)
	}
	if ttlDoPedido := pedido.Cabecalhos.Get("TTL"); ttlDoPedido != "1200" {
		t.Errorf("TTL = %q; querer %q", ttlDoPedido, "1200")
	}
	if codificacao := pedido.Cabecalhos.Get("Content-Encoding"); codificacao != "aes128gcm" {
		t.Errorf("Content-Encoding = %q; querer aes128gcm", codificacao)
	}

	autorizacao := pedido.Cabecalhos.Get("Authorization")
	if !strings.HasPrefix(autorizacao, "vapid ") || !strings.Contains(autorizacao, "t=") {
		t.Errorf("Authorization = %q; querer VAPID com t= (JWT)", autorizacao)
	}
	if !strings.Contains(autorizacao, "k="+cfg.ChavePublica) {
		t.Errorf("Authorization não contém a chave pública VAPID esperada")
	}

	if len(pedido.Corpo) < 100 {
		t.Errorf("corpo cifrado tem %d bytes; querer uma carga cifrada não vazia", len(pedido.Corpo))
	}
	for _, claro := range []string{mensagem.Tipo, mensagem.TreinoID} {
		if bytes.Contains(pedido.Corpo, []byte(claro)) {
			t.Errorf("o corpo expôs %q em claro", claro)
		}
	}
}

func TestTransporteClassificaRespostasDoProvedor(t *testing.T) {
	casos := []struct {
		nome          string
		status        int
		querErro      error
		indeterminado bool
	}{
		{"aceito", http.StatusCreated, nil, false},
		{"aceito sem corpo", http.StatusAccepted, nil, false},
		{"pedido inválido", http.StatusBadRequest, push.ErrDestinoInvalido, false},
		{"inscrição removida", http.StatusNotFound, push.ErrInscricaoExpirada, false},
		{"inscrição expirada", http.StatusGone, push.ErrInscricaoExpirada, false},
		{"tempo esgotado no provedor", http.StatusRequestTimeout, push.ErrEnvioTemporario, false},
		{"limite de requisições", http.StatusTooManyRequests, push.ErrEnvioTemporario, false},
		{"erro do provedor", http.StatusInternalServerError, push.ErrEnvioTemporario, false},
		{"indisponível", http.StatusServiceUnavailable, push.ErrEnvioTemporario, false},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			p := novoProvedorPushSimulado(t, caso.status)
			transporte := novoTransporteDeTeste(t, p, provedorDeTeste)

			resultado := transporte.Enviar(t.Context(), destinoDeTeste(t),
				push.Mensagem{Tipo: "registration_approved"}, 0)
			if resultado.Status != caso.status {
				t.Errorf("Status = %d; querer %d", resultado.Status, caso.status)
			}
			if caso.querErro == nil {
				if resultado.Erro != nil {
					t.Errorf("Erro = %v; querer nil", resultado.Erro)
				}
			} else if !errors.Is(resultado.Erro, caso.querErro) {
				t.Errorf("Erro = %v; querer errors.Is(%v)", resultado.Erro, caso.querErro)
			}
			if resultado.Indeterminado != caso.indeterminado {
				t.Errorf("Indeterminado = %v; querer %v", resultado.Indeterminado, caso.indeterminado)
			}
		})
	}
}

func TestTransporteNaoSegueRedirecionamento(t *testing.T) {
	p := novoProvedorPushSimulado(t, http.StatusFound)
	transporte := novoTransporteDeTeste(t, p, provedorDeTeste)

	resultado := transporte.Enviar(t.Context(), destinoDeTeste(t),
		push.Mensagem{Tipo: "registration_approved"}, 0)
	if !errors.Is(resultado.Erro, push.ErrDestinoInvalido) {
		t.Errorf("Erro = %v; querer ErrDestinoInvalido", resultado.Erro)
	}
	if pedidos := p.pedidosRegistrados(); len(pedidos) != 1 {
		t.Errorf("o transporte seguiu o redirecionamento e fez %d pedidos; querer 1", len(pedidos))
	}
}

func TestTransporteIndeterminadoNoEstouroDePrazo(t *testing.T) {
	p := novoProvedorPushSimulado(t, http.StatusCreated)
	p.bloquear = true

	transporte, err := push.NovoTransporteVAPID(
		configuracaoDeTeste(t, provedorDeTeste),
		p.cliente(40*time.Millisecond),
	)
	if err != nil {
		t.Fatalf("NovoTransporteVAPID() erro inesperado: %v", err)
	}

	resultado := transporte.Enviar(t.Context(), destinoDeTeste(t),
		push.Mensagem{Tipo: "registration_approved"}, 0)
	if !resultado.Indeterminado {
		t.Errorf("Indeterminado = false no estouro de prazo; a entrega pode ter chegado")
	}
	if resultado.Status != 0 {
		t.Errorf("Status = %d no estouro de prazo; querer 0", resultado.Status)
	}
}

func TestValidarDestino(t *testing.T) {
	casos := []struct {
		nome       string
		endpoint   string
		provedores []string
		querErro   bool
	}{
		{"HTTPS do provedor", "https://" + provedorDeTeste + "/envio/abc", []string{provedorDeTeste}, false},
		{"host e porta padrão normalizados", "https://PUSH.EXEMPLO.INVALID:443/envio/abc", []string{provedorDeTeste}, false},
		{"HTTP recusado", "http://" + provedorDeTeste + "/envio/abc", []string{provedorDeTeste}, true},
		{"provedor fora da lista", "https://outro.exemplo.invalid/envio/abc", []string{provedorDeTeste}, true},
		{"subdomínio fora da lista", "https://sub." + provedorDeTeste + "/envio/abc", []string{provedorDeTeste}, true},
		{"porta diferente de 443", "https://" + provedorDeTeste + ":8443/envio/abc", []string{provedorDeTeste}, true},
		{"credenciais no endpoint", "https://usuario:senha@" + provedorDeTeste + "/envio/abc", []string{provedorDeTeste}, true},
		{"endpoint vazio", "", []string{provedorDeTeste}, true},
		{"endpoint longo demais", "https://" + provedorDeTeste + "/" + strings.Repeat("a", 2050), []string{provedorDeTeste}, true},
		{"localhost mesmo listado", "https://localhost/envio/abc", []string{"localhost"}, true},
		{"loopback mesmo listado", "https://127.0.0.1/envio/abc", []string{"127.0.0.1"}, true},
		{"IPv6 loopback mesmo listado", "https://[::1]/envio/abc", []string{"::1"}, true},
		{"rede privada mesmo listada", "https://10.1.2.3/envio/abc", []string{"10.1.2.3"}, true},
		{"rede privada 192.168", "https://192.168.1.2/envio/abc", []string{"192.168.1.2"}, true},
		{"link local", "https://169.254.1.1/envio/abc", []string{"169.254.1.1"}, true},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			err := push.ValidarDestino(caso.endpoint, caso.provedores)
			if caso.querErro && err == nil {
				t.Fatal("ValidarDestino() aceitou destino inválido")
			}
			if !caso.querErro && err != nil {
				t.Fatalf("ValidarDestino() recusou destino válido: %v", err)
			}
		})
	}
}

func TestTransporteRecusaDestinoOuChavesInvalidasSemRede(t *testing.T) {
	p256dh, auth := chavesDeInscricaoDeTeste(t)
	curta := base64.RawURLEncoding.EncodeToString(make([]byte, 10))
	pontoInvalido := base64.RawURLEncoding.EncodeToString(make([]byte, 65))
	authCurto := base64.RawURLEncoding.EncodeToString(make([]byte, 8))

	casos := []struct {
		nome    string
		destino push.Destino
	}{
		{"endpoint HTTP", push.Destino{Endpoint: "http://" + provedorDeTeste + "/x", P256DH: p256dh, Auth: auth}},
		{"endpoint local", push.Destino{Endpoint: "https://127.0.0.1/x", P256DH: p256dh, Auth: auth}},
		{"endpoint fora da lista", push.Destino{Endpoint: "https://outro.exemplo.invalid/x", P256DH: p256dh, Auth: auth}},
		{"p256dh vazio", push.Destino{Endpoint: endpointDeTeste, Auth: auth}},
		{"auth vazio", push.Destino{Endpoint: endpointDeTeste, P256DH: p256dh}},
		{"p256dh fora do base64url", push.Destino{Endpoint: endpointDeTeste, P256DH: "não-é-base64url!", Auth: auth}},
		{"p256dh de tamanho errado", push.Destino{Endpoint: endpointDeTeste, P256DH: curta, Auth: auth}},
		{"p256dh fora da curva", push.Destino{Endpoint: endpointDeTeste, P256DH: pontoInvalido, Auth: auth}},
		{"auth fora do base64url", push.Destino{Endpoint: endpointDeTeste, P256DH: p256dh, Auth: "não-é-base64url!"}},
		{"auth de tamanho errado", push.Destino{Endpoint: endpointDeTeste, P256DH: p256dh, Auth: authCurto}},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			p := novoProvedorPushSimulado(t, http.StatusCreated)
			transporte := novoTransporteDeTeste(t, p, provedorDeTeste)

			resultado := transporte.Enviar(t.Context(), caso.destino,
				push.Mensagem{Tipo: "registration_approved"}, 0)
			if !errors.Is(resultado.Erro, push.ErrDestinoInvalido) {
				t.Errorf("Erro = %v; querer ErrDestinoInvalido", resultado.Erro)
			}
			if pedidos := p.pedidosRegistrados(); len(pedidos) != 0 {
				t.Errorf("destino inválido gerou %d pedidos de rede; querer 0", len(pedidos))
			}
		})
	}
}

func TestNovoTransporteVAPIDRecusaConfiguracaoInvalida(t *testing.T) {
	publica, privada := chavesVAPIDDeTeste(t)
	casos := []struct {
		nome string
		cfg  push.Configuracao
	}{
		{"sem configuração", push.Configuracao{}},
		{"sem contato", push.Configuracao{ChavePublica: publica, ChavePrivada: privada}},
		{"contato sem esquema", push.Configuracao{ChavePublica: publica, ChavePrivada: privada, Contato: "siena@siena.invalid"}},
		{"chave pública inválida", push.Configuracao{ChavePublica: "publica-invalida-sintetica", ChavePrivada: privada, Contato: contatoDeTeste}},
		{"chave privada inválida", push.Configuracao{ChavePublica: publica, ChavePrivada: "privada-invalida-sintetica", Contato: contatoDeTeste}},
	}
	p := novoProvedorPushSimulado(t, http.StatusCreated)

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			transporte, err := push.NovoTransporteVAPID(caso.cfg, p.cliente(time.Second))
			if err == nil {
				t.Fatalf("NovoTransporteVAPID() aceitou configuração inválida: %+v", caso.cfg)
			}
			if transporte != nil {
				t.Error("NovoTransporteVAPID() devolveu transporte junto com o erro")
			}
			if caso.cfg.ChavePrivada != "" && strings.Contains(err.Error(), caso.cfg.ChavePrivada) {
				t.Errorf("o erro expõe a chave privada: %s", err)
			}
		})
	}
}

func TestTransporteRespeitaCancelamentoDoContexto(t *testing.T) {
	p := novoProvedorPushSimulado(t, http.StatusCreated)
	p.bloquear = true
	transporte := novoTransporteDeTeste(t, p, provedorDeTeste)

	ctx, cancelar := context.WithTimeout(t.Context(), 30*time.Millisecond)
	defer cancelar()

	resultado := transporte.Enviar(ctx, destinoDeTeste(t),
		push.Mensagem{Tipo: "registration_approved"}, 0)
	if !resultado.Indeterminado {
		t.Errorf("Indeterminado = false no cancelamento do contexto")
	}
}
