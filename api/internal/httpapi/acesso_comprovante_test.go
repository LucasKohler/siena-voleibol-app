package httpapi_test

// Testes do acesso ao comprovante PIX (change financeiro-pix, tarefa 2.7;
// cenário "Acesso autorizado ao envio", "Acesso fora do escopo" e a
// metade de disponibilidade de "Expirar o arquivo sem apagar a revisão" e
// de "Preservar arquivo que ainda aguarda revisão" da spec
// financeiro-pix, desenhos D3/D5/D6). O roteador é o real
// (NovoRoteadorComSessao, sessão de teste, PostgreSQL descartável),
// reutilizando as fixtures de cobrancas_test.go (contas, escopo
// financeiro, comissão) e o contrato S3/falso de
// comprovante_upload_test.go (upload real pela rota de 2.5/2.6, falso S3
// e helpers de multipart/PDF).
//
// CONTRATO CONGELADO, esperado da implementação (2.8). Este arquivo
// compila contra a base atual (nenhum pacote nem símbolo de produção
// novo é importado ou referenciado) e falha pelo comportamento ausente:
// a rota de acesso ainda não existe, então todo acesso esperado com
// sucesso responde 404 do roteador e a primeira asserção de sucesso de
// cada teste derruba o teste (vermelho funcional, sem skip como prova e
// sem símbolo inexistente). Os casos 404 ficam depois de um sucesso do
// mesmo teste de propósito: provada a rota, o 404 deles é decisão de
// autorização/disponibilidade, nunca a ausência da rota.
//
//	Rotas de leitura (privadas, SEM Origin: são GETs, como as demais
//	leituras do roteador; {id} é a cobrança e {envio} é o id do envio
//	devolvido pelo upload, charge_receipts.id — o identificador que
//	distingue envios da mesma cobrança no caminho, como {id}
//	distingue treinos/etapas nas rotas gêmeas de atleta e de admin):
//	  GET /api/atleta/cobrancas/{id}/comprovantes/{envio}
//	    ExigirAtletaAtivo; o serviço revalida a cada requisição conta,
//	    status e versão da sessão e exige sender_id do envio = sessão
//	    E charge_id do envio = {id}.
//	  GET /api/admin/cobrancas/{id}/comprovantes/{envio}
//	    ExigirAdmin; o serviço revalida a cada requisição conta,
//	    status e versão da sessão e o escopo financeiro
//	    (users.finance_category_ids) contra a categoria da cobrança:
//	    NULL (admin global) ou lista contendo a categoria autoriza;
//	    qualquer outra lista nega. Vale o mesmo para envio de cobrança
//	    alheia ao caminho: charge_id do envio precisa ser {id}.
//	  Coach (papel ou vínculo de comissão em category_staff) não
//	  alcança nenhuma das duas rotas; a guarda de rota nega antes do
//	  serviço e o vínculo jamais concede escopo financeiro (precedente
//	  de B07/B06 nos testes congelados de cobrancas_test.go/pix_test.go).
//	sucesso: 200, Cache-Control: no-store (a rota é privada como as
//	  demais, via embrulho privado do roteador), envelope exato
//	  {"url":"<GET assinado temporário>",
//	   "expira_em":"<RFC3339 do instante de expiração>"}
//	  - url é a URL completa do endpoint S3 configurado no bootstrap
//	    (contrato S3_* de 2.5/2.6: S3_ENDPOINT com esquema), bucket
//	    comprovantes, chave do objeto daquele envio, assinatura SigV4
//	    por consulta (X-Amz-Signature presente) com X-Amz-Expires=300
//	    (5 minutos) e X-Amz-Credential da chave configurada; nunca vai
//	    segredo na resposta. expira_em é a emissão + 5 minutos.
//	  - GET nessa URL devolve 200 com os bytes exatos daquele envio
//	    (provado no falso deste pacote e no SeaweedFS real da 8333,
//	    onde a mesma leitura sem assinatura é 403: assinatura real,
//	    não só forma da URL).
//	disponibilidade (sem exigir aqui o job de guarda de 2.13/2.14 nem
//	  a revisão de 2.9/2.10): a emissão observa o objeto naquele
//	  instante — stat antes de assinar; objeto presente assina (o
//	  envio anterior de uma cobrança reenviada continua acessível a
//	  quem já podia lê-lo; envio com mais de 90 dias presente segue
//	  assinável enquanto estiver guardado, inclusive em análise, até
//	  a decisão e a remoção pela guarda futura), objeto ausente não
//	  emite URL nenhuma. Os fixtures simulam os estados pós-revisão e
//	  pós-guarda com UPDATEs diretos em charges/charge_receipts e
//	  DELETE no falso, sem prescrever quando o job futuro os produz.
//	erros no envelope único da API, sempre sem url/expira_em nem
//	  assinatura no corpo:
//	  401 unauthorized      sem sessão válida ou versão da sessão
//	                        avançada depois do cookie (a cada pedido)
//	  403 forbidden         sessão válida fora da guarda da rota
//	                        (papel/status: coach em qualquer rota,
//	                        admin na rota da atleta, atleta na rota
//	                        admin, atleta ou admin pendente) OU admin
//	                        ativo fora do escopo financeiro da
//	                        categoria da cobrança (lista de outra
//	                        categoria ou lista vazia)
//	  404 not_found         cobrança ou envio inexistente, id
//	                        malformado (cobrança ou envio), envio
//	                        pertencente a outra cobrança, envio de
//	                        outro atleta (na rota da atleta, a posse
//	                        alheia nunca vaza: mesmo 404 do upload) ou
//	                        objeto já removido da guarda
//	  500 internal          storage S3 não configurado no bootstrap
//	                        (comportamento degradado como no upload:
//	                        nenhuma outra rota muda) ou falha de
//	                        storage/banco ao conferir e assinar
//
// Os envios de fixture nascem sempre pelo upload real de 2.6 (rota,
// multipart, falso S3 e vínculo em charge_receipts), salvo o caso sem
// storage, que insere a linha do envio como um banco prévio ao desligar
// da configuração deixaria — sem storage configurado nenhum upload novo
// é possível por definição. A reabertura pós-recusa que permite o
// reenvio é simulada com UPDATE do status para open: é o estado que a
// revisão futura (2.9/2.10) produz, e este arquivo não a exige aqui.

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// endpointDoSeaweedFSParaAcesso é o SeaweedFS local do compose (mesma
// URL completa do contrato S3 dos testes de upload); as credenciais ao
// lado são os padrões públicos de DESENVOLVIMENTO do docker-compose,
// nunca valores de .env.
const (
	endpointDoSeaweedFSParaAcesso     = "http://127.0.0.1:8333"
	chaveDeAcessoDoSeaweedParaTeste   = "siena"
	segredoDeAcessoDoSeaweedParaTeste = "siena_dev"
)

