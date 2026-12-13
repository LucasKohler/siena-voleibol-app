package httpapi_test

// Testes do cancelamento auditável de cobranças (change financeiro-pix,
// tarefa 2.11; cenários "Cancelar uma cobrança", "Corrigir valor ou
// vencimento" e a metade de cancelamento de "Bloquear transição
// incompatível" do Requirement "Atraso, cancelamento e imutabilidade"
// da spec financeiro-pix, desenho D4). O roteador é o real
// (NovoRoteadorComSessao, sessão de teste, PostgreSQL descartável,
// falso S3 de comprovante_upload_test.go), reutilizando as fixtures
// congeladas de cobrancas_test.go (ambiente, contas, atletas, escopo
// financeiro), de comprovante_upload_test.go (upload real pela rota de
// 2.6, PDF de fixture) e de revisao_comprovante_test.go (fila de B06,
// confirmar/recusar reais de 2.10 e leitura das auditorias por envio).
// Nenhum arquivo congelado é alterado por este arquivo.
//
// CONTRATO CONGELADO, esperado da implementação (2.12). Este arquivo
// compila contra a base atual (nenhum pacote nem símbolo de produção
// novo é importado ou referenciado) e falha pelo comportamento ausente:
// a rota de cancelamento ainda não existe, então a primeira asserção de
// sucesso de cada teste (o cancelamento baseline ou o primeiro
// cancelamento do cenário) cai no 404 do roteador — vermelho funcional,
// sem skip como prova e sem símbolo inexistente. Os casos 403/409/400
// ficam depois de um sucesso do mesmo teste de propósito: provada a
// rota, o código deles é decisão de autorização/estado, nunca a ausência
// do recurso. Este arquivo também NÃO referencia o processamento de
// vencimentos de vencimento_test.go (pacote financeiro_test, símbolo
// novo do job): as cobranças overdue dos fixtures nascem já overdue pelo
// INSERT direto, como nos fixtures de acesso/revisão anteriores. Por
// isso `go test ./internal/httpapi -run Cancelamento` reproduz este
// vermelho isoladamente, sem tocar produção e sem depender daquele
// símbolo.
//
//	Rota (privada, Cache-Control: no-store, como as demais mutações):
//	  POST /api/admin/cobrancas/{id}/cancelar
//	    O verbo estende o namespace do admin das cobranças
//	    (/api/admin/cobrancas de B07, /confirmar e /recusar de B06):
//	    {id} é a cobrança (charges.id). É mutação: Origin do app
//	    (protegerOrigem) + sessão + ExigirAdmin, com o serviço
//	    revalidando dentro da transação, sob trava FOR UPDATE da
//	    cobrança, conta, papel, status, versão da sessão e escopo
//	    financeiro da categoria da cobrança — o mesmo validador de
//	    B07/B06: finance_category_ids NULL (admin global) ou lista
//	    contendo a categoria autoriza; qualquer outra lista (inclusive
//	    a vazia) nega. Coach e o vínculo de comissão em category_staff
//	    jamais concedem escopo financeiro.
//	    Corpo fechado (DisallowUnknownFields, um objeto só):
//	      {"motivo":"<texto>"}
//	    O motivo é OBRIGATÓRIO: ausente, null, número, vazio ou só com
//	    espaços é 400. Ele é aparado nas pontas (TrimSpace) antes de
//	    gravar e de responder; o miolo é preservado. Campo estranho ao
//	    corpo é 400 antes de qualquer gravação — em especial forjar
//	    cancelado_por (a autoria jamais vem do cliente) e tentar editar
//	    valor_centavos ou vencimento (imutabilidade: para corrigir, o
//	    admin cancela a original e publica outra pelo B07).
//	    Sucesso: 200, objeto direto EXATO com seis campos:
//	      {"id":"<uuid da cobrança>","categoria":"fem_base",
//	       "estado":"cancelled",
//	       "motivo":"<motivo aparado>",
//	       "cancelado_por":"<uuid do admin>",
//	       "cancelado_em":"<RFC3339>"}
//	    Só cobranças open ou overdue são canceláveis: a resposta traz
//	    a auditoria gravada (cancelado_por é sempre o admin da sessão
//	    revalidado, nunca um valor do corpo).
//	erros no envelope único da API:
//	  401 unauthorized      sem sessão válida, ou versão da sessão
//	                        avançada depois do cookie (a cada pedido)
//	  403 forbidden         Origin ausente/alheia (mutação), papel ou
//	                        status fora de admin ativo (atleta, coach
//	                        com ou sem vínculo, admin pendente) ou
//	                        admin ativo fora do escopo financeiro da
//	                        categoria da cobrança
//	  400 invalid_request   corpo que não é o {"motivo"} fechado
//	                        (vazio, malformado, campo desconhecido,
//	                        motivo ausente/null/não-string/em branco,
//	                        JSON extra depois do objeto)
//	  404 not_found         cobrança inexistente ou id malformado
//	  409 conflict          estado incompatível: receipt_under_review,
//	                        paid ou já cancelled, e o perdedor de uma
//	                        disputa concorrente (cancelar×cancelar,
//	                        cancelar×enviar)
//	  500 internal          falha de banco (nada parcial fica)
//
//	Persistência esperada (migração de 2.12, nomes do banco):
//
//	charges ganha a auditoria do cancelamento:
//	  cancellation_reason text NULL
//	    CHECK (cancellation_reason IS NULL OR btrim(cancellation_reason) <> '')
//	  cancelled_by   uuid NULL REFERENCES users(id)
//	  cancelled_at   timestamptz NULL
//	Invariantes: cobrança não cancelada tem os três NULL; cancelada
//	tem os três preenchidos na mesma transação da transição para
//	cancelled (motivo aparado, autor da sessão, horário do banco
//	devolvido na resposta). A linha permanece consultável (cancelar
//	não apaga), com categoria, título, atleta, valor em centavos e
//	vencimento intactos. Cancelar não toca envios nem objetos: a
//	fila de B06 segue com os pendentes das outras cobranças, o
//	histórico de envios recusados e os arquivos continuam guardados,
//	e a cobrança cancelada sai do fluxo de pagamento (um envio novo
//	sobre ela é o 409 já congelado em comprovante_upload_test.go).
//
//	Contrato mínimo de serviço derivado para 2.12 (convenção dos
//	handlers de revisão, sem prescrever além disto):
//
//	  type Cancelamento struct {
//	      ID string `json:"id"`; Categoria string `json:"categoria"`
//	      Estado string `json:"estado"`; Motivo string `json:"motivo"`
//	      CanceladoPor string `json:"cancelado_por"`
//	      CanceladoEm time.Time `json:"cancelado_em"`
//	  }
//	  func (s *Servico) CancelarCobranca(ctx context.Context,
//	      adminID string, versaoDaSessao int,
//	      cobrancaID string, motivo string) (Cancelamento, error)
//	  Erros: ErrSessaoRevogada → 401, ErrPapelNaoAutorizado → 403,
//	  ErrValidacao → 400 (motivo em branco), uma nova
//	  ErrCobrancaNaoEncontrada → 404 e uma nova
//	  ErrCancelamentoConflito → 409, mapeadas como falhaDaRevisao.
//	  A transação trava a cobrança FOR UPDATE, revalida o admin pela
//	  guarda financeira existente, exige o estado open/overdue e grava
//	  auditoria e transição juntas, tudo ou nada.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// caminhoDoCancelamentoDaCobranca monta a ação de cancelar uma cobrança.
func caminhoDoCancelamentoDaCobranca(cobrancaID string) string {
	return "/api/admin/cobrancas/" + cobrancaID + "/cancelar"
}

