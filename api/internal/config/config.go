// Package config lê a configuração da API a partir das variáveis de ambiente.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net/url"
)

// enderecoPadrao é o endereço de escuta usado quando API_ADDR está vazia.
const enderecoPadrao = ":8080"

// Config é a configuração da API.
type Config struct {
	Addr        string
	DatabaseURL string
}

// Load lê a configuração das variáveis de ambiente. DATABASE_URL é obrigatória;
// API_ADDR é opcional e vale ":8080" quando vazia.
func Load(getenv func(string) string) (Config, error) {
	cfg := Config{
		Addr:        getenv("API_ADDR"),
		DatabaseURL: getenv("DATABASE_URL"),
	}

	if cfg.DatabaseURL == "" {
		return Config{}, errors.New("variável obrigatória ausente: DATABASE_URL")
	}
	if _, err := url.Parse(cfg.DatabaseURL); err != nil {
		// O erro de url.Parse carrega a URL inteira, com a senha; por isso a
		// mensagem devolvida não repete o valor da variável.
		return Config{}, errors.New("DATABASE_URL inválida")
	}
	if cfg.Addr == "" {
		cfg.Addr = enderecoPadrao
	}

	return cfg, nil
}

// String devolve a configuração com a senha da DATABASE_URL mascarada.
func (c Config) String() string {
	return fmt.Sprintf("Config{Addr: %q, DatabaseURL: %q}", c.Addr, mascararSenha(c.DatabaseURL))
}

// LogValue devolve a configuração para o slog com a senha da DATABASE_URL
// mascarada.
func (c Config) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("addr", c.Addr),
		slog.String("database_url", mascararSenha(c.DatabaseURL)),
	)
}

// mascararSenha substitui a senha da URL por "xxxxx" para que ela não vaze em
// log nem em mensagem de erro.
func mascararSenha(databaseURL string) string {
	u, err := url.Parse(databaseURL)
	if err != nil {
		return "<url inválida>"
	}
	return u.Redacted()
}
