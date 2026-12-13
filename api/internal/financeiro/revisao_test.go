package financeiro_test

// Prova durável da revisão de comprovantes no serviço financeiro
// (change financeiro-pix, tarefa 2.9; desenhos D4/D5). Como o arquivo
// irmão upload_test.go, este exercita a FRONTEIRA PÚBLICA — o roteador
// real (httpapi.NovoRoteadorComSessao) com sessão e PostgreSQL
// descartável — contra o SeaweedFS local de verdade
// (S3_ENDPOINT=http://127.0.0.1:8333), sem depender de símbolo de
// produção ainda inexistente: compila contra a base atual e falha pelo
// comportamento ausente (rotas de fila/decisão inexistentes -> 404 na
// primeira asserção). O contrato preciso das rotas, do JSON, dos status
// e da persistência está congelado em
// api/internal/httpapi/revisao_comprovante_test.go (fila, guarda de
// escopo, concorrência, estados incompatíveis e corpo fechado moram
// lá); este arquivo prova a metade que só o storage real sustenta:
//
//   - confirmar um envio sobe o objeto uma única vez e a decisão não o
//     remove nem o altera: o GET assinado continua devolvendo os bytes
//     integrais depois da cobrança Paga, com a auditoria gravada;
//   - recusar e reenviar convivem no bucket real: os dois objetos
//     permanecem legíveis cada um com os seus bytes, a auditoria da
//     recusa fica intacta na linha do primeiro envio e o segundo nasce
//     pendente, sozinho na fila.
//
// As asserções são por diferença de listagem do bucket (antes/depois),
// como em TestUploadComprovanteBucketPrivadoNoSeaweedFSReal, e toda
// chave criada é removida ao fim. Sem SeaweedFS no ar, os testes PULAM
// com a instrução de subir o serviço (exigirSeaweedFSNoAr); o banco
// ausente pula antes, via dbtest, quando SIENA_EXIGIR_BANCO_TESTE não
// está ligado. As credenciais são os padrões públicos de DESENVOLVIMENTO
// do docker-compose (nunca valores de .env), via helpers de
// upload_test.go deste mesmo pacote: ambiente, conta de atleta, upload
// real, listagem e leitura assinada do bucket.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// caminhoDaFilaDaRevisaoReal monta a fila de B06 da categoria pedida,
// no mesmo contrato congelado da suíte HTTP de 2.9.
func caminhoDaFilaDaRevisaoReal(categoria string) string {
	return "/api/admin/financeiro/comprovantes?categoria=" + categoria
}

// caminhoConfirmarDaRevisaoReal monta o Confirmar PIX daquele envio:
// a cobrança e o envio no caminho, como na leitura de 2.8.
func caminhoConfirmarDaRevisaoReal(cobrancaID, envioID string) string {
	return "/api/admin/cobrancas/" + cobrancaID + "/comprovantes/" + envioID + "/confirmar"
}

// caminhoRecusarDaRevisaoReal monta o Recusar daquele envio.
func caminhoRecusarDaRevisaoReal(cobrancaID, envioID string) string {
	return "/api/admin/cobrancas/" + cobrancaID + "/comprovantes/" + envioID + "/recusar"
}

