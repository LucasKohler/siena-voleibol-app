// Package backup guarda uma cópia diária do banco em um bucket S3 privado. O
// plano grátis do banco só volta algumas horas no tempo; a cópia cobre o resto.
package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

const (
	// VariavelBucket liga o backup. É um bucket separado do dos comprovantes,
	// com as mesmas credenciais S3_*; vazia, nenhuma cópia é feita.
	VariavelBucket = "S3_BACKUP_BUCKET"

	prefixo    = "siena-"
	sufixo     = ".dump"
	formatoDia = "2006-01-02"

	diasGuardados = 30
)

// destino é o bucket das cópias.
type destino interface {
	Existe(ctx context.Context, nome string) (bool, error)
	Gravar(ctx context.Context, nome, arquivo string) error
	Listar(ctx context.Context) ([]string, error)
	Remover(ctx context.Context, nome string) error
}

// Servico faz no máximo uma cópia por dia civil. Um Servico nil é o backup
// desligado.
type Servico struct {
	destino destino
	copiar  func(ctx context.Context, arquivo string) error
}

// NovoServico monta o backup com as credenciais S3 já validadas. Sem bucket
// devolve nil; com bucket e sem S3 devolve erro, para a falta de cópia não
// passar despercebida.
func NovoServico(cfg financeiro.ConfiguracaoS3, bucket, databaseURL string) (*Servico, error) {
	bucket = strings.TrimSpace(bucket)
	if bucket == "" {
		return nil, nil
	}
	if bucket == cfg.Bucket {
		return nil, errors.New("backup: o bucket precisa ser diferente do bucket dos comprovantes")
	}
	if err := cfg.Validar(); err != nil {
		return nil, errors.New("backup: exige as variáveis S3_* completas")
	}
	endereco, err := cfg.URL()
	if err != nil {
		return nil, errors.New("backup: endpoint S3 inválido")
	}
	cliente, err := minio.New(endereco.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.ChaveAcesso, cfg.ChaveSecreta, ""),
		Secure: endereco.Scheme == "https",
		Region: "us-east-1",
	})
	if err != nil {
		return nil, errors.New("backup: montar o cliente S3")
	}
	return &Servico{
		destino: &bucketS3{cliente: cliente, bucket: bucket},
		copiar: func(ctx context.Context, arquivo string) error {
			return copiarBanco(ctx, databaseURL, arquivo)
		},
	}, nil
}

// Executar faz a cópia do dia de agora, se ainda não existir, e depois apaga as
// que passaram de 30 dias. Devolve true quando uma cópia nova foi gravada. As
// antigas só saem depois de uma cópia nova: com o backup falhando, nada some.
func (s *Servico) Executar(ctx context.Context, agora time.Time) (bool, error) {
	if s == nil {
		return false, nil
	}
	nome := prefixo + agora.Format(formatoDia) + sufixo
	existe, err := s.destino.Existe(ctx, nome)
	if err != nil {
		return false, fmt.Errorf("conferir a cópia do dia: %w", err)
	}
	if existe {
		return false, nil
	}

	pasta, err := os.MkdirTemp("", "siena-backup-")
	if err != nil {
		return false, fmt.Errorf("criar a pasta temporária do backup: %w", err)
	}
	defer os.RemoveAll(pasta)

	// O arquivo só sobe depois de completo: um pg_dump interrompido nunca vira
	// uma cópia que parece boa.
	arquivo := filepath.Join(pasta, nome)
	if err := s.copiar(ctx, arquivo); err != nil {
		return false, err
	}
	if err := s.destino.Gravar(ctx, nome, arquivo); err != nil {
		return false, fmt.Errorf("gravar a cópia do banco: %w", err)
	}
	if err := s.apagarAntigas(ctx, agora); err != nil {
		return true, fmt.Errorf("apagar cópias antigas: %w", err)
	}
	return true, nil
}

