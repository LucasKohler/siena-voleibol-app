// Semeador E2E da tarefa 1.2: utilitario de preparacao da execucao, fora
// das rotas publicas da API. Vive em web/e2e/fixtures porque os alvos da
// tarefa sao as fixtures e o runner; o runner o executa como arquivo
// avulso a partir do modulo api/ (`go run <este arquivo> ...` com o
// diretorio de trabalho em api/), reaproveitando as dependencias ja
// fixadas no go.mod do modulo (Argon2id e o cliente S3) sem criar modulo
// novo nem endpoint de seed no produto.
//
// Subcomandos:
//
//	hashes <contas-sementes.json>
//	  Le o mapa chave -> senha sintetica e imprime na STDOUT um mapa JSON
//	  chave -> hash PHC Argon2id no mesmo perfil do login
//	  (m=19456,t=2,p=1, salt 16 bytes, resumo 32 bytes, espelho de
//	  api/internal/autenticacao/senha.go). O runner substitui os
//	  marcadores __HASH_<chave>__ do seed.sql por esses hashes; o arquivo
//	  intermediario fica no diretorio temporario da execucao e e apagado
//	  no finally. Senhas nunca sao impressas.
//
//	objetos <manifesto-objetos.json>
//	  Sobe os objetos do manifesto ao bucket privado da execucao e confere
//	  cada um antes da suite: PUT com os bytes exatos do arquivo (PDF cru
//	  ou base64 decodificado), HEAD com o tamanho esperado e um GET
//	  anonimo que NAO pode devolver 200 (o bucket e privado). Endpoint,
//	  bucket e credenciais vem apenas do ambiente SIENA_E2E_S3_* montado
//	  pelo runner; nenhum segredo e impresso.
//
// Arquivos invalidos, faltantes ou um GET anonimo com 200 encerram o
// processo com codigo 1 e mensagem sem credenciais nem senhas.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"golang.org/x/crypto/argon2"
)

// Perfil Argon2id do app (OWASP segundo recomendado), identico ao de
// api/internal/autenticacao/senha.go: o login so aceita este perfil.
const (
	memoriaArgon2id     uint32 = 19456
	iteracoesArgon2id   uint32 = 2
	paralelismoArgon2id uint8  = 1
	tamanhoSalt                  = 16
	tamanhoResumo                = 32
)

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "uso: semeador [hashes|objetos] <manifesto.json>")
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "hashes":
		err = hashes(os.Args[2])
	case "objetos":
		err = objetos(os.Args[2])
	default:
		fmt.Fprintln(os.Stderr, "uso: semeador [hashes|objetos] <manifesto.json>")
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// hashes gera o PHC de cada senha do manifesto. A ordem de saida e a das
// chaves ordenadas, para o log da execucao ser estavel entre rodadas.
func hashes(caminho string) error {
	conteudo, err := os.ReadFile(caminho)
	if err != nil {
		return fmt.Errorf("ler o manifesto de contas: %w", err)
	}
	var senhas map[string]string
	if err := json.Unmarshal(conteudo, &senhas); err != nil {
		return fmt.Errorf("interpretar o manifesto de contas: %w", err)
	}
	if len(senhas) == 0 {
		return fmt.Errorf("manifesto de contas vazio: %s", caminho)
	}
	chaves := make([]string, 0, len(senhas))
	for chave := range senhas {
		chaves = append(chaves, chave)
	}
	sort.Strings(chaves)

	saida := make(map[string]string, len(senhas))
	for _, chave := range chaves {
		senha := senhas[chave]
		if senha == "" {
			return fmt.Errorf("senha vazia para a chave %q", chave)
		}
		salt := make([]byte, tamanhoSalt)
		if _, err := rand.Read(salt); err != nil {
			return fmt.Errorf("gerar o salt da chave %q: %w", chave, err)
		}
		resumo := argon2.IDKey([]byte(senha), salt, iteracoesArgon2id, memoriaArgon2id, paralelismoArgon2id, tamanhoResumo)
		saida[chave] = fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
			argon2.Version, memoriaArgon2id, iteracoesArgon2id, paralelismoArgon2id,
			base64.RawStdEncoding.EncodeToString(salt),
			base64.RawStdEncoding.EncodeToString(resumo))
	}
	serializado, err := json.Marshal(saida)
	if err != nil {
		return fmt.Errorf("serializar os hashes: %w", err)
	}
	fmt.Println(string(serializado))
	return nil
}

type objetoDoManifesto struct {
	Chave        string `json:"chave"`
	Arquivo      string `json:"arquivo"`
	Tipo         string `json:"tipo"`
	Codificacao  string `json:"codificacao"`
}

type manifestoDeObjetos struct {
	Objetos []objetoDoManifesto `json:"objetos"`
}

