package httpapi_test

// Integração da publicação de B07 até o Web Push (change financeiro-pix,
// tarefa 2.1 completada; D1 e spec web-push): o POST /api/admin/cobrancas
// persiste charges e avisos charge_created numa transação, e só depois
// do commit o produtor despacha push.Mensagem{Tipo: "charge_created"}
// para as instalações elegíveis da titular (atleta ativa, ficha com
// push_league_and_billing ligada, inscrição ativa). Este arquivo fecha
// o buraco que a suíte do pacote push não enxerga: lá, um produtor que
// jamais chamasse push para a cobrança continuaria verde. Aqui, se o
// produtor nunca despachar, a espera no canal expira e o teste falha;
// se despachar antes do commit, o transporte falso não enxerga nada
// pela conexão independente; se o push falhar, a cobrança e o A21
// continuam gravados e a resposta continua 201; se o lote cair em
// rollback, nenhuma chamada acontece.
//
// CONTRATO DE INJEÇÃO PROPOSTO (esperado da implementação, 2.2), que
// preserva a assinatura pública das chamadas existentes:
//
//	func ComTransporteDePush(transporte push.Transporte) OpcaoDoRoteador
//	func NovoRoteadorComSessao(log *slog.Logger,
//	    pronto func(context.Context) error, sessoes *autenticacao.Sessoes,
//	    opcoes ...OpcaoDoRoteador) http.Handler
//
//   - As chamadas atuais com três argumentos compilam sem mudança
//     (parâmetro variádico final); NovoRoteador (sem sessão) e o
//     main.go não mudam. ComTransporteDePush(nil) equivale a omitir a
//     opção.
//   - Com a opção, o transporte injetado substitui SOMENTE o
//     push.Transporte do serviço de push montado pelo roteador: mesmo
//     pool, mesma configuração VAPID do ambiente e as mesmas guardas
//     reais de sessão, Origem, ExigirAdmin, escopo financeiro e a
//     revalidação de inscrição/ficha/preferência em push.Servico.Enviar.
//     A opção sozinha não habilita um canal sem o trio VAPID no
//     ambiente (sem configuração habilitada, Enviar segue devolvendo
//     ErrIndisponivel, como hoje); por isso o fixture liga o ambiente
//     com chaves sintéticas geradas no teste (definirAmbientePushHTTP),
//     nunca com chaves reais.
//   - Sem a opção, o comportamento é o atual: transporte VAPID real
//     construído da configuração do ambiente.
//
// POR QUE RED DE COMPILAÇÃO: NovoRoteadorComSessao monta hoje o serviço
// de push internamente a partir do ambiente, com transporte VAPID real,
// e não expõe costura alguma. Pelas costuras existentes não dá para
// observar a chamada com um transporte falso sem rede externa nem
// flexibilizar a validação de destinos: o TransporteVAPID só disca
// provedores públicos da allowlist (rejeita localhost, IP literal e
// porta não 443 antes da rede), então um servidor HTTP de teste local
// seria recusado, e apontar para um provedor de verdade violaria a
// proibição de rede externa. Resta a interface push.Transporte, que é
// a costura desenhada para o fake; falta só o roteador aceitá-la. Este
// arquivo referencia httpapi.ComTransporteDePush e por isso NÃO compila
// antes de 2.2: o RED esperado é "undefined: httpapi.ComTransporteDePush".
// É o único símbolo novo exigido; nenhum outro arquivo precisa mudar
// para o pacote voltar a compilar quando a opção existir.
//
// O transporte falso lê charges e notifications, a cada chamada, por um
// segundo pool sobre o mesmo banco descartável — uma conexão
// independente da transação do produtor. Sob Read Committed, uma
// leitura anterior ao commit não enxerga as linhas do lote; um
// despacho pós-commit enxerga charges e avisos integrais. As chamadas
// chegam por canal: o lado positivo espera nele com prazo limitado e
// a ausência de chamadas extras usa uma janela de observação limitada
// ao fim da espera — nenhum sleep arbitrário para sincronizar o
// caminho feliz.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

// chamadaFakeDaCobranca é o retrato de uma tentativa de push no instante
// em que ela aconteceu: destino, mensagem e o estado commitado visível
// pela conexão independente naquele momento.
type chamadaFakeDaCobranca struct {
	Destino          push.Destino
	Mensagem         push.Mensagem
	TTL              time.Duration
	CargasVisiveis   int
	AvisosVisiveis   int
	IDsDasCargas     []string
	ChavesDosAvisos  []string
	ErroDaLeitura    error
}

