package treinos

// Testes da agenda de lembretes, do disparo manual e da fila persistida
// (Change 4, tarefa 5.1; spec "Lembretes automáticos de 24h e 5h" e
// "Disparo manual em B03", D4).
//
// CONTRATO CONGELADO DO EXECUTOR, esperado de 5.2 no pacote treinos:
//
//	const (
//	    FaseLembrete24h    = "24h"
//	    FaseLembrete5h     = "5h"
//	    FaseLembreteManual = "manual"
//	)
//
//	var (
//	    ErrLembreteJaUsado  error // a vaga manual do treino já foi consumida
//	    ErrSemDestinatarios error // nenhum pendente com opt-in e inscrição ativa
//	)
//
//	// JanelaDoLembrete devolve [de, ate) da fase automática. A janela de 24h
//	// vai de início−24h até antes de início−5h; a de 5h vai de início−5h até
//	// antes de início−3h. A fase manual não tem janela automática (ok=false).
//	func JanelaDoLembrete(inicio time.Time, fase string) (de, ate time.Time, ok bool)
//
//	// TTLDoLembrete devolve o TTL de envio: o que ocorrer antes entre a
//	// expiração da fase e o prazo de resposta (início−3h). Só é válido com
//	// agora dentro da janela (de <= agora < ate) e TTL > 0; a fase manual usa
//	// o prazo de resposta.
//	func TTLDoLembrete(inicio, agora time.Time, fase string) (ttl time.Duration, ok bool)
//
//	type EnviadorDeLembretes interface {
//	    Enviar(ctx context.Context, inscricaoID string, mensagem push.Mensagem, ttl time.Duration) push.Resultado
//	}
//
//	type ResumoDoCiclo struct {
//	    Fases, Avisos, Entregas, Enviados, Falhas, Indeterminados int
//	}
//
//	func NovoExecutorDeLembretes(pool *pgxpool.Pool, enviador EnviadorDeLembretes) *ExecutorDeLembretes
//	func (e *ExecutorDeLembretes) ExecutarCiclo(ctx context.Context, agora time.Time) (ResumoDoCiclo, error)
//
//	func (s *Servico) AgendarLembreteManual(ctx context.Context, usuarioID string, versaoDaSessao int, treinoID, categoria string) (int, error)
//
// Semântica congelada do ciclo:
//
//   - Marca no máximo uma fase automática por treino e por passagem. Uma fase
//     já registrada em training_reminder_phases fica consumida para aquela
//     sessão, mesmo que B03 mova o horário e reabra a janela.
//   - Só avalia treinos com o prazo de resposta aberto (início−3h > agora); na
//     retomada depois do fechamento, janelas vencidas não geram avisos.
//   - Na mesma transação da fase, publica um aviso de A21 por atleta ativo da
//     categoria que continua pending (via notificacoes.Publicar, tipo
//     training_reminder_24h/5h, chave do evento "<treino>:<fase>",
//     resource_id = treino) e registra em push_deliveries um item por
//     inscrição ativa de atleta com push_training_reminders ligado. A chave
//     estável impede duplicar aviso e entrega quando duas réplicas processam a
//     mesma janela.
//   - O dreno reserva itens pending com bloqueio de linha (FOR UPDATE SKIP
//     LOCKED), grava a tentativa (status sending, attempts+1, last_attempt_at)
//     antes da rede e revalida antes de enviar: inscrição ativa e na revisão
//     capturada, conta ativa, ficha na categoria do treino, opt-in ligado,
//     atleta ainda pending e prazo aberto. Falha em qualquer checagem encerra o
//     item como failed sem chamar o provedor.
//   - Resultado sem erro vira sent; ErrInscricaoExpirada (404/410) e demais
//     erros conhecidos viram failed; um resultado Indeterminado vira uncertain
//     e nunca é reenviado automaticamente. Item em sending com
//     last_attempt_at mais antiga que 5 minutos em relação a agora é reserva
//     perdida por reinício e vira uncertain sem rede; item recente é de outra
//     réplica e fica intocado.
//   - O resumo agrega fases gravadas (Fases), avisos publicados (Avisos),
//     entregas criadas (Entregas), itens sent (Enviados), failed (Falhas) e
//     uncertain (Indeterminados, incluindo reservas perdidas recuperadas) para
//     log/métrica, sem segredos.
//
// Semântica congelada do disparo manual:
//
//   - Revalida admin ativo e versão de sessão na transação, exige o treino na
//     categoria recebida (404 caso contrário) e o prazo aberto
//     (ErrPrazoEncerrado).
//   - Um único disparo por treino: a fase manual é a vaga. Sem destinatários
//     (pendente, opt-in ligado, inscrição ativa) devolve ErrSemDestinatarios
//     sem consumir a vaga; repetir depois de consumida devolve
//     ErrLembreteJaUsado, inclusive em pedidos concorrentes.
//   - Agenda somente push (sem aviso novo em A21) para cada inscrição
//     elegível, com chave "<treino>:manual", e devolve a quantidade de
//     ATLETAS contemplados (não de aparelhos).
//
// O vermelho esperado antes de 5.2 é a falha de compilação dos símbolos acima;
// depois dela, as asserções de estado no PostgreSQL descartável.

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

// chamadaAoProvedor é a tentativa observada no transporte simulado, depois de
// passar pela revalidação real de push.Servico.
type chamadaAoProvedor struct {
	Destino  push.Destino
	Mensagem push.Mensagem
	TTL      time.Duration
}

// provedorDePushFalso simula o serviço de push por endpoint. A revalidação de
// inscrição, conta e revisão continua sendo a do push.Servico real.
type provedorDePushFalso struct {
	mu          sync.Mutex
	chamadas    []chamadaAoProvedor
	porEndpoint map[string]push.Resultado
}

func (p *provedorDePushFalso) Enviar(_ context.Context, destino push.Destino, mensagem push.Mensagem, ttl time.Duration) push.Resultado {
	p.mu.Lock()
	p.chamadas = append(p.chamadas, chamadaAoProvedor{Destino: destino, Mensagem: mensagem, TTL: ttl})
	resultado, existe := p.porEndpoint[destino.Endpoint]
	p.mu.Unlock()

	if existe {
		return resultado
	}
	return push.Resultado{Status: http.StatusCreated}
}

func (p *provedorDePushFalso) responderCom(endpoint string, resultado push.Resultado) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.porEndpoint == nil {
		p.porEndpoint = make(map[string]push.Resultado)
	}
	p.porEndpoint[endpoint] = resultado
}

func (p *provedorDePushFalso) registros() []chamadaAoProvedor {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]chamadaAoProvedor(nil), p.chamadas...)
}

// configuracaoDosLembretes gera um trio VAPID efêmero só para o teste. Nenhum
// valor sai em log ou asserção.
func configuracaoDosLembretes(t *testing.T) push.Configuracao {
	t.Helper()

	chave, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("gerar a chave VAPID do teste: %v", err)
	}
	return push.Configuracao{
		ChavePublica: base64.RawURLEncoding.EncodeToString(chave.PublicKey().Bytes()),
		ChavePrivada: base64.RawURLEncoding.EncodeToString(chave.Bytes()),
		Contato:      "mailto:lembretes@siena.invalid",
		Provedores:   []string{"fcm.googleapis.com"},
	}
}

// ambienteDeLembretes reúne o banco descartável, o push.Servico real sobre o
// transporte simulado e o executor. url permite abrir uma segunda réplica.
type ambienteDeLembretes struct {
	url      string
	pool     *pgxpool.Pool
	provedor *provedorDePushFalso
	servico  *push.Servico
	executor *ExecutorDeLembretes
}

