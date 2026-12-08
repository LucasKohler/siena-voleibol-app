package httpapi_test

// Testes do contrato HTTP de Web Push (spec web-push e D3): configuração,
// inscrição por instalação, origem, conta, sessão pendente, dois dispositivos,
// ativação repetida, troca de titular, logout local, indisponibilidade e
// limpeza. O contrato mínimo esperado de 4.2:
//
//   - GET /api/push/config responde 200 {"available":bool,"public_key"?} para
//     atleta pendente ou ativo; sem sessão 401 e para coach, admin ou atleta
//     recusado 403. Com o trio VAPID ausente, available é false e public_key
//     fica vazio. A chave pública é a única informação de configuração aceita;
//     chave privada e contato nunca saem.
//   - GET /api/push/subscription responde 200 {"subscribed":bool} para a
//     instalação do cabeçalho X-Push-Installation, sempre recortada pela conta
//     da sessão. Instalação de outra conta ou inexistente responde false.
//   - PUT /api/push/subscription recebe
//     {"endpoint","keys":{"p256dh","auth"},"approval"} e responde 200
//     {"subscribed":true}. A combinação endpoint+instalação é única e a
//     instalação tem um único titular ativo; repetir a ativação no mesmo
//     dispositivo não duplica a inscrição; outro titular na mesma instalação
//     desativa a inscrição anterior. approval grava o consentimento de
//     boas-vindas e não altera push_training_reminders.
//   - DELETE /api/push/subscription revoga só a inscrição da instalação da
//     sessão, responde 204 e é idempotente; as demais instalações do titular
//     ficam ativas.
//   - mutações exigem Origin do app e o cabeçalho de instalação UUID; sem
//     sessão 401, origem inválida 403, corpo/header inválido 400 ou 422.
//   - com VAPID ausente, as mutações respondem 503 "push_unavailable" e não
//     gravam nada; a leitura de status continua 200.
//   - o PUT grava em session_binding um vínculo opaco da sessão que inscreveu;
//     o logout revoga só as inscrições com esse vínculo e preserva as outras
//     sessões e dispositivos da mesma conta. A ativação idêntica preserva a
//     linha e a revision; depois de logout ou troca de titular, a reinscrição
//     cria nova geração (linha nova ou revision maior), que invalida a entrega
//     preparada com a geração anterior.
//   - nenhuma resposta de leitura repete endpoint, p256dh, auth, chave
//     privada, contato, instalação ou vínculo de sessão.
//
// Para os testes HTTP compilarem com a base, o roteador real monta o serviço
// de push a partir das variáveis SIENA_PUSH_* no momento de
// httpapi.NovoRoteadorComSessao. Os testes usam t.Setenv antes de construir o
// roteador; não é necessário símbolo novo de httpapi. O vermelho esperado antes
// de 4.2 é 404 nas rotas e, depois delas, as asserções de inscrição e logout.

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const (
	caminhoPushConfig       = "/api/push/config"
	caminhoPushSubscription = "/api/push/subscription"
	cabecalhoPushInstalacao = "X-Push-Installation"

	envVAPIDPublicaHTTP = "SIENA_PUSH_VAPID_PUBLIC_KEY"
	envVAPIDPrivadaHTTP = "SIENA_PUSH_VAPID_PRIVATE_KEY"
	envVAPIDContatoHTTP = "SIENA_PUSH_VAPID_CONTACT"
	envProvedoresHTTP   = "SIENA_PUSH_PROVIDERS"

	contatoVAPIDHTTP = "mailto:siena-teste@siena.invalid"

	instalacaoA = "11111111-1111-4111-8111-111111111111"
	instalacaoB = "22222222-2222-4222-8222-222222222222"
	instalacaoC = "33333333-3333-4333-8333-333333333333"
)

type configuracaoPushHTTP struct {
	Disponivel bool   `json:"available"`
	Chave      string `json:"public_key"`
}

type statusPushHTTP struct {
	Inscrito bool `json:"subscribed"`
}

type pedidoPushHTTP struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256DH string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
	Approval *bool `json:"approval"`
}

type ambienteDePushHTTP struct {
	servidor     http.Handler
	pool         *pgxpool.Pool
	chavePublica string
}

func chavesVAPIDHTTP(t *testing.T) (publica, privada string) {
	t.Helper()

	chave, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gerar a chave VAPID sintética: %v", err)
	}
	publicaBytes, err := chave.PublicKey.Bytes()
	if err != nil {
		t.Fatalf("serializar a chave pública VAPID sintética: %v", err)
	}
	return base64.RawURLEncoding.EncodeToString(publicaBytes),
		base64.RawURLEncoding.EncodeToString(chave.D.FillBytes(make([]byte, 32)))
}

func chavesInscricaoHTTP(t *testing.T) (p256dh, auth string) {
	t.Helper()

	chave, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gerar a chave de inscrição sintética: %v", err)
	}
	segredo := make([]byte, 16)
	if _, err := rand.Read(segredo); err != nil {
		t.Fatalf("gerar o auth sintético: %v", err)
	}
	publica, err := chave.PublicKey.Bytes()
	if err != nil {
		t.Fatalf("serializar a chave pública de inscrição: %v", err)
	}
	return base64.RawURLEncoding.EncodeToString(publica),
		base64.RawURLEncoding.EncodeToString(segredo)
}

