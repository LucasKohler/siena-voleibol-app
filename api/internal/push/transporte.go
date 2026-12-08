package push

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/hkdf"
)

// Resultado é o desfecho de uma tentativa. Indeterminado marca o envio que
// pode ter chegado ao provedor, mas cuja confirmação se perdeu: a fila não
// reenvia automaticamente nesse caso.
type Resultado struct {
	Status        int
	Erro          error
	Indeterminado bool
}

// Transporte entrega uma mensagem a um destino. O serviço injeta a
// implementação VAPID em produção e um transporte falso nos testes.
type Transporte interface {
	Enviar(ctx context.Context, destino Destino, mensagem Mensagem, ttl time.Duration) Resultado
}

// TransporteVAPID assina o pedido com VAPID (RFC 8292) e cifra a carga com
// aes128gcm (RFC 8291). O cliente HTTP injetado permite desviar a rede para um
// provedor simulado nos testes; redirecionamentos nunca são seguidos.
type TransporteVAPID struct {
	configuracao Configuracao
	cliente      *http.Client
	agora        func() time.Time
}

const validadeDoJWT = 12 * time.Hour

// NovoTransporteVAPID valida a configuração e monta o transporte. Cliente nil
// usa o transporte padrão endurecido: sem proxy do ambiente, com prazo de 10s e
// um DialContext que revalida o host permitido e disca somente um IP público
// resolvido na hora da conexão. Um cliente injetado é reutilizado para os
// testes desviarem a rede, recebendo apenas a política de não seguir
// redirecionamentos sem alterar o original.
func NovoTransporteVAPID(cfg Configuracao, cliente *http.Client) (*TransporteVAPID, error) {
	if err := cfg.Validar(); err != nil {
		return nil, err
	}
	if cliente == nil {
		base, ok := http.DefaultTransport.(*http.Transport)
		if !ok {
			base = &http.Transport{}
		}
		transporteHTTP := base.Clone()
		// O proxy herdado do ambiente poderia desviar a conexão para um host
		// fora da allowlist antes do DialContext; o canal fala direto com o
		// provedor validado.
		transporteHTTP.Proxy = nil
		transporteHTTP.DialContext = discadorPublico(cfg.Provedores)
		cliente = &http.Client{Timeout: 10 * time.Second, Transport: transporteHTTP}
	}
	copia := *cliente
	copia.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return &TransporteVAPID{configuracao: cfg, cliente: &copia, agora: time.Now}, nil
}

// discadorPublico devolve o DialContext do transporte de produção. Cada nova
// conexão repete a validação da allowlist, resolve o nome e disca apenas um dos
// endereços públicos devolvidos pela resolução. O nome original continua na
// requisição, então o handshake TLS verifica o hostname do certificado.
func discadorPublico(provedores []string) func(context.Context, string, string) (net.Conn, error) {
	discador := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	return func(ctx context.Context, rede, endereco string) (net.Conn, error) {
		host, porta, err := net.SplitHostPort(endereco)
		if err != nil {
			return nil, err
		}
		// O endereço recebido pelo DialContext já é o host:443 da requisição;
		// repetir ValidarDestino impede que uma conexão nova fuja da allowlist.
		if err := ValidarDestino("https://"+net.JoinHostPort(host, porta)+"/", provedores); err != nil {
			return nil, err
		}
		enderecos, err := enderecosPublicos(ctx, host)
		if err != nil {
			return nil, err
		}
		var ultimoErro error
		for _, ip := range enderecos {
			conexao, err := discador.DialContext(ctx, rede, net.JoinHostPort(ip.String(), porta))
			if err == nil {
				return conexao, nil
			}
			ultimoErro = err
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
		}
		return nil, ultimoErro
	}
}

