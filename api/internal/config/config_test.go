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
	segredo     = "segredo"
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
	testes := []struct {
		nome        string
		databaseURL string
		querer      string
	}{
		{
			nome:        "Senha na user-info da URL",
			databaseURL: "postgres://usuario:" + segredo + "@localhost:5432/siena?sslmode=disable",
			querer:      "postgres://usuario:xxxxx@localhost:5432/siena?sslmode=disable",
		},
		{
			nome:        "Senha no parâmetro password",
			databaseURL: "postgres://usuario@localhost:5432/siena?password=" + segredo,
			querer:      "postgres://usuario@localhost:5432/siena?password=xxxxx",
		},
		{
			nome:        "Senha em DSN chave=valor",
			databaseURL: "host=localhost user=usuario password=" + segredo + " dbname=siena",
			querer:      "host=localhost user=usuario password=xxxxx dbname=siena",
		},
		{
			nome:        "Senha entre aspas em DSN chave=valor",
			databaseURL: "host=localhost user=usuario password='" + segredo + "' dbname=siena",
			querer:      "host=localhost user=usuario password='xxxxx' dbname=siena",
		},
		{
			nome:        "Senha com escape inválido no parâmetro password",
			databaseURL: "postgres://usuario@localhost:5432/siena?sslmode=disable;password=100%" + segredo,
			querer:      "postgres://usuario@localhost:5432/siena?sslmode=disable;password=xxxxx",
		},
		{
			nome:        "Senha com apóstrofo escapado em DSN chave=valor",
			databaseURL: `host=localhost user=usuario password='abc\'` + segredo + `' dbname=siena`,
			querer:      "host=localhost user=usuario password='xxxxx' dbname=siena",
		},
	}

	for _, teste := range testes {
		t.Run(teste.nome, func(t *testing.T) {
			cfg, err := Load(func(nome string) string {
				if nome == "DATABASE_URL" {
					return teste.databaseURL
				}
				return ""
			})
			if err != nil {
				t.Fatalf("Load() erro inesperado: %v", err)
			}

			saidas := map[string]string{
				"String()": cfg.String(),
				"%v":       fmt.Sprintf("%v", cfg),
				"%+v":      fmt.Sprintf("%+v", cfg),
				"%#v":      fmt.Sprintf("%#v", cfg),
			}

			var buffer bytes.Buffer
			log := slog.New(slog.NewJSONHandler(&buffer, nil))
			log.Info("configuração carregada", "config", cfg)
			saidas["log slog JSON"] = buffer.String()

			for formato, saida := range saidas {
				if strings.Contains(saida, segredo) {
					t.Errorf("%s expõe a senha da DATABASE_URL: %s", formato, saida)
				}
			}
			if !strings.Contains(saidas["String()"], teste.querer) {
				t.Errorf("String() = %q; querer conter %q", saidas["String()"], teste.querer)
			}
			if !strings.Contains(buffer.String(), "database_url") {
				t.Errorf("o log não registrou a configuração: %s", buffer.String())
			}
		})
	}
}
