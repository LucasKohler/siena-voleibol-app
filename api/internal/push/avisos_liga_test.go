package push_test

// Testes do push de liga (Change 5, tarefa 4.1; spec web-push de
// ligas-e-convocacao e design, decisão 5): a mensagem carrega a etapa, o
// serviço revalida a entrega da fila (titular ativo, categoria vigente,
// preferência de liga/cobranças, estado pertinente da etapa e origem
// explícita) antes de chamar o transporte, e treino/boas-vindas continuam
// distintos da liga.
//
// CONTRATO CONGELADO PARA 4.2
//
//   - push.Mensagem ganha os tipos league_stage_opened,
//     league_stage_updated, league_stage_cancelled e callup_published,
//     serializados como {"type":<tipo>,"league_stage_id":<etapaUUID>} —
//     sem training_id e sem os metadados internos da fila. Liga exige UUID
//     de etapa e recusa training_id; treino recusa league_stage_id;
//     registration_approved recusa os dois.
//   - push_deliveries ganha league_stage_id (FK para league_stages) como
//     origem explícita: liga = league_stage_id preenchido, sem treino e sem
//     fase; treino = training_id+phase; boas-vindas = os três nulos. A
//     checagem de origem é exclusiva: entrega de uma origem com mensagem de
//     outra é recusada sem chamar o transporte.
//   - Na revalidação da fila (delivery em sending, revisão da inscrição
//     capturada), a liga exige conta de atleta ativa, ficha na categoria da
//     etapa e push_league_and_billing ligado; o estado pertinente é:
//     opened/updated com etapa não cancelada, cancelled com etapa
//     cancelada, callup_published somente com etapa published e com o
//     titular na lista oficial (call_ups) da etapa. A chave do evento
//     também é conferida: league_stage_updated exige a revisão na chave
//     (qualquer revisão anterior válida da mesma etapa continua servindo),
//     e os demais tipos mantêm a chave sem revisão. Qualquer divergência
//     devolve ErrInscricaoInvalida sem rede, como nas demais revalidações.
//   - A fila é o ponto de entrada do push de liga: Enviar sem item da fila
//     (EntregaID/InstanteDaTentativa) recusa os quatro tipos antes do
//     transporte, mesmo com o formato válido — sem o item não existe o
//     vínculo titular×etapa que a revalidação acima exige. O envio com
//     vínculo real é o da fila, com os quatro tipos em cenário positivo.
//
// As mensagens de liga são montadas por JSON (a entrada que o provedor e o
// service worker enxergam), sem referenciar o nome do campo Go novo: antes
// de 4.2 a validação recusa os tipos (vermelho observável) e os cenários de
// treino/boas-vindas já passam como regressão. O transporte é o dublê
// existente (transporteFalso / provedor simulado), sem rede real.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

const etapaLigaPush41 = "5d8f2a1b-6c3e-4f7a-9b0c-2e4a6b8d0f12"

// mensagemLiga41 monta a Mensagem de liga pelo JSON do payload.
func mensagemLiga41(t *testing.T, tipo, etapaID string) push.Mensagem {
	t.Helper()

	carga := fmt.Sprintf(`{"type":%q,"league_stage_id":%q}`, tipo, etapaID)
	var mensagem push.Mensagem
	if err := json.Unmarshal([]byte(carga), &mensagem); err != nil {
		t.Fatalf("decodificar a mensagem de liga %s: %v", carga, err)
	}
	return mensagem
}

func jsonDaMensagem41(t *testing.T, mensagem push.Mensagem) string {
	t.Helper()

	corpo, err := json.Marshal(mensagem)
	if err != nil {
		t.Fatalf("serializar a mensagem: %v", err)
	}
	return string(corpo)
}

// atletaComPerfil41 cria a conta de atleta e a ficha com as duas
// preferências de push explícitas.
func atletaComPerfil41(
	t *testing.T, pool *pgxpool.Pool, email, categoria, status string, prefLiga, prefTreino bool,
) string {
	t.Helper()

	id := criarTitularPush(t, pool, email, "athlete", status)
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id,
  push_training_reminders, push_league_and_billing
)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3, $4, $5)`,
		id, email, categoria, prefTreino, prefLiga); err != nil {
		t.Fatalf("criar a ficha do push de liga: %v", err)
	}
	return id
}

// etapaPush41 grava uma etapa sintética no estado e revisão pedidos.
func etapaPush41(t *testing.T, pool *pgxpool.Pool, categoria, estado string, revisao int) string {
	t.Helper()

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO league_stages (
  category_id, league_name, title, starts_at, location,
  availability_deadline_at, publication_forecast_at, status, revision
)
VALUES ($1, 'Liga Gaúcha 2026', 'Etapa do Push',
        '2027-01-10T19:00:00Z'::timestamptz, 'Ginásio Siena',
        '2027-01-01T19:00:00Z'::timestamptz,
        '2027-01-05T19:00:00Z'::timestamptz, $2, $3)
RETURNING id::text`, categoria, estado, revisao).Scan(&id)
	if err != nil {
		t.Fatalf("criar a etapa sintética do push: %v", err)
	}
	return id
}