func novoAmbienteDeLembretes(t *testing.T) *ambienteDeLembretes {
	t.Helper()

	url := dbtest.New(t)
	pool, err := db.Abrir(t.Context(), url)
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	provedor := &provedorDePushFalso{}
	servico, err := push.NovoServico(pool, configuracaoDosLembretes(t), provedor)
	if err != nil {
		t.Fatalf("montar o serviço de push do teste: %v", err)
	}

	return &ambienteDeLembretes{
		url:      url,
		pool:     pool,
		provedor: provedor,
		servico:  servico,
		executor: NovoExecutorDeLembretes(pool, servico),
	}
}

// abrirPoolDoLembrete abre uma conexão independente para simular outra réplica
// da API sobre o mesmo banco.
func abrirPoolDoLembrete(t *testing.T, url string) *pgxpool.Pool {
	t.Helper()

	pool, err := db.Abrir(t.Context(), url)
	if err != nil {
		t.Fatalf("abrir a segunda réplica: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func (a *ambienteDeLembretes) criarUsuario(t *testing.T, email, papel, status string) string {
	t.Helper()

	var id string
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', $2, $3)
RETURNING id::text`, email, papel, status).Scan(&id)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", email, err)
	}
	return id
}

func (a *ambienteDeLembretes) criarAtleta(t *testing.T, email, categoria string, lembretes bool) string {
	t.Helper()

	conta := a.criarUsuario(t, email, "athlete", "active")
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id, push_training_reminders
)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3, $4)`,
		conta, email, categoria, lembretes); err != nil {
		t.Fatalf("criar a ficha sintética de %q: %v", email, err)
	}
	return conta
}

func (a *ambienteDeLembretes) criarInscricao(t *testing.T, usuarioID string) (id string, revisao int, endpoint string) {
	t.Helper()

	err := a.pool.QueryRow(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES (
  $1::uuid,
  gen_random_uuid(),
  'https://fcm.googleapis.com/fcm/send/' || gen_random_uuid(),
  'p256dh-sintetico',
  'auth-sintetico'
)
RETURNING id::text, revision, endpoint`, usuarioID).Scan(&id, &revisao, &endpoint)
	if err != nil {
		t.Fatalf("criar a inscrição sintética: %v", err)
	}
	return id, revisao, endpoint
}

func (a *ambienteDeLembretes) criarTreino(t *testing.T, categoria string, inicio time.Time) string {
	t.Helper()

	var id string
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ($1, 'Treino de lembrete', $2, 'Ginásio Siena')
RETURNING id::text`, categoria, inicio).Scan(&id)
	if err != nil {
		t.Fatalf("criar o treino sintético: %v", err)
	}
	return id
}

func (a *ambienteDeLembretes) responder(t *testing.T, treinoID, atletaID, estado string) {
	t.Helper()

	var motivo any
	if estado == "absent" {
		motivo = "work"
	}
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status, reason)
VALUES ($1::uuid, $2::uuid, $3, $4)`, treinoID, atletaID, estado, motivo); err != nil {
		t.Fatalf("gravar a resposta sintética %q: %v", estado, err)
	}
}

func (a *ambienteDeLembretes) alterarInicio(t *testing.T, treinoID string, inicio time.Time) {
	t.Helper()

	if _, err := a.pool.Exec(t.Context(), `
UPDATE training_sessions SET starts_at = $2, updated_at = now() WHERE id = $1::uuid`,
		treinoID, inicio); err != nil {
		t.Fatalf("mover o início do treino sintético: %v", err)
	}
}

func (a *ambienteDeLembretes) definirPreferencia(t *testing.T, atletaID string, ligada bool) {
	t.Helper()

	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles SET push_training_reminders = $2 WHERE user_id = $1::uuid`,
		atletaID, ligada); err != nil {
		t.Fatalf("alterar a preferência de lembretes: %v", err)
	}
}

// consumirFase grava a fase já decidida por um ciclo anterior, como uma
// retomada encontra no banco.
func (a *ambienteDeLembretes) consumirFase(t *testing.T, treinoID, fase string) {
	t.Helper()

	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO training_reminder_phases (training_id, phase)
VALUES ($1::uuid, $2)
ON CONFLICT DO NOTHING`, treinoID, fase); err != nil {
		t.Fatalf("consumir a fase %q do treino: %v", fase, err)
	}
}

// entregaSintetica descreve um item persistido que a retomada deve encontrar.
type entregaSintetica struct {
	TreinoID        string
	InscricaoID     string
	Fase            string
	Evento          string
	Revisao         int
	Status          string
	Tentativas      int
	UltimaTentativa *time.Time
}

func (a *ambienteDeLembretes) enfileirar(t *testing.T, f entregaSintetica) string {
	t.Helper()

	if f.Fase == "" {
		f.Fase = FaseLembrete24h
	}
	if f.Evento == "" {
		f.Evento = f.TreinoID + ":" + f.Fase
	}
	if f.Status == "" {
		f.Status = "pending"
	}

	var id string
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO push_deliveries (
  source_event_key, subscription_id, training_id, phase, status, attempts,
  subscription_revision, last_attempt_at
)
VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8)
RETURNING id::text`,
		f.Evento, f.InscricaoID, f.TreinoID, f.Fase, f.Status, f.Tentativas, f.Revisao, f.UltimaTentativa).Scan(&id)
	if err != nil {
		t.Fatalf("enfileirar a entrega sintética: %v", err)
	}
	return id
}

type entregaPersistida struct {
	Status     string
	Tentativas int
	EnviadaEm  sql.NullTime
	Fase       sql.NullString
	Evento     string
	Revisao    int
}

func (a *ambienteDeLembretes) entregasDoTreino(t *testing.T, treinoID string) []entregaPersistida {
	t.Helper()

	linhas, err := a.pool.Query(t.Context(), `
SELECT status, attempts, sent_at, phase, source_event_key, subscription_revision
FROM push_deliveries
WHERE training_id = $1::uuid
ORDER BY created_at, id`, treinoID)
	if err != nil {
		t.Fatalf("consultar a fila do treino: %v", err)
	}
	defer linhas.Close()

	entregas := make([]entregaPersistida, 0)
	for linhas.Next() {
		var entrega entregaPersistida
		if err := linhas.Scan(
			&entrega.Status,
			&entrega.Tentativas,
			&entrega.EnviadaEm,
			&entrega.Fase,
			&entrega.Evento,
			&entrega.Revisao,
		); err != nil {
			t.Fatalf("ler a entrega persistida: %v", err)
		}
		entregas = append(entregas, entrega)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler a fila do treino: %v", err)
	}
	return entregas
}

func (a *ambienteDeLembretes) contar(t *testing.T, consulta string, argumentos ...any) int {
	t.Helper()

	var total int
	if err := a.pool.QueryRow(t.Context(), consulta, argumentos...).Scan(&total); err != nil {
		t.Fatalf("contar com %q: %v", consulta, err)
	}
	return total
}

func (a *ambienteDeLembretes) fasesDoTreino(t *testing.T, treinoID string) []string {
	t.Helper()

	linhas, err := a.pool.Query(t.Context(), `
SELECT phase FROM training_reminder_phases WHERE training_id = $1::uuid ORDER BY phase`, treinoID)
	if err != nil {
		t.Fatalf("consultar as fases do treino: %v", err)
	}
	defer linhas.Close()

	fases := make([]string, 0)
	for linhas.Next() {
		var fase string
		if err := linhas.Scan(&fase); err != nil {
			t.Fatalf("ler a fase do treino: %v", err)
		}
		fases = append(fases, fase)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler as fases do treino: %v", err)
	}
	return fases
}

