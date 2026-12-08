package config

// Testes da configuração Web Push (spec web-push e D3 do design). O contrato
// mínimo esperado de 4.2:
//
//   - SIENA_PUSH_VAPID_PUBLIC_KEY, SIENA_PUSH_VAPID_PRIVATE_KEY e
//     SIENA_PUSH_VAPID_CONTACT formam o trio VAPID. Sem nenhuma das três, o
//     canal fica indisponível e Load continua aceitando a configuração da API.
//   - com o trio completo e válido, Load aceita. A chave pública é a chave
//     P-256 sem compressão em base64url (65 bytes) e a privada tem 32 bytes.
//   - configuração parcial ou malformada falha com mensagem que identifica a
//     configuração Web Push e nunca repete chave, contato ou valor recebido.
//   - String, %v, %+v, %#v e slog não expõem a chave privada nem o contato.
//   - SIENA_PUSH_PROVIDERS é opcional e fica fora da configuração comparável.
//
// Estes testes usam só Load, Config e String, portanto compilam com a base
// atual. Antes de 4.2, os casos de configuração parcial e malformada falham
// porque Load ignora as variáveis; esse é o vermelho esperado.

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

const (
	envPushPublica = "SIENA_PUSH_VAPID_PUBLIC_KEY"
	envPushPrivada = "SIENA_PUSH_VAPID_PRIVATE_KEY"
	envPushContato = "SIENA_PUSH_VAPID_CONTACT"
	contatoPush    = "mailto:siena-teste@siena.invalid"
)

// chavesPushGera devolve um par VAPID sintético no formato canônico do Web
// Push: chave pública P-256 sem compressão e escalar privado de 32 bytes,
// ambos em base64url sem preenchimento. Nenhum valor real é usado.
func chavesPushGera(t *testing.T) (publica, privada string) {
	t.Helper()

	chave, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gerar a chave VAPID sintética: %v", err)
	}
	publicaBytes, err := chave.PublicKey.Bytes()
	if err != nil {
		t.Fatalf("serializar a chave pública VAPID sintética: %v", err)
	}
	privada = base64.RawURLEncoding.EncodeToString(chave.D.FillBytes(make([]byte, 32)))
	publica = base64.RawURLEncoding.EncodeToString(publicaBytes)
	return publica, privada
}

// ambientePush monta o getenv dos testes com a DATABASE_URL válida e só as
// variáveis informadas; valor vazio significa variável ausente.
func ambientePush(valores map[string]string) func(string) string {
	return func(nome string) string {
		if nome == "DATABASE_URL" {
			if valor, existe := valores[nome]; existe {
				return valor
			}
			return databaseURL
		}
		return valores[nome]
	}
}

func TestLoadSemConfiguracaoWebPush(t *testing.T) {
	cfg, err := Load(ambientePush(nil))
	if err != nil {
		t.Fatalf("Load() sem VAPID erro inesperado: %v", err)
	}
	if cfg != (Config{Addr: ":8080", DatabaseURL: databaseURL}) {
		t.Errorf("Load() = %v; querer a configuração da API sem push", cfg)
	}
	if strings.Contains(strings.ToUpper(cfg.String()), "VAPID") {
		t.Errorf("String() sugere configuração VAPID ausente: %s", cfg.String())
	}
}

func TestLoadComConfiguracaoWebPushCompleta(t *testing.T) {
	publica, privada := chavesPushGera(t)
	valores := map[string]string{
		envPushPublica: publica,
		envPushPrivada: privada,
		envPushContato: contatoPush,
	}

	cfg, err := Load(ambientePush(valores))
	if err != nil {
		t.Fatalf("Load() com VAPID completo erro inesperado: %v", err)
	}
	if cfg.DatabaseURL != databaseURL || cfg.Addr != ":8080" {
		t.Errorf("Load() alterou a configuração da API: %v", cfg)
	}
	for _, formato := range []string{cfg.String(), fmt.Sprintf("%v", cfg), fmt.Sprintf("%+v", cfg), fmt.Sprintf("%#v", cfg)} {
		if strings.Contains(formato, privada) {
			t.Errorf("a configuração expõe a chave privada VAPID: %s", formato)
		}
		if strings.Contains(formato, contatoPush) {
			t.Errorf("a configuração expõe o contato VAPID: %s", formato)
		}
	}
}