// textoPtr41 aponta item opcional da fila sintética.
func textoPtr41(valor string) *string {
	return &valor
}

// inserirEntrega41 grava um item já em sending (como o dreno o reserva).
// Sem etapa de liga, usa o formato atual da fila (treino ou boas-vindas), que
// já existe antes de 4.2; com etapa, exige a coluna de origem de liga.
func inserirEntrega41(
	t *testing.T, pool *pgxpool.Pool, inscricaoID, chave string, revisaoInscricao int,
	etapaID, treinoID, fase *string, status string,
) string {
	t.Helper()

	if status == "" {
		status = "sending"
	}
	var id string
	var err error
	if etapaID != nil {
		// A entrega de liga nasce ligada ao seu aviso, como a mutação a grava:
		// assim a revalidação vale tanto para quem lê a origem na própria
		// linha quanto para quem a resolve pelo aviso.
		var donoID, categoriaEtapa string
		err = pool.QueryRow(t.Context(), `
SELECT s.user_id::text, st.category_id
FROM push_subscriptions s
JOIN league_stages st ON st.id = $2::uuid
WHERE s.id = $1::uuid`, inscricaoID, *etapaID).Scan(&donoID, &categoriaEtapa)
		if err != nil {
			t.Fatalf("resolver o aviso da entrega de liga %q: %v", chave, err)
		}
		tipo := chave
		if indice := strings.Index(chave, ":"); indice > 0 {
			tipo = chave[:indice]
		}
		var notificacaoID string
		err = pool.QueryRow(t.Context(), `
INSERT INTO notifications (recipient_user_id, category_id, type, source_event_key, resource_id, title, body)
VALUES ($1::uuid, $2, $3, $4, $5, 'Aviso de liga sintético', 'Corpo do aviso de liga sintético')
RETURNING id::text`, donoID, categoriaEtapa, tipo, chave, *etapaID).Scan(&notificacaoID)
		if err != nil {
			t.Fatalf("gravar o aviso da entrega de liga %q: %v", chave, err)
		}
		err = pool.QueryRow(t.Context(), `
INSERT INTO push_deliveries (
  source_event_key, subscription_id, notification_id, training_id, phase, league_stage_id,
  status, subscription_revision, last_attempt_at
)
VALUES ($1, $2::uuid, $8::uuid, $3::uuid, $4, $5::uuid, $6, $7, now())
RETURNING id::text`,
			chave, inscricaoID, treinoID, fase, *etapaID, status, revisaoInscricao, notificacaoID).Scan(&id)
	} else {
		err = pool.QueryRow(t.Context(), `
INSERT INTO push_deliveries (
  source_event_key, subscription_id, training_id, phase,
  status, subscription_revision, last_attempt_at
)
VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, now())
RETURNING id::text`,
			chave, inscricaoID, treinoID, fase, status, revisaoInscricao).Scan(&id)
	}
	if err != nil {
		t.Fatalf("enfileirar a entrega sintética %q: %v", chave, err)
	}
	return id
}

// enviarDaFila41 chama o serviço como o dreno chama: mensagem com a entrega
// reservada e o instante da tentativa.
func enviarDaFila41(t *testing.T, a *ambienteDeServico, inscricaoID, entregaID string, mensagem push.Mensagem) push.Resultado {
	t.Helper()

	mensagem.EntregaID = entregaID
	mensagem.InstanteDaTentativa = time.Now().UTC()
	return a.servico.Enviar(t.Context(), inscricaoID, mensagem, time.Hour)
}

func chamadasDoTransporte41(a *ambienteDeServico) int {
	return len(a.transporte.registros())
}

func exigirRecusaSemTransporte41(t *testing.T, contexto string, resultado push.Resultado, chamadasAntes int, a *ambienteDeServico) {
	t.Helper()

	if !errors.Is(resultado.Erro, push.ErrInscricaoInvalida) {
		t.Errorf("%s: erro = %v, quer ErrInscricaoInvalida", contexto, resultado.Erro)
	}
	if chamadas := chamadasDoTransporte41(a); chamadas != chamadasAntes {
		t.Errorf("%s: transporte chamado %d vez(es) além do esperado (%d -> %d), quer nenhuma",
			contexto, chamadas-chamadasAntes, chamadasAntes, chamadas)
	}
}