// transporteFakeDaCobranca implementa push.Transporte sem rede: lê o
// estado commitado por um pool independente, entrega o retrato num
// canal para o teste sincronizar e devolve o resultado configurado.
type transporteFakeDaCobranca struct {
	pool      *pgxpool.Pool
	canal     chan chamadaFakeDaCobranca
	resultado push.Resultado
}

func (f *transporteFakeDaCobranca) Enviar(ctx context.Context, destino push.Destino, mensagem push.Mensagem, ttl time.Duration) push.Resultado {
	chamada := chamadaFakeDaCobranca{Destino: destino, Mensagem: mensagem, TTL: ttl}
	chamada.IDsDasCargas, chamada.ErroDaLeitura = f.lerIDsDasCargas(ctx)
	if chamada.ErroDaLeitura == nil {
		chamada.ChavesDosAvisos, chamada.ErroDaLeitura = f.lerChavesDosAvisos(ctx)
	}
	chamada.CargasVisiveis = len(chamada.IDsDasCargas)
	chamada.AvisosVisiveis = len(chamada.ChavesDosAvisos)
	f.canal <- chamada
	return f.resultado
}

func (f *transporteFakeDaCobranca) lerIDsDasCargas(ctx context.Context) ([]string, error) {
	linhas, err := f.pool.Query(ctx, `SELECT id::text FROM charges ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer linhas.Close()

	ids := make([]string, 0)
	for linhas.Next() {
		var id string
		if err := linhas.Scan(&id); err != nil {
			return ids, err
		}
		ids = append(ids, id)
	}
	return ids, linhas.Err()
}

func (f *transporteFakeDaCobranca) lerChavesDosAvisos(ctx context.Context) ([]string, error) {
	linhas, err := f.pool.Query(ctx, `
SELECT source_event_key FROM notifications
WHERE type = 'charge_created'
ORDER BY source_event_key`)
	if err != nil {
		return nil, err
	}
	defer linhas.Close()

	chaves := make([]string, 0)
	for linhas.Next() {
		var chave string
		if err := linhas.Scan(&chave); err != nil {
			return chaves, err
		}
		chaves = append(chaves, chave)
	}
	return chaves, linhas.Err()
}

// ambienteDeCobrancasComPush é o ambienteDeCobrancas com o roteador real
// montado com o transporte falso injetado e um segundo pool independente
// para o fake ler o estado commitado.
type ambienteDeCobrancasComPush struct {
	ambienteDeCobrancas
	transporte       *transporteFakeDaCobranca
	poolIndependente *pgxpool.Pool
}

func novoAmbienteDeCobrancasComPush(t *testing.T, resultado push.Resultado) *ambienteDeCobrancasComPush {
	t.Helper()

	// O canal precisa estar habilitado pela configuração (chaves
	// sintéticas geradas aqui, como nos testes HTTP de push) para o
	// serviço do roteador aceitar o transporte injetado; a opção, por
	// si só, não habilita canal nenhum.
	definirAmbientePushHTTP(t, true)

	urlDoBanco := dbtest.New(t)
	pool, err := db.Abrir(t.Context(), urlDoBanco)
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	poolIndependente, err := db.Abrir(t.Context(), urlDoBanco)
	if err != nil {
		t.Fatalf("abrir o pool independente do transporte falso: %v", err)
	}
	t.Cleanup(poolIndependente.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	transporte := &transporteFakeDaCobranca{
		pool:      poolIndependente,
		canal:     make(chan chamadaFakeDaCobranca, 16),
		resultado: resultado,
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes,
		httpapi.ComTransporteDePush(transporte))

	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	mux.Handle("/", roteador)

	return &ambienteDeCobrancasComPush{
		ambienteDeCobrancas: ambienteDeCobrancas{servidor: mux, pool: pool, hash: hash},
		transporte:          transporte,
		poolIndependente:    poolIndependente,
	}
}

// habilitarLigaECobrancaDaCobranca grava (commita) a preferência
// push_league_and_billing da ficha sintética.
func habilitarLigaECobrancaDaCobranca(t *testing.T, pool *pgxpool.Pool, atletaID string, ligada bool) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
UPDATE athlete_profiles SET push_league_and_billing = $2 WHERE user_id = $1::uuid`, atletaID, ligada); err != nil {
		t.Fatalf("definir a preferência de liga e cobrança: %v", err)
	}
}

