package backup

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

func TestBucketS3(t *testing.T) {
	objetos := map[string]string{}
	negar := false
	s3 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nome := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/siena-backup"), "/")
		switch {
		case negar:
			w.WriteHeader(http.StatusForbidden)
		case r.Method == http.MethodGet:
			w.Header().Set("Content-Type", "application/xml")
			fmt.Fprint(w, `<ListBucketResult><IsTruncated>false</IsTruncated>`)
			for chave := range objetos {
				fmt.Fprintf(w, `<Contents><Key>%s</Key><Size>5</Size><LastModified>2027-01-01T00:00:00Z</LastModified></Contents>`, chave)
			}
			fmt.Fprint(w, `</ListBucketResult>`)
		case r.Method == http.MethodHead:
			if _, tem := objetos[nome]; !tem {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Last-Modified", "Fri, 01 Jan 2027 00:00:00 GMT")
			w.Header().Set("ETag", `"x"`)
		case r.Method == http.MethodPut:
			corpo, _ := io.ReadAll(r.Body)
			objetos[nome] = string(corpo)
			w.Header().Set("ETag", `"x"`)
		case r.Method == http.MethodDelete:
			delete(objetos, nome)
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer s3.Close()

	servico, err := NovoServico(financeiro.ConfiguracaoS3{
		Endpoint: s3.URL, Bucket: financeiro.BucketDosComprovantes, ChaveAcesso: "acesso-sintetico", ChaveSecreta: "sintetica",
	}, "siena-backup", "")
	if err != nil {
		t.Fatal(err)
	}
	b := servico.destino
	const nome = "siena-2027-03-31.dump"

	if tem, err := b.Existe(t.Context(), nome); err != nil || tem {
		t.Fatalf("ausente = %v, %v", tem, err)
	}
	arquivo := filepath.Join(t.TempDir(), "copia")
	if err := os.WriteFile(arquivo, []byte("banco"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := b.Gravar(t.Context(), nome, arquivo); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(objetos[nome], "banco") {
		t.Fatalf("objeto gravado = %q", objetos[nome])
	}
	if tem, err := b.Existe(t.Context(), nome); err != nil || !tem {
		t.Fatalf("presente = %v, %v", tem, err)
	}
	if nomes, err := b.Listar(t.Context()); err != nil || len(nomes) != 1 || nomes[0] != nome {
		t.Fatalf("lista = %v, %v", nomes, err)
	}
	if err := b.Remover(t.Context(), nome); err != nil || len(objetos) != 0 {
		t.Fatalf("remover = %v, sobraram %v", err, objetos)
	}

	negar = true
	if _, err := b.Existe(t.Context(), nome); err == nil {
		t.Fatal("acesso negado não pode parecer cópia ausente")
	}
}
