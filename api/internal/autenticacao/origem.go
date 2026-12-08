package autenticacao

import (
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// origemWebPadrao é a origem do Next no desenvolvimento local.
const origemWebPadrao = "http://localhost:3000"

// InterpretarOrigemWeb valida e normaliza a origem pública do app web lida de
// SIENA_WEB_ORIGIN. Aceita só http(s) com host, sem caminho, consulta,
// fragmento ou credenciais, e devolve a origem no formato canônico em que o
// navegador envia o cabeçalho Origin: esquema e host minúsculos, porta padrão
// do esquema omitida e sem barra final. HTTP só vale em localhost ou IP de
// loopback, onde o cookie de sessão pode trafegar sem Secure; qualquer outro
// host exige HTTPS. O segundo retorno indica se o cookie deve ser Secure.
func InterpretarOrigemWeb(valor string) (string, bool, error) {
	normalizada, host, esquema, err := normalizarOrigem(valor)
	if err != nil {
		return "", false, err
	}
	if esquema == "http" && !ehLoopback(host) {
		return "", false, errors.New("SIENA_WEB_ORIGIN inválida: use https fora de localhost")
	}
	return normalizada, !ehLoopback(host), nil
}

// normalizarOrigem serializa uma origem http(s) como o navegador faz: esquema e
// host em minúsculas, porta numérica validada e omitida quando é a padrão do
// esquema, e a barra final da configuração descartada. Devolve também o host
// sem porta e o esquema, usados na decisão do atributo Secure e na exigência de
// HTTPS fora de loopback.
func normalizarOrigem(valor string) (string, string, string, error) {
	valor = strings.TrimSpace(valor)
	if valor == "" {
		valor = origemWebPadrao
	}

	origem, err := url.Parse(valor)
	if err != nil {
		return "", "", "", errors.New("SIENA_WEB_ORIGIN inválida")
	}

	esquema := strings.ToLower(origem.Scheme)
	if esquema != "http" && esquema != "https" {
		return "", "", "", errors.New("SIENA_WEB_ORIGIN inválida: use http ou https")
	}
	if origem.Opaque != "" || origem.Host == "" || origem.Hostname() == "" {
		return "", "", "", errors.New("SIENA_WEB_ORIGIN inválida: informe só o esquema e o host")
	}
	if origem.User != nil {
		return "", "", "", errors.New("SIENA_WEB_ORIGIN inválida: não inclua credenciais")
	}
	if origem.Path != "" && origem.Path != "/" {
		return "", "", "", errors.New("SIENA_WEB_ORIGIN inválida: não inclua caminho")
	}
	if origem.RawQuery != "" || origem.ForceQuery {
		return "", "", "", errors.New("SIENA_WEB_ORIGIN inválida: não inclua consulta")
	}
	if origem.Fragment != "" || strings.Contains(valor, "#") {
		return "", "", "", errors.New("SIENA_WEB_ORIGIN inválida: não inclua fragmento")
	}

	porta, err := portaDaOrigem(origem.Host, esquema)
	if err != nil {
		return "", "", "", err
	}

	host := strings.ToLower(origem.Hostname())
	autoridade := host
	if strings.Contains(host, ":") {
		// IPv6 volta entre colchetes, como o navegador serializa.
		autoridade = "[" + host + "]"
	}
	if porta != "" {
		autoridade += ":" + porta
	}

	return esquema + "://" + autoridade, host, esquema, nil
}

// portaDaOrigem devolve a porta canônica de uma autoridade http(s): vazia
// quando não há porta ou quando ela é a padrão do esquema. Porta explícita
// vazia, não numérica ou fora de 1 a 65535 é recusada.
func portaDaOrigem(autoridade, esquema string) (string, error) {
	resto := autoridade
	if strings.HasPrefix(resto, "[") {
		fim := strings.LastIndex(resto, "]")
		if fim < 0 {
			return "", errors.New("SIENA_WEB_ORIGIN inválida: host IPv6 malformado")
		}
		resto = resto[fim+1:]
	} else if i := strings.LastIndex(resto, ":"); i >= 0 {
		resto = resto[i:]
	} else {
		return "", nil
	}

	if resto == "" {
		return "", nil
	}
	if !strings.HasPrefix(resto, ":") {
		return "", errors.New("SIENA_WEB_ORIGIN inválida: porta inválida")
	}

	digitos := resto[1:]
	if digitos == "" {
		return "", errors.New("SIENA_WEB_ORIGIN inválida: porta vazia")
	}
	for _, digito := range digitos {
		if digito < '0' || digito > '9' {
			return "", errors.New("SIENA_WEB_ORIGIN inválida: porta inválida")
		}
	}
	numero, err := strconv.Atoi(digitos)
	if err != nil || numero < 1 || numero > 65535 {
		return "", errors.New("SIENA_WEB_ORIGIN inválida: porta fora de 1 a 65535")
	}
	if (esquema == "http" && numero == 80) || (esquema == "https" && numero == 443) {
		return "", nil
	}
	return strconv.Itoa(numero), nil
}

// ehLoopback reconhece os hosts de desenvolvimento em que a web roda em http e
// o cookie de sessão não pode ser Secure: localhost e endereços IP de loopback.
func ehLoopback(host string) bool {
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
