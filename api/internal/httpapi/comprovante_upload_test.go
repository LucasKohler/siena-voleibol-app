package httpapi_test

// Testes do envio de comprovante PIX (change financeiro-pix, tarefa 2.5;
// cenários "Enviar arquivo válido", "Rejeitar envio inválido ou
// interrompido" e "Concorrência entre envios" da spec financeiro-pix,
// desenho D3/D4). O roteador é o real (NovoRoteadorComSessao, sessão de
// teste, PostgreSQL descartável), reutilizando as fixtures de
// cobrancas_test.go e de pix_test.go.
//
// CONTRATO CONGELADO, esperado da implementação (2.6). Este arquivo
// compila contra a base atual (não importa pacote nem símbolo novo) e
// falha pelo comportamento ausente (rota inexistente -> 404; depois, as
// asserções de estado/objeto): nenhum símbolo estático novo é exigido —
// o falso de storage é um servidor S3 HTTP de teste alcançado pela
// configuração de ambiente, exatamente a fronteira que o cliente S3 real
// atravessa. É o mesmo padrão comportamental de pix_test.go, sem o RED
// de compilação que um símbolo de injeção inventado custaria.
//
//	Rota: POST /api/atleta/cobrancas/{id}/comprovante
//	  - mutação do atleta ativo: Origin do app + sessão +
//	    ExigirAtletaAtivo (401 sem sessão; 403 origem/papel/status);
//	    a cobrança precisa ser do próprio atleta da sessão.
//	  - corpo multipart/form-data com EXATAMENTE UM arquivo no campo
//	    "arquivo". Campo ausente, campo de texto, dois arquivos,
//	    Content-Type não multipart ou corpo truncado -> 400.
//	  - o tipo é decidido pelo CONTEÚDO real (assinatura PDF/JPEG/PNG),
//	    nunca pelo nome do arquivo nem pelo Content-Type declarado da
//	    parte: PDF chamado .png, PNG chamado .pdf e JPEG chamado .bin
//	    são aceitos; texto/GIF disfarçados são rejeitados.
//	  - o limite é do CONTEÚDO do arquivo: 10<<20 bytes (10 MiB) passam,
//	    10<<20+1 respondem 413. O overhead do multipart fica fora do
//	    limite (MaxBytesReader do corpo, se houver, tem folga sobre o
//	    limite do arquivo).
//	  - sucesso: 201, Cache-Control: no-store, objeto direto exato
//	    {"id":"<uuid do envio>","cobranca_id":"<uuid da cobrança>",
//	     "estado":"receipt_under_review"}
//	    e a cobrança persiste receipt_under_review; o objeto fica no
//	    bucket comprovantes com chave gerada pelo servidor (nunca o nome
//	    enviado pelo cliente), bytes idênticos aos do arquivo.
//	erros no envelope único da API:
//	  401 unauthorized      sem sessão válida
//	  403 forbidden         Origin ausente/alheia ou sessão que não é
//	                          atleta ativo (admin, coach, pendente)
//	  400 invalid_request   multipart malformado/campo errado/arquivo
//	                          vazio ou tipo real fora de PDF/JPEG/PNG
//	  404 not_found         cobrança inexistente, id malformado ou de
//	                          outro atleta (nunca vaza posse alheia)
//	  409 conflict          cobrança paid, cancelled ou já em
//	                          receipt_under_review (estado incompatível)
//	  413 file_too_large    arquivo com 10<<20+1 bytes ou mais
//	  500 internal          falha do S3 ou do banco, storage S3 não
//	                          configurado no ambiente, ou falha definitiva
//	                          do banco DEPOIS do upload ao bucket
//
//	Storage (D3 financeiro-pix + D5 da fundação): o contrato é o de
//	.env.example — S3_ENDPOINT como URL COMPLETA com esquema
//	(http://localhost:8333 no SeaweedFS local; aqui, a URL http://
//	do falso), S3_BUCKET=comprovantes (bucket privado) e
//	S3_ACCESS_KEY/S3_SECRET_KEY. A segurança (TLS ou não) deriva do
//	esquema da URL (https ⇒ TLS, http ⇒ sem TLS): não há S3_SECURE
//	neste contrato e nenhum teste o define. O contrato é configurado
//	pelo bootstrap/config existente (leitura/validação na montagem,
//	como o trio VAPID do push em config.Load e em
//	novoServicoDePushComTransporte), nunca por leitura de getenv a
//	cada requisição no handler; este arquivo só fixa as variáveis e
//	a forma do contrato e as define antes de montar o roteador,
//	simulando o ambiente do bootstrap — sem prescrever o layout
//	interno do cliente S3/MinIO que receberá a URL (a tarefa 2.6
//	deriva o TLS do esquema onde montar o cliente). Sem
//	S3_ENDPOINT (ou sem S3_BUCKET) o roteador monta igual (nenhuma
//	outra rota muda) e só o upload responde 500 internal, sem tocar
//	o banco.
//	O armazenamento é sequenciado como o D3 descreve: validar conteúdo
//	e limite, gravar o objeto, e só então vincular o envio e mover a
//	cobrança na transação. Se essa gravação definitiva falhar, a API
//	REMOVE o objeto recém-gravado (ramo "remove" de D3, não o de deixar
//	órfão para limpeza posterior) e o estado anterior fica intacto.
//	Este arquivo NÃO congela o nome da tabela de envios: o vínculo é
//	provado comportamentalmente (um único objeto retido no bucket,
//	bytes/preço da chave do vencedor, estado da cobrança e retry
//	limpo após cada falha). A guarda de 90 dias e a URL assinada são
//	das tarefas 2.7/2.13 e não entram aqui.
//
// O falso deste arquivo é um servidor HTTP que fala o mínimo de S3
// (PUT/DELETE/HEAD de objeto e multipart S3, GET de localização), com
// contadores e um modo de falha 500 no PUT e uma barreira de canal no
// PUT para sobrepor envios concorrentes sem sleeps. Ele simula FALHAS
// de storage; a prova de que o bucket real é privado está no pacote
// financeiro (upload_test.go, contra o SeaweedFS local) — os dois
// fixture não se substituem.
//
// Enquanto 2.6 não existe, a rota responde 404 e os testes falham nas
// asserções de contrato — é o vermelho funcional pedido pela tarefa.

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/binary"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// limiteDoComprovante é o tamanho máximo do conteúdo do arquivo: 10 MiB.
const limiteDoComprovante = 10 << 20

// caminhoDoComprovante monta a rota de envio de uma cobrança.
func caminhoDoComprovante(cobrancaID string) string {
	return "/api/atleta/cobrancas/" + cobrancaID + "/comprovante"
}

// comprovanteNaApi é a resposta de sucesso do envio: o envio criado, a
// cobrança vinculada e o novo estado, sem chave de storage nem URL.
type comprovanteNaApi struct {
	ID         string `json:"id"`
	CobrancaID string `json:"cobranca_id"`
	Estado     string `json:"estado"`
}