func (s *Servico) apagarAntigas(ctx context.Context, agora time.Time) error {
	nomes, err := s.destino.Listar(ctx)
	if err != nil {
		return err
	}
	limite := agora.AddDate(0, 0, -diasGuardados).Format(formatoDia)
	for _, nome := range nomes {
		dia := strings.TrimSuffix(strings.TrimPrefix(nome, prefixo), sufixo)
		if nome != prefixo+dia+sufixo {
			continue
		}
		if _, err := time.Parse(formatoDia, dia); err != nil {
			continue
		}
		// Datas em AAAA-MM-DD ordenam como texto.
		if dia < limite {
			if err := s.destino.Remover(ctx, nome); err != nil {
				return err
			}
		}
	}
	return nil
}

// copiarBanco roda o pg_dump no formato próprio, já comprimido. As sessões ficam
// sem dados: numa restauração todos entram de novo.
func copiarBanco(ctx context.Context, databaseURL, arquivo string) error {
	endereco, senha := separarSenha(databaseURL)
	comando := exec.CommandContext(ctx, "pg_dump",
		"--format=custom", "--no-owner", "--no-privileges",
		"--exclude-table-data=sessions",
		"--file="+arquivo, "--dbname="+endereco)
	comando.Env = os.Environ()
	if senha != "" {
		comando.Env = append(comando.Env, "PGPASSWORD="+senha)
	}
	// A saída de erro do pg_dump pode citar host e usuário: fica fora do log.
	if err := comando.Run(); err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("pg_dump interrompido: %w", ctx.Err())
		}
		var saida *exec.ExitError
		if errors.As(err, &saida) {
			return fmt.Errorf("pg_dump terminou com código %d", saida.ExitCode())
		}
		return errors.New("pg_dump não encontrado ou não executável")
	}
	return nil
}

// separarSenha tira a senha da URL para ela não aparecer na lista de processos.
func separarSenha(databaseURL string) (endereco, senha string) {
	u, err := url.Parse(databaseURL)
	if err != nil || u.User == nil {
		return databaseURL, ""
	}
	senha, tem := u.User.Password()
	if !tem {
		return databaseURL, ""
	}
	u.User = url.User(u.User.Username())
	return u.String(), senha
}

type bucketS3 struct {
	cliente *minio.Client
	bucket  string
}

func (b *bucketS3) Existe(ctx context.Context, nome string) (bool, error) {
	_, err := b.cliente.StatObject(ctx, b.bucket, nome, minio.StatObjectOptions{})
	if err == nil {
		return true, nil
	}
	resposta := minio.ToErrorResponse(err)
	if resposta.Code == minio.NoSuchKey || (resposta.Code == "" && resposta.StatusCode == http.StatusNotFound) {
		return false, nil
	}
	return false, sanitizar(err)
}

func (b *bucketS3) Gravar(ctx context.Context, nome, arquivo string) error {
	origem, err := os.Open(arquivo)
	if err != nil {
		return errors.New("abrir a cópia temporária")
	}
	defer origem.Close()
	info, err := origem.Stat()
	if err != nil {
		return errors.New("medir a cópia temporária")
	}
	_, err = b.cliente.PutObject(ctx, b.bucket, nome, io.Reader(origem), info.Size(),
		minio.PutObjectOptions{ContentType: "application/octet-stream"})
	return sanitizar(err)
}

func (b *bucketS3) Listar(ctx context.Context) ([]string, error) {
	var nomes []string
	for objeto := range b.cliente.ListObjectsIter(ctx, b.bucket, minio.ListObjectsOptions{Prefix: prefixo}) {
		if objeto.Err != nil {
			return nil, sanitizar(objeto.Err)
		}
		nomes = append(nomes, objeto.Key)
	}
	return nomes, nil
}

func (b *bucketS3) Remover(ctx context.Context, nome string) error {
	return sanitizar(b.cliente.RemoveObject(ctx, b.bucket, nome, minio.RemoveObjectOptions{}))
}

// sanitizar reduz o erro do S3 ao código e ao status: o texto original pode
// repetir endereço e recurso.
func sanitizar(err error) error {
	if err == nil {
		return nil
	}
	resposta := minio.ToErrorResponse(err)
	return fmt.Errorf("armazenamento respondeu %q (status %d)", resposta.Code, resposta.StatusCode)
}
