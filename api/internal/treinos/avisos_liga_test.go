package treinos

// Testes do dreno da fila compartilhada para os avisos de liga (Change 5,
// tarefa 4.1; design, decisão 5 e spec web-push de ligas-e-convocacao). As
// entregas de liga nascem das mutações reais do serviço de ligas (Criar,
// Cancelar, Publicar) sobre a mesma fila push_deliveries que o executor já
// drena para treinos e boas-vindas; nenhum item de liga é forjado à mão.
//
// CONTRATO CONGELADO PARA 4.2 NO DRENO
//
//   - Item de liga (origem explícita league_stage_id na fila) vira mensagem
//     do tipo do seu evento (league_stage_opened, league_stage_updated,
//     league_stage_cancelled, callup_published) com league_stage_id =
//     etapa; nunca registration_approved nem lembrete de treino.
//   - Antes da rede, o dreno revalida pelo serviço de push: inscrição na
//     revisão capturada, titular atleta ativo, ficha na categoria atual da
//     etapa e push_league_and_billing ligado no instante do envio, além do
//     estado pertinente da etapa (callup só com published; cancelled só com
//     cancelled; opened/updated nunca com cancelled). Falha encerra o item
//     como failed sem chamar o provedor; a central (A21) já gravada na
//     mutação não é tocada.
//   - Treino (training_id+phase) e boas-vindas (sem origem) seguem com os
//     payloads de hoje na mesma passagem do dreno.
//
// O vermelho esperado antes de 4.2: as mutações de liga ainda não enfileiram
// nada, então o dreno não chama o provedor para a etapa — e, se chamado com
// um item sem treino, hoje o tratamento é o das boas-vindas. Os cenários de
// treino e boas-vindas da terceira parte já passam como regressão. O
// provedor é o dublê existente, sem rede real.

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

// criarAtletaLiga41 cria atleta ativo da categoria com a preferência de
// liga/cobranças pedida (a de treinos desligada) e uma inscrição ativa.
func (a *ambienteDeLembretes) criarAtletaLiga41(
	t *testing.T, email, categoria string, prefLiga bool,
) (atletaID, inscricaoID, endpoint string, revisao int) {
	t.Helper()

	atletaID = a.criarAtleta(t, email, categoria, false)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles SET push_league_and_billing = $2 WHERE user_id = $1::uuid`,
		atletaID, prefLiga); err != nil {
		t.Fatalf("ligar a preferência de liga de %q: %v", email, err)
	}
	inscricaoID, revisao, endpoint = a.criarInscricao(t, atletaID)
	return atletaID, inscricaoID, endpoint, revisao
}

func servicoLigas41(a *ambienteDeLembretes) *ligas.Servico {
	// Relógio real do processo: as fixtures usam instantes relativos a
	// time.Now, como os demais testes deste arquivo.
	return ligas.NovoServico(a.pool)
}

func vagasLiga41() map[string]int {
	return map[string]int{
		"setter":         2,
		"outside_hitter": 2,
		"middle_blocker": 1,
		"opposite":       1,
		"libero":         1,
		"unassigned":     1,
	}
}

func escritaLiga41(base time.Time) ligas.Escrita {
	return ligas.Escrita{
		Categoria:            "fem_base",
		Liga:                 "Liga Gaúcha 2026",
		Titulo:               "Etapa do Dreno de Liga",
		Inicio:               base.Add(7 * 24 * time.Hour),
		Local:                "Ginásio Siena",
		PrazoDisponibilidade: base.Add(3 * 24 * time.Hour),
		PrevisaoPublicacao:   base.Add(5 * 24 * time.Hour),
		Vagas:                vagasLiga41(),
	}
}

// inserirEtapaFechadaLiga41 grava direto uma etapa encerrada (revisão 2),
// como a publicação a encontra, sem passar pela abertura — assim a fila só
// ganha os itens de publicação, objeto destes cenários.
func inserirEtapaFechadaLiga41(t *testing.T, a *ambienteDeLembretes) string {
	t.Helper()

	base := time.Now().UTC().Truncate(time.Second)
	var id string
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO league_stages (
  category_id, league_name, title, starts_at, location,
  availability_deadline_at, publication_forecast_at, status, revision
)
VALUES ('fem_base', 'Liga Gaúcha 2026', 'Etapa Fechada do Dreno', $1, 'Ginásio Siena',
        $2, $3, 'closed_waiting_list', 2)
RETURNING id::text`,
		base.Add(48*time.Hour), base.Add(-2*time.Hour), base.Add(-time.Hour)).Scan(&id)
	if err != nil {
		t.Fatalf("inserir a etapa fechada do dreno: %v", err)
	}
	for grupo, vagas := range vagasLiga41() {
		if _, err := a.pool.Exec(t.Context(), `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ($1::uuid, $2, $3)`, id, grupo, vagas); err != nil {
			t.Fatalf("inserir as vagas do grupo %q: %v", grupo, err)
		}
	}
	return id
}

