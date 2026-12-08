package httpapi_test

// Testes do disparo manual de lembrete em B03 (Change 4, tarefa 5.1; spec
// "Disparo manual em B03" e D4).
//
// CONTRATO CONGELADO, esperado de 5.2 em api/internal/httpapi:
//
//	POST /api/admin/treinos/{id}/lembrete
//	corpo: {"categoria":"<slug>"}                  (fechado, sem campos extras)
//	sucesso: 200 {"agendados":<número de atletas>} (não de aparelhos)
//	erros no envelope único da API:
//	  409 reminder_already_used       a vaga manual do treino já foi consumida
//	  422 no_eligible_recipients      nenhum pendente com opt-in e inscrição ativa
//	  409 response_deadline_closed    início−3h já passou
//	  404 not_found                   treino inexistente ou de outra categoria
//	  400 invalid_request             corpo inválido, aberto ou sem categoria
//	  401 unauthorized                sessão ausente ou revogada
//	  403 forbidden                   não-admin, sem origem ou origem alheia
//
// A rota usa ExigirAdmin e a proteção de origem vigente; a categoria vem do
// corpo e o recorte do treino é reconferido no servidor. O disparo manual só
// agenda push: não publica aviso novo em A21 nem chama o provedor na hora. A
// resposta informa quantos atletas tiveram envio programado, pois a aceitação
// do provedor acontece depois, no dreno da fila.
//
// O vermelho esperado antes de 5.2 é a rota respondendo 404 e os casos de
// erro/agendamento falhando nas asserções de estado no PostgreSQL descartável.

import (
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/treinos"
)

const caminhoDosTreinosDoAdminLembrete = "/api/admin/treinos"

// respostaDoLembreteManual é o corpo fechado do disparo.
type respostaDoLembreteManual struct {
	Agendados int `json:"agendados"`
}

func caminhoDoLembreteManual(treinoID string) string {
	return caminhoDosTreinosDoAdminLembrete + "/" + url.PathEscape(treinoID) + "/lembrete"
}

func habilitarPreferenciaDoLembrete(t *testing.T, pool *pgxpool.Pool, atletaID string, ligada bool) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
UPDATE athlete_profiles SET push_training_reminders = $2 WHERE user_id = $1::uuid`, atletaID, ligada); err != nil {
		t.Fatalf("alterar a preferência de lembretes: %v", err)
	}
}

func inscreverAparelhoDoLembrete(t *testing.T, pool *pgxpool.Pool, usuarioID string) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES (
  $1::uuid,
  gen_random_uuid(),
  'https://fcm.googleapis.com/fcm/send/' || gen_random_uuid(),
  'p256dh-sintetico',
  'auth-sintetico'
)`, usuarioID); err != nil {
		t.Fatalf("inscrever o aparelho sintético: %v", err)
	}
}

func contarLembretesHTTP(t *testing.T, pool *pgxpool.Pool, consulta string, argumentos ...any) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), consulta, argumentos...).Scan(&total); err != nil {
		t.Fatalf("contar com %q: %v", consulta, err)
	}
	return total
}