func exigirEnvioLiga41(t *testing.T, contexto string, resultado push.Resultado, chamadasAntes int, a *ambienteDeServico, tipo, etapaID string) {
	t.Helper()

	if resultado.Erro != nil {
		t.Fatalf("%s: enviar da fila: erro = %v (status %d), quer sucesso", contexto, resultado.Erro, resultado.Status)
	}
	chamadas := a.transporte.registros()
	if len(chamadas) != chamadasAntes+1 {
		t.Fatalf("%s: transporte = %d chamadas, quer %d", contexto, len(chamadas), chamadasAntes+1)
	}
	ultima := chamadas[len(chamadas)-1]
	esperado := fmt.Sprintf(`{"type":%q,"league_stage_id":%q}`, tipo, etapaID)
	if obtido := jsonDaMensagem41(t, ultima.Mensagem); obtido != esperado {
		t.Errorf("%s: payload enviado = %s, quer %s", contexto, obtido, esperado)
	}
}

// TestMensagemLiga41ValidacaoESerializacao fixa o payload dos quatro tipos
// de liga e a exclusividade com training_id nos dois sentidos.
func TestMensagemLiga41ValidacaoESerializacao(t *testing.T) {
	etapa := etapaLigaPush41
	treino := "2b0f4b7e-8f6f-4d0b-b8a9-8f7f1f2a3c4d"

	validas := []struct {
		nome     string
		carga    string
		esperado string
	}{
		{"abertura", `{"type":"league_stage_opened","league_stage_id":"` + etapa + `"}`,
			`{"type":"league_stage_opened","league_stage_id":"` + etapa + `"}`},
		{"atualização", `{"type":"league_stage_updated","league_stage_id":"` + etapa + `"}`,
			`{"type":"league_stage_updated","league_stage_id":"` + etapa + `"}`},
		{"cancelamento", `{"type":"league_stage_cancelled","league_stage_id":"` + etapa + `"}`,
			`{"type":"league_stage_cancelled","league_stage_id":"` + etapa + `"}`},
		{"publicação", `{"type":"callup_published","league_stage_id":"` + etapa + `"}`,
			`{"type":"callup_published","league_stage_id":"` + etapa + `"}`},
		{"treino continua válido", `{"type":"training_reminder_24h","training_id":"` + treino + `"}`,
			`{"type":"training_reminder_24h","training_id":"` + treino + `"}`},
		{"aprovação continua válida", `{"type":"registration_approved"}`,
			`{"type":"registration_approved"}`},
	}
	for _, caso := range validas {
		t.Run("válida/"+caso.nome, func(t *testing.T) {
			var mensagem push.Mensagem
			if err := json.Unmarshal([]byte(caso.carga), &mensagem); err != nil {
				t.Fatalf("decodificar %s: %v", caso.carga, err)
			}
			if err := mensagem.Validar(); err != nil {
				t.Fatalf("Validar() de %s: %v", caso.carga, err)
			}
			if obtido := jsonDaMensagem41(t, mensagem); obtido != caso.esperado {
				t.Errorf("serialização = %s, quer %s (só type e o ID da origem)", obtido, caso.esperado)
			}
		})
	}

	invalidas := []struct {
		nome  string
		carga string
	}{
		{"liga sem etapa", `{"type":"league_stage_opened"}`},
		{"liga com etapa vazia", `{"type":"league_stage_opened","league_stage_id":""}`},
		{"liga com etapa não-UUID", `{"type":"callup_published","league_stage_id":"etapa-1"}`},
		{"liga com etapa truncada", `{"type":"league_stage_updated","league_stage_id":"5d8f2a1b-6c3e-4f7a-9b0c"}`},
		{"liga só com training_id", `{"type":"league_stage_opened","training_id":"` + treino + `"}`},
		{"liga com etapa e treino", `{"type":"league_stage_cancelled","league_stage_id":"` + etapa + `","training_id":"` + treino + `"}`},
		{"treino com etapa junto", `{"type":"training_reminder_5h","training_id":"` + treino + `","league_stage_id":"` + etapa + `"}`},
		{"aprovação com etapa", `{"type":"registration_approved","league_stage_id":"` + etapa + `"}`},
		{"tipo desconhecido com etapa", `{"type":"league_stage_aberta","league_stage_id":"` + etapa + `"}`},
	}
	for _, caso := range invalidas {
		t.Run("inválida/"+caso.nome, func(t *testing.T) {
			var mensagem push.Mensagem
			if err := json.Unmarshal([]byte(caso.carga), &mensagem); err != nil {
				t.Fatalf("decodificar %s: %v", caso.carga, err)
			}
			if err := mensagem.Validar(); !errors.Is(err, push.ErrMensagemInvalida) {
				t.Errorf("Validar() de %s = %v, quer ErrMensagemInvalida", caso.carga, err)
			}
		})
	}
}

