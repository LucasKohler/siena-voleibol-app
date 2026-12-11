package db_test

// O harness de overlay da Change 4 segue o padrão de TestMigracoesForaDeOrdem:
// compila o pacote com uma migração independente de timestamp maior (a
// "Change 7") e roda, num processo separado, o cenário que precisa da versão
// mais alta já aplicada. As migrações reais da Change 4 continuam no catálogo,
// ao contrário do que acontece com as fixtures da Change 2.

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
)

// nomeFixtureChange7 é a migração sintética sobreposta ao //go:embed. O
// timestamp fica acima das migrações publicadas e das migrações da Change 4,
// como se a Change 7 já tivesse sido implantada primeiro.
const nomeFixtureChange7 = "20270101000000_fixture_change7_treinos.sql"

// variavelFixtureTreinos marca a execução interna, a única que enxerga a
// fixture embutida pelo overlay.
const variavelFixtureTreinos = "SIENA_MIGRACOES_TREINOS_FIXTURE"

// versoesChange4Treinos delimita o cenário histórico da Change 4. Versões
// posteriores de outras changes (como a de ligas) não entram na lacuna
// simulada: nem as tabelas nem os registros dessas versões são removidos.
var versoesChange4Treinos = []int64{20261208130000, 20261208130100, 20261208130200}

// migracoesHistoricasChange4Treinos devolve apenas as três migrações da
// Change 4, sem as migrações posteriores de outras changes.
func migracoesHistoricasChange4Treinos(t *testing.T) []string {
	t.Helper()
	var nomes []string
	for _, nome := range migracoesDaChange4(t) {
		versao := versaoDe(t, nome)
		for _, alvo := range versoesChange4Treinos {
			if versao == alvo {
				nomes = append(nomes, nome)
				break
			}
		}
	}
	return nomes
}

// TestMigracoesTreinosForaDeOrdem compila este pacote com a fixture da Change 7
// sobreposta ao embed e executa TestCenarioTreinosForaDeOrdem num processo
// separado. Sem banco configurado o teste é pulado, como os demais testes de db.
func TestMigracoesTreinosForaDeOrdem(t *testing.T) {
	if os.Getenv(variavelFixtureTreinos) == "1" {
		t.Skip("execução interna; o cenário com a fixture roda em TestCenarioTreinosForaDeOrdem")
	}
	if os.Getenv("SIENA_TEST_DATABASE_URL") == "" {
		t.Skip("SIENA_TEST_DATABASE_URL não definida; sem banco PostgreSQL para exercitar a ordem inversa")
	}
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skipf("go não encontrado no PATH; não é possível embutir a fixture: %v", err)
	}

	pacote, err := os.Getwd()
	if err != nil {
		t.Fatalf("descobrir o diretório do pacote: %v", err)
	}
	api := filepath.Dir(filepath.Dir(pacote)) // api/internal/db -> api
	origem := filepath.Join(pacote, "testdata", "migracoes_fixture", nomeFixtureChange7)
	if _, err := os.Stat(origem); err != nil {
		t.Fatalf("fixture %q ausente: %v", origem, err)
	}

	sobreposicao := map[string]string{
		filepath.Join(pacote, "migrations", nomeFixtureChange7): origem,
	}
	conteudo, err := json.MarshalIndent(map[string]map[string]string{"Replace": sobreposicao}, "", "  ")
	if err != nil {
		t.Fatalf("gerar o arquivo de overlay: %v", err)
	}
	caminhoOverlay := filepath.Join(t.TempDir(), "overlay.json")
	if err := os.WriteFile(caminhoOverlay, conteudo, 0o600); err != nil {
		t.Fatalf("gravar o arquivo de overlay: %v", err)
	}

	comando := exec.CommandContext(t.Context(), goBin, "test",
		"-run", "^TestCenarioTreinosForaDeOrdem$",
		"-overlay", caminhoOverlay,
		"-count=1",
		"-timeout", "10m",
		"-v",
		"./internal/db",
	)
	comando.Dir = api
	comando.Env = append(os.Environ(), variavelFixtureTreinos+"=1")
	saida, err := comando.CombinedOutput()
	if err != nil {
		t.Fatalf("o cenário fora de ordem da Change 4 falhou: %v\n%s", err, saida)
	}
	if !strings.Contains(string(saida), "--- PASS: TestCenarioTreinosForaDeOrdem") {
		t.Fatalf("a execução interna não rodou o cenário (saída sem PASS):\n%s", saida)
	}
}

