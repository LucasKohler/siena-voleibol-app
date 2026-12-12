package httpapi_test

// Testes da revisão manual de comprovantes em B06 (change financeiro-pix,
// tarefa 2.9; cenário "Confirmar pagamento", "Recusar e reenviar", "Ações
// conflitantes" e "Revisão de comprovante substituído" do Requirement
// "Revisão manual de comprovantes" da spec financeiro-pix, desenhos D4/D5
// e proposta B06). O roteador é o real (NovoRoteadorComSessao, sessão de
// teste, PostgreSQL descartável, falso S3 de comprovante_upload_test.go),
// reutilizando as fixtures congeladas de cobrancas_test.go (ambiente,
// contas, atletas, escopo financeiro), de comprovante_upload_test.go
// (upload real pela rota de 2.6, PDF de fixture) e de
// acesso_comprovante_test.go (enviarComprovanteDeAcesso). Os envios de
// fixture nascem sempre pelo upload real de 2.6; nenhum arquivo congelado
// é alterado por este arquivo.
//
// CONTRATO CONGELADO, esperado da implementação (2.10). Este arquivo
// compila contra a base atual (nenhum pacote nem símbolo de produção novo
// é importado ou referenciado) e falha pelo comportamento ausente — as
// rotas de fila e de decisão ainda não existem, então a primeira asserção
// de sucesso de cada teste (a fila baseline ou a primeira decisão) cai
// no 404 do roteador: vermelho funcional, sem skip como prova e sem
// símbolo inexistente. Os casos 404/409/403 ficam depois de um sucesso do
// mesmo teste de propósito: provada a rota, o código deles é decisão de
// autorização/estado, nunca a ausência do recurso. O B01 global (badge por
// categoria) é integração de tarefa posterior (2.15/2.16); o escopo aqui
// é somente a fila B06.
//
//	Rotas (todas privadas, Cache-Control: no-store):
//	  GET /api/admin/financeiro/comprovantes?categoria={categoria}
//	    A fila de B06, no mesmo namespace do PIX de B06
//	    (/api/admin/financeiro/pix). GET privado sem Origin, como as
//	    demais leituras: ExigirAdmin + revalidação do serviço a cada
//	    pedido. A query categoria é OBRIGATÓRIA, exatamente uma
//	    categoria do catálogo (fem_base, fem_comp, masc_base,
//	    masc_comp): ausente, vazia ou só com espaços é 400; fora do
//	    catálogo é 422. O escopo é o da leitura de 2.8, o mesmo de B07:
//	    finance_category_ids NULL (admin global) ou lista contendo a
//	    categoria autoriza; qualquer outra lista (inclusive a vazia)
//	    nega com 403. Coach e o vínculo de comissão em category_staff
//	    jamais concedem escopo financeiro. A lista traz somente os
//	    envios ainda pendentes (charge_receipts sem revisão) de
//	    cobranças receipt_under_review da categoria pedida — um envio já
//	    revisado nunca volta, e um reenvio aparece sozinho. A ordem da
//	    lista não é contratual.
//	    Sucesso: 200, envelope exato {"comprovantes":[...]}, lista não
//	    nula (vazia quando não há pendentes da categoria). Cada item é
//	    o objeto exato com dez campos:
//	      {"id":"<uuid do envio>",              // charge_receipts.id:
//	                                              // distingue tentativas
//	       "cobranca_id":"<uuid da cobrança>",
//	       "categoria":"fem_base",
//	       "atleta_id":"<uuid da destinatária>", "atleta_nome":"<ficha>",
//	       "titulo":"<título da cobrança>",
//	       "valor_centavos":2590,              // centavos exatos
//	       "vencimento":"YYYY-MM-DD",          // data civil
//	       "estado":"receipt_under_review",    // estado da cobrança
//	       "enviado_em":"<RFC3339>"}           // submitted_at do envio
//	    Nenhum item carrega object_key, URL ou assinatura: o arquivo é
//	    lido pela rota de acesso de 2.8, não pela fila.
//	  POST /api/admin/cobrancas/{id}/comprovantes/{envio}/confirmar
//	  POST /api/admin/cobrancas/{id}/comprovantes/{envio}/recusar
//	    As ações de B06 estendem o caminho da leitura de 2.8
//	    (/api/admin/cobrancas/{id}/comprovantes/{envio}): {id} é a
//	    cobrança e {envio} é o id daquele envio (charge_receipts.id) —
//	    a ação identifica o envio além da cobrança, para uma decisão
//	    sobre um envio antigo jamais revisar um reenvio. São mutações:
//	    Origin do app (protegerOrigem) + sessão + ExigirAdmin, com o
//	    serviço revalidando conta, papel, status, versão da sessão e
//	    escopo financeiro da categoria da cobrança dentro da transação,
//	    exatamente como a leitura de 2.8. O corpo é o JSON fechado
//	    vazio {} (DisallowUnknownFields, um objeto só): autoria jamais
//	    vem do cliente — campo como revisado_por no corpo é 400.
//	    Sucesso: 200, objeto direto exato com sete campos:
//	      {"id":"<uuid do envio>","cobranca_id":"<uuid da cobrança>",
//	       "categoria":"fem_base",
//	       "estado":"paid"|"open",            // novo estado da cobrança
//	       "resultado":"confirmed"|"rejected",
//	       "revisado_por":"<uuid do admin>",
//	       "revisado_em":"<RFC3339>"}
//	    Confirmar leva a cobrança receipt_under_review a paid; recusar
//	    a devolve a open (apta a novo envio, inclusive atrasada depois
//	    do processamento de vencimento de 2.11/2.12, fora daqui). Nos
//	    dois casos o envio sai da fila (ele e qualquer badge futuro de
//	    B01 contam só envios pendentes).
//	erros no envelope único da API:
//	  401 unauthorized      sem sessão válida, ou versão da sessão
//	                        avançada depois do cookie (a cada pedido)
//	  403 forbidden         Origin ausente/alheia (mutações), papel ou
//	                        status fora de admin ativo (atleta, coach
//	                        com ou sem vínculo, admin pendente) ou
//	                        admin ativo fora do escopo financeiro da
//	                        categoria (fila pedida ou cobrança alvo)
//	  400 invalid_request   fila sem categoria (ausente/vazia) ou
//	                        corpo da decisão que não é o {} fechado
//	                        (vazio, malformado, campo desconhecido,
//	                        JSON extra depois do objeto)
//	  404 not_found         cobrança ou envio inexistente, id
//	                        malformado (cobrança ou envio) ou envio
//	                        pertencente a outra cobrança
//	  409 conflict          estado incompatível: cobrança fora de
//	                        receipt_under_review, envio já revisado,
//	                        envio substituído por reenvio em análise ou
//	                        decisão concorrente perdedora
//	  422 invalid_category  categoria da fila fora do catálogo
//	  500 internal          falha de banco/storage (nada parcial fica)
//
//	Persistência esperada (migração de 2.10, nomes do banco):
//
//	charge_receipts ganha, por envio, a auditoria da revisão:
//	  reviewed_by    uuid NULL REFERENCES users(id),
//	  reviewed_at    timestamptz NULL,
//	  review_outcome text NULL
//	    CHECK (review_outcome IN ('confirmed','rejected'))
//	Invariantes: envio pendente tem os três NULL; envio revisado tem
//	os três preenchidos na mesma transação da transição da cobrança
//	(confirmed ⇔ cobrança paid na decisão; rejected ⇔ cobrança open
//	na decisão). A revisão trava a cobrança FOR UPDATE na transação,
//	revalida admin/sessão/escopo nela, exige a cobrança em
//	receipt_under_review com aquele envio ainda pendente e só então
//	grava auditoria e transição — tudo ou nada. Duas decisões
//	concorrentes sobre o mesmo envio produzem exatamente um 200 (o
//	vencedor, cuja autoria e resultado ficam gravados) e um 409 sem
//	efeito nenhum do perdedor. Um reenvio insere uma linha nova com os
//	três campos NULL e não toca a linha anterior: a recusa e o seu
//	autor/horário permanecem legíveis depois do reenvio e da decisão
//	sobre o envio novo. A revisão não remove nem altera o objeto no
//	bucket (a guarda de 90 dias é de 2.13/2.14).

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// caminhoBaseDaFilaDaRevisao é a fila de B06; a categoria vai na query.
const caminhoBaseDaFilaDaRevisao = "/api/admin/financeiro/comprovantes"

// caminhoDaFilaDaRevisao monta a fila de B06 da categoria pedida.
func caminhoDaFilaDaRevisao(categoria string) string {
	return caminhoBaseDaFilaDaRevisao + "?categoria=" + url.QueryEscape(categoria)
}

// caminhoConfirmarDaRevisao monta o Confirmar PIX daquele envio: além da
// cobrança, o caminho carrega o envio revisado.
func caminhoConfirmarDaRevisao(cobrancaID, envioID string) string {
	return "/api/admin/cobrancas/" + cobrancaID + "/comprovantes/" + envioID + "/confirmar"
}

// caminhoRecusarDaRevisao monta o Recusar daquele envio, no mesmo molde.
func caminhoRecusarDaRevisao(cobrancaID, envioID string) string {
	return "/api/admin/cobrancas/" + cobrancaID + "/comprovantes/" + envioID + "/recusar"
}