// escritaDoCancelamento é o corpo fechado do cancelamento: só o motivo.
type escritaDoCancelamento struct {
	Motivo string `json:"motivo"`
}

// cancelamentoNaApi é a resposta exata do cancelamento bem-sucedido.
type cancelamentoNaApi struct {
	ID           string `json:"id"`
	Categoria    string `json:"categoria"`
	Estado       string `json:"estado"`
	Motivo       string `json:"motivo"`
	CanceladoPor string `json:"cancelado_por"`
	CanceladoEm  string `json:"cancelado_em"`
}

// linhaDaCobrancaDoCancelamento é a cobrança lida direto de charges já
// com as colunas de auditoria do cancelamento que a migração de 2.12
// cria. Só é lida depois de um sucesso HTTP do mesmo teste.
type linhaDaCobrancaDoCancelamento struct {
	ID             string
	Categoria      string
	Titulo         string
	ValorCentavos  int64
	Vencimento     string
	AtletaID       string
	Estado         string
	Motivo         sql.NullString
	CanceladoPor   sql.NullString
	CanceladoEm    sql.NullTime
}

// lerLinhaDaCobrancaDoCancelamento lê a cobrança completa, auditoria
// de cancelamento incluída, direto do banco.
func lerLinhaDaCobrancaDoCancelamento(t *testing.T, pool *pgxpool.Pool, cobrancaID string) linhaDaCobrancaDoCancelamento {
	t.Helper()

	var linha linhaDaCobrancaDoCancelamento
	err := pool.QueryRow(t.Context(), `
SELECT id::text, category_id, title, amount_cents, due_date::text, athlete_id::text, status,
       cancellation_reason, cancelled_by::text, cancelled_at
FROM charges
WHERE id = $1::uuid`, cobrancaID).Scan(
		&linha.ID, &linha.Categoria, &linha.Titulo, &linha.ValorCentavos,
		&linha.Vencimento, &linha.AtletaID, &linha.Estado,
		&linha.Motivo, &linha.CanceladoPor, &linha.CanceladoEm)
	if err != nil {
		t.Fatalf("ler a cobrança persistida %q: %v", cobrancaID, err)
	}
	return linha
}

// lerFixosDaCobrancaDoCancelamento lê só as colunas que já existem
// (id, categoria, título, valor, vencimento, atleta, estado) para o
// retrato de antes do primeiro cancelamento bem-sucedido.
func lerFixosDaCobrancaDoCancelamento(t *testing.T, pool *pgxpool.Pool, cobrancaID string) linhaDeCobrancaPersistida {
	t.Helper()

	var linha linhaDeCobrancaPersistida
	err := pool.QueryRow(t.Context(), `
SELECT id::text, category_id, title, amount_cents, due_date::text, athlete_id::text, status
FROM charges
WHERE id = $1::uuid`, cobrancaID).Scan(
		&linha.ID, &linha.Categoria, &linha.Titulo, &linha.ValorCentavos,
		&linha.Vencimento, &linha.AtletaID, &linha.Estado)
	if err != nil {
		t.Fatalf("ler os dados fixos da cobrança %q: %v", cobrancaID, err)
	}
	return linha
}

// exigirFixosPreservadosDoCancelamento confere que um cancelamento (ou
// uma tentativa negada dele) não tocou categoria, título, valor em
// centavos nem vencimento — a imutabilidade da cobrança publicada.
func exigirFixosPreservadosDoCancelamento(
	t *testing.T,
	antes linhaDeCobrancaPersistida,
	depois linhaDaCobrancaDoCancelamento,
) {
	t.Helper()

	if depois.ID != antes.ID || depois.Categoria != antes.Categoria ||
		depois.Titulo != antes.Titulo || depois.ValorCentavos != antes.ValorCentavos ||
		depois.Vencimento != antes.Vencimento || depois.AtletaID != antes.AtletaID {
		t.Errorf("dados fixos da cobrança mudaram no cancelamento:\nantes  = %+v\ndepois  = %+v", antes, depois)
	}
}

// exigirLinhaDoCancelamentoIgual confere que duas leituras completas
// da mesma cobrança são idênticas, auditoria de cancelamento incluída
// (instantes pela igualdade de instante, não pela representação).
func exigirLinhaDoCancelamentoIgual(
	t *testing.T,
	antes, depois linhaDaCobrancaDoCancelamento,
) {
	t.Helper()

	if antes.ID != depois.ID || antes.Categoria != depois.Categoria ||
		antes.Titulo != depois.Titulo || antes.ValorCentavos != depois.ValorCentavos ||
		antes.Vencimento != depois.Vencimento || antes.AtletaID != depois.AtletaID ||
		antes.Estado != depois.Estado || antes.Motivo != depois.Motivo ||
		antes.CanceladoPor != depois.CanceladoPor ||
		antes.CanceladoEm.Valid != depois.CanceladoEm.Valid ||
		(antes.CanceladoEm.Valid && !antes.CanceladoEm.Time.Equal(depois.CanceladoEm.Time)) {
		t.Errorf("a cobrança mudou na tentativa sem efeito:\nantes  = %+v\ndepois = %+v", antes, depois)
	}
}

