package financeiro

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"iter"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// Variáveis do contrato S3 do bootstrap (D5 da fundação e D3 do
// financeiro-pix): o endpoint é uma URL completa com esquema e o bucket
// é o privado dos comprovantes. Não há S3_SECURE neste contrato: o TLS
// deriva do esquema da URL (https liga, http desliga).
const (
	VariavelEndpointS3     = "S3_ENDPOINT"
	VariavelBucketS3       = "S3_BUCKET"
	VariavelChaveAcessoS3  = "S3_ACCESS_KEY"
	VariavelChaveSecretaS3 = "S3_SECRET_KEY"

	// BucketDosComprovantes é o único bucket do contrato .env.example.
	BucketDosComprovantes = "comprovantes"
)

// ErrArmazenamentoIndisponivel indica storage não configurado ou indisponível
// para gravar/remover o objeto. O chamador responde 500 internal.
var ErrArmazenamentoIndisponivel = errors.New("armazenamento de comprovantes indisponível")

// ErrObjetoNaoEncontrado indica objeto ausente do bucket na conferência de
// disponibilidade que antecede a assinatura de leitura. O chamador responde
// 404 not_found, como envio ou cobrança inexistente.
var ErrObjetoNaoEncontrado = errors.New("objeto do comprovante ausente do storage")

// validadeDaLeituraAssinada é a vida da URL temporária de leitura (D3/D5):
// 5 minutos contados da emissão, o bastante para abrir o arquivo uma vez.
const validadeDaLeituraAssinada = 5 * time.Minute

// ConfiguracaoS3 reúne o contrato S3 lido no bootstrap. Endpoint é a URL
// completa (http/https) do serviço; as chaves nunca aparecem em String,
// GoString ou log.
type ConfiguracaoS3 struct {
	Endpoint     string
	Bucket       string
	ChaveAcesso  string
	ChaveSecreta string
}

// Habilitada informa se os quatro valores do contrato estão presentes. A
// configuração zero (nenhum S3_* definido) é o estado degradado válido do
// bootstrap: o roteador monta igual e só o envio responde 500.
func (c ConfiguracaoS3) Habilitada() bool {
	return c.Endpoint != "" && c.Bucket != "" && c.ChaveAcesso != "" && c.ChaveSecreta != ""
}

// Validar confere o contrato com um valor presente: endpoint como URL
// completa http/https com host (sem usuário, caminho, consulta ou
// fragmento), bucket comprovantes e credenciais presentes. As mensagens
// são genéricas e nunca repetem chave nem segredo recebido.
func (c ConfiguracaoS3) Validar() error {
	if !c.Habilitada() {
		return errors.New("configuração S3 incompleta")
	}
	if _, err := c.URL(); err != nil {
		return errors.New("configuração S3 inválida: endpoint")
	}
	if c.Bucket != BucketDosComprovantes {
		return errors.New("configuração S3 inválida: bucket")
	}
	return nil
}

// URL interpreta o endpoint como URL completa e devolve a forma derivada
// usada pelo cliente: host (sem esquema) e TLS pelo esquema. Um endpoint
// sem esquema, outro esquema que não http/https, sem host ou com
// caminho/consulta/fragmento/usuário é inválido no contrato.
func (c ConfiguracaoS3) URL() (*url.URL, error) {
	endpoint := strings.TrimSpace(c.Endpoint)
	u, err := url.Parse(endpoint)
	if err != nil {
		return nil, err
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, errors.New("endpoint exige esquema http ou https")
	}
	if u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("endpoint exige host, sem usuário, consulta ou fragmento")
	}
	if u.Path != "" && u.Path != "/" {
		return nil, errors.New("endpoint não aceita caminho")
	}
	return u, nil
}

// String devolve só a disponibilidade, sem credenciais.
func (c ConfiguracaoS3) String() string {
	estado := "indisponível"
	if c.Habilitada() {
		estado = "disponível"
	}
	return "financeiro.ConfiguracaoS3{" + estado + ", bucket:" + c.Bucket + "}"
}

// GoString mantém %#v livre das credenciais.
func (c ConfiguracaoS3) GoString() string { return c.String() }

// LogValue expõe endpoint e bucket, nunca acesso nem segredo.
func (c ConfiguracaoS3) LogValue() slog.Value {
	return slog.GroupValue(
		slog.Bool("habilitado", c.Habilitada()),
		slog.String("bucket", c.Bucket),
	)
}