// caminhoComprovanteAcessoAtleta monta a leitura do autor em A11/A12.
func caminhoComprovanteAcessoAtleta(cobrancaID, envioID string) string {
	return "/api/atleta/cobrancas/" + cobrancaID + "/comprovantes/" + envioID
}

// caminhoComprovanteAcessoAdmin monta a leitura do admin em B06.
func caminhoComprovanteAcessoAdmin(cobrancaID, envioID string) string {
	return "/api/admin/cobrancas/" + cobrancaID + "/comprovantes/" + envioID
}

// urlTemporariaDoComprovante é a resposta exata do acesso autorizado.
type urlTemporariaDoComprovante struct {
	URL      string `json:"url"`
	ExpiraEm string `json:"expira_em"`
}

// enviarComprovanteDeAcesso sobe um PDF real pela rota de upload de 2.6
// e devolve o envio aceito (com o id que o acesso endereça).
func enviarComprovanteDeAcesso(
	t *testing.T,
	a *ambienteDeCobrancas,
	cobrancaID string,
	cookie *http.Cookie,
	conteudo []byte,
) comprovanteNaApi {
	t.Helper()

	resp := enviarArquivoDoComprovante(t, a.servidor, cobrancaID,
		brutoDoComprovante{"comprovante.pdf", "application/pdf", conteudo}, origemDaWeb, cookie)
	return exigirComprovanteAceito(t, resp, cobrancaID)
}

