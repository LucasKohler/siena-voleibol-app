package push_test

// Testes do envio por inscrição e da limpeza de destino (spec web-push,
// "Entrega VAPID e inscrições inválidas", e D3/D4). O contrato mínimo esperado
// de 4.2:
//
//   - push.NovoServico(pool, cfg, transporte) (*Servico, error); transporte
//     nil usa a implementação VAPID, e o teste injeta um transporte falso pelo
//     seam. Configuração zero deixa Habilitado() false e Enviar devolve
//     ErrIndisponivel; configuração malformada devolve erro.
//   - (*Servico).Enviar(ctx, inscricaoID, mensagem, ttl) Resultado revalida a
//     inscrição ativa e a conta ativa no banco antes de chamar o transporte.
//     Inscrição inexistente, desativada ou de conta não ativa devolve
//     ErrInscricaoInvalida sem chamada externa.
//   - só 404 e 410 desativam a inscrição atingida; as demais inscrições do
//     titular permanecem ativas. 400, 429, 5xx e resultado indeterminado
//     preservam a inscrição para não trocar um erro de transporte por uma
//     inscrição perdida.
//   - a mensagem é validada antes da rede: os quatro tipos do contrato, UUID
//     do treino só nos lembretes e nenhum treino em registration_approved.
//   - a desativação incrementa a revisão da inscrição, usada pela fila para
//     descartar envios preparados antes da troca de titular.
//
// O vermelho esperado antes de 4.2 é a falha de compilação do pacote push,
// ainda ausente, e depois as asserções de estado no PostgreSQL descartável.

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

const treinoDeTeste = "2b0f4b7e-8f6f-4d0b-b8a9-8f7f1f2a3c4d"

type chamadaDoTransporte struct {
	Destino  push.Destino
	Mensagem push.Mensagem
	TTL      time.Duration
}

type transporteFalso struct {
	mu          sync.Mutex
	chamadas    []chamadaDoTransporte
	porEndpoint map[string]push.Resultado
	padrao      push.Resultado
}

func (f *transporteFalso) Enviar(_ context.Context, destino push.Destino, mensagem push.Mensagem, ttl time.Duration) push.Resultado {
	f.mu.Lock()
	f.chamadas = append(f.chamadas, chamadaDoTransporte{
		Destino:  destino,
		Mensagem: mensagem,
		TTL:      ttl,
	})
	f.mu.Unlock()

	if f.porEndpoint != nil {
		if resultado, existe := f.porEndpoint[destino.Endpoint]; existe {
			return resultado
		}
	}
	if f.padrao.Status != 0 || f.padrao.Erro != nil || f.padrao.Indeterminado {
		return f.padrao
	}
	return push.Resultado{Status: http.StatusCreated}
}

func (f *transporteFalso) registros() []chamadaDoTransporte {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]chamadaDoTransporte(nil), f.chamadas...)
}

type ambienteDeServico struct {
	pool       *pgxpool.Pool
	servico    *push.Servico
	transporte *transporteFalso
}

func novoAmbienteDeServico(t *testing.T, cfg push.Configuracao) *ambienteDeServico {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	transporte := &transporteFalso{}
	servico, err := push.NovoServico(pool, cfg, transporte)
	if err != nil {
		t.Fatalf("NovoServico() erro inesperado: %v", err)
	}
	return &ambienteDeServico{pool: pool, servico: servico, transporte: transporte}
}

func criarTitularPush(t *testing.T, pool *pgxpool.Pool, email, papel, status string) string {
	t.Helper()

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', $2, $3)
RETURNING id::text`, email, papel, status).Scan(&id)
	if err != nil {
		t.Fatalf("criar o titular sintético %q: %v", email, err)
	}
	return id
}

// criarInscricaoPush grava uma inscrição já ativa, como o PUT /api/push/
// subscription deixa o destino apto a receber. O endpoint é único e usa um
// provedor sujeito à lista configurada no transporte.
func criarInscricaoPush(t *testing.T, pool *pgxpool.Pool, usuarioID, endpoint string) (id string, revision int) {
	t.Helper()

	instalacao := novoUUIDDeTeste(t)
	err := pool.QueryRow(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES ($1::uuid, $2::uuid, $3, 'p256dh-sintetico', 'auth-sintetico')
RETURNING id::text, revision`, usuarioID, instalacao, endpoint).Scan(&id, &revision)
	if err != nil {
		t.Fatalf("criar a inscrição sintética: %v", err)
	}
	return id, revision
}

type inscricaoDoBanco struct {
	Status   string
	Revision int
}