func (a *ambienteDeLembretes) statusDaInscricao(t *testing.T, inscricaoID string) (status string, revisao int) {
	t.Helper()

	if err := a.pool.QueryRow(t.Context(), `
SELECT status, revision FROM push_subscriptions WHERE id = $1::uuid`, inscricaoID).Scan(&status, &revisao); err != nil {
		t.Fatalf("consultar a inscrição sintética: %v", err)
	}
	return status, revisao
}

// exigirAgendada confere os campos comuns de um item agendado.
func exigirAgendada(t *testing.T, entrega entregaPersistida, fase, evento string) {
	t.Helper()

	if entrega.Status != "pending" {
		t.Errorf("status da entrega = %q, quer pending", entrega.Status)
	}
	if entrega.Tentativas != 0 {
		t.Errorf("tentativas da entrega = %d, quer 0 antes da rede", entrega.Tentativas)
	}
	if !entrega.Fase.Valid || entrega.Fase.String != fase {
		t.Errorf("fase da entrega = %v, quer %q", entrega.Fase, fase)
	}
	if entrega.Evento != evento {
		t.Errorf("chave do evento = %q, quer %q", entrega.Evento, evento)
	}
}

// -----------------------------------------------------------------------------
// Janelas e TTL

func TestJanelaDoLembreteCobre24h5hEPrazo(t *testing.T) {
	inicio := time.Date(2026, time.December, 10, 19, 30, 0, 0, time.UTC)

	casos := []struct {
		nome    string
		de, ate time.Time
	}{
		{"24h", inicio.Add(-24 * time.Hour), inicio.Add(-5 * time.Hour)},
		{"5h", inicio.Add(-5 * time.Hour), inicio.Add(-3 * time.Hour)},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			de, ate, ok := JanelaDoLembrete(inicio, caso.nome)
			if !ok {
				t.Fatalf("JanelaDoLembrete(%q) ok = false, quer true", caso.nome)
			}
			if !de.Equal(caso.de) || !ate.Equal(caso.ate) {
				t.Errorf("janela %q = [%s, %s), quer [%s, %s)",
					caso.nome,
					de.Format(time.RFC3339), ate.Format(time.RFC3339),
					caso.de.Format(time.RFC3339), caso.ate.Format(time.RFC3339))
			}
		})
	}

	// A decisão de 5h substitui a antecedência de 3h do design arquivado da
	// Change 3: a janela de 24h fecha cinco horas antes do início.
	de, ate, _ := JanelaDoLembrete(inicio, FaseLembrete24h)
	if !de.Equal(inicio.Add(-24 * time.Hour)) {
		t.Errorf("início da janela de 24h = %s, quer início − 24h", de.Format(time.RFC3339))
	}
	if !ate.Equal(inicio.Add(-5 * time.Hour)) {
		t.Errorf("fim da janela de 24h = %s, quer início − 5h", ate.Format(time.RFC3339))
	}

	if _, _, ok := JanelaDoLembrete(inicio, FaseLembreteManual); ok {
		t.Error("a fase manual tem janela automática; quer ok = false")
	}
	if _, _, ok := JanelaDoLembrete(inicio, "3h"); ok {
		t.Error("a fase 3h foi aceita; o contrato tem 24h, 5h e manual")
	}
}

func TestTTLDoLembreteLimitaPelaProximaExpiracao(t *testing.T) {
	inicio := time.Date(2026, time.December, 10, 19, 30, 0, 0, time.UTC)

	casos := []struct {
		nome      string
		agora     time.Time
		fase      string
		esperado  time.Duration
		esperaTTL bool
	}{
		{"24h abre com 19h", inicio.Add(-24 * time.Hour), FaseLembrete24h, 19 * time.Hour, true},
		{"24h no meio com 5h", inicio.Add(-10 * time.Hour), FaseLembrete24h, 5 * time.Hour, true},
		{"24h antes da janela", inicio.Add(-25 * time.Hour), FaseLembrete24h, 0, false},
		{"24h no fim da janela", inicio.Add(-5 * time.Hour), FaseLembrete24h, 0, false},
		{"5h abre com 2h", inicio.Add(-5 * time.Hour), FaseLembrete5h, 2 * time.Hour, true},
		{"5h no prazo", inicio.Add(-3 * time.Hour), FaseLembrete5h, 0, false},
		{"5h depois do prazo", inicio.Add(-2 * time.Hour), FaseLembrete5h, 0, false},
		{"manual antes do prazo", inicio.Add(-4 * time.Hour), FaseLembreteManual, 1 * time.Hour, true},
		{"manual no prazo", inicio.Add(-3 * time.Hour), FaseLembreteManual, 0, false},
		{"fase desconhecida", inicio.Add(-6 * time.Hour), "3h", 0, false},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			ttl, ok := TTLDoLembrete(inicio, caso.agora, caso.fase)
			if ok != caso.esperaTTL {
				t.Fatalf("TTLDoLembrete(%q) ok = %v, quer %v (ttl %s)", caso.fase, ok, caso.esperaTTL, ttl)
			}
			if ok && ttl != caso.esperado {
				t.Errorf("TTLDoLembrete(%q) = %s, quer %s", caso.fase, ttl, caso.esperado)
			}
		})
	}
}

// -----------------------------------------------------------------------------
// Ciclo automático