// exigirURLTemporariaDoComprovante confere o sucesso do acesso: 200 sem
// cache, envelope exato com os dois campos, expiração de 5 minutos,
// URL assinada do endpoint configurado apontando para o envio pedido
// (cobrança e envio no caminho do objeto) e o GET assinado devolvendo
// byte a byte o arquivo daquele envio — não o de outro envio.
func exigirURLTemporariaDoComprovante(
	t *testing.T,
	resp *http.Response,
	cobrancaID, envioID string,
	conteudo []byte,
) urlTemporariaDoComprovante {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	if segredo := os.Getenv("S3_SECRET_KEY"); segredo != "" && bytes.Contains(corpo, []byte(segredo)) {
		t.Errorf("a resposta do acesso expôs o segredo S3 configurado: %s", corpo)
	}

	var objeto map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &objeto); err != nil {
		t.Fatalf("a resposta do acesso não é um objeto JSON: %v (%s)", err, corpo)
	}
	exigirCamposDoObjeto(t, objeto, "url", "expira_em")

	acesso := decodificarCorpo[urlTemporariaDoComprovante](t, corpo)
	if acesso.URL == "" {
		t.Fatalf("a resposta do acesso veio sem url: %s", corpo)
	}
	expiraEm, err := time.Parse(time.RFC3339Nano, acesso.ExpiraEm)
	if err != nil {
		t.Fatalf("expira_em = %q não é RFC3339: %v", acesso.ExpiraEm, err)
	}
	if delta := time.Until(expiraEm); delta < 4*time.Minute || delta > 6*time.Minute {
		t.Errorf("expira_em está a %v do pedido, quer cerca de 5 minutos (URL temporária curta)", delta)
	}

	endpoint, err := url.Parse(os.Getenv("S3_ENDPOINT"))
	if err != nil || endpoint.Host == "" {
		t.Fatalf("S3_ENDPOINT de teste %q não é URL com host: %v", os.Getenv("S3_ENDPOINT"), err)
	}
	assinada, err := url.Parse(acesso.URL)
	if err != nil {
		t.Fatalf("url = %q não é URL válida: %v", acesso.URL, err)
	}
	if assinada.Scheme != endpoint.Scheme || assinada.Host != endpoint.Host {
		t.Errorf("url = %q, quer esquema/host do endpoint configurado %q", acesso.URL, endpoint.String())
	}
	if !strings.Contains(assinada.Path, cobrancaID) || !strings.Contains(assinada.Path, envioID) {
		t.Errorf("url = %q, quer o caminho do objeto contendo a cobrança %q e o envio %q", acesso.URL, cobrancaID, envioID)
	}
	if !strings.HasSuffix(assinada.Path, ".pdf") {
		t.Errorf("url = %q, quer o objeto do envio em PDF (conteúdo real enviado)", acesso.URL)
	}
	consulta := assinada.Query()
	if consulta.Get("X-Amz-Signature") == "" {
		t.Errorf("url = %q, quer assinatura SigV4 por consulta (X-Amz-Signature)", acesso.URL)
	}
	if consulta.Get("X-Amz-Expires") != "300" {
		t.Errorf("X-Amz-Expires = %q, quer 300 (5 minutos)", consulta.Get("X-Amz-Expires"))
	}
	if chave := os.Getenv("S3_ACCESS_KEY"); chave != "" &&
		!strings.HasPrefix(consulta.Get("X-Amz-Credential"), chave+"/") {
		t.Errorf("X-Amz-Credential = %q, quer a chave configurada %q assinando", consulta.Get("X-Amz-Credential"), chave)
	}

	cliente := &http.Client{Timeout: 10 * time.Second}
	respLeitura, err := cliente.Get(acesso.URL)
	if err != nil {
		t.Fatalf("GET na URL temporária do comprovante: %v", err)
	}
	lido, err := io.ReadAll(respLeitura.Body)
	respLeitura.Body.Close()
	if err != nil {
		t.Fatalf("ler o corpo da URL temporária do comprovante: %v", err)
	}
	if respLeitura.StatusCode != http.StatusOK {
		t.Fatalf("GET na URL temporária do comprovante = %d, quer 200 (%s)", respLeitura.StatusCode, lido)
	}
	if !bytes.Equal(lido, conteudo) {
		t.Errorf("os bytes da URL temporária (%d bytes) não são byte a byte o envio pedido (%d bytes)", len(lido), len(conteudo))
	}
	return acesso
}

// exigirErroDoComprovanteSemURL confere o erro exato e prova que nenhuma
// assinatura foi emitida: nem campo url/expira_em, nem parâmetro SigV4.
func exigirErroDoComprovanteSemURL(t *testing.T, resp *http.Response, status int, codigo string) {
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
	for _, proibido := range []string{`"url"`, `"expira_em"`, "X-Amz-Signature", "X-Amz-Credential"} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a resposta negada expôs %q (nenhuma URL pode ser assinada): %s", proibido, corpo)
		}
	}
}

// retroagirEnvioDoComprovante recua submitted_at do envio em fixture:
// simula a idade que a guarda de 90 dias observa, sem exigir aqui o job
// que reagiria a ela.
func retroagirEnvioDoComprovante(t *testing.T, pool *pgxpool.Pool, envioID string, dias int) {
	t.Helper()

	tag, err := pool.Exec(t.Context(), `
UPDATE charge_receipts
SET submitted_at = now() - ($2::int * interval '1 day')
WHERE id = $1::uuid`, envioID, dias)
	if err != nil {
		t.Fatalf("retroagir o envio %q em %d dia(s): %v", envioID, dias, err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatalf("retroagir o envio %q afetou %d linha(s), quer exatamente 1", envioID, tag.RowsAffected())
	}
}

// apagarObjetoDoFalsoS3PorConteudo remove do falso o objeto com aqueles
// bytes: é o pós-guarda simulado — depois dele, a disponibilidade é
// observada como ausência (o job futuro de 2.13/2.14 é quem apagaria).
func apagarObjetoDoFalsoS3PorConteudo(t *testing.T, falso *falsoS3, conteudo []byte) {
	t.Helper()

	falso.mu.Lock()
	defer falso.mu.Unlock()
	for chave, dados := range falso.objetos {
		if bytes.Equal(dados, conteudo) {
			delete(falso.objetos, chave)
			return
		}
	}
	t.Fatalf("nenhum objeto do falso tem os %d bytes procurados para apagar", len(conteudo))
}

// TestComprovanteAcessoAutorizadoEmiteURLTemporariaCorreta cobre "Acesso
// autorizado ao envio": a autora lê o próprio arquivo pela rota da
// atleta, o admin global (finance_category_ids NULL) e o admin com a
// categoria da cobrança no escopo leem o mesmo objeto pela rota admin —
// os três recebem URL temporária assinada cujo GET devolve exatamente
// os bytes enviados. Papel trocado de rota é 403 nas duas direções.
func TestComprovanteAcessoAutorizadoEmiteURLTemporariaCorreta(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeAcessoAoComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "acesso.autorizado.autora@siena.invalid", "Autora do Envio", "fem_base", "active")
	adminGlobal := a.criarContaDeCobranca(t, "acesso.autorizado.global@siena.invalid", "admin", "active")
	adminEscopo := a.criarContaDeCobranca(t, "acesso.autorizado.escopo@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	definirCategoriasFinanceiras(t, a.pool, adminEscopo.ID, []string{"fem_base"})

	cookieAutora := a.abrirSessao(t, autora)
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieEscopo := a.abrirSessao(t, adminEscopo)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdf := pdfDoComprovante("ACESSO-AUTOR", 0)
	envio := enviarComprovanteDeAcesso(t, a, cobrancaID, cookieAutora, pdf)

	acessoAutora := exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), cookieAutora),
		cobrancaID, envio.ID, pdf)

	acessoGlobal := exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieGlobal),
		cobrancaID, envio.ID, pdf)

	acessoEscopo := exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieEscopo),
		cobrancaID, envio.ID, pdf)

	// As três emissões assinam o mesmo objeto: caminhos idênticos. url
	// já foi seguida até os bytes exatos em cada uma das três acima.
	caminhoDe := func(bruta string) string {
		parsed, err := url.Parse(bruta)
		if err != nil {
			t.Fatalf("ler a URL emitida %q: %v", bruta, err)
		}
		return parsed.Path
	}
	if caminhoDe(acessoGlobal.URL) != caminhoDe(acessoAutora.URL) ||
		caminhoDe(acessoEscopo.URL) != caminhoDe(acessoAutora.URL) {
		t.Errorf("as URLs autorizadas apontam objetos diversos (%q, %q, %q), quer o mesmo envio",
			acessoAutora.URL, acessoGlobal.URL, acessoEscopo.URL)
	}

	// Trocar de rota não troca de papel: a guarda de cada prefixo nega.
	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieAutora),
		http.StatusForbidden, "forbidden")
	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), cookieGlobal),
		http.StatusForbidden, "forbidden")

	// Ler não muda estado nem consome o arquivo.
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")
	if objetos := falso.objetosDoFalso(); len(objetos) != 1 {
		t.Fatalf("o bucket retém %d objeto(s) depois dos acessos, quer o único envio", len(objetos))
	}
}