// itemDaFilaDaRevisao é um envio pendente da fila de B06: os dez campos
// exatos da resposta, com id do envio e cobranca_id lado a lado.
type itemDaFilaDaRevisao struct {
	ID           string `json:"id"`
	CobrancaID   string `json:"cobranca_id"`
	Categoria    string `json:"categoria"`
	AtletaID     string `json:"atleta_id"`
	AtletaNome   string `json:"atleta_nome"`
	Titulo       string `json:"titulo"`
	ValorCentavos int64  `json:"valor_centavos"`
	Vencimento   string `json:"vencimento"`
	Estado       string `json:"estado"`
	EnviadoEm    string `json:"enviado_em"`
}

// filaDaRevisaoNaApi é o envelope exato da fila.
type filaDaRevisaoNaApi struct {
	Comprovantes []itemDaFilaDaRevisao `json:"comprovantes"`
}

// decisaoDaRevisaoNaApi é a resposta exata de confirmar/recusar: o envio
// revisado, o novo estado da cobrança, o resultado e a autoria/horário.
type decisaoDaRevisaoNaApi struct {
	ID          string `json:"id"`
	CobrancaID  string `json:"cobranca_id"`
	Categoria   string `json:"categoria"`
	Estado      string `json:"estado"`
	Resultado   string `json:"resultado"`
	RevisadoPor string `json:"revisado_por"`
	RevisadoEm  string `json:"revisado_em"`
}

// envioPersistidoDaRevisao é a linha de charge_receipts lida direto do
// banco, já com as colunas de auditoria que a migração de 2.10 cria.
type envioPersistidoDaRevisao struct {
	ID           string
	ChargeID     string
	SenderID     string
	ObjectKey    string
	SubmittedAt  time.Time
	ReviewedBy   sql.NullString
	ReviewedAt   sql.NullTime
	ReviewOutcome sql.NullString
}

// estadoDaRevisaoPersistido é o retrato durável de uma cobrança para as
// comparações de "sem mudança no banco": status da cobrança e todas as
// suas linhas de envio, com auditoria incluída.
type estadoDaRevisaoPersistido struct {
	Status string
	Envios []envioPersistidoDaRevisao
}

// lerEnvioDaRevisao lê a linha do envio direto de charge_receipts, sem
// passar pela API. Só é chamado depois de um sucesso HTTP do mesmo teste
// (fila baseline ou primeira decisão), nunca como primeira prova.
func lerEnvioDaRevisao(t *testing.T, pool *pgxpool.Pool, envioID string) envioPersistidoDaRevisao {
	t.Helper()

	var linha envioPersistidoDaRevisao
	err := pool.QueryRow(t.Context(), `
SELECT id::text, charge_id::text, sender_id::text, object_key, submitted_at,
       reviewed_by::text, reviewed_at, review_outcome
FROM charge_receipts
WHERE id = $1::uuid`, envioID).Scan(
		&linha.ID, &linha.ChargeID, &linha.SenderID, &linha.ObjectKey,
		&linha.SubmittedAt, &linha.ReviewedBy, &linha.ReviewedAt, &linha.ReviewOutcome)
	if err != nil {
		t.Fatalf("ler o envio persistido %q: %v", envioID, err)
	}
	return linha
}

// lerEstadoDaRevisao retrata a cobrança e os seus envios (em ordem de
// envio) direto do banco para o antes/depois das tentativas negadas.
func lerEstadoDaRevisao(t *testing.T, pool *pgxpool.Pool, cobrancaID string) estadoDaRevisaoPersistido {
	t.Helper()

	var estado estadoDaRevisaoPersistido
	if err := pool.QueryRow(t.Context(),
		`SELECT status FROM charges WHERE id = $1::uuid`, cobrancaID).Scan(&estado.Status); err != nil {
		t.Fatalf("ler o status persistido da cobrança %q: %v", cobrancaID, err)
	}

	linhas, err := pool.Query(t.Context(), `
SELECT id::text, charge_id::text, sender_id::text, object_key, submitted_at,
       reviewed_by::text, reviewed_at, review_outcome
FROM charge_receipts
WHERE charge_id = $1::uuid
ORDER BY submitted_at, id`, cobrancaID)
	if err != nil {
		t.Fatalf("ler os envios persistidos da cobrança %q: %v", cobrancaID, err)
	}
	defer linhas.Close()

	estado.Envios = make([]envioPersistidoDaRevisao, 0)
	for linhas.Next() {
		var linha envioPersistidoDaRevisao
		if err := linhas.Scan(&linha.ID, &linha.ChargeID, &linha.SenderID,
			&linha.ObjectKey, &linha.SubmittedAt, &linha.ReviewedBy,
			&linha.ReviewedAt, &linha.ReviewOutcome); err != nil {
			t.Fatalf("ler o envio persistido da cobrança %q: %v", cobrancaID, err)
		}
		estado.Envios = append(estado.Envios, linha)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("percorrer os envios da cobrança %q: %v", cobrancaID, err)
	}
	return estado
}

// exigirEstadoDaRevisaoIgual confere que uma tentativa negada ou
// conflitante não moveu nem a cobrança nem nenhuma auditoria de envio.
func exigirEstadoDaRevisaoIgual(t *testing.T, antes, depois estadoDaRevisaoPersistido) {
	t.Helper()

	if antes.Status != depois.Status {
		t.Errorf("status da cobrança mudou de %q para %q na tentativa sem efeito", antes.Status, depois.Status)
	}
	if len(antes.Envios) != len(depois.Envios) {
		t.Fatalf("envios da cobrança mudaram de %d para %d linha(s) na tentativa sem efeito",
			len(antes.Envios), len(depois.Envios))
	}
	for i := range antes.Envios {
		a, d := antes.Envios[i], depois.Envios[i]
		if a.ID != d.ID || a.ChargeID != d.ChargeID || a.SenderID != d.SenderID ||
			a.ObjectKey != d.ObjectKey || !a.SubmittedAt.Equal(d.SubmittedAt) ||
			a.ReviewedBy != d.ReviewedBy || a.ReviewOutcome != d.ReviewOutcome ||
			a.ReviewedAt.Valid != d.ReviewedAt.Valid ||
			(a.ReviewedAt.Valid && !a.ReviewedAt.Time.Equal(d.ReviewedAt.Time)) {
			t.Errorf("o envio %q mudou na tentativa sem efeito:\nantes  = %+v\ndepois = %+v", a.ID, a, d)
		}
	}
}

// vencimentoDaCobrancaDaRevisao lê a data civil persistida da cobrança
// indicada, sem depender de quantas cobranças a atleta tem na fixture.
func vencimentoDaCobrancaDaRevisao(t *testing.T, pool *pgxpool.Pool, cobrancaID string) string {
	t.Helper()

	var vencimento string
	if err := pool.QueryRow(t.Context(),
		`SELECT due_date::text FROM charges WHERE id = $1::uuid`, cobrancaID).Scan(&vencimento); err != nil {
		t.Fatalf("ler o vencimento persistido da cobrança %q: %v", cobrancaID, err)
	}
	return vencimento
}

// exigirMesmoEnvioDaRevisao confere que duas leituras da mesma linha de
// envio são idênticas, auditoria incluída (instantes pela igualdade de
// instante, não pela representação).
func exigirMesmoEnvioDaRevisao(t *testing.T, antes, depois envioPersistidoDaRevisao) {
	t.Helper()

	if antes.ID != depois.ID || antes.ChargeID != depois.ChargeID ||
		antes.SenderID != depois.SenderID || antes.ObjectKey != depois.ObjectKey ||
		!antes.SubmittedAt.Equal(depois.SubmittedAt) ||
		antes.ReviewedBy != depois.ReviewedBy || antes.ReviewOutcome != depois.ReviewOutcome ||
		antes.ReviewedAt.Valid != depois.ReviewedAt.Valid ||
		(antes.ReviewedAt.Valid && !antes.ReviewedAt.Time.Equal(depois.ReviewedAt.Time)) {
		t.Errorf("o envio mudou entre as leituras:\nantes  = %+v\ndepois = %+v", antes, depois)
	}
}

// exigirEnvioPendenteDaRevisao confere que o envio ainda não foi
// revisado: os três campos de auditoria nascem NULL.
func exigirEnvioPendenteDaRevisao(t *testing.T, linha envioPersistidoDaRevisao) {
	t.Helper()

	if linha.ReviewedBy.Valid || linha.ReviewedAt.Valid || linha.ReviewOutcome.Valid {
		t.Errorf("envio %q deveria estar pendente (auditoria toda NULL), veio reviewed_by=%v reviewed_at=%v outcome=%v",
			linha.ID, linha.ReviewedBy, linha.ReviewedAt, linha.ReviewOutcome)
	}
}