// exigirSemAuditoriaDeCancelamento confere que a cobrança nunca foi
// cancelada: motivo, autor e horário nascem NULL.
func exigirSemAuditoriaDeCancelamento(t *testing.T, linha linhaDaCobrancaDoCancelamento) {
	t.Helper()

	if linha.Motivo.Valid || linha.CanceladoPor.Valid || linha.CanceladoEm.Valid {
		t.Errorf("cobrança %q deveria ter a auditoria de cancelamento toda NULL, veio motivo=%v por=%v em=%v",
			linha.ID, linha.Motivo, linha.CanceladoPor, linha.CanceladoEm)
	}
}

// exigirCancelamentoPersistido confere a auditoria gravada da cobrança
// cancelada: motivo aparado, autor e horário dentro da janela do
// pedido. Devolve a linha para comparações de "sem mudança".
func exigirCancelamentoPersistido(
	t *testing.T,
	pool *pgxpool.Pool,
	cobrancaID, motivo, adminID string,
	inicio, fim time.Time,
) linhaDaCobrancaDoCancelamento {
	t.Helper()

	linha := lerLinhaDaCobrancaDoCancelamento(t, pool, cobrancaID)
	if linha.Estado != "cancelled" {
		t.Errorf("estado persistido = %q, quer cancelled", linha.Estado)
	}
	if !linha.Motivo.Valid || linha.Motivo.String != motivo {
		t.Errorf("cancellation_reason persistido = %v, quer %q", linha.Motivo, motivo)
	}
	if !linha.CanceladoPor.Valid || linha.CanceladoPor.String != adminID {
		t.Errorf("cancelled_by persistido = %v, quer o admin %q", linha.CanceladoPor, adminID)
	}
	if !linha.CanceladoEm.Valid || linha.CanceladoEm.Time.IsZero() {
		t.Fatalf("cancelled_at persistido = %v, quer o instante do cancelamento", linha.CanceladoEm)
	}
	if linha.CanceladoEm.Time.Before(inicio.Add(-5*time.Second)) ||
		linha.CanceladoEm.Time.After(fim.Add(5*time.Second)) {
		t.Errorf("cancelled_at = %v, fora da janela do pedido [%v, %v]",
			linha.CanceladoEm.Time, inicio, fim)
	}
	return linha
}

// requisitarCancelamentoDoCancelamento envia {"motivo": ...} com a
// Origin e o cookie indicados, como o B06 faria.
func requisitarCancelamentoDoCancelamento(
	t *testing.T,
	a *ambienteDeCobrancas,
	cobrancaID, origem string,
	cookie *http.Cookie,
	motivo string,
) *http.Response {
	t.Helper()

	return requisitarTreino(t, a.servidor, http.MethodPost,
		caminhoDoCancelamentoDaCobranca(cobrancaID),
		escritaDoCancelamento{Motivo: motivo}, origem, cookie, nil)
}

// requisitarCancelamentoCruDoCancelamento envia um corpo literal
// (malformado, campo desconhecido, motivo não-string, JSON extra)
// que a escrita tipada não representaria.
func requisitarCancelamentoCruDoCancelamento(
	t *testing.T,
	a *ambienteDeCobrancas,
	cobrancaID string,
	corpo []byte,
	origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, caminhoDoCancelamentoDaCobranca(cobrancaID), bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, a.servidor, req, cookie)
}

// exigirCancelamentoAceito aceita só o 200 com o objeto exato do
// cancelamento: cobrança e categoria do caminho, estado cancelled, o
// motivo aparado esperado e a autoria/horário do admin na janela.
func exigirCancelamentoAceito(
	t *testing.T,
	resp *http.Response,
	cobrancaID, categoria, motivo, adminID string,
	inicio, fim time.Time,
) cancelamentoNaApi {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo, "id", "categoria", "estado", "motivo", "cancelado_por", "cancelado_em")

	cancelamento := decodificarCorpo[cancelamentoNaApi](t, corpo)
	exigirUUIDDeCobranca(t, cancelamento.ID)
	if cancelamento.ID != cobrancaID {
		t.Errorf("id do cancelamento = %q, quer a cobrança do caminho %q", cancelamento.ID, cobrancaID)
	}
	if cancelamento.Categoria != categoria {
		t.Errorf("categoria do cancelamento = %q, quer %q", cancelamento.Categoria, categoria)
	}
	if cancelamento.Estado != "cancelled" {
		t.Errorf("estado do cancelamento = %q, quer cancelled", cancelamento.Estado)
	}
	if cancelamento.Motivo != motivo {
		t.Errorf("motivo da resposta = %q, quer o motivo aparado %q", cancelamento.Motivo, motivo)
	}
	if cancelamento.CanceladoPor != adminID {
		t.Errorf("cancelado_por da resposta = %q, quer o admin %q", cancelamento.CanceladoPor, adminID)
	}
	canceladoEm, err := time.Parse(time.RFC3339Nano, cancelamento.CanceladoEm)
	if err != nil {
		t.Fatalf("cancelado_em = %q não é RFC3339: %v", cancelamento.CanceladoEm, err)
	}
	if canceladoEm.Before(inicio.Add(-5*time.Second)) || canceladoEm.After(fim.Add(5*time.Second)) {
		t.Errorf("cancelado_em = %v, fora da janela do pedido [%v, %v]", canceladoEm, inicio, fim)
	}
	return cancelamento
}

// executarCancelamentoDoCancelamento cancela como o admin indicado
// faria e devolve a resposta conferida e a janela do pedido. O motivo
// enviado pode vir com espaços nas pontas; o esperado é já o aparado.
func executarCancelamentoDoCancelamento(
	t *testing.T,
	a *ambienteDeCobrancas,
	cookie *http.Cookie,
	cobrancaID, categoria, motivoEnviado, motivoEsperado, adminID string,
) (cancelamentoNaApi, time.Time, time.Time) {
	t.Helper()

	inicio := time.Now().UTC()
	resp := requisitarCancelamentoDoCancelamento(t, a, cobrancaID, origemDaWeb, cookie, motivoEnviado)
	fim := time.Now().UTC()
	cancelamento := exigirCancelamentoAceito(t, resp, cobrancaID, categoria, motivoEsperado, adminID, inicio, fim)
	return cancelamento, inicio, fim
}

// exigirErroDoCancelamento confere status, cache privado e código
// exatos no envelope único, como as demais suítes do financeiro.
func exigirErroDoCancelamento(t *testing.T, resp *http.Response, status int, codigo string) {
	t.Helper()
	exigirErroDeCobranca(t, resp, status, codigo)
}