// TestCenarioTreinosForaDeOrdem aplica todas as migrações, inclusive a fixture
// da Change 7, e depois remove as tabelas e as versões da Change 4. A base fica
// com uma lacuna abaixo da versão mais alta, como no deploy que recebeu a
// Change 7 antes da Change 4. Pronto deve recusar a lacuna (readyz 503) e o up
// deve aplicar só as migrações da Change 4, sem repetir a mais alta.
func TestCenarioTreinosForaDeOrdem(t *testing.T) {
	if os.Getenv(variavelFixtureTreinos) != "1" {
		t.Skip("executado só por TestMigracoesTreinosForaDeOrdem, que embute a fixture com go -overlay")
	}

	pool := bancoDeTeste(t)
	novas := migracoesHistoricasChange4Treinos(t)
	if len(novas) != len(versoesChange4Treinos) {
		t.Fatalf("migrações históricas da Change 4 = %v; esperadas as três versões %v; não há lacuna para simular", novas, versoesChange4Treinos)
	}

	subir(t, pool)
	if versao := versaoAplicada(t, pool); versao != versaoFixtureChange7 {
		t.Fatalf("versão registrada = %d; esperada %d (fixture da Change 7)", versao, versaoFixtureChange7)
	}
	if marcador := marcadorDaChange7(t, pool); marcador != "preservar" {
		t.Fatalf("marcador da fixture da Change 7 = %q; esperado %q", marcador, "preservar")
	}

	// Simula a base que aplicou a Change 7 primeiro e ainda não recebeu a
	// Change 4: remove as tabelas e as linhas de versão da Change 4.
	for _, tabela := range tabelasDaChange4EmOrdemDeRemocao {
		if _, err := pool.Exec(t.Context(), `DROP TABLE IF EXISTS `+tabela+` CASCADE`); err != nil {
			t.Fatalf("remover a tabela %q para simular a lacuna: %v", tabela, err)
		}
	}
	for _, nome := range novas {
		resultado, err := pool.Exec(t.Context(), `DELETE FROM goose_db_version WHERE version_id = $1`, versaoDe(t, nome))
		if err != nil {
			t.Fatalf("apagar a versão da migração %q: %v", nome, err)
		}
		if linhas := resultado.RowsAffected(); linhas != 1 {
			t.Fatalf("linhas apagadas da versão %d = %d; esperada 1", versaoDe(t, nome), linhas)
		}
	}
	if versao := versaoAplicada(t, pool); versao != versaoFixtureChange7 {
		t.Fatalf("versão mais alta depois de remover a Change 4 = %d; esperada %d", versao, versaoFixtureChange7)
	}

	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Fatal("Pronto retornou nil com as migrações da Change 4 pendentes abaixo da versão mais alta; o readyz deveria responder 503")
	}

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações da Change 4 fora de ordem, sem repetir a Change 7: %v", err)
	}
	if versao := versaoAplicada(t, pool); versao != versaoFixtureChange7 {
		t.Fatalf("versão mais alta depois do up fora de ordem = %d; esperada %d sem reaplicar a Change 7", versao, versaoFixtureChange7)
	}
	var aplicadasDaChange4 int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM goose_db_version
WHERE is_applied AND version_id = ANY($1)`,
		versoesChange4Treinos).Scan(&aplicadasDaChange4); err != nil {
		t.Fatalf("contar as versões da Change 4 depois do up: %v", err)
	}
	if aplicadasDaChange4 != len(novas) {
		t.Fatalf("versões da Change 4 registradas depois do up = %d; esperadas %d", aplicadasDaChange4, len(novas))
	}
	for _, tabela := range tabelasDaChange4 {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q não existe depois do up fora de ordem", tabela)
		}
	}
	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de sanar a lacuna: %v", err)
	}
	if marcador := marcadorDaChange7(t, pool); marcador != "preservar" {
		t.Errorf("a fixture da Change 7 foi reaplicada: marcador = %q; esperado %q", marcador, "preservar")
	}
}

func marcadorDaChange7(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var marcador string
	if err := pool.QueryRow(t.Context(), `SELECT marcador FROM fixture_change7_treinos_teste WHERE id = 1`).Scan(&marcador); err != nil {
		t.Fatalf("ler o marcador da fixture da Change 7: %v", err)
	}
	return marcador
}