func novoAmbienteDeAcessoAoComprovante(t *testing.T, falso *falsoS3) *ambienteDeCobrancas {
	t.Helper()
	servidor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		falso.ServeHTTP(w, r)
	}))
	t.Cleanup(servidor.Close)
	t.Setenv("S3_ENDPOINT", servidor.URL)
	t.Setenv("S3_BUCKET", "comprovantes")
	t.Setenv("S3_ACCESS_KEY", "siena-falso")
	t.Setenv("S3_SECRET_KEY", "siena-falso-segredo")
	return novoAmbienteDeCobrancas(t)
}

// TestComprovanteAcessoNegadoNaoEmiteURL cobre "Acesso fora do escopo":
// outra atleta (da mesma ou de outra categoria), coach com ou sem
// vínculo nas duas rotas, admin de outra categoria ou sem escopo,
// pendentes nas duas rotas e falta de sessão — nenhum recebe URL nem
// assinatura, e o arquivo e o estado ficam intactos para a autora.
func TestComprovanteAcessoNegadoNaoEmiteURL(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeAcessoAoComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "acesso.negado.autora@siena.invalid", "Autora do Negado", "fem_base", "active")
	terceiraMesma := a.criarAtletaDeCobranca(t, "acesso.negado.terceira@siena.invalid", "Terceira da Categoria", "fem_base", "active")
	terceiraOutra := a.criarAtletaDeCobranca(t, "acesso.negado.outra@siena.invalid", "Terceira de Outra", "masc_comp", "active")
	atletaPendente := a.criarAtletaDeCobranca(t, "acesso.negado.pendente@siena.invalid", "Atleta Pendente", "fem_base", "pending_approval")
	coach := a.criarContaDeCobranca(t, "acesso.negado.coach@siena.invalid", "coach", "active")
	// O vínculo de comissão na categoria NÃO concede acesso ao arquivo.
	criarVinculoDoClube(t, a.pool, "", "fem_base", "Técnica Sintética", "Técnica")
	adminGlobal := a.criarContaDeCobranca(t, "acesso.negado.global@siena.invalid", "admin", "active")
	adminOutraCategoria := a.criarContaDeCobranca(t, "acesso.negado.fora@siena.invalid", "admin", "active")
	adminSemEscopo := a.criarContaDeCobranca(t, "acesso.negado.vazio@siena.invalid", "admin", "active")
	adminPendente := a.criarContaDeCobranca(t, "acesso.negado.pendente.admin@siena.invalid", "admin", "pending_approval")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	definirCategoriasFinanceiras(t, a.pool, adminOutraCategoria.ID, []string{"masc_comp"})
	definirCategoriasFinanceiras(t, a.pool, adminSemEscopo.ID, []string{})
	definirCategoriasFinanceiras(t, a.pool, adminPendente.ID, nil)

	cookieAutora := a.abrirSessao(t, autora)
	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdf := pdfDoComprovante("ACESSO-NEGADO", 0)
	envio := enviarComprovanteDeAcesso(t, a, cobrancaID, cookieAutora, pdf)

	// A baseline primeiro: sem a rota, o teste cai aqui, nunca num 404
	// negado que passaria de graça pela ausência do recurso.
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), cookieAutora),
		cobrancaID, envio.ID, pdf)

	casos := []struct {
		nome    string
		caminho string
		cookie  *http.Cookie
		status  int
		codigo  string
	}{
		{"sem sessão na rota da atleta", caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), nil, http.StatusUnauthorized, "unauthorized"},
		{"sem sessão na rota admin", caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), nil, http.StatusUnauthorized, "unauthorized"},
		{"outra atleta da mesma categoria", caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), a.abrirSessao(t, terceiraMesma), http.StatusNotFound, "not_found"},
		{"outra atleta de outra categoria", caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), a.abrirSessao(t, terceiraOutra), http.StatusNotFound, "not_found"},
		{"atleta pendente", caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), a.abrirSessao(t, atletaPendente), http.StatusForbidden, "forbidden"},
		{"coach na rota admin", caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"coach na rota da atleta", caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"admin com escopo de outra categoria", caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), a.abrirSessao(t, adminOutraCategoria), http.StatusForbidden, "forbidden"},
		{"admin com escopo vazio", caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), a.abrirSessao(t, adminSemEscopo), http.StatusForbidden, "forbidden"},
		{"admin pendente", caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), a.abrirSessao(t, adminPendente), http.StatusForbidden, "forbidden"},
		{"autora na rota admin", caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieAutora, http.StatusForbidden, "forbidden"},
		{"admin global na rota da atleta", caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), a.abrirSessao(t, adminGlobal), http.StatusForbidden, "forbidden"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDoComprovanteSemURL(t, buscar(t, a.servidor, caso.caminho, caso.cookie), caso.status, caso.codigo)
		})
	}

	// Nenhuma negativa assina, apaga nem muda o estado: a autora lê o
	// mesmo arquivo logo depois, byte a byte.
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaID, "receipt_under_review")
	if objetos := falso.objetosDoFalso(); len(objetos) != 1 {
		t.Fatalf("as negativas retiveram %d objeto(s) no falso, quer o único envio", len(objetos))
	}
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), cookieAutora),
		cobrancaID, envio.ID, pdf)
}