// inserirCobrancaDoComprovante grava uma cobrança de fixture no estado
// pedido e devolve o id: é a cobrança sobre a qual o envio vai bater.
func inserirCobrancaDoComprovante(t *testing.T, pool *pgxpool.Pool, atletaID, categoria, estado string) string {
	t.Helper()

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, 'Mensalidade de fixture', 2590, $3::date, $4)
RETURNING id::text`,
		categoria, atletaID, vencimentoFuturoDaCobranca(), estado).Scan(&id)
	if err != nil {
		t.Fatalf("criar a cobrança de fixture do atleta %q: %v", atletaID, err)
	}
	return id
}

// statusDaCobrancaDoComprovante lê o estado persistido, sem passar pela API.
func statusDaCobrancaDoComprovante(t *testing.T, pool *pgxpool.Pool, cobrancaID string) string {
	t.Helper()

	var status string
	if err := pool.QueryRow(t.Context(),
		`SELECT status FROM charges WHERE id = $1::uuid`, cobrancaID).Scan(&status); err != nil {
		t.Fatalf("ler o status da cobrança %q: %v", cobrancaID, err)
	}
	return status
}

// exigirStatusDaCobranca confere o estado persistido esperado.
func exigirStatusDaCobrancaDoComprovante(t *testing.T, pool *pgxpool.Pool, cobrancaID, esperado string) {
	t.Helper()

	if status := statusDaCobrancaDoComprovante(t, pool, cobrancaID); status != esperado {
		t.Errorf("status persistido da cobrança %q = %q, quer %q", cobrancaID, status, esperado)
	}
}

// brutoDoComprovante é um arquivo do multipart com nome e tipo DECLARADOS
// (que o contrato manda ignorar) e o conteúdo real a enviar.
type brutoDoComprovante struct {
	nome     string
	tipo     string
	conteudo []byte
}

// montarMultipartDoComprovante monta um corpo multipart/form-data com os
// arquivos dados sob o campo indicado.
func montarMultipartDoComprovante(t *testing.T, campo string, arquivos ...brutoDoComprovante) (*bytes.Buffer, string) {
	t.Helper()

	corpo := &bytes.Buffer{}
	escritor := multipart.NewWriter(corpo)
	for _, arquivo := range arquivos {
		cabecalhos := textproto.MIMEHeader{}
		cabecalhos.Set("Content-Disposition",
			fmt.Sprintf(`form-data; name=%q; filename=%q`, campo, arquivo.nome))
		cabecalhos.Set("Content-Type", arquivo.tipo)
		parte, err := escritor.CreatePart(cabecalhos)
		if err != nil {
			t.Fatalf("criar a parte %q do multipart: %v", arquivo.nome, err)
		}
		if _, err := parte.Write(arquivo.conteudo); err != nil {
			t.Fatalf("escrever a parte %q do multipart: %v", arquivo.nome, err)
		}
	}
	if err := escritor.Close(); err != nil {
		t.Fatalf("fechar o multipart: %v", err)
	}
	return corpo, escritor.FormDataContentType()
}

// requisitarComprovante envia o corpo multipart para a rota de envio com
// Origin e cookie indicados, como o navegador enviaria de A12.
func requisitarComprovante(
	t *testing.T,
	servidor http.Handler,
	cobrancaID string,
	corpo io.Reader,
	tipoDeConteudo, origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, caminhoDoComprovante(cobrancaID), corpo)
	if tipoDeConteudo != "" {
		req.Header.Set("Content-Type", tipoDeConteudo)
	}
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, cookie)
}

// enviarArquivoDoComprovante é o atalho do arquivo único no campo arquivo.
func enviarArquivoDoComprovante(
	t *testing.T,
	servidor http.Handler,
	cobrancaID string,
	arquivo brutoDoComprovante,
	origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()

	corpo, tipo := montarMultipartDoComprovante(t, "arquivo", arquivo)
	return requisitarComprovante(t, servidor, cobrancaID, corpo, tipo, origem, cookie)
}

// exigirComprovanteAceito exige o 201 com o objeto exato e devolve o envio.
func exigirComprovanteAceito(t *testing.T, resp *http.Response, cobrancaID string) comprovanteNaApi {
	t.Helper()

	exigirStatus(t, resp, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	var objeto map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &objeto); err != nil {
		t.Fatalf("a resposta do envio não é um objeto JSON: %v (%s)", err, corpo)
	}
	exigirCamposDoObjeto(t, objeto, "id", "cobranca_id", "estado")

	envio := decodificarCorpo[comprovanteNaApi](t, corpo)
	exigirUUIDDeCobranca(t, envio.ID)
	if envio.CobrancaID != cobrancaID {
		t.Errorf("cobranca_id = %q, quer a cobrança do caminho %q", envio.CobrancaID, cobrancaID)
	}
	if envio.Estado != "receipt_under_review" {
		t.Errorf("estado = %q, quer receipt_under_review", envio.Estado)
	}
	return envio
}

// exigirErroDoComprovante confere status, cache privado e código exatos.
func exigirErroDoComprovante(t *testing.T, resp *http.Response, status int, codigo string) {
	t.Helper()
	exigirErroDeCobranca(t, resp, status, codigo)
}

// pdfDoComprovante monta um PDF mínimo real (catálogo + trailer + EOF),
// com o marcador dado num comentário e o preenchimento antes do %%EOF:
// o tamanho final é exatamente `tamanho` quando ele é maior que o
// esqueleto (0 pede o PDF pequeno, com o marcador).
func pdfDoComprovante(marcador string, tamanho int) []byte {
	prefixo := "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%"
	sufixo := "\n%%EOF\n"
	if tamanho == 0 {
		return []byte(prefixo + marcador + sufixo)
	}
	preenchimento := tamanho - len(prefixo) - len(sufixo) - len(marcador)
	if preenchimento < 0 {
		preenchimento = 0
	}
	return []byte(prefixo + marcador + strings.Repeat("x", preenchimento) + sufixo)
}

// pngDoComprovante devolve um PNG real de 1x1, codificado pela
// stdlib; para `tamanho` maior, insere um chunk tEXt válido (com CRC)
// antes do IEND até o tamanho exato, conferindo ao fim que o próprio
// stdlib decodifica o resultado.
func pngDoComprovante(t *testing.T, tamanho int) []byte {
	t.Helper()

	var buf bytes.Buffer
	pixel := image.NewRGBA(image.Rect(0, 0, 1, 1))
	pixel.Set(0, 0, color.RGBA{})
	if err := png.Encode(&buf, pixel); err != nil {
		t.Fatalf("codificar o PNG de fixture: %v", err)
	}
	base := buf.Bytes()
	if tamanho <= len(base) {
		conferirQueDecodifica(t, base, "png")
		return base
	}
	// O chunk IEND são os últimos 12 bytes; o tEXt entra antes dele.
	dados := append([]byte("Comprovante\x00"), bytes.Repeat([]byte("x"), tamanho-len(base)-12-len("Comprovante\x00"))...)
	var corpo bytes.Buffer
	corpo.Write(base[:len(base)-12])
	_ = binary.Write(&corpo, binary.BigEndian, uint32(len(dados)))
	corpo.WriteString("tEXt")
	corpo.Write(dados)
	crc := crc32.NewIEEE()
	_, _ = crc.Write([]byte("tEXt"))
	_, _ = crc.Write(dados)
	_ = binary.Write(&corpo, binary.BigEndian, crc.Sum32())
	corpo.Write(base[len(base)-12:])
	conteudo := corpo.Bytes()
	if len(conteudo) != tamanho {
		t.Fatalf("o PNG preenchido tem %d bytes, quer exatamente %d", len(conteudo), tamanho)
	}
	conferirQueDecodifica(t, conteudo, "png")
	return conteudo
}

// jpegDoComprovante devolve um JPEG real de 1x1, codificado pela
// stdlib; para `tamanho` maior, insere segmentos COM válidos
// (marcador FFFE) logo após o SOI até o tamanho exato, conferindo que
// o stdlib decodifica o resultado.
func jpegDoComprovante(t *testing.T, tamanho int) []byte {
	t.Helper()

	var buf bytes.Buffer
	pixel := image.NewRGBA(image.Rect(0, 0, 1, 1))
	pixel.Set(0, 0, color.RGBA{255, 255, 255, 255})
	if err := jpeg.Encode(&buf, pixel, nil); err != nil {
		t.Fatalf("codificar o JPEG de fixture: %v", err)
	}
	base := buf.Bytes()
	if tamanho <= len(base) {
		conferirQueDecodifica(t, base, "jpeg")
		return base
	}
	var segmentos bytes.Buffer
	restante := tamanho - len(base)
	for restante > 0 {
		payload := restante - 4
		if payload > 65533 {
			payload = 65533
		}
		if sobra := restante - (payload + 4); sobra > 0 && sobra < 4 {
			payload -= 4 - sobra
		}
		segmentos.Write([]byte{0xFF, 0xFE})
		segmentos.Write([]byte{byte((payload + 2) >> 8), byte(payload + 2)})
		segmentos.Write(bytes.Repeat([]byte("x"), payload))
		restante -= payload + 4
	}
	conteudo := append([]byte{}, base[:2]...)
	conteudo = append(conteudo, segmentos.Bytes()...)
	conteudo = append(conteudo, base[2:]...)
	if len(conteudo) != tamanho {
		t.Fatalf("o JPEG preenchido tem %d bytes, quer exatamente %d", len(conteudo), tamanho)
	}
	conferirQueDecodifica(t, conteudo, "jpeg")
	return conteudo
}

// conferirQueDecodifica prova que o fixture é imagem real, não só uma
// assinatura: o decoder da stdlib precisa abrir o conteúdo.
func conferirQueDecodifica(t *testing.T, conteudo []byte, formato string) {
	t.Helper()

	_, nome, err := image.Decode(bytes.NewReader(conteudo))
	if err != nil {
		t.Fatalf("o fixture %s não decodifica como imagem real: %v", formato, err)
	}
	if nome != formato {
		t.Fatalf("o fixture decodificou como %q, quer %q", nome, formato)
	}
}

// falsoS3 é um servidor HTTP mínimo que fala S3 para o cliente real da
// API: PUT/DELETE/HEAD/GET de objeto, multipart S3 (iniciar, partes,
// completar, abortar) e GET ?location. Ele simula o storage para
// provocar falhas e sobreposições; nada aqui prova privacidade — a
// prova do bucket real está no pacote financeiro. Só o bucket
// comprovantes existe: qualquer outro bucket recebe NoSuchBucket.
type falsoS3 struct {
	mu            sync.Mutex
	objetos       map[string][]byte
	partes        map[string]map[int][]byte
	chaveDe       map[string]string
	tentativasPut int
	remocoes      map[string]int
	falharPut     bool
	sequencia     int

	barreira bool
	entrada  chan string
	liberar  chan struct{}
	liberado sync.Once
}

func novoFalsoS3() *falsoS3 {
	return &falsoS3{
		objetos:  make(map[string][]byte),
		partes:   make(map[string]map[int][]byte),
		chaveDe:  make(map[string]string),
		remocoes: make(map[string]int),
		entrada:  make(chan string, 32),
		liberar:  make(chan struct{}),
	}
}

func (f *falsoS3) definirFalharPut(falhar bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.falharPut = falhar
}

func (f *falsoS3) objetosDoFalso() map[string][]byte {
	f.mu.Lock()
	defer f.mu.Unlock()

	copia := make(map[string][]byte, len(f.objetos))
	for chave, conteudo := range f.objetos {
		copia[chave] = append([]byte{}, conteudo...)
	}
	return copia
}

func (f *falsoS3) totalDePuts() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tentativasPut
}

func (f *falsoS3) remocoesDaChave(chave string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.remocoes[chave]
}

// aguardarNaBarreira anuncia a entrada no PUT e espera a liberação do
// teste quando a barreira está ativa; depois de liberada, o canal
// fechado deixa as PUTs seguintes passarem na hora.
func (f *falsoS3) aguardarNaBarreira(chave string) {
	if !f.barreira {
		return
	}
	select {
	case f.entrada <- chave:
	default:
	}
	<-f.liberar
}

func (f *falsoS3) liberarBarreira() {
	f.liberado.Do(func() { close(f.liberar) })
}

func escreverErroS3(w http.ResponseWriter, status int, codigo, mensagem string) {
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(status)
	_, _ = fmt.Fprintf(w, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>%s</Code><Message>%s</Message></Error>`, codigo, mensagem)
}

