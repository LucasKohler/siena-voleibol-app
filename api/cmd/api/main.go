// Command api sobe o servidor HTTP da API e roda as migrações do banco.
//
// Uso:
//
//	api                  sobe o servidor
//	api migrate up       aplica as migrações pendentes
//	api migrate down     reverte a última migração aplicada
//	api migrate status   lista as migrações aplicadas e pendentes
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/config"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/servidor"
)

func main() {
	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" {
			fmt.Fprintln(os.Stderr, "uso: api [migrate up|down|status]")
			os.Exit(2)
		}
		if err := migrar(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}

	if err := servir(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// servir roda o servidor HTTP. O banco é aberto, mas as migrações não são
// aplicadas ao subir: migrar é passo explícito do comando `migrate`.
func servir() error {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}

	// A origem do Next é a única aceita nas mutações e decide o Secure do
	// cookie: fora de localhost o cookie só trafega por https.
	origemWeb, seguro, err := autenticacao.InterpretarOrigemWeb(os.Getenv("SIENA_WEB_ORIGIN"))
	if err != nil {
		return err
	}

	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()

	pool, err := db.Abrir(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	pronto := func(ctx context.Context) error { return db.Pronto(ctx, pool) }

	// A entrada com Google é opcional no bootstrap: sem as variáveis do
	// cliente, o fluxo fica indisponível e o login local segue funcionando.
	opcoes := make([]autenticacao.OpcaoDeSessao, 0, 1)
	if google, ok := autenticacao.ConfigGoogleDoAmbiente(os.Getenv, origemWeb); ok {
		opcoes = append(opcoes, autenticacao.ComGoogle(google))
	}
	sessoes := autenticacao.NovasSessoes(pool, origemWeb, seguro, opcoes...)

	return servidor.Rodar(ctx, cfg.Addr, httpapi.NovoRoteadorComSessao(log, pronto, sessoes), log)
}

// migrar roda o subcomando de migração com a mesma configuração do servidor.
func migrar(args []string) error {
	if len(args) != 1 {
		return errors.New("uso: api migrate up|down|status")
	}

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}

	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()

	pool, err := db.Abrir(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	switch args[0] {
	case "up":
		return db.MigrarSubir(ctx, pool)
	case "down":
		return db.MigrarDescer(ctx, pool)
	case "status":
		return db.MigrarStatus(ctx, pool, os.Stdout)
	default:
		return fmt.Errorf("subcomando desconhecido: %q (use up, down ou status)", args[0])
	}
}
