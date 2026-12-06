// Package db concentra o pool do PostgreSQL, as migrações embutidas e a
// verificação de prontidão usada pelo servidor.
package db

import (
	"context"
	"database/sql"
	"embed"
	"errors"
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
		// A DSN pode conter a senha, e o mascaramento do pgconn é parcial:
		// devolva um erro fixo, sem o texto original.
		return nil, errors.New("configurar o pool: DATABASE_URL inválida")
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
// A verificação é só de leitura: não cria a tabela de versões do goose nem
// executa o initialize/ensureVersionTable do provider.
func Pronto(ctx context.Context, pool *pgxpool.Pool) error {
	ctx, cancelar := context.WithTimeout(ctx, prazoPronto)
	defer cancelar()

	if err := pool.Ping(ctx); err != nil {
		return fmt.Errorf("banco inacessível: %w", err)
	}

	var tabelaExiste bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass('goose_db_version') IS NOT NULL`).Scan(&tabelaExiste); err != nil {
		return fmt.Errorf("consultar a tabela de migrações: %w", err)
	}
	if !tabelaExiste {
		return errors.New("migrações não aplicadas (rode `api migrate up`)")
	}

	var versao int64
	if err := pool.QueryRow(ctx, `SELECT coalesce(max(version_id), 0) FROM goose_db_version WHERE is_applied`).Scan(&versao); err != nil {
		return fmt.Errorf("versão do banco indisponível: %w", err)
	}

	alvo, err := versaoAlvo(pool)
	if err != nil {
		return err
	}
	if versao != alvo {
		return fmt.Errorf("banco na versão %d; esperada %d (rode `api migrate up`)", versao, alvo)
	}
	return nil
}

// versaoAlvo devolve a maior versão embutida. O provider é montado apenas para
// ler a lista de fontes; a construção não toca no banco.
func versaoAlvo(pool *pgxpool.Pool) (int64, error) {
	provedor, conexao, err := novoProvedor(pool)
	if err != nil {
		return 0, err
	}
	defer conexao.Close()

	fontes := provedor.ListSources()
	if len(fontes) == 0 {
		return 0, errors.New("nenhuma migração embutida")
	}
	return fontes[len(fontes)-1].Version, nil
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
