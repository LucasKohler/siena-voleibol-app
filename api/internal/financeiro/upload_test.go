package financeiro_test

// Prova do bucket privado real do envio de comprovante (change
// financeiro-pix, tarefa 2.5; desenho D3 e cenário "Acesso autorizado ao
// envio" só na metade do armazenamento). Este arquivo é o pacote
// externo de teste de `financeiro` e exercita a FRONTEIRA PÚBLICA — o
// roteador real (httpapi.NovoRoteadorComSessao) com sessão e PostgreSQL
// descartável — contra o SeaweedFS local de verdade
// (S3_ENDPOINT=http://127.0.0.1:8333), sem nenhum símbolo estático novo:
// compila contra a base atual e falha pelo comportamento ausente (rota
// inexistente -> 404; depois, as asserções de bucket). A importação de
// httpapi aqui é só a montagem da fronteira; nenhum helper de
// httpapi_test é reutilizado (pacote distinto), por isso a promoção de
// sessão e os fixtures são os mínimos locais.
//
// O contrato de ambiente é o mesmo congelado em
// api/internal/httpapi/comprovante_upload_test.go e o de .env.example
// (D5 da fundação): S3_ENDPOINT como URL COMPLETA com esquema
// (http://localhost:8333 no compose; aqui, http://127.0.0.1:8333),
// S3_BUCKET=comprovantes (bucket privado), S3_ACCESS_KEY e
// S3_SECRET_KEY. A segurança deriva do esquema da URL (https ⇒ TLS,
// http ⇒ sem TLS): não há S3_SECURE neste contrato e nenhum teste o
// define. O contrato é configurado pelo bootstrap/config existente
// (leitura/validação na montagem do roteador/serviço, como o trio
// VAPID do push), nunca por leitura de getenv a cada requisição no
// handler; os fixtures só fixam as variáveis e a forma do contrato
// antes de montar o roteador, simulando o ambiente do bootstrap —
// sem prescrever o layout interno do cliente S3/MinIO. Aqui as
// credenciais são os padrões de DESENVOLVIMENTO do docker-compose
// (siena/siena_dev, padrões públicos do repositório, nunca do .env) e
// o endpoint é o SeaweedFS local. Sem SeaweedFS no ar, os testes PULAM
// com a instrução de subir o serviço — como dbtest pula sem
// SIENA_TEST_DATABASE_URL — porque a prova deste arquivo é o serviço
// real, não uma simulação.
//
// As asserções são por diferença de listagem do bucket (antes/depois):
// o teste não congela chave, tabela de envios nem formato interno —
// congela que (a) o upload válido grava UM objeto no bucket
// comprovantes com os bytes exatos do arquivo, (b) leitura anônima
// desse objeto é 403 (bucket privado de verdade) e leitura assinada
// (SigV4 calculado aqui, só no teste) devolve os mesmos bytes,
// (c) o limite em byte vale igual no storage real: 10<<20 bytes de um
// PNG real passam e são relidos integrais; um byte acima é 413 e não
// cria objeto. Toda chave criada é removida ao fim (DELETE assinado),
// para o SeaweedFS local compartilhado terminar como estava.
//
// As leituras com autorização de USUÁRIO (atleta autor e admin da
// categoria, URL temporária) e a guarda de 90 dias são das tarefas
// 2.7/2.13: aqui "acesso" é só a privacidade do bucket contra anônimos.

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

// endpointDoSeaweedFS é a URL COMPLETA com esquema (http) passada ao
// contrato S3_ENDPOINT do bootstrap; hostDoSeaweedFS é o mesmo
// destino sem esquema, só para o cabeçalho Host da assinatura SigV4
// calculada aqui no teste. As credenciais são os padrões públicos de
// desenvolvimento do compose, nunca valores do .env.
const (
	endpointDoSeaweedFS = "http://127.0.0.1:8333"
	hostDoSeaweedFS     = "127.0.0.1:8333"
	chaveDeTesteDoS3    = "siena"
	segredoDeTesteDoS3  = "siena_dev"
	regiaoDoS3          = "us-east-1"
	limiteDoArquivo     = 10 << 20
	origemDoTeste       = "http://localhost:3000"
)

// ambienteDoUploadReal reúne a fronteira real (roteador com sessão e
// pool) apontando para o SeaweedFS local, com a rota de promoção do
// harness montada como em httpapi_test.
type ambienteDoUploadReal struct {
	servidor http.Handler
	pool     *pgxpool.Pool
}