func TestLembreteManualAgendaEDevolveAAgenda(t *testing.T) {
	a := novoAmbienteDeTreinos(t)
	admin := a.criarContaDoTreino(t, "lembrete.manual.admin@siena.invalid", "admin", "active")
	cookie := a.abrirSessao(t, admin)

	inicio := time.Now().Add(6 * time.Hour)
	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    inicio,
	})

	// Um atleta com um aparelho e outro com dois: "agendados" conta atletas,
	// mas a fila registra um item por inscrição.
	umAparelho := a.criarAtletaDoTreino(t, "lembrete.manual.um@siena.invalid",
		"Atleta Um", "fem_base", "active", "")
	habilitarPreferenciaDoLembrete(t, a.pool, umAparelho.ID, true)
	inscreverAparelhoDoLembrete(t, a.pool, umAparelho.ID)

	doisAparelhos := a.criarAtletaDoTreino(t, "lembrete.manual.dois@siena.invalid",
		"Atleta Dois", "fem_base", "active", "")
	habilitarPreferenciaDoLembrete(t, a.pool, doisAparelhos.ID, true)
	inscreverAparelhoDoLembrete(t, a.pool, doisAparelhos.ID)
	inscreverAparelhoDoLembrete(t, a.pool, doisAparelhos.ID)

	// Fora da elegibilidade: sem opt-in, confirmado e de outra categoria.
	semOptIn := a.criarAtletaDoTreino(t, "lembrete.manual.sem.optin@siena.invalid",
		"Atleta Sem Opt-in", "fem_base", "active", "")
	inscreverAparelhoDoLembrete(t, a.pool, semOptIn.ID)
	confirmada := a.criarAtletaDoTreino(t, "lembrete.manual.confirmada@siena.invalid",
		"Atleta Confirmada", "fem_base", "active", "")
	habilitarPreferenciaDoLembrete(t, a.pool, confirmada.ID, true)
	inscreverAparelhoDoLembrete(t, a.pool, confirmada.ID)
	inserirRespostaDeTreino(t, a.pool, treino, confirmada.ID, "going", "", "")
	outraCategoria := a.criarAtletaDoTreino(t, "lembrete.manual.outra@siena.invalid",
		"Atleta de Outra Categoria", "masc_base", "active", "")
	habilitarPreferenciaDoLembrete(t, a.pool, outraCategoria.ID, true)
	inscreverAparelhoDoLembrete(t, a.pool, outraCategoria.ID)

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDoLembreteManual(treino),
		map[string]string{"categoria": "fem_base"}, origemDaWeb, cookie, nil)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	agenda := decodificarCorpo[respostaDoLembreteManual](t, corpo)
	if agenda.Agendados != 2 {
		t.Fatalf("agendados = %d, quer 2 atletas (não 3 aparelhos): %s", agenda.Agendados, corpo)
	}

	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid AND phase = 'manual'`, treino); total != 3 {
		t.Errorf("entregas manuais = %d, quer 3 (1 + 2 aparelhos)", total)
	}
	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid AND source_event_key = $2`,
		treino, treino+":manual"); total != 3 {
		t.Errorf("entregas com a chave do evento = %d, quer 3", total)
	}
	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid AND status = 'pending' AND attempts = 0`,
		treino); total != 3 {
		t.Errorf("entregas aguardando o dreno = %d, quer 3 pending com 0 tentativas", total)
	}
	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM training_reminder_phases WHERE training_id = $1::uuid AND phase = 'manual'`,
		treino); total != 1 {
		t.Errorf("vagas manuais = %d, quer 1", total)
	}
	// A ação manual só agenda push; a caixa de A21 não ganha aviso novo.
	if total := contarLembretesHTTP(t, a.pool, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos publicados pelo disparo manual = %d, quer 0", total)
	}

	// A mesma vaga não pode ser consumida de novo.
	repetido := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDoLembreteManual(treino),
		map[string]string{"categoria": "fem_base"}, origemDaWeb, cookie, nil)
	exigirErroDeTreino(t, repetido, http.StatusConflict, "reminder_already_used")
	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid`, treino); total != 3 {
		t.Errorf("entregas após a repetição = %d, quer 3", total)
	}

	// Um GET no mesmo caminho não é o disparo.
	metodoErrado := requisitarTreino(t, a.servidor, http.MethodGet, caminhoDoLembreteManual(treino),
		nil, "", cookie, nil)
	exigirStatus(t, metodoErrado, http.StatusMethodNotAllowed)
}

func TestLembreteManualSemDestinatariosEPrazoEncerrado(t *testing.T) {
	a := novoAmbienteDeTreinos(t)
	admin := a.criarContaDoTreino(t, "lembrete.regras.admin@siena.invalid", "admin", "active")
	cookie := a.abrirSessao(t, admin)

	// Sem destinatários: só atleta confirmado e pendente sem opt-in.
	semDestinatarios := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    time.Now().Add(6 * time.Hour),
	})
	confirmada := a.criarAtletaDoTreino(t, "lembrete.regras.confirmada@siena.invalid",
		"Atleta Confirmada", "fem_base", "active", "")
	habilitarPreferenciaDoLembrete(t, a.pool, confirmada.ID, true)
	inscreverAparelhoDoLembrete(t, a.pool, confirmada.ID)
	inserirRespostaDeTreino(t, a.pool, semDestinatarios, confirmada.ID, "going", "", "")
	semOptIn := a.criarAtletaDoTreino(t, "lembrete.regras.sem.optin@siena.invalid",
		"Atleta Sem Opt-in", "fem_base", "active", "")
	inscreverAparelhoDoLembrete(t, a.pool, semOptIn.ID)

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDoLembreteManual(semDestinatarios),
		map[string]string{"categoria": "fem_base"}, origemDaWeb, cookie, nil)
	exigirErroDeTreino(t, resp, http.StatusUnprocessableEntity, "no_eligible_recipients")
	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM training_reminder_phases WHERE training_id = $1::uuid`, semDestinatarios); total != 0 {
		t.Errorf("vagas após a tentativa sem destinatários = %d, quer 0 (não consome)", total)
	}

	// Prazo encerrado: início−3h já passou.
	foraDoPrazo := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    time.Now().Add(2 * time.Hour),
	})
	pendente := a.criarAtletaDoTreino(t, "lembrete.regras.pendente@siena.invalid",
		"Atleta Pendente", "fem_base", "active", "")
	habilitarPreferenciaDoLembrete(t, a.pool, pendente.ID, true)
	inscreverAparelhoDoLembrete(t, a.pool, pendente.ID)

	resp = requisitarTreino(t, a.servidor, http.MethodPost, caminhoDoLembreteManual(foraDoPrazo),
		map[string]string{"categoria": "fem_base"}, origemDaWeb, cookie, nil)
	exigirErroDeTreino(t, resp, http.StatusConflict, "response_deadline_closed")
	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid`, foraDoPrazo); total != 0 {
		t.Errorf("entregas fora do prazo = %d, quer 0", total)
	}
}

func TestLembreteManualAutorizacaoCorpoEDestino(t *testing.T) {
	a := novoAmbienteDeTreinos(t)
	admin := a.criarContaDoTreino(t, "lembrete.autorizacao.admin@siena.invalid", "admin", "active")
	adminInativo := a.criarContaDoTreino(t, "lembrete.autorizacao.admin.inativo@siena.invalid", "admin", "pending_approval")
	atleta := a.criarAtletaDoTreino(t, "lembrete.autorizacao.atleta@siena.invalid",
		"Atleta da Autorização", "fem_base", "active", "")
	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    time.Now().Add(6 * time.Hour),
	})
	habilitarPreferenciaDoLembrete(t, a.pool, atleta.ID, true)
	inscreverAparelhoDoLembrete(t, a.pool, atleta.ID)

	cookieAdmin := a.abrirSessao(t, admin)
	cookieAdminInativo := a.abrirSessao(t, adminInativo)
	cookieAtleta := a.abrirSessao(t, atleta)

	casos := []struct {
		nome     string
		metodo   string
		corpo    any
		origem   string
		cookie   *http.Cookie
		cabecalho map[string]string
		status   int
		codigo   string
	}{
		{
			nome: "sem sessão", metodo: http.MethodPost,
			corpo: map[string]string{"categoria": "fem_base"}, origem: origemDaWeb,
			status: http.StatusUnauthorized, codigo: "unauthorized",
		},
		{
			nome: "atleta não administra", metodo: http.MethodPost,
			corpo: map[string]string{"categoria": "fem_base"}, origem: origemDaWeb, cookie: cookieAtleta,
			status: http.StatusForbidden, codigo: "forbidden",
		},
		{
			nome: "admin inativo", metodo: http.MethodPost,
			corpo: map[string]string{"categoria": "fem_base"}, origem: origemDaWeb, cookie: cookieAdminInativo,
			status: http.StatusForbidden, codigo: "forbidden",
		},
		{
			nome: "sem origem", metodo: http.MethodPost,
			corpo: map[string]string{"categoria": "fem_base"}, cookie: cookieAdmin,
			status: http.StatusForbidden, codigo: "forbidden",
		},
		{
			nome: "origem alheia", metodo: http.MethodPost,
			corpo: map[string]string{"categoria": "fem_base"}, origem: "http://malicioso.invalid", cookie: cookieAdmin,
			status: http.StatusForbidden, codigo: "forbidden",
		},
		{
			nome: "treino de outra categoria", metodo: http.MethodPost,
			corpo: map[string]string{"categoria": "masc_base"}, origem: origemDaWeb, cookie: cookieAdmin,
			status: http.StatusNotFound, codigo: "not_found",
		},
		{
			nome: "sem categoria", metodo: http.MethodPost,
			corpo: map[string]any{}, origem: origemDaWeb, cookie: cookieAdmin,
			status: http.StatusBadRequest, codigo: "invalid_request",
		},
		{
			nome: "campo fora do contrato", metodo: http.MethodPost,
			corpo: map[string]any{"categoria": "fem_base", "extra": true}, origem: origemDaWeb, cookie: cookieAdmin,
			status: http.StatusBadRequest, codigo: "invalid_request",
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := requisitarTreino(t, a.servidor, caso.metodo, caminhoDoLembreteManual(treino),
				caso.corpo, caso.origem, caso.cookie, caso.cabecalho)
			exigirErroDeTreino(t, resp, caso.status, caso.codigo)
		})
	}

	// Nenhuma tentativa recusada consumiu a vaga do treino.
	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM training_reminder_phases WHERE training_id = $1::uuid`, treino); total != 0 {
		t.Errorf("vagas após as recusas = %d, quer 0", total)
	}
	if total := contarLembretesHTTP(t, a.pool,
		`SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid`, treino); total != 0 {
		t.Errorf("entregas após as recusas = %d, quer 0", total)
	}
}