func TestCicloEntrega24hSoAosPendentesElegiveis(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	treino := a.criarTreino(t, "fem_base", agora.Add(10*time.Hour))

	// Pendente com um aparelho: um aviso de A21 e uma entrega.
	umAparelho := a.criarAtleta(t, "24h.um@siena.invalid", "fem_base", true)
	a.criarInscricao(t, umAparelho)

	// Pendente com dois aparelhos: um aviso e uma entrega por inscrição.
	doisAparelhos := a.criarAtleta(t, "24h.dois@siena.invalid", "fem_base", true)
	a.criarInscricao(t, doisAparelhos)
	a.criarInscricao(t, doisAparelhos)

	// Pendente sem opt-in: recebe o aviso interno, mas não o push.
	semOptIn := a.criarAtleta(t, "24h.sem.optin@siena.invalid", "fem_base", false)
	a.criarInscricao(t, semOptIn)

	// Pendente sem inscrição: só o aviso interno.
	semInscricao := a.criarAtleta(t, "24h.sem.inscricao@siena.invalid", "fem_base", true)

	// Respostas fora de pending: nem aviso nem push.
	confirmada := a.criarAtleta(t, "24h.confirmada@siena.invalid", "fem_base", true)
	a.criarInscricao(t, confirmada)
	a.responder(t, treino, confirmada, "going")

	ausente := a.criarAtleta(t, "24h.ausente@siena.invalid", "fem_base", true)
	a.criarInscricao(t, ausente)
	a.responder(t, treino, ausente, "absent")

	// pending explícito na tabela continua sendo pendente.
	pendingExplicito := a.criarAtleta(t, "24h.pending@siena.invalid", "fem_base", true)
	a.criarInscricao(t, pendingExplicito)
	a.responder(t, treino, pendingExplicito, "pending")

	// Outra categoria e conta inativa não entram no recorte.
	outraCategoria := a.criarAtleta(t, "24h.outra@siena.invalid", "masc_base", true)
	a.criarInscricao(t, outraCategoria)
	inativa := a.criarUsuario(t, "24h.inativa@siena.invalid", "athlete", "pending_approval")

	resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() erro inesperado: %v", err)
	}

	if fases := a.fasesDoTreino(t, treino); len(fases) != 1 || fases[0] != FaseLembrete24h {
		t.Fatalf("fases do treino = %v, quer [24h]", fases)
	}

	const avisosEsperados = 5 // um, dois, sem opt-in, sem inscrição e pending explícito
	if total := a.contar(t, `SELECT count(*) FROM notifications WHERE source_event_key = $1`, treino+":24h"); total != avisosEsperados {
		t.Errorf("avisos de A21 = %d, quer %d", total, avisosEsperados)
	}
	if total := a.contar(t, `SELECT count(*) FROM notifications WHERE recipient_user_id = $1::uuid`, semOptIn); total != 1 {
		t.Errorf("aviso para o pendente sem opt-in = %d, quer 1", total)
	}
	if total := a.contar(t, `SELECT count(*) FROM notifications WHERE recipient_user_id IN ($1::uuid, $2::uuid)`,
		confirmada, ausente); total != 0 {
		t.Errorf("avisos para quem já respondeu = %d, quer 0", total)
	}
	if total := a.contar(t, `SELECT count(*) FROM notifications WHERE recipient_user_id = $1::uuid`, inativa); total != 0 {
		t.Errorf("avisos para conta inativa = %d, quer 0", total)
	}
	if total := a.contar(t, `SELECT count(*) FROM notifications WHERE recipient_user_id = $1::uuid`, semInscricao); total != 1 {
		t.Errorf("aviso para o pendente sem inscrição = %d, quer 1", total)
	}

	entregas := a.entregasDoTreino(t, treino)
	if len(entregas) != 4 {
		t.Fatalf("entregas = %d, quer 4 (1 + 2 + 1 aparelhos elegíveis)", len(entregas))
	}
	for _, entrega := range entregas {
		if entrega.Status != "sent" {
			t.Errorf("status da entrega = %q, quer sent", entrega.Status)
		}
		if entrega.Tentativas != 1 {
			t.Errorf("tentativas da entrega = %d, quer 1", entrega.Tentativas)
		}
		if !entrega.EnviadaEm.Valid {
			t.Error("sent_at nulo numa entrega enviada")
		}
		if !entrega.Fase.Valid || entrega.Fase.String != FaseLembrete24h {
			t.Errorf("fase da entrega = %v, quer 24h", entrega.Fase)
		}
		if entrega.Evento != treino+":24h" {
			t.Errorf("chave do evento = %q, quer %q", entrega.Evento, treino+":24h")
		}
	}

	chamadas := a.provedor.registros()
	if len(chamadas) != 4 {
		t.Fatalf("chamadas ao provedor = %d, quer 4 (uma por inscrição)", len(chamadas))
	}
	for _, chamada := range chamadas {
		if chamada.Mensagem.Tipo != push.TipoLembrete24h {
			t.Errorf("tipo enviado = %q, quer %q", chamada.Mensagem.Tipo, push.TipoLembrete24h)
		}
		if chamada.Mensagem.TreinoID != treino {
			t.Errorf("training_id enviado = %q, quer %q", chamada.Mensagem.TreinoID, treino)
		}
		// início − 5h (fim da janela de 24h) − agora = 5h.
		if chamada.TTL != 5*time.Hour {
			t.Errorf("TTL enviado = %s, quer 5h", chamada.TTL)
		}
	}

	if resumo.Fases != 1 || resumo.Avisos != avisosEsperados || resumo.Entregas != 4 || resumo.Enviados != 4 ||
		resumo.Falhas != 0 || resumo.Indeterminados != 0 {
		t.Errorf("resumo do ciclo = %+v, quer {Fases:1 Avisos:%d Entregas:4 Enviados:4 Falhas:0 Indeterminados:0}",
			resumo, avisosEsperados)
	}

	// Repetir a mesma janela não cria aviso nem entrega novos e não chama o
	// provedor de novo.
	repetido, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() repetido erro inesperado: %v", err)
	}
	if repetido.Fases != 0 || repetido.Avisos != 0 || repetido.Entregas != 0 || repetido.Enviados != 0 {
		t.Errorf("resumo da repetição = %+v, quer tudo zero", repetido)
	}
	if total := len(a.provedor.registros()); total != 4 {
		t.Errorf("chamadas ao provedor depois da repetição = %d, quer 4", total)
	}
	if total := a.contar(t, `SELECT count(*) FROM notifications WHERE source_event_key = $1`, treino+":24h"); total != avisosEsperados {
		t.Errorf("avisos depois da repetição = %d, quer %d", total, avisosEsperados)
	}
}

func TestCicloEntrega5hDentroDaJanela(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	treino := a.criarTreino(t, "fem_base", agora.Add(4*time.Hour))

	atleta := a.criarAtleta(t, "5h.atleta@siena.invalid", "fem_base", true)
	a.criarInscricao(t, atleta)

	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() erro inesperado: %v", err)
	}

	if fases := a.fasesDoTreino(t, treino); len(fases) != 1 || fases[0] != FaseLembrete5h {
		t.Fatalf("fases do treino = %v, quer [5h]", fases)
	}
	if total := a.contar(t, `SELECT count(*) FROM notifications WHERE type = $1 AND source_event_key = $2`,
		"training_reminder_5h", treino+":5h"); total != 1 {
		t.Errorf("avisos de 5h = %d, quer 1", total)
	}

	entregas := a.entregasDoTreino(t, treino)
	if len(entregas) != 1 || entregas[0].Status != "sent" {
		t.Fatalf("entregas = %+v, quer uma enviada", entregas)
	}
	chamadas := a.provedor.registros()
	if len(chamadas) != 1 {
		t.Fatalf("chamadas ao provedor = %d, quer 1", len(chamadas))
	}
	if chamadas[0].Mensagem.Tipo != push.TipoLembrete5h {
		t.Errorf("tipo enviado = %q, quer %q", chamadas[0].Mensagem.Tipo, push.TipoLembrete5h)
	}
	// início − 3h (fim da janela de 5h) − agora = 1h.
	if chamadas[0].TTL != time.Hour {
		t.Errorf("TTL enviado = %s, quer 1h", chamadas[0].TTL)
	}
}

func TestCicloRespeitaOsLimitesDasJanelasEPrazo(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)

	atleta := a.criarAtleta(t, "limites.atleta@siena.invalid", "fem_base", true)
	a.criarInscricao(t, atleta)

	// Em início−24h a janela de 24h abre.
	abre24h := a.criarTreino(t, "fem_base", agora.Add(24*time.Hour))
	// Um segundo depois ainda não abriu.
	antes24h := a.criarTreino(t, "fem_base", agora.Add(24*time.Hour+time.Second))
	// Em início−5h a janela de 24h fecha e a de 5h abre.
	troca5h := a.criarTreino(t, "fem_base", agora.Add(5*time.Hour))
	// Em início−3h o prazo fecha: nenhum lembrete automático.
	prazoFechado := a.criarTreino(t, "fem_base", agora.Add(3*time.Hour))
	// Depois do prazo, a retomada também não gera aviso.
	dentroDoPrazo := a.criarTreino(t, "fem_base", agora.Add(2*time.Hour))

	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() erro inesperado: %v", err)
	}

	if fases := a.fasesDoTreino(t, abre24h); len(fases) != 1 || fases[0] != FaseLembrete24h {
		t.Errorf("fases no limite de 24h = %v, quer [24h]", fases)
	}
	if fases := a.fasesDoTreino(t, antes24h); len(fases) != 0 {
		t.Errorf("fases antes da janela de 24h = %v, quer nenhuma", fases)
	}
	if fases := a.fasesDoTreino(t, troca5h); len(fases) != 1 || fases[0] != FaseLembrete5h {
		t.Errorf("fases no limite de 5h = %v, quer [5h]", fases)
	}
	for _, treino := range []string{prazoFechado, dentroDoPrazo} {
		if fases := a.fasesDoTreino(t, treino); len(fases) != 0 {
			t.Errorf("fases depois do prazo = %v, quer nenhuma", fases)
		}
		if total := a.contar(t, `SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid`, treino); total != 0 {
			t.Errorf("entregas depois do prazo = %d, quer 0", total)
		}
	}
}