// ConfiguracaoS3DoAmbiente lê o contrato S3_* do bootstrap. Sem nenhuma
// variável devolve a configuração zero e o canal desligado; com o conjunto
// parcial ou malformado devolve erro sem repetir valores, como o trio
// VAPID do push em config.Load. A leitura acontece na montagem, nunca por
// requisição no handler.
func ConfiguracaoS3DoAmbiente(getenv func(string) string) (ConfiguracaoS3, error) {
	if getenv == nil {
		getenv = func(string) string { return "" }
	}
	cfg := ConfiguracaoS3{
		Endpoint:     strings.TrimSpace(getenv(VariavelEndpointS3)),
		Bucket:       strings.TrimSpace(getenv(VariavelBucketS3)),
		ChaveAcesso:  strings.TrimSpace(getenv(VariavelChaveAcessoS3)),
		ChaveSecreta: getenv(VariavelChaveSecretaS3),
	}
	if cfg.Endpoint == "" && cfg.Bucket == "" && cfg.ChaveAcesso == "" && cfg.ChaveSecreta == "" {
		return ConfiguracaoS3{}, nil
	}
	if !cfg.Habilitada() {
		return ConfiguracaoS3{}, errors.New("configuração S3 incompleta")
	}
	if err := cfg.Validar(); err != nil {
		return ConfiguracaoS3{}, err
	}
	return cfg, nil
}

// Armazenamento grava e remove objetos no bucket privado via minio-go.
// Um Armazenamento nil (ou com cliente nil) é o storage desligado do
// bootstrap: toda operação responde ErrArmazenamentoIndisponivel sem
// tocar a rede.
type Armazenamento struct {
	cliente *minio.Client
	bucket  string
}

// NovoArmazenamento monta o cliente S3 a partir da configuração já
// validada no bootstrap. O endpoint chega como URL completa e o cliente
// recebe só o host, com o TLS derivado do esquema; a região us-east-1 é a
// do SeaweedFS local e a assinatura calculada na montagem. Configuração
// desligada devolve (nil, nil): o envio responderá 500 sem derrubar as
// demais rotas.
func NovoArmazenamento(cfg ConfiguracaoS3) (*Armazenamento, error) {
	if !cfg.Habilitada() {
		return nil, nil
	}
	if err := cfg.Validar(); err != nil {
		return nil, err
	}
	u, err := cfg.URL()
	if err != nil {
		return nil, err
	}
	seguro := u.Scheme == "https"
	cliente, err := minio.New(u.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.ChaveAcesso, cfg.ChaveSecreta, ""),
		Secure: seguro,
		Region: "us-east-1",
	})
	if err != nil {
		return nil, fmt.Errorf("montar o cliente S3 dos comprovantes: %w", err)
	}
	return &Armazenamento{cliente: cliente, bucket: cfg.Bucket}, nil
}

// NovoArmazenamentoDoAmbiente lê o contrato S3_* do ambiente e monta o
// cliente na montagem do roteador, como o serviço de push. Ambiente sem
// S3_* (ou parcial/malformado) devolve (nil, erro): quem monta degrada o
// storage sem derrubar as demais rotas.
func NovoArmazenamentoDoAmbiente(getenv func(string) string) (*Armazenamento, error) {
	cfg, err := ConfiguracaoS3DoAmbiente(getenv)
	if err != nil {
		return nil, err
	}
	return NovoArmazenamento(cfg)
}

// Gravar publica o objeto sob a chave gerada pelo servidor, com os bytes
// exatos já validados e o tipo real derivado do conteúdo. O PUT é de
// tamanho conhecido (bytes inteiros em memória, no máximo o limite do
// arquivo), por isso DisableContentSha256: sem ele o cliente assina o
// corpo em streaming sobre HTTP e o objeto viaja com a moldura
// aws-chunked dos chunks em volta dos bytes, em vez dos bytes exatos.
// Com o corpo cru, a assinatura é UNSIGNED-PAYLOAD — a mesma que o
// cliente já usaria sobre HTTPS, onde o TLS protege a integridade.
func (a *Armazenamento) Gravar(ctx context.Context, chave string, conteudo []byte, tipo string) error {
	if a == nil || a.cliente == nil {
		return ErrArmazenamentoIndisponivel
	}
	_, err := a.cliente.PutObject(ctx, a.bucket, chave, bytes.NewReader(conteudo),
		int64(len(conteudo)), minio.PutObjectOptions{ContentType: tipo, DisableContentSha256: true})
	if err != nil {
		return fmt.Errorf("gravar o comprovante no bucket: %w", err)
	}
	return nil
}

