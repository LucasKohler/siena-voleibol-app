package httpapi_test

// Testes das consultas financeiras de leitura (change financeiro-pix,
// publicação 3.1/3.2; contratos B07/A11/A12 da spec financeiro-pix).
// O roteador é o real, com sessão de teste e PostgreSQL descartável,
// reutilizando as fixtures de cobrancas_test.go (contas, atletas,
// escopo financeiro, vínculo de comissão) — nenhum S3 real participa:
// o detalhe de A12 é provado só com metadados de charge_receipts.
//
// CONTRATO CONGELADO, esperado da implementação. Este arquivo compila
// contra a base atual (não importa pacote nem símbolo de produção novo)
// e falha pelo comportamento ausente: nenhuma das três rotas existe
// ainda, então o roteador responde 404 e a primeira asserção de sucesso
// de cada teste derruba o teste (vermelho funcional, sem skip como prova
// e sem símbolo inexistente). Os casos 403/404 ficam depois de um
// sucesso do mesmo teste de propósito: provada a rota, o erro deles é
// decisão de autorização/posse, nunca a ausência da rota.
//
//	B07  GET /api/admin/cobrancas/destinatarios?categoria=<id>
//	  Leitura privada sem Origin, como as demais leituras: sessão,
//	  ExigirAdmin e escopo financeiro revalidados a cada pedido
//	  (mesma guarda da fila de B06: finance_category_ids NULL =
//	  todas as categorias, lista = somente as indicadas, vazia =
//	  nenhuma; comissão em category_staff jamais concede).
//	  sucesso: 200, Cache-Control: no-store, envelope exato
//	    {"atletas":[{"id","nome"}]}, lista sempre não nula ([]) —
//	    somente contas athlete ativas cuja ficha está na categoria
//	    pedida, ordenadas por nome e, no empate, por id (a mesma
//	    ordem estável do elenco do Clube). Ler não cria cobrança
//	    nem aviso.
//	  401 unauthorized      sem sessão válida ou versão revogada
//	  403 forbidden         papel != admin ativo (atleta, coach,
//	                        admin pendente) ou admin fora do escopo
//	                        financeiro da categoria pedida
//	  400 invalid_request   categoria ausente, vazia ou só espaços
//	                        (antes de qualquer SQL, como na fila)
//	  422 invalid_category  categoria fora do catálogo categories;
//	                        o catálogo precede o escopo, como no
//	                        validador de B07: admin restrito pedindo
//	                        categoria desconhecida recebe 422, não 403
//
//	A11  GET /api/atleta/cobrancas
//	  Leitura privada sem Origin, atleta ativo (ExigirAtletaAtivo)
//	  com sessão revalidada a cada pedido.
//	  sucesso: 200, no-store, envelope exato
//	    {"cobrancas":[{"id","categoria","titulo","valor_centavos",
//	      "vencimento","status"}]}, lista sempre não nula ([]).
//	    Somente cobranças do titular da sessão (athlete_id), em
//	    qualquer estado persistido — inclusive cancelled, que
//	    permanece consultável no histórico. A ordem da lista não
//	    é contratual; o teste compara por id.
//	  401/403                as mesmas guardas das demais leituras
//
//	A12  GET /api/atleta/cobrancas/{id}
//	  Mesma guarda de A11. Sucesso: 200, no-store, o objeto da
//	  cobrança no formato de A11 acrescido de "comprovantes" —
//	  envelope exato {"id","categoria","titulo","valor_centavos",
//	  "vencimento","status","comprovantes":[{"id","enviado_em",
//	  "resultado"}]}, comprovantes sempre não nulo ([] quando a
//	  cobrança nunca recebeu envio), em ordem cronológica de
//	  enviado_em (submitted_at) e id. enviado_em é o instante
//	  RFC3339 de submitted_at; resultado é review_outcome da
//	  coluna: null enquanto o envio está pendente de decisão e,
//	  depois dela, exatamente "confirmed" ou "rejected" como
//	  gravados. Nenhum byte da resposta carrega object_key, URL
//	  assinada, reviewed_by/reviewed_at, hash da conta ou segredo
//	  de storage: metadado de leitura, nunca o arquivo.
//	  404 not_found uniforme: id inexistente, malformado ou de
//	  cobrança de outro titular recebem o mesmo status, código,
//	  mensagem e corpo — a posse alheia nunca vaza nem se distingue
//	  da inexistência.
//
//	valor_centavos, nas duas consultas de atleta, é STRING decimal
//	exata em centavos (nunca número JSON): amount_cents é bigint e
//	o valor transportado precisa sobreviver intacto além de
//	MAX_SAFE_INTEGER do JavaScript (9007199254740991), provado aqui
//	com 9007199254740993 cobrado e conferido byte a byte. Vencimento
//	é a data civil YYYY-MM-DD de due_date, nunca um instante.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// caminhoDaConsultaDeDestinatarios é a leitura de seleção de B07.
const caminhoDaConsultaDeDestinatarios = "/api/admin/cobrancas/destinatarios"

// caminhoDasCobrancasConsultadasDoAtleta é a lista de A11; o detalhe
// de A12 é este caminho acrescido do id da cobrança.
const caminhoDasCobrancasConsultadasDoAtleta = "/api/atleta/cobrancas"

// valorGrandeDaConsulta é 2 maior que MAX_SAFE_INTEGER
// (9007199254740991): um number JSON perderia os últimos bits no
// JavaScript, a string decimal exata não.
const valorGrandeDaConsulta = "9007199254740993"

// caminhoDosDestinatariosDaConsulta monta a leitura com a categoria
// na query, como o seletor de B07 a pede.
func caminhoDosDestinatariosDaConsulta(categoria string) string {
	return caminhoDaConsultaDeDestinatarios + "?categoria=" + url.QueryEscape(categoria)
}

// caminhoDaCobrancaConsultadaDoAtleta monta o detalhe de A12.
func caminhoDaCobrancaConsultadaDoAtleta(cobrancaID string) string {
	return caminhoDasCobrancasConsultadasDoAtleta + "/" + cobrancaID
}

// atletaDestinatarioDaConsulta é um item da seleção de B07: só id e
// nome, nenhum dado da ficha além do que a tela de publicação usa.
type atletaDestinatarioDaConsulta struct {
	ID   string `json:"id"`
	Nome string `json:"nome"`
}

// listaDeAtletasDestinatariosDaConsulta é o envelope exato de B07.
type listaDeAtletasDestinatariosDaConsulta struct {
	Atletas []atletaDestinatarioDaConsulta `json:"atletas"`
}

// cobrancaConsultadaDoAtleta é um item das consultas de A11/A12.
// ValorCentavos é string de propósito: é o contrato que preserva o
// bigint exato além de MAX_SAFE_INTEGER.
type cobrancaConsultadaDoAtleta struct {
	ID            string `json:"id"`
	Categoria     string `json:"categoria"`
	Titulo        string `json:"titulo"`
	ValorCentavos string `json:"valor_centavos"`
	Vencimento    string `json:"vencimento"`
	Status        string `json:"status"`
}

// listaDeCobrancasConsultadasDoAtleta é o envelope exato de A11.
type listaDeCobrancasConsultadasDoAtleta struct {
	Cobrancas []cobrancaConsultadaDoAtleta `json:"cobrancas"`
}

// comprovanteDoHistoricoConsultado é um envio no histórico de A12:
// metadado de leitura apenas — id, instante do envio e resultado da
// revisão (null antes da decisão). Ponteiro para distinguir o null
// transportado de um resultado vazio.
type comprovanteDoHistoricoConsultado struct {
	ID        string  `json:"id"`
	EnviadoEm string  `json:"enviado_em"`
	Resultado *string `json:"resultado"`
}

// detalheDaCobrancaConsultadaDoAtleta é a resposta exata de A12: a
// cobrança de A11 acrescida do histórico de comprovantes.
type detalheDaCobrancaConsultadaDoAtleta struct {
	ID            string                             `json:"id"`
	Categoria     string                             `json:"categoria"`
	Titulo        string                             `json:"titulo"`
	ValorCentavos string                             `json:"valor_centavos"`
	Vencimento    string                             `json:"vencimento"`
	Status        string                             `json:"status"`
	Comprovantes  []comprovanteDoHistoricoConsultado `json:"comprovantes"`
}

