package httpapi_test

// Regressões dos achados da revisão agy API R1 e dos centavos de B06
// (change financeiro-pix; desenhos D1/D3/D5 e Risks do design.md, specs
// financeiro-pix e web-push). Este arquivo só ADICIONA testes: nenhum
// helper congelado deste pacote é alterado, e tudo é exercitado pela
// fronteira real (NovoRoteadorComSessao, sessão de teste, PostgreSQL
// descartável e o falso S3 de comprovante_upload_test.go) reusando as
// fixtures dos irmãos (ambiente, contas, escopo financeiro, push com
// transporte injetado, consultas de A11 e fila de B06). A metade da
// guarda (órfãos no bucket) mora em
// api/internal/financeiro/guarda_revisao_r1_test.go.
//
// Casos:
//
//  1. Push de nova cobrança (D1): com o transporte deliberadamente
//     bloqueado até o teste liberar, o 201 da publicação chega ANTES da
//     liberação, o despacho só enxerga o lote já commitado pela conexão
//     independente, e o push continua mesmo depois de o contexto do
//     HTTP ser cancelado (o despacho sai desvinculado dele). Sem
//     sleeps: tudo é sincronizado por canal, com prazo generoso só
//     para declarar a falha, e a liberação está garantida no Cleanup.
//  2. A11 no recorte da categoria atual: atleta com cobranças em duas
//     categorias só vê na lista as da categoria da ficha hoje.
//  3. Acesso a comprovante revisado com 91 dias e objeto ainda
//     presente: 404 para atleta e admin SEM consultar o S3 (a resposta
//     é decidível só com submitted_at + reviewed_* do banco), enquanto
//     o envio antigo ainda em análise continua acessível.
//  5. Fila de B06 e os centavos: valor acima de 2^53-1 viaja como
//     string decimal exata; valor na faixa segura mantém o número JSON
//     atual, como o contrato congelado da fila espera.

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

// prazoDeEsperaR1 é a folga generosa só para declarar falha quando um
// evento que devia chegar por canal nunca chega: o caminho feliz não
// depende dele (nenhum sleep sincroniza o teste), e 20s está bem acima
// do tempo de um PostgreSQL local descartável responder.
const prazoDeEsperaR1 = 20 * time.Second

// ---------------------------------------------------------------------
// Caso 1: push bloqueado não segura o 201 nem morre com o HTTP.
// ---------------------------------------------------------------------

// chamadaBloqueadaR1 é o retrato de uma tentativa do transporte
// bloqueado: o estado commitado visível pela conexão independente na
// entrada e de novo depois da liberação, já com o HTTP cancelado.
type chamadaBloqueadaR1 struct {
	Destino                  push.Destino
	Mensagem                 push.Mensagem
	TTL                      time.Duration
	IDsDasCargas             []string
	ChavesDosAvisos          []string
	ErroDaLeitura            error
	ErroDoContexto           error
	IDsDepoisDaLiberacao     []string
	ChavesDepoisDaLiberacao  []string
	ErroDepoisDaLiberacao    error
}

// transporteBloqueadoR1 bloqueia cada envio até o teste liberar: lê o
// estado commitado por um pool independente, anuncia a entrada, espera
// a liberação (ignorando o contexto, como um provedor lento faria) e
// só então conclui. A liberação é idempotente e está no Cleanup do
// ambiente, para nenhum caminho — nem o do teste vermelho — deixar o
// handler preso atrás do transporte.
type transporteBloqueadoR1 struct {
	pool         *pgxpool.Pool
	naEntrada    chan chamadaBloqueadaR1
	concluida    chan chamadaBloqueadaR1
	liberar      chan struct{}
	liberarOnce  sync.Once
	terminou     chan struct{}
	terminouOnce sync.Once
}

// liberarR1 solta o transporte uma única vez.
func (f *transporteBloqueadoR1) liberarR1() {
	f.liberarOnce.Do(func() { close(f.liberar) })
}

// terminarR1 sinaliza, uma única vez, que um envio concluiu.
func (f *transporteBloqueadoR1) terminarR1() {
	f.terminouOnce.Do(func() { close(f.terminou) })
}

