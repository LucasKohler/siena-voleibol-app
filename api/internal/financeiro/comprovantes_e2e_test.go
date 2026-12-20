package financeiro_test

// Contrato E2E do comprovante de 5.1 na fronteira real (roteador, sessão,
// PostgreSQL descartável e SeaweedFS local). Complementa a suíte HTTP com o
// que só o storage real sustenta: upload/leitura assinada dos mesmos bytes,
// revisão concorrente com um único vencedor e auditoria, e cancelamento que
// não apaga o histórico do envio. Os fixtures e helpers são os irmãos deste
// pacote (upload_test.go/revisao_test.go); nenhum caso altera seed.sql.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type acessoDoComprovanteE2E struct {
	URL      string `json:"url"`
	ExpiraEm string `json:"expira_em"`
}

type resultadoConcorrenteE2E struct {
	adminID string
	status  int
	corpo   []byte
	erro    error
}

func requisitarCruE2E(
	servidor http.Handler,
	metodo, caminho string,
	corpo []byte,
	cookie *http.Cookie,
) (int, []byte, http.Header, error) {
	req := httptest.NewRequest(metodo, caminho, bytes.NewReader(corpo))
	if len(corpo) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Origin", origemDoTeste)
	req.AddCookie(cookie)
	gravador := httptest.NewRecorder()
	servidor.ServeHTTP(gravador, req)
	resp := gravador.Result()
	defer resp.Body.Close()
	dados, err := io.ReadAll(resp.Body)
	return resp.StatusCode, dados, resp.Header, err
}

func caminhoDoCancelamentoE2E(cobrancaID string) string {
	return "/api/admin/cobrancas/" + cobrancaID + "/cancelar"
}

func caminhoDoAcessoE2E(papel, cobrancaID, envioID string) string {
	if papel == "atleta" {
		return "/api/atleta/cobrancas/" + cobrancaID + "/comprovantes/" + envioID
	}
	return "/api/admin/cobrancas/" + cobrancaID + "/comprovantes/" + envioID
}

func exigirAcessoAssinadoE2E(
	t *testing.T,
	a *ambienteDoUploadReal,
	papel, cobrancaID, envioID string,
	cookie *http.Cookie,
	esperado []byte,
) {
	t.Helper()

	status, corpo, headers, err := requisitarCruE2E(
		a.servidor, http.MethodGet, caminhoDoAcessoE2E(papel, cobrancaID, envioID), nil, cookie,
	)
	if err != nil {
		t.Fatalf("ler a resposta do acesso %s: %v", papel, err)
	}
	if status != http.StatusOK {
		t.Fatalf("acesso %s = %d, quer 200 (corpo: %s)", papel, status, corpo)
	}
	if got := headers.Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control do acesso %s = %q, quer no-store", papel, got)
	}
	var acesso acessoDoComprovanteE2E
	if err := json.Unmarshal(corpo, &acesso); err != nil {
		t.Fatalf("acesso %s não é JSON: %v (%s)", papel, err, corpo)
	}
	if acesso.URL == "" || acesso.ExpiraEm == "" {
		t.Fatalf("acesso %s incompleto: %+v", papel, acesso)
	}
	if !strings.Contains(acesso.URL, "X-Amz-Signature=") || !strings.Contains(acesso.URL, "X-Amz-Expires=300") {
		t.Fatalf("URL assinada do acesso %s fora do contrato: %s", papel, acesso.URL)
	}
	resposta, err := http.Get(acesso.URL)
	if err != nil {
		t.Fatalf("GET da URL assinada do acesso %s: %v", papel, err)
	}
	defer resposta.Body.Close()
	lido, err := io.ReadAll(resposta.Body)
	if err != nil {
		t.Fatalf("ler os bytes do acesso %s: %v", papel, err)
	}
	if resposta.StatusCode != http.StatusOK || !bytes.Equal(lido, esperado) {
		t.Fatalf("bytes do acesso %s = %d/%d, quer 200/%d", papel, resposta.StatusCode, len(lido), len(esperado))
	}
}

