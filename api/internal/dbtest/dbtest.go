// Package dbtest oferece um banco PostgreSQL temporário para os testes de banco.
package dbtest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// New cria um banco temporário chamado siena_test_<aleatório> e devolve a URL
// para ele, apagando-o no fim do teste com DROP DATABASE … WITH (FORCE).
//
// A URL do banco de administração vem de SIENA_TEST_DATABASE_URL. Sem ela, o
// teste é pulado; com SIENA_EXIGIR_BANCO_TESTE=1, a ausência falha o teste.
func New(t *testing.T) string {
	t.Helper()

	urlBase := os.Getenv("SIENA_TEST_DATABASE_URL")
	if urlBase == "" {
		if os.Getenv("SIENA_EXIGIR_BANCO_TESTE") == "1" {
			t.Fatal("SIENA_TEST_DATABASE_URL não definida; os testes de banco são obrigatórios com SIENA_EXIGIR_BANCO_TESTE=1")
		}
		t.Skip("SIENA_TEST_DATABASE_URL não definida; pulando teste de banco")
	}

	alvo, err := url.Parse(urlBase)
	if err != nil {
		t.Fatalf("interpretar SIENA_TEST_DATABASE_URL: %v", err)
	}

	ctx, cancelar := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancelar()

	conexao, err := conectar(ctx, urlBase)
	if err != nil {
		t.Fatalf("conectar ao banco de teste: %v", err)
	}
	defer conexao.Close(context.Background())

	nome := "siena_test_" + sufixoAleatorio(t)
	if _, err := conexao.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{nome}.Sanitize()); err != nil {
		t.Fatalf("criar banco de teste %q: %v", nome, err)
	}

	t.Cleanup(func() {
		ctx, cancelar := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancelar()

		conexao, err := conectar(ctx, urlBase)
		if err != nil {
			t.Logf("não foi possível conectar para apagar o banco %q: %v", nome, err)
			return
		}
		defer conexao.Close(context.Background())

		if _, err := conexao.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{nome}.Sanitize()+" WITH (FORCE)"); err != nil {
			t.Logf("não foi possível apagar o banco %q: %v", nome, err)
		}
	})

	alvo.Path = "/" + nome
	alvo.RawPath = ""
	return alvo.String()
}

// conectar abre uma conexão em protocolo simples, que aceita comandos
// utilitários como CREATE DATABASE e DROP DATABASE.
func conectar(ctx context.Context, urlBase string) (*pgx.Conn, error) {
	config, err := pgx.ParseConfig(urlBase)
	if err != nil {
		return nil, err
	}
	config.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	return pgx.ConnectConfig(ctx, config)
}

func sufixoAleatorio(t *testing.T) string {
	t.Helper()
	sufixo := make([]byte, 8)
	if _, err := rand.Read(sufixo); err != nil {
		t.Fatalf("gerar sufixo aleatório: %v", err)
	}
	return hex.EncodeToString(sufixo)
}
