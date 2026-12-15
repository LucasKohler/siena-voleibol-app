//go:build e2econtrole

package main

// Composição Web Push do binário dedicado E2E (tarefa 6.3).
//
// Só existe no binário montado com `-tags e2econtrole`; o binário padrão
// compila push_padrao.go e preserva exatamente a montagem normal. Com
// SIENA_E2E_PUSH_RECEBEDOR_ADDR de loopback presente, a API desta execução
// sobe um receptor HTTP sintético no loopback e injeta no serviço de push
// (roteador e ciclo de lembretes) um único push.NovoTransporteVAPID que
// desvia a conexão da origem sintética fixa para esse receptor. O
// transporte continua sendo o VAPID real: valida allowlist, HTTPS, porta,
// resolução pública, chaves da inscrição, cifra aes128gcm e assina o JWT
// ES256 exatamente como no binário normal.
//
// A origem sintética é fixa (https://push.e2e.invalid) e precisa estar na
// allowlist configurada por SIENA_PUSH_PROVIDERS. O receptor guarda apenas
// metadados e o corpo cifrado da entrega para o teste observar o envio
// real; nunca registra chaves privadas, contato ou segredo.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

const (
	envReceptorPushE2E     = "SIENA_E2E_PUSH_RECEBEDOR_ADDR"
	origemSinteticaPushE2E = "https://push.e2e.invalid"
)

// montarPushDaComposicao devolve o serviço do ciclo, as opções do roteador
// e o encerramento do receptor. Sem o endereço do receptor, cai na
// composição normal (binário dedicado sem provedor sintético requisitado).
func montarPushDaComposicao(
	sessoes *autenticacao.Sessoes,
	getenv func(string) string,
	log *slog.Logger,
) (*push.Servico, []httpapi.OpcaoDoRoteador, func(), error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	if log == nil {
		log = slog.Default()
	}
	endereco := strings.TrimSpace(getenv(envReceptorPushE2E))
	if endereco == "" {
		return httpapi.NovoServicoDePush(sessoes), nil, func() {}, nil
	}
	if err := validarEnderecoDoReceptorPush(endereco); err != nil {
		return nil, nil, nil, err
	}

	configuracao, err := push.ConfiguracaoDoAmbiente(getenv)
	if err != nil {
		return nil, nil, nil, err
	}
	if !configuracao.Habilitada() {
		return nil, nil, nil, errors.New("SIENA_E2E_PUSH_RECEBEDOR_ADDR exige o trio VAPID (SIENA_PUSH_VAPID_PUBLIC_KEY/SIENA_PUSH_VAPID_PRIVATE_KEY/SIENA_PUSH_VAPID_CONTACT)")
	}
	if err := push.ValidarDestino(origemSinteticaPushE2E+"/", configuracao.Provedores); err != nil {
		return nil, nil, nil, errors.New("SIENA_PUSH_PROVIDERS não inclui a origem sintética fixa push.e2e.invalid do receptor E2E")
	}

	receptor, err := novoReceptorPushE2E(endereco)
	if err != nil {
		return nil, nil, nil, err
	}
	cliente := &http.Client{
		Timeout:   10 * time.Second,
		Transport: &roteadorParaReceptorPush{alvo: receptor.url, base: &http.Transport{Proxy: nil}},
	}
	transporte, err := push.NovoTransporteVAPID(configuracao, cliente)
	if err != nil {
		receptor.encerrar()
		return nil, nil, nil, err
	}
	servico, err := push.NovoServico(sessoes.Pool(), configuracao, transporte)
	if err != nil {
		receptor.encerrar()
		return nil, nil, nil, err
	}

	log.Info("receptor de push sintético E2E escutando em loopback",
		"endereco", receptor.endereco(),
		"origem_sintetica", origemSinteticaPushE2E)
	return servico,
		[]httpapi.OpcaoDoRoteador{httpapi.ComTransporteDePush(transporte)},
		receptor.encerrar,
		nil
}

// validarEnderecoDoReceptorPush exige host de loopback e porta explícita.
func validarEnderecoDoReceptorPush(endereco string) error {
	host, porta, err := net.SplitHostPort(endereco)
	if err != nil {
		return fmt.Errorf("SIENA_E2E_PUSH_RECEBEDOR_ADDR inválido (host:porta esperado): %w", err)
	}
	loopback := host == "localhost"
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		loopback = true
	}
	if !loopback {
		return errors.New("SIENA_E2E_PUSH_RECEBEDOR_ADDR fora do loopback: o receptor de push só existe no ambiente E2E descartável")
	}
	numero, err := strconv.Atoi(porta)
	if err != nil || numero < 1 || numero > 65535 {
		return errors.New("SIENA_E2E_PUSH_RECEBEDOR_ADDR sem porta válida")
	}
	return nil
}