// TestComprovanteAcessoRevalidaAutorizacaoACadaRequisicao prova que a
// emissão não cacheia a decisão: acesso bom hoje cai na mesma sessão
// quando a versão da sessão avança (401), quando o escopo financeiro do
// admin é retirado (403, e volta a passar ao ser restaurado) e quando a
// atleta deixa de estar ativa (403) — cada pedido relê o banco.
func TestComprovanteAcessoRevalidaAutorizacaoACadaRequisicao(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeAcessoAoComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "acesso.revalida.autora@siena.invalid", "Autora da Revalidação", "fem_base", "active")
	outraAutora := a.criarAtletaDeCobranca(t, "acesso.revalida.outra@siena.invalid", "Outra Autora", "fem_base", "active")
	adminEscopo := a.criarContaDeCobranca(t, "acesso.revalida.admin@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminEscopo.ID, []string{"fem_base"})

	cookieAutora := a.abrirSessao(t, autora)
	cookieOutra := a.abrirSessao(t, outraAutora)
	cookieAdmin := a.abrirSessao(t, adminEscopo)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdf := pdfDoComprovante("ACESSO-REVALIDA", 0)
	envio := enviarComprovanteDeAcesso(t, a, cobrancaID, cookieAutora, pdf)

	cobrancaDaOutra := inserirCobrancaDoComprovante(t, a.pool, outraAutora.ID, "fem_base", "open")
	pdfDaOutra := pdfDoComprovante("ACESSO-REVALIDA-OUTRA", 0)
	envioDaOutra := enviarComprovanteDeAcesso(t, a, cobrancaDaOutra, cookieOutra, pdfDaOutra)

	// Baselines: os três atores autorizados leem os seus arquivos.
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), cookieAutora),
		cobrancaID, envio.ID, pdf)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaDaOutra, envioDaOutra.ID), cookieOutra),
		cobrancaDaOutra, envioDaOutra.ID, pdfDaOutra)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieAdmin),
		cobrancaID, envio.ID, pdf)

	// O escopo some entre um pedido e outro: o próximo é negado na hora.
	definirCategoriasFinanceiras(t, a.pool, adminEscopo.ID, []string{"masc_comp"})
	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieAdmin),
		http.StatusForbidden, "forbidden")

	// Restaurado o escopo, a mesma sessão volta a assinar: é leitura
	// presente do banco a cada requisição, não decisão guardada.
	definirCategoriasFinanceiras(t, a.pool, adminEscopo.ID, []string{"fem_base"})
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieAdmin),
		cobrancaID, envio.ID, pdf)

	// A versão da sessão da autora avança (sessão revogada): o cookie
	// antigo não assina URL nova.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, autora.ID); err != nil {
		t.Fatalf("revogar a sessão sintética da autora: %v", err)
	}
	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), cookieAutora),
		http.StatusUnauthorized, "unauthorized")

	// A outra autora deixa de estar ativa: a guarda da rota nega.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET status = 'pending_approval', updated_at = now()