// inscreverInstalacaoDaCobranca grava uma inscrição ativa da atleta e
// devolve o endpoint, para o teste saber qual instalação foi tentada.
// O endpoint usa um provedor da allowlist configurada no fixture.
func inscreverInstalacaoDaCobranca(t *testing.T, pool *pgxpool.Pool, atletaID string) string {
	t.Helper()

	var endpoint string
	err := pool.QueryRow(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES (
  $1::uuid,
  gen_random_uuid(),
  'https://fcm.googleapis.com/fcm/send/' || gen_random_uuid(),
  'p256dh-sintetico',
  'auth-sintetico'
)
RETURNING endpoint`, atletaID).Scan(&endpoint)
	if err != nil {
		t.Fatalf("inscrever a instalação sintética: %v", err)
	}
	return endpoint
}

// esperarChamadasDaCobranca recebe exatamente n chamadas do canal com
// prazo limitado. Se o produtor jamais despachar, o prazo expira e o
// teste falha nomeando o que faltou — é a falha que um produtor omisso
// precisa produzir.
func esperarChamadasDaCobranca(t *testing.T, canal <-chan chamadaFakeDaCobranca, esperadas int) []chamadaFakeDaCobranca {
	t.Helper()

	chamadas := make([]chamadaFakeDaCobranca, 0, esperadas)
	prazo := time.NewTimer(5 * time.Second)
	defer prazo.Stop()
	for len(chamadas) < esperadas {
		select {
		case chamada := <-canal:
			chamadas = append(chamadas, chamada)
		case <-prazo.C:
			t.Fatalf("o produtor nao despachou push para a cobranca: %d de %d chamada(s) em 5s",
				len(chamadas), esperadas)
		}
	}
	return chamadas
}

// exigirNenhumaChamadaExtraDaCobranca observa o canal por uma janela
// limitada e falha se qualquer tentativa a mais chegar — inclusive a
// de uma instalação inelegível ou a de um lote em rollback, que um
// despacho assíncrono descuidado ainda tentaria depois da resposta.
func exigirNenhumaChamadaExtraDaCobranca(t *testing.T, canal <-chan chamadaFakeDaCobranca) {
	t.Helper()

	select {
	case chamada := <-canal:
		t.Fatalf("chamada de push inesperada para o endpoint %q (mensagem %+v)",
			chamada.Destino.Endpoint, chamada.Mensagem)
	case <-time.After(300 * time.Millisecond):
	}
}

// exigirChamadasCommitadas confere cada chamada contra o lote publicado:
// a mensagem é só o tipo genérico e, no instante da chamada, charges e
// notifications já estavam commitados e integrais pela conexão
// independente — ou seja, o despacho foi depois do commit.
func exigirChamadasCommitadas(t *testing.T, chamadas []chamadaFakeDaCobranca, idsDasCobrancas []string) {
	t.Helper()

	for _, chamada := range chamadas {
		if chamada.ErroDaLeitura != nil {
			t.Errorf("o transporte nao conseguiu ler o estado no endpoint %q: %v",
				chamada.Destino.Endpoint, chamada.ErroDaLeitura)
		}
		quer := push.Mensagem{Tipo: "charge_created"}
		if chamada.Mensagem != quer {
			t.Errorf("mensagem = %+v, quer exatamente %+v (so o tipo, nenhum valor ou vencimento)",
				chamada.Mensagem, quer)
		}
		carga, err := json.Marshal(chamada.Mensagem)
		if err != nil {
			t.Fatalf("serializar a mensagem despachada: %v", err)
		}
		if string(carga) != `{"type":"charge_created"}` {
			t.Errorf("payload = %s, quer so o tipo generico", carga)
		}
		if chamada.CargasVisiveis != len(idsDasCobrancas) {
			t.Errorf("endpoint %q: %d cobranca(s) visiveis no despacho, quer %d commitadas antes de qualquer push",
				chamada.Destino.Endpoint, chamada.CargasVisiveis, len(idsDasCobrancas))
		}
		if chamada.AvisosVisiveis != len(idsDasCobrancas) {
			t.Errorf("endpoint %q: %d aviso(s) visiveis no despacho, quer %d commitados antes de qualquer push",
				chamada.Destino.Endpoint, chamada.AvisosVisiveis, len(idsDasCobrancas))
		}
		exigirMesmosIDs(t, idsDasCobrancas, chamada.IDsDasCargas)
		exigirMesmosIDs(t, idsDasCobrancas, chamada.ChavesDosAvisos)
	}
}

// idsDasCobrancasPublicadas extrai os ids da resposta de criação, na
// forma de lista para as comparações de conjunto.
func idsDasCobrancasPublicadas(cobrancas []cobrancaNaApi) []string {
	ids := make([]string, 0, len(cobrancas))
	for _, cobranca := range cobrancas {
		ids = append(ids, cobranca.ID)
	}
	return ids
}

// TestCobrancasIntegracaoPushAposCommitSomenteElegiveis é o caminho
// feliz ponta a ponta: POST para a categoria inteira publica cobrança
// e aviso para as quatro atletas ativas, e o push sai — depois do
// commit, como a leitura independente prova — só para as instalações
// elegíveis (duas da primeira atleta e uma da segunda), nunca para a
// atleta sem opt-in nem para a que não tem instalação.
func TestCobrancasIntegracaoPushAposCommitSomenteElegiveis(t *testing.T) {
	a := novoAmbienteDeCobrancasComPush(t, push.Resultado{Status: http.StatusCreated})

	admin := a.criarContaDeCobranca(t, "cobrancas.push.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	elegivelA := a.criarAtletaDeCobranca(t, "cobrancas.push.a@siena.invalid", "Elegível A", "fem_base", "active")
	habilitarLigaECobrancaDaCobranca(t, a.pool, elegivelA.ID, true)
	endpointA1 := inscreverInstalacaoDaCobranca(t, a.pool, elegivelA.ID)
	endpointA2 := inscreverInstalacaoDaCobranca(t, a.pool, elegivelA.ID)

	elegivelB := a.criarAtletaDeCobranca(t, "cobrancas.push.b@siena.invalid", "Elegível B", "fem_base", "active")
	habilitarLigaECobrancaDaCobranca(t, a.pool, elegivelB.ID, true)
	endpointB := inscreverInstalacaoDaCobranca(t, a.pool, elegivelB.ID)

	semOptIn := a.criarAtletaDeCobranca(t, "cobrancas.push.sem.optin@siena.invalid", "Sem Opt-in", "fem_base", "active")
	_ = inscreverInstalacaoDaCobranca(t, a.pool, semOptIn.ID)

	semInscricao := a.criarAtletaDeCobranca(t, "cobrancas.push.sem.inscricao@siena.invalid", "Sem Inscrição", "fem_base", "active")
	habilitarLigaECobrancaDaCobranca(t, a.pool, semInscricao.ID, true)

	pedido := escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Mensalidade com push",
		ValorCentavos: 2590,
		Vencimento:    vencimentoFuturoDaCobranca(),
	}
	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
		pedido, origemDaWeb, cookieAdmin, nil)
	cobrancas, corpo := exigirCriacaoDeCobrancas(t, resp)
	if len(cobrancas) != 4 {
		t.Fatalf("a publicacao devolveu %d cobranca(s), quer 4 (todas as ativas da categoria): %s",
			len(cobrancas), corpo)
	}

	chamadas := esperarChamadasDaCobranca(t, a.transporte.canal, 3)
	exigirNenhumaChamadaExtraDaCobranca(t, a.transporte.canal)

	endpointsTentados := make([]string, 0, len(chamadas))
	for _, chamada := range chamadas {
		endpointsTentados = append(endpointsTentados, chamada.Destino.Endpoint)
	}
	exigirMesmosIDs(t, []string{endpointA1, endpointA2, endpointB}, endpointsTentados)
	exigirChamadasCommitadas(t, chamadas, idsDasCobrancasPublicadas(cobrancas))

	if total := contarCobrancas(t, a.pool); total != 4 {
		t.Fatalf("charges persistidas = %d, quer 4", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 4 {
		t.Fatalf("avisos publicados = %d, quer 4 (push nao cria nem apaga aviso)", total)
	}
}

// TestCobrancasIntegracaoPushComErroSimuladoMantemCobrancaEA21 cobre o
// cenário "Sem permissão ou sem entrega" no ramo do erro do provedor:
// o transporte falso devolve erro temporário, a tentativa acontece
// depois do commit, e a publicação responde 201 com cobrança e A21
// gravados — push quebrado não desfaz persistência.
func TestCobrancasIntegracaoPushComErroSimuladoMantemCobrancaEA21(t *testing.T) {
	a := novoAmbienteDeCobrancasComPush(t, push.Resultado{
		Status: http.StatusServiceUnavailable,
		Erro:   push.ErrEnvioTemporario,
	})

	admin := a.criarContaDeCobranca(t, "cobrancas.push.erro.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)
	atleta := a.criarAtletaDeCobranca(t, "cobrancas.push.erro.atleta@siena.invalid", "Atleta do Erro de Push", "fem_base", "active")
	habilitarLigaECobrancaDaCobranca(t, a.pool, atleta.ID, true)
	_ = inscreverInstalacaoDaCobranca(t, a.pool, atleta.ID)

	pedido := escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Mensalidade com push falhando",
		ValorCentavos: 2590,
		Vencimento:    vencimentoFuturoDaCobranca(),
		AtletaIDs:     idsDaCobranca(atleta.ID),
	}
	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
		pedido, origemDaWeb, cookieAdmin, nil)
	cobrancas, corpo := exigirCriacaoDeCobrancas(t, resp)
	if len(cobrancas) != 1 {
		t.Fatalf("com o push falhando, a publicacao devolveu %d cobranca(s), quer 1: %s", len(cobrancas), corpo)
	}

	chamadas := esperarChamadasDaCobranca(t, a.transporte.canal, 1)
	exigirNenhumaChamadaExtraDaCobranca(t, a.transporte.canal)
	exigirChamadasCommitadas(t, chamadas, idsDasCobrancasPublicadas(cobrancas))

	if total := contarCobrancas(t, a.pool); total != 1 {
		t.Fatalf("charges persistidas apos o erro de push = %d, quer 1", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 1 {
		t.Fatalf("avisos apos o erro de push = %d, quer 1", total)
	}
	exigirAvisoDeCobrancaNoBanco(t, a.pool, cobrancas[0])
}

// TestCobrancasIntegracaoRollbackNaoDespachaPush prova o outro lado: o lote que cai
// no trigger de fixture não produz chamada nenhuma ao transporte —
// nem antes do commit abortado, nem um despacho assíncrono tardio — e,
// removido o trigger, a mesma publicação despacha para os dois
// elegíveis com o estado commitado visível.
func TestCobrancasIntegracaoRollbackNaoDespachaPush(t *testing.T) {
	a := novoAmbienteDeCobrancasComPush(t, push.Resultado{Status: http.StatusCreated})

	admin := a.criarContaDeCobranca(t, "cobrancas.push.rollback.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)
	primeira := a.criarAtletaDeCobranca(t, "cobrancas.push.rollback.a@siena.invalid", "Primeira do Rollback", "fem_base", "active")
	segunda := a.criarAtletaDeCobranca(t, "cobrancas.push.rollback.b@siena.invalid", "Segunda do Rollback", "fem_base", "active")
	for _, atleta := range []contaSintetica{primeira, segunda} {
		habilitarLigaECobrancaDaCobranca(t, a.pool, atleta.ID, true)
		_ = inscreverInstalacaoDaCobranca(t, a.pool, atleta.ID)
	}

	pedido := escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Mensalidade do rollback com push",
		ValorCentavos: 2590,
		Vencimento:    vencimentoFuturoDaCobranca(),
		AtletaIDs:     idsDaCobranca(primeira.ID, segunda.ID),
	}

	instalarFalhaNaCobrancaDoAtleta(t, a.pool, segunda.ID)

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
		pedido, origemDaWeb, cookieAdmin, nil)
	exigirErroDeCobranca(t, resp, http.StatusInternalServerError, "internal")

	// Nenhuma tentativa, nem a que um despacho antes do commit faria
	// durante o pedido, nem uma tardia depois da resposta de erro.
	exigirNenhumaChamadaExtraDaCobranca(t, a.transporte.canal)
	if total := contarCobrancas(t, a.pool); total != 0 {
		t.Fatalf("o rollback deixou %d cobranca(s), quer 0", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 0 {
		t.Fatalf("o rollback deixou %d aviso(s), quer 0", total)
	}

	removerFalhaNaCobranca(t, a.pool)

	resp = requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
		pedido, origemDaWeb, cookieAdmin, nil)
	cobrancas, corpoRetry := exigirCriacaoDeCobrancas(t, resp)
	if len(cobrancas) != 2 {
		t.Fatalf("o retry depois do rollback devolveu %d cobranca(s), quer 2: %s", len(cobrancas), corpoRetry)
	}
	chamadas := esperarChamadasDaCobranca(t, a.transporte.canal, 2)
	exigirNenhumaChamadaExtraDaCobranca(t, a.transporte.canal)
	exigirChamadasCommitadas(t, chamadas, idsDasCobrancasPublicadas(cobrancas))
}