func publicarEtapaLiga41(
	t *testing.T, a *ambienteDeLembretes, adminID, etapaID string, convocados []ligas.Selecionado,
) ligas.ListaPublicada {
	t.Helper()

	lista, err := servicoLigas41(a).Publicar(t.Context(), adminID, 1, etapaID, ligas.PedidoDePublicacao{
		Convocados: convocados,
		Revisao:    2,
	})
	if err != nil {
		t.Fatalf("publicar a etapa do dreno: %v", err)
	}
	return lista
}

func disponibilidadeLiga41(t *testing.T, a *ambienteDeLembretes, etapaID, atletaID string) {
	t.Helper()

	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available, revision)
VALUES ($1::uuid, $2::uuid, true, 1)`, etapaID, atletaID); err != nil {
		t.Fatalf("gravar a disponibilidade do dreno: %v", err)
	}
}

// payloadDoDreno41 é a leitura do JSON que o provedor receberia, sem
// depender do nome do campo Go da etapa na Mensagem.
type payloadDoDreno41 struct {
	Tipo      string `json:"type"`
	TreinoID  string `json:"training_id"`
	EtapaID   string `json:"league_stage_id"`
}

func payloadsDoDreno41(t *testing.T, chamadas []chamadaAoProvedor) []payloadDoDreno41 {
	t.Helper()

	payloads := make([]payloadDoDreno41, 0, len(chamadas))
	for _, chamada := range chamadas {
		corpo, err := json.Marshal(chamada.Mensagem)
		if err != nil {
			t.Fatalf("serializar a mensagem drenada: %v", err)
		}
		var payload payloadDoDreno41
		if err := json.Unmarshal(corpo, &payload); err != nil {
			t.Fatalf("ler o payload drenado %s: %v", corpo, err)
		}
		payloads = append(payloads, payload)
	}
	return payloads
}

func chamadasDoEndpoint41(chamadas []chamadaAoProvedor, endpoint string) []chamadaAoProvedor {
	selecionadas := make([]chamadaAoProvedor, 0)
	for _, chamada := range chamadas {
		if chamada.Destino.Endpoint == endpoint {
			selecionadas = append(selecionadas, chamada)
		}
	}
	return selecionadas
}

func exigirUmaChamadaLiga41(t *testing.T, contexto string, chamadas []chamadaAoProvedor, endpoint, tipo, etapaID string) {
	t.Helper()

	doAtleta := chamadasDoEndpoint41(chamadas, endpoint)
	if len(doAtleta) != 1 {
		t.Fatalf("%s: chamadas para o atleta = %d, quer exatamente 1", contexto, len(doAtleta))
	}
	payloads := payloadsDoDreno41(t, doAtleta)
	payload := payloads[0]
	if payload.Tipo != tipo {
		t.Errorf("%s: type enviado = %q, quer %q", contexto, payload.Tipo, tipo)
	}
	if payload.EtapaID != etapaID {
		t.Errorf("%s: league_stage_id enviado = %q, quer a etapa %q", contexto, payload.EtapaID, etapaID)
	}
	if payload.TreinoID != "" {
		t.Errorf("%s: push de liga carregou training_id %q", contexto, payload.TreinoID)
	}
}

func contarAvisosLiga41(t *testing.T, a *ambienteDeLembretes, tipo, etapaID string) int {
	t.Helper()
	return a.contar(t, `
