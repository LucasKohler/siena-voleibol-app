package push

import (
	"bytes"
	"crypto/ecdh"
	"encoding/base64"
	"errors"
	"net/url"
	"strings"
)

const (
	// VariavelChavePublica é a chave pública VAPID em base64url. Pode chegar ao
	// navegador; as outras duas variáveis do trio ficam só no servidor.
	VariavelChavePublica = "SIENA_PUSH_VAPID_PUBLIC_KEY"
	// VariavelChavePrivada é o escalar P-256 em base64url. Nunca sai em
	// resposta, log ou mensagem de erro.
	VariavelChavePrivada = "SIENA_PUSH_VAPID_PRIVATE_KEY"
	// VariavelContato é o contato VAPID (mailto: ou https:). Também é privado.
	VariavelContato = "SIENA_PUSH_VAPID_CONTACT"
	// VariavelProvedores é a lista separada por vírgulas dos hosts de push
	// aceitos. Vazia usa a lista dos navegadores validados.
	VariavelProvedores = "SIENA_PUSH_PROVIDERS"
)

// provedoresConhecidos é a allowlist padrão dos serviços dos navegadores
// validados. Entradas iniciadas por "." aceitam o domínio base e os subdomínios
// com fronteira de ponto; as demais são exatas. O Edge usa hosts como
// wns2-bl2p.notify.windows.com e o Safari usa web.push.apple.com, por isso
// Windows e Apple entram como sufixo.
var provedoresConhecidos = []string{
	"fcm.googleapis.com",
	"updates.push.services.mozilla.com",
	".push.apple.com",
	".notify.windows.com",
}

// Configuracao reúne o trio VAPID e a allowlist de provedores. O contato e a
// chave privada nunca aparecem em String, %v, %#v ou log.
type Configuracao struct {
	ChavePublica string
	ChavePrivada string
	Contato      string
	Provedores   []string
}

// Habilitada informa se o trio VAPID está completo. A validação de formato é
// feita por Validar; um trio presente e malformado ainda precisa falhar no
// carregamento da API.
func (c Configuracao) Habilitada() bool {
	return c.ChavePublica != "" && c.ChavePrivada != "" && c.Contato != ""
}

// String devolve só a disponibilidade do canal, sem chaves nem contato.
func (c Configuracao) String() string {
	estado := "indisponível"
	if c.Habilitada() {
		estado = "disponível"
	}
	return "push.Configuracao{" + estado + "}"
}

// GoString mantém a formatação %#v livre das chaves e do contato.
func (c Configuracao) GoString() string {
	return c.String()
}

// Validar confere o formato das chaves, confirma que pública e privada formam
// o mesmo par P-256 e valida o contato. As mensagens são deliberadamente
// genéricas: o valor recebido nunca é repetido.
func (c Configuracao) Validar() error {
	if !c.Habilitada() {
		return errors.New("configuração Web Push incompleta")
	}
	publica, err := ChavePublicaBytes(c.ChavePublica)
	if err != nil {
		return errors.New("configuração Web Push inválida: chave pública")
	}
	_, privada, err := chavePrivadaECDSA(c.ChavePrivada)
	if err != nil {
		return errors.New("configuração Web Push inválida: chave privada")
	}
	chave, err := ecdh.P256().NewPrivateKey(privada)
	if err != nil || !bytes.Equal(chave.PublicKey().Bytes(), publica) {
		return errors.New("configuração Web Push inválida: par VAPID")
	}
	if !contatoValido(c.Contato) {
		return errors.New("configuração Web Push inválida: contato")
	}
	return nil
}

// ConfiguracaoDoAmbiente lê o trio VAPID e a lista de provedores. Sem nenhuma
// variável VAPID devolve a configuração zero e o canal indisponível; com o trio
// incompleto ou malformado devolve erro sem repetir valores.
func ConfiguracaoDoAmbiente(getenv func(string) string) (Configuracao, error) {
	if getenv == nil {
		getenv = func(string) string { return "" }
	}

	cfg := Configuracao{
		ChavePublica: strings.TrimSpace(getenv(VariavelChavePublica)),
		ChavePrivada: strings.TrimSpace(getenv(VariavelChavePrivada)),
		Contato:      strings.TrimSpace(getenv(VariavelContato)),
		Provedores:   provedoresDoAmbiente(getenv(VariavelProvedores)),
	}
	if cfg.ChavePublica == "" && cfg.ChavePrivada == "" && cfg.Contato == "" {
		cfg.ChavePublica, cfg.ChavePrivada, cfg.Contato = "", "", ""
		return cfg, nil
	}
	if !cfg.Habilitada() {
		return Configuracao{}, errors.New("configuração Web Push incompleta")
	}
	if err := cfg.Validar(); err != nil {
		return Configuracao{}, err
	}
	if len(cfg.Provedores) == 0 {
		cfg.Provedores = append([]string(nil), provedoresConhecidos...)
	}
	return cfg, nil
}

// provedoresDoAmbiente normaliza a lista separada por vírgulas: remove espaços,
// caixa e entradas vazias. A ordem informada é preservada.
func provedoresDoAmbiente(valor string) []string {
	var provedores []string
	for _, parte := range strings.Split(valor, ",") {
		parte = strings.ToLower(strings.TrimSpace(parte))
		parte = strings.TrimSuffix(parte, ".")
		if parte == "" {
			continue
		}
		provedores = append(provedores, parte)
	}
	return provedores
}

// ChavePublicaBytes decodifica a chave pública VAPID e confere o ponto P-256
// sem compressão (65 bytes começando em 0x04).
func ChavePublicaBytes(valor string) ([]byte, error) {
	bytesChave, err := decodificarBase64URL(valor)
	if err != nil {
		return nil, err
	}
	if len(bytesChave) != 65 || bytesChave[0] != 0x04 {
		return nil, errors.New("chave pública fora do formato P-256")
	}
	if _, err := ecdh.P256().NewPublicKey(bytesChave); err != nil {
		return nil, errors.New("chave pública fora da curva P-256")
	}
	return bytesChave, nil
}

// decodificarBase64URL aceita o formato sem preenchimento usado pelos
// navegadores e, por tolerância, a variante com '=' final.
func decodificarBase64URL(valor string) ([]byte, error) {
	valor = strings.TrimSpace(valor)
	if valor == "" {
		return nil, errors.New("valor vazio")
	}
	if decodificado, err := base64.RawURLEncoding.DecodeString(valor); err == nil {
		return decodificado, nil
	}
	return base64.URLEncoding.DecodeString(valor)
}

// contatoValido exige mailto: com destinatário ou https: com host. O esquema
// sem valor (mailto:) e um endereço sem esquema são recusados.
func contatoValido(contato string) bool {
	if strings.HasPrefix(strings.ToLower(contato), "mailto:") {
		return strings.TrimSpace(contato[len("mailto:"):]) != ""
	}
	alvo, err := url.Parse(contato)
	return err == nil && alvo.Scheme == "https" && alvo.Host != ""
}