// cancelarSacrificioDoCancelamento cancela uma cobrança descartável
// só para provar a rota (e, com ela, as colunas de auditoria) antes
// de qualquer leitura das colunas novas ou negativa valer.
func cancelarSacrificioDoCancelamento(
	t *testing.T,
	a *ambienteDeCobrancas,
	cookie *http.Cookie,
	atletaID, categoria, adminID string,
) string {
	t.Helper()

	sacrificioID := inserirCobrancaDoComprovante(t, a.pool, atletaID, categoria, "open")
	_, inicio, fim := executarCancelamentoDoCancelamento(t, a, cookie, sacrificioID, categoria,
		"Cancelamento baseline do teste", "Cancelamento baseline do teste", adminID)
	exigirCancelamentoPersistido(t, a.pool, sacrificioID,
		"Cancelamento baseline do teste", adminID, inicio, fim)
	return sacrificioID
}

// TestCancelamentoCobrancaAbertaEAtrasadaAuditaEPreservaValorEVencimento
// cobre "Cancelar uma cobrança" nas duas portas: a Em aberto e a
// Atrasada ficam Canceladas com motivo aparado, autor e horário
// persistidos e devolvidos, valor e vencimento intactos, a linha
// segue consultável no banco, um envio novo sobre a cancelada é 409
// sem objeto, e cancelar de novo é 409 que não sobrescreve nada.
func TestCancelamentoCobrancaAbertaEAtrasadaAuditaEPreservaValorEVencimento(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "cancelamento.portas.atleta@siena.invalid", "Atleta das Portas", "fem_base", "active")
	adminEscopo := a.criarContaDeCobranca(t, "cancelamento.portas.escopo@siena.invalid", "admin", "active")
	adminGlobal := a.criarContaDeCobranca(t, "cancelamento.portas.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminEscopo.ID, []string{"fem_base"})
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieEscopo := a.abrirSessao(t, adminEscopo)
	cookieGlobal := a.abrirSessao(t, adminGlobal)

	abertaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	atrasadaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "overdue")
	fixosAberta := lerFixosDaCobrancaDoCancelamento(t, a.pool, abertaID)
	fixosAtrasada := lerFixosDaCobrancaDoCancelamento(t, a.pool, atrasadaID)

	// A baseline é o próprio cenário: sem a rota, o teste cai aqui.
	motivoBruto := "  Emissão duplicada da mensalidade  "
	motivoAparado := "Emissão duplicada da mensalidade"
	cancelamento, inicio, fim := executarCancelamentoDoCancelamento(t, a, cookieEscopo, abertaID, "fem_base",
		motivoBruto, motivoAparado, adminEscopo.ID)
	linha := exigirCancelamentoPersistido(t, a.pool, abertaID, motivoAparado, adminEscopo.ID, inicio, fim)
	exigirFixosPreservadosDoCancelamento(t, fixosAberta, linha)
	if canceladoEm, err := time.Parse(time.RFC3339Nano, cancelamento.CanceladoEm); err != nil {
		t.Fatalf("cancelado_em %q não é RFC3339: %v", cancelamento.CanceladoEm, err)
	} else if delta := canceladoEm.Sub(linha.CanceladoEm.Time); delta < -time.Second || delta > time.Second {
		t.Errorf("cancelado_em da resposta (%v) e cancelled_at persistido (%v) divergem", canceladoEm, linha.CanceladoEm.Time)
	}

	// Cancelada, a cobrança deixa de aceitar pagamento pelo fluxo:
	// o envio é 409 e nenhum objeto fica retido.
	respEnvio := enviarArquivoDoComprovante(t, a.servidor, abertaID,
		brutoDoComprovante{"comprovante.pdf", "application/pdf", pdfDoComprovante("POS-CANCELAMENTO", 0)},
		origemDaWeb, cookieAtleta)
	exigirErroDoComprovante(t, respEnvio, http.StatusConflict, "conflict")
	if objetos := falso.objetosDoFalso(); len(objetos) != 0 {
		t.Fatalf("o envio sobre a cancelada reteve %d objeto(s), quer 0", len(objetos))
	}

	// A Atrasada cancela pelo admin global, com a própria autoria —
	// e os dados fixos das duas ficam intactos.
	_, inicioAtrasada, fimAtrasada := executarCancelamentoDoCancelamento(t, a, cookieGlobal, atrasadaID, "fem_base",
		" Atleta desligada do clube ", "Atleta desligada do clube", adminGlobal.ID)
	linhaAtrasada := exigirCancelamentoPersistido(t, a.pool, atrasadaID,
		"Atleta desligada do clube", adminGlobal.ID, inicioAtrasada, fimAtrasada)
	exigirFixosPreservadosDoCancelamento(t, fixosAtrasada, linhaAtrasada)

	// Cancelar a já cancelada é 409 sem efeito: motivo, autor e
	// horário do primeiro cancelamento ficam, mesmo com outro admin.
	exigirErroDoCancelamento(t,
		requisitarCancelamentoDoCancelamento(t, a, abertaID, origemDaWeb, cookieGlobal, "Outro motivo qualquer"),
		http.StatusConflict, "conflict")
	exigirLinhaDoCancelamentoIgual(t, linha, lerLinhaDaCobrancaDoCancelamento(t, a.pool, abertaID))
}

