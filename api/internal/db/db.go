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
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// diretorioMigracoes é o diretório, dentro do pacote, com os arquivos .sql.
const diretorioMigracoes = "migrations"

// prazoPronto limita a verificação de prontidão feita pelo readyz.
const prazoPronto = 2 * time.Second

// migracoes embute os arquivos SQL no binário da API. A 0001_categories.sql
// mantém a versão original; as migrações novas usam timestamp UTC
// (YYYYMMDDHHMMSS_descricao.sql), único no conjunto embutido.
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

// Pronto informa se o banco está acessível e com todas as migrações embutidas
// aplicadas, inclusive as independentes que ficaram abaixo da maior versão.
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

	aplicadas, err := versoesAplicadas(ctx, pool)
	if err != nil {
		return err
	}
	fontes, err := fontesEmbutidas(pool)
	if err != nil {
		return err
	}

	// A maior versão registrada precisa ser a maior embutida. Isso pega tanto um
	// banco atrasado quanto um binário mais antigo sobre um banco já migrado.
	alvo := fontes[len(fontes)-1].Version
	var versao int64
	for aplicada := range aplicadas {
		versao = max(versao, aplicada)
	}
	if versao != alvo {
		return fmt.Errorf("banco na versão %d; esperada %d (rode `api migrate up`)", versao, alvo)
	}

	// Uma lacuna abaixo da maior versão não muda a versão máxima, por isso a
	// presença de cada migração embutida é conferida separadamente.
	var pendentes []string
	for _, fonte := range fontes {
		if _, aplicada := aplicadas[fonte.Version]; !aplicada {
			pendentes = append(pendentes, fonte.Path)
		}
	}
	if len(pendentes) > 0 {
		return fmt.Errorf("migrações embutidas pendentes: %s (rode `api migrate up`)", strings.Join(pendentes, ", "))
	}
	return nil
}

// versoesAplicadas devolve as versões registradas como aplicadas na tabela do
// goose. A versão zero, criada junto com a tabela, é ignorada.
func versoesAplicadas(ctx context.Context, pool *pgxpool.Pool) (map[int64]struct{}, error) {
	linhas, err := pool.Query(ctx, `
SELECT version_id
FROM goose_db_version
WHERE is_applied AND version_id > 0`)
	if err != nil {
		return nil, fmt.Errorf("consultar as versões aplicadas: %w", err)
	}
	defer linhas.Close()

	versoes := make(map[int64]struct{})
	for linhas.Next() {
		var versao int64
		if err := linhas.Scan(&versao); err != nil {
			return nil, fmt.Errorf("ler a versão aplicada: %w", err)
		}
		versoes[versao] = struct{}{}
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("ler as versões aplicadas: %w", err)
	}
	return versoes, nil
}

// fontesEmbutidas devolve as migrações embutidas em ordem crescente de versão.
// O provider é montado apenas para ler a lista de fontes; a construção não toca
// no banco.
func fontesEmbutidas(pool *pgxpool.Pool) ([]*goose.Source, error) {
	provedor, conexao, err := novoProvedor(pool)
	if err != nil {
		return nil, err
	}
	defer conexao.Close()

	fontes := provedor.ListSources()
	if len(fontes) == 0 {
		return nil, errors.New("nenhuma migração embutida")
	}
	return fontes, nil
}

// novoProvedor monta o goose sobre o pool, com as migrações embutidas. As
// migrações independentes de branches paralelos podem chegar com uma versão
// anterior à maior já aplicada; WithAllowOutofOrder as aplica sem repetir as
// demais. A conexão devolvida deve ser fechada por quem chamou; fechá-la não
// fecha o pool.
func novoProvedor(pool *pgxpool.Pool) (*goose.Provider, *sql.DB, error) {
	conexao := stdlib.OpenDBFromPool(pool)

	arquivos, err := fs.Sub(migracoes, diretorioMigracoes)
	if err != nil {
		conexao.Close()
		return nil, nil, fmt.Errorf("abrir as migrações embutidas: %w", err)
	}

	provedor, err := goose.NewProvider(goose.DialectPostgres, conexao, arquivos,
		goose.WithAllowOutofOrder(true),
	)
	if err != nil {
		conexao.Close()
		return nil, nil, fmt.Errorf("preparar as migrações: %w", err)
	}
	return provedor, conexao, nil
}