SELECT count(*) FROM notifications
WHERE type = $1 AND resource_id = $2`, tipo, etapaID)
}

// TestCicloLiga41DrenaAberturaSomenteParaOptInDeLiga cobre o caminho feliz
// do dreno: a abertura enfileirada na criação sai uma vez, só para a
// inscrição com preferência de liga, e a repetição da passagem não reenvia.
func TestCicloLiga41DrenaAberturaSomenteParaOptInDeLiga(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	adminID := a.criarUsuario(t, "dreno.liga.admin@siena.invalid", "admin", "active")

	_, _, endpointComPush, _ := a.criarAtletaLiga41(t, "dreno.liga.com.push@siena.invalid", "fem_base", true)
	_, _, endpointSemPush, _ := a.criarAtletaLiga41(t, "dreno.liga.sem.push@siena.invalid", "fem_base", false)
	_, _, endpointOutra, _ := a.criarAtletaLiga41(t, "dreno.liga.outra@siena.invalid", "masc_comp", true)

	criada, err := servicoLigas41(a).Criar(t.Context(), adminID, 1, escritaLiga41(agora))
	if err != nil {
		t.Fatalf("criar a etapa do dreno: %v", err)
	}

	resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() da abertura de liga: %v", err)
	}
	if resumo.Enviados != 1 || resumo.Falhas != 0 || resumo.Indeterminados != 0 {
		t.Errorf("resumo do dreno da abertura = %+v, quer {Enviados:1 Falhas:0 Indeterminados:0}", resumo)
	}

	chamadas := a.provedor.registros()
	if len(chamadas) != 1 {
		t.Fatalf("chamadas ao provedor = %d, quer 1 (só o opt-in de liga da categoria)", len(chamadas))
	}
	exigirUmaChamadaLiga41(t, "abertura drenada", chamadas, endpointComPush, "league_stage_opened", criada.ID)
	if total := len(chamadasDoEndpoint41(chamadas, endpointSemPush)); total != 0 {
		t.Errorf("atleta sem preferência de liga recebeu %d push(es)", total)
	}
	if total := len(chamadasDoEndpoint41(chamadas, endpointOutra)); total != 0 {
		t.Errorf("atleta de outra categoria recebeu %d push(es)", total)
	}
	if total := contarAvisosLiga41(t, a, "league_stage_opened", criada.ID); total != 2 {
		t.Errorf("avisos de abertura na central = %d, quer 2 (com e sem opt-in)", total)
	}

	// A segunda passagem não reenvia o item já concluído.
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err != nil {
		t.Fatalf("ExecutarCiclo() repetido da liga: %v", err)
	}
	if total := len(a.provedor.registros()); total != 1 {
		t.Errorf("chamadas após a repetição = %d, quer 1", total)
	}
}

// TestCicloLiga41RevalidaPreferênciaCategoriaContaEEstadoNoDreno cobre o
// intervalo entre a mutação (que grava aviso e fila) e a passagem do dreno:
// cada mudança de preferência, categoria, conta ou estado pertinente nesse
// intervalo suprime o push sem apagar o aviso já publicado.
func TestCicloLiga41RevalidaPreferênciaCategoriaContaEEstadoNoDreno(t *testing.T) {
	casos := []struct {
		nome string
		// preparar roda depois da mutação que enfileira e antes do dreno.
		preparar    func(t *testing.T, a *ambienteDeLembretes, atletaID, etapaID string)
		enfileirar  func(t *testing.T, a *ambienteDeLembretes, adminID, atletaID string) (etapaID string)
		tipoAviso   string
		esperados   []string // tipos que o provedor deve receber, em qualquer ordem
		falhas      int
	}{
		{
			nome: "convocado desliga a preferência de liga antes do envio",
			enfileirar: func(t *testing.T, a *ambienteDeLembretes, adminID, atletaID string) string {
				etapaID := inserirEtapaFechadaLiga41(t, a)
				disponibilidadeLiga41(t, a, etapaID, atletaID)
				publicarEtapaLiga41(t, a, adminID, etapaID, []ligas.Selecionado{{AtletaID: atletaID, Grupo: "setter"}})
				return etapaID
			},
			preparar: func(t *testing.T, a *ambienteDeLembretes, atletaID, _ string) {
				if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles SET push_league_and_billing = false WHERE user_id = $1::uuid`, atletaID); err != nil {
					t.Fatalf("desligar a preferência de liga: %v", err)
				}
			},
			tipoAviso:  "callup_published",
			esperados:  nil,
			falhas:     1,
		},
		{
			nome: "categoria da ficha muda antes do envio da abertura",
			enfileirar: func(t *testing.T, a *ambienteDeLembretes, adminID, _ string) string {
				agora := time.Now().UTC().Truncate(time.Second)
				criada, err := servicoLigas41(a).Criar(t.Context(), adminID, 1, escritaLiga41(agora))
				if err != nil {
					t.Fatalf("criar a etapa da revalidação: %v", err)
				}
				return criada.ID
			},
			preparar: func(t *testing.T, a *ambienteDeLembretes, atletaID, _ string) {
				if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles SET category_id = 'masc_base' WHERE user_id = $1::uuid`, atletaID); err != nil {
					t.Fatalf("mudar a categoria da ficha: %v", err)
				}
			},
			tipoAviso: "league_stage_opened",
			esperados: nil,
			falhas:    1,
		},
		{
			nome: "conta é desativada antes do envio da abertura",
			enfileirar: func(t *testing.T, a *ambienteDeLembretes, adminID, _ string) string {
				agora := time.Now().UTC().Truncate(time.Second)
				criada, err := servicoLigas41(a).Criar(t.Context(), adminID, 1, escritaLiga41(agora))
				if err != nil {
					t.Fatalf("criar a etapa da revalidação: %v", err)
				}
				return criada.ID
			},
			preparar: func(t *testing.T, a *ambienteDeLembretes, atletaID, _ string) {
				if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET status = 'pending_approval' WHERE id = $1::uuid`, atletaID); err != nil {
					t.Fatalf("desativar a conta: %v", err)
				}
			},
			tipoAviso: "league_stage_opened",
			esperados: nil,
			falhas:    1,
		},
		{
			nome: "etapa cancelada antes do dreno suprime a abertura e envia o cancelamento",
			enfileirar: func(t *testing.T, a *ambienteDeLembretes, adminID, _ string) string {
				agora := time.Now().UTC().Truncate(time.Second)
				criada, err := servicoLigas41(a).Criar(t.Context(), adminID, 1, escritaLiga41(agora))
				if err != nil {
					t.Fatalf("criar a etapa da revalidação: %v", err)
				}
				if _, err := servicoLigas41(a).Cancelar(t.Context(), adminID, 1, criada.ID, criada.Revisao); err != nil {
					t.Fatalf("cancelar a etapa da revalidação: %v", err)
				}
				return criada.ID
			},
			preparar:  func(*testing.T, *ambienteDeLembretes, string, string) {},
			tipoAviso: "league_stage_cancelled",
			esperados: []string{"league_stage_cancelled"},
			falhas:    1, // a abertura enfileirada é suprimida pelo novo estado
		},
		{
			nome: "publicação seguida de cancelamento suprime o push de convocação",
			enfileirar: func(t *testing.T, a *ambienteDeLembretes, adminID, atletaID string) string {
				etapaID := inserirEtapaFechadaLiga41(t, a)
				disponibilidadeLiga41(t, a, etapaID, atletaID)
				lista := publicarEtapaLiga41(t, a, adminID, etapaID, []ligas.Selecionado{{AtletaID: atletaID, Grupo: "setter"}})
				if _, err := servicoLigas41(a).Cancelar(t.Context(), adminID, 1, etapaID, lista.Etapa.Revisao); err != nil {
					t.Fatalf("cancelar a etapa publicada: %v", err)
				}
				return etapaID
			},
			preparar:  func(*testing.T, *ambienteDeLembretes, string, string) {},
			tipoAviso: "league_stage_cancelled",
			esperados: []string{"league_stage_cancelled"},
			falhas:    1, // o callup_published enfileirado perde o estado published
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			a := novoAmbienteDeLembretes(t)
			agora := time.Now().UTC().Truncate(time.Second)
			adminID := a.criarUsuario(t, "dreno.liga.revalida.admin@siena.invalid", "admin", "active")
			atletaID, _, endpoint, _ := a.criarAtletaLiga41(t, "dreno.liga.revalida.atleta@siena.invalid", "fem_base", true)

			etapaID := caso.enfileirar(t, a, adminID, atletaID)

			// O aviso já existe na central antes de qualquer mudança: a
			// supressão no dreno nunca o apaga.
			if total := contarAvisosLiga41(t, a, "callup_published", etapaID); caso.tipoAviso == "callup_published" && total != 1 {
				t.Fatalf("aviso de publicação antes do dreno = %d, quer 1", total)
			}

			caso.preparar(t, a, atletaID, etapaID)

			resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
			if err != nil {
				t.Fatalf("ExecutarCiclo() da revalidação: %v", err)
			}
			if resumo.Falhas != caso.falhas {
				t.Errorf("resumo = %+v, quer %d falha(s) de revalidação", resumo, caso.falhas)
			}
			if resumo.Enviados != len(caso.esperados) {
				t.Errorf("resumo = %+v, quer %d envio(s)", resumo, len(caso.esperados))
			}

			chamadas := chamadasDoEndpoint41(a.provedor.registros(), endpoint)
			payloads := payloadsDoDreno41(t, chamadas)
			if len(payloads) != len(caso.esperados) {
				t.Fatalf("pushes recebidos = %+v, quer tipos %v", payloads, caso.esperados)
			}
			recebidos := make(map[string]bool, len(payloads))
			for _, payload := range payloads {
				recebidos[payload.Tipo] = true
				if payload.EtapaID != etapaID {
					t.Errorf("push %q com league_stage_id %q, quer %q", payload.Tipo, payload.EtapaID, etapaID)
				}
				if payload.TreinoID != "" {
					t.Errorf("push de liga carregou training_id %q", payload.TreinoID)
				}
			}
			for _, tipo := range caso.esperados {
				if !recebidos[tipo] {
					t.Errorf("push esperado %q ausente em %+v", tipo, payloads)
				}
			}
			for _, tipo := range []string{"league_stage_opened", "callup_published", "registration_approved"} {
				presente := recebidos[tipo]
				esperado := false
				for _, e := range caso.esperados {
					esperado = esperado || e == tipo
				}
				if presente != esperado {
					t.Errorf("push %q presente = %v, quer %v", tipo, presente, esperado)
				}
			}

			// A central preserva os avisos do evento principal do cenário.
			if total := contarAvisosLiga41(t, a, caso.tipoAviso, etapaID); total != 1 {
				t.Errorf("aviso %q após o dreno = %d, quer 1 preservado", caso.tipoAviso, total)
			}
		})
	}
}