func TestComprovantesE2ERevisaoConcorrenteUmaDecisaoUmaAuditoria(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)

	atleta := a.criarAtletaDoUploadReal(t, "comprovantes.e2e.autor@siena.invalid")
	adminConfirmacao := criarContaDaRevisaoReal(t, a.pool, "comprovantes.e2e.confirmar@siena.invalid", "admin", "active")
	adminRecusa := criarContaDaRevisaoReal(t, a.pool, "comprovantes.e2e.recusar@siena.invalid", "admin", "active")
	definirEscopoDaRevisaoReal(t, a.pool, adminConfirmacao.ID, []string{"fem_base"})
	definirEscopoDaRevisaoReal(t, a.pool, adminRecusa.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieConfirmacao := a.abrirSessao(t, adminConfirmacao)
	cookieRecusa := a.abrirSessao(t, adminRecusa)

	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)
	antes := listarChavesDoSeaweed(t)
	png := pngDoUploadReal(t, 512)
	status, corpo := a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante.pdf", "application/pdf", png)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioID := idDoEnvioDaRevisaoReal(t, corpo)
	novas := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o upload criou %d objeto(s), quer 1: %v", len(novas), novas)
	}
	registrarLimpezaDoSeaweed(t, novas[0])
	exigirObjetoDoSeaweedComBytes(t, novas[0], png)

	exigirAcessoAssinadoE2E(t, a, "atleta", cobrancaID, envioID, cookieAtleta, png)
	exigirAcessoAssinadoE2E(t, a, "admin", cobrancaID, envioID, cookieRecusa, png)

	inicio := time.Now().UTC()
	resultados := make(chan resultadoConcorrenteE2E, 2)
	largada := make(chan struct{})
	var espera sync.WaitGroup
	for _, caso := range []struct {
		adminID string
		cookie  *http.Cookie
		caminho string
	}{
		{adminConfirmacao.ID, cookieConfirmacao, caminhoConfirmarDaRevisaoReal(cobrancaID, envioID)},
		{adminRecusa.ID, cookieRecusa, caminhoRecusarDaRevisaoReal(cobrancaID, envioID)},
	} {
		espera.Add(1)
		go func(adminID string, cookie *http.Cookie, caminho string) {
			defer espera.Done()
			<-largada
			status, corpo, _, err := requisitarCruE2E(a.servidor, http.MethodPost, caminho, []byte("{}"), cookie)
			resultados <- resultadoConcorrenteE2E{adminID: adminID, status: status, corpo: corpo, erro: err}
		}(caso.adminID, caso.cookie, caso.caminho)
	}
	close(largada)
	espera.Wait()
	close(resultados)
	fim := time.Now().UTC()

	var vencedor, perdedor resultadoConcorrenteE2E
	for resultado := range resultados {
		if resultado.erro != nil {
			t.Fatalf("decisão concorrente: %v", resultado.erro)
		}
		switch resultado.status {
		case http.StatusOK:
			if vencedor.adminID != "" {
				t.Fatalf("duas decisões 200 na mesma revisão: %+v e %+v", vencedor, resultado)
			}
			vencedor = resultado
		case http.StatusConflict:
			perdedor = resultado
		default:
			t.Fatalf("decisão concorrente inesperada = %d (%s)", resultado.status, resultado.corpo)
		}
	}
	if vencedor.adminID == "" || perdedor.adminID == "" {
		t.Fatalf("concorrência sem um vencedor e um conflito: vencedor=%+v perdedor=%+v", vencedor, perdedor)
	}
	var decisao decisaoDaRevisaoReal
	if err := json.Unmarshal(vencedor.corpo, &decisao); err != nil {
		t.Fatalf("decisão vencedora não é JSON: %v (%s)", err, vencedor.corpo)
	}
	estadoPersistido := a.statusDaCobrancaDoUploadReal(t, cobrancaID)
	if decisao.Resultado == "confirmed" {
		if estadoPersistido != "paid" || decisao.Estado != "paid" {
			t.Fatalf("confirmação vencedora deixou estado %q/%q, quer paid", estadoPersistido, decisao.Estado)
		}
	} else if decisao.Resultado == "rejected" {
		if estadoPersistido != "open" || decisao.Estado != "open" {
			t.Fatalf("recusa vencedora deixou estado %q/%q, quer open", estadoPersistido, decisao.Estado)
		}
	} else {
		t.Fatalf("resultado vencedor inesperado: %q", decisao.Resultado)
	}
	exigirAuditoriaDaRevisaoReal(t, a.pool, envioID, vencedor.adminID, decisao.Resultado, inicio, fim)
	if bytes.Contains(perdedor.corpo, []byte(perdedor.adminID)) {
		t.Fatalf("o perdedor deixou a própria autoria na resposta: %s", perdedor.corpo)
	}

	statusFila, corpoFila := buscarFilaDaRevisaoReal(t, a, "fem_base", cookieConfirmacao)
	if statusFila != http.StatusOK {
		t.Fatalf("fila depois da disputa = %d, quer 200 (%s)", statusFila, corpoFila)
	}
	if pares := idsDaFilaDaRevisaoReal(t, corpoFila); len(pares) != 0 {
		t.Fatalf("fila depois da disputa = %v, quer vazia", pares)
	}
	exigirAcessoAssinadoE2E(t, a, "atleta", cobrancaID, envioID, cookieAtleta, png)

	// A recusa deixa a cobrança reaberta; cancelar preserva o histórico e não
	// deixa um novo envio pendente para a verificação da massa.
	if estadoPersistido == "open" {
		status, corpo, _, err := requisitarCruE2E(
			a.servidor, http.MethodPost, caminhoDoCancelamentoE2E(cobrancaID),
			[]byte(`{"motivo":"Encerramento sintético da concorrência 5.1"}`), cookieConfirmacao,
		)
		if err != nil || status != http.StatusOK {
			t.Fatalf("cancelamento de limpeza = %d/%v, quer 200 (%s)", status, err, corpo)
		}
	}
}

