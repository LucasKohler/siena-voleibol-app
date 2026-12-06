// Command api sobe o servidor HTTP da API.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/config"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/servidor"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}

	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()

	// Prontidão provisória: o banco ainda não está ligado ao servidor.
	pronto := func(context.Context) error { return errors.New("banco não configurado") }

	if err := servidor.Rodar(ctx, cfg.Addr, httpapi.NovoRoteador(log, pronto), log); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