// TestCancelamentoEmAnaliseEPagaNegadosPreservaFilaArquivosEHistorico
// cobre a metade negada do cancelamento sobre o fluxo real: cancelar
// em análise e cancelar paga são 409 que não movem cobrança, envio,
// fila nem objeto; e cancelar a cobrança reaberta após uma recusa
// real preserva a auditoria do envio recusado e os dois outros
// arquivos, com a fila alheia intacta.
func TestCancelamentoEmAnaliseEPagaNegadosPreservaFilaArquivosEHistorico(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "cancelamento.negados.atleta@siena.invalid", "Atleta dos Negados", "fem_base", "active")
	admin := a.criarContaDeCobranca(t, "cancelamento.negados.admin@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)

	// Baseline: um cancelamento real prova a rota e as colunas novas.
	cancelarSacrificioDoCancelamento(t, a, cookieAdmin, atleta.ID, "fem_base", admin.ID)

	// Três cobranças sobre os estados do fluxo real de 2.6/2.10.
	analiseID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	pdfAnalise := pdfDoComprovante("CANCELAMENTO-ANALISE", 0)
	envioAnalise := enviarPDFDaRevisao(t, a, analiseID, cookieAtleta, "CANCELAMENTO-ANALISE")

	pagaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	pdfPaga := pdfDoComprovante("CANCELAMENTO-PAGA", 0)
	envioPago := enviarPDFDaRevisao(t, a, pagaID, cookieAtleta, "CANCELAMENTO-PAGA")
	executarConfirmacaoDaRevisao(t, a, cookieAdmin, pagaID, envioPago.ID, "fem_base", admin.ID)

	reabertaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	pdfReaberta := pdfDoComprovante("CANCELAMENTO-REABERTA", 0)
	envioRecusado := enviarPDFDaRevisao(t, a, reabertaID, cookieAtleta, "CANCELAMENTO-REABERTA")
	executarRecusaDaRevisao(t, a, cookieAdmin, reabertaID, envioRecusado.ID, "fem_base", admin.ID)
	exigirStatusDaCobrancaDoComprovante(t, a.pool, reabertaID, "open")

	// Baseline da fila: só o envio em análise está pendente.
	itens, corpoFila := exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieAdmin))
	if len(itens) != 1 || itens[0].ID != envioAnalise.ID {
		t.Fatalf("a fila antes dos cancelamentos negados = %+v, quer só o envio em análise: %s", itens, corpoFila)
	}
	if bytes.Contains(corpoFila, []byte(envioPago.ID)) || bytes.Contains(corpoFila, []byte(envioRecusado.ID)) {
		t.Fatalf("a fila expôs envio já revisado: %s", corpoFila)
	}

	// Cancelar em análise: 409, cobrança sem auditoria de cancelamento,
	// envio ainda pendente e sozinho na fila.
	fixosAnalise := lerFixosDaCobrancaDoCancelamento(t, a.pool, analiseID)
	estadoAnalise := lerEstadoDaRevisao(t, a.pool, analiseID)
	exigirErroDoCancelamento(t,
		requisitarCancelamentoDoCancelamento(t, a, analiseID, origemDaWeb, cookieAdmin, "Motivo que não vale"),
		http.StatusConflict, "conflict")
	depoisAnalise := lerLinhaDaCobrancaDoCancelamento(t, a.pool, analiseID)
	exigirFixosPreservadosDoCancelamento(t, fixosAnalise, depoisAnalise)
	exigirSemAuditoriaDeCancelamento(t, depoisAnalise)
	exigirEstadoDaRevisaoIgual(t, estadoAnalise, lerEstadoDaRevisao(t, a.pool, analiseID))
	exigirEnvioPendenteDaRevisao(t, lerEnvioDaRevisao(t, a.pool, envioAnalise.ID))
	itens, _ = exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieAdmin))
	if len(itens) != 1 || itens[0].ID != envioAnalise.ID {
		t.Fatalf("a fila depois do cancelamento negado = %+v, quer o envio em análise intacto", itens)
	}

	// Cancelar a paga: 409, e a auditoria da confirmação fica como foi.
	fixosPaga := lerFixosDaCobrancaDoCancelamento(t, a.pool, pagaID)
	estadoPago := lerEstadoDaRevisao(t, a.pool, pagaID)
	exigirErroDoCancelamento(t,
		requisitarCancelamentoDoCancelamento(t, a, pagaID, origemDaWeb, cookieAdmin, "Pago mas quero cancelar"),
		http.StatusConflict, "conflict")
	depoisPaga := lerLinhaDaCobrancaDoCancelamento(t, a.pool, pagaID)
	exigirFixosPreservadosDoCancelamento(t, fixosPaga, depoisPaga)
	exigirSemAuditoriaDeCancelamento(t, depoisPaga)
	exigirEstadoDaRevisaoIgual(t, estadoPago, lerEstadoDaRevisao(t, a.pool, pagaID))
	exigirStatusDaCobrancaDoComprovante(t, a.pool, pagaID, "paid")

	// A reaberta pela recusa real cancela: o envio recusado segue com
	// a sua auditoria, a fila da análise alheia não se move e nenhum
	// dos três arquivos é tocado.
	fixosReaberta := lerFixosDaCobrancaDoCancelamento(t, a.pool, reabertaID)
	auditoriaRecusa := lerEnvioDaRevisao(t, a.pool, envioRecusado.ID)
	_, inicioReaberta, fimReaberta := executarCancelamentoDoCancelamento(t, a, cookieAdmin, reabertaID, "fem_base",
		"Comprovante inválido e atleta desligada", "Comprovante inválido e atleta desligada", admin.ID)
	linhaReaberta := exigirCancelamentoPersistido(t, a.pool, reabertaID,
		"Comprovante inválido e atleta desligada", admin.ID, inicioReaberta, fimReaberta)
	exigirFixosPreservadosDoCancelamento(t, fixosReaberta, linhaReaberta)
	exigirMesmoEnvioDaRevisao(t, auditoriaRecusa, lerEnvioDaRevisao(t, a.pool, envioRecusado.ID))

	itens, _ = exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieAdmin))
	if len(itens) != 1 || itens[0].ID != envioAnalise.ID {
		t.Fatalf("a fila depois do cancelamento da reaberta = %+v, quer só o envio em análise", itens)
	}

	esperados := map[string]bool{
		string(pdfAnalise):  true,
		string(pdfPaga):     true,
		string(pdfReaberta): true,
	}
	objetos := falso.objetosDoFalso()
	if len(objetos) != len(esperados) {
		t.Fatalf("o bucket retém %d objeto(s), quer os 3 envios preservados: %v", len(objetos), chavesDoMapa(objetos))
	}
	for chave, conteudo := range objetos {
		if !esperados[string(conteudo)] {
			t.Errorf("o objeto %q não é byte a byte nenhum dos três envios (%d bytes)", chave, len(conteudo))
		}
	}
}