// exigirEnvioRevisadoDaRevisao confere a auditoria gravada daquele
// envio: autor, resultado e horário da decisão, dentro da janela do
// pedido (com folga para o relógio do banco e o do teste).
func exigirEnvioRevisadoDaRevisao(
	t *testing.T,
	linha envioPersistidoDaRevisao,
	adminID, resultado string,
	inicio, fim time.Time,
) {
	t.Helper()

	if !linha.ReviewedBy.Valid || linha.ReviewedBy.String != adminID {
		t.Errorf("reviewed_by do envio %q = %v, quer o admin %q", linha.ID, linha.ReviewedBy, adminID)
	}
	if !linha.ReviewOutcome.Valid || linha.ReviewOutcome.String != resultado {
		t.Errorf("review_outcome do envio %q = %v, quer %q", linha.ID, linha.ReviewOutcome, resultado)
	}
	if !linha.ReviewedAt.Valid || linha.ReviewedAt.Time.IsZero() {
		t.Fatalf("reviewed_at do envio %q = %v, quer o instante da decisão", linha.ID, linha.ReviewedAt)
	}
	if linha.ReviewedAt.Time.Before(inicio.Add(-5*time.Second)) ||
		linha.ReviewedAt.Time.After(fim.Add(5*time.Second)) {
		t.Errorf("reviewed_at do envio %q = %v, fora da janela da decisão [%v, %v]",
			linha.ID, linha.ReviewedAt.Time, inicio, fim)
	}
}

// exigirFilaDaRevisao aceita só o 200 com o envelope exato e a lista não
// nula, conferindo também o conjunto exato de campos de cada item.
func exigirFilaDaRevisao(t *testing.T, resp *http.Response) ([]itemDaFilaDaRevisao, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &envelope); err != nil {
		t.Fatalf("a resposta da fila não é um objeto JSON: %v (%s)", err, corpo)
	}
	exigirCamposDoObjeto(t, envelope, "comprovantes")
	var itens []map[string]json.RawMessage
	if err := json.Unmarshal(envelope["comprovantes"], &itens); err != nil {
		t.Fatalf("comprovantes não é uma lista de objetos: %v (%s)", err, corpo)
	}
	for _, item := range itens {
		exigirCamposDoObjeto(t, item,
			"id", "cobranca_id", "categoria", "atleta_id", "atleta_nome",
			"titulo", "valor_centavos", "vencimento", "estado", "enviado_em")
	}

	fila := decodificarCorpo[filaDaRevisaoNaApi](t, corpo)
	if fila.Comprovantes == nil {
		t.Fatalf("comprovantes veio null; quer lista (vazia quando não há pendentes): %s", corpo)
	}
	return fila.Comprovantes, corpo
}

// itemDaFilaDaRevisaoPorEnvio localiza o item do envio na fila conferida.
func itemDaFilaDaRevisaoPorEnvio(t *testing.T, itens []itemDaFilaDaRevisao, envioID string) itemDaFilaDaRevisao {
	t.Helper()

	for _, item := range itens {
		if item.ID == envioID {
			return item
		}
	}
	t.Fatalf("a fila não contém o envio %q (itens: %+v)", envioID, itens)
	return itemDaFilaDaRevisao{}
}

// conferirItemDaFilaDaRevisao confere um item da fila contra a cobrança
// e o envio persistidos: título e valor são os do fixture de cobrança,
// vencimento e enviado_em são os instantes/datas do banco.
func conferirItemDaFilaDaRevisao(
	t *testing.T,
	item itemDaFilaDaRevisao,
	cobrancaID, categoria, atletaID, atletaNome, vencimento string,
	envio envioPersistidoDaRevisao,
) {
	t.Helper()

	exigirUUIDDeCobranca(t, item.ID)
	if item.ID != envio.ID {
		t.Errorf("id do item = %q, quer o envio %q", item.ID, envio.ID)
	}
	if item.CobrancaID != cobrancaID {
		t.Errorf("cobranca_id do item = %q, quer %q", item.CobrancaID, cobrancaID)
	}
	if item.Categoria != categoria {
		t.Errorf("categoria do item = %q, quer %q", item.Categoria, categoria)
	}
	if item.AtletaID != atletaID {
		t.Errorf("atleta_id do item = %q, quer %q", item.AtletaID, atletaID)
	}
	if item.AtletaNome != atletaNome {
		t.Errorf("atleta_nome do item = %q, quer %q (nome da ficha)", item.AtletaNome, atletaNome)
	}
	if item.Titulo != "Mensalidade de fixture" {
		t.Errorf("titulo do item = %q, quer o título publicado da cobrança", item.Titulo)
	}
	if item.ValorCentavos != 2590 {
		t.Errorf("valor_centavos do item = %d, quer 2590 (centavos exatos)", item.ValorCentavos)
	}
	if item.Vencimento != vencimento {
		t.Errorf("vencimento do item = %q, quer %q (data civil persistida)", item.Vencimento, vencimento)
	}
	if item.Estado != "receipt_under_review" {
		t.Errorf("estado do item = %q, quer receipt_under_review (só pendentes entram na fila)", item.Estado)
	}
	enviadoEm, err := time.Parse(time.RFC3339Nano, item.EnviadoEm)
	if err != nil {
		t.Fatalf("enviado_em do item = %q não é RFC3339: %v", item.EnviadoEm, err)
	}
	if delta := enviadoEm.Sub(envio.SubmittedAt); delta < -time.Second || delta > time.Second {
		t.Errorf("enviado_em do item = %v, quer submitted_at do envio %v", enviadoEm, envio.SubmittedAt)
	}
}

// requisitarDecisaoDaRevisao envia o corpo fechado vazio {} de uma
// decisão, com a Origin e o cookie indicados, como o B06 faria.
func requisitarDecisaoDaRevisao(
	t *testing.T,
	a *ambienteDeCobrancas,
	caminho, origem string,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()

	return requisitarTreino(t, a.servidor, http.MethodPost, caminho,
		struct{}{}, origem, cookie, nil)
}

// requisitarDecisaoCruDaRevisao envia um corpo literal (malformado,
// campo desconhecido, JSON extra) que a escrita tipada não representaria.
func requisitarDecisaoCruDaRevisao(
	t *testing.T,
	a *ambienteDeCobrancas,
	caminho string,
	corpo []byte,
	cookie *http.Cookie,
) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, caminho, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	return requisicao(t, a.servidor, req, cookie)
}

// exigirDecisaoAceitaDaRevisao aceita só o 200 com o objeto exato da
// decisão: envio e cobrança do caminho, novo estado, resultado, e a
// autoria/horário do admin dentro da janela do pedido. Devolve também
// a janela para conferir o reviewed_at persistido contra ela.
func exigirDecisaoAceitaDaRevisao(
	t *testing.T,
	resp *http.Response,
	cobrancaID, envioID, categoria, estado, resultado, adminID string,
	inicio, fim time.Time,
) decisaoDaRevisaoNaApi {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo,
		"id", "cobranca_id", "categoria", "estado", "resultado", "revisado_por", "revisado_em")

	decisao := decodificarCorpo[decisaoDaRevisaoNaApi](t, corpo)
	if decisao.ID != envioID {
		t.Errorf("id da decisão = %q, quer o envio revisado %q", decisao.ID, envioID)
	}
	if decisao.CobrancaID != cobrancaID {
		t.Errorf("cobranca_id da decisão = %q, quer a cobrança do caminho %q", decisao.CobrancaID, cobrancaID)
	}
	if decisao.Categoria != categoria {
		t.Errorf("categoria da decisão = %q, quer %q", decisao.Categoria, categoria)
	}
	if decisao.Estado != estado {
		t.Errorf("estado da decisão = %q, quer %q", decisao.Estado, estado)
	}
	if decisao.Resultado != resultado {
		t.Errorf("resultado da decisão = %q, quer %q", decisao.Resultado, resultado)
	}
	if decisao.RevisadoPor != adminID {
		t.Errorf("revisado_por da decisão = %q, quer o admin %q", decisao.RevisadoPor, adminID)
	}
	revisadoEm, err := time.Parse(time.RFC3339Nano, decisao.RevisadoEm)
	if err != nil {
		t.Fatalf("revisado_em da decisão = %q não é RFC3339: %v", decisao.RevisadoEm, err)
	}
	if revisadoEm.Before(inicio.Add(-5*time.Second)) || revisadoEm.After(fim.Add(5*time.Second)) {
		t.Errorf("revisado_em = %v, fora da janela da decisão [%v, %v]", revisadoEm, inicio, fim)
	}
	return decisao
}

// executarConfirmacaoDaRevisao confirma um envio como o admin indicado
// faria em B06 e devolve a decisão conferida e a janela do pedido.
func executarConfirmacaoDaRevisao(
	t *testing.T,
	a *ambienteDeCobrancas,
	cookie *http.Cookie,
	cobrancaID, envioID, categoria, adminID string,
) (decisaoDaRevisaoNaApi, time.Time, time.Time) {
	t.Helper()

	inicio := time.Now().UTC()
	resp := requisitarDecisaoDaRevisao(t, a, caminhoConfirmarDaRevisao(cobrancaID, envioID), origemDaWeb, cookie)
	fim := time.Now().UTC()
	decisao := exigirDecisaoAceitaDaRevisao(t, resp, cobrancaID, envioID, categoria,
		"paid", "confirmed", adminID, inicio, fim)
	return decisao, inicio, fim
}