func consultarInscricaoPush(t *testing.T, pool *pgxpool.Pool, id string) inscricaoDoBanco {
	t.Helper()

	var inscricao inscricaoDoBanco
	err := pool.QueryRow(t.Context(), `
SELECT status, revision
FROM push_subscriptions
WHERE id = $1::uuid`, id).Scan(&inscricao.Status, &inscricao.Revision)
	if err != nil {
		t.Fatalf("consultar a inscrição sintética: %v", err)
	}
	return inscricao
}

func novoUUIDDeTeste(t *testing.T) string {
	t.Helper()

	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatalf("gerar UUID sintético: %v", err)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func endpointPushDeTeste(t *testing.T) string {
	t.Helper()
	return "https://fcm.googleapis.com/fcm/send/" + novoUUIDDeTeste(t)
}

func TestServicoEnviaMensagemAoTransporte(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))
	titular := criarTitularPush(t, a.pool, "push.servico.envio@siena.invalid", "athlete", "active")
	endpoint := endpointPushDeTeste(t)
	inscricao, _ := criarInscricaoPush(t, a.pool, titular, endpoint)

	mensagem := push.Mensagem{Tipo: "training_reminder_24h", TreinoID: treinoDeTeste}
	ttl := 45 * time.Minute
	resultado := a.servico.Enviar(t.Context(), inscricao, mensagem, ttl)
	if resultado.Erro != nil {
		t.Fatalf("Enviar() erro inesperado: %v (status %d)", resultado.Erro, resultado.Status)
	}
	if resultado.Status != http.StatusCreated {
		t.Errorf("Status = %d; querer %d", resultado.Status, http.StatusCreated)
	}

	chamadas := a.transporte.registros()
	if len(chamadas) != 1 {
		t.Fatalf("transporte recebeu %d chamadas; querer 1", len(chamadas))
	}
	chamada := chamadas[0]
	if chamada.Destino.Endpoint != endpoint {
		t.Errorf("endpoint enviado = %q; querer o da inscrição", chamada.Destino.Endpoint)
	}
	if chamada.Destino.P256DH != "p256dh-sintetico" || chamada.Destino.Auth != "auth-sintetico" {
		t.Errorf("chaves enviadas = %+v; querer as da inscrição", chamada.Destino)
	}
	if chamada.Mensagem != mensagem {
		t.Errorf("mensagem enviada = %+v; querer %+v", chamada.Mensagem, mensagem)
	}
	if chamada.TTL != ttl {
		t.Errorf("TTL = %v; querer %v", chamada.TTL, ttl)
	}
	if inscricaoDepois := consultarInscricaoPush(t, a.pool, inscricao); inscricaoDepois.Status != "active" {
		t.Errorf("inscrição após envio aceito = %q; querer active", inscricaoDepois.Status)
	}
}

func TestServicoDesativaSomenteInscricaoExpirada(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))
	titular := criarTitularPush(t, a.pool, "push.servico.expirada@siena.invalid", "athlete", "active")
	endpointA := endpointPushDeTeste(t)
	endpointB := endpointPushDeTeste(t)
	inscricaoA, revisaoA := criarInscricaoPush(t, a.pool, titular, endpointA)
	inscricaoB, _ := criarInscricaoPush(t, a.pool, titular, endpointB)

	a.transporte.porEndpoint = map[string]push.Resultado{
		endpointA: {Status: http.StatusGone, Erro: push.ErrInscricaoExpirada},
		endpointB: {Status: http.StatusCreated},
	}

	resultado := a.servico.Enviar(t.Context(), inscricaoA, push.Mensagem{Tipo: "registration_approved"}, time.Hour)
	if !errors.Is(resultado.Erro, push.ErrInscricaoExpirada) {
		t.Errorf("Erro = %v; querer ErrInscricaoExpirada", resultado.Erro)
	}

	depoisA := consultarInscricaoPush(t, a.pool, inscricaoA)
	if depoisA.Status != "disabled" {
		t.Errorf("inscrição removida pelo provedor = %q; querer disabled", depoisA.Status)
	}
	if depoisA.Revision <= revisaoA {
		t.Errorf("revision = %d; querer maior que %d para invalidar a fila", depoisA.Revision, revisaoA)
	}

	resultadoB := a.servico.Enviar(t.Context(), inscricaoB, push.Mensagem{Tipo: "registration_approved"}, time.Hour)
	if resultadoB.Erro != nil {
		t.Fatalf("envio do outro destino erro inesperado: %v", resultadoB.Erro)
	}
	if depoisB := consultarInscricaoPush(t, a.pool, inscricaoB); depoisB.Status != "active" {
		t.Errorf("inscrição válida = %q; querer active", depoisB.Status)
	}

	// A inscrição desativada não pode gerar uma segunda tentativa automática.
	resultadoRepetido := a.servico.Enviar(t.Context(), inscricaoA, push.Mensagem{Tipo: "registration_approved"}, time.Hour)
	if !errors.Is(resultadoRepetido.Erro, push.ErrInscricaoInvalida) {
		t.Errorf("Erro repetido = %v; querer ErrInscricaoInvalida", resultadoRepetido.Erro)
	}
	if chamadas := a.transporte.registros(); len(chamadas) != 2 {
		t.Errorf("transporte recebeu %d chamadas; querer 2 (A e B)", len(chamadas))
	}
}