// TestCancelamentoAutorizacaoOrigemSessaoMotivoECorpoSemMudancaNoBanco
// cobre as guardas do cancelamento: sem sessão, sessão revogada,
// papel errado (atleta, coach com vínculo, admin pendente), Origin
// ausente/alheia, escopo financeiro de outra categoria ou vazio,
// motivo ausente/em branco e corpo que não é o {"motivo"} fechado —
// inclusive forjar o autor e tentar editar valor ou vencimento pelo
// corpo. Tudo negado sem mover a cobrança nem o bucket.
func TestCancelamentoAutorizacaoOrigemSessaoMotivoECorpoSemMudancaNoBanco(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "cancelamento.guarda.atleta@siena.invalid", "Atleta da Guarda", "fem_base", "active")
	adminGlobal := a.criarContaDeCobranca(t, "cancelamento.guarda.global@siena.invalid", "admin", "active")
	adminFora := a.criarContaDeCobranca(t, "cancelamento.guarda.fora@siena.invalid", "admin", "active")
	adminVazio := a.criarContaDeCobranca(t, "cancelamento.guarda.vazio@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDeCobranca(t, "cancelamento.guarda.pendente@siena.invalid", "admin", "pending_approval")
	adminRevogado := a.criarContaDeCobranca(t, "cancelamento.guarda.revogado@siena.invalid", "admin", "active")
	coach := a.criarContaDeCobranca(t, "cancelamento.guarda.coach@siena.invalid", "coach", "active")
	// O vínculo de comissão na categoria NÃO concede escopo financeiro.
	criarVinculoDoClube(t, a.pool, "", "fem_base", "Treinadora da Guarda", "Treinadora")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	definirCategoriasFinanceiras(t, a.pool, adminFora.ID, []string{"masc_comp"})
	definirCategoriasFinanceiras(t, a.pool, adminVazio.ID, []string{})
	definirCategoriasFinanceiras(t, a.pool, adminRevogado.ID, nil)

	cookieAtleta := a.abrirSessao(t, atleta)
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieRevogado := a.abrirSessao(t, adminRevogado)
	// A versão da sessão do admin revogado avança depois do cookie: o
	// cancelamento seguinte tem de responder 401 na revalidação.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, adminRevogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética do admin: %v", err)
	}

	// Baseline: um cancelamento real prova a rota e as colunas novas
	// antes de qualquer leitura da auditoria ou negativa valer.
	cancelarSacrificioDoCancelamento(t, a, cookieGlobal, atleta.ID, "fem_base", adminGlobal.ID)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	antes := lerLinhaDaCobrancaDoCancelamento(t, a.pool, cobrancaID)
	exigirSemAuditoriaDeCancelamento(t, antes)

	negados := []struct {
		nome   string
		origem string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem sessão", origemDaWeb, nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta autora", origemDaWeb, cookieAtleta, http.StatusForbidden, "forbidden"},
		{"coach com vínculo", origemDaWeb, a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"admin pendente", origemDaWeb, a.abrirSessao(t, adminPendente), http.StatusForbidden, "forbidden"},
		{"admin de outra categoria", origemDaWeb, a.abrirSessao(t, adminFora), http.StatusForbidden, "forbidden"},
		{"admin com escopo vazio", origemDaWeb, a.abrirSessao(t, adminVazio), http.StatusForbidden, "forbidden"},
		{"admin global com sessão revogada", origemDaWeb, cookieRevogado, http.StatusUnauthorized, "unauthorized"},
		{"admin global sem origem", "", cookieGlobal, http.StatusForbidden, "forbidden"},
		{"admin global origem alheia", "http://malicioso.invalid", cookieGlobal, http.StatusForbidden, "forbidden"},
	}
	for _, caso := range negados {
		t.Run("guarda/"+caso.nome, func(t *testing.T) {
			exigirErroDoCancelamento(t,
				requisitarCancelamentoDoCancelamento(t, a, cobrancaID, caso.origem, caso.cookie, "Motivo válido"),
				caso.status, caso.codigo)
		})
	}

	// O corpo fechado não admite atalhos nem edição disfarçada: o
	// motivo é obrigatório e só ele entra; autor forjado, valor e
	// vencimento novos são campo desconhecido, sempre 400 do admin
	// global autorizado, sem tocar o banco.
	corposInvalidos := []struct {
		nome  string
		corpo string
	}{
		{"motivo ausente", `{}`},
		{"motivo vazio", `{"motivo":""}`},
		{"motivo só com espaços", `{"motivo":"   "}`},
		{"motivo null", `{"motivo":null}`},
		{"motivo número", `{"motivo":123}`},
		{"corpo vazio", ``},
		{"JSON malformado", `{"motivo":`},
		{"campo desconhecido forjando o autor", `{"motivo":"Motivo válido","cancelado_por":"` + adminFora.ID + `"}`},
		{"tentativa de editar o valor", `{"motivo":"Motivo válido","valor_centavos":1}`},
		{"tentativa de editar o vencimento", `{"motivo":"Motivo válido","vencimento":"2027-01-01"}`},
		{"tentativa de editar o título", `{"motivo":"Motivo válido","titulo":"Outro título"}`},
		{"JSON extra depois do objeto", `{"motivo":"Motivo válido"} {}`},
	}
	for _, caso := range corposInvalidos {
		t.Run("corpo/"+caso.nome, func(t *testing.T) {
			exigirErroDoCancelamento(t,
				requisitarCancelamentoCruDoCancelamento(t, a, cobrancaID, []byte(caso.corpo), origemDaWeb, cookieGlobal),
				http.StatusBadRequest, "invalid_request")
		})
	}

	// Endereços que não resolvem são o mesmo 404 do financeiro.
	naoEncontrados := []struct {
		nome string
		id   string
	}{
		{"cobrança inexistente", uuidInexistenteDaCobranca},
		{"cobrança malformada", "nao-e-uuid"},
	}
	for _, caso := range naoEncontrados {
		t.Run("não encontrado/"+caso.nome, func(t *testing.T) {
			exigirErroDoCancelamento(t,
				requisitarCancelamentoDoCancelamento(t, a, caso.id, origemDaWeb, cookieGlobal, "Motivo válido"),
				http.StatusNotFound, "not_found")
		})
	}

	// Nada se moveu: cobrança aberta, sem auditoria, nenhum objeto.
	exigirLinhaDoCancelamentoIgual(t, antes, lerLinhaDaCobrancaDoCancelamento(t, a.pool, cobrancaID))
	if objetos := falso.objetosDoFalso(); len(objetos) != 0 {
		t.Fatalf("as negativas de cancelamento reteram %d objeto(s), quer 0", len(objetos))
	}
}

// resultadoDoCancelamentoConcorrente carrega a resposta de um
// goroutine do teste de concorrência entre cancelamentos.
type resultadoDoCancelamentoConcorrente struct {
	adminID string
	motivo  string
	status  int
	corpo   []byte
}

// resultadoDaDisputaCancelamentoEnvio carrega um lado da disputa
// cancelar×enviar: qual ação foi e o que a API respondeu.
type resultadoDaDisputaCancelamentoEnvio struct {
	acao   string
	status int
	corpo  []byte
}