// TestServicoLiga41RecusaLigaSemItemDeFilaAntesDoTransporte prova que a
// fila é o ponto de entrada do push de liga: sem EntregaID, os quatro tipos
// são recusados antes do transporte mesmo com o formato válido, titular
// ativo, ficha na categoria e preferência de liga ligada. Sem o item não
// há vínculo titular×etapa para revalidar conta, categoria, estado
// pertinente e preferência no envio; o envio com vínculo real é exercitado
// por TestServicoLiga41FilaRevalidaTitularCategoriaPreferenciaEEstado, com
// cenário positivo para cada um dos quatro tipos. O formato em si continua
// provado válido em TestMensagemLiga41ValidacaoESerializacao e o transporte
// VAPID isolado, em TestTransporteLiga41CifraPayloadSemExporClaro.
func TestServicoLiga41RecusaLigaSemItemDeFilaAntesDoTransporte(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))
	titular := atletaComPerfil41(t, a.pool, "push.liga.sem.fila@siena.invalid", "fem_base", "active", true, true)
	inscricao, _ := criarInscricaoPush(t, a.pool, titular, endpointPushDeTeste(t))

	antes := chamadasDoTransporte41(a)
	for _, tipo := range []string{"league_stage_opened", "league_stage_updated", "league_stage_cancelled", "callup_published"} {
		mensagem := mensagemLiga41(t, tipo, etapaLigaPush41)
		if err := mensagem.Validar(); err != nil {
			t.Errorf("formato de %q = %v, quer mensagem válida recusada só pela ausência da fila", tipo, err)
		}
		resultado := a.servico.Enviar(t.Context(), inscricao, mensagem, time.Hour)
		if resultado.Erro == nil {
			t.Errorf("enviar %q sem item de fila: erro = nil, quer recusa antes do transporte", tipo)
		}
	}
	if chamadas := chamadasDoTransporte41(a); chamadas != antes {
		t.Errorf("liga sem fila alcançou o transporte: %d chamadas, quer %d (nenhuma)", chamadas, antes)
	}

	// Formato inválido continua recusado como mensagem inválida, também sem
	// alcançar o transporte.
	for _, mensagem := range []push.Mensagem{
		mensagemLiga41(t, "league_stage_opened", ""),
		mensagemLiga41(t, "callup_published", "nao-e-uuid"),
	} {
		resultado := a.servico.Enviar(t.Context(), inscricao, mensagem, time.Hour)
		if !errors.Is(resultado.Erro, push.ErrMensagemInvalida) {
			t.Errorf("mensagem de liga inválida %+v: erro = %v, quer ErrMensagemInvalida", mensagem, resultado.Erro)
		}
	}
	if chamadas := chamadasDoTransporte41(a); chamadas != antes {
		t.Errorf("mensagem inválida alcançou o transporte: %d chamadas, quer %d", chamadas, antes)
	}
}

// cenarioLiga41 monta titular, ficha, inscrição e etapa de um cenário da
// fila e devolve os identificadores para enfileirar e enviar.
type cenarioLiga41 struct {
	atletaID     string
	inscricaoID  string
	revisaoInscr int
	endpoint     string
	etapaID      string
}

func novoCenarioLiga41(
	t *testing.T, a *ambienteDeServico, email, categoriaEtapa, categoriaFicha, statusEtapa string,
	prefLiga bool, revisaoEtapa int,
) cenarioLiga41 {
	t.Helper()

	atletaID := atletaComPerfil41(t, a.pool, email, categoriaFicha, "active", prefLiga, false)
	endpoint := endpointPushDeTeste(t)
	inscricaoID, revisaoInscr := criarInscricaoPush(t, a.pool, atletaID, endpoint)
	etapaID := etapaPush41(t, a.pool, categoriaEtapa, statusEtapa, revisaoEtapa)
	return cenarioLiga41{
		atletaID: atletaID, inscricaoID: inscricaoID, revisaoInscr: revisaoInscr,
		endpoint: endpoint, etapaID: etapaID,
	}
}