func TestServicoPreservaInscricaoEmFalhaDoTransporte(t *testing.T) {
	casos := []struct {
		nome      string
		resultado push.Resultado
		querErro  error
	}{
		{"erro temporário do provedor", push.Resultado{Status: http.StatusServiceUnavailable, Erro: push.ErrEnvioTemporario}, push.ErrEnvioTemporario},
		{"limite de requisições", push.Resultado{Status: http.StatusTooManyRequests, Erro: push.ErrEnvioTemporario}, push.ErrEnvioTemporario},
		{"destino inválido", push.Resultado{Status: http.StatusBadRequest, Erro: push.ErrDestinoInvalido}, push.ErrDestinoInvalido},
		{"resultado indeterminado", push.Resultado{Erro: push.ErrEnvioTemporario, Indeterminado: true}, push.ErrEnvioTemporario},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))
			titular := criarTitularPush(t, a.pool, "push.servico.falha."+novoUUIDDeTeste(t)+"@siena.invalid", "athlete", "active")
			endpoint := endpointPushDeTeste(t)
			inscricao, _ := criarInscricaoPush(t, a.pool, titular, endpoint)
			a.transporte.porEndpoint = map[string]push.Resultado{endpoint: caso.resultado}

			resultado := a.servico.Enviar(t.Context(), inscricao, push.Mensagem{Tipo: "registration_approved"}, time.Hour)
			if !errors.Is(resultado.Erro, caso.querErro) {
				t.Errorf("Erro = %v; querer errors.Is(%v)", resultado.Erro, caso.querErro)
			}
			if depois := consultarInscricaoPush(t, a.pool, inscricao); depois.Status != "active" {
				t.Errorf("inscrição após %s = %q; querer active", caso.nome, depois.Status)
			}
		})
	}
}