func lerLinhaDoCancelamentoE2E(t *testing.T, pool *pgxpool.Pool, cobrancaID string) (string, sql.NullString, sql.NullString, sql.NullTime) {
	t.Helper()
	var status string
	var motivo, autor sql.NullString
	var em sql.NullTime
	if err := pool.QueryRow(t.Context(), `
SELECT status, cancellation_reason, cancelled_by::text, cancelled_at
FROM charges WHERE id = $1::uuid`, cobrancaID).Scan(&status, &motivo, &autor, &em); err != nil {
		t.Fatalf("ler cancelamento persistido: %v", err)
	}
	return status, motivo, autor, em
}

func TestComprovantesE2ECancelamentoEmAnaliseNaoGravaEAposRecusaAudita(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)

	atleta := a.criarAtletaDoUploadReal(t, "comprovantes.e2e.cancelar.autor@siena.invalid")
	admin := criarContaDaRevisaoReal(t, a.pool, "comprovantes.e2e.cancelar.admin@siena.invalid", "admin", "active")
	definirEscopoDaRevisaoReal(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)

	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)
	antes := listarChavesDoSeaweed(t)
	pdf := pngDoUploadReal(t, 0)
	status, corpo := a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante.png", "image/png", pdf)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioID := idDoEnvioDaRevisaoReal(t, corpo)
	novas := novasChavesDoSeaweed(antes, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o upload criou %d objeto(s), quer 1: %v", len(novas), novas)
	}
	registrarLimpezaDoSeaweed(t, novas[0])

	status, corpo, _, err := requisitarCruE2E(
		a.servidor, http.MethodPost, caminhoDoCancelamentoE2E(cobrancaID),
		[]byte(`{"motivo":"Não pode cancelar em análise"}`), cookieAdmin,
	)
	if err != nil || status != http.StatusConflict {
		t.Fatalf("cancelar em análise = %d/%v, quer 409 (%s)", status, err, corpo)
	}
	estado, motivo, autor, em := lerLinhaDoCancelamentoE2E(t, a.pool, cobrancaID)
	if estado != "receipt_under_review" || motivo.Valid || autor.Valid || em.Valid {
		t.Fatalf("cancelamento em análise deixou rastro: estado=%q motivo=%v autor=%v em=%v", estado, motivo, autor, em)
	}
	exigirAcessoAssinadoE2E(t, a, "atleta", cobrancaID, envioID, cookieAtleta, pdf)

	statusDecisao, corpoDecisao := executarDecisaoDaRevisaoReal(t, a, caminhoRecusarDaRevisaoReal(cobrancaID, envioID), cookieAdmin)
	exigirDecisaoDaRevisaoReal(t, statusDecisao, corpoDecisao, cobrancaID, envioID, "fem_base", "open", "rejected", admin.ID, time.Now().UTC().Add(-time.Minute), time.Now().UTC().Add(time.Minute))
	auditoria := lerAuditoriaDaRevisaoReal(t, a.pool, envioID)
	if auditoria.Resultado.String != "rejected" || auditoria.RevisadoPor.String != admin.ID {
		t.Fatalf("auditoria da recusa = %+v, quer rejected por %s", auditoria, admin.ID)
	}

	status, corpo, _, err = requisitarCruE2E(
		a.servidor, http.MethodPost, caminhoDoCancelamentoE2E(cobrancaID),
		[]byte(`{"motivo":"Cancelamento sintético após recusa"}`), cookieAdmin,
	)
	if err != nil || status != http.StatusOK {
		t.Fatalf("cancelar após recusa = %d/%v, quer 200 (%s)", status, err, corpo)
	}
	estado, motivo, autor, em = lerLinhaDoCancelamentoE2E(t, a.pool, cobrancaID)
	if estado != "cancelled" || motivo.String != "Cancelamento sintético após recusa" || autor.String != admin.ID || !em.Valid {
		t.Fatalf("cancelamento pós-recusa = estado %q motivo %q autor %q em %v", estado, motivo.String, autor.String, em)
	}
	if depois := lerAuditoriaDaRevisaoReal(t, a.pool, envioID); depois.Resultado.String != "rejected" || depois.RevisadoPor.String != admin.ID {
		t.Fatalf("o cancelamento alterou a auditoria da recusa: %+v", depois)
	}
	exigirAcessoAssinadoE2E(t, a, "admin", cobrancaID, envioID, cookieAdmin, pdf)
}