func TestCicloRecalculaJanelasQuandoOHorarioMuda(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	treino := a.criarTreino(t, "fem_base", agora.Add(20*time.Hour))

	atleta := a.criarAtleta(t, "troca.atleta@siena.invalid", "fem_base", true)
	a.criarInscricao(t, atleta)

	// A janela de 24h está aberta e produz a primeira fase.
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() inicial erro inesperado: %v", err)
	}
	if fases := a.fasesDoTreino(t, treino); len(fases) != 1 || fases[0] != FaseLembrete24h {
		t.Fatalf("fases iniciais = %v, quer [24h]", fases)
	}

	// Mover o início para +6h fecha a janela de 5h (abre em +1h) e não pode
	// reabrir a fase de 24h já consumida.
	a.alterarInicio(t, treino, agora.Add(6*time.Hour))
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() após mover para +6h erro inesperado: %v", err)
	}
	if fases := a.fasesDoTreino(t, treino); len(fases) != 1 {
		t.Fatalf("fases após mover para +6h = %v, quer só [24h]", fases)
	}

	// Mover para +4h reabre a janela de 5h com o início vigente.
	a.alterarInicio(t, treino, agora.Add(4*time.Hour))
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() após mover para +4h erro inesperado: %v", err)
	}
	if fases := a.fasesDoTreino(t, treino); len(fases) != 2 || fases[0] != "24h" || fases[1] != "5h" {
		t.Fatalf("fases após mover para +4h = %v, quer [24h 5h]", fases)
	}

	chamadas := a.provedor.registros()
	if len(chamadas) != 2 {
		t.Fatalf("chamadas ao provedor = %d, quer 2 (24h e 5h)", len(chamadas))
	}
	if chamadas[1].Mensagem.Tipo != push.TipoLembrete5h {
		t.Errorf("segunda mensagem = %q, quer %q", chamadas[1].Mensagem.Tipo, push.TipoLembrete5h)
	}
	// O TTL segue o início vigente: +4h − 3h − agora = 1h.
	if chamadas[1].TTL != time.Hour {
		t.Errorf("TTL após a troca de horário = %s, quer 1h", chamadas[1].TTL)
	}

	// Voltar o início para longe pode reabrir a janela de 24h, mas a fase já
	// consumida continua consumida.
	a.alterarInicio(t, treino, agora.Add(20*time.Hour))
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() após voltar para +20h erro inesperado: %v", err)
	}
	if fases := a.fasesDoTreino(t, treino); len(fases) != 2 {
		t.Errorf("fases após voltar o início = %v, quer as duas já consumidas", fases)
	}
	if total := len(a.provedor.registros()); total != 2 {
		t.Errorf("chamadas ao provedor após voltar o início = %d, quer 2", total)
	}
}

func TestDuasReplicasNaoDuplicamFaseAvisoNemEntrega(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	treino := a.criarTreino(t, "fem_base", agora.Add(10*time.Hour))

	for _, email := range []string{"replica.um@siena.invalid", "replica.dois@siena.invalid", "replica.tres@siena.invalid"} {
		atleta := a.criarAtleta(t, email, "fem_base", true)
		a.criarInscricao(t, atleta)
	}

	segundaReplica := abrirPoolDoLembrete(t, a.url)
	executores := []*ExecutorDeLembretes{
		a.executor,
		NovoExecutorDeLembretes(segundaReplica, a.servico),
	}

	inicio := make(chan struct{})
	ctx, cancelar := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancelar()
	erros := make(chan error, len(executores))
	var espera sync.WaitGroup
	for _, executor := range executores {
		espera.Add(1)
		go func(e *ExecutorDeLembretes) {
			defer espera.Done()
			<-inicio
			_, err := e.ExecutarCiclo(ctx, agora)
			erros <- err
		}(executor)
	}
	close(inicio)
	espera.Wait()
	close(erros)
	for err := range erros {
		if err != nil {
			t.Fatalf("ExecutarCiclo() concorrente erro inesperado: %v", err)
		}
	}

	if fases := a.fasesDoTreino(t, treino); len(fases) != 1 || fases[0] != FaseLembrete24h {
		t.Fatalf("fases com duas réplicas = %v, quer [24h]", fases)
	}
	if total := a.contar(t, `SELECT count(*) FROM notifications WHERE source_event_key = $1`, treino+":24h"); total != 3 {
		t.Errorf("avisos com duas réplicas = %d, quer 3", total)
	}

	entregas := a.entregasDoTreino(t, treino)
	if len(entregas) != 3 {
		t.Fatalf("entregas com duas réplicas = %d, quer 3", len(entregas))
	}
	for _, entrega := range entregas {
		if entrega.Status != "sent" {
			t.Errorf("status da entrega concorrente = %q, quer sent", entrega.Status)
		}
		if entrega.Tentativas != 1 {
			t.Errorf("tentativas da entrega concorrente = %d, quer 1", entrega.Tentativas)
		}
	}

	if chamadas := a.provedor.registros(); len(chamadas) != 3 {
		t.Errorf("chamadas ao provedor com duas réplicas = %d, quer 3 (uma por inscrição)", len(chamadas))
	}
}

func TestRetomadaProcessaFilaPersistidaDentroDaJanela(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	treino := a.criarTreino(t, "fem_base", agora.Add(10*time.Hour))
	atleta := a.criarAtleta(t, "retomada.atleta@siena.invalid", "fem_base", true)
	inscricao, revisao, endpoint := a.criarInscricao(t, atleta)

	// A decisão transacional foi gravada antes da parada; o reinício só drena.
	a.consumirFase(t, treino, FaseLembrete24h)
	a.enfileirar(t, entregaSintetica{
		TreinoID:    treino,
		InscricaoID: inscricao,
		Fase:        FaseLembrete24h,
		Revisao:     revisao,
	})

	reiniciado := NovoExecutorDeLembretes(a.pool, a.servico)
	resumo, err := reiniciado.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() na retomada erro inesperado: %v", err)
	}
	if resumo.Fases != 0 {
		t.Errorf("fases na retomada = %d, quer 0 (já gravada)", resumo.Fases)
	}
	if resumo.Enviados != 1 {
		t.Errorf("enviados na retomada = %d, quer 1", resumo.Enviados)
	}
	if resumo.Falhas != 0 || resumo.Indeterminados != 0 {
		t.Errorf("desfechos na retomada = %+v, quer nenhuma falha nem incerteza", resumo)
	}

	entregas := a.entregasDoTreino(t, treino)
	if len(entregas) != 1 || entregas[0].Status != "sent" || !entregas[0].EnviadaEm.Valid {
		t.Fatalf("entrega retomada = %+v, quer sent com sent_at", entregas)
	}
	chamadas := a.provedor.registros()
	if len(chamadas) != 1 {
		t.Fatalf("chamadas na retomada = %d, quer 1", len(chamadas))
	}
	if chamadas[0].Destino.Endpoint != endpoint {
		t.Errorf("destino enviado = %q, quer %q", chamadas[0].Destino.Endpoint, endpoint)
	}
	if chamadas[0].Mensagem.Tipo != push.TipoLembrete24h || chamadas[0].Mensagem.TreinoID != treino {
		t.Errorf("mensagem retomada = %+v, quer lembrete de 24h do treino", chamadas[0].Mensagem)
	}
}