// ConfirmarObjeto confere, por um HEAD, que o objeto da chave existe no
// bucket neste instante. É a disponibilidade observada antes de assinar a
// leitura, e só depois de autorizada: objeto ausente é
// ErrObjetoNaoEncontrado (o chamador responde 404); storage desligado ou
// qualquer outra falha de consulta é ErrArmazenamentoIndisponivel (500),
// nunca uma ausência disfarçada.
func (a *Armazenamento) ConfirmarObjeto(ctx context.Context, chave string) error {
	if a == nil || a.cliente == nil {
		return ErrArmazenamentoIndisponivel
	}
	_, err := a.cliente.StatObject(ctx, a.bucket, chave, minio.StatObjectOptions{})
	if err != nil {
		var resposta minio.ErrorResponse
		if errors.As(err, &resposta) &&
			(resposta.Code == minio.NoSuchKey ||
				(resposta.Code == "" && resposta.StatusCode == http.StatusNotFound)) {
			return ErrObjetoNaoEncontrado
		}
		return fmt.Errorf("%w: confirmar o objeto do comprovante: %w", ErrArmazenamentoIndisponivel, err)
	}
	return nil
}

// AssinarLeitura devolve a URL temporária de leitura do objeto, assinada em
// SigV4 por consulta com validadeDaLeituraAssinada, e o instante dessa
// expiração. O response-cache-control=no-store viaja como parâmetro da
// resposta S3 assinado na própria URL: a leitura direta do arquivo nunca
// fica em cache compartilhado, como a resposta da API que a emitiu. A URL
// é o único lugar onde a credencial de acesso aparece (X-Amz-Credential);
// segredo algum acompanha a resposta.
func (a *Armazenamento) AssinarLeitura(ctx context.Context, chave string) (string, time.Time, error) {
	if a == nil || a.cliente == nil {
		return "", time.Time{}, ErrArmazenamentoIndisponivel
	}
	parametros := url.Values{}
	parametros.Set("response-cache-control", "no-store")
	emitidaEm := time.Now().UTC()
	assinada, err := a.cliente.PresignedGetObject(ctx, a.bucket, chave, validadeDaLeituraAssinada, parametros)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("%w: assinar a leitura do comprovante: %w", ErrArmazenamentoIndisponivel, err)
	}
	return assinada.String(), emitidaEm.Add(validadeDaLeituraAssinada), nil
}

// ListarObjetos itera paginadamente só os objetos que existem no bucket
// sob o prefixo dado (Recursive: as chaves dos comprovantes têm
// "cobrancas/<cobrança>/<envio>" e um prefixo delimitado devolveria só os
// diretórios). A paginação é embutida no cliente — páginas de até 1000
// chaves via continuation token — e o iterador é sob demanda: interromper
// a iteração (break/return) ou cancelar o contexto encerra a sequência sem
// pedir a página seguinte, sem goroutine de canal para drenar. É o lado
// "o que existe" da guarda: chave já removida em passagem anterior não é
// devolvida e, por isso, não custa pedido algum — ao contrário do HEAD por
// chave do histórico. Storage desligado devolve um único item com
// ErrArmazenamentoIndisponível; falha de consulta chega no Err do item, e
// quem chama decide tratar o erro bruto como marca sanitizada, nunca como
// texto a registrar (ele pode repetir chave ou recurso).
func (a *Armazenamento) ListarObjetos(ctx context.Context, prefixo string) iter.Seq[minio.ObjectInfo] {
	if a == nil || a.cliente == nil {
		return func(yield func(minio.ObjectInfo) bool) {
			yield(minio.ObjectInfo{Err: ErrArmazenamentoIndisponivel})
		}
	}
	return a.cliente.ListObjectsIter(ctx, a.bucket, minio.ListObjectsOptions{
		Prefix:    prefixo,
		Recursive: true,
	})
}

// Remover apaga o objeto da chave. É a limpeza síncrona do objeto sem
// vínculo depois de uma falha definitiva do banco e a remoção da guarda
// operacional do envio já revisado e expirado (ProcessarGuardaDeComprovantes);
// fora esses dois usos, nunca deve ser chamada sobre um objeto cuja
// vinculação possa ter sido confirmada. O DELETE do S3 é idempotente:
// ele responde sucesso também sobre um objeto que outra passagem já
// removeu, então este método sozinho não distingue quem removeu — a
// contagem exata da guarda se apoia na exclusão mútua entre passagens
// (lock transacional no PostgreSQL), nunca na idempotência do DELETE.
func (a *Armazenamento) Remover(ctx context.Context, chave string) error {
	if a == nil || a.cliente == nil {
		return ErrArmazenamentoIndisponivel
	}
	if err := a.cliente.RemoveObject(ctx, a.bucket, chave, minio.RemoveObjectOptions{}); err != nil {
		return fmt.Errorf("remover o comprovante sem vínculo: %w", err)
	}
	return nil
}
