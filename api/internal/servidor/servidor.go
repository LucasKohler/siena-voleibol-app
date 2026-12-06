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
	if log == nil {
		log = slog.Default()
	}

	ouvinte, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}

	srv := &http.Server{Handler: h}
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

	prazo, cancelar := context.WithTimeout(context.Background(), prazoDesligamento)
	defer cancelar()
	if err := srv.Shutdown(prazo); err != nil {
		log.Error("desligamento não concluído no prazo", "erro", err)
	}
	return nil
}