func (f *transporteBloqueadoR1) Enviar(ctx context.Context, destino push.Destino, mensagem push.Mensagem, ttl time.Duration) push.Resultado {
	defer f.terminarR1()

	chamada := chamadaBloqueadaR1{Destino: destino, Mensagem: mensagem, TTL: ttl}
	chamada.IDsDasCargas, chamada.ErroDaLeitura = f.lerColunaR1(ctx, `SELECT id::text FROM charges ORDER BY id`)
	if chamada.ErroDaLeitura == nil {
		chamada.ChavesDosAvisos, chamada.ErroDaLeitura = f.lerColunaR1(ctx, `
SELECT source_event_key FROM notifications
WHERE type = 'charge_created'
ORDER BY source_event_key`)
	}
	f.naEntrada <- chamada

	// Bloqueio deliberado: provedor lento que não responde até liberar.
	<-f.liberar

	// Relê já liberado, com o contexto tal como chegou ao transporte:
	// é aqui que um contexto ainda atado ao HTTP cancelado denunciaria
	// a tentativa (consulta morta), mesmo com o envio concluído.
	chamada.ErroDoContexto = ctx.Err()
	chamada.IDsDepoisDaLiberacao, chamada.ErroDepoisDaLiberacao = f.lerColunaR1(ctx, `SELECT id::text FROM charges ORDER BY id`)
	if chamada.ErroDepoisDaLiberacao == nil {
		chamada.ChavesDepoisDaLiberacao, chamada.ErroDepoisDaLiberacao = f.lerColunaR1(ctx, `
SELECT source_event_key FROM notifications
WHERE type = 'charge_created'
ORDER BY source_event_key`)
	}
	f.concluida <- chamada
	return push.Resultado{Status: http.StatusCreated}
}

// lerColunaR1 lê uma coluna única de texto pela conexão independente.
func (f *transporteBloqueadoR1) lerColunaR1(ctx context.Context, consulta string) ([]string, error) {
	linhas, err := f.pool.Query(ctx, consulta)
	if err != nil {
		return nil, err
	}
	defer linhas.Close()

	valores := make([]string, 0)
	for linhas.Next() {
		var valor string
		if err := linhas.Scan(&valor); err != nil {
			return nil, err
		}
		valores = append(valores, valor)
	}
	return valores, linhas.Err()
}

// ambienteBloqueadoR1 é o ambienteDeCobrancas com o roteador real
// montado sobre o transporte bloqueado e um segundo pool independente
// para o falso ler o estado commitado.
type ambienteBloqueadoR1 struct {
	ambienteDeCobrancas
	transporte       *transporteBloqueadoR1
	poolIndependente *pgxpool.Pool
}

func novoAmbienteBloqueadoR1(t *testing.T) *ambienteBloqueadoR1 {
	t.Helper()

	definirAmbientePushHTTP(t, true)

	urlDoBanco := dbtest.New(t)
	pool, err := db.Abrir(t.Context(), urlDoBanco)
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	poolIndependente, err := db.Abrir(t.Context(), urlDoBanco)
	if err != nil {
		t.Fatalf("abrir o pool independente do transporte bloqueado: %v", err)
	}
	t.Cleanup(poolIndependente.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	transporte := &transporteBloqueadoR1{
		pool:      poolIndependente,
		naEntrada: make(chan chamadaBloqueadaR1, 1),
		concluida: make(chan chamadaBloqueadaR1, 1),
		liberar:   make(chan struct{}),
		terminou:  make(chan struct{}),
	}
	// Liberação garantida no Cleanup, antes do fechamento dos pools
	// (registrado depois deles, roda antes no LIFO): solta o transporte
	// e espera a tentativa terminar, com folga, para nenhum goroutine
	// do handler tocar o pool já fechado.
	t.Cleanup(func() {
		transporte.liberarR1()
		select {
		case <-transporte.terminou:
		case <-time.After(10 * time.Second):
		}
	})

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes,
		httpapi.ComTransporteDePush(transporte))

	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	mux.Handle("/", roteador)

	return &ambienteBloqueadoR1{
		ambienteDeCobrancas: ambienteDeCobrancas{servidor: mux, pool: pool, hash: hash},
		transporte:          transporte,
		poolIndependente:    poolIndependente,
	}
}

