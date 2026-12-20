//go:build e2econtrole

package main

// Composição OAuth do binário dedicado E2E (tarefa 3.2). Este arquivo só
// existe no binário montado com `-tags e2econtrole` pelo runner em modo
// com provedor local (scripts/testar-e2e.ps1 -ProvedorOAuthLocal); o
// binário padrão compila a versão de oauth_padrao.go e preserva apenas
// os endpoints oficiais do Google para a configuração normal.
//
// Com SIENA_E2E_OAUTH_BASE_URL de loopback presente, o fluxo Google da
// API desta execução passa a usar o provedor OAuth local de teste
// (autorização, token e JWKS do mesmo provedor sintético efêmero),
// reutilizando exatamente a validação real de ComGoogle: PKCE S256,
// state e nonce de uso único, assinatura RS256, emissor, audiência e
// e-mail verificado. Sem a variável, este binário dedicado cai para a
// configuração normal do Google, como o padrão. Cliente e segredo são
// sintéticos da execução, entregues pelo ambiente pelo runner; nunca
// são registrados em log nem em erro.

import (
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

// clienteOAuthE2EPadrao é o identificador sintético usado quando o runner
// anuncia o provedor sem um cliente explícito. O segredo não tem padrão:
// sem ele a composição E2E recusa a subida em vez de presumir um valor.
const clienteOAuthE2EPadrao = "siena-e2e-oauth-cliente.invalid"

// googleDaComposicao devolve a configuração do Google desta composição:
// provedor local de teste quando SIENA_E2E_OAUTH_BASE_URL está presente,
// senão a configuração normal do ambiente. Base presente precisa ser
// origem HTTP de loopback sem caminho, consulta ou credenciais; qualquer
// outra forma recusa a subida em vez de apontar a sessão para fora do
// ambiente descartável.
func googleDaComposicao(getenv func(string) string, origemWeb string) (autenticacao.ConfigGoogle, bool, error) {
	baseCrua := strings.TrimSpace(getenv("SIENA_E2E_OAUTH_BASE_URL"))
	clienteID := strings.TrimSpace(getenv("SIENA_E2E_OAUTH_CLIENT_ID"))
	clienteSegredo := strings.TrimSpace(getenv("SIENA_E2E_OAUTH_CLIENT_SECRET"))

	if baseCrua == "" {
		if clienteID != "" || clienteSegredo != "" {
			return autenticacao.ConfigGoogle{}, false, errors.New("SIENA_E2E_OAUTH_CLIENT_ID/SIENA_E2E_OAUTH_CLIENT_SECRET sem SIENA_E2E_OAUTH_BASE_URL: a composição E2E do provedor local exige a base do provedor")
		}
		google, ok := autenticacao.ConfigGoogleDoAmbiente(getenv, origemWeb)
		return google, ok, nil
	}

	base, err := normalizarBaseOAuthE2E(baseCrua)
	if err != nil {
		return autenticacao.ConfigGoogle{}, false, err
	}
	if clienteSegredo == "" {
		return autenticacao.ConfigGoogle{}, false, errors.New("SIENA_E2E_OAUTH_CLIENT_SECRET ausente: a composição E2E do provedor local exige o segredo sintético do cliente da execução")
	}
	if clienteID == "" {
		clienteID = clienteOAuthE2EPadrao
	}

	return autenticacao.ConfigGoogle{
		ClientID:     clienteID,
		ClientSecret: clienteSegredo,
		RedirectURL:  strings.TrimRight(origemWeb, "/") + autenticacao.CaminhoGoogleRetorno,
		AuthURL:      base + "/authorize",
		TokenURL:     base + "/token",
		Issuer:       base,
		JWKSURL:      base + "/jwks",
	}, true, nil
}

// normalizarBaseOAuthE2E aceita só a origem HTTP de loopback do provedor
// local (127.0.0.1, localhost ou ::1), sem caminho além da barra final,
// consulta, fragmento ou credenciais, e a devolve sem a barra final para
// montar autorização, token e JWKS e para conferir o emissor do ID token.
func normalizarBaseOAuthE2E(valor string) (string, error) {
	origem, err := url.Parse(valor)
	if err != nil || origem.Scheme != "http" || origem.Opaque != "" || origem.Host == "" || origem.Hostname() == "" {
		return "", errors.New("SIENA_E2E_OAUTH_BASE_URL inválida: informe só a origem HTTP de loopback do provedor local")
	}
	if origem.User != nil {
		return "", errors.New("SIENA_E2E_OAUTH_BASE_URL inválida: não inclua credenciais")
	}
	if origem.Path != "" && origem.Path != "/" {
		return "", errors.New("SIENA_E2E_OAUTH_BASE_URL inválida: não inclua caminho")
	}
	if origem.RawQuery != "" || origem.ForceQuery || origem.Fragment != "" || strings.Contains(valor, "#") {
		return "", errors.New("SIENA_E2E_OAUTH_BASE_URL inválida: não inclua consulta nem fragmento")
	}
	if porta := origem.Port(); porta != "" {
		numero, err := strconv.Atoi(porta)
		if err != nil || numero < 1 || numero > 65535 {
			return "", errors.New("SIENA_E2E_OAUTH_BASE_URL inválida: porta fora de 1 a 65535")
		}
	}
	host := strings.TrimSuffix(strings.ToLower(origem.Hostname()), ".")
	loopback := host == "localhost"
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		loopback = true
	}
	if !loopback {
		return "", errors.New("SIENA_E2E_OAUTH_BASE_URL fora do loopback: o provedor OAuth local só existe no ambiente E2E descartável")
	}
	return "http://" + origem.Host, nil
}