func novoAmbienteDoUploadReal(t *testing.T) *ambienteDoUploadReal {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	// O contrato S3 precisa estar definido antes do roteador: a
	// montagem é o momento do bootstrap que o consome, como no push —
	// o handler não lê o ambiente por requisição. S3_ENDPOINT vai com
	// a URL completa (o esquema http deriva a ausência de TLS; sem
	// S3_SECURE) e S3_BUCKET fixa o bucket do contrato.
	t.Setenv("S3_ENDPOINT", endpointDoSeaweedFS)
	t.Setenv("S3_BUCKET", "comprovantes")
	t.Setenv("S3_ACCESS_KEY", chaveDeTesteDoS3)
	t.Setenv("S3_SECRET_KEY", segredoDeTesteDoS3)

	sessoes := autenticacao.NovasSessoes(pool, origemDoTeste, false)
	roteador := httpapi.NovoRoteadorComSessao(
		slog.New(slog.NewJSONHandler(io.Discard, nil)),
		func(context.Context) error { return nil },
		sessoes,
	)
	mux := http.NewServeMux()
	mux.Handle("POST /teste/promover", sessoes.Carregar(http.HandlerFunc(
		func(w http.ResponseWriter, r *http.Request) {
			if err := r.ParseForm(); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			versao, err := strconv.Atoi(r.PostForm.Get("versao"))
			usuario := r.PostForm.Get("usuario")
			if err != nil || usuario == "" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if err := sessoes.Promover(r.Context(), usuario, versao); err != nil {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		})))
	mux.Handle("/", roteador)
	return &ambienteDoUploadReal{servidor: mux, pool: pool}
}

// contaDoUploadReal identifica a atleta sintética e a versão da sua sessão.
type contaDoUploadReal struct {
	ID     string
	Versao int
}

// criarAtletaDoUploadReal grava conta de atleta e ficha na categoria.
func (a *ambienteDoUploadReal) criarAtletaDoUploadReal(t *testing.T, email string) contaDoUploadReal {
	t.Helper()

	var conta contaDoUploadReal
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', 'active')
RETURNING id::text, session_version`, email).Scan(&conta.ID, &conta.Versao)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", email, err)
	}
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, 'Atleta do Upload Real', '1998-03-14'::date, 'Levantadora', 'fem_base')`, conta.ID); err != nil {
		t.Fatalf("criar a ficha sintética da conta %q: %v", conta.ID, err)
	}
	return conta
}

// abrirSessao promove a conta sintética pela mesma operação do login.
func (a *ambienteDoUploadReal) abrirSessao(t *testing.T, conta contaDoUploadReal) *http.Cookie {
	t.Helper()

	form := url.Values{"usuario": {conta.ID}, "versao": {strconv.Itoa(conta.Versao)}}
	req := httptest.NewRequest(http.MethodPost, "/teste/promover", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Origin", origemDoTeste)
	gravador := httptest.NewRecorder()
	a.servidor.ServeHTTP(gravador, req)
	resp := gravador.Result()
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("a promoção da conta %q respondeu %d, quer 204", conta.ID, resp.StatusCode)
	}
	for _, cookie := range resp.Cookies() {
		if cookie.Name == autenticacao.NomeDoCookie {
			return cookie
		}
	}
	t.Fatalf("a promoção da conta %q não emitiu o cookie %q", conta.ID, autenticacao.NomeDoCookie)
	return nil
}