// TestFinanceiroR1PushBloqueado201AntesDeLiberarEContinuaAposCancelarHTTP
// cobre o achado R1 do push de nova cobrança (D1): o transporte fica
// bloqueado até o teste liberar; mesmo assim o POST responde 201 antes
// da liberação, o lote já está commitado e visível pela conexão
// independente quando o push despacha, e cancelar o contexto do HTTP
// no meio do bloqueio não mata a tentativa — ela conclui depois da
// liberação com o estado commitado ainda legível.
func TestFinanceiroR1PushBloqueado201AntesDeLiberarEContinuaAposCancelarHTTP(t *testing.T) {
	a := novoAmbienteBloqueadoR1(t)

	admin := a.criarContaDeCobranca(t, "r1.push.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)
	atleta := a.criarAtletaDeCobranca(t, "r1.push.atleta@siena.invalid", "Atleta do Push Bloqueado", "fem_base", "active")
	habilitarLigaECobrancaDaCobranca(t, a.pool, atleta.ID, true)
	endpointAtleta := inscreverInstalacaoDaCobranca(t, a.pool, atleta.ID)

	pedido := escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Mensalidade com push bloqueado",
		ValorCentavos: 2590,
		Vencimento:    vencimentoFuturoDaCobranca(),
		AtletaIDs:     idsDaCobranca(atleta.ID),
	}
	dados, err := json.Marshal(pedido)
	if err != nil {
		t.Fatalf("montar o corpo da publicação: %v", err)
	}

	ctxHTTP, cancelarHTTP := context.WithCancel(context.Background())
	defer cancelarHTTP()
	req := httptest.NewRequest(http.MethodPost, caminhoDasCobrancasDoAdmin, bytes.NewReader(dados))
	req = req.WithContext(ctxHTTP)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	req.AddCookie(cookieAdmin)
	gravador := httptest.NewRecorder()
	resposta := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		a.servidor.ServeHTTP(gravador, req)
		resposta <- gravador
	}()

	// O push despachou (e está bloqueado no transporte). A leitura
	// independente dele é só conferida depois, contra os ids do 201.
	var entrada chamadaBloqueadaR1
	select {
	case entrada = <-a.transporte.naEntrada:
	case <-time.After(prazoDeEsperaR1):
		t.Fatalf("o push nunca chegou ao transporte em %v", prazoDeEsperaR1)
	}

	// O 201 chega com o transporte ainda bloqueado: a resposta ao
	// admin não espera o provedor. No desenho síncrono atual este
	// select expira — é o vermelho do achado.
	var gravadorResp *httptest.ResponseRecorder
	select {
	case gravadorResp = <-resposta:
	case <-time.After(prazoDeEsperaR1):
		t.Fatalf("a publicação não respondeu 201 com o transporte de push bloqueado em %v (a resposta não pode esperar o provedor)", prazoDeEsperaR1)
	}
	cobrancas, corpo := exigirCriacaoDeCobrancas(t, gravadorResp.Result())
	if len(cobrancas) != 1 {
		t.Fatalf("a publicação devolveu %d cobrança(s), quer 1: %s", len(cobrancas), corpo)
	}
	idsEsperados := idsDasCobrancasPublicadas(cobrancas)

	// Na entrada do transporte, o lote inteiro já estava commitado e
	// visível pela conexão independente: o despacho é pós-commit.
	if entrada.ErroDaLeitura != nil {
		t.Errorf("o transporte não conseguiu ler o estado commitado na entrada: %v", entrada.ErroDaLeitura)
	}
	exigirMesmosIDs(t, idsEsperados, entrada.IDsDasCargas)
	exigirMesmosIDs(t, idsEsperados, entrada.ChavesDosAvisos)
	if entrada.Destino.Endpoint != endpointAtleta {
		t.Errorf("destino do push = %q, quer a instalação da atleta %q", entrada.Destino.Endpoint, endpointAtleta)
	}
	if quer := (push.Mensagem{Tipo: push.TipoCobrancaCriada}); entrada.Mensagem != quer {
		t.Errorf("mensagem = %+v, quer exatamente %+v (só o tipo genérico)", entrada.Mensagem, quer)
	}

	// O HTTP termina e o seu contexto é cancelado com o push ainda
	// bloqueado: a tentativa não pode morrer junto — o despacho sai
	// desvinculado do pedido, e só então o provedor é liberado.
	cancelarHTTP()
	a.transporte.liberarR1()

	var concluida chamadaBloqueadaR1
	select {
	case concluida = <-a.transporte.concluida:
	case <-time.After(prazoDeEsperaR1):
		t.Fatalf("o push não concluiu depois da liberação em %v", prazoDeEsperaR1)
	}
	if concluida.ErroDoContexto != nil {
		t.Errorf("o contexto entregue ao transporte foi cancelado junto com o HTTP (%v); o push deve continuar desvinculado dele", concluida.ErroDoContexto)
	}
	if concluida.ErroDepoisDaLiberacao != nil {
		t.Errorf("o transporte não conseguiu reler o estado commitado depois do cancelamento do HTTP: %v", concluida.ErroDepoisDaLiberacao)
	}
	exigirMesmosIDs(t, idsEsperados, concluida.IDsDepoisDaLiberacao)
	exigirMesmosIDs(t, idsEsperados, concluida.ChavesDepoisDaLiberacao)

	if total := contarCobrancas(t, a.pool); total != 1 {
		t.Fatalf("charges persistidas = %d, quer 1 (o push não desfaz a publicação)", total)
	}
}