func (c cenarioLiga41) enfileirar(t *testing.T, a *ambienteDeServico, chave, status string) string {
	t.Helper()

	return inserirEntrega41(t, a.pool, c.inscricaoID, chave, c.revisaoInscr, textoPtr41(c.etapaID), nil, nil, status)
}

// inserirConvocacao grava o titular na lista oficial da etapa. A lista é
// escrita à mão aqui porque o cenário monta a etapa direto no banco, sem
// passar pela publicação do serviço de ligas.
func (c cenarioLiga41) inserirConvocacao(t *testing.T, a *ambienteDeServico) {
	t.Helper()

	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO call_ups (stage_id, athlete_id, position_group, published_at)
VALUES ($1::uuid, $2::uuid, 'setter', now())`, c.etapaID, c.atletaID); err != nil {
		t.Fatalf("inserir a convocação oficial do cenário: %v", err)
	}
}

// TestServicoLiga41FilaRevalidaTitularCategoriaPreferenciaEEstado roda a
// revalidação da fila de liga cenário a cenário (banco único, contas
// distintas), com as regressões de treino e boas-vindas no mesmo serviço.
func TestServicoLiga41FilaRevalidaTitularCategoriaPreferenciaEEstado(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))

	// --- Regressões que já passam antes de 4.2 ---------------------------

	t.Run("regressão treino 24h envia", func(t *testing.T) {
		atletaID := atletaComPerfil41(t, a.pool, "fila.liga.treino.ok@siena.invalid", "fem_base", "active", false, true)
		inscricao, revisao := criarInscricaoPush(t, a.pool, atletaID, endpointPushDeTeste(t))
		var treinoID string
		if err := a.pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ('fem_base', 'Treino da Fila', now() + interval '10 hours', 'Ginásio Siena')
RETURNING id::text`).Scan(&treinoID); err != nil {
			t.Fatalf("criar o treino da fila: %v", err)
		}
		entrega := inserirEntrega41(t, a.pool, inscricao, treinoID+":24h", revisao, nil, textoPtr41(treinoID), textoPtr41("24h"), "sending")
		var mensagem push.Mensagem
		if err := json.Unmarshal([]byte(`{"type":"training_reminder_24h","training_id":"`+treinoID+`"}`), &mensagem); err != nil {
			t.Fatalf("montar a mensagem de treino: %v", err)
		}
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, inscricao, entrega, mensagem)
		if resultado.Erro != nil {
			t.Fatalf("treino da fila: erro = %v, quer sucesso", resultado.Erro)
		}
		if chamadasDoTransporte41(a) != antes+1 {
			t.Errorf("treino da fila não chamou o transporte uma vez")
		}
	})

	t.Run("regressão treino sem opt-in é suprimido", func(t *testing.T) {
		atletaID := atletaComPerfil41(t, a.pool, "fila.liga.treino.sem.optin@siena.invalid", "fem_base", "active", true, false)
		inscricao, revisao := criarInscricaoPush(t, a.pool, atletaID, endpointPushDeTeste(t))
		var treinoID string
		if err := a.pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ('fem_base', 'Treino da Fila Sem Opt-in', now() + interval '10 hours', 'Ginásio Siena')
RETURNING id::text`).Scan(&treinoID); err != nil {
			t.Fatalf("criar o treino da fila: %v", err)
		}
		entrega := inserirEntrega41(t, a.pool, inscricao, treinoID+":24h", revisao, nil, textoPtr41(treinoID), textoPtr41("24h"), "sending")
		var mensagem push.Mensagem
		if err := json.Unmarshal([]byte(`{"type":"training_reminder_24h","training_id":"`+treinoID+`"}`), &mensagem); err != nil {
			t.Fatalf("montar a mensagem de treino: %v", err)
		}
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, inscricao, entrega, mensagem)
		exigirRecusaSemTransporte41(t, "treino sem opt-in", resultado, antes, a)
	})

	t.Run("regressão boas-vindas com consentimento envia", func(t *testing.T) {
		atletaID := atletaComPerfil41(t, a.pool, "fila.liga.bemvinda.ok@siena.invalid", "fem_base", "active", false, false)
		inscricao, revisao := criarInscricaoComConsentimento41(t, a, atletaID, true)
		chave := "registration_approved:" + atletaID + ":2"
		entrega := inserirEntrega41(t, a.pool, inscricao, chave, revisao, nil, nil, nil, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, inscricao, entrega, push.Mensagem{Tipo: "registration_approved"})
		if resultado.Erro != nil {
			t.Fatalf("boas-vindas da fila: erro = %v, quer sucesso", resultado.Erro)
		}
		if chamadasDoTransporte41(a) != antes+1 {
			t.Errorf("boas-vindas da fila não chamou o transporte uma vez")
		}
	})

	t.Run("regressão boas-vindas sem consentimento é suprimida", func(t *testing.T) {
		atletaID := atletaComPerfil41(t, a.pool, "fila.liga.bemvinda.sem.consentimento@siena.invalid", "fem_base", "active", true, true)
		inscricao, revisao := criarInscricaoComConsentimento41(t, a, atletaID, false)
		entrega := inserirEntrega41(t, a.pool, inscricao, "registration_approved:"+atletaID+":2", revisao, nil, nil, nil, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, inscricao, entrega, push.Mensagem{Tipo: "registration_approved"})
		exigirRecusaSemTransporte41(t, "boas-vindas sem consentimento", resultado, antes, a)
	})

	// --- Liga: envios válidos dos quatro tipos ---------------------------

	t.Run("liga abertura envia", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.abertura.ok@siena.invalid", "fem_base", "fem_base", "open_availability", true, 1)
		chave := "league_stage_opened:" + c.etapaID
		entrega := c.enfileirar(t, a, chave, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_opened", c.etapaID))
		exigirEnvioLiga41(t, "abertura da fila", resultado, antes, a, "league_stage_opened", c.etapaID)
	})

	t.Run("liga atualização envia", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.atualizacao.ok@siena.invalid", "fem_base", "fem_base", "open_availability", true, 3)
		chave := fmt.Sprintf("league_stage_updated:%s:3", c.etapaID)
		entrega := c.enfileirar(t, a, chave, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_updated", c.etapaID))
		exigirEnvioLiga41(t, "atualização da fila", resultado, antes, a, "league_stage_updated", c.etapaID)
	})

	t.Run("liga atualização de revisão anterior envia", func(t *testing.T) {
		// A etapa já está na revisão 5, mas a entrega é da revisão 2: a
		// revisão na chave só precisa existir para a mesma etapa; uma
		// atualização anterior ainda pertinente não é descartada por não
		// ser a revisão vigente.
		c := novoCenarioLiga41(t, a, "fila.liga.atualizacao.anterior.ok@siena.invalid", "fem_base", "fem_base", "open_availability", true, 5)
		chave := fmt.Sprintf("league_stage_updated:%s:2", c.etapaID)
		entrega := c.enfileirar(t, a, chave, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_updated", c.etapaID))
		exigirEnvioLiga41(t, "atualização de revisão anterior da fila", resultado, antes, a, "league_stage_updated", c.etapaID)
	})

	t.Run("liga publicação envia para o estado published", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.publicacao.ok@siena.invalid", "fem_base", "fem_base", "published", true, 3)
		c.inserirConvocacao(t, a)
		chave := "callup_published:" + c.etapaID
		entrega := c.enfileirar(t, a, chave, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "callup_published", c.etapaID))
		exigirEnvioLiga41(t, "publicação da fila", resultado, antes, a, "callup_published", c.etapaID)
	})

	t.Run("liga cancelamento envia para o estado cancelled", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.cancelamento.ok@siena.invalid", "fem_base", "fem_base", "cancelled", true, 2)
		chave := "league_stage_cancelled:" + c.etapaID
		entrega := c.enfileirar(t, a, chave, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_cancelled", c.etapaID))
		exigirEnvioLiga41(t, "cancelamento da fila", resultado, antes, a, "league_stage_cancelled", c.etapaID)
	})

	// --- Liga: supressões na revalidação ----------------------------------

	t.Run("liga preferência desligada suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.sem.preferencia@siena.invalid", "fem_base", "fem_base", "open_availability", false, 1)
		entrega := c.enfileirar(t, a, "league_stage_opened:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_opened", c.etapaID))
		exigirRecusaSemTransporte41(t, "liga sem preferência", resultado, antes, a)
	})

	t.Run("liga conta desativada suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.conta.inativa@siena.invalid", "fem_base", "fem_base", "published", true, 3)
		// A convocação oficial entra antes da desativação para isolar a
		// causa da supressão na conta, e não na pertinência à lista.
		c.inserirConvocacao(t, a)
		if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET status = 'pending_approval' WHERE id = $1::uuid`, c.atletaID); err != nil {
			t.Fatalf("desativar a conta do cenário: %v", err)
		}
		entrega := c.enfileirar(t, a, "callup_published:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "callup_published", c.etapaID))
		exigirRecusaSemTransporte41(t, "liga conta desativada", resultado, antes, a)
	})

	t.Run("liga categoria da ficha divergente suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.outra.categoria@siena.invalid", "fem_base", "masc_comp", "open_availability", true, 1)
		entrega := c.enfileirar(t, a, "league_stage_opened:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_opened", c.etapaID))
		exigirRecusaSemTransporte41(t, "liga outra categoria", resultado, antes, a)
	})

	t.Run("liga abertura com etapa cancelada suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.abertura.cancelada@siena.invalid", "fem_base", "fem_base", "cancelled", true, 2)
		entrega := c.enfileirar(t, a, "league_stage_opened:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_opened", c.etapaID))
		exigirRecusaSemTransporte41(t, "abertura cancelada", resultado, antes, a)
	})

	t.Run("liga publicação sem etapa publicada suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.publicacao.prematura@siena.invalid", "fem_base", "fem_base", "closed_waiting_list", true, 2)
		// A convocação existe mesmo com a etapa não publicada para isolar a
		// causa da supressão no estado, e não na pertinência à lista.
		c.inserirConvocacao(t, a)
		entrega := c.enfileirar(t, a, "callup_published:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "callup_published", c.etapaID))
		exigirRecusaSemTransporte41(t, "publicação prematura", resultado, antes, a)
	})

	t.Run("liga publicação para atleta elegível fora da lista suprime", func(t *testing.T) {
		// Conta ativa, categoria e preferência conferem e a etapa está
		// published, mas o titular não está em call_ups: a publicação é só
		// da lista oficial, então nada sai para ele.
		c := novoCenarioLiga41(t, a, "fila.liga.publicacao.fora.lista@siena.invalid", "fem_base", "fem_base", "published", true, 3)
		entrega := c.enfileirar(t, a, "callup_published:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "callup_published", c.etapaID))
		exigirRecusaSemTransporte41(t, "publicação fora da lista oficial", resultado, antes, a)
	})

	t.Run("liga atualização com chave sem revisão suprime", func(t *testing.T) {
		// A chave de uma atualização carrega a revisão resultante; sem ela
		// o item não prova qual alteração ele anuncia e é suprimido, mesmo
		// com etapa, categoria e preferência válidas.
		c := novoCenarioLiga41(t, a, "fila.liga.atualizacao.sem.revisao@siena.invalid", "fem_base", "fem_base", "open_availability", true, 4)
		entrega := c.enfileirar(t, a, "league_stage_updated:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_updated", c.etapaID))
		exigirRecusaSemTransporte41(t, "atualização sem revisão na chave", resultado, antes, a)
	})

	t.Run("liga cancelamento sem etapa cancelada suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.cancelamento.falso@siena.invalid", "fem_base", "fem_base", "open_availability", true, 1)
		entrega := c.enfileirar(t, a, "league_stage_cancelled:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_cancelled", c.etapaID))
		exigirRecusaSemTransporte41(t, "cancelamento falso", resultado, antes, a)
	})

	t.Run("liga entrega ainda pendente não envia", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.pendente@siena.invalid", "fem_base", "fem_base", "open_availability", true, 1)
		entrega := c.enfileirar(t, a, "league_stage_opened:"+c.etapaID, "pending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_opened", c.etapaID))
		exigirRecusaSemTransporte41(t, "entrega pendente", resultado, antes, a)
	})

	t.Run("liga revisão da inscrição divergente suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.revisao@siena.invalid", "fem_base", "fem_base", "open_availability", true, 1)
		entrega := inserirEntrega41(t, a.pool, c.inscricaoID, "league_stage_opened:"+c.etapaID,
			c.revisaoInscr+9, textoPtr41(c.etapaID), nil, nil, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_opened", c.etapaID))
		exigirRecusaSemTransporte41(t, "revisão divergente", resultado, antes, a)
	})

	// --- Origem explícita: formato de uma origem com mensagem de outra ----

	t.Run("origem entrega de boas-vindas com mensagem de liga suprime", func(t *testing.T) {
		atletaID := atletaComPerfil41(t, a.pool, "fila.liga.origem.bemvinda@siena.invalid", "fem_base", "active", true, false)
		inscricao, revisao := criarInscricaoComConsentimento41(t, a, atletaID, true)
		etapaID := etapaPush41(t, a.pool, "fem_base", "open_availability", 1)
		// Entrega sem treino, sem fase e sem liga: o formato histórico das
		// boas-vindas. Ela nunca pode sair como push de liga por engano.
		entrega := inserirEntrega41(t, a.pool, inscricao, "registration_approved:"+atletaID+":2", revisao, nil, nil, nil, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, inscricao, entrega, mensagemLiga41(t, "league_stage_opened", etapaID))
		exigirRecusaSemTransporte41(t, "boas-vindas como liga", resultado, antes, a)
	})

	t.Run("origem entrega de liga com mensagem de boas-vindas suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.origem.aprovacao@siena.invalid", "fem_base", "fem_base", "open_availability", true, 1)
		entrega := c.enfileirar(t, a, "league_stage_opened:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, push.Mensagem{Tipo: "registration_approved"})
		exigirRecusaSemTransporte41(t, "liga como boas-vindas", resultado, antes, a)
	})

	t.Run("origem entrega de liga com mensagem de treino suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.origem.treino@siena.invalid", "fem_base", "fem_base", "open_availability", true, 1)
		entrega := c.enfileirar(t, a, "league_stage_opened:"+c.etapaID, "sending")
		var mensagem push.Mensagem
		carga := fmt.Sprintf(`{"type":"training_reminder_24h","training_id":%q}`, etapaLigaPush41)
		if err := json.Unmarshal([]byte(carga), &mensagem); err != nil {
			t.Fatalf("montar a mensagem cruzada: %v", err)
		}
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagem)
		exigirRecusaSemTransporte41(t, "liga como treino", resultado, antes, a)
	})

	t.Run("origem etapa da mensagem divergente da entrega suprime", func(t *testing.T) {
		c := novoCenarioLiga41(t, a, "fila.liga.origem.etapa@siena.invalid", "fem_base", "fem_base", "open_availability", true, 1)
		outraEtapa := etapaPush41(t, a.pool, "fem_base", "open_availability", 1)
		entrega := c.enfileirar(t, a, "league_stage_opened:"+c.etapaID, "sending")
		antes := chamadasDoTransporte41(a)
		resultado := enviarDaFila41(t, a, c.inscricaoID, entrega, mensagemLiga41(t, "league_stage_opened", outraEtapa))
		exigirRecusaSemTransporte41(t, "etapa divergente", resultado, antes, a)
	})
}