// definirAmbientePushHTTP prepara o ambiente lido pela construção do
// roteador. Com o canal desligado, as quatro variáveis ficam vazias.
func definirAmbientePushHTTP(t *testing.T, habilitado bool) (chavePublica string) {
	t.Helper()

	if !habilitado {
		for _, nome := range []string{envVAPIDPublicaHTTP, envVAPIDPrivadaHTTP, envVAPIDContatoHTTP, envProvedoresHTTP} {
			t.Setenv(nome, "")
		}
		return ""
	}

	publica, privada := chavesVAPIDHTTP(t)
	t.Setenv(envVAPIDPublicaHTTP, publica)
	t.Setenv(envVAPIDPrivadaHTTP, privada)
	t.Setenv(envVAPIDContatoHTTP, contatoVAPIDHTTP)
	t.Setenv(envProvedoresHTTP, "fcm.googleapis.com,updates.push.services.mozilla.com,web.push.apple.com,notify.windows.com,push.exemplo.invalid")
	return publica
}

func novoAmbienteDePushHTTP(t *testing.T, habilitado bool) *ambienteDePushHTTP {
	t.Helper()

	chavePublica := definirAmbientePushHTTP(t, habilitado)

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	mux.Handle("/", roteador)

	return &ambienteDePushHTTP{servidor: mux, pool: pool, chavePublica: chavePublica}
}

func roteadorPushSemBanco(t *testing.T) http.Handler {
	t.Helper()

	definirAmbientePushHTTP(t, false)
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	return httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)
}

func (a *ambienteDePushHTTP) abrirSessaoPush(t *testing.T, conta contaSintetica) *http.Cookie {
	t.Helper()

	form := url.Values{
		"usuario": {conta.ID},
		"versao":  {strconv.Itoa(conta.Versao)},
	}
	resp := enviar(t, a.servidor, caminhoDaPromocao, form, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusNoContent)

	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("a promoção da conta %q não emitiu o cookie %q", conta.ID, nomeDoCookie)
	}
	return cookie
}

func criarAtletaPushHTTP(t *testing.T, pool *pgxpool.Pool, email, status string) contaSintetica {
	t.Helper()

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}
	return criarContaDeLogin(t, pool, email, "", "athlete", status, hash)
}

func criarPerfilDePushHTTP(t *testing.T, pool *pgxpool.Pool, usuarioID string, lembretes bool) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id, push_training_reminders
)
VALUES ($1::uuid, 'Atleta Push', '1998-03-14'::date, 'Levantadora', 'masc_comp', $2)`,
		usuarioID, lembretes); err != nil {
		t.Fatalf("criar o perfil sintético de push: %v", err)
	}
}

func lembretesDeTreinoDoPerfil(t *testing.T, pool *pgxpool.Pool, usuarioID string) bool {
	t.Helper()

	var ativo bool
	if err := pool.QueryRow(t.Context(), `
SELECT push_training_reminders
FROM athlete_profiles
WHERE user_id = $1::uuid`, usuarioID).Scan(&ativo); err != nil {
		t.Fatalf("consultar a preferência de lembretes: %v", err)
	}
	return ativo
}

type linhaPushHTTP struct {
	ID             string
	UsuarioID      string
	Instalacao     string
	Endpoint       string
	Status         string
	Welcome        bool
	Revision       int
	SessionBinding sql.NullString
}

func linhasPushDaInstalacao(t *testing.T, pool *pgxpool.Pool, instalacao string) []linhaPushHTTP {
	t.Helper()

	rows, err := pool.Query(t.Context(), `
SELECT id::text, user_id::text, installation_id::text, endpoint, status, welcome_consent, revision, session_binding
FROM push_subscriptions
WHERE installation_id = $1::uuid
ORDER BY created_at, id`, instalacao)
	if err != nil {
		t.Fatalf("consultar as inscrições da instalação: %v", err)
	}
	defer rows.Close()

	var linhas []linhaPushHTTP
	for rows.Next() {
		var linha linhaPushHTTP
		if err := rows.Scan(&linha.ID, &linha.UsuarioID, &linha.Instalacao, &linha.Endpoint,
			&linha.Status, &linha.Welcome, &linha.Revision, &linha.SessionBinding); err != nil {
			t.Fatalf("ler a inscrição da instalação: %v", err)
		}
		linhas = append(linhas, linha)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("percorrer as inscrições da instalação: %v", err)
	}
	return linhas
}

func linhaPushPorID(t *testing.T, pool *pgxpool.Pool, id string) (linhaPushHTTP, bool) {
	t.Helper()

	var linha linhaPushHTTP
	err := pool.QueryRow(t.Context(), `
SELECT id::text, user_id::text, installation_id::text, endpoint, status, welcome_consent, revision, session_binding
FROM push_subscriptions
WHERE id = $1::uuid`, id).Scan(
		&linha.ID, &linha.UsuarioID, &linha.Instalacao, &linha.Endpoint,
		&linha.Status, &linha.Welcome, &linha.Revision, &linha.SessionBinding)
	if errors.Is(err, pgx.ErrNoRows) {
		return linhaPushHTTP{}, false
	}
	if err != nil {
		t.Fatalf("consultar a inscrição %s: %v", id, err)
	}
	return linha, true
}

func vinculoDaInscricao(t *testing.T, linha linhaPushHTTP) string {
	t.Helper()

	if !linha.SessionBinding.Valid || strings.TrimSpace(linha.SessionBinding.String) == "" {
		t.Fatalf("a inscrição %s está sem vínculo de sessão", linha.ID)
	}
	return linha.SessionBinding.String
}

type entregaPushHTTP struct {
	ID          string
	InscricaoID string
	Revision    int
}

// criarEntregaPushHTTP registra uma entrega sintética com a geração da
// inscrição, como a fila de 5.2 fará. A nova geração deve deixá-la obsoleta.
func criarEntregaPushHTTP(t *testing.T, pool *pgxpool.Pool, inscricaoID, chave string, revision int) entregaPushHTTP {
	t.Helper()

	entrega := entregaPushHTTP{InscricaoID: inscricaoID, Revision: revision}
	err := pool.QueryRow(t.Context(), `
