package financeiro_test

// Regressão do achado da revisão agy API R1 sobre a guarda de
// comprovantes (change financeiro-pix; desenhos D3/D5 e Risks:
// objetos sem vínculo deixados por uma gravação cuja transação morre
// depois do PUT precisam de limpeza repetível). Este arquivo só
// ADICIONA teste, reusando as fixtures congeladas do pacote
// (ambiente, contas e retratos de guarda_test.go/vencimento_test.go)
// e o método público já existente
// Servico.ProcessarGuardaDeComprovantes(ctx, agora).
//
// O storage aqui NÃO é o SeaweedFS compartilhado da porta 8333: é um
// falso S3 HTTP local, montado só para este teste, que fala o mínimo
// do protocolo para o cliente real (listagem paginada com
// LastModified, HEAD, PUT e DELETE) guardando em cada objeto o
// instante de modificação que o teste semeia. O relógio da passagem é
// o `agora` explícito do método — determinístico, nunca o da máquina.
//
// Contrato esperado da guarda depois do achado:
//
//   - Órfão elegível: objeto sob chave canônica de upload
//     (cobrancas/<uuid da cobrança>/<uuid do envio>.<pdf|jpg|png>),
//     com LastModified a mais de 90 dias do `agora` e SEM nenhuma
//     linha em charge_receipts com aquela object_key, é removido e
//     contado na passagem — é o resto de um PUT cuja transação de
//     vínculo não confirmou (Risks/D3), nunca um arquivo guardado.
//   - Preservados, com qualquer idade: órfão canônico recente
//     (LastModified dentro de 90 dias), chave de outro namespace ou
//     de formato não canônico, e objeto VINCULADO ainda em análise
//     (linha pendente em charge_receipts), mesmo velho.
//   - Repetível: a segunda passagem no mesmo instante não erra, não
//     conta de novo e não move mais nada; nenhuma linha de
//     charge_receipts nem a cobrança mudam em passagem nenhuma — o
//     único efeito é a remoção do objeto órfão.