// Verifica também que o contrato usa o mesmo portão de domínio que as demais
// rotas de B03: um ID inexistente ou malformado é 404, nunca 500.
func TestLembreteManualTreinoInexistente(t *testing.T) {
	a := novoAmbienteDeTreinos(t)
	admin := a.criarContaDoTreino(t, "lembrete.inexistente.admin@siena.invalid", "admin", "active")
	cookie := a.abrirSessao(t, admin)

	for _, id := range []string{uuidDoTreinoInexistente, "nao-e-uuid"} {
		resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDoLembreteManual(id),
			map[string]string{"categoria": "fem_base"}, origemDaWeb, cookie, nil)
		exigirErroDeTreino(t, resp, http.StatusNotFound, "not_found")
	}
}

// A vaga manual é a mesma fase durável do executor: um treino que já recebeu
// o disparo manual não volta a agendar por nenhuma outra rota.
func TestLembreteManualRespeitaAVagaDoExecutor(t *testing.T) {
	a := novoAmbienteDeTreinos(t)
	admin := a.criarContaDoTreino(t, "lembrete.vaga.admin@siena.invalid", "admin", "active")
	cookie := a.abrirSessao(t, admin)
	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    time.Now().Add(6 * time.Hour),
	})
	atleta := a.criarAtletaDoTreino(t, "lembrete.vaga.atleta@siena.invalid",
		"Atleta da Vaga", "fem_base", "active", "")
	habilitarPreferenciaDoLembrete(t, a.pool, atleta.ID, true)
	inscreverAparelhoDoLembrete(t, a.pool, atleta.ID)

	servico := treinos.NovoServico(a.pool)
	if _, err := servico.AgendarLembreteManual(t.Context(), admin.ID, admin.Versao, treino, "fem_base"); err != nil {
		t.Fatalf("consumir a vaga manual pelo serviço: %v", err)
	}

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDoLembreteManual(treino),
		map[string]string{"categoria": "fem_base"}, origemDaWeb, cookie, nil)
	exigirErroDeTreino(t, resp, http.StatusConflict, "reminder_already_used")
}
