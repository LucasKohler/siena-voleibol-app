package push

import (
	"context"
	"crypto/ecdh"
	"net"
	"net/url"
	"strings"
	"time"
)

// limiteDoEndpoint acompanha o CHECK da tabela push_subscriptions.
const limiteDoEndpoint = 2048

// Destino é o material mínimo necessário para entregar uma inscrição. Endpoint,
// p256dh e auth são dados externos e nunca aparecem em log ou resposta.
type Destino struct {
	Endpoint string
	P256DH   string
	Auth     string
}

// ValidarDestino aceita somente HTTPS de um host exatamente listado na
// allowlist, sem credenciais e na porta 443. IP literal, localhost e portas
// alternativas são recusados mesmo quando listados.
func ValidarDestino(endpoint string, provedores []string) error {
	if endpoint == "" || len(endpoint) > limiteDoEndpoint {
		return ErrDestinoInvalido
	}
	alvo, err := url.Parse(endpoint)
	if err != nil {
		return ErrDestinoInvalido
	}
	if !strings.EqualFold(alvo.Scheme, "https") || alvo.Host == "" || alvo.User != nil {
		return ErrDestinoInvalido
	}
	if porta := alvo.Port(); porta != "" && porta != "443" {
		return ErrDestinoInvalido
	}

	host := strings.ToLower(strings.TrimSuffix(alvo.Hostname(), "."))
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return ErrDestinoInvalido
	}
	if net.ParseIP(host) != nil {
		return ErrDestinoInvalido
	}
	if !hostPermitido(host, provedores) {
		return ErrDestinoInvalido
	}
	return nil
}

// ValidarDestinoPublico acrescenta a checagem de resolução: um host da
// allowlist que resolva para loopback, rede privada, link-local, multicast ou
// endereço não especificado é recusado. Uma falha de DNS não é um destino
// privado; a conexão também falharia, então o chamador trata como dado
// externo inválido apenas quando a resolução confirma um endereço interno.
func ValidarDestinoPublico(ctx context.Context, endpoint string, provedores []string) error {
	if err := ValidarDestino(endpoint, provedores); err != nil {
		return err
	}
	alvo, err := url.Parse(endpoint)
	if err != nil {
		return ErrDestinoInvalido
	}

	ctx, cancelar := context.WithTimeout(ctx, 2*time.Second)
	defer cancelar()
	enderecos, err := net.DefaultResolver.LookupIPAddr(ctx, alvo.Hostname())
	if err != nil {
		return nil
	}
	for _, endereco := range enderecos {
		if !enderecoPublico(endereco.IP) {
			return ErrDestinoInvalido
		}
	}
	return nil
}

// enderecosPublicos resolve o host e devolve somente os IPs públicos. Uma falha
// de resolução ou a ausência de endereço público impede a conexão; o cadastro
// usa ValidarDestinoPublico, que tolera DNS indisponível para hosts de teste
// configurados explicitamente.
func enderecosPublicos(ctx context.Context, host string) ([]net.IP, error) {
	enderecos, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	publicos := make([]net.IP, 0, len(enderecos))
	for _, endereco := range enderecos {
		if enderecoPublico(endereco.IP) {
			publicos = append(publicos, endereco.IP)
		}
	}
	if len(publicos) == 0 {
		return nil, ErrDestinoInvalido
	}
	return publicos, nil
}

// hostPermitido compara o host com cada entrada da allowlist exata. Entradas
// começando com "." permitem o domínio base e os subdomínios com a fronteira do
// ponto, sem casar um sufixo arbitrário como "maliciosoexemplo.com".
func hostPermitido(host string, provedores []string) bool {
	for _, provedor := range provedores {
		provedor = strings.ToLower(strings.TrimSpace(provedor))
		provedor = strings.TrimSuffix(provedor, ".")
		if provedor == "" {
			continue
		}
		if provedor[0] == '.' {
			base := provedor[1:]
			if host == base || strings.HasSuffix(host, provedor) {
				return true
			}
			continue
		}
		if host == provedor {
			return true
		}
	}
	return false
}

// enderecoPublico recusa os intervalos que não podem ser um provedor de push
// público. A lista cobre IPv4 e IPv6, inclusive ULA e link-local.
func enderecoPublico(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
		return false
	}
	// 100.64.0.0/10 (CGNAT) e 0.0.0.0/8 não são provedores públicos alcançáveis.
	if ip4 := ip.To4(); ip4 != nil {
		if ip4[0] == 0 {
			return false
		}
		if ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127 {
			return false
		}
	}
	return true
}

// ValidarChavesDeInscricao confere o ponto P-256 e o segredo de autenticação
// (16 bytes) vindos do navegador antes de qualquer gravação ou chamada externa.
func ValidarChavesDeInscricao(p256dh, auth string) error {
	ponto, err := decodificarBase64URL(p256dh)
	if err != nil {
		return ErrDestinoInvalido
	}
	if len(ponto) != 65 || ponto[0] != 0x04 {
		return ErrDestinoInvalido
	}
	if _, err := ecdh.P256().NewPublicKey(ponto); err != nil {
		return ErrDestinoInvalido
	}

	segredo, err := decodificarBase64URL(auth)
	if err != nil {
		return ErrDestinoInvalido
	}
	if len(segredo) != 16 {
		return ErrDestinoInvalido
	}
	return nil
}