type registroEntregaPushE2E struct {
	Metodo          string `json:"metodo"`
	Caminho         string `json:"caminho"`
	Host            string `json:"host"`
	TTL             string `json:"ttl"`
	Autorizacao     string `json:"authorization"`
	ContentEncoding string `json:"content_encoding"`
	ContentType     string `json:"content_type"`
	CorpoBase64     string `json:"corpo_base64"`
	Resposta        int    `json:"resposta"`
	Cortada         bool   `json:"cortada"`
	RecebidoEm      string `json:"recebido_em"`
}

type comportamentoReceptorPushE2E struct {
	Padrao    int            `json:"padrao"`
	Respostas map[string]int `json:"respostas"`
	Cortar    []string       `json:"cortar"`
}

type receptorPushE2E struct {
	url      *url.URL
	ouvinte  net.Listener
	servidor *http.Server
	uma      sync.Once

	mu        sync.Mutex
	entregas  []registroEntregaPushE2E
	padrao    int
	respostas map[string]int
	cortar    map[string]bool
}

func novoReceptorPushE2E(endereco string) (*receptorPushE2E, error) {
	ouvinte, err := net.Listen("tcp", endereco)
	if err != nil {
		return nil, fmt.Errorf("abrir o receptor de push sintético E2E: %w", err)
	}
	alvo, err := url.Parse("http://" + ouvinte.Addr().String())
	if err != nil {
		_ = ouvinte.Close()
		return nil, fmt.Errorf("montar a URL do receptor de push sintético E2E: %w", err)
	}
	receptor := &receptorPushE2E{
		url:       alvo,
		ouvinte:   ouvinte,
		padrao:    http.StatusCreated,
		respostas: map[string]int{},
		cortar:    map[string]bool{},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /_e2e/push/entregas", receptor.listarEntregas)
	mux.HandleFunc("DELETE /_e2e/push/entregas", receptor.limparEntregas)
	mux.HandleFunc("PUT /_e2e/push/comportamento", receptor.definirComportamento)
	mux.HandleFunc("DELETE /_e2e/push/comportamento", receptor.restaurarComportamento)
	mux.HandleFunc("/", receptor.receberEntrega)
	receptor.servidor = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		if erro := receptor.servidor.Serve(ouvinte); erro != nil && !errors.Is(erro, http.ErrServerClosed) {
			// Sem log de material de inscrição: só o erro de listener.
			_ = erro
		}
	}()
	return receptor, nil
}

func (r *receptorPushE2E) endereco() string {
	return r.ouvinte.Addr().String()
}

func (r *receptorPushE2E) encerrar() {
	r.uma.Do(func() {
		ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancelar()
		_ = r.servidor.Shutdown(ctx)
		_ = r.ouvinte.Close()
	})
}

func (r *receptorPushE2E) listarEntregas(w http.ResponseWriter, _ *http.Request) {
	r.mu.Lock()
	// Slice não-nulo: sem entregas a resposta é {"entregas":[]}, nunca null.
	entregas := make([]registroEntregaPushE2E, len(r.entregas))
	copy(entregas, r.entregas)
	r.mu.Unlock()
	escreverJSONDeControle(w, http.StatusOK, map[string]any{"entregas": entregas})
}

