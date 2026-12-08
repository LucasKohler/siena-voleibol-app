package autenticacao_test

// Testes defensivos do achado de API 1 da revisão de autenticacao-e-onboarding:
// a origem pública do app web só pode usar HTTP em localhost ou em IP de
// loopback. HTTPS externo continua aceito na forma canônica do cabeçalho
// Origin e exige o cookie Secure; HTTP externo é recusado. Nenhum erro ecoa a
// configuração recebida (credenciais, caminho, consulta ou fragmento).
//
// Todos os valores são sintéticos e não representam configuração real.

import (
	"strings"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

func TestInterpretarOrigemWebMantemOrigensCanonicas(t *testing.T) {
	casos := []struct {
		nome   string
		valor  string
		origem string
		seguro bool
	}{
		{
			nome:   "HTTPS externo com host maiúsculo, porta padrão e barra final",
			valor:  "https://App.Example.COM:443/",
			origem: "https://app.example.com",
			seguro: true,
		},
		{
			nome:   "HTTPS externo com porta própria",
			valor:  "https://app.example.com:8443",
			origem: "https://app.example.com:8443",
			seguro: true,
		},
		{
			nome:   "HTTP localhost em porta de desenvolvimento",
			valor:  "http://localhost:3000",
			origem: "http://localhost:3000",
			seguro: false,
		},
		{
			nome:   "HTTP localhost sem porta explícita",
			valor:  "http://localhost",
			origem: "http://localhost",
			seguro: false,
		},
		{
			nome:   "HTTP IPv4 de loopback",
			valor:  "http://127.0.0.1:3000",
			origem: "http://127.0.0.1:3000",
			seguro: false,
		},
		{
			nome:   "HTTP IPv4 de loopback sem porta explícita",
			valor:  "http://127.0.0.1",
			origem: "http://127.0.0.1",
			seguro: false,
		},
		{
			nome:   "HTTP IPv6 de loopback",
			valor:  "http://[::1]:3000",
			origem: "http://[::1]:3000",
			seguro: false,
		},
		{
			nome:   "HTTP IPv6 de loopback sem porta explícita",
			valor:  "http://[::1]",
			origem: "http://[::1]",
			seguro: false,
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			origem, seguro, err := autenticacao.InterpretarOrigemWeb(caso.valor)
			if err != nil {
				t.Fatalf("InterpretarOrigemWeb(%q) recusou uma origem válida: %v", caso.valor, err)
			}
			if origem != caso.origem {
				t.Errorf("origem = %q, quer %q", origem, caso.origem)
			}
			if seguro != caso.seguro {
				t.Errorf("Secure = %v, quer %v para %q", seguro, caso.seguro, caso.origem)
			}
		})
	}
}

func TestInterpretarOrigemWebRecusaHTTPForaDeLoopback(t *testing.T) {
	casos := []struct {
		nome  string
		valor string
	}{
		{"domínio público", "http://example.com"},
		{"domínio público com porta", "http://app.siena.invalid:8080"},
		{"nome que só parece localhost", "http://localhost.example.com"},
		{"IPv4 público", "http://192.0.2.10"},
		{"IPv6 público", "http://[2001:db8::1]:8080"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			origem, seguro, err := autenticacao.InterpretarOrigemWeb(caso.valor)
			if err == nil {
				t.Fatalf("InterpretarOrigemWeb(%q) aceitou HTTP fora de loopback como %q (Secure=%v)",
					caso.valor, origem, seguro)
			}
			if origem != "" || seguro {
				t.Errorf("origem inválida devolveu (%q, %v), quer (\"\", false)", origem, seguro)
			}
		})
	}
}

func TestInterpretarOrigemWebNaoEcoaConfiguracaoSensivel(t *testing.T) {
	const segredo = "segredo-sintetico-de-configuracao"

	casos := []struct {
		nome  string
		valor string
	}{
		{"credenciais", "https://atleta:" + segredo + "@example.com"},
		{"caminho", "https://example.com/" + segredo},
		{"consulta", "https://example.com/?token=" + segredo},
		{"fragmento", "https://example.com/#" + segredo},
		{"esquema não suportado", "ftp://example.com/" + segredo},
		{"porta malformada", "https://example.com:porta-" + segredo},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			_, _, err := autenticacao.InterpretarOrigemWeb(caso.valor)
			if err == nil {
				t.Fatalf("InterpretarOrigemWeb(%q) devia recusar a configuração", caso.valor)
			}
			if strings.Contains(err.Error(), segredo) {
				t.Errorf("o erro ecoou a parte sensível da configuração: %v", err)
			}
			if strings.Contains(err.Error(), caso.valor) {
				t.Errorf("o erro ecoou a configuração completa: %v", err)
			}
		})
	}
}