// Enviar valida destino, resolução pública e mensagem antes da rede, cifra a
// carga e classifica a resposta do provedor. Só 404 e 410 viram
// ErrInscricaoExpirada; falhas de rede e 408/429/5xx são temporárias e
// preservam a inscrição.
func (t *TransporteVAPID) Enviar(ctx context.Context, destino Destino, mensagem Mensagem, ttl time.Duration) Resultado {
	if err := mensagem.Validar(); err != nil {
		return Resultado{Erro: ErrMensagemInvalida}
	}
	if err := ValidarDestinoPublico(ctx, destino.Endpoint, t.configuracao.Provedores); err != nil {
		return Resultado{Erro: ErrDestinoInvalido}
	}
	if err := ValidarChavesDeInscricao(destino.P256DH, destino.Auth); err != nil {
		return Resultado{Erro: ErrDestinoInvalido}
	}

	corpo, err := cifrarCarga(destino, mensagem)
	if err != nil {
		return Resultado{Erro: ErrDestinoInvalido}
	}
	autorizacao, err := t.autorizacaoVAPID(destino.Endpoint)
	if err != nil {
		return Resultado{Erro: ErrIndisponivel}
	}

	// A validação de DNS, a cifragem e a assinatura podem consumir o prazo da
	// tentativa. Antes de montar o pedido, limita o TTL ao que resta e recusa o
	// envio já expirado. Como nada foi entregue ainda, essa falha é
	// comprovadamente anterior à rede e não vira resultado indeterminado; o
	// mesmo contexto segue para o cliente HTTP e encerra um POST em andamento.
	if err := ctx.Err(); err != nil {
		return Resultado{Erro: ErrEnvioTemporario}
	}
	if prazo, ok := ctx.Deadline(); ok {
		restante := time.Until(prazo)
		if restante <= 0 {
			return Resultado{Erro: ErrEnvioTemporario}
		}
		if restante < ttl {
			ttl = restante
		}
	}

	// O corpo rastreia quantos bytes o cliente HTTP consumiu. Zero bytes prova
	// que o pedido não chegou a ser escrito; qualquer leitura impede afirmar
	// que o provedor não aceitou a entrega. O leitor não é um dos tipos que o
	// net/http reconhece para GetBody, então o POST também não é repetido
	// automaticamente por replay de transporte.
	corpoDoPedido := &corpoRastreado{leitor: bytes.NewReader(corpo)}
	requisicao, err := http.NewRequestWithContext(ctx, http.MethodPost, destino.Endpoint, corpoDoPedido)
	if err != nil {
		return Resultado{Erro: ErrDestinoInvalido}
	}
	// O leitor rastreado não é reconhecido pelo NewRequest, então o tamanho é
	// declarado explicitamente: os provedores recebem Content-Length em vez de
	// transferência em chunks.
	requisicao.ContentLength = int64(len(corpo))
	segundos := int64(ttl / time.Second)
	if segundos < 0 {
		segundos = 0
	}
	requisicao.Header.Set("TTL", strconv.FormatInt(segundos, 10))
	requisicao.Header.Set("Content-Encoding", "aes128gcm")
	requisicao.Header.Set("Content-Type", "application/octet-stream")
	requisicao.Header.Set("Authorization", autorizacao)

	// Reconfere imediatamente antes de Do: montar o pedido também consome
	// tempo, e um prazo que venceu nesse intervalo ainda é pré-envio.
	if err := ctx.Err(); err != nil {
		return Resultado{Erro: ErrEnvioTemporario}
	}

	resposta, err := t.cliente.Do(requisicao)
	if err != nil {
		return Resultado{Erro: ErrEnvioTemporario, Indeterminado: envioIndeterminado(ctx, err, corpoDoPedido.lidos.Load())}
	}
	defer resposta.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resposta.Body, 4096))

	switch {
	case resposta.StatusCode >= 200 && resposta.StatusCode < 300:
		return Resultado{Status: resposta.StatusCode}
	case resposta.StatusCode == http.StatusNotFound || resposta.StatusCode == http.StatusGone:
		return Resultado{Status: resposta.StatusCode, Erro: ErrInscricaoExpirada}
	case resposta.StatusCode == http.StatusRequestTimeout ||
		resposta.StatusCode == http.StatusTooManyRequests ||
		resposta.StatusCode >= 500:
		return Resultado{Status: resposta.StatusCode, Erro: ErrEnvioTemporario}
	default:
		// 3xx (inclusive o Location de um redirecionamento não seguido) e os
		// demais 4xx recusam o destino ou o pedido; a inscrição fica ativa.
		return Resultado{Status: resposta.StatusCode, Erro: ErrDestinoInvalido}
	}
}

// corpoRastreado conta os bytes lidos pelo cliente HTTP. A leitura acontece
// na goroutine do transporte; o contador é atômico para a classificação depois
// de Do também ser segura em caso de erro concorrente.
type corpoRastreado struct {
	leitor *bytes.Reader
	lidos  atomic.Int64
}

func (c *corpoRastreado) Read(p []byte) (int, error) {
	n, err := c.leitor.Read(p)
	c.lidos.Add(int64(n))
	return n, err
}

func (c *corpoRastreado) Close() error { return nil }

// envioIndeterminado só considera a entrega conhecida quando o transporte não
// consumiu nenhum byte do corpo e a falha não é de prazo/cancelamento. Uma
// conexão recusada antes da primeira leitura é comprovadamente anterior à
// escrita, e o chamador pode tentar de novo. Depois da escrita, EOF, reset ou a
// perda da resposta não provam que o provedor recusou a entrega: o resultado
// fica indeterminado e não há nova tentativa automática. Prazo estourado ou
// contexto cancelado continuam indeterminados mesmo sem leitura registrada,
// porque o transporte pode ter começado a enviar antes de o corpo ser lido.
func envioIndeterminado(ctx context.Context, err error, bytesLidos int64) bool {
	if bytesLidos > 0 {
		return true
	}
	if ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return true
	}
	var erroDeRede net.Error
	return errors.As(err, &erroDeRede) && erroDeRede.Timeout()
}

