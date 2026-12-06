package config

import (
	"bytes"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

const (
	senhaURL    = "senha-super-secreta"
	databaseURL = "postgres://usuario:" + senhaURL + "@localhost:5432/siena?sslmode=disable"
)

func TestLoad(t *testing.T) {
	testes := []struct {
		nome       string
		ambiente   map[string]string
		querer     Config
		erroContem string
	}{
		{
			nome:       "Variável obrigatória ausente",
			ambiente:   map[string]string{},
			erroContem: "variável obrigatória ausente: DATABASE_URL",
		},
		{
			nome: "Endereço de escuta padrão",
			ambiente: map[string]string{
				"DATABASE_URL": databaseURL,
			},
			querer: Config{Addr: ":8080", DatabaseURL: databaseURL},
		},
		{
			nome: "Endereço de escuta configurado",
			ambiente: map[string]string{
				"DATABASE_URL": databaseURL,
				"API_ADDR":     "127.0.0.1:9090",
			},
			querer: Config{Addr: "127.0.0.1:9090", DatabaseURL: databaseURL},
		},
		{
			nome: "Segredo não vaza no erro",
			ambiente: map[string]string{
				"DATABASE_URL": "postgres://usuario:" + senhaURL + "@localhost:porta/siena",
			},
			erroContem: "DATABASE_URL inválida",
		},
	}

	for _, teste := range testes {
		t.Run(teste.nome, func(t *testing.T) {
			cfg, err := Load(func(nome string) string {
				return teste.ambiente[nome]
			})

			if teste.erroContem != "" {
				if err == nil {
					t.Fatalf("Load() sem erro; querer erro contendo %q", teste.erroContem)
				}
				if !strings.Contains(err.Error(), teste.erroContem) {
					t.Errorf("Load() erro = %q; querer conter %q", err, teste.erroContem)
				}
				if strings.Contains(err.Error(), senhaURL) {
					t.Error("o erro expõe a senha da DATABASE_URL")
				}
				if cfg != (Config{}) {
					t.Errorf("Load() devolveu configuração junto com o erro: %v", cfg)
				}
				return
			}

			if err != nil {
				t.Fatalf("Load() erro inesperado: %v", err)
			}
			if cfg != teste.querer {
				t.Errorf("Load() = %v; querer %v", cfg, teste.querer)
			}
		})
	}
}

func TestConfigNaoExpoeSenha(t *testing.T) {
	cfg, err := Load(func(nome string) string {
		if nome == "DATABASE_URL" {
			return databaseURL
		}
		return ""
	})
	if err != nil {
		t.Fatalf("Load() erro inesperado: %v", err)
	}

	saidas := []string{
		fmt.Sprintf("%v", cfg),
		fmt.Sprintf("%+v", cfg),
		fmt.Sprintf("%s", cfg),
	}
	for _, saida := range saidas {
		if strings.Contains(saida, senhaURL) {
			t.Error("a formatação da Config expõe a senha da DATABASE_URL")
		}
	}

	var buffer bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buffer, nil))
	log.Info("configuração carregada", "config", cfg)
	if strings.Contains(buffer.String(), senhaURL) {
		t.Error("o log expõe a senha da DATABASE_URL")
	}
	if !strings.Contains(buffer.String(), "database_url") {
		t.Errorf("o log não registrou a configuração: %s", buffer.String())
	}
}