// criarContaDaRevisaoReal grava uma conta sintética qualquer (admin
// nestes testes) no mesmo molde de criarAtletaDoUploadReal.
func criarContaDaRevisaoReal(t *testing.T, pool *pgxpool.Pool, email, papel, status string) contaDoUploadReal {
	t.Helper()

	var conta contaDoUploadReal
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', $2, $3)
RETURNING id::text, session_version`, email, papel, status).Scan(&conta.ID, &conta.Versao)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", email, err)
	}
	return conta
}

// definirEscopoDaRevisaoReal grava o finance_category_ids do admin:
// nil = NULL (global), lista vazia = nenhuma, lista = somente as
// indicadas — o mesmo provimento direto em users dos testes congelados.
func definirEscopoDaRevisaoReal(t *testing.T, pool *pgxpool.Pool, adminID string, categorias []string) {
	t.Helper()

	var err error
	switch {
	case categorias == nil:
		_, err = pool.Exec(t.Context(), `
UPDATE users SET finance_category_ids = NULL, updated_at = now()
WHERE id = $1::uuid`, adminID)
	case len(categorias) == 0:
		_, err = pool.Exec(t.Context(), `
UPDATE users SET finance_category_ids = ARRAY[]::text[], updated_at = now()
WHERE id = $1::uuid`, adminID)
	default:
		_, err = pool.Exec(t.Context(), `
UPDATE users SET finance_category_ids = $2::text[], updated_at = now()
WHERE id = $1::uuid`, adminID, categorias)
	}
	if err != nil {
		t.Fatalf("definir o escopo financeiro da conta %q: %v", adminID, err)
	}
}

// executarDecisaoDaRevisaoReal envia o corpo fechado {} de uma decisão
// de revisão pela fronteira real e devolve status e corpo crus.
func executarDecisaoDaRevisaoReal(
	t *testing.T,
	a *ambienteDoUploadReal,
	caminho string,
	cookie *http.Cookie,
) (int, []byte) {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, caminho, strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDoTeste)
	req.AddCookie(cookie)
	gravador := httptest.NewRecorder()
	a.servidor.ServeHTTP(gravador, req)
	resp := gravador.Result()
	defer resp.Body.Close()
	dados, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler a resposta da decisão de revisão: %v", err)
	}
	return resp.StatusCode, dados
}

// buscarFilaDaRevisaoReal lê a fila de B06 da categoria pela fronteira
// real e devolve status e corpo crus.
func buscarFilaDaRevisaoReal(
	t *testing.T,
	a *ambienteDoUploadReal,
	categoria string,
	cookie *http.Cookie,
) (int, []byte) {
	t.Helper()

	req := httptest.NewRequest(http.MethodGet, caminhoDaFilaDaRevisaoReal(categoria), nil)
	req.AddCookie(cookie)
	gravador := httptest.NewRecorder()
	a.servidor.ServeHTTP(gravador, req)
	resp := gravador.Result()
	defer resp.Body.Close()
	dados, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("ler a resposta da fila de revisão: %v", err)
	}
	return resp.StatusCode, dados
}

// idDoEnvioDaRevisaoReal extrai o id do envio aceito pelo upload real.
func idDoEnvioDaRevisaoReal(t *testing.T, corpo []byte) string {
	t.Helper()

	var envio struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(corpo, &envio); err != nil {
		t.Fatalf("a resposta do upload real não é JSON: %v (%s)", err, corpo)
	}
	if envio.ID == "" {
		t.Fatalf("a resposta do upload real veio sem id do envio: %s", corpo)
	}
	return envio.ID
}

// decisaoDaRevisaoReal é a resposta exata de confirmar/recusar do
// contrato congelado em revisao_comprovante_test.go da suíte HTTP.
type decisaoDaRevisaoReal struct {
	ID          string `json:"id"`
	CobrancaID  string `json:"cobranca_id"`
	Categoria   string `json:"categoria"`
	Estado      string `json:"estado"`
	Resultado   string `json:"resultado"`
	RevisadoPor string `json:"revisado_por"`
	RevisadoEm  string `json:"revisado_em"`
}

// exigirDecisaoDaRevisaoReal aceita só o 200 com a decisão exata:
// envio e cobrança do caminho, novo estado e resultado esperados e a
// autoria do admin que decidiu, com horário RFC3339 dentro da janela.
func exigirDecisaoDaRevisaoReal(
	t *testing.T,
	status int,
	corpo []byte,
	cobrancaID, envioID, categoria, estado, resultado, adminID string,
	inicio, fim time.Time,
) decisaoDaRevisaoReal {
	t.Helper()

	if status != http.StatusOK {
		t.Fatalf("status da decisão de revisão = %d, quer 200 (corpo: %s)", status, corpo)
	}
	var decisao decisaoDaRevisaoReal
	if err := json.Unmarshal(corpo, &decisao); err != nil {
		t.Fatalf("a resposta da decisão não é JSON: %v (%s)", err, corpo)
	}
	if decisao.ID != envioID || decisao.CobrancaID != cobrancaID {
		t.Errorf("decisão = %+v, quer o envio %q da cobrança %q", decisao, envioID, cobrancaID)
	}
	if decisao.Categoria != categoria {
		t.Errorf("categoria da decisão = %q, quer %q", decisao.Categoria, categoria)
	}
	if decisao.Estado != estado || decisao.Resultado != resultado {
		t.Errorf("estado/resultado da decisão = %q/%q, quer %q/%q",
			decisao.Estado, decisao.Resultado, estado, resultado)
	}
	if decisao.RevisadoPor != adminID {
		t.Errorf("revisado_por da decisão = %q, quer o admin %q", decisao.RevisadoPor, adminID)
	}
	revisadoEm, err := time.Parse(time.RFC3339Nano, decisao.RevisadoEm)
	if err != nil {
		t.Fatalf("revisado_em = %q não é RFC3339: %v", decisao.RevisadoEm, err)
	}
	if revisadoEm.Before(inicio.Add(-5*time.Second)) || revisadoEm.After(fim.Add(5*time.Second)) {
		t.Errorf("revisado_em = %v, fora da janela da decisão [%v, %v]", revisadoEm, inicio, fim)
	}
	return decisao
}

// linhaDaRevisaoReal é a auditoria persistida de um envio, lida direto
// de charge_receipts sem passar pela API.
type linhaDaRevisaoReal struct {
	RevisadoPor sql.NullString
	RevisadoEm  sql.NullTime
	Resultado   sql.NullString
}

// lerAuditoriaDaRevisaoReal lê reviewed_by/reviewed_at/review_outcome
// do envio indicado direto do banco.
func lerAuditoriaDaRevisaoReal(t *testing.T, pool *pgxpool.Pool, envioID string) linhaDaRevisaoReal {
	t.Helper()

	var linha linhaDaRevisaoReal
	err := pool.QueryRow(t.Context(), `
SELECT reviewed_by::text, reviewed_at, review_outcome
FROM charge_receipts
WHERE id = $1::uuid`, envioID).Scan(&linha.RevisadoPor, &linha.RevisadoEm, &linha.Resultado)
	if err != nil {
		t.Fatalf("ler a auditoria do envio %q: %v", envioID, err)
	}
	return linha
}

// exigirAuditoriaDaRevisaoReal confere autor, resultado e instante da
// decisão gravados naquele envio, dentro da janela do pedido.
func exigirAuditoriaDaRevisaoReal(
	t *testing.T,
	pool *pgxpool.Pool,
	envioID, adminID, resultado string,
	inicio, fim time.Time,
) linhaDaRevisaoReal {
	t.Helper()

	linha := lerAuditoriaDaRevisaoReal(t, pool, envioID)
	if !linha.RevisadoPor.Valid || linha.RevisadoPor.String != adminID {
		t.Errorf("reviewed_by do envio %q = %v, quer o admin %q", envioID, linha.RevisadoPor, adminID)
	}
	if !linha.Resultado.Valid || linha.Resultado.String != resultado {
		t.Errorf("review_outcome do envio %q = %v, quer %q", envioID, linha.Resultado, resultado)
	}
	if !linha.RevisadoEm.Valid || linha.RevisadoEm.Time.IsZero() {
		t.Fatalf("reviewed_at do envio %q = %v, quer o instante da decisão", envioID, linha.RevisadoEm)
	}
	if linha.RevisadoEm.Time.Before(inicio.Add(-5*time.Second)) ||
		linha.RevisadoEm.Time.After(fim.Add(5*time.Second)) {
		t.Errorf("reviewed_at do envio %q = %v, fora da janela [%v, %v]",
			envioID, linha.RevisadoEm.Time, inicio, fim)
	}
	return linha
}

// exigirEnvioPendenteDaRevisaoReal confere que o envio ainda não foi
// revisado: os três campos de auditoria nascem NULL.
func exigirEnvioPendenteDaRevisaoReal(t *testing.T, pool *pgxpool.Pool, envioID string) {
	t.Helper()

	linha := lerAuditoriaDaRevisaoReal(t, pool, envioID)
	if linha.RevisadoPor.Valid || linha.RevisadoEm.Valid || linha.Resultado.Valid {
		t.Errorf("envio %q deveria estar pendente (auditoria NULL), veio %+v", envioID, linha)
	}
}

// idsDaFilaDaRevisaoReal extrai os pares envio/cobrança da fila lida.
func idsDaFilaDaRevisaoReal(t *testing.T, corpo []byte) [][2]string {
	t.Helper()

	var fila struct {
		Comprovantes []struct {
			ID         string `json:"id"`
			CobrancaID string `json:"cobranca_id"`
		} `json:"comprovantes"`
	}
	if err := json.Unmarshal(corpo, &fila); err != nil {
		t.Fatalf("a fila de revisão não é JSON: %v (%s)", err, corpo)
	}
	if fila.Comprovantes == nil {
		t.Fatalf("comprovantes veio null na fila; quer lista: %s", corpo)
	}
	pares := make([][2]string, 0, len(fila.Comprovantes))
	for _, item := range fila.Comprovantes {
		pares = append(pares, [2]string{item.ID, item.CobrancaID})
	}
	return pares
}

// exigirObjetoDoSeaweedComBytes confere que a chave de teste segue no
// bucket comprovantes e que a leitura assinada devolve os bytes exatos.
func exigirObjetoDoSeaweedComBytes(t *testing.T, chave string, esperado []byte) {
	t.Helper()

	status, lido := executarS3Assinado(t, http.MethodGet, "/comprovantes/"+chave, nil)
	if status != http.StatusOK {
		t.Fatalf("leitura assinada do objeto %q = %d, quer 200 (corpo: %s)", chave, status, lido)
	}
	if !bytes.Equal(lido, esperado) {
		t.Fatalf("os bytes relidos do objeto %q (%d) não são os enviados (%d)", chave, len(lido), len(esperado))
	}
}

// TestRevisaoComprovanteConfirmarPreservaObjetoNoSeaweedFSReal sobe um
// PNG real, confirma o envio pela fronteira e prova no storage de
// verdade: a cobrança fica Paga, a auditoria o autor/horário/resultado
// daquele envio, a fila esvazia e o objeto continua exatamente um no
// bucket, legível assinado com os mesmos bytes — a decisão não apaga o
// arquivo (a remoção é a guarda de 2.13/2.14, não a revisão).
func TestRevisaoComprovanteConfirmarPreservaObjetoNoSeaweedFSReal(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)

	atleta := a.criarAtletaDoUploadReal(t, "revisao.real.confirmar.autora@siena.invalid")
	admin := criarContaDaRevisaoReal(t, a.pool, "revisao.real.confirmar.admin@siena.invalid", "admin", "active")
	definirEscopoDaRevisaoReal(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)

	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)
	antes := listarChavesDoSeaweed(t)

	png := pngDoUploadReal(t, 0)
	status, corpo := a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante.pdf", "application/pdf", png)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioID := idDoEnvioDaRevisaoReal(t, corpo)

	novas := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o upload real criou %d objeto(s) novo(s), quer exatamente 1: %v", len(novas), novas)
	}
	chave := novas[0]
	registrarLimpezaDoSeaweed(t, chave)
	exigirObjetoDoSeaweedComBytes(t, chave, png)

	// Baseline: o envio está na fila da categoria antes da decisão.
	statusFila, corpoFila := buscarFilaDaRevisaoReal(t, a, "fem_base", cookieAdmin)
	if statusFila != http.StatusOK {
		t.Fatalf("status da fila antes da confirmação = %d, quer 200 (corpo: %s)", statusFila, corpoFila)
	}
	if pares := idsDaFilaDaRevisaoReal(t, corpoFila); len(pares) != 1 || pares[0] != [2]string{envioID, cobrancaID} {
		t.Fatalf("a fila antes da confirmação = %v, quer só o envio %q da cobrança %q", pares, envioID, cobrancaID)
	}
	exigirEnvioPendenteDaRevisaoReal(t, a.pool, envioID)

	inicio := time.Now().UTC()
	statusDecisao, corpoDecisao := executarDecisaoDaRevisaoReal(t, a,
		caminhoConfirmarDaRevisaoReal(cobrancaID, envioID), cookieAdmin)
	fim := time.Now().UTC()
	decisao := exigirDecisaoDaRevisaoReal(t, statusDecisao, corpoDecisao,
		cobrancaID, envioID, "fem_base", "paid", "confirmed", admin.ID, inicio, fim)
	if decisao.RevisadoPor != admin.ID {
		t.Fatalf("a confirmação foi atribuída a %q, quer %q", decisao.RevisadoPor, admin.ID)
	}

	if persistido := a.statusDaCobrancaDoUploadReal(t, cobrancaID); persistido != "paid" {
		t.Fatalf("status persistido = %q, quer paid", persistido)
	}
	exigirAuditoriaDaRevisaoReal(t, a.pool, envioID, admin.ID, "confirmed", inicio, fim)

	statusFila, corpoFila = buscarFilaDaRevisaoReal(t, a, "fem_base", cookieAdmin)
	if statusFila != http.StatusOK {
		t.Fatalf("status da fila depois da confirmação = %d, quer 200 (corpo: %s)", statusFila, corpoFila)
	}
	if pares := idsDaFilaDaRevisaoReal(t, corpoFila); len(pares) != 0 {
		t.Fatalf("a fila depois da confirmação = %v, quer vazia", pares)
	}
	if bytes.Contains(corpoFila, []byte(envioID)) {
		t.Fatalf("a fila depois da confirmação ainda expõe o envio %q: %s", envioID, corpoFila)
	}

	// O objeto segue único no bucket e legível byte a byte: confirmar
	// não removeu nem alterou o arquivo guardado.
	if novasDepois := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t)); len(novasDepois) != 1 || novasDepois[0] != chave {
		t.Fatalf("depois da confirmação o bucket tem %v de novo, quer só a chave do envio", novasDepois)
	}
	exigirObjetoDoSeaweedComBytes(t, chave, png)
}

// TestRevisaoComprovanteRecusarEReenviarPreservaHistoricoNoSeaweedFSReal
// recusa o primeiro envio real, reenvia um segundo arquivo pela rota de
// upload sobre a cobrança reaberta e prova: os dois objetos seguem no
// bucket, cada um legível com os seus bytes; a auditoria da recusa fica
// intacta na linha do primeiro envio; o segundo nasce pendente e é o
// único na fila da categoria.
func TestRevisaoComprovanteRecusarEReenviarPreservaHistoricoNoSeaweedFSReal(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)

	atleta := a.criarAtletaDoUploadReal(t, "revisao.real.reenvio.autora@siena.invalid")
	admin := criarContaDaRevisaoReal(t, a.pool, "revisao.real.reenvio.admin@siena.invalid", "admin", "active")
	definirEscopoDaRevisaoReal(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)

	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)
	antes := listarChavesDoSeaweed(t)

	pngAntigo := pngDoUploadReal(t, 0)
	status, corpo := a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante-antigo.png", "image/png", pngAntigo)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioAntigoID := idDoEnvioDaRevisaoReal(t, corpo)

	novas := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o primeiro upload real criou %d objeto(s) novo(s), quer 1: %v", len(novas), novas)
	}
	chaveAntiga := novas[0]
	registrarLimpezaDoSeaweed(t, chaveAntiga)

	inicio := time.Now().UTC()
	statusDecisao, corpoDecisao := executarDecisaoDaRevisaoReal(t, a,
		caminhoRecusarDaRevisaoReal(cobrancaID, envioAntigoID), cookieAdmin)
	fim := time.Now().UTC()
	exigirDecisaoDaRevisaoReal(t, statusDecisao, corpoDecisao,
		cobrancaID, envioAntigoID, "fem_base", "open", "rejected", admin.ID, inicio, fim)

	if persistido := a.statusDaCobrancaDoUploadReal(t, cobrancaID); persistido != "open" {
		t.Fatalf("status persistido depois da recusa = %q, quer open", persistido)
	}
	auditoriaDaRecusa := exigirAuditoriaDaRevisaoReal(t, a.pool, envioAntigoID, admin.ID, "rejected", inicio, fim)

	statusFila, corpoFila := buscarFilaDaRevisaoReal(t, a, "fem_base", cookieAdmin)
	if statusFila != http.StatusOK {
		t.Fatalf("status da fila depois da recusa = %d, quer 200 (corpo: %s)", statusFila, corpoFila)
	}
	if pares := idsDaFilaDaRevisaoReal(t, corpoFila); len(pares) != 0 {
		t.Fatalf("a fila depois da recusa = %v, quer vazia", pares)
	}

	// O reenvio real é aceito sobre a cobrança reaberta, com bytes
	// distintos e uma segunda chave no bucket.
	listaAntesDoReenvio := listarChavesDoSeaweed(t)
	pngNovo := pngDoUploadReal(t, 200)
	status, corpo = a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante-novo.png", "image/png", pngNovo)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioNovoID := idDoEnvioDaRevisaoReal(t, corpo)
	if envioNovoID == envioAntigoID {
		t.Fatalf("o reenvio reutilizou o id %q; cada envio tem o seu", envioNovoID)
	}
	novasDoReenvio := novasChavesDoSeaweed(listaAntesDoReenvio, listarChavesDoSeaweed(t))
	if len(novasDoReenvio) != 1 {
		t.Fatalf("o reenvio real criou %d objeto(s) novo(s), quer 1: %v", len(novasDoReenvio), novasDoReenvio)
	}
	chaveNova := novasDoReenvio[0]
	registrarLimpezaDoSeaweed(t, chaveNova)

	if persistido := a.statusDaCobrancaDoUploadReal(t, cobrancaID); persistido != "receipt_under_review" {
		t.Fatalf("status persistido depois do reenvio = %q, quer receipt_under_review", persistido)
	}

	// A linha antiga não se moveu com o reenvio; a nova nasce pendente.
	depoisDoReenvio := lerAuditoriaDaRevisaoReal(t, a.pool, envioAntigoID)
	if depoisDoReenvio.RevisadoPor != auditoriaDaRecusa.RevisadoPor ||
		depoisDoReenvio.Resultado != auditoriaDaRecusa.Resultado ||
		depoisDoReenvio.RevisadoEm.Valid != auditoriaDaRecusa.RevisadoEm.Valid ||
		(depoisDoReenvio.RevisadoEm.Valid && !depoisDoReenvio.RevisadoEm.Time.Equal(auditoriaDaRecusa.RevisadoEm.Time)) {
		t.Fatalf("o reenvio alterou a auditoria da recusa: antes=%+v depois=%+v", auditoriaDaRecusa, depoisDoReenvio)
	}
	exigirEnvioPendenteDaRevisaoReal(t, a.pool, envioNovoID)

	statusFila, corpoFila = buscarFilaDaRevisaoReal(t, a, "fem_base", cookieAdmin)
	if statusFila != http.StatusOK {
		t.Fatalf("status da fila do reenvio = %d, quer 200 (corpo: %s)", statusFila, corpoFila)
	}
	if pares := idsDaFilaDaRevisaoReal(t, corpoFila); len(pares) != 1 || pares[0] != [2]string{envioNovoID, cobrancaID} {
		t.Fatalf("a fila do reenvio = %v, quer só o envio novo %q", pares, envioNovoID)
	}
	if bytes.Contains(corpoFila, []byte(envioAntigoID)) {
		t.Fatalf("a fila do reenvio expõe o envio recusado %q: %s", envioAntigoID, corpoFila)
	}

	// Os dois objetos seguem no bucket real, cada um com os seus bytes.
	if novasGerais := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t)); len(novasGerais) != 2 {
		t.Fatalf("o bucket tem %d chave(s) novas do teste, quer as duas dos envios: %v", len(novasGerais), novasGerais)
	}
	exigirObjetoDoSeaweedComBytes(t, chaveAntiga, pngAntigo)
	exigirObjetoDoSeaweedComBytes(t, chaveNova, pngNovo)
}