// autorizacaoVAPID monta o header `vapid t=<JWT>, k=<chave pública>`.
func (t *TransporteVAPID) autorizacaoVAPID(endpoint string) (string, error) {
	alvo, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	chave, _, err := chavePrivadaECDSA(t.configuracao.ChavePrivada)
	if err != nil {
		return "", err
	}

	cabecalho := base64.RawURLEncoding.EncodeToString([]byte(`{"typ":"JWT","alg":"ES256"}`))
	reivindicacoes := struct {
		Aud string `json:"aud"`
		Exp int64  `json:"exp"`
		Sub string `json:"sub"`
	}{
		Aud: alvo.Scheme + "://" + alvo.Host,
		Exp: t.agora().Add(validadeDoJWT).Unix(),
		Sub: t.configuracao.Contato,
	}
	carga, err := json.Marshal(reivindicacoes)
	if err != nil {
		return "", err
	}
	entrada := cabecalho + "." + base64.RawURLEncoding.EncodeToString(carga)

	resumo := sha256.Sum256([]byte(entrada))
	r, s, err := ecdsa.Sign(rand.Reader, chave, resumo[:])
	if err != nil {
		return "", err
	}
	assinatura := make([]byte, 64)
	r.FillBytes(assinatura[:32])
	s.FillBytes(assinatura[32:])
	return "vapid t=" + entrada + "." + base64.RawURLEncoding.EncodeToString(assinatura) +
		", k=" + t.configuracao.ChavePublica, nil
}

// chavePrivadaECDSA converte o escalar de 32 bytes em uma chave ecdsa válida.
// O ecdh valida o intervalo antes de a chave ser usada para assinar.
func chavePrivadaECDSA(valor string) (*ecdsa.PrivateKey, []byte, error) {
	bytesChave, err := decodificarBase64URL(valor)
	if err != nil {
		return nil, nil, err
	}
	if len(bytesChave) != 32 {
		return nil, nil, errors.New("chave privada fora do tamanho P-256")
	}
	if _, err := ecdh.P256().NewPrivateKey(bytesChave); err != nil {
		return nil, nil, errors.New("chave privada fora da curva P-256")
	}
	curva := elliptic.P256()
	x, y := curva.ScalarBaseMult(bytesChave)
	return &ecdsa.PrivateKey{
		PublicKey: ecdsa.PublicKey{Curve: curva, X: x, Y: y},
		D:         new(big.Int).SetBytes(bytesChave),
	}, bytesChave, nil
}

// cifrarCarga aplica RFC 8291 (aes128gcm) sobre o JSON da mensagem. O corpo é
// salt || rs || idlen || chave pública efêmera || ciphertext.
func cifrarCarga(destino Destino, mensagem Mensagem) ([]byte, error) {
	bytesDoDestino, err := decodificarBase64URL(destino.P256DH)
	if err != nil {
		return nil, err
	}
	publicaDoDestino, err := ecdh.P256().NewPublicKey(bytesDoDestino)
	if err != nil {
		return nil, err
	}
	segredoDoDestino, err := decodificarBase64URL(destino.Auth)
	if err != nil {
		return nil, err
	}

	efemera, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	segredoCompartilhado, err := efemera.ECDH(publicaDoDestino)
	if err != nil {
		return nil, err
	}
	publicaEfemera := efemera.PublicKey().Bytes()

	prk := hkdf.Extract(sha256.New, segredoCompartilhado, segredoDoDestino)
	informacao := make([]byte, 0, len("WebPush: info")+1+len(bytesDoDestino)+len(publicaEfemera))
	informacao = append(informacao, []byte("WebPush: info")...)
	informacao = append(informacao, 0x00)
	informacao = append(informacao, bytesDoDestino...)
	informacao = append(informacao, publicaEfemera...)
	ikm := make([]byte, 32)
	if _, err := io.ReadFull(hkdf.Expand(sha256.New, prk, informacao), ikm); err != nil {
		return nil, err
	}

	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	cek := derivarChave(salt, ikm, "Content-Encoding: aes128gcm", 16)
	nonce := derivarChave(salt, ikm, "Content-Encoding: nonce", 12)

	bloco, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(bloco)
	if err != nil {
		return nil, err
	}
	carga, err := json.Marshal(mensagem)
	if err != nil {
		return nil, err
	}
	texto := append(carga, 0x02)
	cifrado := gcm.Seal(nil, nonce, texto, nil)

	corpo := make([]byte, 0, 16+4+1+len(publicaEfemera)+len(cifrado))
	corpo = append(corpo, salt...)
	corpo = append(corpo, 0x00, 0x00, 0x10, 0x00) // record size 4096
	corpo = append(corpo, byte(len(publicaEfemera)))
	corpo = append(corpo, publicaEfemera...)
	corpo = append(corpo, cifrado...)
	return corpo, nil
}

// derivarChave faz HKDF-Extract com o salt da carga e HKDF-Expand com o info
// terminado em zero, como exigem RFC 8188/8291.
func derivarChave(salt, ikm []byte, info string, tamanho int) []byte {
	prk := hkdf.Extract(sha256.New, ikm, salt)
	completo := append([]byte(info), 0x00)
	saida := make([]byte, tamanho)
	if _, err := io.ReadFull(hkdf.Expand(sha256.New, prk, completo), saida); err != nil {
		// hkdf.Expand só falha se o leitor for interrompido; com um buffer de
		// tamanho finito isso não acontece.
		panic(fmt.Sprintf("derivar chave de push: %v", err))
	}
	return saida
}