func (r *receptorPushE2E) limparEntregas(w http.ResponseWriter, _ *http.Request) {
	r.mu.Lock()
	r.entregas = nil
	r.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (r *receptorPushE2E) definirComportamento(w http.ResponseWriter, rq *http.Request) {
	var pedido comportamentoReceptorPushE2E
	decodificador := json.NewDecoder(http.MaxBytesReader(w, rq.Body, 16<<10))
	decodificador.DisallowUnknownFields()
	if err := decodificador.Decode(&pedido); err != nil {
		escreverJSONDeControle(w, http.StatusBadRequest, map[string]string{"erro": "corpo inválido"})
		return
	}
	if pedido.Padrao == 0 {
		pedido.Padrao = http.StatusCreated
	}
	if pedido.Padrao < 100 || pedido.Padrao > 599 {
		escreverJSONDeControle(w, http.StatusBadRequest, map[string]string{"erro": "status padrão inválido"})
		return
	}
	for caminho, status := range pedido.Respostas {
		if !strings.HasPrefix(caminho, "/") || status < 100 || status > 599 {
			escreverJSONDeControle(w, http.StatusBadRequest, map[string]string{"erro": "resposta por caminho inválida"})
			return
		}
	}
	cortar := make(map[string]bool, len(pedido.Cortar))
	for _, caminho := range pedido.Cortar {
		if !strings.HasPrefix(caminho, "/") {
			escreverJSONDeControle(w, http.StatusBadRequest, map[string]string{"erro": "caminho de corte inválido"})
			return
		}
		cortar[caminho] = true
	}
	respostas := make(map[string]int, len(pedido.Respostas))
	for caminho, status := range pedido.Respostas {
		respostas[caminho] = status
	}
	r.mu.Lock()
	r.padrao = pedido.Padrao
	r.respostas = respostas
	r.cortar = cortar
	r.mu.Unlock()
	escreverJSONDeControle(w, http.StatusOK, map[string]any{"ok": true})
}

func (r *receptorPushE2E) restaurarComportamento(w http.ResponseWriter, _ *http.Request) {
	r.mu.Lock()
	r.padrao = http.StatusCreated
	r.respostas = map[string]int{}
	r.cortar = map[string]bool{}
	r.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (r *receptorPushE2E) receberEntrega(w http.ResponseWriter, rq *http.Request) {
	corpo, _ := io.ReadAll(io.LimitReader(rq.Body, 256<<10))

	r.mu.Lock()
	status := r.padrao
	if porCaminho, ok := r.respostas[rq.URL.Path]; ok {
		status = porCaminho
	}
	cortar := r.cortar[rq.URL.Path]
	registro := registroEntregaPushE2E{
		Metodo:          rq.Method,
		Caminho:         rq.URL.Path,
		Host:            rq.Host,
		TTL:             rq.Header.Get("TTL"),
		Autorizacao:     rq.Header.Get("Authorization"),
		ContentEncoding: rq.Header.Get("Content-Encoding"),
		ContentType:     rq.Header.Get("Content-Type"),
		CorpoBase64:     base64.StdEncoding.EncodeToString(corpo),
		Resposta:        status,
		Cortada:         cortar,
		RecebidoEm:      time.Now().UTC().Format(time.RFC3339Nano),
	}
	if cortar {
		registro.Resposta = 0
	}
	r.entregas = append(r.entregas, registro)
	r.mu.Unlock()

	if cortar {
		conexao, _, err := http.NewResponseController(w).Hijack()
		if err == nil {
			_ = conexao.Close()
			return
		}
		// Sem hijack disponível, derruba o handler sem resposta.
		panic(http.ErrAbortHandler)
	}
	w.WriteHeader(status)
}

// roteadorParaReceptorPush desvia o POST da origem sintética fixa para o
// receptor de loopback, preservando método, cabeçalhos, corpo e Host
// sintético. Só a origem fixa https://push.e2e.invalid é aceita; qualquer
// outro destino falha no próprio transporte em vez de alcançar o loopback.
// É só o desvio de rede: toda validação e cifra já ocorreram no
// TransporteVAPID real antes daqui.
type roteadorParaReceptorPush struct {
	alvo *url.URL
	base *http.Transport
}

func (t *roteadorParaReceptorPush) RoundTrip(requisicao *http.Request) (*http.Response, error) {
	if requisicao == nil || requisicao.URL == nil {
		return nil, errors.New("requisição do receptor de push E2E sem URL")
	}
	origem := requisicao.URL.Scheme + "://" + requisicao.URL.Host
	if origem != origemSinteticaPushE2E {
		return nil, fmt.Errorf("receptor de push E2E recusa origem fora de %s: %s", origemSinteticaPushE2E, origem)
	}
	copia := requisicao.Clone(requisicao.Context())
	hostOriginal := requisicao.URL.Host
	copia.URL = new(url.URL)
	*copia.URL = *requisicao.URL
	copia.URL.Scheme = t.alvo.Scheme
	copia.URL.Host = t.alvo.Host
	copia.Host = hostOriginal
	return t.base.RoundTrip(copia)
}