// ---------------------------------------------------------------------
// Caso 2: A11 só devolve as cobranças da categoria atual da ficha.
// ---------------------------------------------------------------------

// TestFinanceiroR1A11SomenteCategoriaAtualDaFicha cobre a outra metade
// de "Consultar cobranças próprias" (spec financeiro-pix, D6): a
// atleta tem uma cobrança da categoria anterior e outra da categoria
// atual da ficha; a lista de A11 traz somente a atual — a antiga não
// aparece nem por id nem por título, e o restante da lista é exato.
func TestFinanceiroR1A11SomenteCategoriaAtualDaFicha(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	// A atleta nasce na categoria antiga, recebe a cobrança dela e só
	// depois a ficha muda para a categoria atual.
	atleta := a.criarAtletaDeCobranca(t, "r1.a11.atleta@siena.invalid", "Atleta Da Categoria Atual", "masc_comp", "active")
	cobrancaAntiga := inserirCobrancaDaConsulta(t, a.pool, atleta.ID, "masc_comp",
		"Mensalidade da categoria anterior", "2590", "2026-01-10", "open")
	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET category_id = 'fem_base', updated_at = now()
WHERE user_id = $1::uuid`, atleta.ID); err != nil {
		t.Fatalf("mudar a ficha para a categoria atual: %v", err)
	}
	cobrancaAtual := inserirCobrancaDaConsulta(t, a.pool, atleta.ID, "fem_base",
		"Mensalidade da categoria atual", "2590", "2026-12-20", "open")

	cookieAtleta := a.abrirSessao(t, atleta)
	obtidas, corpo := exigirListaDeCobrancasDoAtleta(t,
		buscar(t, a.servidor, caminhoDasCobrancasConsultadasDoAtleta, cookieAtleta))

	achouAtual, achouAntiga := false, false
	for _, obtida := range obtidas {
		switch obtida.ID {
		case cobrancaAtual:
			achouAtual = true
		case cobrancaAntiga:
			achouAntiga = true
		}
	}
	if !achouAtual {
		t.Errorf("a lista de A11 não contém a cobrança da categoria atual %q: %s", cobrancaAtual, corpo)
	}
	if achouAntiga {
		t.Errorf("a lista de A11 vazou a cobrança %q da categoria anterior, fora do recorte atual: %s", cobrancaAntiga, corpo)
	}
	for _, proibido := range []string{cobrancaAntiga, "Mensalidade da categoria anterior"} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a lista de A11 expôs %q da categoria anterior: %s", proibido, corpo)
		}
	}

	esperadas := []cobrancaConsultadaDoAtleta{{
		ID:            cobrancaAtual,
		Categoria:     "fem_base",
		Titulo:        "Mensalidade da categoria atual",
		ValorCentavos: "2590",
		Vencimento:    "2026-12-20",
		Status:        "open",
	}}
	exigirCobrancasConsultadasIgual(t, obtidas, esperadas, corpo)
}

// ---------------------------------------------------------------------
// Caso 3: revisado há 91 dias não assina URL — nem consulta o S3.
// ---------------------------------------------------------------------

// contadorS3R1 conta os pedidos que chegam ao falso S3, para provar
// que o acesso ao comprovante revisado e expirado é decidido só no
// banco: nenhuma ida ao storage acontece entre o zerar e as respostas.
type contadorS3R1 struct {
	proximo http.Handler
	mu      sync.Mutex
	total   int
}

func (c *contadorS3R1) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c.mu.Lock()
	c.total++
	c.mu.Unlock()
	c.proximo.ServeHTTP(w, r)
}

func (c *contadorS3R1) zerarR1() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.total = 0
}

func (c *contadorS3R1) totalR1() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.total
}

// novoAmbienteR1ComS3Contado monta o ambiente de acesso com o falso S3
// atrás do contador: mesmo contrato e mesmo falso dos testes
// congelados de acesso, com a contagem de consultas acrescentada.
func novoAmbienteR1ComS3Contado(t *testing.T) (*ambienteDeCobrancas, *falsoS3, *contadorS3R1) {
	t.Helper()

	falso := novoFalsoS3()
	contador := &contadorS3R1{proximo: falso}
	servidorS3 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		contador.ServeHTTP(w, r)
	}))
	t.Cleanup(servidorS3.Close)
	t.Setenv("S3_ENDPOINT", servidorS3.URL)
	t.Setenv("S3_BUCKET", "comprovantes")
	t.Setenv("S3_ACCESS_KEY", "siena-falso")
	t.Setenv("S3_SECRET_KEY", "siena-falso-segredo")
	return novoAmbienteDeCobrancas(t), falso, contador
}

// marcarRevisadoAntigoR1 fixa o pós-revisão e pós-prazo de guarda de
// um envio: submetido há 91 dias e revisado há 90, com a cobrança
// paga — sem apagar objeto nenhum do bucket.
func marcarRevisadoAntigoR1(t *testing.T, pool *pgxpool.Pool, cobrancaID, envioID, adminID string) {
	t.Helper()

	tag, err := pool.Exec(t.Context(), `
UPDATE charge_receipts
SET submitted_at = now() - interval '91 days',
    reviewed_by = $2::uuid,
    reviewed_at = now() - interval '90 days',
    review_outcome = 'confirmed'
WHERE id = $1::uuid`, envioID, adminID)
	if err != nil {
		t.Fatalf("marcar o envio %q como revisado há 91 dias: %v", envioID, err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatalf("marcar o envio %q afetou %d linha(s), quer exatamente 1", envioID, tag.RowsAffected())
	}
	if _, err := pool.Exec(t.Context(), `
UPDATE charges SET status = 'paid' WHERE id = $1::uuid`, cobrancaID); err != nil {
		t.Fatalf("marcar a cobrança %q como paga na fixture: %v", cobrancaID, err)
	}
}

// TestFinanceiroR1ComprovanteRevisado91Dias404SemConsultarS3 cobre a
// disponibilidade depois do prazo de guarda (D5): o envio revisado
// com 91 dias e objeto ainda presente já responde o mesmo 404 de
// objeto removido para a atleta e para o admin, sem nenhuma consulta
// ao S3 — submitted_at e a revisão completa bastam para decidir. O
// envio com a mesma idade ainda em análise, ao contrário, continua
// acessível aos dois, byte a byte.
func TestFinanceiroR1ComprovanteRevisado91Dias404SemConsultarS3(t *testing.T) {
	a, falso, contador := novoAmbienteR1ComS3Contado(t)

	autora := a.criarAtletaDeCobranca(t, "r1.acesso.autora@siena.invalid", "Autora R1", "fem_base", "active")
	admin := a.criarContaDeCobranca(t, "r1.acesso.admin@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAutora := a.abrirSessao(t, autora)
	cookieAdmin := a.abrirSessao(t, admin)

	// O envio que será o revisado expirado: baseline acessível antes.
	cobrancaVelha := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdfVelho := pdfDoComprovante("R1-REVISADO-91", 0)
	envioVelho := enviarComprovanteDeAcesso(t, a, cobrancaVelha, cookieAutora, pdfVelho)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaVelha, envioVelho.ID), cookieAutora),
		cobrancaVelha, envioVelho.ID, pdfVelho)

	// O envio ainda em análise com a mesma idade: segue acessível
	// para a autora e para o admin no escopo (a guarda de 90 dias só
	// morde depois da decisão).
	cobrancaPendente := inserirCobrancaDoComprovante(t, a.pool, autora.ID, "fem_base", "open")
	pdfPendente := pdfDoComprovante("R1-PENDENTE-91", 0)
	envioPendente := enviarComprovanteDeAcesso(t, a, cobrancaPendente, cookieAutora, pdfPendente)
	retroagirEnvioDoComprovante(t, a.pool, envioPendente.ID, 91)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaPendente, envioPendente.ID), cookieAutora),
		cobrancaPendente, envioPendente.ID, pdfPendente)
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaPendente, envioPendente.ID), cookieAdmin),
		cobrancaPendente, envioPendente.ID, pdfPendente)

	// Os dois objetos estão presentes no bucket. O velho é então
	// revisado com 91 dias — o objeto continua lá, de propósito: a
	// resposta tem de sair do banco, não da ausência no storage.
	if objetos := falso.objetosDoFalso(); len(objetos) != 2 {
		t.Fatalf("o falso retém %d objeto(s) antes da marcação, quer os 2 envios", len(objetos))
	}
	marcarRevisadoAntigoR1(t, a.pool, cobrancaVelha, envioVelho.ID, admin.ID)
	if objetos := falso.objetosDoFalso(); len(objetos) != 2 {
		t.Fatalf("a marcação reteve %d objeto(s), quer os 2 (o objeto do revisado continua presente)", len(objetos))
	}

	contador.zerarR1()
	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaVelha, envioVelho.ID), cookieAutora),
		http.StatusNotFound, "not_found")
	exigirErroDoComprovanteSemURL(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAdmin(cobrancaVelha, envioVelho.ID), cookieAdmin),
		http.StatusNotFound, "not_found")
	if total := contador.totalR1(); total != 0 {
		t.Errorf("o acesso ao comprovante revisado com 91 dias consultou o S3 %d vez(es); o banco (submitted_at + revisão) já decide o 404, sem storage", total)
	}

	// Nada se moveu: o objeto segue no bucket, a cobrança paga e o
	// envio em análise da outra cobrança continua legível depois.
	if objetos := falso.objetosDoFalso(); len(objetos) != 2 {
		t.Fatalf("o falso retém %d objeto(s) ao fim, quer os 2 preservados", len(objetos))
	}
	exigirStatusDaCobrancaDoComprovante(t, a.pool, cobrancaVelha, "paid")
	exigirURLTemporariaDoComprovante(t,
		buscar(t, a.servidor, caminhoComprovanteAcessoAtleta(cobrancaPendente, envioPendente.ID), cookieAutora),
		cobrancaPendente, envioPendente.ID, pdfPendente)
}

// ---------------------------------------------------------------------
// Caso 5: centavos da fila de B06 além da faixa segura do JavaScript.
// ---------------------------------------------------------------------

// TestFinanceiroR1FilaB06PreservaValorAcimaDaFaixaSeguraEmTextoDecimal
// cobre os centavos da fila de B06: um valor acima de 2^53-1
// (9007199254740991) viaja como string decimal exata — um número JSON
// perderia os últimos bits no JavaScript — enquanto o valor seguro
// mantém o formato numérico que o contrato congelado da fila já
// transporta. A conferência é nos bytes crus de cada item.
func TestFinanceiroR1FilaB06PreservaValorAcimaDaFaixaSeguraEmTextoDecimal(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	atleta := a.criarAtletaDeCobranca(t, "r1.fila.atleta@siena.invalid", "Atleta Da Fila R1", "fem_base", "active")
	admin := a.criarContaDeCobranca(t, "r1.fila.admin@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAdmin := a.abrirSessao(t, admin)

	em := time.Date(2026, time.January, 5, 12, 0, 0, 0, time.UTC)
	cobrancaGrande := inserirCobrancaDaConsulta(t, a.pool, atleta.ID, "fem_base",
		"Mensalidade acima da faixa segura", valorGrandeDaConsulta, "2026-12-20", "receipt_under_review")
	envioGrande := inserirComprovanteDaConsulta(t, a.pool, cobrancaGrande, atleta.ID,
		"cobrancas/"+cobrancaGrande+"/envio-r1-acima-da-faixa.pdf", em, nil, "")

	cobrancaSegura := inserirCobrancaDaConsulta(t, a.pool, atleta.ID, "fem_base",
		"Mensalidade de valor seguro", "2590", "2026-12-20", "receipt_under_review")
	envioSeguro := inserirComprovanteDaConsulta(t, a.pool, cobrancaSegura, atleta.ID,
		"cobrancas/"+cobrancaSegura+"/envio-r1-seguro.pdf", em, nil, "")

	resp := buscar(t, a.servidor, caminhoDaFilaDaRevisao("fem_base"), cookieAdmin)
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
	if len(itens) != 2 {
		t.Fatalf("a fila tem %d item(ns), quer os 2 pendentes: %s", len(itens), corpo)
	}

	porEnvio := make(map[string]map[string]json.RawMessage, len(itens))
	for _, item := range itens {
		exigirCamposDoObjeto(t, item,
			"id", "cobranca_id", "categoria", "atleta_id", "atleta_nome",
			"titulo", "valor_centavos", "vencimento", "estado", "enviado_em")
		var cabecalho struct {
			ID         string `json:"id"`
			CobrancaID string `json:"cobranca_id"`
			Categoria  string `json:"categoria"`
			AtletaID   string `json:"atleta_id"`
		}
		dados, err := json.Marshal(item)
		if err != nil {
			t.Fatalf("serializar o item da fila: %v", err)
		}
		if err := json.Unmarshal(dados, &cabecalho); err != nil {
			t.Fatalf("ler o cabeçalho do item da fila: %v", err)
		}
		if cabecalho.Categoria != "fem_base" || cabecalho.AtletaID != atleta.ID {
			t.Errorf("o item %q veio recortado para categoria/atleta errados: %+v", cabecalho.ID, cabecalho)
		}
		porEnvio[cabecalho.ID] = item
	}

	// Acima de 2^53-1: string decimal exata, byte a byte — o token cru
	// é a aspa seguida dos dígitos de valorGrandeDaConsulta.
	grande, achouGrande := porEnvio[envioGrande]
	if !achouGrande {
		t.Fatalf("a fila não contém o envio do valor grande %q: %s", envioGrande, corpo)
	}
	if token := string(grande["valor_centavos"]); token != `"`+valorGrandeDaConsulta+`"` {
		t.Errorf("valor_centavos acima de 2^53-1 viajou como %s, quer a string decimal exata %q (número JSON perderia precisão no JavaScript)", token, valorGrandeDaConsulta)
	}

	// Na faixa segura: o número JSON de hoje, sem aspas.
	seguro, achouSeguro := porEnvio[envioSeguro]
	if !achouSeguro {
		t.Fatalf("a fila não contém o envio do valor seguro %q: %s", envioSeguro, corpo)
	}
	if token := string(seguro["valor_centavos"]); token != "2590" {
		t.Errorf("valor_centavos seguro viajou como %s, quer o número JSON 2590 (formato atual preservado)", token)
	}
}