func (f *falsoS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	caminho := strings.TrimPrefix(r.URL.Path, "/")
	bucket, chave, _ := strings.Cut(caminho, "/")
	if bucket != "comprovantes" {
		escreverErroS3(w, http.StatusNotFound, "NoSuchBucket", "bucket inexistente no falso")
		return
	}
	consulta := r.URL.Query()
	switch {
	case r.Method == http.MethodPost && consulta.Has("uploads"):
		f.iniciarMultipart(w, r, chave)
	case r.Method == http.MethodDelete && consulta.Has("uploadId"):
		f.mu.Lock()
		delete(f.partes, consulta.Get("uploadId"))
		delete(f.chaveDe, consulta.Get("uploadId"))
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	case r.Method == http.MethodPost && consulta.Has("uploadId"):
		f.completarMultipart(w, r, chave, consulta.Get("uploadId"))
	case r.Method == http.MethodPut && consulta.Has("partNumber"):
		f.receberParte(w, r, chave, consulta.Get("uploadId"), consulta.Get("partNumber"))
	case r.Method == http.MethodPut:
		f.receberObjeto(w, r, chave)
	case r.Method == http.MethodDelete:
		f.removerObjeto(w, chave)
	case r.Method == http.MethodHead:
		f.mu.Lock()
		conteudo, existe := f.objetos[chave]
		f.mu.Unlock()
		if chave == "" || existe {
			w.Header().Set("Content-Length", strconv.Itoa(len(conteudo)))
			w.WriteHeader(http.StatusOK)
			return
		}
		escreverErroS3(w, http.StatusNotFound, "NoSuchKey", "objeto inexistente no falso")
	case r.Method == http.MethodGet && consulta.Has("location"):
		w.Header().Set("Content-Type", "application/xml")
		_, _ = io.WriteString(w, `<?xml version="1.0" encoding="UTF-8"?><LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">us-east-1</LocationConstraint>`)
	case r.Method == http.MethodGet && chave == "":
		f.listarObjetos(w)
	case r.Method == http.MethodGet:
		f.mu.Lock()
		conteudo, existe := f.objetos[chave]
		f.mu.Unlock()
		if !existe {
			escreverErroS3(w, http.StatusNotFound, "NoSuchKey", "objeto inexistente no falso")
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(conteudo)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(conteudo)
	default:
		escreverErroS3(w, http.StatusNotImplemented, "NotImplemented", "operação fora do falso")
	}
}

func (f *falsoS3) receberObjeto(w http.ResponseWriter, r *http.Request, chave string) {
	conteudo, err := io.ReadAll(r.Body)
	if err != nil {
		escreverErroS3(w, http.StatusBadRequest, "BadRequest", "corpo ilegível no falso")
		return
	}
	f.aguardeEConte(chave)
	f.mu.Lock()
	falhar := f.falharPut
	if !falhar {
		f.objetos[chave] = append([]byte{}, conteudo...)
	}
	f.mu.Unlock()
	if falhar {
		escreverErroS3(w, http.StatusInternalServerError, "InternalError", "falha sintética de PUT no falso")
		return
	}
	w.Header().Set("ETag", fmt.Sprintf(`"%x"`, md5.Sum(conteudo)))
	w.WriteHeader(http.StatusOK)
}

func (f *falsoS3) receberParte(w http.ResponseWriter, r *http.Request, chave, uploadID, numero string) {
	conteudo, err := io.ReadAll(r.Body)
	if err != nil {
		escreverErroS3(w, http.StatusBadRequest, "BadRequest", "corpo ilegível no falso")
		return
	}
	numeroInt, err := strconv.Atoi(numero)
	if err != nil {
		escreverErroS3(w, http.StatusBadRequest, "BadRequest", "partNumber inválido no falso")
		return
	}
	f.aguardeEConte(chave)
	f.mu.Lock()
	falhar := f.falharPut
	if !falhar {
		if f.partes[uploadID] == nil {
			f.partes[uploadID] = make(map[int][]byte)
			f.chaveDe[uploadID] = chave
		}
		f.partes[uploadID][numeroInt] = append([]byte{}, conteudo...)
	}
	f.mu.Unlock()
	if falhar {
		escreverErroS3(w, http.StatusInternalServerError, "InternalError", "falha sintética de PUT no falso")
		return
	}
	w.Header().Set("ETag", fmt.Sprintf(`"parte-%d-%x"`, numeroInt, md5.Sum(conteudo)))
	w.WriteHeader(http.StatusOK)
}

// aguardeEConte atravessa a barreira (se ativa) e conta mais uma
// tentativa de PUT, já sob a chave anunciada ao teste.
func (f *falsoS3) aguardeEConte(chave string) {
	f.aguardeNaBarreira(chave)
	f.mu.Lock()
	f.tentativasPut++
	f.mu.Unlock()
}

func (f *falsoS3) aguardeNaBarreira(chave string) {
	if !f.barreira {
		return
	}
	select {
	case f.entrada <- chave:
	default:
	}
	<-f.liberar
}

func (f *falsoS3) iniciarMultipart(w http.ResponseWriter, r *http.Request, chave string) {
	f.mu.Lock()
	f.sequencia++
	uploadID := fmt.Sprintf("upload-%d", f.sequencia)
	f.partes[uploadID] = make(map[int][]byte)
	f.chaveDe[uploadID] = chave
	f.mu.Unlock()
	w.Header().Set("Content-Type", "application/xml")
	_, _ = fmt.Fprintf(w,
		`<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>comprovantes</Bucket><Key>%s</Key><UploadId>%s</UploadId></InitiateMultipartUploadResult>`,
		chave, uploadID)
}

type partesParaCompletar struct {
	Partes []struct {
		Numero int `xml:"PartNumber"`
	} `xml:"Part"`
}

// completarMultipart remonta o objeto a partir das partes recebidas, na
// ordem dos números das partes, como o S3 de verdade faria.
func (f *falsoS3) completarMultipart(w http.ResponseWriter, r *http.Request, chave, uploadID string) {
	corpo, err := io.ReadAll(r.Body)
	if err != nil {
		escreverErroS3(w, http.StatusBadRequest, "BadRequest", "corpo ilegível no falso")
		return
	}
	var pedido partesParaCompletar
	if len(bytes.TrimSpace(corpo)) > 0 {
		if err := xml.Unmarshal(corpo, &pedido); err != nil {
			escreverErroS3(w, http.StatusBadRequest, "MalformedXML", "lista de partes inválida no falso")
			return
		}
	}
	f.mu.Lock()
	partes := f.partes[uploadID]
	chaveDoUpload := f.chaveDe[uploadID]
	if chaveDoUpload == "" {
		chaveDoUpload = chave
	}
	numeros := make([]int, 0, len(partes))
	for numero := range partes {
		numeros = append(numeros, numero)
	}
	sort.Ints(numeros)
	_ = pedido
	var montado bytes.Buffer
	for _, numero := range numeros {
		montado.Write(partes[numero])
	}
	f.objetos[chaveDoUpload] = append([]byte{}, montado.Bytes()...)
	delete(f.partes, uploadID)
	delete(f.chaveDe, uploadID)
	f.mu.Unlock()
	w.Header().Set("Content-Type", "application/xml")
	_, _ = fmt.Fprintf(w,
		`<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Location>http://127.0.0.1/comprovantes/%s</Location><Bucket>comprovantes</Bucket><Key>%s</Key><ETag>"%x"</ETag></CompleteMultipartUploadResult>`,
		chaveDoUpload, chaveDoUpload, md5.Sum(montado.Bytes()))
}

func (f *falsoS3) removerObjeto(w http.ResponseWriter, chave string) {
	f.mu.Lock()
	delete(f.objetos, chave)
	f.remocoes[chave]++
	f.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (f *falsoS3) listarObjetos(w http.ResponseWriter) {
	f.mu.Lock()
	defer f.mu.Unlock()
	chaves := make([]string, 0, len(f.objetos))
	for chave := range f.objetos {
		chaves = append(chaves, chave)
	}
	sort.Strings(chaves)
	w.Header().Set("Content-Type", "application/xml")
	var sb strings.Builder
	sb.WriteString(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>comprovantes</Name>`)
	sb.WriteString(fmt.Sprintf("<KeyCount>%d</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>", len(chaves)))
	for _, chave := range chaves {
		sb.WriteString(fmt.Sprintf("<Contents><Key>%s</Key><Size>%d</Size></Contents>", chave, len(f.objetos[chave])))
	}
	sb.WriteString("</ListBucketResult>")
	_, _ = io.WriteString(w, sb.String())
}

// definirAmbienteS3Falso aponta o contrato S3 do bootstrap para o falso
// e devolve a URL completa do servidor HTTP do falso, encerrado no
// Cleanup: S3_ENDPOINT recebe a URL já com esquema (servidor.URL é
// http://127.0.0.1:porta), S3_BUCKET o bucket do contrato
// (.env.example) e as credenciais são sintéticas. Sem S3_SECURE: a
// segurança deriva do esquema http da URL, como no contrato.
func definirAmbienteS3Falso(t *testing.T, falso *falsoS3) string {
	t.Helper()

	servidor := httptest.NewServer(falso)
	t.Cleanup(servidor.Close)
	endpoint := servidor.URL
	t.Setenv("S3_ENDPOINT", endpoint)
	t.Setenv("S3_BUCKET", "comprovantes")
	t.Setenv("S3_ACCESS_KEY", "siena-falso")
	t.Setenv("S3_SECRET_KEY", "siena-falso-segredo")
	return endpoint
}

// novoAmbienteDeComprovante monta o ambiente de cobranças com o S3
// apontado para o falso dado (o contrato de ambiente precisa estar
// definido ANTES, porque a montagem do roteador é o momento do
// bootstrap que o consome, como no push; o handler não lê o ambiente
// por requisição).
func novoAmbienteDeComprovante(t *testing.T, falso *falsoS3) *ambienteDeCobrancas {
	t.Helper()

	definirAmbienteS3Falso(t, falso)
	return novoAmbienteDeCobrancas(t)
}

// TestComprovanteUploadTiposReaisAceitos cobre "Enviar arquivo válido":
// PDF, JPEG e PNG reais são aceitos pelo conteúdo apesar do nome e do
// tipo declarado, a cobrança open e a overdue vão para análise, o
// objeto fica no bucket comprovantes com chave do servidor e os mesmos
// bytes, e um segundo envio sobre a cobrança já em análise é 409 que
// preserva o primeiro objeto.
func TestComprovanteUploadTiposReaisAceitos(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "comprovante.tipos.atleta@siena.invalid", "Atleta dos Tipos", "fem_base", "active")
	cookie := a.abrirSessao(t, atleta)

	pdf := pdfDoComprovante("PDF-REAL", 0)
	png := pngDoComprovante(t, 0)
	jpeg := jpegDoComprovante(t, 0)

	casos := []struct {
		nome     string
		estado   string
		arquivo  brutoDoComprovante
		esperado []byte
	}{
		{"pdf declarado png", "open", brutoDoComprovante{"comprovante.png", "image/png", pdf}, pdf},
		{"png declarado pdf", "open", brutoDoComprovante{"comprovante.pdf", "application/pdf", png}, png},
		{"jpeg declarado binário", "overdue", brutoDoComprovante{"comprovante.bin", "application/octet-stream", jpeg}, jpeg},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", caso.estado)
			resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaID, caso.arquivo, origemDaWeb, cookie)
			exigirComprovanteAceito(t, resp, cobrancaID)
			exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")
		})
	}

	objetos := falso.objetosDoFalso()
	if len(objetos) != 3 {
		t.Fatalf("o bucket retém %d objeto(s), quer 3 (um por envio aceito): chaves %v", len(objetos), chavesDoMapa(objetos))
	}
	// Cada objeto retido é byte a byte um dos três arquivos reais, sob
	// uma chave gerada pelo servidor — nunca o nome enviado pelo cliente.
	esperados := [][]byte{pdf, png, jpeg}
	nomesEnviados := map[string]bool{"comprovante.png": true, "comprovante.pdf": true, "comprovante.bin": true}
	for chave, conteudo := range objetos {
		if chave == "" || nomesEnviados[chave] {
			t.Errorf("a chave %q é o nome do arquivo do cliente, quer chave gerada pelo servidor", chave)
		}
		achou := false
		for _, esperado := range esperados {
			if bytes.Equal(conteudo, esperado) {
				achou = true
				break
			}
		}
		if !achou {
			t.Errorf("o objeto %q não é byte a byte nenhum dos arquivos enviados (%d bytes)", chave, len(conteudo))
		}
	}

	// O segundo envio sobre uma cobrança já em receipt_under_review é
	// conflito: o estado e os objetos ficam preservados. Qualquer uma
	// das três serve: todas estão em análise neste ponto.
	todas := cobrancasPersistidas(t, a.pool)
	if len(todas) != 3 {
		t.Fatalf("cobranças persistidas = %d, quer 3", len(todas))
	}
	cobrancaDoPDF := todas[0].ID
	resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaDoPDF,
		brutoDoComprovante{"segundo.pdf", "application/pdf", pdf}, origemDaWeb, cookie)
	exigirErroDoComprovante(t, resp, http.StatusConflict, "conflict")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaDoPDF, "receipt_under_review")
	if depois := falso.objetosDoFalso(); len(depois) != 3 {
		t.Fatalf("depois do 409 o bucket retém %d objeto(s), quer os mesmos 3", len(depois))
	}
}

func chavesDoMapa(objetos map[string][]byte) []string {
	chaves := make([]string, 0, len(objetos))
	for chave := range objetos {
		chaves = append(chaves, chave)
	}
	sort.Strings(chaves)
	return chaves
}

// TestComprovanteUploadRejeitaInvalidoELimitePorByte cobre a metade
// "Rejeitar envio inválido ou interrompido" ligada ao arquivo: o tipo
// real proibido e o vazio são 400 antes de qualquer PUT; o limite é
// provado em byte — 10<<20 bytes passam, um byte acima é 413 e nada
// fica retido nem muda de estado.
func TestComprovanteUploadRejeitaInvalidoELimitePorByte(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "comprovante.limite.atleta@siena.invalid", "Atleta do Limite", "fem_base", "active")
	cookie := a.abrirSessao(t, atleta)
	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")

	invalidos := []struct {
		nome    string
		arquivo brutoDoComprovante
	}{
		{"texto puro disfarçado de pdf", brutoDoComprovante{"comprovante.pdf", "application/pdf", []byte("isto não é um pdf, é texto puro disfarçado\n")}},
		{"gif disfarçado de png", brutoDoComprovante{"comprovante.png", "image/png", append([]byte("GIF89a"), bytes.Repeat([]byte{1, 0, 1, 0, 0x80, 0, 0}, 8)...)}},
		{"pdf truncado na assinatura", brutoDoComprovante{"comprovante.pdf", "application/pdf", []byte("%PDF-")}},
		{"arquivo vazio", brutoDoComprovante{"comprovante.pdf", "application/pdf", []byte{}}},
	}
	for _, caso := range invalidos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaID, caso.arquivo, origemDaWeb, cookie)
			exigirErroDoComprovante(t, resp, http.StatusBadRequest, "invalid_request")
			exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "open")
		})
	}
	if puts := falso.totalDePuts(); puts != 0 {
		t.Fatalf("os arquivos inválidos geraram %d PUT(s) no storage, quer 0 (validar antes de gravar)", puts)
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 0 {
		t.Fatalf("os arquivos inválidos retiveram %d objeto(s), quer 0", len(objetos))
	}

	// Um byte acima do limite: 413, sem PUT, sem objeto, estado intacto.
	acimaDoLimite := pdfDoComprovante("ACIMA", limiteDoComprovante+1)
	if len(acimaDoLimite) != limiteDoComprovante+1 {
		t.Fatalf("o fixture acima do limite tem %d bytes, quer %d", len(acimaDoLimite), limiteDoComprovante+1)
	}
	resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaID,
		brutoDoComprovante{"grande.pdf", "application/pdf", acimaDoLimite}, origemDaWeb, cookie)
	exigirErroDoComprovante(t, resp, http.StatusRequestEntityTooLarge, "file_too_large")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "open")
	if puts := falso.totalDePuts(); puts != 0 {
		t.Fatalf("o arquivo acima do limite gerou %d PUT(s), quer 0 (limite antes de gravar)", puts)
	}

	// Exatamente no limite: aceito, com os bytes integrais no bucket.
	noLimite := pdfDoComprovante("NOLIMITE", limiteDoComprovante)
	if len(noLimite) != limiteDoComprovante {
		t.Fatalf("o fixture no limite tem %d bytes, quer %d", len(noLimite), limiteDoComprovante)
	}
	resp = enviarArquivoDoComprovante(t, a.servidor, cobrancaID,
		brutoDoComprovante{"grande.pdf", "application/pdf", noLimite}, origemDaWeb, cookie)
	exigirComprovanteAceito(t, resp, cobrancaID)
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")
	objetos := falso.objetosDoFalso()
	if len(objetos) != 1 {
		t.Fatalf("o bucket retém %d objeto(s) depois do envio no limite, quer 1", len(objetos))
	}
	for chave, conteudo := range objetos {
		if !bytes.Equal(conteudo, noLimite) {
			t.Errorf("o objeto %q tem %d bytes ou conteúdo diverso do arquivo no limite", chave, len(conteudo))
		}
	}
}

// TestComprovanteUploadMultipartEAutorizacao cobre as rejeições de
// transporte e de guarda antes de qualquer gravação: sem sessão, origem
// ou papel errado, multipart malformado (tipo, campo, duplicidade,
// truncamento) e cobrança alheia/inexistente/malformada. Nenhuma
// tentativa toca o storage nem o estado.
func TestComprovanteUploadMultipartEAutorizacao(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "comprovante.guarda.atleta@siena.invalid", "Atleta da Guarda", "fem_base", "active")
	outra := a.criarAtletaDeCobranca(t, "comprovante.guarda.outra@siena.invalid", "Outra Atleta", "fem_base", "active")
	admin := a.criarContaDeCobranca(t, "comprovante.guarda.admin@siena.invalid", "admin", "active")
	coach := a.criarContaDeCobranca(t, "comprovante.guarda.coach@siena.invalid", "coach", "active")
	pendente := a.criarAtletaDeCobranca(t, "comprovante.guarda.pendente@siena.invalid", "Atleta Pendente", "fem_base", "pending_approval")

	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)
	cookieCoach := a.abrirSessao(t, coach)
	cookiePendente := a.abrirSessao(t, pendente)

	propria := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	deOutra := inserirCobrancaDoComprovante(t, a.pool, outra.ID, "fem_base", "open")
	pdf := pdfDoComprovante("GUARDA", 0)
	valido := brutoDoComprovante{"comprovante.pdf", "application/pdf", pdf}

	// Casos com o arquivo válido: só a guarda/autorização decide.
	autorizacao := []struct {
		nome   string
		alvo   string
		origem string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem sessão", propria, origemDaWeb, nil, http.StatusUnauthorized, "unauthorized"},
		{"sem origem", propria, "", cookieAtleta, http.StatusForbidden, "forbidden"},
		{"origem alheia", propria, "http://malicioso.invalid", cookieAtleta, http.StatusForbidden, "forbidden"},
		{"admin", propria, origemDaWeb, cookieAdmin, http.StatusForbidden, "forbidden"},
		{"coach", propria, origemDaWeb, cookieCoach, http.StatusForbidden, "forbidden"},
		{"atleta pendente", propria, origemDaWeb, cookiePendente, http.StatusForbidden, "forbidden"},
		{"cobrança de outra atleta", deOutra, origemDaWeb, cookieAtleta, http.StatusNotFound, "not_found"},
		{"cobrança inexistente", "00000000-0000-4000-8000-00000000beef", origemDaWeb, cookieAtleta, http.StatusNotFound, "not_found"},
		{"id malformado", "nao-e-uuid", origemDaWeb, cookieAtleta, http.StatusNotFound, "not_found"},
	}
	for _, caso := range autorizacao {
		t.Run(caso.nome, func(t *testing.T) {
			resp := enviarArquivoDoComprovante(t, a.servidor, caso.alvo, valido, caso.origem, caso.cookie)
			exigirErroDoComprovante(t, resp, caso.status, caso.codigo)
		})
	}

	// Casos de transporte com a sessão e a cobrança certas: só o corpo decide.
	corpoValido, tipoValido := montarMultipartDoComprovante(t, "arquivo", valido)
	corpoTruncado := append([]byte{}, corpoValido.Bytes()[:corpoValido.Len()/2]...)

	campoErrado, tipoCampoErrado := montarMultipartDoComprovante(t, "documento", valido)
	doisArquivos, tipoDois := montarMultipartDoComprovante(t, "arquivo", valido, valido)
	corpoTexto := &bytes.Buffer{}
	escritorTexto := multipart.NewWriter(corpoTexto)
	if err := escritorTexto.WriteField("arquivo", "só texto, sem arquivo"); err != nil {
		t.Fatalf("montar o campo de texto: %v", err)
	}
	if err := escritorTexto.Close(); err != nil {
		t.Fatalf("fechar o multipart de texto: %v", err)
	}

	transporte := []struct {
		nome  string
		corpo io.Reader
		tipo  string
	}{
		{"não multipart (json)", strings.NewReader(`{"arquivo":1}`), "application/json"},
		{"campo errado", campoErrado, tipoCampoErrado},
		{"dois arquivos no mesmo campo", doisArquivos, tipoDois},
		{"campo arquivo como texto", corpoTexto, escritorTexto.FormDataContentType()},
		{"multipart truncado", bytes.NewReader(corpoTruncado), tipoValido},
	}
	for _, caso := range transporte {
		t.Run(caso.nome, func(t *testing.T) {
			resp := requisitarComprovante(t, a.servidor, propria, caso.corpo, caso.tipo, origemDaWeb, cookieAtleta)
			exigirErroDoComprovante(t, resp, http.StatusBadRequest, "invalid_request")
		})
	}

	exigirStatusDaCobrancaDoComprovante(t, a.pool, propria, "open")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, deOutra, "open")
	if puts := falso.totalDePuts(); puts != 0 {
		t.Fatalf("as rejeições de guarda/transporte geraram %d PUT(s), quer 0", puts)
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 0 {
		t.Fatalf("as rejeições retiveram %d objeto(s), quer 0", len(objetos))
	}
}

// TestComprovanteUploadEstadosIncompativeis prova que paid, cancelled e
// a cobrança já em análise recusam novo envio com 409, sem reter objeto
// novo e sem mudar o estado persistido.
func TestComprovanteUploadEstadosIncompativeis(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "comprovante.estados.atleta@siena.invalid", "Atleta dos Estados", "fem_base", "active")
	cookie := a.abrirSessao(t, atleta)
	pdf := pdfDoComprovante("ESTADOS", 0)

	for _, estado := range []string{"paid", "cancelled", "receipt_under_review"} {
		t.Run(estado, func(t *testing.T) {
			cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", estado)
			resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaID,
				brutoDoComprovante{"comprovante.pdf", "application/pdf", pdf}, origemDaWeb, cookie)
			exigirErroDoComprovante(t, resp, http.StatusConflict, "conflict")
			exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, estado)
		})
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 0 {
		t.Fatalf("os estados incompatíveis retiveram %d objeto(s), quer 0", len(objetos))
	}
}

// TestComprovanteUploadFalhaS3PreservaEstadoSemVinculo cobre a falha de
// gravação no objeto: o PUT do S3 responde 500 (o falso conta as
// tentativas, o cliente pode repetir), a API responde 500 internal, a
// cobrança segue aberta, nenhum objeto fica retido e nenhum vínculo
// parcial bloqueia o retry — que, com o storage saudável, é aceito.
func TestComprovanteUploadFalhaS3PreservaEstadoSemVinculo(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "comprovante.falhas3.atleta@siena.invalid", "Atleta da Falha S3", "fem_base", "active")
	cookie := a.abrirSessao(t, atleta)
	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	pdf := pdfDoComprovante("FALHAS3", 0)
	arquivo := brutoDoComprovante{"comprovante.pdf", "application/pdf", pdf}

	falso.definirFalharPut(true)
	resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaID, arquivo, origemDaWeb, cookie)
	exigirErroDoComprovante(t, resp, http.StatusInternalServerError, "internal")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "open")
	if falso.totalDePuts() == 0 {
		t.Fatal("a falha simulada nunca chegou ao storage: o PUT não foi tentado")
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 0 {
		t.Fatalf("a falha do S3 reteve %d objeto(s), quer 0", len(objetos))
	}

	falso.definirFalharPut(false)
	resp = enviarArquivoDoComprovante(t, a.servidor, cobrancaID, arquivo, origemDaWeb, cookie)
	exigirComprovanteAceito(t, resp, cobrancaID)
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")
	objetos := falso.objetosDoFalso()
	if len(objetos) != 1 {
		t.Fatalf("o retry reteve %d objeto(s), quer exatamente 1", len(objetos))
	}
	for _, conteudo := range objetos {
		if !bytes.Equal(conteudo, pdf) {
			t.Errorf("o objeto do retry não é byte a byte o arquivo enviado")
		}
	}
}

// TestComprovanteUploadSemStorageConfigurado prova o degradê do
// roteador sem S3_*: as demais rotas montam igual e só o upload
// responde 500 internal, sem PUT e sem tocar a cobrança.
func TestComprovanteUploadSemStorageConfigurado(t *testing.T) {
	t.Setenv("S3_ENDPOINT", "")
	t.Setenv("S3_BUCKET", "")
	t.Setenv("S3_ACCESS_KEY", "")
	t.Setenv("S3_SECRET_KEY", "")
	a := novoAmbienteDeCobrancas(t)

	atleta := a.criarAtletaDeCobranca(t, "comprovante.semstorage.atleta@siena.invalid", "Atleta Sem Storage", "fem_base", "active")
	cookie := a.abrirSessao(t, atleta)
	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")

	resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaID,
		brutoDoComprovante{"comprovante.pdf", "application/pdf", pdfDoComprovante("SEMSTORAGE", 0)},
		origemDaWeb, cookie)
	exigirErroDoComprovante(t, resp, http.StatusInternalServerError, "internal")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "open")
}

// instalarFalhaNaTransicaoDoComprovante cria o trigger de fixture que
// aborta DEFINITIVAMENTE a transição da cobrança para
// receipt_under_review: qualquer fluxo que grave o objeto antes da
// transação (o desenho D3) vai falhar depois do PUT. A remoção é
// idempotente e usa contexto novo no Cleanup, como nos fixtures de
// cobrancas_test.go.
func instalarFalhaNaTransicaoDoComprovante(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION falhar_na_transicao_do_comprovante()
RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'receipt_under_review' AND OLD.status <> 'receipt_under_review' THEN
    RAISE EXCEPTION 'falha sintética definitiva na gravação do comprovante';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql`); err != nil {
		t.Fatalf("criar a função de falha da transição: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE TRIGGER comprovante_falha_teste
BEFORE UPDATE ON charges
FOR EACH ROW EXECUTE FUNCTION falhar_na_transicao_do_comprovante()`); err != nil {
		t.Fatalf("criar o trigger de falha da transição: %v", err)
	}
	t.Cleanup(func() { removerFalhaNaTransicaoDoComprovante(t, pool) })
}

func removerFalhaNaTransicaoDoComprovante(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	ctx, cancelar := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelar()
	for _, comando := range []string{
		`DROP TRIGGER IF EXISTS comprovante_falha_teste ON charges`,
		`DROP FUNCTION IF EXISTS falhar_na_transicao_do_comprovante()`,
	} {
		if _, err := pool.Exec(ctx, comando); err != nil {
			t.Fatalf("remover o fixture de falha da transição: %v", err)
		}
	}
}

// TestComprovanteUploadFalhaBancoAposUploadRemoveObjeto cobre a falha
// definitiva do banco DEPOIS do PUT: a API responde 500 internal, a
// cobrança segue aberta, o objeto recém-gravado é REMOVIDO do bucket
// (DELETE observado no falso, storage vazio) e, retirado o trigger, o
// mesmo envio é aceito com um único objeto retido.
func TestComprovanteUploadFalhaBancoAposUploadRemoveObjeto(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "comprovante.falhabanco.atleta@siena.invalid", "Atleta da Falha de Banco", "fem_base", "active")
	cookie := a.abrirSessao(t, atleta)
	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	pdf := pdfDoComprovante("FALHABANCO", 0)
	arquivo := brutoDoComprovante{"comprovante.pdf", "application/pdf", pdf}

	instalarFalhaNaTransicaoDoComprovante(t, a.pool)

	resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaID, arquivo, origemDaWeb, cookie)
	exigirErroDoComprovante(t, resp, http.StatusInternalServerError, "internal")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "open")

	if falso.totalDePuts() == 0 {
		t.Fatal("o PUT nunca aconteceu antes da falha do banco; o cenário exige upload prévio à transação")
	}
	objetos := falso.objetosDoFalso()
	if len(objetos) != 0 {
		t.Fatalf("depois da falha definitiva do banco o bucket retém %d objeto(s) %v, quer vazio (limpeza do objeto sem vínculo)",
			len(objetos), chavesDoMapa(objetos))
	}
	remocoes := 0
	for chave := range falso.remocoesSnapshot() {
		remocoes += falso.remocoesDaChave(chave)
	}
	if remocoes == 0 {
		t.Fatal("nenhum DELETE chegou ao storage depois da falha do banco; o objeto sem vínculo não foi removido")
	}

	removerFalhaNaTransicaoDoComprovante(t, a.pool)

	resp = enviarArquivoDoComprovante(t, a.servidor, cobrancaID, arquivo, origemDaWeb, cookie)
	exigirComprovanteAceito(t, resp, cobrancaID)
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")
	if objetos := falso.objetosDoFalso(); len(objetos) != 1 {
		t.Fatalf("o retry reteve %d objeto(s), quer exatamente 1", len(objetos))
	}
}

// remocoesSnapshot devolve as chaves que já receberam DELETE no falso.
func (f *falsoS3) remocoesSnapshot() map[string]int {
	f.mu.Lock()
	defer f.mu.Unlock()
	copia := make(map[string]int, len(f.remocoes))
	for chave, total := range f.remocoes {
		copia[chave] = total
	}
	return copia
}

// resultadoDoEnvioConcorrente carrega a resposta de um goroutine do
// teste de concorrência: qual payload ele enviou e o que voltou.
type resultadoDoEnvioConcorrente struct {
	indice int
	status int
	corpo  []byte
}

// TestComprovanteUploadConcorrenciaUmVencedor cobre "Concorrência entre
// envios": dois envios simultâneos pela mesma cobrança, sobrepostos na
// barreira do PUT (sem sleeps: os goroutines partem juntos e a
// sincronização é por canal, com uma janela limitada apenas para
// detectar a implementação que serializa antes do PUT), produzem
// exatamente um 201 e um 409 conflict, um único objeto retido — o do
// vencedor, byte a byte — e a cobrança em análise.
func TestComprovanteUploadConcorrenciaUmVencedor(t *testing.T) {
	falso := novoFalsoS3()
	falso.barreira = true
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "comprovante.concorrencia.atleta@siena.invalid", "Atleta da Concorrência", "fem_base", "active")
	cookie := a.abrirSessao(t, atleta)
	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")

	payloads := [][]byte{
		pdfDoComprovante("CONCORRENTE-A", 0),
		pdfDoComprovante("CONCORRENTE-B", 0),
	}
	corpos := make([]*bytes.Buffer, 2)
	tipos := make([]string, 2)
	for i, payload := range payloads {
		corpos[i], tipos[i] = montarMultipartDoComprovante(t, "arquivo",
			brutoDoComprovante{"comprovante.pdf", "application/pdf", payload})
	}

	resultados := make(chan resultadoDoEnvioConcorrente, 2)
	prontos := make(chan struct{}, 2)
	inicio := make(chan struct{})
	var espera sync.WaitGroup
	espera.Add(2)
	for i := 0; i < 2; i++ {
		go func(indice int) {
			defer espera.Done()
			prontos <- struct{}{}
			<-inicio

			req := httptest.NewRequest(http.MethodPost, caminhoDoComprovante(cobrancaID), corpos[indice])
			req.Header.Set("Content-Type", tipos[indice])
			req.Header.Set("Origin", origemDaWeb)
			req.AddCookie(cookie)
			gravador := httptest.NewRecorder()
			a.servidor.ServeHTTP(gravador, req)
			resp := gravador.Result()
			corpo, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			resultados <- resultadoDoEnvioConcorrente{indice: indice, status: resp.StatusCode, corpo: corpo}
		}(i)
	}
	<-prontos
	<-prontos
	close(inicio)

	// O primeiro PUT chegou e está parado na barreira. Se o segundo
	// também chegar, os dois uploads se sobrepõem de verdade; se a
	// janela fechar sem o segundo, a implementação serializou antes do
	// PUT (trava da cobrança) e basta liberar quem já entrou — o
	// desfecho continua tendo de ser um único vencedor. A janela não
	// sincroniza o caminho feliz: só evita deadlock com esse desenho.
	select {
	case <-falso.entrada:
	case <-time.After(5 * time.Second):
		falso.liberarBarreira()
		t.Fatal("nenhum dos envios concorrentes chegou ao storage em 5s")
	}
	select {
	case <-falso.entrada:
	case <-time.After(1 * time.Second):
	}
	falso.liberarBarreira()

	feito := make(chan struct{})
	go func() {
		espera.Wait()
		close(feito)
	}()
	select {
	case <-feito:
	case <-time.After(10 * time.Second):
		t.Fatal("os envios concorrentes não terminaram em 10s (provável deadlock)")
	}
	close(resultados)

	vencedor := -1
	contador := map[int]int{}
	for resultado := range resultados {
		contador[resultado.status]++
		switch resultado.status {
		case http.StatusCreated:
			if vencedor != -1 {
				t.Fatalf("dois vencedores: índices %d e %d", vencedor, resultado.indice)
			}
			vencedor = resultado.indice
			envio := decodificarCorpo[comprovanteNaApi](t, resultado.corpo)
			if envio.CobrancaID != cobrancaID || envio.Estado != "receipt_under_review" {
				t.Errorf("a resposta vencedora = %+v, quer a cobrança em análise", envio)
			}
		case http.StatusConflict:
			erro := decodificarCorpo[erroDaApi](t, resultado.corpo)
			if erro.Erro.Codigo != "conflict" {
				t.Errorf("código do perdedor = %q, quer conflict (corpo: %s)", erro.Erro.Codigo, resultado.corpo)
			}
		default:
			t.Errorf("status concorrente inesperado %d (corpo: %s)", resultado.status, resultado.corpo)
		}
	}
	if contador[http.StatusCreated] != 1 || contador[http.StatusConflict] != 1 {
		t.Fatalf("status dos envios concorrentes = %v, quer um 201 e um 409", contador)
	}

	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")
	objetos := falso.objetosDoFalso()
	if len(objetos) != 1 {
		t.Fatalf("o bucket retém %d objeto(s) depois da concorrência, quer exatamente o do vencedor: %v",
			len(objetos), chavesDoMapa(objetos))
	}
	for chave, conteudo := range objetos {
		if !bytes.Equal(conteudo, payloads[vencedor]) {
			t.Errorf("o objeto retido %q não é byte a byte o payload do envio vencedor (índice %d)", chave, vencedor)
		}
		if perdeu := 1 - vencedor; bytes.Equal(conteudo, payloads[perdeu]) {
			t.Errorf("o objeto retido é o payload do perdedor, quer o do vencedor")
		}
	}
}