// TestCancelamentoConcorrenteUmVencedorENenhumEfeitoDoPerdedor cobre a
// concorrência de ações do D4 nos dois cruzamentos que disputam o
// mesmo estado elegível: dois cancelamentos simultâneos da mesma
// cobrança produzem exatamente um 200 (cuja autoria, motivo e horário
// ficam) e um 409 sem efeito; e cancelar×enviar produzem exatamente
// um vencedor coerente — ou o envio em análise com o seu objeto, ou a
// cobrança cancelada sem objeto retido do perdedor.
func TestCancelamentoConcorrenteUmVencedorENenhumEfeitoDoPerdedor(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	atleta := a.criarAtletaDeCobranca(t, "cancelamento.concorrencia.atleta@siena.invalid", "Atleta da Concorrência", "fem_base", "active")
	adminUm := a.criarContaDeCobranca(t, "cancelamento.concorrencia.um@siena.invalid", "admin", "active")
	adminDois := a.criarContaDeCobranca(t, "cancelamento.concorrencia.dois@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminUm.ID, []string{"fem_base"})
	definirCategoriasFinanceiras(t, a.pool, adminDois.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieUm := a.abrirSessao(t, adminUm)
	cookieDois := a.abrirSessao(t, adminDois)

	// --- cancelar × cancelar sobre a mesma cobrança aberta ---
	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	fixos := lerFixosDaCobrancaDoCancelamento(t, a.pool, cobrancaID)

	disputa := []struct {
		adminID string
		cookie  *http.Cookie
		motivo  string
	}{
		{adminUm.ID, cookieUm, "Motivo do primeiro admin"},
		{adminDois.ID, cookieDois, "Motivo do segundo admin"},
	}
	// A baseline da rota é a própria disputa: no vermelho atual os
	// dois lados respondem 404 e o teste para no desfecho inesperado.
	resultados := make(chan resultadoDoCancelamentoConcorrente, 2)
	prontos := make(chan struct{}, 2)
	inicio := make(chan struct{})
	var espera sync.WaitGroup
	espera.Add(2)
	for _, lado := range disputa {
		go func(adminID, motivo string, cookie *http.Cookie) {
			defer espera.Done()
			prontos <- struct{}{}
			<-inicio

			corpoJSON, _ := json.Marshal(escritaDoCancelamento{Motivo: motivo})
			req := httptest.NewRequest(http.MethodPost, caminhoDoCancelamentoDaCobranca(cobrancaID), bytes.NewReader(corpoJSON))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", origemDaWeb)
			req.AddCookie(cookie)
			gravador := httptest.NewRecorder()
			a.servidor.ServeHTTP(gravador, req)
			resp := gravador.Result()
			corpo, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			resultados <- resultadoDoCancelamentoConcorrente{
				adminID: adminID, motivo: motivo, status: resp.StatusCode, corpo: corpo,
			}
		}(lado.adminID, lado.motivo, lado.cookie)
	}
	<-prontos
	<-prontos
	close(inicio)

	feito := make(chan struct{})
	go func() {
		espera.Wait()
		close(feito)
	}()
	select {
	case <-feito:
	case <-time.After(15 * time.Second):
		t.Fatal("os cancelamentos concorrentes não terminaram em 15s (provável deadlock na trava da cobrança)")
	}
	close(resultados)

	var vencedor, perdedor *resultadoDoCancelamentoConcorrente
	for resultado := range resultados {
		candidato := resultado
		switch candidato.status {
		case http.StatusOK:
			if vencedor != nil {
				t.Fatalf("dois vencedores: %s (%s) e %s (%s)", vencedor.adminID, vencedor.motivo, candidato.adminID, candidato.motivo)
			}
			vencedor = &candidato
		case http.StatusConflict:
			if perdedor != nil {
				t.Fatalf("dois perdedores; quer exatamente um 200 e um 409 (corpos: %s / %s)", perdedor.corpo, candidato.corpo)
			}
			perdedor = &candidato
		default:
			t.Fatalf("status %d do admin %s, quer um 200 e um 409 (corpo: %s)", candidato.status, candidato.adminID, candidato.corpo)
		}
	}
	if vencedor == nil || perdedor == nil {
		t.Fatalf("a disputa terminou sem vencedor ou sem perdedor (vencedor=%v perdedor=%v)", vencedor, perdedor)
	}

	erroPerdedor := decodificarCorpo[erroDaApi](t, perdedor.corpo)
	if erroPerdedor.Erro.Codigo != "conflict" {
		t.Fatalf("código do perdedor = %q, quer conflict (corpo: %s)", erroPerdedor.Erro.Codigo, perdedor.corpo)
	}
	if bytes.Contains(perdedor.corpo, []byte(perdedor.adminID)) || bytes.Contains(perdedor.corpo, []byte(perdedor.motivo)) {
		t.Errorf("a resposta do perdedor cita a própria autoria/motivo: %s", perdedor.corpo)
	}

	cancelamentoVencedor := decodificarCorpo[cancelamentoNaApi](t, vencedor.corpo)
	if cancelamentoVencedor.ID != cobrancaID || cancelamentoVencedor.Categoria != "fem_base" ||
		cancelamentoVencedor.Estado != "cancelled" || cancelamentoVencedor.Motivo != vencedor.motivo ||
		cancelamentoVencedor.CanceladoPor != vencedor.adminID {
		t.Errorf("a resposta vencedora = %+v, quer a cobrança cancelada com o motivo/autoria do admin %s",
			cancelamentoVencedor, vencedor.adminID)
	}
	persistido := lerLinhaDaCobrancaDoCancelamento(t, a.pool, cobrancaID)
	exigirFixosPreservadosDoCancelamento(t, fixos, persistido)
	if !persistido.Motivo.Valid || persistido.Motivo.String != vencedor.motivo ||
		!persistido.CanceladoPor.Valid || persistido.CanceladoPor.String != vencedor.adminID {
		t.Errorf("auditoria persistida = motivo %v por %v, quer só o vencedor %q/%q (o perdedor %q não escreve)",
			persistido.Motivo, persistido.CanceladoPor, vencedor.motivo, vencedor.adminID, perdedor.adminID)
	}
	if persistido.Estado != "cancelled" || !persistido.CanceladoEm.Valid {
		t.Fatalf("a disputa terminou sem cancelled/cancelled_at: %+v", persistido)
	}

	// --- cancelar × enviar sobre outra cobrança aberta ---
	disputadaID := inserirCobrancaDoComprovante(t, a.pool, atleta.ID, "fem_base", "open")
	pdfDisputa := pdfDoComprovante("CANCELAMENTO-VS-ENVIO", 0)
	corpoMultipart, tipoMultipart := montarMultipartDoComprovante(t, "arquivo",
		brutoDoComprovante{"comprovante.pdf", "application/pdf", pdfDisputa})
	corpoCancelar, _ := json.Marshal(escritaDoCancelamento{Motivo: "Cancelamento da disputa com envio"})

	resultadosDisputa := make(chan resultadoDaDisputaCancelamentoEnvio, 2)
	prontosDisputa := make(chan struct{}, 2)
	inicioDisputa := make(chan struct{})
	var esperaDisputa sync.WaitGroup
	esperaDisputa.Add(2)
	go func() {
		defer esperaDisputa.Done()
		prontosDisputa <- struct{}{}
		<-inicioDisputa
		req := httptest.NewRequest(http.MethodPost, caminhoDoComprovante(disputadaID), corpoMultipart)
		req.Header.Set("Content-Type", tipoMultipart)
		req.Header.Set("Origin", origemDaWeb)
		req.AddCookie(cookieAtleta)
		gravador := httptest.NewRecorder()
		a.servidor.ServeHTTP(gravador, req)
		resp := gravador.Result()
		corpo, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		resultadosDisputa <- resultadoDaDisputaCancelamentoEnvio{acao: "enviar", status: resp.StatusCode, corpo: corpo}
	}()
	go func() {
		defer esperaDisputa.Done()
		prontosDisputa <- struct{}{}
		<-inicioDisputa
		req := httptest.NewRequest(http.MethodPost, caminhoDoCancelamentoDaCobranca(disputadaID), bytes.NewReader(corpoCancelar))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origemDaWeb)
		req.AddCookie(cookieUm)
		gravador := httptest.NewRecorder()
		a.servidor.ServeHTTP(gravador, req)
		resp := gravador.Result()
		corpo, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		resultadosDisputa <- resultadoDaDisputaCancelamentoEnvio{acao: "cancelar", status: resp.StatusCode, corpo: corpo}
	}()
	<-prontosDisputa
	<-prontosDisputa
	close(inicioDisputa)

	feitoDisputa := make(chan struct{})
	go func() {
		esperaDisputa.Wait()
		close(feitoDisputa)
	}()
	select {
	case <-feitoDisputa:
	case <-time.After(15 * time.Second):
		t.Fatal("a disputa cancelar×enviar não terminou em 15s (provável deadlock na trava da cobrança)")
	}
	close(resultadosDisputa)

	porAcao := make(map[string]resultadoDaDisputaCancelamentoEnvio, 2)
	for resultado := range resultadosDisputa {
		porAcao[resultado.acao] = resultado
	}
	envioResultado, envioExiste := porAcao["enviar"]
	cancelResultado, cancelExiste := porAcao["cancelar"]
	if !envioExiste || !cancelExiste {
		t.Fatalf("a disputa cancelar×enviar terminou sem os dois lados: %v", porAcao)
	}

	estadoDisputa := lerEstadoDaRevisao(t, a.pool, disputadaID)
	linhaDisputa := lerLinhaDaCobrancaDoCancelamento(t, a.pool, disputadaID)
	objetosDisputa := falso.objetosDoFalso()
	switch {
	case envioResultado.status == http.StatusCreated && cancelResultado.status == http.StatusConflict:
		// O envio venceu: análise com um envio pendente e um objeto,
		// e o cancelamento perdedor não escreveu auditoria nenhuma.
		erroCancel := decodificarCorpo[erroDaApi](t, cancelResultado.corpo)
		if erroCancel.Erro.Codigo != "conflict" {
			t.Fatalf("código do cancelamento perdedor = %q, quer conflict (corpo: %s)", erroCancel.Erro.Codigo, cancelResultado.corpo)
		}
		if linhaDisputa.Estado != "receipt_under_review" {
			t.Fatalf("estado depois do envio vencedor = %q, quer receipt_under_review", linhaDisputa.Estado)
		}
		exigirSemAuditoriaDeCancelamento(t, linhaDisputa)
		if len(estadoDisputa.Envios) != 1 {
			t.Fatalf("depois do envio vencedor há %d envio(s), quer 1 pendente", len(estadoDisputa.Envios))
		}
		exigirEnvioPendenteDaRevisao(t, estadoDisputa.Envios[0])
		if len(objetosDisputa) != 1 {
			t.Fatalf("depois do envio vencedor o bucket retém %d objeto(s), quer 1", len(objetosDisputa))
		}
		for _, conteudo := range objetosDisputa {
			if !bytes.Equal(conteudo, pdfDisputa) {
				t.Errorf("o objeto retido não é byte a byte o arquivo do envio vencedor")
			}
		}
	case cancelResultado.status == http.StatusOK && envioResultado.status == http.StatusConflict:
		// O cancelamento venceu: cancelled auditado, nenhum envio
		// vinculado e nenhum objeto retido do envio perdedor.
		erroEnvio := decodificarCorpo[erroDaApi](t, envioResultado.corpo)
		if erroEnvio.Erro.Codigo != "conflict" {
			t.Fatalf("código do envio perdedor = %q, quer conflict (corpo: %s)", erroEnvio.Erro.Codigo, envioResultado.corpo)
		}
		cancelamentoDisputa := decodificarCorpo[cancelamentoNaApi](t, cancelResultado.corpo)
		if cancelamentoDisputa.ID != disputadaID || cancelamentoDisputa.Estado != "cancelled" ||
			cancelamentoDisputa.Motivo != "Cancelamento da disputa com envio" ||
			cancelamentoDisputa.CanceladoPor != adminUm.ID {
			t.Errorf("a resposta vencedora do cancelamento = %+v, quer a disputa cancelada pelo primeiro admin", cancelamentoDisputa)
		}
		if linhaDisputa.Estado != "cancelled" {
			t.Fatalf("estado depois do cancelamento vencedor = %q, quer cancelled", linhaDisputa.Estado)
		}
		if !linhaDisputa.Motivo.Valid || linhaDisputa.Motivo.String != "Cancelamento da disputa com envio" ||
			!linhaDisputa.CanceladoPor.Valid || linhaDisputa.CanceladoPor.String != adminUm.ID ||
			!linhaDisputa.CanceladoEm.Valid {
			t.Errorf("auditoria persistida da disputa = %+v, quer o cancelamento do primeiro admin", linhaDisputa)
		}
		if len(estadoDisputa.Envios) != 0 {
			t.Fatalf("depois do cancelamento vencedor há %d envio(s) vinculado(s), quer 0", len(estadoDisputa.Envios))
		}
		if len(objetosDisputa) != 0 {
			t.Fatalf("depois do cancelamento vencedor o bucket retém %d objeto(s), quer 0 (o perdedor não retém arquivo)", len(objetosDisputa))
		}
	default:
		t.Fatalf("a disputa cancelar×enviar terminou incoerente: enviar=%d (%s), cancelar=%d (%s)",
			envioResultado.status, envioResultado.corpo, cancelResultado.status, cancelResultado.corpo)
	}
}