func TestRetomadaNaoAcumulaJanelaExpirada(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)

	// A API ficou parada e voltou depois do prazo: a fase de 5h já gravada não
	// pode ir para a rede.
	treinoComFila := a.criarTreino(t, "fem_base", agora.Add(2*time.Hour))
	atleta := a.criarAtleta(t, "expirada.atleta@siena.invalid", "fem_base", true)
	inscricao, revisao, _ := a.criarInscricao(t, atleta)
	a.consumirFase(t, treinoComFila, FaseLembrete5h)
	a.enfileirar(t, entregaSintetica{
		TreinoID:    treinoComFila,
		InscricaoID: inscricao,
		Fase:        FaseLembrete5h,
		Revisao:     revisao,
	})

	// A janela de 5h venceu enquanto o processo estava parado: não se cria uma
	// fase atrasada para o treino que nunca foi processado.
	treinoSemFase := a.criarTreino(t, "fem_base", agora.Add(2*time.Hour))

	resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() na retomada expirada erro inesperado: %v", err)
	}
	if resumo.Enviados != 0 || resumo.Falhas != 1 || resumo.Indeterminados != 0 {
		t.Errorf("resumo da retomada expirada = %+v, quer {Enviados:0 Falhas:1 Indeterminados:0}", resumo)
	}

	entregas := a.entregasDoTreino(t, treinoComFila)
	if len(entregas) != 1 {
		t.Fatalf("entregas da janela expirada = %d, quer 1", len(entregas))
	}
	if entregas[0].Status != "failed" {
		t.Errorf("status da entrega expirada = %q, quer failed", entregas[0].Status)
	}
	if total := len(a.provedor.registros()); total != 0 {
		t.Errorf("chamadas ao provedor com a janela expirada = %d, quer 0", total)
	}
	if fases := a.fasesDoTreino(t, treinoSemFase); len(fases) != 0 {
		t.Errorf("fases criadas na retomada expirada = %v, quer nenhuma", fases)
	}
	if total := a.contar(t, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos criados na retomada expirada = %d, quer 0", total)
	}
}

func TestReservaPerdidaViraIndeterminadaSemReenviar(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	treino := a.criarTreino(t, "fem_base", agora.Add(10*time.Hour))

	perdida := a.criarAtleta(t, "reserva.perdida@siena.invalid", "fem_base", true)
	inscricaoPerdida, revisaoPerdida, _ := a.criarInscricao(t, perdida)
	emVoo := a.criarAtleta(t, "reserva.em.voo@siena.invalid", "fem_base", true)
	inscricaoEmVoo, revisaoEmVoo, _ := a.criarInscricao(t, emVoo)

	a.consumirFase(t, treino, FaseLembrete24h)
	antiga := agora.Add(-10 * time.Minute)
	a.enfileirar(t, entregaSintetica{
		TreinoID: treino, InscricaoID: inscricaoPerdida, Fase: FaseLembrete24h,
		Revisao: revisaoPerdida, Status: "sending", Tentativas: 1, UltimaTentativa: &antiga,
	})
	recente := agora.Add(-30 * time.Second)
	a.enfileirar(t, entregaSintetica{
		TreinoID: treino, InscricaoID: inscricaoEmVoo, Fase: FaseLembrete24h,
		Revisao: revisaoEmVoo, Status: "sending", Tentativas: 1, UltimaTentativa: &recente,
	})

	resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() com reserva perdida erro inesperado: %v", err)
	}
	if resumo.Enviados != 0 || resumo.Falhas != 0 || resumo.Indeterminados != 1 {
		t.Errorf("resumo com reserva perdida = %+v, quer {Enviados:0 Falhas:0 Indeterminados:1}", resumo)
	}

	entregas := a.entregasDoTreino(t, treino)
	if len(entregas) != 2 {
		t.Fatalf("entregas = %d, quer 2", len(entregas))
	}
	porStatus := make(map[string]int)
	for _, entrega := range entregas {
		porStatus[entrega.Status]++
	}
	if porStatus["uncertain"] != 1 {
		t.Errorf("reserva antiga = %v, quer uma uncertain", porStatus)
	}
	if porStatus["sending"] != 1 {
		t.Errorf("reserva recente = %v, quer uma sending intocada", porStatus)
	}
	if total := len(a.provedor.registros()); total != 0 {
		t.Errorf("chamadas ao provedor com reservas = %d, quer 0", total)
	}

	// Uma segunda passagem não transforma a reserva recente em incerta nem
	// reenvia a antiga.
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() repetido erro inesperado: %v", err)
	}
	if total := len(a.provedor.registros()); total != 0 {
		t.Errorf("chamadas ao provedor na repetição = %d, quer 0", total)
	}
	if total := a.contar(t, `SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid AND status = 'uncertain'`, treino); total != 1 {
		t.Errorf("entregas incertas na repetição = %d, quer 1", total)
	}
}

func TestErroConhecidoDesativaInscricaoEMarcaFalha(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	treino := a.criarTreino(t, "fem_base", agora.Add(10*time.Hour))

	expirada := a.criarAtleta(t, "erro.expirada@siena.invalid", "fem_base", true)
	inscricaoExpirada, _, endpointExpirado := a.criarInscricao(t, expirada)
	a.provedor.responderCom(endpointExpirado, push.Resultado{
		Status: http.StatusGone,
		Erro:   push.ErrInscricaoExpirada,
	})

	saudavel := a.criarAtleta(t, "erro.saudavel@siena.invalid", "fem_base", true)
	inscricaoSaudavel, _, _ := a.criarInscricao(t, saudavel)

	resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() erro inesperado: %v", err)
	}
	if resumo.Enviados != 1 || resumo.Falhas != 1 || resumo.Indeterminados != 0 {
		t.Errorf("resumo com erro conhecido = %+v, quer {Enviados:1 Falhas:1 Indeterminados:0}", resumo)
	}

	entregas := a.entregasDoTreino(t, treino)
	if len(entregas) != 2 {
		t.Fatalf("entregas = %d, quer 2", len(entregas))
	}
	porStatus := make(map[string]int)
	for _, entrega := range entregas {
		porStatus[entrega.Status]++
	}
	if porStatus["failed"] != 1 || porStatus["sent"] != 1 {
		t.Fatalf("desfechos = %v, quer 1 failed e 1 sent", porStatus)
	}

	// O provedor confirmou 410: só a inscrição atingida é desativada e a
	// revisão avança para invalidar entregas preparadas antes da remoção.
	status, revisao := a.statusDaInscricao(t, inscricaoExpirada)
	if status != "disabled" || revisao != 2 {
		t.Errorf("inscrição expirada = %s revisão %d, quer disabled revisão 2", status, revisao)
	}
	statusSaudavel, revisaoSaudavel := a.statusDaInscricao(t, inscricaoSaudavel)
	if statusSaudavel != "active" || revisaoSaudavel != 1 {
		t.Errorf("inscrição saudável = %s revisão %d, quer active revisão 1", statusSaudavel, revisaoSaudavel)
	}

	// A falha conhecida não é reenviada na passagem seguinte.
	antes := len(a.provedor.registros())
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() repetido erro inesperado: %v", err)
	}
	if depois := len(a.provedor.registros()); depois != antes {
		t.Errorf("chamadas depois da falha = %d, quer %d", depois, antes)
	}
}

