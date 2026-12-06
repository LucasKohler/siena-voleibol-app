// Package db concentra o pool do PostgreSQL, as migrações embutidas e a
// verificação de prontidão usada pelo servidor.
package db

import (
	"context"
	"errors"
	"io"

	"github.com/jackc/pgx/v5/pgxpool"
)

// errNaoImplementado é devolvido pelos stubs até a tarefa 3.2.
var errNaoImplementado = errors.New("não implementado")

// Abrir cria o pool de conexões com o banco apontado por url.
func Abrir(ctx context.Context, url string) (*pgxpool.Pool, error) {
	return nil, errNaoImplementado
}

// MigrarSubir aplica todas as migrações pendentes, em ordem.
func MigrarSubir(ctx context.Context, pool *pgxpool.Pool) error {
	return errNaoImplementado
}

// MigrarDescer reverte a última migração aplicada.
func MigrarDescer(ctx context.Context, pool *pgxpool.Pool) error {
	return errNaoImplementado
}

// MigrarStatus escreve em saida uma linha por migração, com o nome do arquivo
// e a indicação "aplicada" ou "pendente".
func MigrarStatus(ctx context.Context, pool *pgxpool.Pool, saida io.Writer) error {
	return errNaoImplementado
}

// Pronto informa se o banco está acessível e com todas as migrações aplicadas.
func Pronto(ctx context.Context, pool *pgxpool.Pool) error {
	return errNaoImplementado
}