// objetos sobe e confere os objetos do manifesto no bucket privado.
func objetos(caminho string) error {
	endpoint := strings.TrimSpace(os.Getenv("SIENA_E2E_S3_ENDPOINT"))
	bucket := strings.TrimSpace(os.Getenv("SIENA_E2E_S3_BUCKET"))
	acesso := strings.TrimSpace(os.Getenv("SIENA_E2E_S3_ACCESS_KEY"))
	segredo := os.Getenv("SIENA_E2E_S3_SECRET_KEY")
	if endpoint == "" || bucket == "" || acesso == "" || segredo == "" {
		return fmt.Errorf("configuracao S3 da execucao incompleta (SIENA_E2E_S3_*)")
	}
	seguro := strings.HasPrefix(strings.ToLower(endpoint), "https://")
	host := strings.TrimPrefix(strings.TrimPrefix(endpoint, "https://"), "http://")
	host = strings.TrimSuffix(host, "/")

	conteudo, err := os.ReadFile(caminho)
	if err != nil {
		return fmt.Errorf("ler o manifesto de objetos: %w", err)
	}
	var manifesto manifestoDeObjetos
	if err := json.Unmarshal(conteudo, &manifesto); err != nil {
		return fmt.Errorf("interpretar o manifesto de objetos: %w", err)
	}
	if len(manifesto.Objetos) == 0 {
		return fmt.Errorf("manifesto de objetos vazio: %s", caminho)
	}

	cliente, err := minio.New(host, &minio.Options{
		Creds:  credentials.NewStaticV4(acesso, segredo, ""),
		Secure: seguro,
		Region: "us-east-1",
	})
	if err != nil {
		return fmt.Errorf("montar o cliente S3 da execucao: %w", err)
	}

	ctx, cancelar := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancelar()
	base := filepath.Dir(caminho)
	anonimo := &http.Client{Timeout: 15 * time.Second}

	for _, objeto := range manifesto.Objetos {
		bytesDoObjeto, err := lerBytesDoObjeto(base, objeto)
		if err != nil {
			return err
		}
		if _, err := cliente.PutObject(ctx, bucket, objeto.Chave,
			bytes.NewReader(bytesDoObjeto), int64(len(bytesDoObjeto)),
			minio.PutObjectOptions{ContentType: objeto.Tipo, DisableContentSha256: true}); err != nil {
			return fmt.Errorf("gravar o objeto %s no bucket: %w", objeto.Chave, err)
		}
		info, err := cliente.StatObject(ctx, bucket, objeto.Chave, minio.StatObjectOptions{})
		if err != nil {
			return fmt.Errorf("conferir o objeto %s no bucket: %w", objeto.Chave, err)
		}
		if info.Size != int64(len(bytesDoObjeto)) {
			return fmt.Errorf("objeto %s com %d bytes no bucket, esperados %d", objeto.Chave, info.Size, len(bytesDoObjeto))
		}
		statusAnonimo, err := statusDoGetAnonimo(anonimo, endpoint, bucket, objeto.Chave)
		if err != nil {
			return fmt.Errorf("conferir a privacidade do objeto %s: %w", objeto.Chave, err)
		}
		if statusAnonimo == http.StatusOK {
			return fmt.Errorf("objeto %s legivel sem autenticacao (bucket nao e privado)", objeto.Chave)
		}
		fmt.Printf("objeto ok: %s bytes=%d anonimo=%d\n", objeto.Chave, len(bytesDoObjeto), statusAnonimo)
	}
	return nil
}

func lerBytesDoObjeto(base string, objeto objetoDoManifesto) ([]byte, error) {
	// O arquivo do manifesto e relativo a pasta dele (fixtures/), com a
	// subpasta de arquivos sinteticos resolvida primeiro.
	candidatos := []string{
		filepath.Join(base, "arquivos", objeto.Arquivo),
		filepath.Join(base, objeto.Arquivo),
	}
	var conteudo []byte
	var err error
	for _, candidato := range candidatos {
		conteudo, err = os.ReadFile(candidato)
		if err == nil {
			break
		}
	}
	if err != nil {
		return nil, fmt.Errorf("ler o arquivo %s do objeto %s: %w", objeto.Arquivo, objeto.Chave, err)
	}
	switch objeto.Codificacao {
	case "", "bytes":
		return conteudo, nil
	case "base64":
		decodificado, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(conteudo)))
		if err != nil {
			return nil, fmt.Errorf("decodificar o arquivo %s do objeto %s: %w", objeto.Arquivo, objeto.Chave, err)
		}
		return decodificado, nil
	default:
		return nil, fmt.Errorf("codificacao desconhecida %q para o objeto %s", objeto.Codificacao, objeto.Chave)
	}
}

// statusDoGetAnonimo pede o objeto sem nenhuma credencial; o corpo nunca
// entra no diagnostico e um 200 aqui reprova a privacidade do bucket.
func statusDoGetAnonimo(cliente *http.Client, endpoint, bucket, chave string) (int, error) {
	url := strings.TrimSuffix(endpoint, "/") + "/" + bucket + "/" + chave
	resposta, err := cliente.Get(url)
	if err != nil {
		return 0, err
	}
	defer func() { _ = resposta.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resposta.Body, 1<<20))
	return resposta.StatusCode, nil
}