WHERE id = $1::uuid`, outraAutora.ID); err != nil {
		t.Fatalf("desativar a outra autora sintética: %v", err)
	}
	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaDaOutra, envioDaOutra.ID), cookieOutra),
		http.StatusForbidden, "forbidden")

	// As revogações são por conta: o admin no escopo continua lendo.
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieAdmin),
		cobrancaID, envio.ID, pdf)
	if objetos := falso.objetosDoFalso(); len(objetos) != 2 {
		t.Fatalf("o bucket retém %d objeto(s) ao fim da revalidação, quer os dois envios", len(objetos))
	}
}

// TestComprovanteAcessoEnvioAnteriorGuardadoEEnvioDeOutraCobranca cobre
// a distinção entre envios da mesma cobrança e a ligação cobrança↔envio:
// o envio anterior, ainda guardado depois de um reenvio, continua
// acessível (autora e admin no escopo) com os seus próprios bytes; o id
// de um envio sob o caminho de outra cobrança — e ids inexistentes ou
// malformados dos dois segmentos — são o mesmo 404 sem URL.
func TestComprovanteAcessoEnvioAnteriorGuardadoEEnvioDeOutraCobranca(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeAcessoAoComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "acesso.anterior.autora@siena.invalid", "Autora do Anterior", "fem_base", "active")
	adminEscopo := a.criarContaDeCobranca(t, "acesso.anterior.admin@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminEscopo.ID, []string{"fem_base"})
	cookieAutora := a.abrirSessao(t, autora)
	cookieAdmin := a.abrirSessao(t, adminEscopo)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdfAnterior := pdfDoComprovante("ACESSO-ANTES", 0)
	envioAnterior := enviarComprovanteDeAcesso(t, a, cobrancaID, cookieAutora, pdfAnterior)

	// A reabertura pós-recusa que a revisão futura produz entra aqui
	// como fixture de estado: sem ela, o segundo upload seria 409 e o
	// teste estaria exigindo a revisão, não observando disponibilidade.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE charges SET status = 'open' WHERE id = $1::uuid`, cobrancaID); err != nil {
		t.Fatalf("reabrir a cobrança de fixture para o reenvio: %v", err)
	}
	pdfNovo := pdfDoComprovante("ACESSO-DEPOIS", 0)
	envioNovo := enviarComprovanteDeAcesso(t, a, cobrancaID, cookieAutora, pdfNovo)

	if envioNovo.ID == envioAnterior.ID {
		t.Fatalf("os dois envios da mesma cobrança têm o mesmo id %q; o envio precisa distinguir as tentativas", envioNovo.ID)
	}
	if objetos := falso.objetosDoFalso(); len(objetos) != 2 {
		t.Fatalf("o bucket retém %d objeto(s) depois do reenvio, quer os dois envios", len(objetos))
	}

	// O arquivo anterior segue guardado e assinável, com os bytes dele
	// — pela autora e pelo admin no escopo; o novo assina os dele.
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envioAnterior.ID), cookieAutora),
		cobrancaID, envioAnterior.ID, pdfAnterior)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envioAnterior.ID), cookieAdmin),
		cobrancaID, envioAnterior.ID, pdfAnterior)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envioNovo.ID), cookieAutora),
		cobrancaID, envioNovo.ID, pdfNovo)

	// Outra cobrança da mesma autora, com envio próprio: cruzar os ids
	// dos dois lados não assina nada sob o caminho errado.
	outraCobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	envioDaOutra := enviarComprovanteDeAcesso(t, a, outraCobrancaID, cookieAutora, pdfDoComprovante("ACESSO-OUTRA", 0))

	cruzados := []struct {
		nome    string
		caminho string
		cookie  *http.Cookie
	}{
		{"envio da outra cobrança sob a primeira (atleta)", caminhoComprovanteAcessoAtleta(cobrancaID, envioDaOutra.ID), cookieAutora},
		{"envio da primeira sob a outra cobrança (atleta)", caminhoComprovanteAcessoAtleta(outraCobrancaID, envioAnterior.ID), cookieAutora},
		{"envio da primeira sob a outra cobrança (admin no escopo)", caminhoComprovanteAcessoAdmin(outraCobrancaID, envioAnterior.ID), cookieAdmin},
		{"envio inexistente", caminhoComprovanteAcessoAtleta(cobrancaID, uuidInexistenteDaCobranca), cookieAutora},
		{"envio malformado", caminhoComprovanteAcessoAtleta(cobrancaID, "nao-e-uuid"), cookieAutora},
		{"cobrança inexistente", caminhoComprovanteAcessoAtleta(uuidInexistenteDaCobranca, envioAnterior.ID), cookieAutora},
		{"cobrança malformada", caminhoComprovanteAcessoAtleta("nao-e-uuid", envioAnterior.ID), cookieAutora},
		{"cobrança inexistente (admin no escopo)", caminhoComprovanteAcessoAdmin(uuidInexistenteDaCobranca, envioAnterior.ID), cookieAdmin},
	}
	for _, caso := range cruzados {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDoComprovanteSemURL(t, buscar(t, a.servidor, caso.caminho, caso.cookie),
				http.StatusNotFound, "not_found")
		})
	}
}

