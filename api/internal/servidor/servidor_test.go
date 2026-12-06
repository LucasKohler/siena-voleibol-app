package servidor

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"testing"
	"time"
)

func TestRequisicaoEmAndamentoDuranteDesligamento(t *testing.T) {
	addr := reservarEndereco(t)

	iniciou := make(chan struct{})
	handler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(iniciou)
		time.Sleep(time.Second)
		_, _ = io.WriteString(w, "resposta completa")
	})

	ctx, cancelar := context.WithCancel(context.Background())
	defer cancelar()

	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	resultado := make(chan error, 1)
	go func() {
		resultado <- Rodar(ctx, addr, handler, log)
	}()

	aguardarEscuta(t, addr)

	resposta := make(chan *http.Response, 1)
	erroRequisicao := make(chan error, 1)
	go func() {
		resp, err := http.Get("http://" + addr + "/")
		if err != nil {
			erroRequisicao <- err
			return
		}
		resposta <- resp
	}()

	select {
	case <-iniciou:
	case err := <-erroRequisicao:
		t.Fatalf("requisição falhou antes de chegar ao handler: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("requisição não chegou ao handler")
	}
	cancelar()

	var resp *http.Response
	select {
	case resp = <-resposta:
	case err := <-erroRequisicao:
		t.Fatalf("requisição falhou durante o desligamento: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("requisição não terminou depois do desligamento")
	}
	defer resp.Body.Close()

	corpo, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler o corpo da resposta: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Errorf("status = %d, quer %d", resp.StatusCode, http.StatusOK)
	}
	if string(corpo) != "resposta completa" {
		t.Errorf("corpo = %q, quer %q", corpo, "resposta completa")
	}

	select {
	case err := <-resultado:
		if err != nil {
			t.Fatalf("Rodar() = %v, quer nil", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Rodar não retornou depois do desligamento")
	}
}

// reservarEndereco escolhe uma porta livre para o servidor do teste.
func reservarEndereco(t *testing.T) string {
	t.Helper()
	ouvinte, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reservar endereço: %v", err)
	}
	addr := ouvinte.Addr().String()
	if err := ouvinte.Close(); err != nil {
		t.Fatalf("liberar endereço: %v", err)
	}
	return addr
}

// aguardarEscuta espera o servidor aceitar conexões antes da requisição do teste.
func aguardarEscuta(t *testing.T, addr string) {
	t.Helper()
	prazo := time.Now().Add(5 * time.Second)
	for time.Now().Before(prazo) {
		conexao, err := net.Dial("tcp", addr)
		if err == nil {
			conexao.Close()
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("servidor não começou a escutar em %s", addr)
}