func TestResultadoIndeterminadoNaoEReenviado(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	treino := a.criarTreino(t, "fem_base", agora.Add(10*time.Hour))

	atleta := a.criarAtleta(t, "indeterminado.atleta@siena.invalid", "fem_base", true)
	inscricao, _, endpoint := a.criarInscricao(t, atleta)
	a.provedor.responderCom(endpoint, push.Resultado{
		Erro:          push.ErrEnvioTemporario,
		Indeterminado: true,
	})

	resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() erro inesperado: %v", err)
	}
	if resumo.Enviados != 0 || resumo.Falhas != 0 || resumo.Indeterminados != 1 {
		t.Errorf("resumo indeterminado = %+v, quer {Enviados:0 Falhas:0 Indeterminados:1}", resumo)
	}

	entregas := a.entregasDoTreino(t, treino)
	if len(entregas) != 1 {
		t.Fatalf("entregas = %d, quer 1", len(entregas))
	}
	if entregas[0].Status != "uncertain" {
		t.Errorf("status do envio indeterminado = %q, quer uncertain", entregas[0].Status)
	}
	if entregas[0].Tentativas != 1 {
		t.Errorf("tentativas do envio indeterminado = %d, quer 1", entregas[0].Tentativas)
	}
	if entregas[0].EnviadaEm.Valid {
		t.Error("sent_at preenchido num envio indeterminado")
	}

	// A confirmação perdida nunca é reenviada automaticamente, inclusive depois
	// de um reinício; a inscrição também não é desativada por um timeout.
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora.Add(time.Minute)); err != nil {
		t.Fatalf("ExecutarCiclo() após o timeout erro inesperado: %v", err)
	}
	if total := len(a.provedor.registros()); total != 1 {
		t.Errorf("chamadas após o timeout = %d, quer 1", total)
	}
	status, _ := a.statusDaInscricao(t, inscricao)
	if status != "active" {
		t.Errorf("inscrição após timeout = %q, quer active", status)
	}
	if entregas := a.entregasDoTreino(t, treino); len(entregas) != 1 || entregas[0].Status != "uncertain" {
		t.Errorf("entrega após o timeout = %+v, quer a mesma uncertain", entregas)
	}
}

func TestExecucaoRevalidaElegibilidadeAntesDaRede(t *testing.T) {
	casos := []struct {
		nome     string
		inicio   time.Duration
		preparar func(t *testing.T, a *ambienteDeLembretes, treinoID, atletaID, inscricaoID string)
	}{
		{
			nome:   "atleta já confirmou",
			inicio: 10 * time.Hour,
			preparar: func(t *testing.T, a *ambienteDeLembretes, treinoID, atletaID, _ string) {
				a.responder(t, treinoID, atletaID, "going")
			},
		},
		{
			nome:   "opt-in desligado",
			inicio: 10 * time.Hour,
			preparar: func(t *testing.T, a *ambienteDeLembretes, _, atletaID, _ string) {
				a.definirPreferencia(t, atletaID, false)
			},
		},
		{
			nome:   "inscrição desativada",
			inicio: 10 * time.Hour,
			preparar: func(t *testing.T, a *ambienteDeLembretes, _, _, inscricaoID string) {
				if _, err := a.pool.Exec(t.Context(), `
UPDATE push_subscriptions SET status = 'disabled', revision = revision + 1, updated_at = now()
WHERE id = $1::uuid`, inscricaoID); err != nil {
					t.Fatalf("desativar a inscrição sintética: %v", err)
				}
			},
		},
		{
			nome:   "inscrição reativada em outra geração",
			inicio: 10 * time.Hour,
			preparar: func(t *testing.T, a *ambienteDeLembretes, _, _, inscricaoID string) {
				if _, err := a.pool.Exec(t.Context(), `
UPDATE push_subscriptions SET revision = revision + 1, updated_at = now()
WHERE id = $1::uuid`, inscricaoID); err != nil {
					t.Fatalf("incrementar a revisão da inscrição: %v", err)
				}
			},
		},
		{
			nome:   "ficha mudou de categoria",
			inicio: 10 * time.Hour,
			preparar: func(t *testing.T, a *ambienteDeLembretes, _, atletaID, _ string) {
				if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles SET category_id = 'masc_base' WHERE user_id = $1::uuid`, atletaID); err != nil {
					t.Fatalf("mover a ficha de categoria: %v", err)
				}
			},
		},
		{
			nome:   "conta desativada",
			inicio: 10 * time.Hour,
			preparar: func(t *testing.T, a *ambienteDeLembretes, _, atletaID, _ string) {
				if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET status = 'pending_approval' WHERE id = $1::uuid`, atletaID); err != nil {
					t.Fatalf("desativar a conta sintética: %v", err)
				}
			},
		},
		{
			nome:     "prazo encerrado depois da reserva",
			inicio:   2 * time.Hour,
			preparar: func(*testing.T, *ambienteDeLembretes, string, string, string) {},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbienteDeLembretes(t)
			agora := time.Now().UTC().Truncate(time.Second)
			atleta := a.criarAtleta(t, "revalidacao.atleta@siena.invalid", "fem_base", true)
			inscricao, revisao, _ := a.criarInscricao(t, atleta)
			treino := a.criarTreino(t, "fem_base", agora.Add(caso.inicio))

			a.consumirFase(t, treino, FaseLembrete24h)
			a.enfileirar(t, entregaSintetica{
				TreinoID:    treino,
				InscricaoID: inscricao,
				Fase:        FaseLembrete24h,
				Revisao:     revisao,
			})
			caso.preparar(t, a, treino, atleta, inscricao)

			resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
			if err != nil {
				t.Fatalf("ExecutarCiclo() erro inesperado: %v", err)
			}
			if resumo.Enviados != 0 || resumo.Falhas != 1 || resumo.Indeterminados != 0 {
				t.Errorf("resumo da revalidação = %+v, quer {Enviados:0 Falhas:1 Indeterminados:0}", resumo)
			}

			entregas := a.entregasDoTreino(t, treino)
			if len(entregas) != 1 {
				t.Fatalf("entregas = %d, quer 1", len(entregas))
			}
			if entregas[0].Status != "failed" {
				t.Errorf("status = %q, quer failed sem chamada ao provedor", entregas[0].Status)
			}
			if total := len(a.provedor.registros()); total != 0 {
				t.Errorf("chamadas ao provedor = %d, quer 0", total)
			}
		})
	}
}

// -----------------------------------------------------------------------------
// Disparo manual

func TestDisparoManualAgendaUmaVezParaPendentesElegiveis(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	admin := a.criarUsuario(t, "manual.admin@siena.invalid", "admin", "active")
	treino := a.criarTreino(t, "fem_base", time.Now().Add(6*time.Hour))

	umAparelho := a.criarAtleta(t, "manual.um@siena.invalid", "fem_base", true)
	a.criarInscricao(t, umAparelho)
	doisAparelhos := a.criarAtleta(t, "manual.dois@siena.invalid", "fem_base", true)
	a.criarInscricao(t, doisAparelhos)
	a.criarInscricao(t, doisAparelhos)

	semOptIn := a.criarAtleta(t, "manual.sem.optin@siena.invalid", "fem_base", false)
	a.criarInscricao(t, semOptIn)
	confirmada := a.criarAtleta(t, "manual.confirmada@siena.invalid", "fem_base", true)
	a.criarInscricao(t, confirmada)
	a.responder(t, treino, confirmada, "going")
	outraCategoria := a.criarAtleta(t, "manual.outra@siena.invalid", "masc_base", true)
	a.criarInscricao(t, outraCategoria)

	servico := NovoServico(a.pool)
	agendados, err := servico.AgendarLembreteManual(t.Context(), admin, 1, treino, "fem_base")
	if err != nil {
		t.Fatalf("AgendarLembreteManual() erro inesperado: %v", err)
	}
	if agendados != 2 {
		t.Errorf("agendados = %d, quer 2 atletas (não 3 aparelhos)", agendados)
	}

	entregas := a.entregasDoTreino(t, treino)
	if len(entregas) != 3 {
		t.Fatalf("entregas manuais = %d, quer 3 (1 + 2 aparelhos)", len(entregas))
	}
	for _, entrega := range entregas {
		exigirAgendada(t, entrega, FaseLembreteManual, treino+":manual")
	}

	if fases := a.fasesDoTreino(t, treino); len(fases) != 1 || fases[0] != FaseLembreteManual {
		t.Errorf("fases do disparo manual = %v, quer [manual]", fases)
	}
	// A ação manual só agenda push; não publica aviso novo em A21.
	if total := a.contar(t, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos publicados pelo disparo manual = %d, quer 0", total)
	}
	if total := len(a.provedor.registros()); total != 0 {
		t.Errorf("chamadas ao provedor no disparo manual = %d, quer 0 (só agenda)", total)
	}

	// A vaga é única por treino, inclusive repetindo a mesma ação.
	if _, err := servico.AgendarLembreteManual(t.Context(), admin, 1, treino, "fem_base"); !errors.Is(err, ErrLembreteJaUsado) {
		t.Errorf("segundo disparo = %v, quer ErrLembreteJaUsado", err)
	}
	if total := len(a.entregasDoTreino(t, treino)); total != 3 {
		t.Errorf("entregas após o segundo disparo = %d, quer 3", total)
	}
}

