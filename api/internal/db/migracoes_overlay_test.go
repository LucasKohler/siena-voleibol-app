package db_test

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// nomesFixture são as migrações sintéticas que o TestMigracoesForaDeOrdem
// sobrepõe ao //go:embed do pacote com go -overlay. O nome segue o padrão de
// timestamp do D6 e as versões são independentes entre si.
var nomesFixture = []string{
	"20261101090000_fixture_contas.sql",
	"20261101091000_fixture_auditoria.sql",
}

// variavelFixture marca a execução interna do teste, a única que enxerga as
// fixtures embutidas pelo overlay.
const variavelFixture = "SIENA_MIGRACOES_FIXTURE"

// TestMigracoesForaDeOrdem compila este mesmo pacote com duas migrações
// independentes sobrepostas ao embed e executa, num processo separado, os
// cenários que precisam de um catálogo com lacuna possível: a 0001 já aplicada,
// a migração mais alta aplicada e outra anterior ainda ausente.
//
// O catálogo da execução interna é controlado: as migrações reais por
// timestamp são escondidas pelo overlay, e só a 0001 e as fixtures ficam
// embutidas. Assim o teste não muda de comportamento quando o catálogo real
// ganha novas migrações.
func TestMigracoesForaDeOrdem(t *testing.T) {
	if os.Getenv(variavelFixture) == "1" {
		t.Skip("execução interna; o cenário com as fixtures roda em TestCenarioMigracoesFixture")
	}
	if os.Getenv("SIENA_TEST_DATABASE_URL") == "" {
		t.Skip("SIENA_TEST_DATABASE_URL não definida; sem banco PostgreSQL para exercitar a lacuna")
	}
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skipf("go não encontrado no PATH; não é possível isolar as fixtures: %v", err)
	}

	pacote, err := os.Getwd()
	if err != nil {
		t.Fatalf("descobrir o diretório do pacote: %v", err)
	}
	api := filepath.Dir(filepath.Dir(pacote)) // api/internal/db -> api
	pastaMigracoes := filepath.Join(pacote, "migrations")
	pastaFixture := filepath.Join(pacote, "testdata", "migracoes_fixture")

	sobreposicao := make(map[string]string)
	entradas, err := os.ReadDir(pastaMigracoes)
	if err != nil {
		t.Fatalf("ler o diretório de migrações: %v", err)
	}
	for _, entrada := range entradas {
		nome := entrada.Name()
		if entrada.IsDir() || !strings.HasSuffix(nome, ".sql") || nome == "0001_categories.sql" {
			continue
		}
		// Caminho vazio no overlay equivale a apagar o arquivo do catálogo.
		sobreposicao[filepath.Join(pastaMigracoes, nome)] = ""
	}
	for _, nome := range nomesFixture {
		origem := filepath.Join(pastaFixture, nome)
		if _, err := os.Stat(origem); err != nil {
			t.Fatalf("fixture %q ausente: %v", origem, err)
		}
		sobreposicao[filepath.Join(pastaMigracoes, nome)] = origem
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
		"-run", "^TestCenarioMigracoesFixture$",
		"-overlay", caminhoOverlay,
		"-count=1",
		"-timeout", "5m",
		"-v",
		"./internal/db",
	)
	comando.Dir = api
	comando.Env = append(os.Environ(), variavelFixture+"=1")
	saida, err := comando.CombinedOutput()
	if err != nil {
		t.Fatalf("o cenário com as migrações sobrepostas falhou: %v\n%s", err, saida)
	}
	if !strings.Contains(string(saida), "--- PASS: TestCenarioMigracoesFixture") {
		t.Fatalf("a execução interna não rodou o cenário (saída sem PASS):\n%s", saida)
	}
}