// inserirCobrancaDoUploadReal grava uma cobrança aberta da atleta.
func (a *ambienteDoUploadReal) inserirCobrancaDoUploadReal(t *testing.T, atletaID string) string {
	t.Helper()

	var id string
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ('fem_base', $1::uuid, 'Mensalidade do upload real', 2590, CURRENT_DATE + 10, 'open')
RETURNING id::text`, atletaID).Scan(&id)
	if err != nil {
		t.Fatalf("criar a cobrança de fixture da atleta %q: %v", atletaID, err)
	}
	return id
}

// statusDaCobrancaDoUploadReal lê o estado persistido, sem passar pela API.
func (a *ambienteDoUploadReal) statusDaCobrancaDoUploadReal(t *testing.T, cobrancaID string) string {
	t.Helper()

	var status string
	if err := a.pool.QueryRow(t.Context(),
		`SELECT status FROM charges WHERE id = $1::uuid`, cobrancaID).Scan(&status); err != nil {
		t.Fatalf("ler o status da cobrança %q: %v", cobrancaID, err)
	}
	return status
}

// enviarComprovanteReal sobe um arquivo multipart pela fronteira real e
// devolve status e corpo crus para as asserções de cada teste.
func (a *ambienteDoUploadReal) enviarComprovanteReal(
	t *testing.T,
	cobrancaID string,
	cookie *http.Cookie,
	nome, tipoDeclarado string,
	conteudo []byte,
) (int, []byte) {
	t.Helper()

	corpo := &bytes.Buffer{}
	escritor := multipart.NewWriter(corpo)
	cabecalhos := textproto.MIMEHeader{}
	cabecalhos.Set("Content-Disposition",
		fmt.Sprintf(`form-data; name="arquivo"; filename=%q`, nome))
	cabecalhos.Set("Content-Type", tipoDeclarado)
	parte, err := escritor.CreatePart(cabecalhos)
	if err != nil {
		t.Fatalf("criar a parte do multipart: %v", err)
	}
	if _, err := parte.Write(conteudo); err != nil {
		t.Fatalf("escrever a parte do multipart: %v", err)
	}
	if err := escritor.Close(); err != nil {
		t.Fatalf("fechar o multipart: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost,
		"/api/atleta/cobrancas/"+cobrancaID+"/comprovante", corpo)
	req.Header.Set("Content-Type", escritor.FormDataContentType())
	req.Header.Set("Origin", origemDoTeste)
	req.AddCookie(cookie)
	gravador := httptest.NewRecorder()
	a.servidor.ServeHTTP(gravador, req)
	resp := gravador.Result()
	defer resp.Body.Close()
	dados, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler a resposta do upload: %v", err)
	}
	return resp.StatusCode, dados
}

// exigirEnvioAceitoReal exige o 201 com o objeto direto do contrato e
// devolve o estado ecoado.
func exigirEnvioAceitoReal(t *testing.T, status int, corpo []byte, cobrancaID string) {
	t.Helper()

	if status != http.StatusCreated {
		t.Fatalf("status do upload real = %d, quer 201 (corpo: %s)", status, corpo)
	}
	var envio struct {
		ID         string `json:"id"`
		CobrancaID string `json:"cobranca_id"`
		Estado     string `json:"estado"`
	}
	if err := json.Unmarshal(corpo, &envio); err != nil {
		t.Fatalf("a resposta do upload real não é JSON: %v (%s)", err, corpo)
	}
	if envio.ID == "" {
		t.Errorf("a resposta do upload real veio sem id do envio: %s", corpo)
	}
	if envio.CobrancaID != cobrancaID {
		t.Errorf("cobranca_id = %q, quer %q", envio.CobrancaID, cobrancaID)
	}
	if envio.Estado != "receipt_under_review" {
		t.Errorf("estado = %q, quer receipt_under_review", envio.Estado)
	}
}

// pngDoUploadReal devolve um PNG real de 1x1, codificado pela
// stdlib; para `tamanho` maior, insere um chunk tEXt válido (com CRC)
// antes do IEND até o tamanho exato e confere que o stdlib decodifica
// o resultado — assim o teste do limite sobe conteúdo PNG de
// verdade, não só a assinatura.
func pngDoUploadReal(t *testing.T, tamanho int) []byte {
	t.Helper()

	var buf bytes.Buffer
	pixel := image.NewRGBA(image.Rect(0, 0, 1, 1))
	pixel.Set(0, 0, color.RGBA{})
	if err := png.Encode(&buf, pixel); err != nil {
		t.Fatalf("codificar o PNG de fixture: %v", err)
	}
	base := buf.Bytes()
	if tamanho <= len(base) {
		conferirPNGReal(t, base)
		return base
	}
	prefixo := []byte("Comprovante\x00")
	dados := append(append([]byte{}, prefixo...),
		bytes.Repeat([]byte("x"), tamanho-len(base)-12-len(prefixo))...)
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
	conferirPNGReal(t, conteudo)
	return conteudo
}

func conferirPNGReal(t *testing.T, conteudo []byte) {
	t.Helper()

	_, formato, err := image.Decode(bytes.NewReader(conteudo))
	if err != nil {
		t.Fatalf("o fixture PNG não decodifica como imagem real: %v", err)
	}
	if formato != "png" {
		t.Fatalf("o fixture PNG decodificou como %q, quer png", formato)
	}
}

// exigirSeaweedFSNoAr pula o teste quando o S3 local não responde no
// /healthz do compose: sem o serviço real este arquivo não tem objeto
// (e DSN de banco ausente já pulou antes, via dbtest).
func exigirSeaweedFSNoAr(t *testing.T) {
	t.Helper()

	cliente := &http.Client{Timeout: 2 * time.Second}
	resp, err := cliente.Get(endpointDoSeaweedFS + "/healthz")
	if err != nil {
		t.Skipf("SeaweedFS local indisponível em %s (%v); suba com docker compose up -d --wait postgres s3", endpointDoSeaweedFS, err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Skipf("SeaweedFS local em %s respondeu %d no /healthz, quer 200; suba com docker compose up -d --wait postgres s3", endpointDoSeaweedFS, resp.StatusCode)
	}
}

// escaparCaminhoS3 escapa cada segmento da chave preservando as barras,
// como a URI canônica do SigV4 e o caminho do objeto pedem.
func escaparCaminhoS3(caminho string) string {
	segmentos := strings.Split(caminho, "/")
	for i, segmento := range segmentos {
		segmentos[i] = url.PathEscape(segmento)
	}
	return strings.Join(segmentos, "/")
}

// executarS3Assinado monta, assina (SigV4, só para o teste — a API é
// quem assina as URLs dos usuários) e executa um pedido ao SeaweedFS
// com as credenciais de desenvolvimento, devolvendo status e corpo.
func executarS3Assinado(t *testing.T, metodo, caminho string, consulta url.Values) (int, []byte) {
	t.Helper()

	req, err := novaRequisicaoAssinadaS3(metodo, caminho, consulta)
	if err != nil {
		t.Fatalf("montar o pedido ao SeaweedFS: %v", err)
	}
	cliente := &http.Client{Timeout: 15 * time.Second}
	resp, err := cliente.Do(req)
	if err != nil {
		t.Fatalf("executar %s %s no SeaweedFS: %v", metodo, caminho, err)
	}
	defer resp.Body.Close()
	dados, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler a resposta do SeaweedFS: %v", err)
	}
	return resp.StatusCode, dados
}

func novaRequisicaoAssinadaS3(metodo, caminho string, consulta url.Values) (*http.Request, error) {
	caminhoEscapado := escaparCaminhoS3(caminho)
	consultaTexto := ""
	if len(consulta) > 0 {
		consultaTexto = consulta.Encode()
	}
	urlCompleta := endpointDoSeaweedFS + caminhoEscapado
	if consultaTexto != "" {
		urlCompleta += "?" + consultaTexto
	}
	req, err := http.NewRequest(metodo, urlCompleta, nil)
	if err != nil {
		return nil, err
	}

	agora := time.Now().UTC()
	dataAmz := agora.Format("20060102T150405Z")
	dataCurta := agora.Format("20060102")
	hashVazio := sha256.Sum256(nil)
	hashVazioHex := hex.EncodeToString(hashVazio[:])
	cabecalhosCanonicos := fmt.Sprintf("host:%s\nx-amz-content-sha256:%s\nx-amz-date:%s\n",
		hostDoSeaweedFS, hashVazioHex, dataAmz)
	assinados := "host;x-amz-content-sha256;x-amz-date"
	requisicaoCanonica := strings.Join([]string{
		metodo, caminhoEscapado, consultaTexto, cabecalhosCanonicos, assinados, hashVazioHex,
	}, "\n")
	escopo := fmt.Sprintf("%s/%s/s3/aws4_request", dataCurta, regiaoDoS3)
	hashCanonico := sha256.Sum256([]byte(requisicaoCanonica))
	stringAAssinar := strings.Join([]string{
		"AWS4-HMAC-SHA256", dataAmz, escopo, hex.EncodeToString(hashCanonico[:]),
	}, "\n")

	hmacSHA256 := func(chave []byte, dados string) []byte {
		mac := hmac.New(sha256.New, chave)
		_, _ = mac.Write([]byte(dados))
		return mac.Sum(nil)
	}
	kData := hmacSHA256([]byte("AWS4"+segredoDeTesteDoS3), dataCurta)
	kRegiao := hmacSHA256(kData, regiaoDoS3)
	kServico := hmacSHA256(kRegiao, "s3")
	kAssinatura := hmacSHA256(kServico, "aws4_request")
	assinatura := hex.EncodeToString(hmacSHA256(kAssinatura, stringAAssinar))

	req.Header.Set("x-amz-content-sha256", hashVazioHex)
	req.Header.Set("x-amz-date", dataAmz)
	req.Header.Set("Authorization", fmt.Sprintf(
		"AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		chaveDeTesteDoS3, escopo, assinados, assinatura))
	return req, nil
}

// listarChavesDoSeaweed devolve as chaves do bucket comprovantes,
// assinado, em ordem — a base das diferenças antes/depois.
func listarChavesDoSeaweed(t *testing.T) []string {
	t.Helper()

	status, corpo := executarS3Assinado(t, http.MethodGet, "/comprovantes",
		url.Values{"list-type": {"2"}})
	if status != http.StatusOK {
		t.Fatalf("listar o bucket comprovantes respondeu %d, quer 200 (rode docker compose run --rm s3-init): %s", status, corpo)
	}
	var listagem struct {
		Contents []struct {
			Key string `xml:"Key"`
		} `xml:"Contents"`
	}
	if err := xml.Unmarshal(corpo, &listagem); err != nil {
		t.Fatalf("a listagem do bucket não é XML válido: %v (%s)", err, corpo)
	}
	chaves := make([]string, 0, len(listagem.Contents))
	for _, item := range listagem.Contents {
		chaves = append(chaves, item.Key)
	}
	sort.Strings(chaves)
	return chaves
}

// novasChavesDoSeaweed devolve as chaves que apareceram entre duas listagens.
func novasChavesDoSeaweed(antes, depois []string) []string {
	conhecidas := make(map[string]bool, len(antes))
	for _, chave := range antes {
		conhecidas[chave] = true
	}
	novas := make([]string, 0)
	for _, chave := range depois {
		if !conhecidas[chave] {
			novas = append(novas, chave)
		}
	}
	sort.Strings(novas)
	return novas
}

// apagarChaveDoSeaweed remove a chave com DELETE assinado; o Cleanup a
// usa como rede (ignora o desfecho além do log) e o fim de cada teste a
// chama conferindo o desaparecimento da listagem.
func apagarChaveDoSeaweed(chave string) {
	req, err := novaRequisicaoAssinadaS3(http.MethodDelete, "/comprovantes/"+chave, nil)
	if err != nil {
		return
	}
	cliente := &http.Client{Timeout: 10 * time.Second}
	resp, err := cliente.Do(req)
	if err != nil {
		return
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
}

// registrarLimpezaDoSeaweed agenda a remoção da chave no Cleanup.
func registrarLimpezaDoSeaweed(t *testing.T, chaves ...string) {
	t.Helper()
	for _, chave := range chaves {
		t.Cleanup(func() { apagarChaveDoSeaweed(chave) })
	}
}

// TestUploadComprovanteBucketPrivadoNoSeaweedFSReal sobe um PNG real
// pela fronteira e prova no SeaweedFS local: exatamente um objeto novo
// no bucket comprovantes, com os bytes integrais; leitura anônima 403
// (bucket privado); leitura assinada 200 com os mesmos bytes; a
// cobrança em receipt_under_review; e a chave some após o DELETE.
func TestUploadComprovanteBucketPrivadoNoSeaweedFSReal(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)

	atleta := a.criarAtletaDoUploadReal(t, "upload.real.atleta@siena.invalid")
	cookie := a.abrirSessao(t, atleta)
	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)

	antes := listarChavesDoSeaweed(t)

	// PNG real declarado como PDF de propósito: quem decide é o conteúdo.
	png := pngDoUploadReal(t, 0)
	status, corpo := a.enviarComprovanteReal(t, cobrancaID, cookie,
		"comprovante.pdf", "application/pdf", png)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)

	if persistido := a.statusDaCobrancaDoUploadReal(t, cobrancaID); persistido != "receipt_under_review" {
		t.Fatalf("status persistido = %q, quer receipt_under_review", persistido)
	}

	novas := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o upload real criou %d objeto(s) novo(s) no bucket, quer exatamente 1: %v", len(novas), novas)
	}
	chave := novas[0]
	registrarLimpezaDoSeaweed(t, chave)

	// Bucket privado de verdade: sem assinatura, o objeto é 403.
	cliente := &http.Client{Timeout: 10 * time.Second}
	respAnon, err := cliente.Get(endpointDoSeaweedFS + "/comprovantes/" + escaparCaminhoS3(chave))
	if err != nil {
		t.Fatalf("leitura anônima do objeto no SeaweedFS: %v", err)
	}
	corpoAnon, _ := io.ReadAll(respAnon.Body)
	respAnon.Body.Close()
	if respAnon.StatusCode != http.StatusForbidden {
		t.Fatalf("leitura anônima do objeto = %d, quer 403 (bucket privado): %s", respAnon.StatusCode, corpoAnon)
	}

	// Assinado (com as credenciais de desenvolvimento do compose), os
	// bytes voltam integrais.
	statusLeitura, lido := executarS3Assinado(t, http.MethodGet, "/comprovantes/"+chave, nil)
	if statusLeitura != http.StatusOK {
		t.Fatalf("leitura assinada do objeto = %d, quer 200: %s", statusLeitura, lido)
	}
	if !bytes.Equal(lido, png) {
		t.Fatalf("os bytes relidos do SeaweedFS (%d) não são o PNG enviado (%d)", len(lido), len(png))
	}

	// Limpeza: o DELETE assinado tira a chave da listagem.
	apagarChaveDoSeaweed(chave)
	if restam := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t)); len(restam) != 0 {
		t.Fatalf("depois do DELETE restam %d objeto(s) do teste no bucket: %v", len(restam), restam)
	}
}

// TestUploadComprovanteLimiteExatoNoSeaweedFSReal prova a fronteira no
// storage real: um PNG real de exatamente 10<<20 bytes é aceito e
// relido integral (hash confere); um byte acima é 413 file_too_large,
// não cria objeto e deixa a cobrança aberta.
func TestUploadComprovanteLimiteExatoNoSeaweedFSReal(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)

	atleta := a.criarAtletaDoUploadReal(t, "upload.limite.atleta@siena.invalid")
	cookie := a.abrirSessao(t, atleta)
	cobrancaNoLimite := a.inserirCobrancaDoUploadReal(t, atleta.ID)
	cobrancaAcima := a.inserirCobrancaDoUploadReal(t, atleta.ID)

	antes := listarChavesDoSeaweed(t)

	noLimite := pngDoUploadReal(t, limiteDoArquivo)
	status, corpo := a.enviarComprovanteReal(t, cobrancaNoLimite, cookie,
		"grande.png", "image/png", noLimite)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaNoLimite)

	novas := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o envio no limite criou %d objeto(s) novo(s), quer 1: %v", len(novas), novas)
	}
	chave := novas[0]
	registrarLimpezaDoSeaweed(t, chave)

	statusLeitura, lido := executarS3Assinado(t, http.MethodGet, "/comprovantes/"+chave, nil)
	if statusLeitura != http.StatusOK {
		t.Fatalf("leitura assinada do objeto no limite = %d, quer 200: %s", statusLeitura, lido)
	}
	if len(lido) != limiteDoArquivo {
		t.Fatalf("o objeto relido tem %d bytes, quer exatamente %d", len(lido), limiteDoArquivo)
	}
	esperado := sha256.Sum256(noLimite)
	obtido := sha256.Sum256(lido)
	if esperado != obtido {
		t.Fatalf("o hash do objeto relido (%x) difere do PNG no limite enviado (%x)", obtido, esperado)
	}
	if persistido := a.statusDaCobrancaDoUploadReal(t, cobrancaNoLimite); persistido != "receipt_under_review" {
		t.Fatalf("status persistido no limite = %q, quer receipt_under_review", persistido)
	}

	// Um byte acima: 413, nenhum objeto novo, estado intacto.
	acimaDoLimite := pngDoUploadReal(t, limiteDoArquivo+1)
	status, corpo = a.enviarComprovanteReal(t, cobrancaAcima, cookie,
		"grande.png", "image/png", acimaDoLimite)
	if status != http.StatusRequestEntityTooLarge {
		t.Fatalf("status um byte acima do limite = %d, quer 413 (corpo: %s)", status, corpo)
	}
	var erro struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(corpo, &erro); err != nil {
		t.Fatalf("o 413 não é o envelope único da API: %v (%s)", err, corpo)
	}
	if erro.Error.Code != "file_too_large" {
		t.Errorf("código do 413 = %q, quer file_too_large", erro.Error.Code)
	}
	if persistido := a.statusDaCobrancaDoUploadReal(t, cobrancaAcima); persistido != "open" {
		t.Fatalf("status persistido acima do limite = %q, quer open", persistido)
	}
	if novasDepois := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t)); len(novasDepois) != 1 || novasDepois[0] != chave {
		t.Fatalf("um byte acima do limite alterou o bucket: novas = %v, quer só a chave do limite", novasDepois)
	}

	apagarChaveDoSeaweed(chave)
	if restam := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t)); len(restam) != 0 {
		t.Fatalf("depois do DELETE restam %d objeto(s) do teste no bucket: %v", len(restam), restam)
	}
}