// inserirCobrancaDaConsulta grava uma cobrança de fixture com título,
// valor (string decimal, como o bigint pede), vencimento civil e
// estado pedidos — os estados pós-criação que a leitura precisa
// atravessar sem passar pela criação de B07.
func inserirCobrancaDaConsulta(
	t *testing.T,
	pool *pgxpool.Pool,
	atletaID, categoria, titulo, valorCentavos, vencimento, status string,
) string {
	t.Helper()

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, $3, $4::bigint, $5::date, $6)
RETURNING id::text`,
		categoria, atletaID, titulo, valorCentavos, vencimento, status).Scan(&id)
	if err != nil {
		t.Fatalf("inserir a cobrança de fixture %q do atleta %q: %v", titulo, atletaID, err)
	}
	return id
}

// inserirComprovanteDaConsulta grava um envio de fixture com chave de
// objeto sintética e distinta, instante de envio controlado e
// resultado da revisão pedido: nil deixa os três campos de revisão
// nulos (pendente); um resultado grava auditoria coerente com a
// decisão, como a revisão de 2.10 faz. Nenhum objeto sobe a S3: a
// consulta de A12 é de metadados e não pode depender do storage.
func inserirComprovanteDaConsulta(
	t *testing.T,
	pool *pgxpool.Pool,
	cobrancaID, remetenteID, chaveDoObjeto string,
	enviadoEm time.Time,
	resultado *string,
	revisorID string,
) string {
	t.Helper()

	var id string
	var err error
	if resultado == nil {
		err = pool.QueryRow(t.Context(), `
INSERT INTO charge_receipts (charge_id, sender_id, object_key, submitted_at)
VALUES ($1::uuid, $2::uuid, $3, $4)
RETURNING id::text`, cobrancaID, remetenteID, chaveDoObjeto, enviadoEm).Scan(&id)
	} else {
		err = pool.QueryRow(t.Context(), `
INSERT INTO charge_receipts (charge_id, sender_id, object_key, submitted_at,
                             reviewed_by, reviewed_at, review_outcome)
VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6, $7)
RETURNING id::text`, cobrancaID, remetenteID, chaveDoObjeto, enviadoEm,
			revisorID, enviadoEm.Add(time.Hour), *resultado).Scan(&id)
	}
	if err != nil {
		t.Fatalf("inserir o comprovante de fixture %q da cobrança %q: %v", chaveDoObjeto, cobrancaID, err)
	}
	return id
}

// inicioDoMesDasConsultasFinanceiras devolve o primeiro instante do mês
// corrente no fuso do clube (America/Sao_Paulo, UTC-3), usado para ancorar
// as confirmações do resumo mensal sem depender do fuso da máquina.
func inicioDoMesDasConsultasFinanceiras() time.Time {
	local := time.FixedZone("America/Sao_Paulo", -3*60*60)
	agora := time.Now().In(local)
	return time.Date(agora.Year(), agora.Month(), 1, 0, 0, 0, 0, local)
}

// resultadoDaConsulta aponta o resultado de um envio já decidido da
// fixture; sem decisão, o envio nasce com resultado nil (null na API).
func resultadoDaConsulta(resultado string) *string {
	return &resultado
}

// exigirErroDaConsulta confere status, cache privado e código exatos
// do envelope único e devolve os bytes crus, para o 404 uniforme de
// A12 poder provar que os corpos são idênticos byte a byte.
func exigirErroDaConsulta(t *testing.T, resp *http.Response, status int, codigo string) []byte {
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
	return corpo
}

// exigirSemSegredosDaConsulta prova que nenhum token proibido
// (chave de objeto, assinatura, revisor, hash da conta, segredo do
// ambiente ou URL) aparece nos bytes transportados.
func exigirSemSegredosDaConsulta(t *testing.T, corpo []byte, proibidos ...string) {
	t.Helper()

	for _, proibido := range proibidos {
		if proibido == "" {
			continue
		}
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a resposta expôs %q, que não pode trafegar: %s", proibido, corpo)
		}
	}
}

// exigirValorCentavosEmTextoDaConsulta confere o centavo exato da
// string transportada: decimal canônico que um int64 lê e regrava
// idêntico, sem notação científica nem perda de precisão.
func exigirValorCentavosEmTextoDaConsulta(t *testing.T, valor string) {
	t.Helper()

	interpretado, err := strconv.ParseInt(valor, 10, 64)
	if err != nil {
		t.Fatalf("valor_centavos = %q não é decimal inteiro: %v", valor, err)
	}
	if strconv.FormatInt(interpretado, 10) != valor {
		t.Fatalf("valor_centavos = %q não é a forma canônica de %d centavos", valor, interpretado)
	}
}

// exigirVencimentoCivilDaConsulta confere a data civil estrita
// YYYY-MM-DD: o texto parseia e se regrava idêntico, sem hora nem fuso.
func exigirVencimentoCivilDaConsulta(t *testing.T, vencimento string) {
	t.Helper()

	parsed, err := time.Parse("2006-01-02", vencimento)
	if err != nil || parsed.Format("2006-01-02") != vencimento {
		t.Fatalf("vencimento = %q, quer data civil YYYY-MM-DD", vencimento)
	}
}

// exigirItensDeCobrancaConsultada confere os bytes crus de um item de
// cobrança: conjunto exato de campos e valor_centavos transportado
// como string JSON (o primeiro byte do token é uma aspa), nunca
// número — a prova crua do contrato além de MAX_SAFE_INTEGER.
func exigirItensDeCobrancaConsultada(t *testing.T, itens []map[string]json.RawMessage, comComprovantes bool) {
	t.Helper()

	campos := []string{"id", "categoria", "titulo", "valor_centavos", "vencimento", "status"}
	if comComprovantes {
		campos = append(campos, "comprovantes")
	}
	for _, item := range itens {
		exigirCamposDoObjeto(t, item, campos...)
		bruto := item["valor_centavos"]
		if len(bruto) == 0 || bruto[0] != '"' {
			t.Fatalf("valor_centavos não viajou como string JSON: %s", bruto)
		}
	}
}

// exigirListaDeDestinatarios aceita só o sucesso de B07: 200 sem
// cache, envelope exato {"atletas":[...]} não nulo e itens exatos
// {id,nome} com id em UUID canônico.
func exigirListaDeDestinatarios(t *testing.T, resp *http.Response) ([]atletaDestinatarioDaConsulta, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &envelope); err != nil {
		t.Fatalf("a resposta não é um objeto JSON: %v (%s)", err, corpo)
	}
	exigirCamposDoObjeto(t, envelope, "atletas")
	var itens []map[string]json.RawMessage
	if err := json.Unmarshal(envelope["atletas"], &itens); err != nil {
		t.Fatalf("atletas não é uma lista de objetos: %v (%s)", err, corpo)
	}
	for _, item := range itens {
		exigirCamposDoObjeto(t, item, "id", "nome")
	}

	lista := decodificarCorpo[listaDeAtletasDestinatariosDaConsulta](t, corpo)
	if lista.Atletas == nil {
		t.Fatalf("atletas veio null; quer lista (mesmo vazia): %s", corpo)
	}
	for _, atleta := range lista.Atletas {
		exigirUUIDDeCobranca(t, atleta.ID)
		if strings.TrimSpace(atleta.Nome) == "" {
			t.Errorf("o atleta destinatário %q veio sem nome: %s", atleta.ID, corpo)
		}
	}
	return lista.Atletas, corpo
}

// exigirListaDeCobrancasDoAtleta aceita só o sucesso de A11: 200 sem
// cache, envelope exato {"cobrancas":[...]} não nulo, itens exatos
// com valor em string decimal e vencimento civil.
func exigirListaDeCobrancasDoAtleta(t *testing.T, resp *http.Response) ([]cobrancaConsultadaDoAtleta, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &envelope); err != nil {
		t.Fatalf("a resposta não é um objeto JSON: %v (%s)", err, corpo)
	}
	exigirCamposDoObjeto(t, envelope, "cobrancas")
	var itens []map[string]json.RawMessage
	if err := json.Unmarshal(envelope["cobrancas"], &itens); err != nil {
		t.Fatalf("cobrancas não é uma lista de objetos: %v (%s)", err, corpo)
	}
	exigirItensDeCobrancaConsultada(t, itens, false)

	lista := decodificarCorpo[listaDeCobrancasConsultadasDoAtleta](t, corpo)
	if lista.Cobrancas == nil {
		t.Fatalf("cobrancas veio null; quer lista (mesmo vazia): %s", corpo)
	}
	for _, cobranca := range lista.Cobrancas {
		exigirUUIDDeCobranca(t, cobranca.ID)
		exigirValorCentavosEmTextoDaConsulta(t, cobranca.ValorCentavos)
		exigirVencimentoCivilDaConsulta(t, cobranca.Vencimento)
	}
	return lista.Cobrancas, corpo
}

// exigirDetalheDeCobrancaDoAtleta aceita só o sucesso de A12: 200 sem
// cache, objeto exato da cobrança acrescido de comprovantes não nulo,
// cada comprovante com {id,enviado_em,resultado} exatos e o instante
// parseável em RFC3339.
func exigirDetalheDeCobrancaDoAtleta(t *testing.T, resp *http.Response) (detalheDaCobrancaConsultadaDoAtleta, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	var objeto map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &objeto); err != nil {
		t.Fatalf("a resposta não é um objeto JSON: %v (%s)", err, corpo)
	}
	exigirItensDeCobrancaConsultada(t, []map[string]json.RawMessage{objeto}, true)
	var comprovantes []map[string]json.RawMessage
	if err := json.Unmarshal(objeto["comprovantes"], &comprovantes); err != nil {
		t.Fatalf("comprovantes não é uma lista de objetos: %v (%s)", err, corpo)
	}
	for _, comprovante := range comprovantes {
		exigirCamposDoObjeto(t, comprovante, "id", "enviado_em", "resultado")
	}

	detalhe := decodificarCorpo[detalheDaCobrancaConsultadaDoAtleta](t, corpo)
	if detalhe.Comprovantes == nil {
		t.Fatalf("comprovantes veio null; quer lista (mesmo vazia): %s", corpo)
	}
	exigirUUIDDeCobranca(t, detalhe.ID)
	exigirValorCentavosEmTextoDaConsulta(t, detalhe.ValorCentavos)
	exigirVencimentoCivilDaConsulta(t, detalhe.Vencimento)
	for _, comprovante := range detalhe.Comprovantes {
		exigirUUIDDeCobranca(t, comprovante.ID)
		if _, err := time.Parse(time.RFC3339Nano, comprovante.EnviadoEm); err != nil {
			t.Errorf("enviado_em = %q não é RFC3339: %v", comprovante.EnviadoEm, err)
		}
	}
	return detalhe, corpo
}

// exigirCobrancasConsultadasIgual compara a lista de A11 com o
// esperado por id: a ordem não é contratual, mas o conjunto, os
// campos e a ausência de repetidos são.
func exigirCobrancasConsultadasIgual(
	t *testing.T,
	obtidas []cobrancaConsultadaDoAtleta,
	esperadas []cobrancaConsultadaDoAtleta,
	corpo []byte,
) {
	t.Helper()

	if len(obtidas) != len(esperadas) {
		t.Fatalf("a lista tem %d cobrança(s), quer %d: %s", len(obtidas), len(esperadas), corpo)
	}
	porID := make(map[string]cobrancaConsultadaDoAtleta, len(esperadas))
	for _, esperada := range esperadas {
		porID[esperada.ID] = esperada
	}
	vistos := make(map[string]bool, len(obtidas))
	for _, obtida := range obtidas {
		esperada, existe := porID[obtida.ID]
		if !existe {
			t.Errorf("a cobrança %q não pertence ao esperado: %s", obtida.ID, corpo)
			continue
		}
		if vistos[obtida.ID] {
			t.Errorf("a cobrança %q repetiu na lista: %s", obtida.ID, corpo)
		}
		vistos[obtida.ID] = true
		if obtida != esperada {
			t.Errorf("cobrança obtida = %+v, quer %+v", obtida, esperada)
		}
	}
}

// TestConsultasDestinatariosContratoListaAtivosDaCategoriaAutorizada
// cobre a seleção de B07: a leitura devolve somente atletas ativos
// da categoria pedida, em ordem estável de nome e id, para o admin
// global e para o admin restrito à categoria — e não move nada.
func TestConsultasDestinatariosContratoListaAtivosDaCategoriaAutorizada(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "consulta.destinos.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	adminRestrito := a.criarContaDeCobranca(t, "consulta.destinos.restrito@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminRestrito.ID, []string{"fem_base"})
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieRestrito := a.abrirSessao(t, adminRestrito)

	// Inserção fora da ordem alfabética de propósito: a lista sai em
	// nome, e o empate de nome desempata no id.
	zuleica := a.criarAtletaDeCobranca(t, "consulta.destinos.zuleica@siena.invalid", "Zuleica Prado", "fem_base", "active")
	anaSegunda := a.criarAtletaDeCobranca(t, "consulta.destinos.ana2@siena.invalid", "Ana Beatriz", "fem_base", "active")
	marina := a.criarAtletaDeCobranca(t, "consulta.destinos.marina@siena.invalid", "Marina Costa", "fem_base", "active")
	anaPrimeira := a.criarAtletaDeCobranca(t, "consulta.destinos.ana1@siena.invalid", "Ana Beatriz", "fem_base", "active")
	_ = a.criarAtletaDeCobranca(t, "consulta.destinos.pendente@siena.invalid", "Beatriz Pendente", "fem_base", "pending_approval")
	_ = a.criarAtletaDeCobranca(t, "consulta.destinos.rejeitada@siena.invalid", "Carla Rejeitada", "fem_base", "rejected")
	carlos := a.criarAtletaDeCobranca(t, "consulta.destinos.carlos@siena.invalid", "Carlos Masculino", "masc_comp", "active")
	_ = a.criarAtletaDeCobranca(t, "consulta.destinos.davi@siena.invalid", "Davi Pendente", "masc_base", "pending_approval")
	// A comissão da categoria não é atleta destinatário de cobrança.
	criarVinculoDoClube(t, a.pool, "", "fem_base", "Comissao Nao Atleta", "Treinadora")

	idsAna := []string{anaPrimeira.ID, anaSegunda.ID}
	sort.Strings(idsAna)
	esperados := []atletaDestinatarioDaConsulta{
		{ID: idsAna[0], Nome: "Ana Beatriz"},
		{ID: idsAna[1], Nome: "Ana Beatriz"},
		{ID: marina.ID, Nome: "Marina Costa"},
		{ID: zuleica.ID, Nome: "Zuleica Prado"},
	}

	atletas, corpo := exigirListaDeDestinatarios(t,
		buscar(t, a.servidor, caminhoDosDestinatariosDaConsulta("fem_base"), cookieGlobal))
	if len(atletas) != len(esperados) {
		t.Fatalf("os destinatários de fem_base = %+v, quer %d ativas em ordem: %s", atletas, len(esperados), corpo)
	}
	for indice, esperado := range esperados {
		if atletas[indice] != esperado {
			t.Errorf("destinatário[%d] = %+v, quer %+v (só ativas da categoria, em nome e id)", indice, atletas[indice], esperado)
		}
	}
	for _, proibido := range []string{carlos.ID, "Beatriz Pendente", "Carla Rejeitada", "Comissao Nao Atleta", a.hash} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a seleção vazou %q para fora do recorte: %s", proibido, corpo)
		}
	}
	// Ler é ler: nenhuma cobrança nem aviso nasce da consulta.
	if total := contarCobrancas(t, a.pool); total != 0 {
		t.Fatalf("a consulta gravou %d cobrança(s), quer 0", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 0 {
		t.Fatalf("a consulta publicou %d aviso(s), quer 0", total)
	}

	// O admin restrito à categoria recebe exatamente a mesma seleção.
	restritos, corpoRestrito := exigirListaDeDestinatarios(t,
		buscar(t, a.servidor, caminhoDosDestinatariosDaConsulta("fem_base"), cookieRestrito))
	if len(restritos) != len(esperados) {
		t.Fatalf("a seleção do restrito = %+v, quer as mesmas %d: %s", restritos, len(esperados), corpoRestrito)
	}
	for indice, esperado := range esperados {
		if restritos[indice] != esperado {
			t.Errorf("restrito[%d] = %+v, quer %+v", indice, restritos[indice], esperado)
		}
	}

	// Outra categoria do admin global: só o atleta ativo dela.
	masculinos, corpoMasc := exigirListaDeDestinatarios(t,
		buscar(t, a.servidor, caminhoDosDestinatariosDaConsulta("masc_comp"), cookieGlobal))
	if len(masculinos) != 1 || masculinos[0] != (atletaDestinatarioDaConsulta{ID: carlos.ID, Nome: "Carlos Masculino"}) {
		t.Fatalf("os destinatários de masc_comp = %+v, quer só Carlos: %s", masculinos, corpoMasc)
	}

	// Categoria conhecida sem nenhuma atleta ativa: lista vazia não
	// nula, nunca null nem erro de destinatário (a leitura só projeta).
	vazios, corpoVazio := exigirListaDeDestinatarios(t,
		buscar(t, a.servidor, caminhoDosDestinatariosDaConsulta("masc_base"), cookieGlobal))
	if len(vazios) != 0 {
		t.Fatalf("masc_base sem ativas devolveu %+v, quer lista vazia", vazios)
	}
	if !bytes.Contains(corpoVazio, []byte(`"atletas":[]`)) {
		t.Errorf("a lista vazia não viajou como []: %s", corpoVazio)
	}
}

// TestConsultasDestinatariosContratoAutorizacaoEErrosDaCategoria
// cobre a guarda de B07: sem sessão 401; atleta, coach com vínculo,
// admin pendente, admin sem escopo e admin restrito fora do escopo
// 403; categoria ausente/vazia 400; desconhecida 422 — inclusive
// para o admin restrito, porque o catálogo precede o escopo.
func TestConsultasDestinatariosContratoAutorizacaoEErrosDaCategoria(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "consulta.destinos.erros.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	adminRestrito := a.criarContaDeCobranca(t, "consulta.destinos.erros.restrito@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminRestrito.ID, []string{"fem_base"})
	adminSemEscopo := a.criarContaDeCobranca(t, "consulta.destinos.erros.vazio@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminSemEscopo.ID, []string{})
	adminPendente := a.criarContaDeCobranca(t, "consulta.destinos.erros.pendente@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDeCobranca(t, "consulta.destinos.erros.coach@siena.invalid", "coach", "active")
	// O vínculo de comissão na categoria NÃO concede seleção financeira.
	criarVinculoDoClube(t, a.pool, "", "fem_base", "Tecnica da Consulta", "Tecnica")
	atleta := a.criarAtletaDeCobranca(t, "consulta.destinos.erros.atleta@siena.invalid", "Alvo Da Consulta", "fem_base", "active")

	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieRestrito := a.abrirSessao(t, adminRestrito)
	cookieSemEscopo := a.abrirSessao(t, adminSemEscopo)
	cookiePendente := a.abrirSessao(t, adminPendente)
	cookieCoach := a.abrirSessao(t, coach)
	cookieAtleta := a.abrirSessao(t, atleta)

	// Baseline primeiro: sem a rota, o teste cai aqui, nunca num
	// 403/422 que passaria de graça pela ausência do recurso.
	baseline, corpoBaseline := exigirListaDeDestinatarios(t,
		buscar(t, a.servidor, caminhoDosDestinatariosDaConsulta("fem_base"), cookieRestrito))
	if len(baseline) != 1 || baseline[0].ID != atleta.ID {
		t.Fatalf("a baseline devolveu %+v, quer a atleta da categoria: %s", baseline, corpoBaseline)
	}

	casos := []struct {
		nome    string
		caminho string
		cookie  *http.Cookie
		status  int
		codigo  string
	}{
		{"sem sessão", caminhoDosDestinatariosDaConsulta("fem_base"), nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta ativa", caminhoDosDestinatariosDaConsulta("fem_base"), cookieAtleta, http.StatusForbidden, "forbidden"},
		{"coach com vínculo de comissão", caminhoDosDestinatariosDaConsulta("fem_base"), cookieCoach, http.StatusForbidden, "forbidden"},
		{"admin pendente", caminhoDosDestinatariosDaConsulta("fem_base"), cookiePendente, http.StatusForbidden, "forbidden"},
		{"admin com escopo vazio", caminhoDosDestinatariosDaConsulta("fem_base"), cookieSemEscopo, http.StatusForbidden, "forbidden"},
		{"admin restrito fora do escopo", caminhoDosDestinatariosDaConsulta("masc_comp"), cookieRestrito, http.StatusForbidden, "forbidden"},
		{"categoria ausente", caminhoDaConsultaDeDestinatarios, cookieGlobal, http.StatusBadRequest, "invalid_request"},
		{"categoria vazia", caminhoDosDestinatariosDaConsulta(""), cookieGlobal, http.StatusBadRequest, "invalid_request"},
		{"categoria só com espaços", caminhoDosDestinatariosDaConsulta("   "), cookieGlobal, http.StatusBadRequest, "invalid_request"},
		{"categoria desconhecida do global", caminhoDosDestinatariosDaConsulta("fem_master"), cookieGlobal, http.StatusUnprocessableEntity, "invalid_category"},
		{"categoria desconhecida do restrito", caminhoDosDestinatariosDaConsulta("fem_master"), cookieRestrito, http.StatusUnprocessableEntity, "invalid_category"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDaConsulta(t, buscar(t, a.servidor, caso.caminho, caso.cookie), caso.status, caso.codigo)
		})
	}

	// Nenhuma negativa muda o estado: a baseline continua legível.
	if total := contarCobrancas(t, a.pool); total != 0 {
		t.Fatalf("as negativas gravaram %d cobrança(s), quer 0", total)
	}
	depois, corpoDepois := exigirListaDeDestinatarios(t,
		buscar(t, a.servidor, caminhoDosDestinatariosDaConsulta("fem_base"), cookieRestrito))
	if len(depois) != 1 || depois[0].ID != atleta.ID {
		t.Fatalf("a seleção depois das negativas = %+v, quer a atleta: %s", depois, corpoDepois)
	}

	// A sessão é revalidada a cada pedido: a versão avançada depois
	// do cookie derruba a mesma sessão que a baseline acabou de usar.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, adminRestrito.ID); err != nil {
		t.Fatalf("revogar a sessão sintética do admin restrito: %v", err)
	}
	exigirErroDaConsulta(t,
		buscar(t, a.servidor, caminhoDosDestinatariosDaConsulta("fem_base"), cookieRestrito),
		http.StatusUnauthorized, "unauthorized")
}

// TestConsultasCobrancasDoAtletaContratoListaSomenteTitularEmTodosOsEstados
// cobre A11: a lista traz somente as cobranças da titular, em todos
// os estados persistidos — com o valor grande transportado como
// string decimal exata e o vencimento como data civil — e nenhuma
// cobrança, título ou id da outra atleta.
func TestConsultasCobrancasDoAtletaContratoListaSomenteTitularEmTodosOsEstados(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	titular := a.criarAtletaDeCobranca(t, "consulta.lista.titular@siena.invalid", "Titular Da Lista", "fem_base", "active")
	outra := a.criarAtletaDeCobranca(t, "consulta.lista.outra@siena.invalid", "Outra Titular", "fem_base", "active")
	semCobrancas := a.criarAtletaDeCobranca(t, "consulta.lista.vazia@siena.invalid", "Sem Cobrancas", "fem_comp", "active")
	pendente := a.criarAtletaDeCobranca(t, "consulta.lista.pendente@siena.invalid", "Titular Pendente", "fem_base", "pending_approval")
	admin := a.criarContaDeCobranca(t, "consulta.lista.admin@siena.invalid", "admin", "active")
	coach := a.criarContaDeCobranca(t, "consulta.lista.coach@siena.invalid", "coach", "active")

	cookieTitular := a.abrirSessao(t, titular)
	cookieOutra := a.abrirSessao(t, outra)
	cookieSemCobrancas := a.abrirSessao(t, semCobrancas)
	cookiePendente := a.abrirSessao(t, pendente)
	cookieAdmin := a.abrirSessao(t, admin)
	cookieCoach := a.abrirSessao(t, coach)

	esperadas := []cobrancaConsultadaDoAtleta{
		{
			ID: inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
				"Mensalidade de dezembro", "2590", "2026-12-20", "open"),
			Categoria: "fem_base", Titulo: "Mensalidade de dezembro",
			ValorCentavos: "2590", Vencimento: "2026-12-20", Status: "open",
		},
		{
			ID: inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
				"Taxa de torneio", valorGrandeDaConsulta, "2026-01-05", "overdue"),
			Categoria: "fem_base", Titulo: "Taxa de torneio",
			ValorCentavos: valorGrandeDaConsulta, Vencimento: "2026-01-05", Status: "overdue",
		},
		{
			ID: inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
				"Mensalidade em analise", "123456789012345678", "2026-02-10", "receipt_under_review"),
			Categoria: "fem_base", Titulo: "Mensalidade em analise",
			ValorCentavos: "123456789012345678", Vencimento: "2026-02-10", Status: "receipt_under_review",
		},
		{
			ID: inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
				"Mensalidade paga", "777", "2025-11-30", "paid"),
			Categoria: "fem_base", Titulo: "Mensalidade paga",
			ValorCentavos: "777", Vencimento: "2025-11-30", Status: "paid",
		},
		{
			ID: inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
				"Cobranca cancelada", "42", "2025-10-01", "cancelled"),
			Categoria: "fem_base", Titulo: "Cobranca cancelada",
			ValorCentavos: "42", Vencimento: "2025-10-01", Status: "cancelled",
		},
	}
	esperadasDaOutra := []cobrancaConsultadaDoAtleta{
		{
			ID: inserirCobrancaDaConsulta(t, a.pool, outra.ID, "fem_base",
				"Titulo secreto da outra", "9999", "2026-12-01", "open"),
			Categoria: "fem_base", Titulo: "Titulo secreto da outra",
			ValorCentavos: "9999", Vencimento: "2026-12-01", Status: "open",
		},
		{
			ID: inserirCobrancaDaConsulta(t, a.pool, outra.ID, "fem_base",
				"Outra paga", "8888", "2025-09-09", "paid"),
			Categoria: "fem_base", Titulo: "Outra paga",
			ValorCentavos: "8888", Vencimento: "2025-09-09", Status: "paid",
		},
	}

	// Baseline da titular: o conjunto exato, com o valor acima de
	// MAX_SAFE_INTEGER presente como string byte a byte.
	obtidas, corpo := exigirListaDeCobrancasDoAtleta(t,
		buscar(t, a.servidor, caminhoDasCobrancasConsultadasDoAtleta, cookieTitular))
	exigirCobrancasConsultadasIgual(t, obtidas, esperadas, corpo)
	if !bytes.Contains(corpo, []byte(`"valor_centavos":"`+valorGrandeDaConsulta+`"`)) {
		t.Errorf("o valor grande não viajou como string decimal exata: %s", corpo)
	}
	if bytes.Contains(corpo, []byte(`"valor_centavos":`+valorGrandeDaConsulta)) {
		t.Errorf("o valor grande viajou como número JSON e perderia precisão: %s", corpo)
	}
	for _, esperada := range esperadasDaOutra {
		for _, proibido := range []string{esperada.ID, esperada.Titulo} {
			if bytes.Contains(corpo, []byte(proibido)) {
				t.Errorf("a lista da titular vazou %q da outra atleta: %s", proibido, corpo)
			}
		}
	}
	if bytes.Contains(corpo, []byte(outra.ID)) || bytes.Contains(corpo, []byte(a.hash)) {
		t.Errorf("a lista expôs a outra conta ou o hash guardado: %s", corpo)
	}

	// A outra titular enxerga simetricamente só as dela.
	obtidasDaOutra, corpoDaOutra := exigirListaDeCobrancasDoAtleta(t,
		buscar(t, a.servidor, caminhoDasCobrancasConsultadasDoAtleta, cookieOutra))
	exigirCobrancasConsultadasIgual(t, obtidasDaOutra, esperadasDaOutra, corpoDaOutra)

	// Sem nenhuma cobrança: lista vazia não nula, não erro.
	vazias, corpoVazio := exigirListaDeCobrancasDoAtleta(t,
		buscar(t, a.servidor, caminhoDasCobrancasConsultadasDoAtleta, cookieSemCobrancas))
	if len(vazias) != 0 {
		t.Fatalf("a atleta sem cobranças recebeu %+v, quer lista vazia", vazias)
	}
	if !bytes.Contains(corpoVazio, []byte(`"cobrancas":[]`)) {
		t.Errorf("a lista vazia não viajou como []: %s", corpoVazio)
	}

	// Guarda da rota, depois das baselines: sem sessão 401; admin,
	// coach e atleta pendente 403 — nenhum lê a lista alheia.
	casos := []struct {
		nome   string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
		{"admin na rota da atleta", cookieAdmin, http.StatusForbidden, "forbidden"},
		{"coach", cookieCoach, http.StatusForbidden, "forbidden"},
		{"atleta pendente", cookiePendente, http.StatusForbidden, "forbidden"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDaConsulta(t,
				buscar(t, a.servidor, caminhoDasCobrancasConsultadasDoAtleta, caso.cookie),
				caso.status, caso.codigo)
		})
	}
}

// TestConsultasCobrancaDoAtletaContratoDetalheComHistoricoSemSegredos
// cobre A12: o detalhe da própria cobrança traz o histórico dos seus
// envios em ordem cronológica — resultado null antes da decisão e a
// string da coluna depois dela — sem chave de objeto, URL assinada,
// revisor, hash ou segredo nos bytes; e o id de outro titular, o
// inexistente e o malformado são o mesmo 404 uniforme.
func TestConsultasCobrancaDoAtletaContratoDetalheComHistoricoSemSegredos(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	titular := a.criarAtletaDeCobranca(t, "consulta.detalhe.titular@siena.invalid", "Titular Do Detalhe", "fem_base", "active")
	outra := a.criarAtletaDeCobranca(t, "consulta.detalhe.outra@siena.invalid", "Outra Do Detalhe", "fem_base", "active")
	pendente := a.criarAtletaDeCobranca(t, "consulta.detalhe.pendente@siena.invalid", "Pendente Do Detalhe", "fem_base", "pending_approval")
	revisor := a.criarContaDeCobranca(t, "consulta.detalhe.admin@siena.invalid", "admin", "active")
	coach := a.criarContaDeCobranca(t, "consulta.detalhe.coach@siena.invalid", "coach", "active")

	cookieTitular := a.abrirSessao(t, titular)
	cookieOutra := a.abrirSessao(t, outra)
	cookiePendente := a.abrirSessao(t, pendente)
	cookieAdmin := a.abrirSessao(t, revisor)
	cookieCoach := a.abrirSessao(t, coach)

	em := func(dia, hora int) time.Time {
		return time.Date(2026, time.January, dia, hora, 0, 0, 0, time.UTC)
	}

	cobrancaEmAnalise := inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
		"Detalhe com historico", "2590", "2026-12-20", "receipt_under_review")
	chaveUm := "cobrancas/" + cobrancaEmAnalise + "/token-um-do-historico.pdf"
	chaveDois := "cobrancas/" + cobrancaEmAnalise + "/token-dois-do-historico.pdf"
	chaveTres := "cobrancas/" + cobrancaEmAnalise + "/token-tres-do-historico.pdf"
	// Inserção embaralhada de propósito: o histórico sai por
	// enviado_em (e id), nunca pela ordem de gravação da fixture.
	envioDois := inserirComprovanteDaConsulta(t, a.pool, cobrancaEmAnalise, titular.ID,
		chaveDois, em(6, 11), resultadoDaConsulta("rejected"), revisor.ID)
	envioTres := inserirComprovanteDaConsulta(t, a.pool, cobrancaEmAnalise, titular.ID,
		chaveTres, em(7, 12), nil, "")
	envioUm := inserirComprovanteDaConsulta(t, a.pool, cobrancaEmAnalise, titular.ID,
		chaveUm, em(5, 10), nil, "")

	cobrancaPaga := inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
		"Detalhe pago com valor grande", valorGrandeDaConsulta, "2026-03-15", "paid")
	chaveQuatro := "cobrancas/" + cobrancaPaga + "/token-quatro-do-historico.pdf"
	envioQuatro := inserirComprovanteDaConsulta(t, a.pool, cobrancaPaga, titular.ID,
		chaveQuatro, time.Date(2026, time.February, 1, 9, 0, 0, 0, time.UTC),
		resultadoDaConsulta("confirmed"), revisor.ID)

	cobrancaSemEnvio := inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
		"Detalhe sem comprovantes", "100", "2026-04-01", "open")

	cobrancaDaOutra := inserirCobrancaDaConsulta(t, a.pool, outra.ID, "fem_base",
		"Detalhe da outra titular", "555", "2026-05-05", "open")
	chaveDaOutra := "cobrancas/" + cobrancaDaOutra + "/token-da-outra-titular.pdf"
	envioDaOutra := inserirComprovanteDaConsulta(t, a.pool, cobrancaDaOutra, outra.ID,
		chaveDaOutra, em(8, 10), nil, "")

	cobrancaDoPendente := inserirCobrancaDaConsulta(t, a.pool, pendente.ID, "fem_base",
		"Detalhe da pendente", "321", "2026-06-06", "open")

	segredoDoAmbiente := os.Getenv("S3_SECRET_KEY")

	// Baseline do histórico completo: três envios da própria
	// cobrança, cronológicos, com null/rejected/null da coluna.
	detalhe, corpo := exigirDetalheDeCobrancaDoAtleta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta(cobrancaEmAnalise), cookieTitular))
	esperado := detalheDaCobrancaConsultadaDoAtleta{
		ID:            cobrancaEmAnalise,
		Categoria:     "fem_base",
		Titulo:        "Detalhe com historico",
		ValorCentavos: "2590",
		Vencimento:    "2026-12-20",
		Status:        "receipt_under_review",
	}
	if detalhe.ID != esperado.ID || detalhe.Categoria != esperado.Categoria ||
		detalhe.Titulo != esperado.Titulo || detalhe.ValorCentavos != esperado.ValorCentavos ||
		detalhe.Vencimento != esperado.Vencimento || detalhe.Status != esperado.Status {
		t.Fatalf("detalhe = %+v, quer a cobrança %+v: %s", detalhe, esperado, corpo)
	}
	if len(detalhe.Comprovantes) != 3 {
		t.Fatalf("o histórico tem %d envio(s), quer 3: %s", len(detalhe.Comprovantes), corpo)
	}
	esperadosEnvios := []struct {
		id        string
		enviadoEm time.Time
		resultado *string
	}{
		{envioUm, em(5, 10), nil},
		{envioDois, em(6, 11), resultadoDaConsulta("rejected")},
		{envioTres, em(7, 12), nil},
	}
	for indice, esperadoEnvio := range esperadosEnvios {
		obtido := detalhe.Comprovantes[indice]
		if obtido.ID != esperadoEnvio.id {
			t.Errorf("comprovante[%d].id = %q, quer %q (histórico cronológico)", indice, obtido.ID, esperadoEnvio.id)
		}
		instante, err := time.Parse(time.RFC3339Nano, obtido.EnviadoEm)
		if err != nil {
			t.Fatalf("enviado_em = %q não é RFC3339: %v", obtido.EnviadoEm, err)
		}
		if !instante.Equal(esperadoEnvio.enviadoEm) {
			t.Errorf("comprovante[%d].enviado_em = %q, quer o instante %s", indice, obtido.EnviadoEm, esperadoEnvio.enviadoEm)
		}
		if esperadoEnvio.resultado == nil && obtido.Resultado != nil {
			t.Errorf("comprovante[%d].resultado = %q, quer null antes da decisão", indice, *obtido.Resultado)
		}
		if esperadoEnvio.resultado != nil &&
			(obtido.Resultado == nil || *obtido.Resultado != *esperadoEnvio.resultado) {
			t.Errorf("comprovante[%d].resultado = %v, quer %q da coluna", indice, obtido.Resultado, *esperadoEnvio.resultado)
		}
	}
	// O null trafega escrito, duas vezes — nunca string vazia nem
	// campo omitido (o campo omitido já cai no conjunto exato).
	if n := bytes.Count(corpo, []byte(`"resultado":null`)); n != 2 {
		t.Errorf("o corpo traz %d \"resultado\":null, quer 2 (os pendentes): %s", n, corpo)
	}
	// Nenhum segredo do histórico: nem a chave do objeto (inteira
	// ou o token), nem URL/assinatura, nem o revisor, nem hash.
	exigirSemSegredosDaConsulta(t, corpo,
		chaveUm, chaveDois, chaveTres,
		"token-um-do-historico", "token-dois-do-historico", "token-tres-do-historico",
		"object_key", "X-Amz-Signature", "X-Amz-Credential", "http://", "https://",
		revisor.ID, a.hash, segredoDoAmbiente, envioDaOutra, chaveDaOutra)
	if !bytes.Contains(corpo, []byte(`"valor_centavos":"2590"`)) {
		t.Errorf("o valor não viajou como string decimal: %s", corpo)
	}

	// A paga confirma o outro resultado da coluna e o valor grande
	// exato, com o histórico preservado depois da decisão.
	detalhePago, corpoPago := exigirDetalheDeCobrancaDoAtleta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta(cobrancaPaga), cookieTitular))
	if detalhePago.Status != "paid" || detalhePago.ValorCentavos != valorGrandeDaConsulta ||
		detalhePago.Vencimento != "2026-03-15" {
		t.Fatalf("detalhe pago = %+v, quer paid com o valor grande em 2026-03-15", detalhePago)
	}
	if len(detalhePago.Comprovantes) != 1 || detalhePago.Comprovantes[0].ID != envioQuatro ||
		detalhePago.Comprovantes[0].Resultado == nil || *detalhePago.Comprovantes[0].Resultado != "confirmed" {
		t.Fatalf("histórico da paga = %+v, quer o envio confirmado %q", detalhePago.Comprovantes, envioQuatro)
	}
	if !bytes.Contains(corpoPago, []byte(`"valor_centavos":"`+valorGrandeDaConsulta+`"`)) ||
		bytes.Contains(corpoPago, []byte(`"valor_centavos":`+valorGrandeDaConsulta)) {
		t.Errorf("o valor grande do detalhe não viajou como string exata: %s", corpoPago)
	}
	exigirSemSegredosDaConsulta(t, corpoPago,
		chaveQuatro, "token-quatro-do-historico", revisor.ID, a.hash, segredoDoAmbiente)

	// Sem envio nenhum: comprovantes é lista vazia, nunca null.
	detalheVazio, corpoVazio := exigirDetalheDeCobrancaDoAtleta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta(cobrancaSemEnvio), cookieTitular))
	if len(detalheVazio.Comprovantes) != 0 {
		t.Fatalf("a cobrança sem envios devolveu %+v, quer histórico vazio", detalheVazio.Comprovantes)
	}
	if !bytes.Contains(corpoVazio, []byte(`"comprovantes":[]`)) {
		t.Errorf("o histórico vazio não viajou como []: %s", corpoVazio)
	}

	// A outra titular lê o seu próprio detalhe — e só ele: o 404
	// abaixo é dela pedindo o id da titular, não ausência de rota.
	detalheDaOutra, corpoDaOutra := exigirDetalheDeCobrancaDoAtleta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta(cobrancaDaOutra), cookieOutra))
	if detalheDaOutra.ID != cobrancaDaOutra || len(detalheDaOutra.Comprovantes) != 1 ||
		detalheDaOutra.Comprovantes[0].ID != envioDaOutra {
		t.Fatalf("o detalhe da outra = %+v, quer só o envio dela: %s", detalheDaOutra, corpoDaOutra)
	}

	// 404 uniforme: outro titular, inexistente e malformado são o
	// mesmo corpo byte a byte, sem revelar a existência alheia.
	corpoOutro := exigirErroDaConsulta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta(cobrancaDaOutra), cookieTitular),
		http.StatusNotFound, "not_found")
	corpoInexistente := exigirErroDaConsulta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta(uuidInexistenteDaCobranca), cookieTitular),
		http.StatusNotFound, "not_found")
	corpoMalformado := exigirErroDaConsulta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta("nao-e-uuid"), cookieTitular),
		http.StatusNotFound, "not_found")
	if !bytes.Equal(corpoOutro, corpoInexistente) || !bytes.Equal(corpoMalformado, corpoInexistente) {
		t.Errorf("os 404 divergem (outro=%s, inexistente=%s, malformado=%s); têm de ser o mesmo corpo",
			corpoOutro, corpoInexistente, corpoMalformado)
	}
	for _, proibido := range []string{cobrancaDaOutra, cobrancaEmAnalise} {
		if bytes.Contains(corpoOutro, []byte(proibido)) {
			t.Errorf("o 404 uniforme vazou o id %q: %s", proibido, corpoOutro)
		}
	}

	// Guarda da rota, depois das baselines: sem sessão 401; admin,
	// coach e atleta pendente (mesmo titular) 403.
	casos := []struct {
		nome    string
		caminho string
		cookie  *http.Cookie
		status  int
		codigo  string
	}{
		{"sem sessão", caminhoDaCobrancaConsultadaDoAtleta(cobrancaEmAnalise), nil, http.StatusUnauthorized, "unauthorized"},
		{"admin na rota da atleta", caminhoDaCobrancaConsultadaDoAtleta(cobrancaEmAnalise), cookieAdmin, http.StatusForbidden, "forbidden"},
		{"coach", caminhoDaCobrancaConsultadaDoAtleta(cobrancaEmAnalise), cookieCoach, http.StatusForbidden, "forbidden"},
		{"atleta pendente na própria cobrança", caminhoDaCobrancaConsultadaDoAtleta(cobrancaDoPendente), cookiePendente, http.StatusForbidden, "forbidden"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDaConsulta(t, buscar(t, a.servidor, caso.caminho, caso.cookie), caso.status, caso.codigo)
		})
	}
}

// TestConsultasCobrancasDoAtletaContratoRevalidaSessaoACadaPedido
// prova que lista e detalhe de A11/A12 não cacheiam a autorização:
// avançada a versão da sessão depois do cookie, os dois endpoints
// respondem 401 na mesma sessão que acabou de ler.
func TestConsultasCobrancasDoAtletaContratoRevalidaSessaoACadaPedido(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	titular := a.criarAtletaDeCobranca(t, "consulta.revalida.titular@siena.invalid", "Titular Da Revalidacao", "fem_base", "active")
	cookie := a.abrirSessao(t, titular)
	cobrancaID := inserirCobrancaDaConsulta(t, a.pool, titular.ID, "fem_base",
		"Cobranca da revalidacao", "1500", "2026-12-20", "open")

	// Baselines: lista e detalhe leem com a sessão viva.
	lista, corpoLista := exigirListaDeCobrancasDoAtleta(t,
		buscar(t, a.servidor, caminhoDasCobrancasConsultadasDoAtleta, cookie))
	if len(lista) != 1 || lista[0].ID != cobrancaID {
		t.Fatalf("a lista baseline = %+v, quer a cobrança %q: %s", lista, cobrancaID, corpoLista)
	}
	detalhe, corpoDetalhe := exigirDetalheDeCobrancaDoAtleta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta(cobrancaID), cookie))
	if detalhe.ID != cobrancaID {
		t.Fatalf("o detalhe baseline = %+v, quer a cobrança %q: %s", detalhe, cobrancaID, corpoDetalhe)
	}

	if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, titular.ID); err != nil {
		t.Fatalf("revogar a sessão sintética da titular: %v", err)
	}

	exigirErroDaConsulta(t,
		buscar(t, a.servidor, caminhoDasCobrancasConsultadasDoAtleta, cookie),
		http.StatusUnauthorized, "unauthorized")
	exigirErroDaConsulta(t,
		buscar(t, a.servidor, caminhoDaCobrancaConsultadaDoAtleta(cobrancaID), cookie),
		http.StatusUnauthorized, "unauthorized")
}

// caminhoDasCobrancasFinanceirasDoAdmin é a listagem administrativa por
// categoria consumida pelo B06, com o resumo mensal do recorte.
const caminhoDasCobrancasFinanceirasDoAdmin = "/api/admin/financeiro/cobrancas"

// resumoMensalDaConsulta é o bloco de indicadores do recorte. Valores em
// centavos viajam como números JSON exatos, sem formatação.
type resumoMensalDaConsulta struct {
	RecebidoCentavos           int64 `json:"recebido_centavos"`
	EmAbertoCentavos           int64 `json:"em_aberto_centavos"`
	PendentesRevisaoQuantidade int   `json:"pendentes_revisao_quantidade"`
}

// cobrancaAdministrativaDaConsulta é um item da listagem administrativa
// por categoria: inclui o atleta da cobrança e mantém valor_centavos
// como string decimal exata.
type cobrancaAdministrativaDaConsulta struct {
	ID            string `json:"id"`
	AtletaID      string `json:"atleta_id"`
	AtletaNome    string `json:"atleta_nome"`
	Categoria     string `json:"categoria"`
	Titulo        string `json:"titulo"`
	ValorCentavos string `json:"valor_centavos"`
	Vencimento    string `json:"vencimento"`
	Status        string `json:"status"`
}

// listaDeCobrancasAdministrativasDaConsulta é o envelope da listagem:
// cobranças da categoria e resumo mensal sempre presentes no sucesso.
type listaDeCobrancasAdministrativasDaConsulta struct {
	Cobrancas    []cobrancaAdministrativaDaConsulta `json:"cobrancas"`
	ResumoMensal *resumoMensalDaConsulta            `json:"resumo_mensal"`
}

// caminhoDasCobrancasFinanceirasDaConsulta monta a listagem administrativa
// com a categoria na query, como o filtro do B06 a pede.
func caminhoDasCobrancasFinanceirasDaConsulta(categoria string) string {
	return caminhoDasCobrancasFinanceirasDoAdmin + "?categoria=" + url.QueryEscape(categoria)
}

// exigirListaDeCobrancasAdministrativasDaConsulta aceita só o sucesso da
// listagem: 200 sem cache, cobrancas não nula e resumo_mensal presente.
func exigirListaDeCobrancasAdministrativasDaConsulta(t *testing.T, resp *http.Response) (listaDeCobrancasAdministrativasDaConsulta, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	lista := decodificarCorpo[listaDeCobrancasAdministrativasDaConsulta](t, corpo)
	if lista.Cobrancas == nil {
		t.Fatalf("cobrancas veio null; quer lista: %s", corpo)
	}
	if lista.ResumoMensal == nil {
		t.Fatalf("resumo_mensal veio ausente ou null: %s", corpo)
	}
	return lista, corpo
}

// TestConsultasCobrancasDoAdminContratoListaCategoriaComResumoMensal
// cobre o sucesso da listagem administrativa de B06: as cobranças da
// categoria pedida, em todos os estados, e o resumo mensal calculado só
// sobre essa categoria — sem vazar cobranças de outra categoria.
func TestConsultasCobrancasDoAdminContratoListaCategoriaComResumoMensal(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	admin := a.criarContaDeCobranca(t, "consulta.admin.lista.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, admin.ID, nil)
	cookie := a.abrirSessao(t, admin)

	ana := a.criarAtletaDeCobranca(t, "consulta.admin.lista.ana@siena.invalid", "Ana Da Lista", "fem_base", "active")
	bruno := a.criarAtletaDeCobranca(t, "consulta.admin.lista.bruno@siena.invalid", "Bruno De Outra Categoria", "masc_comp", "active")

	paga := inserirCobrancaDaConsulta(t, a.pool, ana.ID, "fem_base",
		"Mensalidade paga", "2590", "2026-01-10", "paid")
	inserirComprovanteDaConsulta(t, a.pool, paga, ana.ID,
		"cobrancas/"+paga+"/paga-no-mes.pdf",
		inicioDoMesDasConsultasFinanceiras().Add(12*time.Hour),
		resultadoDaConsulta("confirmed"), admin.ID)
	pagaMesAnterior := inserirCobrancaDaConsulta(t, a.pool, ana.ID, "fem_base",
		"Mensalidade paga no mês anterior", "4444", "2025-10-10", "paid")
	inserirComprovanteDaConsulta(t, a.pool, pagaMesAnterior, ana.ID,
		"cobrancas/"+pagaMesAnterior+"/paga-no-mes-anterior.pdf",
		inicioDoMesDasConsultasFinanceiras().Add(-2*time.Hour),
		resultadoDaConsulta("confirmed"), admin.ID)
	aberta := inserirCobrancaDaConsulta(t, a.pool, ana.ID, "fem_base",
		"Mensalidade aberta", "1000", "2026-02-10", "open")
	vencida := inserirCobrancaDaConsulta(t, a.pool, ana.ID, "fem_base",
		"Mensalidade vencida", "500", "2025-12-10", "overdue")
	analise := inserirCobrancaDaConsulta(t, a.pool, ana.ID, "fem_base",
		"Mensalidade em analise", "300", "2026-03-10", "receipt_under_review")
	cancelada := inserirCobrancaDaConsulta(t, a.pool, ana.ID, "fem_base",
		"Mensalidade cancelada", "999", "2025-11-10", "cancelled")
	outraCategoria := inserirCobrancaDaConsulta(t, a.pool, bruno.ID, "masc_comp",
		"Titulo secreto de masc_comp", "7777", "2026-04-10", "paid")

	esperadas := map[string]cobrancaAdministrativaDaConsulta{
		paga: {
			ID: paga, AtletaID: ana.ID, AtletaNome: "Ana Da Lista",
			Categoria: "fem_base", Titulo: "Mensalidade paga",
			ValorCentavos: "2590", Vencimento: "2026-01-10", Status: "paid",
		},
		pagaMesAnterior: {
			ID: pagaMesAnterior, AtletaID: ana.ID, AtletaNome: "Ana Da Lista",
			Categoria: "fem_base", Titulo: "Mensalidade paga no mês anterior",
			ValorCentavos: "4444", Vencimento: "2025-10-10", Status: "paid",
		},
		aberta: {
			ID: aberta, AtletaID: ana.ID, AtletaNome: "Ana Da Lista",
			Categoria: "fem_base", Titulo: "Mensalidade aberta",
			ValorCentavos: "1000", Vencimento: "2026-02-10", Status: "open",
		},
		vencida: {
			ID: vencida, AtletaID: ana.ID, AtletaNome: "Ana Da Lista",
			Categoria: "fem_base", Titulo: "Mensalidade vencida",
			ValorCentavos: "500", Vencimento: "2025-12-10", Status: "overdue",
		},
		analise: {
			ID: analise, AtletaID: ana.ID, AtletaNome: "Ana Da Lista",
			Categoria: "fem_base", Titulo: "Mensalidade em analise",
			ValorCentavos: "300", Vencimento: "2026-03-10", Status: "receipt_under_review",
		},
		cancelada: {
			ID: cancelada, AtletaID: ana.ID, AtletaNome: "Ana Da Lista",
			Categoria: "fem_base", Titulo: "Mensalidade cancelada",
			ValorCentavos: "999", Vencimento: "2025-11-10", Status: "cancelled",
		},
	}

	lista, corpo := exigirListaDeCobrancasAdministrativasDaConsulta(t,
		buscar(t, a.servidor, caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), cookie))
	exigirCampos(t, corpo, "cobrancas", "resumo_mensal")
	if len(lista.Cobrancas) != len(esperadas) {
		t.Fatalf("a listagem de fem_base = %+v, quer %d cobranças: %s", lista.Cobrancas, len(esperadas), corpo)
	}
	for _, obtida := range lista.Cobrancas {
		esperada, ok := esperadas[obtida.ID]
		if !ok {
			t.Errorf("cobrança inesperada na listagem de fem_base: %+v: %s", obtida, corpo)
			continue
		}
		if obtida != esperada {
			t.Errorf("cobrança[%s] = %+v, quer %+v", obtida.ID, obtida, esperada)
		}
		delete(esperadas, obtida.ID)
	}
	if len(esperadas) != 0 {
		t.Errorf("faltaram cobranças na listagem: %+v", esperadas)
	}

	resumoEsperado := resumoMensalDaConsulta{
		RecebidoCentavos:           2590,
		EmAbertoCentavos:           1500,
		PendentesRevisaoQuantidade: 1,
	}
	if *lista.ResumoMensal != resumoEsperado {
		t.Errorf("resumo_mensal = %+v, quer %+v", *lista.ResumoMensal, resumoEsperado)
	}

	var cru map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &cru); err != nil {
		t.Fatalf("decodificar o envelope cru da listagem: %v", err)
	}
	var itensCrus []map[string]json.RawMessage
	if err := json.Unmarshal(cru["cobrancas"], &itensCrus); err != nil {
		t.Fatalf("decodificar as cobranças cruas da listagem: %v", err)
	}
	for _, item := range itensCrus {
		exigirCamposDoObjeto(t, item, "id", "atleta_id", "atleta_nome", "categoria",
			"titulo", "valor_centavos", "vencimento", "status")
	}
	var resumoCru map[string]json.RawMessage
	if err := json.Unmarshal(cru["resumo_mensal"], &resumoCru); err != nil {
		t.Fatalf("decodificar o resumo_mensal cru da listagem: %v", err)
	}
	exigirCamposDoObjeto(t, resumoCru, "recebido_centavos", "em_aberto_centavos", "pendentes_revisao_quantidade")
	if !bytes.Contains(corpo, []byte(`"valor_centavos":"2590"`)) {
		t.Errorf("o valor da cobrança não viajou como string decimal: %s", corpo)
	}

	for _, proibido := range []string{outraCategoria, "Titulo secreto de masc_comp", `"recebido_centavos":7777`, `"recebido_centavos":4444`, a.hash} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a listagem de fem_base vazou %q de outra categoria ou de outro mês: %s", proibido, corpo)
		}
	}
	if total := contarCobrancas(t, a.pool); total != 7 {
		t.Fatalf("a listagem alterou o total de cobranças para %d, quer 7", total)
	}
}

// TestConsultasCobrancasDoAdminContratoAutorizacaoECategoriaObrigatoria
// cobre as guardas da listagem administrativa: sem sessão 401; atleta,
// coach, admin pendente, admin sem escopo e admin restrito fora do escopo
// 403; categoria ausente, vazia ou só com espaços 400; desconhecida 422.
// A sessão também é revalidada a cada pedido.
func TestConsultasCobrancasDoAdminContratoAutorizacaoECategoriaObrigatoria(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "consulta.admin.guardas.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	adminRestrito := a.criarContaDeCobranca(t, "consulta.admin.guardas.restrito@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminRestrito.ID, []string{"fem_base"})
	adminSemEscopo := a.criarContaDeCobranca(t, "consulta.admin.guardas.vazio@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminSemEscopo.ID, []string{})
	adminPendente := a.criarContaDeCobranca(t, "consulta.admin.guardas.pendente@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDeCobranca(t, "consulta.admin.guardas.coach@siena.invalid", "coach", "active")
	atleta := a.criarAtletaDeCobranca(t, "consulta.admin.guardas.atleta@siena.invalid", "Atleta Da Guarda", "fem_base", "active")

	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieRestrito := a.abrirSessao(t, adminRestrito)
	cookieSemEscopo := a.abrirSessao(t, adminSemEscopo)
	cookiePendente := a.abrirSessao(t, adminPendente)
	cookieCoach := a.abrirSessao(t, coach)
	cookieAtleta := a.abrirSessao(t, atleta)

	cobrancaID := inserirCobrancaDaConsulta(t, a.pool, atleta.ID, "fem_base",
		"Cobranca da guarda", "1234", "2026-05-10", "open")

	// Baseline primeiro: o admin restrito à categoria recebe a cobrança.
	baseline, corpoBaseline := exigirListaDeCobrancasAdministrativasDaConsulta(t,
		buscar(t, a.servidor, caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), cookieRestrito))
	if len(baseline.Cobrancas) != 1 || baseline.Cobrancas[0].ID != cobrancaID {
		t.Fatalf("a baseline = %+v, quer a cobrança %q: %s", baseline.Cobrancas, cobrancaID, corpoBaseline)
	}

	casos := []struct {
		nome    string
		caminho string
		cookie  *http.Cookie
		status  int
		codigo  string
	}{
		{"sem sessão", caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta ativa", caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), cookieAtleta, http.StatusForbidden, "forbidden"},
		{"coach", caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), cookieCoach, http.StatusForbidden, "forbidden"},
		{"admin pendente", caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), cookiePendente, http.StatusForbidden, "forbidden"},
		{"admin sem escopo", caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), cookieSemEscopo, http.StatusForbidden, "forbidden"},
		{"admin restrito fora do escopo", caminhoDasCobrancasFinanceirasDaConsulta("masc_comp"), cookieRestrito, http.StatusForbidden, "forbidden"},
		{"categoria ausente", caminhoDasCobrancasFinanceirasDoAdmin, cookieGlobal, http.StatusBadRequest, "invalid_request"},
		{"categoria vazia", caminhoDasCobrancasFinanceirasDaConsulta(""), cookieGlobal, http.StatusBadRequest, "invalid_request"},
		{"categoria só com espaços", caminhoDasCobrancasFinanceirasDaConsulta("   "), cookieGlobal, http.StatusBadRequest, "invalid_request"},
		{"categoria desconhecida", caminhoDasCobrancasFinanceirasDaConsulta("fem_master"), cookieGlobal, http.StatusUnprocessableEntity, "invalid_category"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDaConsulta(t, buscar(t, a.servidor, caso.caminho, caso.cookie), caso.status, caso.codigo)
		})
	}

	if total := contarCobrancas(t, a.pool); total != 1 {
		t.Fatalf("as negativas gravaram cobranças: total = %d, quer 1", total)
	}
	depois, corpoDepois := exigirListaDeCobrancasAdministrativasDaConsulta(t,
		buscar(t, a.servidor, caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), cookieRestrito))
	if len(depois.Cobrancas) != 1 || depois.Cobrancas[0].ID != cobrancaID {
		t.Fatalf("a baseline depois das negativas = %+v, quer a cobrança %q: %s", depois.Cobrancas, cobrancaID, corpoDepois)
	}

	if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, adminRestrito.ID); err != nil {
		t.Fatalf("revogar a sessão sintética do admin restrito: %v", err)
	}
	exigirErroDaConsulta(t,
		buscar(t, a.servidor, caminhoDasCobrancasFinanceirasDaConsulta("fem_base"), cookieRestrito),
		http.StatusUnauthorized, "unauthorized")
}