// executarRecusaDaRevisao recusa um envio como o admin indicado faria
// em B06 e devolve a decisão conferida e a janela do pedido.
func executarRecusaDaRevisao(
	t *testing.T,
	a *ambienteDeCobrancas,
	cookie *http.Cookie,
	cobrancaID, envioID, categoria, adminID string,
) (decisaoDaRevisaoNaApi, time.Time, time.Time) {
	t.Helper()

	inicio := time.Now().UTC()
	resp := requisitarDecisaoDaRevisao(t, a, caminhoRecusarDaRevisao(cobrancaID, envioID), origemDaWeb, cookie)
	fim := time.Now().UTC()
	decisao := exigirDecisaoAceitaDaRevisao(t, resp, cobrancaID, envioID, categoria,
		"open", "rejected", adminID, inicio, fim)
	return decisao, inicio, fim
}

// exigirErroDaRevisao confere status, cache privado e código exatos no
// envelope único, como as demais suítes do financeiro.
func exigirErroDaRevisao(t *testing.T, resp *http.Response, status int, codigo string) {
	t.Helper()
	exigirErroDeCobranca(t, resp, status, codigo)
}

// exigirErroDaRevisaoSemVazamento é o erro exato acrescido da prova de
// que o corpo negado não expõe nenhum dos valores proibidos (ids de
// envio/cobrança alheios, chave de objeto, assinatura).
func exigirErroDaRevisaoSemVazamento(
	t *testing.T,
	resp *http.Response,
	status int,
	codigo string,
	proibidos ...string,
) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if erro.Erro.Codigo != codigo {
		t.Fatalf("código do erro = %q, quer %q (corpo: %s)", erro.Erro.Codigo, codigo, corpo)
	}
	if strings.TrimSpace(erro.Erro.Mensagem) == "" {
		t.Errorf("erro %q veio sem mensagem: %s", codigo, corpo)
	}
	for _, proibido := range proibidos {
		if proibido != "" && bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a resposta negada expôs %q: %s", proibido, corpo)
		}
	}
}

// enviarPDFDaRevisao sobe um PDF real pela rota de upload de 2.6 e
// devolve o envio aceito, reaproveitando o helper congelado do acesso.
func enviarPDFDaRevisao(
	t *testing.T,
	a *ambienteDeCobrancas,
	cobrancaID string,
	cookie *http.Cookie,
	marcador string,
) comprovanteNaApi {
	t.Helper()

	return enviarComprovanteDeAcesso(t, a, cobrancaID, cookie, pdfDoComprovante(marcador, 0))
}

// TestRevisaoFilaComprovantesPorEscopoFinanceiro cobre a fila de B06 por
// escopo financeiro da categoria: admin global e admin com a categoria
// no escopo veem somente os envios pendentes da categoria pedida;
// admin de outra categoria ou sem escopo, coach com vínculo, atleta,
// admin pendente e falta de sessão não veem nada. Categoria ausente é
// 400 e desconhecida é 422. A baseline do admin global vem primeiro:
// sem a rota, o teste cai nela, nunca num 403 que passaria de graça.
func TestRevisaoFilaComprovantesPorEscopoFinanceiro(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	autoraFemA := a.criarAtletaDeCobranca(t, "revisao.fila.fema@siena.invalid", "Autora Fem A", "fem_base", "active")
	autoraFemB := a.criarAtletaDeCobranca(t, "revisao.fila.femb@siena.invalid", "Autora Fem B", "fem_base", "active")
	autoraSemEnvio := a.criarAtletaDeCobranca(t, "revisao.fila.semenvio@siena.invalid", "Autora Sem Envio", "fem_base", "active")
	autoraMasc := a.criarAtletaDeCobranca(t, "revisao.fila.masc@siena.invalid", "Autora Masc", "masc_comp", "active")

	adminGlobal := a.criarContaDeCobranca(t, "revisao.fila.global@siena.invalid", "admin", "active")
	adminFem := a.criarContaDeCobranca(t, "revisao.fila.fem@siena.invalid", "admin", "active")
	adminMasc := a.criarContaDeCobranca(t, "revisao.fila.masc.admin@siena.invalid", "admin", "active")
	adminVazio := a.criarContaDeCobranca(t, "revisao.fila.vazio@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDeCobranca(t, "revisao.fila.pendente@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDeCobranca(t, "revisao.fila.coach@siena.invalid", "coach", "active")
	// O vínculo de comissão na categoria NÃO concede escopo financeiro.
	criarVinculoDoClube(t, a.pool, "", "fem_base", "Treinadora da Fila", "Treinadora")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	definirCategoriasFinanceiras(t, a.pool, adminFem.ID, []string{"fem_base"})
	definirCategoriasFinanceiras(t, a.pool, adminMasc.ID, []string{"masc_comp"})
	definirCategoriasFinanceiras(t, a.pool, adminVazio.ID, []string{})

	cobrancaFemA := inserirCobrancaDoComprovante(t, a.pool, autoraFemA.ID, "fem_base", "open")
	cobrancaFemB := inserirCobrancaDoComprovante(t, a.pool, autoraFemB.ID, "fem_base", "open")
	cobrancaMasc := inserirCobrancaDoComprovante(t, a.pool, autoraMasc.ID, "masc_comp", "open")
	_ = inserirCobrancaDoComprovante(t, a.pool, autoraSemEnvio.ID, "fem_base", "open") // sem envio: nunca entra

	envioFemA := enviarPDFDaRevisao(t, a, cobrancaFemA, a.abrirSessao(t, autoraFemA), "FILA-FEMA")
	envioFemB := enviarPDFDaRevisao(t, a, cobrancaFemB, a.abrirSessao(t, autoraFemB), "FILA-FEMB")
	envioMasc := enviarPDFDaRevisao(t, a, cobrancaMasc, a.abrirSessao(t, autoraMasc), "FILA-MASC")

	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieFem := a.abrirSessao(t, adminFem)

	// Baseline do admin global na categoria com dois pendentes: prova a
	// rota e o envelope antes de qualquer negativa.
	itensFem, corpoFem := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieGlobal))
	if len(itensFem) != 2 {
		t.Fatalf("a fila fem_base do admin global tem %d item(ns), quer os 2 envios pendentes: %s", len(itensFem), corpoFem)
	}
	conferirItemDaFilaDaRevisao(t,
		itemDaFilaDaRevisaoPorEnvio(t, itensFem, envioFemA.ID),
		cobrancaFemA, "fem_base", autoraFemA.ID, "Autora Fem A",
		vencimentoDaCobrancaDaRevisao(t, a.pool, cobrancaFemA),
		lerEnvioDaRevisao(t, a.pool, envioFemA.ID))
	conferirItemDaFilaDaRevisao(t,
		itemDaFilaDaRevisaoPorEnvio(t, itensFem, envioFemB.ID),
		cobrancaFemB, "fem_base", autoraFemB.ID, "Autora Fem B",
		vencimentoDaCobrancaDaRevisao(t, a.pool, cobrancaFemB),
		lerEnvioDaRevisao(t, a.pool, envioFemB.ID))
	for _, proibido := range []string{envioMasc.ID, cobrancaMasc, `"object_key"`, "X-Amz-Signature"} {
		if bytes.Contains(corpoFem, []byte(proibido)) {
			t.Errorf("a fila fem_base expôs %q de outra categoria ou do storage: %s", proibido, corpoFem)
		}
	}

	// O admin global vê a outra categoria somente ao pedi-la.
	itensMasc, corpoMasc := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("masc_comp"), cookieGlobal))
	if len(itensMasc) != 1 || itensMasc[0].ID != envioMasc.ID || itensMasc[0].CobrancaID != cobrancaMasc {
		t.Fatalf("a fila masc_comp do admin global = %+v, quer só o envio masc: %s", itensMasc, corpoMasc)
	}
	if bytes.Contains(corpoMasc, []byte(envioFemA.ID)) {
		t.Errorf("a fila masc_comp vazou o envio fem_base: %s", corpoMasc)
	}

	// Categoria sem pendentes devolve lista vazia não nula, nunca erro.
	itensVazia, _ := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_comp"), cookieGlobal))
	if len(itensVazia) != 0 {
		t.Fatalf("a fila fem_comp sem envios = %+v, quer vazia", itensVazia)
	}

	// O admin com a categoria no escopo lê a mesma fila da categoria.
	itensEscopo, _ := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieFem))
	if len(itensEscopo) != 2 {
		t.Fatalf("a fila fem_base do admin no escopo tem %d item(ns), quer 2", len(itensEscopo))
	}

	// Fora do escopo financeiro, papel errado ou sem sessão: nada vaza.
	negados := []struct {
		nome     string
		caminho  string
		cookie   *http.Cookie
		status   int
		codigo   string
		proibido string
	}{
		{"admin no escopo pedindo outra categoria",
			caminhoDaFilaDaRevisao("masc_comp"), cookieFem, http.StatusForbidden, "forbidden", envioMasc.ID},
		{"admin de outra categoria pedindo fem_base",
			caminhoDaFilaDaRevisao("fem_base"), a.abrirSessao(t, adminMasc), http.StatusForbidden, "forbidden", envioFemA.ID},
		{"admin com escopo vazio",
			caminhoDaFilaDaRevisao("fem_base"), a.abrirSessao(t, adminVazio), http.StatusForbidden, "forbidden", envioFemA.ID},
		{"admin pendente",
			caminhoDaFilaDaRevisao("fem_base"), a.abrirSessao(t, adminPendente), http.StatusForbidden, "forbidden", envioFemA.ID},
		{"coach com vínculo de comissão",
			caminhoDaFilaDaRevisao("fem_base"), a.abrirSessao(t, coach), http.StatusForbidden, "forbidden", envioFemA.ID},
		{"atleta autora",
			caminhoDaFilaDaRevisao("fem_base"), a.abrirSessao(t, autoraFemA), http.StatusForbidden, "forbidden", envioFemA.ID},
		{"sem sessão",
			caminhoDaFilaDaRevisao("fem_base"), nil, http.StatusUnauthorized, "unauthorized", envioFemA.ID},
	}
	for _, caso := range negados {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDaRevisaoSemVazamento(t,
				buscar(t, a.servidor, caso.caminho, caso.cookie),
				caso.status, caso.codigo, caso.proibido)
		})
	}

	// A categoria é obrigatória e precisa existir no catálogo: sem ela
	// a fila inteira jamais volta como se fosse um recorte pedido.
	exigirErroDaRevisao(t, buscar(t, a.servidor, caminhoBaseDaFilaDaRevisao, cookieGlobal),
		http.StatusBadRequest, "invalid_request")
	exigirErroDaRevisao(t, buscar(t, a.servidor, caminhoBaseDaFilaDaRevisao+"?categoria=", cookieGlobal),
		http.StatusBadRequest, "invalid_request")
	exigirErroDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_master"), cookieGlobal),
		http.StatusUnprocessableEntity, "invalid_category")

	// Ler a fila não move cobrança, envio nem objeto.
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaFemA, "receipt_under_review")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaMasc, "receipt_under_review")
	if objetos := falso.objetosDoFalso(); len(objetos) != 3 {
		t.Fatalf("o bucket retém %d objeto(s) depois das leituras, quer os 3 envios", len(objetos))
	}
	exigirEnvioPendenteDaRevisao(t, lerEnvioDaRevisao(t, a.pool, envioFemA.ID))
}