import (
	"crypto/md5"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// objetoDoFalsoS3R1 é um objeto do falso: bytes mais o LastModified
// que a listagem devolve, semeado pelo teste.
type objetoDoFalsoS3R1 struct {
	conteudo     []byte
	modificadoEm time.Time
	tipo         string
}

// falsoS3DaGuardaR1 é um S3 HTTP mínimo para a guarda: bucket único
// comprovantes, listagem por prefixo com LastModified por objeto,
// HEAD/GET de objeto, PUT e DELETE. Vive só neste teste, num
// httptest.Server descartável — nenhum serviço compartilhado é
// tocado.
type falsoS3DaGuardaR1 struct {
	mu      sync.Mutex
	objetos map[string]objetoDoFalsoS3R1
}

func novoFalsoS3DaGuardaR1() *falsoS3DaGuardaR1 {
	return &falsoS3DaGuardaR1{objetos: make(map[string]objetoDoFalsoS3R1)}
}

// semearR1 grava um objeto já com o LastModified pedido, como um PUT
// antigo deixaria no bucket.
func (f *falsoS3DaGuardaR1) semearR1(chave string, conteudo []byte, modificadoEm time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.objetos[chave] = objetoDoFalsoS3R1{
		conteudo:     append([]byte{}, conteudo...),
		modificadoEm: modificadoEm.UTC(),
		tipo:         "application/pdf",
	}
}

// existeR1 informa se a chave continua no falso.
func (f *falsoS3DaGuardaR1) existeR1(chave string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, existe := f.objetos[chave]
	return existe
}

func escreverErroS3R1(w http.ResponseWriter, status int, codigo, mensagem string) {
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>%s</Code><Message>%s</Message></Error>`, codigo, mensagem)
}

func escaparXMLR1(valor string) string {
	replac := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")
	return replac.Replace(valor)
}

func (f *falsoS3DaGuardaR1) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	caminho := strings.TrimPrefix(r.URL.Path, "/")
	bucket, chave, _ := strings.Cut(caminho, "/")
	if bucket != "comprovantes" {
		escreverErroS3R1(w, http.StatusNotFound, "NoSuchBucket", "bucket inexistente no falso")
		return
	}
	consulta := r.URL.Query()
	switch {
	case r.Method == http.MethodGet && consulta.Has("location"):
		w.Header().Set("Content-Type", "application/xml")
		_, _ = io.WriteString(w, `<?xml version="1.0" encoding="UTF-8"?><LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">us-east-1</LocationConstraint>`)
	case r.Method == http.MethodGet && chave == "":
		f.listarObjetosR1(w, consulta.Get("prefix"))
	case r.Method == http.MethodGet:
		f.mu.Lock()
		objeto, existe := f.objetos[chave]
		f.mu.Unlock()
		if !existe {
			escreverErroS3R1(w, http.StatusNotFound, "NoSuchKey", "objeto inexistente no falso")
			return
		}
		w.Header().Set("Content-Type", objeto.tipo)
		w.Header().Set("Content-Length", strconv.Itoa(len(objeto.conteudo)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(objeto.conteudo)
	case r.Method == http.MethodHead:
		f.mu.Lock()
		objeto, existe := f.objetos[chave]
		f.mu.Unlock()
		if chave != "" && !existe {
			escreverErroS3R1(w, http.StatusNotFound, "NoSuchKey", "objeto inexistente no falso")
			return
		}
		w.Header().Set("Content-Type", objeto.tipo)
		w.Header().Set("Content-Length", strconv.Itoa(len(objeto.conteudo)))
		w.Header().Set("ETag", fmt.Sprintf(`"%x"`, md5.Sum(objeto.conteudo)))
		w.Header().Set("Last-Modified", objeto.modificadoEm.Format(http.TimeFormat))
		w.WriteHeader(http.StatusOK)
	case r.Method == http.MethodPut:
		conteudo, err := io.ReadAll(r.Body)
		if err != nil {
			escreverErroS3R1(w, http.StatusBadRequest, "BadRequest", "corpo ilegível no falso")
			return
		}
		f.mu.Lock()
		f.objetos[chave] = objetoDoFalsoS3R1{
			conteudo:     append([]byte{}, conteudo...),
			modificadoEm: time.Now().UTC(),
			tipo:         r.Header.Get("Content-Type"),
		}
		f.mu.Unlock()
		w.Header().Set("ETag", fmt.Sprintf(`"%x"`, md5.Sum(conteudo)))
		w.WriteHeader(http.StatusOK)
	case r.Method == http.MethodDelete:
		f.mu.Lock()
		delete(f.objetos, chave)
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	default:
		escreverErroS3R1(w, http.StatusNotImplemented, "NotImplemented", "operação fora do falso")
	}
}

// listarObjetosR1 devolve, numa página só (o falso nunca tem objetos
// bastantes para paginar), as chaves do prefixo com o LastModified
// semeado, no XML que o ListObjectsV2 do cliente espera.
func (f *falsoS3DaGuardaR1) listarObjetosR1(w http.ResponseWriter, prefixo string) {
	f.mu.Lock()
	chaves := make([]string, 0, len(f.objetos))
	for chave := range f.objetos {
		if strings.HasPrefix(chave, prefixo) {
			chaves = append(chaves, chave)
		}
	}
	sort.Strings(chaves)
	copia := make(map[string]objetoDoFalsoS3R1, len(chaves))
	for _, chave := range chaves {
		copia[chave] = f.objetos[chave]
	}
	f.mu.Unlock()

	w.Header().Set("Content-Type", "application/xml")
	var sb strings.Builder
	sb.WriteString(`<?xml version="1.0" encoding="UTF-8"?>`)
	sb.WriteString(`<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">`)
	sb.WriteString(`<Name>comprovantes</Name>`)
	sb.WriteString(`<Prefix>` + escaparXMLR1(prefixo) + `</Prefix>`)
	sb.WriteString(fmt.Sprintf(`<KeyCount>%d</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>`, len(chaves)))
	for _, chave := range chaves {
		objeto := copia[chave]
		sb.WriteString(`<Contents>`)
		sb.WriteString(`<Key>` + escaparXMLR1(chave) + `</Key>`)
		sb.WriteString(`<LastModified>` + objeto.modificadoEm.Format("2006-01-02T15:04:05.000Z") + `</LastModified>`)
		sb.WriteString(fmt.Sprintf(`<ETag>"%x"</ETag>`, md5.Sum(objeto.conteudo)))
		sb.WriteString(fmt.Sprintf(`<Size>%d</Size>`, len(objeto.conteudo)))
		sb.WriteString(`<StorageClass>STANDARD</StorageClass>`)
		sb.WriteString(`</Contents>`)
	}
	sb.WriteString(`</ListBucketResult>`)
	_, _ = io.WriteString(w, sb.String())
}

// exigirObjetoR1 confere a presença esperada de uma chave no falso.
func exigirObjetoR1(t *testing.T, falso *falsoS3DaGuardaR1, chave string, querPresente bool, rotulo string) {
	t.Helper()

	if existe := falso.existeR1(chave); existe != querPresente {
		t.Errorf("objeto %s %q: presente no falso = %v, quer presente = %v", rotulo, chave, existe, querPresente)
	}
}

// TestGuardaR1RemoveOrfaoCanonicoAntigoEPreservaRestanteNoFalsoS3 cobre
// o achado R1 da guarda (D3/D5/Risks): um objeto órfão — chave
// canônica de upload, LastModified há mais de 90 dias, nenhuma linha
// em charge_receipts — sai na passagem, contada uma vez; o órfão
// recente, o de outro namespace, o de formato não canônico e o
// arquivo vinculado ainda em análise ficam, e repetir a passagem não
// conta nem remove mais nada. Banco e retratos são os dos helpers
// congelados de guarda_test.go; o bucket é o falso local acima.
func TestGuardaR1RemoveOrfaoCanonicoAntigoEPreservaRestanteNoFalsoS3(t *testing.T) {
	falso := novoFalsoS3DaGuardaR1()
	servidorS3 := httptest.NewServer(falso)
	t.Cleanup(servidorS3.Close)

	a := novoAmbienteDoUploadReal(t)
	armazenamento, err := financeiro.NovoArmazenamento(financeiro.ConfiguracaoS3{
		Endpoint:     servidorS3.URL,
		Bucket:       financeiro.BucketDosComprovantes,
		ChaveAcesso:  "guarda-falso-r1",
		ChaveSecreta: "guarda-falso-r1-segredo",
	})
	if err != nil || armazenamento == nil {
		t.Fatalf("montar o armazenamento sobre o falso S3: armazenamento=%v erro=%v", armazenamento, err)
	}
	servico := financeiro.NovoServicoComArmazenamento(a.pool, nil, armazenamento)

	atleta := a.criarAtletaDoUploadReal(t, "guarda.r1.autora@siena.invalid")
	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)

	// Relógio determinístico da passagem: nada aqui lê o relógio da
	// máquina nem o LastModified natural de um PUT — os objetos são
	// semeados com o instante pedido.
	agora := time.Date(2026, time.April, 2, 12, 0, 0, 0, time.UTC)

	// O arquivo vinculado ainda em análise: linha pendente em
	// charge_receipts (submetida há 200 dias) e objeto velho por
	// LastModified. A guarda não pode tocá-lo.
	envioVinculadoID := "55555555-5555-4555-8555-555555555555"
	chaveVinculada := "cobrancas/" + cobrancaID + "/" + envioVinculadoID + ".pdf"
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO charge_receipts (id, charge_id, sender_id, object_key, submitted_at)
VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)`,
		envioVinculadoID, cobrancaID, atleta.ID, chaveVinculada, agora.AddDate(0, 0, -200)); err != nil {
		t.Fatalf("vincular o envio em análise à cobrança: %v", err)
	}
	if _, err := a.pool.Exec(t.Context(), `
UPDATE charges SET status = 'receipt_under_review' WHERE id = $1::uuid`, cobrancaID); err != nil {
		t.Fatalf("marcar a cobrança como em análise na fixture: %v", err)
	}
	falso.semearR1(chaveVinculada, []byte("%PDF-1.4 em análise"), agora.AddDate(0, 0, -200))

	// O órfão elegível: chave canônica de upload da mesma cobrança,
	// LastModified há 91 dias e nenhum vínculo em charge_receipts —
	// o resto de um PUT cuja transação não confirmou.
	chaveOrfaoAntigo := "cobrancas/" + cobrancaID + "/22222222-2222-4222-8222-222222222222.pdf"
	falso.semearR1(chaveOrfaoAntigo, []byte("%PDF-1.4 órfão antigo"), agora.AddDate(0, 0, -91))

	// Preservados: o órfão canônico recente (1 dia), o de outro
	// namespace (velho) e o de formato não canônico dentro do
	// prefixo (velho).
	chaveOrfaoRecente := "cobrancas/" + cobrancaID + "/44444444-4444-4444-8444-444444444444.png"
	falso.semearR1(chaveOrfaoRecente, []byte("órfão recente"), agora.AddDate(0, 0, -1))
	chaveOutroNamespace := "legado/" + cobrancaID + "/22222222-2222-4222-8222-222222222222.pdf"
	falso.semearR1(chaveOutroNamespace, []byte("%PDF-1.4 outro namespace"), agora.AddDate(0, 0, -91))
	chaveFormatoInvalido := "cobrancas/arquivo-sem-vinculo.pdf"
	falso.semearR1(chaveFormatoInvalido, []byte("%PDF-1.4 formato inválido"), agora.AddDate(0, 0, -91))

	// Retratos antes de qualquer passagem: a guarda pode remover o
	// órfão, nunca tocar no vínculo nem na cobrança.
	envioVinculadoAntes := lerEnvioDaGuarda(t, a.pool, envioVinculadoID)
	cobrancaAntes := lerCobrancaDoVencimento(t, a.pool, cobrancaID)

	// conferirTudo é o estado esperado depois de cada passagem:
	// só o órfão antigo saiu, com tudo o mais presente e intacto.
	conferirTudo := func(momento string) {
		exigirObjetoR1(t, falso, chaveOrfaoAntigo, false, "órfão canônico antigo ("+momento+")")
		exigirObjetoR1(t, falso, chaveOrfaoRecente, true, "órfão canônico recente ("+momento+")")
		exigirObjetoR1(t, falso, chaveOutroNamespace, true, "objeto de outro namespace ("+momento+")")
		exigirObjetoR1(t, falso, chaveFormatoInvalido, true, "objeto de formato não canônico ("+momento+")")
		exigirObjetoR1(t, falso, chaveVinculada, true, "arquivo vinculado ainda em análise ("+momento+")")
		exigirEnvioPreservadoDaGuarda(t, a.pool, envioVinculadoAntes)
		conferirCobrancaDoVencimento(t, cobrancaAntes, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "receipt_under_review")
	}

	// Primeira passagem: remove exatamente o órfão antigo.
	if removidos := executarPassagemDaGuarda(t, servico, agora); removidos != 1 {
		t.Errorf("a primeira passagem removeu %d objeto(s), quer exatamente 1 (só o órfão canônico antigo)", removidos)
	}
	conferirTudo("primeira passagem")

	// Repetível: a mesma passagem de novo não erra, não conta de
	// novo e não move mais nada.
	if removidos := executarPassagemDaGuarda(t, servico, agora); removidos != 0 {
		t.Errorf("a passagem repetida removeu %d objeto(s), quer 0 (nada para remover de novo)", removidos)
	}
	conferirTudo("passagem repetida")
}
