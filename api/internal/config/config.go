// Package config lê a configuração da API a partir das variáveis de ambiente.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"regexp"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

// enderecoPadrao é o endereço de escuta usado quando API_ADDR está vazia.
const enderecoPadrao = ":8080"

// Config é a configuração da API. S3 é o contrato dos comprovantes lido do
// ambiente no bootstrap: vazio é o storage desligado válido (o roteador
// monta igual e só o envio responde 500); presente e malformado/parcial
// derruba a subida, como o trio VAPID.
type Config struct {
	Addr        string
	DatabaseURL string
	S3          financeiro.ConfiguracaoS3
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
	// O trio VAPID é opcional, mas precisa estar completo e bem formado quando
	// presente. A mensagem não repete chave, contato nem valor recebido.
	if _, err := push.ConfiguracaoDoAmbiente(getenv); err != nil {
		return Config{}, errors.New("configuração Web Push inválida")
	}
	// O contrato S3_* segue a mesma regra: ausente por inteiro é storage
	// desligado; presente precisa ser completo e bem formado (endpoint URL
	// completa http/https, bucket comprovantes, credenciais). A mensagem
	// nunca repete endpoint, credencial nem segredo recebido.
	s3, err := financeiro.ConfiguracaoS3DoAmbiente(getenv)
	if err != nil {
		return Config{}, errors.New("configuração S3 inválida")
	}
	cfg.S3 = s3

	return cfg, nil
}

// String devolve a configuração com a senha da DATABASE_URL mascarada e
// o contrato S3 reduzido à disponibilidade — credenciais e segredo nunca
// aparecem, nem mesmo via %s/%v do campo.
func (c Config) String() string {
	return fmt.Sprintf("Config{Addr: %q, DatabaseURL: %q, S3: %s}", c.Addr, mascararSenha(c.DatabaseURL), c.S3.String())
}

// GoString devolve a configuração com a senha da DATABASE_URL mascarada, para
// que a formatação %#v também não vaze o valor.
func (c Config) GoString() string {
	return c.String()
}

// LogValue devolve a configuração para o slog com a senha da DATABASE_URL
// mascarada.
func (c Config) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("addr", c.Addr),
		slog.String("database_url", mascararSenha(c.DatabaseURL)),
		slog.Bool("s3_habilitado", c.S3.Habilitada()),
		slog.String("s3_bucket", c.S3.Bucket),
	)
}

// senhaDSN casa o valor de password= em um DSN no formato chave=valor, com o
// valor entre aspas simples (com escape \' como no libpq), entre aspas duplas
// ou sem aspas.
var senhaDSN = regexp.MustCompile(`(?i)(password\s*=\s*)('(?:\\.|[^'\\])*'|"[^"]*"|[^\s]*)`)

// senhaQuery casa password= na query crua da URL. Trabalha no texto, e não em
// u.Query(), que descarta pares com escape inválido (ex.: 100%segredo).
var senhaQuery = regexp.MustCompile(`(?i)((?:^|[&;])password=)[^&;]*`)

// mascararSenha substitui a senha da DATABASE_URL por "xxxxx" para que ela não
// vaze em log nem em mensagem de erro. Trata a senha na user-info da URL, no
// parâmetro password e em DSN no formato chave=valor.
func mascararSenha(databaseURL string) string {
	u, err := url.Parse(databaseURL)
	if err != nil {
		return "<url inválida>"
	}

	// Um DSN chave=valor é aceito por url.Parse como caminho, sem erro; nesse
	// caso o mascaramento é feito sobre o texto original.
	if u.Scheme == "" {
		return senhaDSN.ReplaceAllStringFunc(databaseURL, func(campo string) string {
			partes := senhaDSN.FindStringSubmatch(campo)
			valor := partes[2]
			if len(valor) >= 2 && (valor[0] == '\'' || valor[0] == '"') {
				return partes[1] + valor[:1] + "xxxxx" + valor[len(valor)-1:]
			}
			return partes[1] + "xxxxx"
		})
	}

	u.RawQuery = senhaQuery.ReplaceAllString(u.RawQuery, "${1}xxxxx")
	return u.Redacted()
}