func TestServicoRevalidaInscricaoEContaAntesDoEnvio(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))

	t.Run("inscrição desativada", func(t *testing.T) {
		titular := criarTitularPush(t, a.pool, "push.servico.inativa."+novoUUIDDeTeste(t)+"@siena.invalid", "athlete", "active")
		inscricao, _ := criarInscricaoPush(t, a.pool, titular, endpointPushDeTeste(t))
		if _, err := a.pool.Exec(t.Context(), `
UPDATE push_subscriptions SET status = 'disabled', revision = revision + 1, updated_at = now()
WHERE id = $1::uuid`, inscricao); err != nil {
			t.Fatalf("desativar a inscrição sintética: %v", err)
		}

		resultado := a.servico.Enviar(t.Context(), inscricao, push.Mensagem{Tipo: "registration_approved"}, time.Hour)
		if !errors.Is(resultado.Erro, push.ErrInscricaoInvalida) {
			t.Errorf("Erro = %v; querer ErrInscricaoInvalida", resultado.Erro)
		}
		if chamadas := a.transporte.registros(); len(chamadas) != 0 {
			t.Errorf("inscrição desativada gerou %d chamadas externas", len(chamadas))
		}
	})

	t.Run("inscrição inexistente", func(t *testing.T) {
		resultado := a.servico.Enviar(t.Context(), novoUUIDDeTeste(t), push.Mensagem{Tipo: "registration_approved"}, time.Hour)
		if !errors.Is(resultado.Erro, push.ErrInscricaoInvalida) {
			t.Errorf("Erro = %v; querer ErrInscricaoInvalida", resultado.Erro)
		}
	})

	t.Run("conta pendente", func(t *testing.T) {
		titular := criarTitularPush(t, a.pool, "push.servico.pendente."+novoUUIDDeTeste(t)+"@siena.invalid", "athlete", "pending_approval")
		inscricao, _ := criarInscricaoPush(t, a.pool, titular, endpointPushDeTeste(t))

		resultado := a.servico.Enviar(t.Context(), inscricao, push.Mensagem{Tipo: "registration_approved"}, time.Hour)
		if !errors.Is(resultado.Erro, push.ErrInscricaoInvalida) {
			t.Errorf("Erro = %v; querer ErrInscricaoInvalida", resultado.Erro)
		}
		if chamadas := a.transporte.registros(); len(chamadas) != 0 {
			t.Errorf("conta pendente gerou %d chamadas externas", len(chamadas))
		}

		if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET status = 'active', updated_at = now()
WHERE id = $1::uuid`, titular); err != nil {
			t.Fatalf("ativar o titular sintético: %v", err)
		}
		resultado = a.servico.Enviar(t.Context(), inscricao, push.Mensagem{Tipo: "registration_approved"}, time.Hour)
		if resultado.Erro != nil {
			t.Errorf("envio após a ativação erro inesperado: %v", resultado.Erro)
		}
	})
}

func TestServicoValidaMensagemAntesDoEnvio(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))
	titular := criarTitularPush(t, a.pool, "push.servico.mensagem."+novoUUIDDeTeste(t)+"@siena.invalid", "athlete", "active")
	inscricao, _ := criarInscricaoPush(t, a.pool, titular, endpointPushDeTeste(t))

	validas := []push.Mensagem{
		{Tipo: "training_reminder_24h", TreinoID: treinoDeTeste},
		{Tipo: "training_reminder_5h", TreinoID: treinoDeTeste},
		{Tipo: "training_reminder_manual", TreinoID: treinoDeTeste},
		{Tipo: "registration_approved"},
	}
	for _, mensagem := range validas {
		if resultado := a.servico.Enviar(t.Context(), inscricao, mensagem, time.Hour); resultado.Erro != nil {
			t.Errorf("mensagem válida %+v erro inesperado: %v", mensagem, resultado.Erro)
		}
	}
	chamadasValidas := len(a.transporte.registros())
	if chamadasValidas != len(validas) {
		t.Fatalf("transporte recebeu %d chamadas válidas; querer %d", chamadasValidas, len(validas))
	}

	invalidas := []push.Mensagem{
		{},
		{Tipo: "training_reminder_3h", TreinoID: treinoDeTeste},
		{Tipo: "training_reminder_24h"},
		{Tipo: "training_reminder_24h", TreinoID: "treino-1"},
		{Tipo: "training_reminder_5h", TreinoID: "22222222-2222-4222-8222"},
		{Tipo: "registration_approved", TreinoID: treinoDeTeste},
	}
	for _, mensagem := range invalidas {
		resultado := a.servico.Enviar(t.Context(), inscricao, mensagem, time.Hour)
		if !errors.Is(resultado.Erro, push.ErrMensagemInvalida) {
			t.Errorf("Erro para %+v = %v; querer ErrMensagemInvalida", mensagem, resultado.Erro)
		}
	}
	if chamadas := a.transporte.registros(); len(chamadas) != chamadasValidas {
		t.Errorf("mensagem inválida alcançou o transporte: %d chamadas; querer %d", len(chamadas), chamadasValidas)
	}
}

func TestServicoIndisponivelSemConfiguracao(t *testing.T) {
	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	transporte := &transporteFalso{}
	servico, err := push.NovoServico(pool, push.Configuracao{}, transporte)
	if err != nil {
		t.Fatalf("NovoServico() sem configuração erro inesperado: %v", err)
	}
	if servico.Habilitado() {
		t.Error("Habilitado() = true sem o trio VAPID")
	}
	if servico.ChavePublica() != "" {
		t.Errorf("ChavePublica() = %q; querer vazio", servico.ChavePublica())
	}

	titular := criarTitularPush(t, pool, "push.servico.indisponivel."+novoUUIDDeTeste(t)+"@siena.invalid", "athlete", "active")
	inscricao, _ := criarInscricaoPush(t, pool, titular, endpointPushDeTeste(t))
	resultado := servico.Enviar(t.Context(), inscricao, push.Mensagem{Tipo: "registration_approved"}, time.Hour)
	if !errors.Is(resultado.Erro, push.ErrIndisponivel) {
		t.Errorf("Erro = %v; querer ErrIndisponivel", resultado.Erro)
	}
	if chamadas := transporte.registros(); len(chamadas) != 0 {
		t.Errorf("canal indisponível gerou %d chamadas", len(chamadas))
	}

	cfgInvalida := push.Configuracao{ChavePublica: "x", ChavePrivada: "y", Contato: "siena@siena.invalid"}
	if servicoInvalido, err := push.NovoServico(pool, cfgInvalida, transporte); err == nil {
		t.Fatalf("NovoServico() aceitou configuração malformada: %+v", servicoInvalido)
	}
}

func TestServicoExpoeChavePublicaDisponivel(t *testing.T) {
	cfg := configuracaoDeTeste(t, "fcm.googleapis.com")
	a := novoAmbienteDeServico(t, cfg)
	if !a.servico.Habilitado() {
		t.Error("Habilitado() = false com o trio VAPID completo")
	}
	if a.servico.ChavePublica() != cfg.ChavePublica {
		t.Error("ChavePublica() não devolve a chave pública configurada")
	}
}