// TestCicloLiga41OrigensDistintasNaMesmaPassagem drena, numa só passagem, um
// lembrete de treino, umas boas-vindas e uma abertura de liga para atletas
// distintos: cada inscrição recebe exatamente o payload da sua origem.
func TestCicloLiga41OrigensDistintasNaMesmaPassagem(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Now().UTC().Truncate(time.Second)
	adminID := a.criarUsuario(t, "dreno.origens.admin@siena.invalid", "admin", "active")

	// Atleta da liga: ativo, preferência de liga ligada, a de treino não.
	_, _, endpointLiga, _ := a.criarAtletaLiga41(t, "dreno.origens.liga@siena.invalid", "fem_base", true)

	// Atleta do treino: ativo, só a preferência de treinos ligada.
	atletaTreino := a.criarAtleta(t, "dreno.origens.treino@siena.invalid", "fem_base", true)
	_, _, endpointTreino := a.criarInscricao(t, atletaTreino)
	treinoID := a.criarTreino(t, "fem_base", agora.Add(10*time.Hour))

	// Atleta das boas-vindas: ainda pendente na abertura da etapa (não entra
	// na audiência de liga), com instalação que consentiu a aprovação.
	atletaBemVinda := a.criarUsuario(t, "dreno.origens.bemvinda@siena.invalid", "athlete", "pending_approval")
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id, push_league_and_billing
)
VALUES ($1::uuid, 'Atleta das Boas-Vindas do Dreno', '1998-03-14'::date, 'Levantadora', 'fem_base', true)`, atletaBemVinda); err != nil {
		t.Fatalf("criar a ficha das boas-vindas do dreno: %v", err)
	}
	var endpointBemVinda string
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO push_subscriptions (
  user_id, installation_id, endpoint, p256dh, auth, welcome_consent
)
VALUES ($1::uuid, gen_random_uuid(),
        'https://fcm.googleapis.com/fcm/send/' || gen_random_uuid()::text,
        'p256dh-sintetico', 'auth-sintetico', true)
RETURNING endpoint`, atletaBemVinda).Scan(&endpointBemVinda)
	if err != nil {
		t.Fatalf("criar a inscrição das boas-vindas do dreno: %v", err)
	}

	// A abertura enfileira a liga antes da aprovação existir.
	criada, err := servicoLigas41(a).Criar(t.Context(), adminID, 1, escritaLiga41(agora))
	if err != nil {
		t.Fatalf("criar a etapa das origens: %v", err)
	}

	// A aprovação enfileira as boas-vindas no formato sem origem.
	if _, err := cadastro.NovoServico(a.pool).Aprovar(t.Context(), adminID, 1, atletaBemVinda, 1); err != nil {
		t.Fatalf("aprovar o atleta das boas-vindas: %v", err)
	}

	resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() das origens: %v", err)
	}
	if resumo.Enviados != 3 || resumo.Falhas != 0 {
		t.Errorf("resumo das origens = %+v, quer {Enviados:3 Falhas:0}", resumo)
	}

	chamadas := a.provedor.registros()
	if len(chamadas) != 3 {
		t.Fatalf("chamadas ao provedor = %d, quer 3 (uma de cada origem)\n%+v", len(chamadas), payloadsDoDreno41(t, chamadas))
	}

	exigirUmaChamadaLiga41(t, "origem/liga", chamadas, endpointLiga, "league_stage_opened", criada.ID)

	doTreino := chamadasDoEndpoint41(chamadas, endpointTreino)
	if len(doTreino) != 1 {
		t.Fatalf("chamadas do atleta de treino = %d, quer 1", len(doTreino))
	}
	payloadTreino := payloadsDoDreno41(t, doTreino)[0]
	if payloadTreino.Tipo != "training_reminder_24h" || payloadTreino.TreinoID != treinoID {
		t.Errorf("payload do treino = %+v, quer training_reminder_24h do treino %q", payloadTreino, treinoID)
	}
	if payloadTreino.EtapaID != "" {
		t.Errorf("payload do treino carregou league_stage_id %q", payloadTreino.EtapaID)
	}

	doBemVinda := chamadasDoEndpoint41(chamadas, endpointBemVinda)
	if len(doBemVinda) != 1 {
		t.Fatalf("chamadas do atleta de boas-vindas = %d, quer 1", len(doBemVinda))
	}
	payloadBemVinda := payloadsDoDreno41(t, doBemVinda)[0]
	if payloadBemVinda.Tipo != "registration_approved" {
		t.Errorf("payload das boas-vindas = %+v, quer registration_approved (nunca liga)", payloadBemVinda)
	}
	if payloadBemVinda.EtapaID != "" || payloadBemVinda.TreinoID != "" {
		t.Errorf("payload das boas-vindas carregou origem alheia: %+v", payloadBemVinda)
	}

}
