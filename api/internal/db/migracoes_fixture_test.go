package db_test

import (
	"os"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
)

// Versões das fixtures em testdata/migracoes_fixture, na ordem de criação.
const (
	versaoFixtureContas    int64 = 20261101090000
	versaoFixtureAuditoria int64 = 20261101091000
)

// TestCenarioMigracoesFixture exercita db.Pronto e db.MigrarSubir reais com um
// catálogo controlado: a 0001 e duas migrações por timestamp independentes,
// sobrepostas ao //go:embed por TestMigracoesForaDeOrdem com go -overlay.
//
// Sem SIENA_MIGRACOES_FIXTURE=1 o teste é pulado: fora do overlay o binário
// não contém as fixtures e o cenário da lacuna não existe.
func TestCenarioMigracoesFixture(t *testing.T) {
	if os.Getenv(variavelFixture) != "1" {
		t.Skip("executado só por TestMigracoesForaDeOrdem, que embute as fixtures com go -overlay")
	}

	t.Run("Banco vazio recebe a 0001 e as duas fixtures", func(t *testing.T) {
		pool := bancoDeTeste(t)
		subir(t, pool)

		esperadas := []int64{1, versaoFixtureContas, versaoFixtureAuditoria}
		if obtidas := versoesAplicadas(t, pool); !reflect.DeepEqual(obtidas, esperadas) {
			t.Fatalf("versões aplicadas = %v; esperadas = %v (0001 e fixtures sobrepostas)", obtidas, esperadas)
		}
		if versao := versaoAplicada(t, pool); versao != versaoFixtureAuditoria {
			t.Fatalf("versão registrada = %d; esperada = %d (fixture mais alta)", versao, versaoFixtureAuditoria)
		}
		for _, tabela := range []string{"categories", "fixture_contas_teste", "fixture_auditoria_teste"} {
			if !tabelaExiste(t, pool, tabela) {
				t.Fatalf("tabela %q não existe depois do up", tabela)
			}
		}
	})

	t.Run("Base na 0001 recebe as fixtures e conserva o catálogo", func(t *testing.T) {
		pool := bancoDeTeste(t)
		subir(t, pool)

		// A fixture mais alta foi a última aplicada; reverta as duas para
		// deixar a base exatamente como ficou depois da 0001.
		for _, nome := range []string{"fixture_auditoria_teste", "fixture_contas_teste"} {
			if err := db.MigrarDescer(t.Context(), pool); err != nil {
				t.Fatalf("reverter para simular a base na 0001 (%s): %v", nome, err)
			}
		}
		if versao := versaoAplicada(t, pool); versao != 1 {
			t.Fatalf("versão após voltar à base = %d; esperada = 1", versao)
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO categories (id, name, gender, level, sort_order)
VALUES ('cat_legada', 'Categoria Legada', 'female', 'base', 99)`); err != nil {
			t.Fatalf("cadastrar categoria antes das novas migrações: %v", err)
		}
		antes := categorias(t, pool)

		subir(t, pool)

		esperadas := []int64{1, versaoFixtureContas, versaoFixtureAuditoria}
		if obtidas := versoesAplicadas(t, pool); !reflect.DeepEqual(obtidas, esperadas) {
			t.Fatalf("versões aplicadas depois de atualizar a base = %v; esperadas = %v", obtidas, esperadas)
		}
		if depois := categorias(t, pool); !reflect.DeepEqual(depois, antes) {
			t.Fatalf("categorias mudaram ao aplicar as fixtures sobre a 0001:\nantes = %+v\ndepois = %+v", antes, depois)
		}
	})

	t.Run("Repetir o up não reaplica as fixtures", func(t *testing.T) {
		pool := bancoDeTeste(t)
		subir(t, pool)

		versoesAntes := versoesAplicadas(t, pool)
		linhasAntes := linhasGoose(t, pool)
		marcadorAntes := marcadorDaFixture(t, pool)

		subir(t, pool)

		if versoesDepois := versoesAplicadas(t, pool); !reflect.DeepEqual(versoesDepois, versoesAntes) {
			t.Fatalf("versões mudaram na segunda execução do up: antes = %v, depois = %v", versoesAntes, versoesDepois)
		}
		if linhasDepois := linhasGoose(t, pool); linhasDepois != linhasAntes {
			t.Fatalf("goose_db_version ganhou linhas na segunda execução do up: antes = %d, depois = %d", linhasAntes, linhasDepois)
		}
		if marcadorDepois := marcadorDaFixture(t, pool); marcadorDepois != marcadorAntes {
			t.Fatalf("a fixture mais alta foi reaplicada: marcador antes = %q, depois = %q", marcadorAntes, marcadorDepois)
		}
	})

	t.Run("Reverter e reaplicar restaura o esquema", func(t *testing.T) {
		pool := bancoDeTeste(t)
		subir(t, pool)
		antes := dumpEsquema(t, pool)

		for _, nome := range []string{"fixture_auditoria_teste", "fixture_contas_teste", "0001_categories.sql"} {
			if err := db.MigrarDescer(t.Context(), pool); err != nil {
				t.Fatalf("reverter %q: %v", nome, err)
			}
		}
		if versao := versaoAplicada(t, pool); versao != 0 {
			t.Fatalf("versão após reverter todas as migrações = %d; esperada = 0", versao)
		}
		for _, tabela := range []string{"categories", "fixture_contas_teste", "fixture_auditoria_teste"} {
			if tabelaExiste(t, pool, tabela) {
				t.Fatalf("tabela %q continuou existindo após reverter todas as migrações", tabela)
			}
		}

		subir(t, pool)
		if depois := dumpEsquema(t, pool); depois != antes {
			t.Fatalf("esquema depois de reaplicar as fixtures difere do original:\nantes:\n%s\ndepois:\n%s", antes, depois)
		}
	})

	t.Run("Lacuna abaixo da versão mais alta aplicada", func(t *testing.T) {
		pool := bancoDeTeste(t)
		subir(t, pool)

		// Simula a base que já aplicou a fixture mais alta e ainda não recebeu
		// a anterior: remove a tabela e a linha de versão da fixture baixa,
		// como se ela nunca tivesse sido aplicada.
		if _, err := pool.Exec(t.Context(), `DROP TABLE fixture_contas_teste`); err != nil {
			t.Fatalf("simular a fixture baixa como não aplicada: %v", err)
		}
		resultado, err := pool.Exec(t.Context(), `DELETE FROM goose_db_version WHERE version_id = $1`, versaoFixtureContas)
		if err != nil {
			t.Fatalf("apagar a versão da fixture baixa: %v", err)
		}
		if linhas := resultado.RowsAffected(); linhas != 1 {
			t.Fatalf("linhas apagadas da versão %d = %d; esperada 1", versaoFixtureContas, linhas)
		}
		if versao := versaoAplicada(t, pool); versao != versaoFixtureAuditoria {
			t.Fatalf("versão mais alta aplicada = %d; esperada = %d", versao, versaoFixtureAuditoria)
		}

		emLacuna := instantaneoDasVersoes(t, pool)
		if err := db.Pronto(t.Context(), pool); err == nil {
			t.Fatalf("Pronto retornou nil com a versão %d pendente e a mais alta (%d) aplicada; a sonda aceitou a lacuna", versaoFixtureContas, versaoFixtureAuditoria)
		}
		if depois := instantaneoDasVersoes(t, pool); !reflect.DeepEqual(depois, emLacuna) {
			t.Fatalf("Pronto alterou goose_db_version na lacuna:\nantes = %+v\ndepois = %+v", emLacuna, depois)
		}

		if err := db.MigrarSubir(t.Context(), pool); err != nil {
			t.Fatalf("aplicar a migração ausente %d sem repetir a mais alta: %v", versaoFixtureContas, err)
		}

		depoisDoUp := instantaneoDasVersoes(t, pool)
		if len(depoisDoUp) != len(emLacuna)+1 {
			t.Fatalf("goose_db_version ganhou %d linha(s) no up da lacuna; esperada exatamente 1 para a versão %d", len(depoisDoUp)-len(emLacuna), versaoFixtureContas)
		}
		if !reflect.DeepEqual(depoisDoUp[:len(emLacuna)], emLacuna) {
			t.Fatalf("o up da lacuna alterou linhas existentes de goose_db_version:\nantes = %+v\ndepois = %+v", emLacuna, depoisDoUp)
		}
		ultima := depoisDoUp[len(depoisDoUp)-1]
		if ultima.Versao != versaoFixtureContas || !ultima.Aplicada {
			t.Fatalf("linha nova do up = %+v; esperada a versão %d aplicada", ultima, versaoFixtureContas)
		}
		if versao := versaoAplicada(t, pool); versao != versaoFixtureAuditoria {
			t.Fatalf("versão mais alta depois do up = %d; esperada = %d sem reaplicar", versao, versaoFixtureAuditoria)
		}
		if !tabelaExiste(t, pool, "fixture_contas_teste") {
			t.Fatal("tabela da migração ausente não foi criada pelo up")
		}
		if marcador := marcadorDaFixture(t, pool); marcador != "preservar" {
			t.Fatalf("marcador da fixture mais alta = %q; esperado %q, sem reaplicação", marcador, "preservar")
		}

		saudavel := instantaneoDasVersoes(t, pool)
		if err := db.Pronto(t.Context(), pool); err != nil {
			t.Fatalf("Pronto depois de aplicar a migração ausente: %v", err)
		}
		if depois := instantaneoDasVersoes(t, pool); !reflect.DeepEqual(depois, saudavel) {
			t.Fatalf("Pronto alterou goose_db_version no banco saudável:\nantes = %+v\ndepois = %+v", saudavel, depois)
		}

		subir(t, pool)
		if depois := instantaneoDasVersoes(t, pool); !reflect.DeepEqual(depois, saudavel) {
			t.Fatalf("nova execução do up mudou goose_db_version: antes = %+v, depois = %+v", saudavel, depois)
		}
	})
}

// linhaDeVersao é uma cópia de uma linha de goose_db_version, usada para provar
// que a sonda de prontidão e o up não alteram os metadados de migração.
type linhaDeVersao struct {
	ID       int64
	Versao   int64
	Aplicada bool
	Quando   string
}

func instantaneoDasVersoes(t *testing.T, pool *pgxpool.Pool) []linhaDeVersao {
	t.Helper()
	linhas, err := pool.Query(t.Context(), `
SELECT id, version_id, is_applied, tstamp::text
FROM goose_db_version
ORDER BY id`)
	if err != nil {
		t.Fatalf("consultar goose_db_version: %v", err)
	}
	defer linhas.Close()

	var versoes []linhaDeVersao
	for linhas.Next() {
		var linha linhaDeVersao
		if err := linhas.Scan(&linha.ID, &linha.Versao, &linha.Aplicada, &linha.Quando); err != nil {
			t.Fatalf("ler goose_db_version: %v", err)
		}
		versoes = append(versoes, linha)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler goose_db_version: %v", err)
	}
	return versoes
}

func marcadorDaFixture(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM fixture_auditoria_teste`).Scan(&total); err != nil {
		t.Fatalf("contar as linhas da fixture de auditoria: %v", err)
	}
	if total != 1 {
		t.Fatalf("fixture_auditoria_teste tem %d linhas; esperada 1", total)
	}
	var marcador string
	if err := pool.QueryRow(t.Context(), `SELECT marcador FROM fixture_auditoria_teste`).Scan(&marcador); err != nil {
		t.Fatalf("ler o marcador da fixture de auditoria: %v", err)
	}
	return marcador
}
