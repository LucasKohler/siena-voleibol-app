// Package servidor sobe o servidor HTTP da API e o desliga de forma graciosa.
package servidor

import (
	"context"
	"log/slog"
	"net"
	"net/http"
	"time"
)

// prazoDesligamento é o tempo máximo que as requisições em andamento têm para
// terminar depois que o desligamento começa.
const prazoDesligamento = 10 * time.Second

// Rodar escuta em addr e atende as requisições até o ctx ser cancelado. No
// cancelamento, para de aceitar conexões novas, conclui as requisições em
// andamento por até 10 segundos e devolve nil.
func Rodar(ctx context.Context, addr string, h http.Handler, log *slog.Logger) error {
	return rodar(ctx, addr, h, log, prazoDesligamento)
}

// rodar é Rodar com prazo de desligamento configurável, usado nos testes.
//
// Se o prazo estourar, o BaseContext é cancelado e o servidor é fechado à
// força: sem isso, as requisições seguem rodando e o Close do pool no main
// trava.
func rodar(ctx context.Context, addr string, h http.Handler, log *slog.Logger, prazo time.Duration) error {
	if log == nil {
		log = slog.Default()
	}

	ouvinte, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}

	baseCtx, cancelarBase := context.WithCancel(context.Background())
	defer cancelarBase()

	srv := &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second,
		BaseContext: func(net.Listener) context.Context {
			return baseCtx
		},
	}
	encerrou := make(chan error, 1)
	go func() {
		encerrou <- srv.Serve(ouvinte)
	}()
	log.Info("servidor escutando", "endereco", ouvinte.Addr().String())

	select {
	case err := <-encerrou:
		return err
	case <-ctx.Done():
	}

	prazoCtx, cancelar := context.WithTimeout(context.Background(), prazo)
	defer cancelar()
	if err := srv.Shutdown(prazoCtx); err != nil {
		log.Error("desligamento não concluído no prazo", "erro", err)
		cancelarBase()
		if errFechar := srv.Close(); errFechar != nil {
			log.Error("fechar o servidor à força", "erro", errFechar)
		}
	}
	return nil
}