func TestDisparoManualSemDestinatariosNaoConsomeAVaga(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	admin := a.criarUsuario(t, "manual.vazio.admin@siena.invalid", "admin", "active")
	treino := a.criarTreino(t, "fem_base", time.Now().Add(6*time.Hour))

	// Só um atleta confirmado e um pendente sem opt-in: nenhum destinatário.
	confirmada := a.criarAtleta(t, "manual.vazio.confirmada@siena.invalid", "fem_base", true)
	a.criarInscricao(t, confirmada)
	a.responder(t, treino, confirmada, "going")
	semOptIn := a.criarAtleta(t, "manual.vazio.sem.optin@siena.invalid", "fem_base", false)
	a.criarInscricao(t, semOptIn)

	servico := NovoServico(a.pool)
	if _, err := servico.AgendarLembreteManual(t.Context(), admin, 1, treino, "fem_base"); !errors.Is(err, ErrSemDestinatarios) {
		t.Fatalf("disparo manual sem destinatários = %v, quer ErrSemDestinatarios", err)
	}
	if fases := a.fasesDoTreino(t, treino); len(fases) != 0 {
		t.Errorf("fases após a tentativa vazia = %v, quer nenhuma (a vaga não foi consumida)", fases)
	}

	// Com um pendente elegível, a vaga ainda está disponível.
	agoraElegivel := a.criarAtleta(t, "manual.vazio.elegivel@siena.invalid", "fem_base", true)
	a.criarInscricao(t, agoraElegivel)
	agendados, err := servico.AgendarLembreteManual(t.Context(), admin, 1, treino, "fem_base")
	if err != nil {
		t.Fatalf("disparo manual depois da tentativa vazia erro inesperado: %v", err)
	}
	if agendados != 1 {
		t.Errorf("agendados depois da tentativa vazia = %d, quer 1", agendados)
	}
}

func TestDisparoManualDepoisDoPrazoRecusa(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	admin := a.criarUsuario(t, "manual.prazo.admin@siena.invalid", "admin", "active")
	treino := a.criarTreino(t, "fem_base", time.Now().Add(2*time.Hour))
	atleta := a.criarAtleta(t, "manual.prazo.atleta@siena.invalid", "fem_base", true)
	a.criarInscricao(t, atleta)

	servico := NovoServico(a.pool)
	if _, err := servico.AgendarLembreteManual(t.Context(), admin, 1, treino, "fem_base"); !errors.Is(err, ErrPrazoEncerrado) {
		t.Fatalf("disparo manual depois do prazo = %v, quer ErrPrazoEncerrado", err)
	}
	if fases := a.fasesDoTreino(t, treino); len(fases) != 0 {
		t.Errorf("fases depois do prazo = %v, quer nenhuma", fases)
	}
	if total := len(a.entregasDoTreino(t, treino)); total != 0 {
		t.Errorf("entregas depois do prazo = %d, quer 0", total)
	}
}

func TestDoisPedidosManuaisConcorrentesRegistramUmDisparo(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	admin := a.criarUsuario(t, "manual.corrida.admin@siena.invalid", "admin", "active")
	treino := a.criarTreino(t, "fem_base", time.Now().Add(6*time.Hour))

	for _, email := range []string{"manual.corrida.um@siena.invalid", "manual.corrida.dois@siena.invalid"} {
		atleta := a.criarAtleta(t, email, "fem_base", true)
		a.criarInscricao(t, atleta)
	}

	servico := NovoServico(a.pool)
	inicio := make(chan struct{})
	ctx, cancelar := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancelar()
	resultados := make(chan error, 2)
	var espera sync.WaitGroup
	for range 2 {
		espera.Add(1)
		go func() {
			defer espera.Done()
			<-inicio
			_, err := servico.AgendarLembreteManual(ctx, admin, 1, treino, "fem_base")
			resultados <- err
		}()
	}
	close(inicio)
	espera.Wait()
	close(resultados)

	sucessos, jaUsados := 0, 0
	for err := range resultados {
		switch {
		case err == nil:
			sucessos++
		case errors.Is(err, ErrLembreteJaUsado):
			jaUsados++
		default:
			t.Fatalf("pedido manual concorrente erro inesperado: %v", err)
		}
	}
	if sucessos != 1 || jaUsados != 1 {
		t.Fatalf("desfechos = %d sucessos e %d já usados, quer 1 e 1", sucessos, jaUsados)
	}

	if fases := a.fasesDoTreino(t, treino); len(fases) != 1 || fases[0] != FaseLembreteManual {
		t.Errorf("fases concorrentes = %v, quer [manual]", fases)
	}
	if total := len(a.entregasDoTreino(t, treino)); total != 2 {
		t.Errorf("entregas concorrentes = %d, quer 2 (uma por inscrição)", total)
	}
}

func TestDisparoManualExigeAdminETreinoDaCategoria(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	admin := a.criarUsuario(t, "manual.regras.admin@siena.invalid", "admin", "active")
	atleta := a.criarAtleta(t, "manual.regras.atleta@siena.invalid", "fem_base", true)
	a.criarInscricao(t, atleta)
	treino := a.criarTreino(t, "fem_base", time.Now().Add(6*time.Hour))

	servico := NovoServico(a.pool)

	casos := []struct {
		nome         string
		usuario      string
		versao       int
		treino       string
		categoria    string
		erroEsperado error
	}{
		{"atleta não administra", atleta, 1, treino, "fem_base", ErrPapelNaoAutorizado},
		{"sessão revogada", admin, 2, treino, "fem_base", ErrSessaoRevogada},
		{"treino de outra categoria", admin, 1, treino, "masc_base", ErrNaoEncontrado},
		{"treino inexistente", admin, 1, "00000000-0000-4000-8000-00000000dead", "fem_base", ErrNaoEncontrado},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			if _, err := servico.AgendarLembreteManual(t.Context(), caso.usuario, caso.versao, caso.treino, caso.categoria); !errors.Is(err, caso.erroEsperado) {
				t.Errorf("erro = %v, quer %v", err, caso.erroEsperado)
			}
			if fases := a.fasesDoTreino(t, treino); len(fases) != 0 {
				t.Errorf("fases após a recusa = %v, quer nenhuma", fases)
			}
		})
	}
}