func TestLoadRecusaConfiguracaoWebPushIncompleta(t *testing.T) {
	publica, privada := chavesPushGera(t)
	casos := []struct {
		nome    string
		valores map[string]string
	}{
		{"só a chave pública", map[string]string{envPushPublica: publica}},
		{"só a chave privada", map[string]string{envPushPrivada: privada}},
		{"só o contato", map[string]string{envPushContato: contatoPush}},
		{"público e privado sem contato", map[string]string{envPushPublica: publica, envPushPrivada: privada}},
		{"público e contato sem privado", map[string]string{envPushPublica: publica, envPushContato: contatoPush}},
		{"privado e contato sem público", map[string]string{envPushPrivada: privada, envPushContato: contatoPush}},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			cfg, err := Load(ambientePush(caso.valores))
			if err == nil {
				t.Fatal("Load() aceitou configuração Web Push parcial")
			}
			if !strings.Contains(strings.ToLower(err.Error()), "web push") {
				t.Errorf("erro = %q; querer mencionar a configuração Web Push", err)
			}
			if cfg != (Config{}) {
				t.Errorf("Load() devolveu configuração junto com o erro: %v", cfg)
			}
			for _, proibido := range []string{publica, privada, contatoPush} {
				if strings.Contains(err.Error(), proibido) {
					t.Errorf("o erro expõe um valor da configuração: %s", err)
				}
			}
		})
	}
}

func TestLoadRecusaConfiguracaoWebPushMalformada(t *testing.T) {
	publica, privada := chavesPushGera(t)
	zeros := base64.RawURLEncoding.EncodeToString(make([]byte, 65))
	curta := base64.RawURLEncoding.EncodeToString([]byte("chave-curta"))
	privadaCurta := base64.RawURLEncoding.EncodeToString(make([]byte, 16))

	casos := []struct {
		nome    string
		valores map[string]string
	}{
		{
			"chave pública fora do base64url",
			map[string]string{envPushPublica: "não-é-base64url!", envPushPrivada: privada, envPushContato: contatoPush},
		},
		{
			"chave pública de tamanho errado",
			map[string]string{envPushPublica: curta, envPushPrivada: privada, envPushContato: contatoPush},
		},
		{
			"chave pública fora da curva P-256",
			map[string]string{envPushPublica: zeros, envPushPrivada: privada, envPushContato: contatoPush},
		},
		{
			"chave privada de tamanho errado",
			map[string]string{envPushPublica: publica, envPushPrivada: privadaCurta, envPushContato: contatoPush},
		},
		{
			"chave privada fora do base64url",
			map[string]string{envPushPublica: publica, envPushPrivada: "não-é-base64url!", envPushContato: contatoPush},
		},
		{
			"contato sem esquema",
			map[string]string{envPushPublica: publica, envPushPrivada: privada, envPushContato: "siena@siena.invalid"},
		},
		{
			"contato mailto vazio",
			map[string]string{envPushPublica: publica, envPushPrivada: privada, envPushContato: "mailto:"},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			cfg, err := Load(ambientePush(caso.valores))
			if err == nil {
				t.Fatal("Load() aceitou configuração Web Push malformada")
			}
			if !strings.Contains(strings.ToLower(err.Error()), "web push") {
				t.Errorf("erro = %q; querer mencionar a configuração Web Push", err)
			}
			if cfg != (Config{}) {
				t.Errorf("Load() devolveu configuração junto com o erro: %v", cfg)
			}
			for _, valor := range caso.valores {
				// "mailto:" é o esquema esperado, não um valor secreto.
				if valor == "" || valor == "mailto:" {
					continue
				}
				if strings.Contains(err.Error(), valor) {
					t.Errorf("o erro expõe um valor da configuração: %s", err)
				}
			}
		})
	}
}

func TestConfigNaoExpoeMaterialWebPush(t *testing.T) {
	publica, privada := chavesPushGera(t)
	cfg, err := Load(ambientePush(map[string]string{
		envPushPublica: publica,
		envPushPrivada: privada,
		envPushContato: contatoPush,
	}))
	if err != nil {
		t.Fatalf("Load() com VAPID completo erro inesperado: %v", err)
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
		if strings.Contains(saida, privada) {
			t.Errorf("%s expõe a chave privada VAPID: %s", formato, saida)
		}
		if strings.Contains(saida, contatoPush) {
			t.Errorf("%s expõe o contato VAPID: %s", formato, saida)
		}
	}
	if strings.Contains(buffer.String(), "database_url") == false {
		t.Errorf("o log deixou de registrar a configuração da API: %s", buffer.String())
	}
}
