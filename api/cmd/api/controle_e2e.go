//go:build e2econtrole

package main

// Canal de controle do ambiente E2E descartável (tarefa 1.4). Este
// arquivo só existe no binário dedicado, montado com
// `-tags e2econtrole` pelo runner em modo controlado
// (scripts/testar-e2e.ps1 -RelogioControlado); o binário padrão compila
// a versão vazia de controle_padrao.go e não expõe listener nenhum.
//
// O listener é separado do roteador público da API, escuta somente em
// loopback e vive só enquanto o processo da execução descartável vive:
// PUT/GET /relogio fixa e relê o instante compartilhado por sessões,
// roteador e executores do ciclo; POST /ciclo roda uma passagem do
// ciclo global com esse instantâneo. Sem senha: a confiança é o
// loopback da execução, como a URL base de teste já exige.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// relogioDoServidor é a fonte única de tempo do binário dedicado.
// Antes do primeiro PUT explícito ele repassa o relógio de parede —
// o binário dedicado sem endereço de controle (e sem listener)
// nunca fica congelado no instante da subida; com endereço, o
// comportamento é o do padrão até o canal fixar o primeiro instante.
type relogioDoServidor struct {
	mu     sync.Mutex
	agora  time.Time
	fixado bool
}

// Agora lê o instante corrente: o fixado pelo canal de controle,
// ou o relógio de parede enquanto nenhum PUT o fixou.
func (r *relogioDoServidor) Agora() time.Time {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.fixado {
		return time.Now()
	}
	return r.agora
}

func (r *relogioDoServidor) fixar(instante time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.agora = instante
	r.fixado = true
}

func (r *relogioDoServidor) formatado() string {
	return r.Agora().UTC().Format(time.RFC3339Nano)
}

// prepararRelogioE2E decide, pelo endereço do canal, se este processo
// é a composição controlada. Endereço presente precisa ser loopback
// com porta explícita: qualquer outra forma recusa a subida em vez de
// servir o canal fora do ambiente descartável. Sem endereço não há
// modo controlado (sem listener, nenhum PUT pode chegar) e o relógio
// segue permanentemente no relógio de parede.
func prepararRelogioE2E(getenv func(string) string) (*relogioDoServidor, bool, error) {
	relogio := &relogioDoServidor{}
	if endereco := getenv("SIENA_E2E_CONTROLE_ADDR"); endereco != "" {
		if err := validarEnderecoDeLoopback(endereco); err != nil {
			return nil, false, err
		}
		return relogio, true, nil
	}
	return relogio, false, nil
}

// validarEnderecoDeLoopback exige host de loopback (127.0.0.1,
// localhost ou ::1) e porta numérica explícita diferente de zero.
func validarEnderecoDeLoopback(endereco string) error {
	host, porta, err := net.SplitHostPort(endereco)
	if err != nil {
		return fmt.Errorf("SIENA_E2E_CONTROLE_ADDR inválido (host:porta esperado): %w", err)
	}
	loopback := host == "localhost"
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		loopback = true
	}
	if !loopback {
		return errors.New("SIENA_E2E_CONTROLE_ADDR fora do loopback: o canal de controle só existe no ambiente E2E descartável")
	}
	numero, err := strconv.Atoi(porta)
	if err != nil || numero < 1 || numero > 65535 {
		return errors.New("SIENA_E2E_CONTROLE_ADDR sem porta válida: o runner anuncia a porta dinâmica da execução")
	}
	return nil
}

// subirControleE2E abre o listener separado do canal de controle e
// devolve a função de encerramento. Sem endereço, não há listener —
// o binário dedicado sem canal de controle é só o padrão, com o
// relógio de parede permanente. O encerramento é idempotente e o
// runner também derruba o processo ao fim da execução.
func subirControleE2E(endereco string, log *slog.Logger, relogio *relogioDoServidor, executar executorDeCicloE2E) (func(), error) {
	if endereco == "" {
		return func() {}, nil
	}
	if err := validarEnderecoDeLoopback(endereco); err != nil {
		return nil, err
	}
	ouvinte, err := net.Listen("tcp", endereco)
	if err != nil {
		return nil, fmt.Errorf("abrir o listener de controle E2E: %w", err)
	}
	if log == nil {
		log = slog.Default()
	}
	servidor := &http.Server{
		Handler:           rotasDeControle(log, relogio, executar),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		if erro := servidor.Serve(ouvinte); erro != nil && !errors.Is(erro, http.ErrServerClosed) {
			log.Error("listener de controle E2E encerrou com erro", "erro", erro)
		}
	}()
	log.Info("controle E2E escutando em loopback (binário dedicado)",
		"endereco", ouvinte.Addr().String())
	var uma sync.Once
	return func() {
		uma.Do(func() {
			ctx, cancelar := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancelar()
			_ = servidor.Shutdown(ctx)
		})
	}, nil
}

// rotasDeControle monta o mux privado do canal: nenhuma destas rotas
// entra no roteador público da API.
func rotasDeControle(log *slog.Logger, relogio *relogioDoServidor, executar executorDeCicloE2E) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /relogio", func(w http.ResponseWriter, _ *http.Request) {
		escreverJSONDeControle(w, http.StatusOK, map[string]string{"agora": relogio.formatado()})
	})
	mux.HandleFunc("PUT /relogio", func(w http.ResponseWriter, r *http.Request) {
		var pedido struct {
			Agora *string `json:"agora"`
		}
		decodificador := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		decodificador.DisallowUnknownFields()
		if err := decodificador.Decode(&pedido); err != nil || pedido.Agora == nil {
			escreverJSONDeControle(w, http.StatusBadRequest, map[string]string{"erro": "corpo inválido: {\"agora\":\"<RFC3339>\"} esperado"})
			return
		}
		instante, err := time.Parse(time.RFC3339Nano, *pedido.Agora)
		if err != nil {
			escreverJSONDeControle(w, http.StatusBadRequest, map[string]string{"erro": "agora não é RFC3339"})
			return
		}
		relogio.fixar(instante)
		escreverJSONDeControle(w, http.StatusOK, map[string]string{"agora": relogio.formatado()})
	})
	mux.HandleFunc("POST /ciclo", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancelar := context.WithTimeout(r.Context(), 120*time.Second)
		defer cancelar()
		resumo, err := executar(ctx)
		if err != nil {
			if log != nil {
				log.Error("ciclo de controle E2E falhou", "erro", err)
			}
			escreverJSONDeControle(w, http.StatusInternalServerError, map[string]any{
				"etapas_encerradas":       resumo.EtapasEncerradas,
				"cobrancas_vencidas":      resumo.CobrancasVencidas,
				"comprovantes_removidos":  resumo.ComprovantesRemovidos,
				"lembretes":               resumo.Lembretes,
				"erro":                    "ciclo falhou; ver o log da API",
			})
			return
		}
		escreverJSONDeControle(w, http.StatusOK, resumo)
	})
	return mux
}

func escreverJSONDeControle(w http.ResponseWriter, status int, corpo any) {
	dados, err := json.Marshal(corpo)
	if err != nil {
		http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(append(dados, '\n'))
}