// TestRevisaoConfirmarComprovantePagaERegistraAutoria cobre "Confirmar
// pagamento": o admin confirma o envio em análise, a cobrança passa a
// Paga, a auditoria fica no envio (autor, horário, resultado) com os
// demais campos intactos, o envio sai da fila, o arquivo permanece e
// uma segunda decisão sobre o mesmo envio é 409 sem efeito.
func TestRevisaoConfirmarComprovantePagaERegistraAutoria(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "revisao.confirmar.autora@siena.invalid", "Autora do Confirmar", "fem_base", "active")
	admin := a.criarContaDeCobranca(t, "revisao.confirmar.admin@siena.invalid", "admin", "active")
	adminDois := a.criarContaDeCobranca(t, "revisao.confirmar.admin.dois@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, admin.ID, []string{"fem_base"})
	definirCategoriasFinanceiras(t, a.pool, adminDois.ID, []string{"fem_base"})
	cookieAdmin := a.abrirSessao(t, admin)
	cookieDois := a.abrirSessao(t, adminDois)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdf := pdfDoComprovante("CONFIRMAR", 0)
	envio := enviarComprovanteDeAcesso(t, a, cobrancaID, a.abrirSessao(t, autora), pdf)
	antes := cobrancaPersistidaDoAtleta(t, a.pool, autora.ID)

	// Baseline: o envio está na fila antes da decisão (a rota existe é
	// provada aqui, antes de qualquer leitura das colunas de auditoria).
	itens, _ := exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieAdmin))
	_ = itemDaFilaDaRevisaoPorEnvio(t, itens, envio.ID)
	envioAntes := lerEnvioDaRevisao(t, a.pool, envio.ID)
	exigirEnvioPendenteDaRevisao(t, envioAntes)

	decisao, inicio, fim := executarConfirmacaoDaRevisao(t, a, cookieAdmin, cobrancaID, envio.ID, "fem_base", admin.ID)
	if decisao.RevisadoPor != admin.ID {
		t.Fatalf("a confirmação foi atribuída a %q, quer o admin que decidiu %q", decisao.RevisadoPor, admin.ID)
	}

	// A cobrança passa a Paga sem tocar título, valor ou vencimento.
	depois := cobrancaPersistidaDoAtleta(t, a.pool, autora.ID)
	if depois.ID != antes.ID || depois.Categoria != antes.Categoria ||
		depois.Titulo != antes.Titulo || depois.ValorCentavos != antes.ValorCentavos ||
		depois.Vencimento != antes.Vencimento || depois.AtletaID != antes.AtletaID {
		t.Errorf("a confirmação alterou dados fixos da cobrança: antes=%+v depois=%+v", antes, depois)
	}
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "paid")

	// A auditoria mora no envio revisado e em mais nenhum lugar: remetente,
	// chave, submissão idênticos; revisor, instante e resultado novos.
	envioDepois := lerEnvioDaRevisao(t, a.pool, envio.ID)
	if envioDepois.ChargeID != envioAntes.ChargeID || envioDepois.SenderID != envioAntes.SenderID ||
		envioDepois.ObjectKey != envioAntes.ObjectKey || !envioDepois.SubmittedAt.Equal(envioAntes.SubmittedAt) {
		t.Errorf("a confirmação reescreveu o envio:\nantes  = %+v\ndepois = %+v", envioAntes, envioDepois)
	}
	exigirEnvioRevisadoDaRevisao(t, envioDepois, admin.ID, "confirmed", inicio, fim)
	if respostaEm, erro := time.Parse(time.RFC3339Nano, decisao.RevisadoEm); erro != nil {
		t.Fatalf("revisado_em %q não é RFC3339: %v", decisao.RevisadoEm, erro)
	} else if delta := respostaEm.Sub(envioDepois.ReviewedAt.Time); delta < -time.Second || delta > time.Second {
		t.Errorf("revisado_em da resposta (%v) e reviewed_at persistido (%v) divergem", respostaEm, envioDepois.ReviewedAt.Time)
	}

	// Sai da fila; o objeto guardado permanece byte a byte.
	itensDepois, corpoDepois := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieAdmin))
	if len(itensDepois) != 0 {
		t.Fatalf("a fila depois da confirmação = %+v, quer vazia: %s", itensDepois, corpoDepois)
	}
	if bytes.Contains(corpoDepois, []byte(envio.ID)) {
		t.Errorf("a fila depois da confirmação ainda expõe o envio revisado: %s", corpoDepois)
	}
	objetos := falso.objetosDoFalso()
	if len(objetos) != 1 {
		t.Fatalf("o bucket retém %d objeto(s) depois da confirmação, quer o arquivo preservado", len(objetos))
	}
	for _, conteudo := range objetos {
		if !bytes.Equal(conteudo, pdf) {
			t.Errorf("o objeto do envio confirmado não é byte a byte o arquivo enviado")
		}
	}

	// Segunda decisão sobre o mesmo envio (outro admin, veredito oposto):
	// 409 e nada se move — nem a cobrança paga, nem a autoria registrada.
	estadoAntes := lerEstadoDaRevisao(t, a.pool, cobrancaID)
	exigirErroDaRevisao(t,
		requisitarDecisaoDaRevisao(t, a, caminhoRecusarDaRevisao(cobrancaID, envio.ID), origemDaWeb, cookieDois),
		http.StatusConflict, "conflict")
	exigirEstadoDaRevisaoIgual(t, estadoAntes, lerEstadoDaRevisao(t, a.pool, cobrancaID))
}

// TestRevisaoRecusarComprovanteReabreERegistraAutoria cobre a primeira
// metade de "Recusar e reenviar": o admin recusa o envio em análise, a
// cobrança volta a Em aberto, a auditoria de rejeição fica no envio, ele
// sai da fila, o arquivo permanece e uma confirmação tardia sobre ele é
// 409 sem efeito (o reenvio em si está no teste seguinte).
func TestRevisaoRecusarComprovanteReabreERegistraAutoria(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "revisao.recusar.autora@siena.invalid", "Autora do Recusar", "fem_base", "active")
	admin := a.criarContaDeCobranca(t, "revisao.recusar.admin@siena.invalid", "admin", "active")
	adminDois := a.criarContaDeCobranca(t, "revisao.recusar.admin.dois@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, admin.ID, []string{"fem_base"})
	definirCategoriasFinanceiras(t, a.pool, adminDois.ID, nil)
	cookieAdmin := a.abrirSessao(t, admin)
	cookieDois := a.abrirSessao(t, adminDois)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdf := pdfDoComprovante("RECUSAR", 0)
	envio := enviarComprovanteDeAcesso(t, a, cobrancaID, a.abrirSessao(t, autora), pdf)

	itens, _ := exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieAdmin))
	_ = itemDaFilaDaRevisaoPorEnvio(t, itens, envio.ID)
	envioAntes := lerEnvioDaRevisao(t, a.pool, envio.ID)

	_, inicio, fim := executarRecusaDaRevisao(t, a, cookieAdmin, cobrancaID, envio.ID, "fem_base", admin.ID)

	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "open")
	envioDepois := lerEnvioDaRevisao(t, a.pool, envio.ID)
	if envioDepois.SenderID != envioAntes.SenderID || envioDepois.ObjectKey != envioAntes.ObjectKey ||
		!envioDepois.SubmittedAt.Equal(envioAntes.SubmittedAt) {
		t.Errorf("a recusa reescreveu o envio:\nantes  = %+v\ndepois = %+v", envioAntes, envioDepois)
	}
	exigirEnvioRevisadoDaRevisao(t, envioDepois, admin.ID, "rejected", inicio, fim)

	itensDepois, corpoDepois := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieAdmin))
	if len(itensDepois) != 0 || bytes.Contains(corpoDepois, []byte(envio.ID)) {
		t.Fatalf("o envio recusado continua na fila: %+v (%s)", itensDepois, corpoDepois)
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 1 {
		t.Fatalf("a recusa reteve %d objeto(s), quer o arquivo preservado", len(objetos))
	}

	// Confirmar tarde demais, sobre o envio já recusado, não paga nada
	// nem sobrescreve a autoria da recusa.
	estadoAntes := lerEstadoDaRevisao(t, a.pool, cobrancaID)
	exigirErroDaRevisao(t,
		requisitarDecisaoDaRevisao(t, a, caminhoConfirmarDaRevisao(cobrancaID, envio.ID), origemDaWeb, cookieDois),
		http.StatusConflict, "conflict")
	exigirEstadoDaRevisaoIgual(t, estadoAntes, lerEstadoDaRevisao(t, a.pool, cobrancaID))
}

