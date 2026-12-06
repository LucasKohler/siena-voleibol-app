// Package db concentra o pool do PostgreSQL, as migrações embutidas e a
// verificação de prontidão usada pelo servidor.
package db

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io"
	"io/fs"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// diretorioMigracoes é o diretório, dentro do pacote, com os arquivos .sql.
const diretorioMigracoes = "migrations"

// prazoPronto limita a verificação de prontidão feita pelo readyz.
const prazoPronto = 2 * time.Second

// migracoes embute os arquivos SQL no binário da API.
//
//go:embed migrations/*.sql
var migracoes embed.FS

// Abrir cria o pool de conexões com o banco apontado por url. A sessão opera
// em UTC, como exige o spec de banco de dados.
func Abrir(ctx context.Context, url string) (*pgxpool.Pool, error) {
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("configurar o pool: %w", err)
	}
	if config.ConnConfig.RuntimeParams == nil {
		config.ConnConfig.RuntimeParams = make(map[string]string)
	}
	config.ConnConfig.RuntimeParams["timezone"] = "UTC"

	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, fmt.Errorf("abrir o pool: %w", err)
	}
	return pool, nil
}

// MigrarSubir aplica todas as migrações pendentes, em ordem.
func MigrarSubir(ctx context.Context, pool *pgxpool.Pool) error {
	provedor, conexao, err := novoProvedor(pool)
	if err != nil {
		return err
	}
	defer conexao.Close()

	if _, err := provedor.Up(ctx); err != nil {
		return fmt.Errorf("aplicar as migrações: %w", err)
	}
	return nil
}

// MigrarDescer reverte a última migração aplicada.
func MigrarDescer(ctx context.Context, pool *pgxpool.Pool) error {
	provedor, conexao, err := novoProvedor(pool)
	if err != nil {
		return err
	}
	defer conexao.Close()

	if _, err := provedor.Down(ctx); err != nil {
		return fmt.Errorf("reverter a última migração: %w", err)
	}
	return nil
}

// MigrarStatus escreve em saida uma linha por migração, com o nome do arquivo
// e a indicação "aplicada" ou "pendente".
func MigrarStatus(ctx context.Context, pool *pgxpool.Pool, saida io.Writer) error {
	provedor, conexao, err := novoProvedor(pool)
	if err != nil {
		return err
	}
	defer conexao.Close()

	estados, err := provedor.Status(ctx)
	if err != nil {
		return fmt.Errorf("consultar o status das migrações: %w", err)
	}
	for _, estado := range estados {
		situacao := "pendente"
		if estado.State == goose.StateApplied {
			situacao = "aplicada"
		}
		if _, err := fmt.Fprintf(saida, "%s %s\n", estado.Source.Path, situacao); err != nil {
			return fmt.Errorf("escrever o status das migrações: %w", err)
		}
	}
	return nil
}

// Pronto informa se o banco está acessível e com todas as migrações aplicadas.
func Pronto(ctx context.Context, pool *pgxpool.Pool) error {
	ctx, cancelar := context.WithTimeout(ctx, prazoPronto)
	defer cancelar()

	provedor, conexao, err := novoProvedor(pool)
	if err != nil {
		return err
	}
	defer conexao.Close()

	if err := provedor.Ping(ctx); err != nil {
		return fmt.Errorf("banco inacessível: %w", err)
	}

	versao, alvo, err := provedor.GetVersions(ctx)
	if err != nil {
		return fmt.Errorf("versão do banco indisponível: %w", err)
	}
	if versao != alvo {
		return fmt.Errorf("banco na versão %d; esperada %d (rode `api migrate up`)", versao, alvo)
	}
	return nil
}

// novoProvedor monta o goose sobre o pool, com as migrações embutidas. A
// conexão devolvida deve ser fechada por quem chamou; fechá-la não fecha o pool.
func novoProvedor(pool *pgxpool.Pool) (*goose.Provider, *sql.DB, error) {
	conexao := stdlib.OpenDBFromPool(pool)

	arquivos, err := fs.Sub(migracoes, diretorioMigracoes)
	if err != nil {
		conexao.Close()
		return nil, nil, fmt.Errorf("abrir as migrações embutidas: %w", err)
	}

	provedor, err := goose.NewProvider(goose.DialectPostgres, conexao, arquivos)
	if err != nil {
		conexao.Close()
		return nil, nil, fmt.Errorf("preparar as migrações: %w", err)
	}
	return provedor, conexao, nil
}