// TestComprovanteAcessoArquivoExpiradoRemovidoEPendentePreservado cobre a
// disponibilidade observada aos 90 dias sem exigir o job de guarda: o
// envio revisado com mais de 90 dias cujo objeto já foi removido não
// emite URL para ninguém (404), e o envio com mais de 90 dias ainda em
// análise e com o objeto guardado continua acessível até a decisão.
func TestComprovanteAcessoArquivoExpiradoRemovidoEPendentePreservado(t *testing.T) {
	falso := novoFalsoS3()
	a := novoAmbienteDeAcessoAoComprovante(t, falso)

	autora := a.criarAtletaDeCobranca(t, "acesso.guarda.autora@siena.invalid", "Autora da Guarda", "fem_base", "active")
	adminEscopo := a.criarContaDeCobranca(t, "acesso.guarda.admin@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminEscopo.ID, []string{"fem_base"})
	cookieAutora := a.abrirSessao(t, autora)
	cookieAdmin := a.abrirSessao(t, adminEscopo)

	// Envio que será o revisado expirado: baseline acessível primeiro.
	cobrancaVelhaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdfVelho := pdfDoComprovante("ACESSO-EXPIRADO", 0)
	envioVelho := enviarComprovanteDeAcesso(t, a, cobrancaVelhaID, cookieAutora, pdfVelho)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaVelhaID, envioVelho.ID), cookieAutora),
		cobrancaVelhaID, envioVelho.ID, pdfVelho)

	// Pós-revisão + pós-guarda simulados: cobrança paga (confirmação
	// futura), envio retroagido além dos 90 dias e objeto apagado do
	// bucket. Nada disso exige revisão (2.9/2.10) nem job (2.13/2.14).
	retroagirEnvioDoComprovante(t, a.pool, envioVelho.ID, 91)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE charges SET status = 'paid' WHERE id = $1::uuid`, cobrancaVelhaID); err != nil {
		t.Fatalf("marcar a cobrança expirada como paga na fixture: %v", err)
	}
	apagarObjetoDoFalsoS3PorConteudo(t, falso, pdfVelho)

	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaVelhaID, envioVelho.ID), cookieAutora),
		http.StatusNotFound, "not_found")
	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaVelhaID, envioVelho.ID), cookieAdmin),
		http.StatusNotFound, "not_found")
	// A ausência do arquivo não apaga a revisão simulada nem o estado.
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaVelhaID, "paid")

	// O outro envio passou dos 90 dias ainda em análise, com o objeto
	// guardado: a disponibilidade segue até a decisão administrativa.
	cobrancaPendenteID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdfPendente := pdfDoComprovante("ACESSO-PENDENTE", 0)
	envioPendente := enviarComprovanteDeAcesso(t, a, cobrancaPendenteID, cookieAutora, pdfPendente)
	retroagirEnvioDoComprovante(t, a.pool, envioPendente.ID, 91)

	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaPendenteID, envioPendente.ID), cookieAutora),
		cobrancaPendenteID, envioPendente.ID, pdfPendente)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaPendenteID, envioPendente.ID), cookieAdmin),
		cobrancaPendenteID, envioPendente.ID, pdfPendente)
}

// TestComprovanteAcessoSemStorageConfigurado cobre a degradação do
// bootstrap sem S3_*: o roteador monta e só o acesso responde 500
// internal, sem URL — o upload de 2.6 falha do mesmo jeito. O envio de
// fixture é inserido direto porque, sem storage, nenhum upload novo
// conseguiria existir; é o banco que um desligamento posterior da
// configuração deixaria para trás.
func TestComprovanteAcessoSemStorageConfigurado(t *testing.T) {
	t.Setenv("S3_ENDPOINT", "")
	t.Setenv("S3_BUCKET", "")
	t.Setenv("S3_ACCESS_KEY", "")
	t.Setenv("S3_SECRET_KEY", "")
	a := novoAmbienteDeCobrancas(t)

	autora := a.criarAtletaDeCobranca(t, "acesso.semstorage.autora@siena.invalid", "Autora Sem Storage", "fem_base", "active")
	cookieAutora := a.abrirSessao(t, autora)
	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "receipt_under_review")

	var envioID string
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO charge_receipts (charge_id, sender_id, object_key)
VALUES ($1::uuid, $2::uuid, $3)
RETURNING id::text`, cobrancaID, autora.ID, "cobrancas/"+cobrancaID+"/manual.pdf").Scan(&envioID)
	if err != nil {
		t.Fatalf("inserir o envio de fixture sem storage: %v", err)
	}

	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envioID), cookieAutora),
		http.StatusInternalServerError, "internal")
}