// TestRevisaoRecusaPermiteReenvioPreservandoAuditoriaAnterior cobre a
// segunda metade de "Recusar e reenviar": depois da recusa a cobrança
// volta a aceitar envio, o reenvio entra sozinho na fila como envio
// pendente novo, a auditoria da recusa continua intacta na linha
// anterior, e confirmar o reenvio não apaga esse histórico.
func TestRevisaoRecusaPermiteReenvioPreservandoAuditoriaAnterior(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "revisao.reenvio.autora@siena.invalid", "Autora do Reenvio", "masc_base", "active")
	adminRecusa := a.criarContaDeCobranca(t, "revisao.reenvio.recusa@siena.invalid", "admin", "active")
	adminConfirmacao := a.criarContaDeCobranca(t, "revisao.reenvio.confirmacao@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminRecusa.ID, []string{"masc_base"})
	definirCategoriasFinanceiras(t, a.pool, adminConfirmacao.ID, nil)
	cookieAutora := a.abrirSessao(t, autora)
	cookieRecusa := a.abrirSessao(t, adminRecusa)
	cookieConfirmacao := a.abrirSessao(t, adminConfirmacao)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "masc_base", "open")
	envioAnterior := enviarPDFDaRevisao(t, a, cobrancaID, cookieAutora, "REENVIO-ANTES")

	// A recusa reabre a cobrança e registra a auditoria do primeiro envio.
	_, inicioRecusa, fimRecusa := executarRecusaDaRevisao(t, a, cookieRecusa, cobrancaID, envioAnterior.ID, "masc_base", adminRecusa.ID)
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "open")
	auditoriaDaRecusa := lerEnvioDaRevisao(t, a.pool, envioAnterior.ID)
	exigirEnvioRevisadoDaRevisao(t, auditoriaDaRecusa, adminRecusa.ID, "rejected", inicioRecusa, fimRecusa)
	itens, _ := exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("masc_base"), cookieRecusa))
	if len(itens) != 0 {
		t.Fatalf("a fila depois da recusa = %+v, quer vazia", itens)
	}

	// O novo envio é aceito pela rota real de upload, nasce pendente e é
	// o único na fila — sem apagar nem reusar a linha anterior.
	envioNovo := enviarPDFDaRevisao(t, a, cobrancaID, cookieAutora, "REENVIO-DEPOIS")
	if envioNovo.ID == envioAnterior.ID {
		t.Fatalf("o reenvio reutilizou o id %q do envio recusado; cada tentativa tem o seu", envioNovo.ID)
	}
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")
	exigirEnvioPendenteDaRevisao(t, lerEnvioDaRevisao(t, a.pool, envioNovo.ID))
	exigirMesmoEnvioDaRevisao(t, auditoriaDaRecusa, lerEnvioDaRevisao(t, a.pool, envioAnterior.ID))

	itens, corpoItens := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("masc_base"), cookieConfirmacao))
	if len(itens) != 1 {
		t.Fatalf("a fila do reenvio = %+v, quer somente o envio novo: %s", itens, corpoItens)
	}
	conferirItemDaFilaDaRevisao(t, itens[0], cobrancaID, "masc_base", autora.ID, "Autora do Reenvio",
		cobrancaPersistidaDoAtleta(t, a.pool, autora.ID).Vencimento,
		lerEnvioDaRevisao(t, a.pool, envioNovo.ID))
	if bytes.Contains(corpoItens, []byte(envioAnterior.ID)) {
		t.Errorf("a fila do reenvio expõe o envio recusado anterior: %s", corpoItens)
	}

	// Confirmar o reenvio paga a cobrança com a autoria do segundo admin
	// no envio novo — e a recusa antiga continua legível na sua linha.
	_, inicioConfirmacao, fimConfirmacao := executarConfirmacaoDaRevisao(t, a, cookieConfirmacao, cobrancaID, envioNovo.ID, "masc_base", adminConfirmacao.ID)
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "paid")
	exigirEnvioRevisadoDaRevisao(t, lerEnvioDaRevisao(t, a.pool, envioNovo.ID),
		adminConfirmacao.ID, "confirmed", inicioConfirmacao, fimConfirmacao)
	exigirMesmoEnvioDaRevisao(t, auditoriaDaRecusa, lerEnvioDaRevisao(t, a.pool, envioAnterior.ID))

	itens, _ = exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("masc_base"), cookieConfirmacao))
	if len(itens) != 0 {
		t.Fatalf("a fila ao fim do reenvio confirmado = %+v, quer vazia", itens)
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 2 {
		t.Fatalf("o bucket retém %d objeto(s), quer os dois envios preservados", len(objetos))
	}
}

// resultadoDaDecisaoConcorrente carrega a resposta de um goroutine do
// teste de concorrência: qual admin decidiu, com qual veredito, e o que
// a API respondeu.
type resultadoDaDecisaoConcorrente struct {
	adminID   string
	decisao   string
	status    int
	corpo     []byte
}

// TestRevisaoDecisoesConcorrentesUmVencedorSemEfeitosDoPerdedor cobre
// "Ações conflitantes" sob concorrência de verdade: dois admins no
// escopo disparam confirmar e recusar sobre o mesmo envio ao mesmo
// tempo (largada por canal, sem sleeps); exatamente um vence com 200, o
// outro recebe 409 sem escrever nada, e o banco inteiro — status da
// cobrança, auditoria do envio, fila — é o do vencedor, único citado.
func TestRevisaoDecisoesConcorrentesUmVencedorSemEfeitosDoPerdedor(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "revisao.concorrencia.autora@siena.invalid", "Autora da Concorrência", "fem_base", "active")
	adminConfirmacao := a.criarContaDeCobranca(t, "revisao.concorrencia.confirmar@siena.invalid", "admin", "active")
	adminRecusa := a.criarContaDeCobranca(t, "revisao.concorrencia.recusar@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminConfirmacao.ID, []string{"fem_base"})
	definirCategoriasFinanceiras(t, a.pool, adminRecusa.ID, []string{"fem_base"})

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	envio := enviarPDFDaRevisao(t, a, cobrancaID, a.abrirSessao(t, autora), "CONCORRENCIA-REVISAO")

	// Baseline: o envio está na fila antes da disputa.
	itens, _ := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), a.abrirSessao(t, adminConfirmacao)))
	_ = itemDaFilaDaRevisaoPorEnvio(t, itens, envio.ID)

	disputa := []struct {
		adminID string
		cookie  *http.Cookie
		caminho string
		decisao string
	}{
		{adminConfirmacao.ID, a.abrirSessao(t, adminConfirmacao), caminhoConfirmarDaRevisao(cobrancaID, envio.ID), "confirmed"},
		{adminRecusa.ID, a.abrirSessao(t, adminRecusa), caminhoRecusarDaRevisao(cobrancaID, envio.ID), "rejected"},
	}

	resultados := make(chan resultadoDaDecisaoConcorrente, 2)
	prontos := make(chan struct{}, 2)
	inicio := make(chan struct{})
	var espera sync.WaitGroup
	espera.Add(2)
	for _, lado := range disputa {
		go func(adminID string, cookie *http.Cookie, caminho, decisao string) {
			defer espera.Done()
			prontos <- struct{}{}
			<-inicio

			req := httptest.NewRequest(http.MethodPost, caminho, bytes.NewReader([]byte("{}")))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", origemDaWeb)
			req.AddCookie(cookie)
			gravador := httptest.NewRecorder()
			a.servidor.ServeHTTP(gravador, req)
			resp := gravador.Result()
			corpo, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			resultados <- resultadoDaDecisaoConcorrente{
				adminID: adminID, decisao: decisao, status: resp.StatusCode, corpo: corpo,
			}
		}(lado.adminID, lado.cookie, lado.caminho, lado.decisao)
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
		t.Fatal("as decisões concorrentes não terminaram em 15s (provável deadlock na trava da cobrança)")
	}
	close(resultados)

	var vencedor *resultadoDaDecisaoConcorrente
	var perdedor *resultadoDaDecisaoConcorrente
	for resultado := range resultados {
		candidato := resultado
		switch candidato.status {
		case http.StatusOK:
			if vencedor != nil {
				t.Fatalf("dois vencedores: %s (%s) e %s (%s)", vencedor.adminID, vencedor.decisao, candidato.adminID, candidato.decisao)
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

	// O perdedor recebe o conflito no envelope único, sem autoria sua na
	// resposta nem no banco; o vencedor é quem a cobrança e a auditoria
	// contam, com estado e resultado coerentes entre si.
	erroPerdedor := decodificarCorpo[erroDaApi](t, perdedor.corpo)
	if erroPerdedor.Erro.Codigo != "conflict" {
		t.Fatalf("código do perdedor = %q, quer conflict (corpo: %s)", erroPerdedor.Erro.Codigo, perdedor.corpo)
	}
	if bytes.Contains(perdedor.corpo, []byte(perdedor.adminID)) {
		t.Errorf("a resposta do perdedor cita a própria autoria %q: %s", perdedor.adminID, perdedor.corpo)
	}

	estadoEsperado := "open"
	if vencedor.decisao == "confirmed" {
		estadoEsperado = "paid"
	}
	decisao := decodificarCorpo[decisaoDaRevisaoNaApi](t, vencedor.corpo)
	if decisao.ID != envio.ID || decisao.CobrancaID != cobrancaID ||
		decisao.Estado != estadoEsperado || decisao.Resultado != vencedor.decisao ||
		decisao.RevisadoPor != vencedor.adminID {
		t.Errorf("a resposta vencedora = %+v, quer envio/cobrança do caminho com %s/%s do admin %s",
			decisao, estadoEsperado, vencedor.decisao, vencedor.adminID)
	}
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, estadoEsperado)
	linha := lerEnvioDaRevisao(t, a.pool, envio.ID)
	if !linha.ReviewedBy.Valid || linha.ReviewedBy.String != vencedor.adminID {
		t.Errorf("reviewed_by persistido = %v, quer só o vencedor %q (o perdedor %q não escreve)", linha.ReviewedBy, vencedor.adminID, perdedor.adminID)
	}
	if !linha.ReviewOutcome.Valid || linha.ReviewOutcome.String != vencedor.decisao {
		t.Errorf("review_outcome persistido = %v, quer o do vencedor %q", linha.ReviewOutcome, vencedor.decisao)
	}
	if !linha.ReviewedAt.Valid {
		t.Fatal("a disputa terminou sem reviewed_at no envio vencedor")
	}

	itens, corpoItens := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), a.abrirSessao(t, adminConfirmacao)))
	if len(itens) != 0 || bytes.Contains(corpoItens, []byte(envio.ID)) {
		t.Fatalf("o envio disputado continua na fila depois da decisão: %s", corpoItens)
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 1 {
		t.Fatalf("o bucket retém %d objeto(s) depois da disputa, quer o único envio", len(objetos))
	}
}