// criarInscricaoComConsentimento41 grava uma inscrição com o consentimento
// de boas-vindas explícito, para os cenários de origem.
func criarInscricaoComConsentimento41(t *testing.T, a *ambienteDeServico, usuarioID string, consentimento bool) (string, int) {
	t.Helper()

	var (
		id      string
		revisao int
	)
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO push_subscriptions (
  user_id, installation_id, endpoint, p256dh, auth, welcome_consent
)
VALUES ($1::uuid, gen_random_uuid(),
        'https://fcm.googleapis.com/fcm/send/' || gen_random_uuid()::text,
        'p256dh-sintetico', 'auth-sintetico', $2)
RETURNING id::text, revision`, usuarioID, consentimento).Scan(&id, &revisao)
	if err != nil {
		t.Fatalf("criar a inscrição com consentimento: %v", err)
	}
	return id, revisao
}

// TestTransporteLiga41CifraPayloadSemExporClaro prova que o payload de liga
// trafega cifrado como os demais: tipo e ID da etapa nunca aparecem em claro
// no corpo enviado ao provedor simulado.
func TestTransporteLiga41CifraPayloadSemExporClaro(t *testing.T) {
	p := novoProvedorPushSimulado(t, http.StatusCreated)
	transporte := novoTransporteDeTeste(t, p, provedorDeTeste)

	mensagem := mensagemLiga41(t, "callup_published", etapaLigaPush41)
	resultado := transporte.Enviar(context.Background(), destinoDeTeste(t), mensagem, 20*time.Minute)
	if resultado.Erro != nil {
		t.Fatalf("transporte de liga: erro = %v (status %d), quer sucesso", resultado.Erro, resultado.Status)
	}
	pedidos := p.pedidosRegistrados()
	if len(pedidos) != 1 {
		t.Fatalf("provedor recebeu %d pedidos, quer 1", len(pedidos))
	}
	for _, claro := range []string{"callup_published", etapaLigaPush41} {
		if bytes.Contains(pedidos[0].Corpo, []byte(claro)) {
			t.Errorf("o corpo cifrado expôs %q em claro", claro)
		}
	}
	if codificacao := pedidos[0].Cabecalhos.Get("Content-Encoding"); codificacao != "aes128gcm" {
		t.Errorf("Content-Encoding = %q, quer aes128gcm", codificacao)
	}
}