// exigirSeaweedFSRealNoArParaAcesso pula este arquivo quando o S3 local
// não responde no /healthz do compose: sem o serviço real, a prova de
// leitura assinada não tem objeto (o banco ausente já pulou antes, via
// dbtest, quando SIENA_EXIGIR_BANCO_TESTE não está ligado).
func exigirSeaweedFSRealNoArParaAcesso(t *testing.T) {
	t.Helper()

	cliente := &http.Client{Timeout: 2 * time.Second}
	resp, err := cliente.Get(endpointDoSeaweedFSParaAcesso + "/healthz")
	if err != nil {
		t.Skipf("SeaweedFS local indisponível em %s (%v); suba com docker compose up -d --wait postgres s3", endpointDoSeaweedFSParaAcesso, err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Skipf("SeaweedFS local em %s respondeu %d no /healthz, quer 200; suba com docker compose up -d --wait postgres s3", endpointDoSeaweedFSParaAcesso, resp.StatusCode)
	}
}

// removerChaveDoSeaweedFSParaAcesso apaga a chave de teste do bucket
// real com as credenciais públicas de desenvolvimento; é a limpeza do
// objeto compartilhado ao fim do teste, pelo mesmo cliente S3 da API.
func removerChaveDoSeaweedFSParaAcesso(chave string) error {
	cliente, err := minio.New("127.0.0.1:8333", &minio.Options{
		Creds:  credentials.NewStaticV4(chaveDeAcessoDoSeaweedParaTeste, segredoDeAcessoDoSeaweedParaTeste, ""),
		Secure: false,
		Region: "us-east-1",
	})
	if err != nil {
		return err
	}
	ctx, cancelar := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelar()
	return cliente.RemoveObject(ctx, "comprovantes", chave, minio.RemoveObjectOptions{})
}

// TestComprovanteAcessoURLAssinadaNoSeaweedFSReal é a prova de leitura
// assinada de verdade: upload pela fronteira real contra o SeaweedFS
// local, acessos da autora e do admin no escopo emitindo URL cujo GET
// devolve os bytes integrais, leitura sem assinatura recusada (403,
// bucket privado) e, removido o objeto, a URL antes válida passa a 404
// no storage — sem assinar de novo depois da remoção (a API já nega
// antes, provado no falso; aqui se prova que a assinatura era real).
func TestComprovanteAcessoURLAssinadaNoSeaweedFSReal(t *testing.T) {
	exigirSeaweedFSRealNoArParaAcesso(t)

	t.Setenv("S3_ENDPOINT", endpointDoSeaweedFSParaAcesso)
	t.Setenv("S3_BUCKET", "comprovantes")
	t.Setenv("S3_ACCESS_KEY", chaveDeAcessoDoSeaweedParaTeste)
	t.Setenv("S3_SECRET_KEY", segredoDeAcessoDoSeaweedParaTeste)
	a := novoAmbienteDeCobrancas(t)

	autora := a.criarAtletaDeCobranca(t, "acesso.real.autora@siena.invalid", "Autora do Real", "fem_base", "active")
	adminEscopo := a.criarContaDeCobranca(t, "acesso.real.admin@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminEscopo.ID, []string{"fem_base"})
	cookieAutora := a.abrirSessao(t, autora)
	cookieAdmin := a.abrirSessao(t, adminEscopo)

	cobrancaID := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdf := pdfDoComprovante("ACESSO-REAL", 0)
	envio := enviarComprovanteDeAcesso(t, a, cobrancaID, cookieAutora, pdf)
	// Rede best-effort desde o upload: se o acesso falhar antes da
	// limpeza explícita abaixo, o objeto não fica órfão no bucket local.
	// A chave derivada aqui é só para apagar; a prova lê a chave da URL.
	t.Cleanup(func() {
		_ = removerChaveDoSeaweedFSParaAcesso("cobrancas/" + cobrancaID + "/" + envio.ID + ".pdf")
	})

	acesso := exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaID, envio.ID), cookieAutora),
		cobrancaID, envio.ID, pdf)

	assinada, err := url.Parse(acesso.URL)
	if err != nil {
		t.Fatalf("ler a URL temporária real %q: %v", acesso.URL, err)
	}
	chave, err := url.PathUnescape(strings.TrimPrefix(assinada.Path, "/comprovantes/"))
	if err != nil || chave == "" || chave == assinada.Path {
		t.Fatalf("extrair a chave da URL real %q: %v", acesso.URL, err)
	}
	// Rede de limpeza mesmo se uma asserção abaixo falhar no meio.
	t.Cleanup(func() { _ = removerChaveDoSeaweedFSParaAcesso(chave) })

	// Sem a assinatura, o bucket privado recusa a mesma leitura.
	cliente := &http.Client{Timeout: 10 * time.Second}
	anonima := *assinada
	anonima.RawQuery = ""
	respAnon, err := cliente.Get(anonima.String())
	if err != nil {
		t.Fatalf("leitura anônima do objeto real: %v", err)
	}
	corpoAnon, _ := io.ReadAll(respAnon.Body)
	respAnon.Body.Close()
	if respAnon.StatusCode != http.StatusForbidden {
		t.Fatalf("leitura anônima do objeto real = %d, quer 403 (bucket privado): %s", respAnon.StatusCode, corpoAnon)
	}

	// O admin no escopo emite outra URL válida para o mesmo objeto.
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaID, envio.ID), cookieAdmin),
		cobrancaID, envio.ID, pdf)

	// Removido o objeto, a assinatura antiga já não lê nada no storage.
	if err := removerChaveDoSeaweedFSParaAcesso(chave); err != nil {
		t.Fatalf("remover o objeto real de teste %q: %v", chave, err)
	}
	respDepois, err := cliente.Get(acesso.URL)
	if err != nil {
		t.Fatalf("relê a URL temporária depois da remoção: %v", err)
	}
	corpoDepois, _ := io.ReadAll(respDepois.Body)
	respDepois.Body.Close()
	if respDepois.StatusCode != http.StatusNotFound {
		t.Fatalf("URL temporária depois da remoção do objeto = %d, quer 404 no storage: %s", respDepois.StatusCode, corpoDepois)
	}
}