// TestRevisaoEnvioSubstituidoNaoAfetaReenvioEmAnalise cobre "Revisão de
// comprovante substituído": com o reenvio já em análise, uma decisão que
// referencia o envio recusado anterior é rejeitada (409) nas duas
// direções e não move cobrança, auditoria anterior nem envio novo — a
// fila segue mostrando só o reenvio, ainda pendente.
func TestRevisaoEnvioSubstituidoNaoAfetaReenvioEmAnalise(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "revisao.substituido.autora@siena.invalid", "Autora do Substituído", "fem_comp", "active")
	adminUm := a.criarContaDeCobranca(t, "revisao.substituido.um@siena.invalid", "admin", "active")
	adminDois := a.criarContaDeCobranca(t, "revisao.substituido.dois@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminUm.ID, []string{"fem_comp"})
	definirCategoriasFinanceiras(t, a.pool, adminDois.ID, []string{"fem_comp"})
	cookieAutora := a.abrirSessao(t, autora)
	cookieUm := a.abrirSessao(t, adminUm)
	cookieDois := a.abrirSessao(t, adminDois)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_comp", "open")
	envioAntigo := enviarPDFDaRevisao(t, a, cobrancaID, cookieAutora, "SUBSTITUIDO-ANTIGO")

	// A recusa do primeiro envio abre a cobrança para o reenvio real.
	executarRecusaDaRevisao(t, a, cookieUm, cobrancaID, envioAntigo.ID, "fem_comp", adminUm.ID)
	envioNovo := enviarPDFDaRevisao(t, a, cobrancaID, cookieAutora, "SUBSTITUIDO-NOVO")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")

	antes := lerEstadoDaRevisao(t, a.pool, cobrancaID)

	// Decidir sobre o envio antigo — confirmar ou recusar, com qualquer
	// admin no escopo — é conflito e não toca o envio em análise.
	exigirErroDaRevisao(t,
		requisitarDecisaoDaRevisao(t, a, caminhoConfirmarDaRevisao(cobrancaID, envioAntigo.ID), origemDaWeb, cookieUm),
		http.StatusConflict, "conflict")
	exigirErroDaRevisao(t,
		requisitarDecisaoDaRevisao(t, a, caminhoRecusarDaRevisao(cobrancaID, envioAntigo.ID), origemDaWeb, cookieDois),
		http.StatusConflict, "conflict")
	exigirEstadoDaRevisaoIgual(t, antes, lerEstadoDaRevisao(t, a.pool, cobrancaID))

	// O reenvio segue pendente e sozinho na fila; o antigo segue recusado
	// com a autoria da primeira decisão.
	exigirEnvioPendenteDaRevisao(t, lerEnvioDaRevisao(t, a.pool, envioNovo.ID))
	antigoDepois := lerEnvioDaRevisao(t, a.pool, envioAntigo.ID)
	if !antigoDepois.ReviewedBy.Valid || antigoDepois.ReviewedBy.String != adminUm.ID ||
		!antigoDepois.ReviewOutcome.Valid || antigoDepois.ReviewOutcome.String != "rejected" {
		t.Errorf("a auditoria do envio substituído = %+v, quer a recusa do admin %q preservada", antigoDepois, adminUm.ID)
	}
	itens, corpoItens := exigirFilaDaRevisao(t,
		buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_comp"), cookieDois))
	if len(itens) != 1 || itens[0].ID != envioNovo.ID {
		t.Fatalf("a fila com o substituído disputado = %+v, quer só o reenvio: %s", itens, corpoItens)
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 2 {
		t.Fatalf("o bucket retém %d objeto(s), quer os dois envios preservados", len(objetos))
	}
}

// TestRevisaoAutorizacaoOrigemECorpoSemMudancaNoBanco cobre os guardas
// das ações: sem sessão, papel errado (atleta, coach com vínculo, admin
// pendente), sessão revogada, Origin ausente/alheia, escopo financeiro
// de outra categoria ou vazio e corpo que não é o {} fechado (inclusive
// a tentativa de forjar a autoria) — tudo negado sem mover um byte do
// banco nem do bucket, e o envio segue pendente na fila ao fim.
func TestRevisaoAutorizacaoOrigemECorpoSemMudancaNoBanco(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "revisao.guarda.autora@siena.invalid", "Autora da Guarda", "fem_base", "active")
	adminGlobal := a.criarContaDeCobranca(t, "revisao.guarda.global@siena.invalid", "admin", "active")
	adminFora := a.criarContaDeCobranca(t, "revisao.guarda.fora@siena.invalid", "admin", "active")
	adminVazio := a.criarContaDeCobranca(t, "revisao.guarda.vazio@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDeCobranca(t, "revisao.guarda.pendente@siena.invalid", "admin", "pending_approval")
	adminRevogado := a.criarContaDeCobranca(t, "revisao.guarda.revogado@siena.invalid", "admin", "active")
	coach := a.criarContaDeCobranca(t, "revisao.guarda.coach@siena.invalid", "coach", "active")
	criarVinculoDoClube(t, a.pool, "", "fem_base", "Treinadora da Guarda", "Treinadora")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	definirCategoriasFinanceiras(t, a.pool, adminFora.ID, []string{"masc_comp"})
	definirCategoriasFinanceiras(t, a.pool, adminVazio.ID, []string{})
	definirCategoriasFinanceiras(t, a.pool, adminRevogado.ID, nil)

	cookieAutora := a.abrirSessao(t, autora)
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieRevogado := a.abrirSessao(t, adminRevogado)
	// A versão da sessão do admin revogado avança depois do cookie: a
	// decisão seguinte tem de responder 401 na revalidação.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, adminRevogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética do admin: %v", err)
	}

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdf := pdfDoComprovante("GUARDA-REVISAO", 0)
	envio := enviarComprovanteDeAcesso(t, a, cobrancaID, cookieAutora, pdf)

	// Baseline: a fila prova a rota e o retrato do banco nasce dela.
	itens, _ := exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieGlobal))
	_ = itemDaFilaDaRevisaoPorEnvio(t, itens, envio.ID)
	antes := lerEstadoDaRevisao(t, a.pool, cobrancaID)

	caminhos := []struct {
		nome string
		path string
	}{
		{"confirmar", caminhoConfirmarDaRevisao(cobrancaID, envio.ID)},
		{"recusar", caminhoRecusarDaRevisao(cobrancaID, envio.ID)},
	}
	negados := []struct {
		nome   string
		origem string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem sessão", origemDaWeb, nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta autora", origemDaWeb, cookieAutora, http.StatusForbidden, "forbidden"},
		{"coach com vínculo", origemDaWeb, a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"admin pendente", origemDaWeb, a.abrirSessao(t, adminPendente), http.StatusForbidden, "forbidden"},
		{"admin de outra categoria", origemDaWeb, a.abrirSessao(t, adminFora), http.StatusForbidden, "forbidden"},
		{"admin com escopo vazio", origemDaWeb, a.abrirSessao(t, adminVazio), http.StatusForbidden, "forbidden"},
		{"admin global com sessão revogada", origemDaWeb, cookieRevogado, http.StatusUnauthorized, "unauthorized"},
		{"admin global sem origem", "", cookieGlobal, http.StatusForbidden, "forbidden"},
		{"admin global origem alheia", "http://malicioso.invalid", cookieGlobal, http.StatusForbidden, "forbidden"},
	}
	for _, caminho := range caminhos {
		for _, caso := range negados {
			t.Run(caminho.nome+"/"+caso.nome, func(t *testing.T) {
				exigirErroDaRevisaoSemVazamento(t,
					requisitarDecisaoDaRevisao(t, a, caminho.path, caso.origem, caso.cookie),
					caso.status, caso.codigo)
			})
		}
	}

	// O corpo fechado vazio não admite atalhos: vazio, malformado, campo
	// desconhecido — em especial forjar revisado_por — e JSON extra são
	// 400 do admin global autorizado, sem tocar o banco.
	corposInvalidos := []struct {
		nome string
		corpo string
	}{
		{"corpo vazio", ``},
		{"JSON malformado", `{"`},
		{"campo desconhecido forjando a autoria", `{"revisado_por":"` + adminFora.ID + `"}`},
		{"JSON extra depois do objeto", `{} {}`},
	}
	for _, caso := range corposInvalidos {
		t.Run("corpo/"+caso.nome, func(t *testing.T) {
			exigirErroDaRevisao(t,
				requisitarDecisaoCruDaRevisao(t, a, caminhoConfirmarDaRevisao(cobrancaID, envio.ID), []byte(caso.corpo), cookieGlobal),
				http.StatusBadRequest, "invalid_request")
		})
	}

	// Nada se moveu: cobrança, auditoria (ainda pendente), fila e o
	// objeto no bucket são exatamente os da baseline.
	exigirEstadoDaRevisaoIgual(t, antes, lerEstadoDaRevisao(t, a.pool, cobrancaID))
	exigirEnvioPendenteDaRevisao(t, lerEnvioDaRevisao(t, a.pool, envio.ID))
	itens, _ = exigirFilaDaRevisao(t, buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieGlobal))
	_ = itemDaFilaDaRevisaoPorEnvio(t, itens, envio.ID)
	objetos := falso.objetosDoFalso()
	if len(objetos) != 1 {
		t.Fatalf("o bucket retém %d objeto(s) depois das negativas, quer o único envio", len(objetos))
	}
	for _, conteudo := range objetos {
		if !bytes.Equal(conteudo, pdf) {
			t.Errorf("o objeto do envio não é mais byte a byte o arquivo enviado")
		}
	}
}