INSERT INTO push_deliveries (source_event_key, subscription_id, subscription_revision)
VALUES ($1, $2::uuid, $3)
RETURNING id::text`, chave, inscricaoID, revision).Scan(&entrega.ID)
	if err != nil {
		t.Fatalf("criar a entrega sintética: %v", err)
	}
	return entrega
}

func revisionDaEntregaPush(t *testing.T, pool *pgxpool.Pool, id string) (int, bool) {
	t.Helper()

	var revision int
	err := pool.QueryRow(t.Context(), `
SELECT subscription_revision
FROM push_deliveries
WHERE id = $1::uuid`, id).Scan(&revision)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false
	}
	if err != nil {
		t.Fatalf("consultar a entrega sintética: %v", err)
	}
	return revision, true
}

// exigirGeracaoRenovada aceita as duas formas de reinscrever sem reutilizar a
// geração anterior: uma linha nova ou a mesma linha com revision maior.
func exigirGeracaoRenovada(t *testing.T, antes, depois linhaPushHTTP) {
	t.Helper()

	if depois.ID != antes.ID {
		return
	}
	if depois.Revision <= antes.Revision {
		t.Errorf("a reinscrição reutilizou a linha %s sem nova geração: revision %d -> %d",
			antes.ID, antes.Revision, depois.Revision)
	}
}

// exigirEntregaObsoleta confere o que o executor de 5.2 fará: a entrega
// preparada antes da nova geração não pode casar com a inscrição ativa.
func exigirEntregaObsoleta(t *testing.T, pool *pgxpool.Pool, entrega entregaPushHTTP, ativa linhaPushHTTP) {
	t.Helper()

	revision, existe := revisionDaEntregaPush(t, pool, entrega.ID)
	if !existe {
		// ON DELETE CASCADE removeu a fila junto com a inscrição revogada.
		return
	}
	if revision != entrega.Revision {
		t.Errorf("a entrega %s teve a geração reescrita: %d -> %d", entrega.ID, entrega.Revision, revision)
	}
	if ativa.ID == entrega.InscricaoID && ativa.Revision == revision {
		t.Errorf("a entrega preparada na geração %d da inscrição %s continua válida",
			revision, ativa.ID)
	}
}

func inscricaoAtivaDaInstalacao(t *testing.T, pool *pgxpool.Pool, instalacao string) *linhaPushHTTP {
	t.Helper()

	for _, linha := range linhasPushDaInstalacao(t, pool, instalacao) {
		if linha.Status == "active" {
			copia := linha
			return &copia
		}
	}
	return nil
}

func exigirInscricaoAtiva(t *testing.T, pool *pgxpool.Pool, instalacao, usuarioID, endpoint string) linhaPushHTTP {
	t.Helper()

	ativa := inscricaoAtivaDaInstalacao(t, pool, instalacao)
	if ativa == nil {
		t.Fatalf("a instalação %s não tem inscrição ativa", instalacao)
	}
	if ativa.UsuarioID != usuarioID {
		t.Errorf("titular ativo da instalação %s = %s; querer %s", instalacao, ativa.UsuarioID, usuarioID)
	}
	if ativa.Endpoint != endpoint {
		t.Errorf("endpoint ativo da instalação %s = %q; querer %q", instalacao, ativa.Endpoint, endpoint)
	}
	return *ativa
}

func exigirSemInscricaoAtiva(t *testing.T, pool *pgxpool.Pool, instalacao string) {
	t.Helper()

	if ativa := inscricaoAtivaDaInstalacao(t, pool, instalacao); ativa != nil {
		t.Errorf("a instalação %s continua com inscrição ativa de %s", instalacao, ativa.UsuarioID)
	}
}

func corpoDeInscricaoPush(t *testing.T, endpoint, p256dh, auth string, approval *bool) []byte {
	t.Helper()

	var pedido pedidoPushHTTP
	pedido.Endpoint = endpoint
	pedido.Keys.P256DH = p256dh
	pedido.Keys.Auth = auth
	pedido.Approval = approval

	corpo, err := json.Marshal(pedido)
	if err != nil {
		t.Fatalf("montar o corpo de inscrição: %v", err)
	}
	return corpo
}

func corpoPadraoDeInscricao(t *testing.T, endpoint string, approval bool) []byte {
	t.Helper()

	p256dh, auth := chavesInscricaoHTTP(t)
	aprovado := approval
	return corpoDeInscricaoPush(t, endpoint, p256dh, auth, &aprovado)
}

func requisicaoPush(t *testing.T, servidor http.Handler, metodo, caminho string, corpo []byte, origem string, cookie *http.Cookie, instalacao string) *http.Response {
	t.Helper()

	var leitor io.Reader
	if corpo != nil {
		leitor = bytes.NewReader(corpo)
	}
	req := httptest.NewRequest(metodo, caminho, leitor)
	if corpo != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	if instalacao != "" {
		req.Header.Set(cabecalhoPushInstalacao, instalacao)
	}
	return requisicao(t, servidor, req, cookie)
}

func exigirConfigPush(t *testing.T, resp *http.Response, disponivel bool, chave string) (configuracaoPushHTTP, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	config := decodificarCorpo[configuracaoPushHTTP](t, corpo)
	if config.Disponivel != disponivel {
		t.Errorf("available = %v; querer %v (corpo: %s)", config.Disponivel, disponivel, corpo)
	}
	if config.Chave != chave {
		t.Errorf("public_key = %q; querer %q", config.Chave, chave)
	}
	return config, corpo
}

func exigirStatusPush(t *testing.T, resp *http.Response, inscrito bool) (statusPushHTTP, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	status := decodificarCorpo[statusPushHTTP](t, corpo)
	if status.Inscrito != inscrito {
		t.Errorf("subscribed = %v; querer %v (corpo: %s)", status.Inscrito, inscrito, corpo)
	}
	return status, corpo
}

func exigirErroPush(t *testing.T, resp *http.Response, status int, codigo string, proibidos ...string) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if erro.Erro.Codigo != codigo {
		t.Fatalf("código do erro = %q; querer %q (corpo: %s)", erro.Erro.Codigo, codigo, corpo)
	}
	for _, proibido := range proibidos {
		if proibido != "" && bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("o erro expôs %q: %s", proibido, corpo)
		}
	}
}

func TestPushRotasSemSessao(t *testing.T) {
	servidor := roteadorPushSemBanco(t)

	exigirErroPush(t, buscar(t, servidor, caminhoPushConfig, nil), http.StatusUnauthorized, "unauthorized")

	corpo := corpoPadraoDeInscricao(t, "https://fcm.googleapis.com/fcm/send/sem-sessao", true)
	exigirErroPush(t,
		requisicaoPush(t, servidor, http.MethodPut, caminhoPushSubscription, corpo, origemDaWeb, nil, instalacaoA),
		http.StatusUnauthorized, "unauthorized")
	exigirErroPush(t,
		requisicaoPush(t, servidor, http.MethodDelete, caminhoPushSubscription, nil, origemDaWeb, nil, instalacaoA),
		http.StatusUnauthorized, "unauthorized")
	exigirErroPush(t,
		requisicaoPush(t, servidor, http.MethodGet, caminhoPushSubscription, nil, "", nil, instalacaoA),
		http.StatusUnauthorized, "unauthorized")
}

func TestPushMetodosDoRoteador(t *testing.T) {
	servidor := roteadorPushSemBanco(t)

	exigirStatus(t, requisicaoPush(t, servidor, http.MethodPost, caminhoPushConfig, nil, "", nil, ""), http.StatusMethodNotAllowed)
	exigirStatus(t, requisicaoPush(t, servidor, http.MethodPatch, caminhoPushSubscription, nil, "", nil, ""), http.StatusMethodNotAllowed)
	exigirStatus(t, requisicaoPush(t, servidor, http.MethodPost, caminhoPushSubscription, nil, "", nil, ""), http.StatusMethodNotAllowed)
}

func TestPushConfigIndisponivel(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, false)
	atleta := criarAtletaPushHTTP(t, a.pool, "push.http.indisponivel@siena.invalid", "active")
	cookie := a.abrirSessaoPush(t, atleta)

	_, corpoConfig := exigirConfigPush(t, buscar(t, a.servidor, caminhoPushConfig, cookie), false, "")
	for _, proibido := range []string{"private", "vapid", "mailto"} {
		if bytes.Contains(corpoConfig, []byte(proibido)) {
			t.Errorf("configuração indisponível expôs %q: %s", proibido, corpoConfig)
		}
	}

	exigirStatusPush(t, requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookie, instalacaoA), false)

	corpo := corpoPadraoDeInscricao(t, "https://fcm.googleapis.com/fcm/send/indisponivel", true)
	exigirErroPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription, corpo, origemDaWeb, cookie, instalacaoA),
		http.StatusServiceUnavailable, "push_unavailable")
	exigirErroPush(t,
		requisicaoPush(t, a.servidor, http.MethodDelete, caminhoPushSubscription, nil, origemDaWeb, cookie, instalacaoA),
		http.StatusServiceUnavailable, "push_unavailable")
	if linhas := linhasPushDaInstalacao(t, a.pool, instalacaoA); len(linhas) != 0 {
		t.Errorf("canal indisponível gravou %d inscrições; querer 0", len(linhas))
	}
}

func TestPushConfigDisponivelEElegibilidade(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)

	ativo := criarAtletaPushHTTP(t, a.pool, "push.http.ativo@siena.invalid", "active")
	pendente := criarAtletaPushHTTP(t, a.pool, "push.http.pendente@siena.invalid", "pending_approval")
	recusado := criarAtletaPushHTTP(t, a.pool, "push.http.recusado@siena.invalid", "rejected")

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}
	coach := criarContaDeLogin(t, a.pool, "push.http.coach@siena.invalid", "", "coach", "active", hash)
	admin := criarContaDeLogin(t, a.pool, "push.http.admin@siena.invalid", "", "admin", "active", hash)

	_, corpoAtivo := exigirConfigPush(t, buscar(t, a.servidor, caminhoPushConfig, a.abrirSessaoPush(t, ativo)), true, a.chavePublica)
	exigirConfigPush(t, buscar(t, a.servidor, caminhoPushConfig, a.abrirSessaoPush(t, pendente)), true, a.chavePublica)

	for _, proibido := range []string{"private", "mailto", contatoVAPIDHTTP, "session_binding"} {
		if bytes.Contains(corpoAtivo, []byte(proibido)) {
			t.Errorf("configuração disponível expôs %q: %s", proibido, corpoAtivo)
		}
	}

	cookieRecusado := a.abrirSessaoPush(t, recusado)
	cookieCoach := a.abrirSessaoPush(t, coach)
	cookieAdmin := a.abrirSessaoPush(t, admin)
	casos := []struct {
		nome   string
		cookie *http.Cookie
	}{
		{"atleta recusado", cookieRecusado},
		{"coach", cookieCoach},
		{"admin", cookieAdmin},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroPush(t, buscar(t, a.servidor, caminhoPushConfig, caso.cookie),
				http.StatusForbidden, "forbidden")

			corpo := corpoPadraoDeInscricao(t,
				"https://fcm.googleapis.com/fcm/send/sem-papel-"+strings.ReplaceAll(caso.nome, " ", "-"), true)
			exigirErroPush(t,
				requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
					corpo, origemDaWeb, caso.cookie, instalacaoC),
				http.StatusForbidden, "forbidden")
			if linhas := linhasPushDaInstalacao(t, a.pool, instalacaoC); len(linhas) != 0 {
				t.Errorf("o papel %s gravou inscrição mesmo sem acesso", caso.nome)
			}
		})
	}
}

func TestPushSessaoPendentePodeInscrever(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	pendente := criarAtletaPushHTTP(t, a.pool, "push.http.pendente.inscricao@siena.invalid", "pending_approval")
	cookie := a.abrirSessaoPush(t, pendente)

	endpoint := "https://fcm.googleapis.com/fcm/send/pendente"
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpoint, true), origemDaWeb, cookie, instalacaoC),
		true)
	ativa := exigirInscricaoAtiva(t, a.pool, instalacaoC, pendente.ID, endpoint)
	vinculoDaInscricao(t, ativa)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookie, instalacaoC), true)
}

func TestPushDoisDispositivosEAtivacaoRepetida(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atleta := criarAtletaPushHTTP(t, a.pool, "push.http.dois.dispositivos@siena.invalid", "active")
	// Duas sessões, como dois navegadores do mesmo atleta.
	cookieA := a.abrirSessaoPush(t, atleta)
	cookieB := a.abrirSessaoPush(t, atleta)

	endpointA := "https://fcm.googleapis.com/fcm/send/dispositivo-a"
	endpointB := "https://fcm.googleapis.com/fcm/send/dispositivo-b"
	corpoA := corpoPadraoDeInscricao(t, endpointA, true)
	corpoB := corpoPadraoDeInscricao(t, endpointB, false)

	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoA, origemDaWeb, cookieA, instalacaoA),
		true)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoB, origemDaWeb, cookieB, instalacaoB),
		true)

	ativaA := exigirInscricaoAtiva(t, a.pool, instalacaoA, atleta.ID, endpointA)
	if !ativaA.Welcome {
		t.Error("approval=true não gravou o consentimento de boas-vindas")
	}
	if ativaA.Revision <= 0 {
		t.Errorf("revision = %d; querer positiva", ativaA.Revision)
	}
	vinculoA := vinculoDaInscricao(t, ativaA)

	ativaB := exigirInscricaoAtiva(t, a.pool, instalacaoB, atleta.ID, endpointB)
	if ativaB.Welcome {
		t.Error("approval=false gravou consentimento de boas-vindas")
	}
	vinculoB := vinculoDaInscricao(t, ativaB)
	if vinculoA == vinculoB {
		t.Error("duas sessões da mesma conta receberam o mesmo vínculo de sessão")
	}

	// A ativação idêntica, com o mesmo corpo e a mesma sessão, preserva a
	// linha e a geração; não invalida uma entrega já preparada.
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoA, origemDaWeb, cookieA, instalacaoA),
		true)

	ativaADepois := exigirInscricaoAtiva(t, a.pool, instalacaoA, atleta.ID, endpointA)
	if ativaADepois.ID != ativaA.ID {
		t.Errorf("ativação idêntica trocou a linha: %s -> %s", ativaA.ID, ativaADepois.ID)
	}
	if ativaADepois.Revision != ativaA.Revision {
		t.Errorf("ativação idêntica criou nova geração: %d -> %d", ativaA.Revision, ativaADepois.Revision)
	}
	if vinculoDaInscricao(t, ativaADepois) != vinculoA {
		t.Error("ativação idêntica trocou o vínculo da sessão")
	}
	if ativas := len(linhasAtivasDaInstalacao(t, a.pool, instalacaoA)); ativas != 1 {
		t.Errorf("o primeiro dispositivo tem %d inscrições ativas; querer 1", ativas)
	}

	// O segundo dispositivo permanece intocado.
	ativaBDepois := exigirInscricaoAtiva(t, a.pool, instalacaoB, atleta.ID, endpointB)
	if ativaBDepois.ID != ativaB.ID || ativaBDepois.Revision != ativaB.Revision {
		t.Error("a ativação do primeiro dispositivo alterou a linha do segundo")
	}
	if vinculoDaInscricao(t, ativaBDepois) != vinculoB {
		t.Error("a ativação do primeiro dispositivo trocou o vínculo do segundo")
	}

	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookieA, instalacaoA), true)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookieB, instalacaoB), true)
}

func linhasAtivasDaInstalacao(t *testing.T, pool *pgxpool.Pool, instalacao string) []linhaPushHTTP {
	t.Helper()

	var ativas []linhaPushHTTP
	for _, linha := range linhasPushDaInstalacao(t, pool, instalacao) {
		if linha.Status == "active" {
			ativas = append(ativas, linha)
		}
	}
	return ativas
}

func TestPushTrocaDeTitular(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atletaA := criarAtletaPushHTTP(t, a.pool, "push.http.titular.a@siena.invalid", "active")
	atletaB := criarAtletaPushHTTP(t, a.pool, "push.http.titular.b@siena.invalid", "active")
	cookieA := a.abrirSessaoPush(t, atletaA)
	cookieB := a.abrirSessaoPush(t, atletaB)

	endpointA := "https://fcm.googleapis.com/fcm/send/titular-a"
	endpointAOutro := "https://fcm.googleapis.com/fcm/send/titular-a-outro"
	endpointB := "https://fcm.googleapis.com/fcm/send/titular-b"

	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointA, true), origemDaWeb, cookieA, instalacaoA),
		true)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointAOutro, true), origemDaWeb, cookieA, instalacaoB),
		true)

	ativaA := exigirInscricaoAtiva(t, a.pool, instalacaoA, atletaA.ID, endpointA)
	vinculoA := vinculoDaInscricao(t, ativaA)
	ativaAOutro := exigirInscricaoAtiva(t, a.pool, instalacaoB, atletaA.ID, endpointAOutro)
	vinculoAOutro := vinculoDaInscricao(t, ativaAOutro)
	entregaA := criarEntregaPushHTTP(t, a.pool, ativaA.ID, "push/http/titular/a/1", ativaA.Revision)

	// Outra conta usa a mesma instalação e confirma um novo opt-in. O destino
	// anterior é desvinculado antes da confirmação e a nova geração invalida a
	// entrega que já estava preparada.
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointB, true), origemDaWeb, cookieB, instalacaoA),
		true)

	ativaB := exigirInscricaoAtiva(t, a.pool, instalacaoA, atletaB.ID, endpointB)
	exigirGeracaoRenovada(t, ativaA, ativaB)
	exigirEntregaObsoleta(t, a.pool, entregaA, ativaB)
	if vinculoDaInscricao(t, ativaB) == vinculoA {
		t.Error("a troca de titular reutilizou o vínculo da sessão anterior")
	}

	// Se a implementação desativou a linha anterior e criou outra, a antiga
	// fica disabled; se reutilizou a linha, a nova geração já foi conferida.
	if ativaB.ID != ativaA.ID {
		if antiga, existe := linhaPushPorID(t, a.pool, ativaA.ID); existe && antiga.Status != "disabled" {
			t.Errorf("inscrição anterior %s = %q; querer disabled", antiga.ID, antiga.Status)
		}
	}

	ativaAOutroDepois := exigirInscricaoAtiva(t, a.pool, instalacaoB, atletaA.ID, endpointAOutro)
	if ativaAOutroDepois.ID != ativaAOutro.ID || ativaAOutroDepois.Revision != ativaAOutro.Revision {
		t.Error("a troca de titular alterou a inscrição do outro dispositivo do titular anterior")
	}
	if vinculoDaInscricao(t, ativaAOutroDepois) != vinculoAOutro {
		t.Error("a troca de titular trocou o vínculo do outro dispositivo")
	}

	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookieA, instalacaoA), false)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookieA, instalacaoB), true)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookieB, instalacaoA), true)

	// O vínculo atual da instalação é o da sessão que confirmou o novo opt-in:
	// encerrá-la revoga só essa instalação e preserva o outro dispositivo.
	respLogoutB := enviar(t, a.servidor, caminhoDoLogout, nil, origemDaWeb, cookieB)
	exigirStatus(t, respLogoutB, http.StatusNoContent)
	exigirSemInscricaoAtiva(t, a.pool, instalacaoA)
	exigirInscricaoAtiva(t, a.pool, instalacaoB, atletaA.ID, endpointAOutro)
}

func TestPushLogoutLocal(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atleta := criarAtletaPushHTTP(t, a.pool, "push.http.logout@siena.invalid", "active")
	cookie1 := a.abrirSessaoPush(t, atleta)
	cookie2 := a.abrirSessaoPush(t, atleta)

	endpointA := "https://fcm.googleapis.com/fcm/send/logout-a"
	endpointB := "https://fcm.googleapis.com/fcm/send/logout-b"
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointA, true), origemDaWeb, cookie1, instalacaoA),
		true)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointB, true), origemDaWeb, cookie2, instalacaoB),
		true)

	ativaA := exigirInscricaoAtiva(t, a.pool, instalacaoA, atleta.ID, endpointA)
	ativaB := exigirInscricaoAtiva(t, a.pool, instalacaoB, atleta.ID, endpointB)
	vinculoA := vinculoDaInscricao(t, ativaA)
	vinculoB := vinculoDaInscricao(t, ativaB)
	if vinculoA == vinculoB {
		t.Fatal("duas sessões da mesma conta receberam o mesmo vínculo de sessão")
	}
	// A fila de 5.2 prepara a entrega com a geração vigente; o logout da
	// sessão que inscreveu precisa invalidá-la.
	entregaA := criarEntregaPushHTTP(t, a.pool, ativaA.ID, "push/http/logout/a/1", ativaA.Revision)

	respLogout := enviar(t, a.servidor, caminhoDoLogout, nil, origemDaWeb, cookie1)
	exigirStatus(t, respLogout, http.StatusNoContent)
	exigirSemCache(t, respLogout)

	// Só o dispositivo da sessão encerrada é revogado.
	exigirSemInscricaoAtiva(t, a.pool, instalacaoA)
	ativaBDepois := exigirInscricaoAtiva(t, a.pool, instalacaoB, atleta.ID, endpointB)
	if ativaBDepois.ID != ativaB.ID || ativaBDepois.Revision != ativaB.Revision {
		t.Error("o logout da primeira sessão trocou a inscrição do outro dispositivo")
	}
	if vinculoDaInscricao(t, ativaBDepois) != vinculoB {
		t.Error("o logout da primeira sessão trocou o vínculo do outro dispositivo")
	}

	// A outra sessão da mesma conta continua válida e enxerga só o próprio
	// dispositivo.
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie2), http.StatusOK)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookie2, instalacaoA), false)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookie2, instalacaoB), true)

	// Reinscrever a mesma instalação com uma sessão nova cria uma geração
	// diferente: a entrega preparada antes do logout não pode alcançar o
	// titular atual.
	cookie3 := a.abrirSessaoPush(t, atleta)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointA, true), origemDaWeb, cookie3, instalacaoA),
		true)
	reativadaA := exigirInscricaoAtiva(t, a.pool, instalacaoA, atleta.ID, endpointA)
	exigirGeracaoRenovada(t, ativaA, reativadaA)
	exigirEntregaObsoleta(t, a.pool, entregaA, reativadaA)
	if vinculoDaInscricao(t, reativadaA) == vinculoA {
		t.Error("a reinscrição reutilizou o vínculo da sessão encerrada")
	}
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookie3, instalacaoA), true)

	// O segundo dispositivo segue intocado após a reinscrição.
	ativaBFinal := exigirInscricaoAtiva(t, a.pool, instalacaoB, atleta.ID, endpointB)
	if ativaBFinal.ID != ativaB.ID || ativaBFinal.Revision != ativaB.Revision ||
		vinculoDaInscricao(t, ativaBFinal) != vinculoB {
		t.Error("a reinscrição no primeiro dispositivo alterou o segundo")
	}

	// O vínculo da inscrição reinscrita é o da sessão nova: encerrá-la revoga
	// essa instalação e preserva o outro dispositivo.
	respLogout3 := enviar(t, a.servidor, caminhoDoLogout, nil, origemDaWeb, cookie3)
	exigirStatus(t, respLogout3, http.StatusNoContent)
	exigirSemInscricaoAtiva(t, a.pool, instalacaoA)
	exigirInscricaoAtiva(t, a.pool, instalacaoB, atleta.ID, endpointB)
}

func TestPushLimpezaDeInscricao(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atleta := criarAtletaPushHTTP(t, a.pool, "push.http.limpeza@siena.invalid", "active")
	criarPerfilDePushHTTP(t, a.pool, atleta.ID, true)
	cookie := a.abrirSessaoPush(t, atleta)

	endpointA := "https://fcm.googleapis.com/fcm/send/limpeza-a"
	endpointB := "https://fcm.googleapis.com/fcm/send/limpeza-b"
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointA, true), origemDaWeb, cookie, instalacaoA),
		true)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointB, false), origemDaWeb, cookie, instalacaoB),
		true)

	for tentativa := 0; tentativa < 2; tentativa++ {
		resp := requisicaoPush(t, a.servidor, http.MethodDelete, caminhoPushSubscription, nil, origemDaWeb, cookie, instalacaoA)
		exigirStatus(t, resp, http.StatusNoContent)
		exigirSemCache(t, resp)
	}

	exigirSemInscricaoAtiva(t, a.pool, instalacaoA)
	exigirInscricaoAtiva(t, a.pool, instalacaoB, atleta.ID, endpointB)
	if !lembretesDeTreinoDoPerfil(t, a.pool, atleta.ID) {
		t.Error("a limpeza da inscrição alterou push_training_reminders da conta")
	}
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookie, instalacaoA), false)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookie, instalacaoB), true)
}

func TestPushContaNaoGerenciaOutra(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atletaA := criarAtletaPushHTTP(t, a.pool, "push.http.conta.a@siena.invalid", "active")
	atletaB := criarAtletaPushHTTP(t, a.pool, "push.http.conta.b@siena.invalid", "active")
	cookieA := a.abrirSessaoPush(t, atletaA)
	cookieB := a.abrirSessaoPush(t, atletaB)

	endpointA := "https://fcm.googleapis.com/fcm/send/conta-a"
	endpointB := "https://fcm.googleapis.com/fcm/send/conta-b"
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointA, true), origemDaWeb, cookieA, instalacaoA),
		true)
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoPadraoDeInscricao(t, endpointB, true), origemDaWeb, cookieB, instalacaoB),
		true)

	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookieB, instalacaoA), false)

	respDelete := requisicaoPush(t, a.servidor, http.MethodDelete, caminhoPushSubscription, nil, origemDaWeb, cookieB, instalacaoA)
	exigirStatus(t, respDelete, http.StatusNoContent)
	exigirInscricaoAtiva(t, a.pool, instalacaoA, atletaA.ID, endpointA)
	exigirInscricaoAtiva(t, a.pool, instalacaoB, atletaB.ID, endpointB)
}

func TestPushOrigemDasMutacoes(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atleta := criarAtletaPushHTTP(t, a.pool, "push.http.origem@siena.invalid", "active")
	cookie := a.abrirSessaoPush(t, atleta)
	corpo := corpoPadraoDeInscricao(t, "https://fcm.googleapis.com/fcm/send/origem", true)

	casos := []struct {
		nome   string
		origem string
	}{
		{"sem Origin", ""},
		{"Origin divergente", "https://outro.exemplo.invalid"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroPush(t,
				requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription, corpo, caso.origem, cookie, instalacaoA),
				http.StatusForbidden, "forbidden")
			exigirErroPush(t,
				requisicaoPush(t, a.servidor, http.MethodDelete, caminhoPushSubscription, nil, caso.origem, cookie, instalacaoA),
				http.StatusForbidden, "forbidden")
		})
	}

	t.Run("duas origens", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPut, caminhoPushSubscription, bytes.NewReader(corpo))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Add("Origin", origemDaWeb)
		req.Header.Add("Origin", "https://outro.exemplo.invalid")
		req.Header.Set(cabecalhoPushInstalacao, instalacaoA)
		exigirErroPush(t, requisicao(t, a.servidor, req, cookie), http.StatusForbidden, "forbidden")
	})

	if linhas := linhasPushDaInstalacao(t, a.pool, instalacaoA); len(linhas) != 0 {
		t.Errorf("mutação recusada pela origem gravou %d inscrições", len(linhas))
	}

	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription, corpo, origemDaWeb, cookie, instalacaoA),
		true)
}

func TestPushValidacaoDaInscricao(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atleta := criarAtletaPushHTTP(t, a.pool, "push.http.validacao@siena.invalid", "active")
	cookie := a.abrirSessaoPush(t, atleta)

	p256dh, auth := chavesInscricaoHTTP(t)
	endpoint := "https://fcm.googleapis.com/fcm/send/validacao"
	aprovado := true

	casos := []struct {
		nome       string
		corpo      []byte
		instalacao string
		status     int
		codigo     string
		proibidos  []string
	}{
		{
			"corpo vazio", nil, instalacaoA,
			http.StatusBadRequest, "invalid_request", nil,
		},
		{
			"JSON malformado", []byte(`{"endpoint":`), instalacaoA,
			http.StatusBadRequest, "invalid_request", nil,
		},
		{
			"instalação ausente", corpoDeInscricaoPush(t, endpoint, p256dh, auth, &aprovado), "",
			http.StatusBadRequest, "invalid_request", nil,
		},
		{
			"instalação não UUID", corpoDeInscricaoPush(t, endpoint, p256dh, auth, &aprovado), "instalacao-1",
			http.StatusBadRequest, "invalid_request", nil,
		},
		{
			"endpoint ausente", corpoDeInscricaoPush(t, "", p256dh, auth, &aprovado), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", nil,
		},
		{
			"endpoint HTTP", corpoDeInscricaoPush(t, "http://fcm.googleapis.com/fcm/send/x", p256dh, auth, &aprovado), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", []string{"http://fcm.googleapis.com/fcm/send/x"},
		},
		{
			"endpoint local", corpoDeInscricaoPush(t, "https://127.0.0.1/fcm/send/x", p256dh, auth, &aprovado), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", []string{"127.0.0.1"},
		},
		{
			"endpoint de provedor não configurado", corpoDeInscricaoPush(t, "https://outro.exemplo.invalid/fcm/send/x", p256dh, auth, &aprovado), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", []string{"outro.exemplo.invalid"},
		},
		{
			"endpoint longo demais", corpoDeInscricaoPush(t, "https://fcm.googleapis.com/"+strings.Repeat("a", 2050), p256dh, auth, &aprovado), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", nil,
		},
		{
			"chaves ausentes", corpoDeInscricaoPush(t, endpoint, "", "", &aprovado), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", nil,
		},
		{
			"p256dh inválido", corpoDeInscricaoPush(t, endpoint, "não-é-base64url!", auth, &aprovado), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", []string{"não-é-base64url!"},
		},
		{
			"auth inválido", corpoDeInscricaoPush(t, endpoint, p256dh, "curto", &aprovado), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", []string{"curto"},
		},
		{
			"approval ausente", corpoDeInscricaoPush(t, endpoint, p256dh, auth, nil), instalacaoA,
			http.StatusUnprocessableEntity, "invalid_data", nil,
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
				caso.corpo, origemDaWeb, cookie, caso.instalacao)
			exigirErroPush(t, resp, caso.status, caso.codigo, caso.proibidos...)
			for _, instalacao := range []string{instalacaoA, instalacaoB, instalacaoC} {
				if linhas := linhasPushDaInstalacao(t, a.pool, instalacao); len(linhas) != 0 {
					t.Errorf("requisição inválida gravou inscrição na instalação %s", instalacao)
				}
			}
		})
	}

	// approval=false é um opt-in válido em A06: inscreve sem consentimento de
	// boas-vindas e não altera a preferência de lembretes da conta.
	negado := false
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoDeInscricaoPush(t, endpoint, p256dh, auth, &negado), origemDaWeb, cookie, instalacaoA),
		true)
	ativa := exigirInscricaoAtiva(t, a.pool, instalacaoA, atleta.ID, endpoint)
	if ativa.Welcome {
		t.Error("approval=false gravou consentimento de boas-vindas")
	}
}

func TestPushLeituraNaoExpoeMaterial(t *testing.T) {
	a := novoAmbienteDePushHTTP(t, true)
	atleta := criarAtletaPushHTTP(t, a.pool, "push.http.privacidade@siena.invalid", "active")
	cookie := a.abrirSessaoPush(t, atleta)

	endpoint := "https://fcm.googleapis.com/fcm/send/privacidade"
	p256dh, auth := chavesInscricaoHTTP(t)
	aprovado := true
	exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
			corpoDeInscricaoPush(t, endpoint, p256dh, auth, &aprovado), origemDaWeb, cookie, instalacaoA),
		true)

	_, corpoConfig := exigirConfigPush(t, buscar(t, a.servidor, caminhoPushConfig, cookie), true, a.chavePublica)
	_, corpoStatus := exigirStatusPush(t,
		requisicaoPush(t, a.servidor, http.MethodGet, caminhoPushSubscription, nil, "", cookie, instalacaoA), true)

	proibidos := []string{
		endpoint, p256dh, auth, instalacaoA, atleta.ID,
		"SIENA_PUSH_VAPID_PRIVATE_KEY", "private_key", "mailto:",
		"endpoint", "p256dh", "session_binding",
	}
	for _, corpo := range [][]byte{corpoConfig, corpoStatus} {
		for _, proibido := range proibidos {
			if bytes.Contains(corpo, []byte(proibido)) {
				t.Errorf("a leitura expôs %q: %s", proibido, corpo)
			}
		}
	}

	// O erro de destino inválido também não repete o endpoint recebido.
	corpoInvalido := corpoDeInscricaoPush(t, "https://outro.exemplo.invalid/segredo", p256dh, auth, &aprovado)
	resp := requisicaoPush(t, a.servidor, http.MethodPut, caminhoPushSubscription,
		corpoInvalido, origemDaWeb, cookie, instalacaoB)
	exigirErroPush(t, resp, http.StatusUnprocessableEntity, "invalid_data",
		"outro.exemplo.invalid", "segredo", p256dh, auth)
}