// TestRevisaoEstadosIncompativeisENaoEncontradosSemMudancaNoBanco cobre
// os estados que não admitem revisão e os endereços que não resolvem:
// envio já revisado, cobrança fora de receipt_under_review (open,
// overdue, paid, cancelled) com envio pendente de fixture, e ids
// inexistentes, malformados ou cruzados entre cobranças. Tudo 409 ou
// 404 sem mover cobrança, auditoria nem objeto. A confirmação real
// inicial prova a rota antes de qualquer negativa valer.
func TestRevisaoEstadosIncompativeisENaoEncontradosSemMudancaNoBanco(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "revisao.estados.autora@siena.invalid", "Autora dos Estados", "fem_base", "active")
	adminUm := a.criarContaDeCobranca(t, "revisao.estados.um@siena.invalid", "admin", "active")
	adminDois := a.criarContaDeCobranca(t, "revisao.estados.dois@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminUm.ID, []string{"fem_base"})
	definirCategoriasFinanceiras(t, a.pool, adminDois.ID, []string{"fem_base"})
	cookieAutora := a.abrirSessao(t, autora)
	cookieUm := a.abrirSessao(t, adminUm)
	cookieDois := a.abrirSessao(t, adminDois)

	// Baseline: uma confirmação real prova rota, auditoria e saída da
	// fila; sobre esse envio já revisado, qualquer veredito é 409.
	cobrancaBase := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	envioBase := enviarPDFDaRevisao(t, a, cobrancaBase, cookieAutora, "ESTADOS-BASE")
	executarConfirmacaoDaRevisao(t, a, cookieUm, cobrancaBase, envioBase.ID, "fem_base", adminUm.ID)
	estadoBase := lerEstadoDaRevisao(t, a.pool, cobrancaBase)

	exigirErroDaRevisao(t,
		requisitarDecisaoDaRevisao(t, a, caminhoRecusarDaRevisao(cobrancaBase, envioBase.ID), origemDaWeb, cookieDois),
		http.StatusConflict, "conflict")
	exigirErroDaRevisao(t,
		requisitarDecisaoDaRevisao(t, a, caminhoConfirmarDaRevisao(cobrancaBase, envioBase.ID), origemDaWeb, cookieDois),
		http.StatusConflict, "conflict")
	exigirEstadoDaRevisaoIgual(t, estadoBase, lerEstadoDaRevisao(t, a.pool, cobrancaBase))

	// Cobrança fora da análise com envio pendente de fixture (o estado é
	// forçado direto, como nos fixtures de acesso): confirmar e recusar
	// são 409 e o retrato não se move.
	for _, estado := range []string{"open", "overdue", "paid", "cancelled"} {
		t.Run("cobrança "+estado, func(t *testing.T) {
			cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
			envio := enviarPDFDaRevisao(t, a, cobrancaID, cookieAutora, "ESTADOS-"+strings.ToUpper(estado))
			if _, err := a.pool.Exec(t.Context(), `
UPDATE charges SET status = $2 WHERE id = $1::uuid`, cobrancaID, estado); err != nil {
				t.Fatalf("forçar a cobrança de fixture para %q: %v", estado, err)
			}
			antes := lerEstadoDaRevisao(t, a.pool, cobrancaID)

			exigirErroDaRevisao(t,
				requisitarDecisaoDaRevisao(t, a, caminhoConfirmarDaRevisao(cobrancaID, envio.ID), origemDaWeb, cookieUm),
				http.StatusConflict, "conflict")
			exigirErroDaRevisao(t,
				requisitarDecisaoDaRevisao(t, a, caminhoRecusarDaRevisao(cobrancaID, envio.ID), origemDaWeb, cookieDois),
				http.StatusConflict, "conflict")
			exigirEstadoDaRevisaoIgual(t, antes, lerEstadoDaRevisao(t, a.pool, cobrancaID))
			exigirEnvioPendenteDaRevisao(t, lerEnvioDaRevisao(t, a.pool, envio.ID))
		})
	}

	// Endereços que não resolvem são o mesmo 404 do acesso de 2.8: ids
	// inexistentes ou malformados dos dois segmentos e o cruzamento de
	// um envio sob a cobrança errada, sempre com admin no escopo.
	outraCobranca := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	envioDaOutra := enviarPDFDaRevisao(t, a, outraCobranca, cookieAutora, "ESTADOS-OUTRA")
	antesDeCruzados := lerEstadoDaRevisao(t, a.pool, cobrancaBase)
	antesDaOutra := lerEstadoDaRevisao(t, a.pool, outraCobranca)

	naoEncontrados := []struct {
		nome    string
		caminho string
	}{
		{"envio inexistente", caminhoConfirmarDaRevisao(cobrancaBase, uuidInexistenteDaCobranca)},
		{"envio malformado", caminhoConfirmarDaRevisao(cobrancaBase, "nao-e-uuid")},
		{"cobrança inexistente", caminhoRecusarDaRevisao(uuidInexistenteDaCobranca, envioBase.ID)},
		{"cobrança malformada", caminhoRecusarDaRevisao("nao-e-uuid", envioBase.ID)},
		{"envio da outra sob a base", caminhoConfirmarDaRevisao(cobrancaBase, envioDaOutra.ID)},
		{"envio da base sob a outra", caminhoRecusarDaRevisao(outraCobranca, envioBase.ID)},
	}
	for _, caso := range naoEncontrados {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDaRevisao(t,
				requisitarDecisaoDaRevisao(t, a, caso.caminho, origemDaWeb, cookieUm),
				http.StatusNotFound, "not_found")
		})
	}
	exigirEstadoDaRevisaoIgual(t, antesDeCruzados, lerEstadoDaRevisao(t, a.pool, cobrancaBase))
	exigirEstadoDaRevisaoIgual(t, antesDaOutra, lerEstadoDaRevisao(t, a.pool, outraCobranca))

	// Nenhuma negativa apaga arquivo: base + quatro estados + outra.
	if objetos := falso.objetosDoFalso(); len(objetos) != 6 {
		t.Fatalf("o bucket retém %d objeto(s) ao fim dos estados, quer os 6 envios", len(objetos))
	}
}
