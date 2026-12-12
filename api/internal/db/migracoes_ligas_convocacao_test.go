package db_test

// TestMigracoesLigasEConvocacao cobre a tarefa 1.1 da Change 5 e fixa o
// contrato de esquema do item "Banco e ciclo" do design: etapas por
// categoria, disponibilidade, vagas por grupo e lista de convocados. Os
// cenários usam os bancos descartáveis de dbtest e falham enquanto as
// tabelas não existirem; não dependem de símbolos Go da implementação, só
// do esquema PostgreSQL. Regras de API (autorização, prazo efetivo, vagas
// na publicação) ficam para as tarefas 2.x/3.x.
//
// CONTRATO DE ESQUEMA PARA A TAREFA 1.2
//
// A migração da tarefa 1.2 é exatamente
// 20261211220000_ligas_e_convocacao.sql: acima da última migração de
// produção da Change 4 (20261208130200) e abaixo de 20280101000000 (a
// fixture posterior dos testes). Migrações de outras changes com timestamp
// posterior à base não fazem parte da 1.2 nem são tratadas como dela: os
// cenários históricos isolam o conjunto base + essa migração (+ fixture no
// overlay). Nenhuma migração desta
// Change altera tabela publicada: só cria as quatro tabelas novas abaixo,
// usando text+CHECK no lugar de enums e uuid com gen_random_uuid() como na
// base. O Down remove exatamente o que o Up criou (filhos antes do pai).
//
// league_stages
//   id uuid PK default gen_random_uuid(); category_id text NOT NULL
//   REFERENCES categories(id) (sem cascata: apagar categoria com etapa
//   falha, como em training_sessions); league_name text NOT NULL CHECK
//   btrim<>''; title text NOT NULL CHECK btrim<>''; starts_at timestamptz
//   NOT NULL; location text NOT NULL CHECK btrim<>''; availability_deadline_at
//   timestamptz NOT NULL; publication_forecast_at timestamptz NOT NULL;
//   status text NOT NULL default 'open_availability' CHECK IN
//   ('open_availability','closed_waiting_list','published','cancelled');
//   revision integer NOT NULL default 1 CHECK >0; published_at timestamptz;
//   cancelled_at timestamptz; created_at/updated_at timestamptz NOT NULL
//   default now(). CHECK estrito de ordem cronológica:
//   availability_deadline_at < publication_forecast_at < starts_at.
//   Índice (category_id, starts_at, id) para os próximos eventos da
//   categoria e índice (availability_deadline_at, id) parcial
//   WHERE status='open_availability' para encerrar etapas vencidas.
//
// stage_availabilities
//   stage_id uuid NOT NULL REFERENCES league_stages(id) ON DELETE CASCADE;
//   athlete_id uuid NOT NULL REFERENCES athlete_profiles(user_id) ON DELETE
//   CASCADE; available boolean NOT NULL; revision integer NOT NULL default 1
//   CHECK >0; updated_at timestamptz NOT NULL default now(). PRIMARY KEY
//   (stage_id, athlete_id): uma única resposta por etapa e atleta.
//
// league_stage_position_slots
//   stage_id uuid NOT NULL REFERENCES league_stages(id) ON DELETE CASCADE;
//   position_group text NOT NULL CHECK IN ('setter','outside_hitter',
//   'middle_blocker','opposite','libero','unassigned'); vacancies integer
//   NOT NULL CHECK >=0. PRIMARY KEY (stage_id, position_group): no máximo
//   uma linha por grupo em cada etapa; zero vaga é válida.
//
// call_ups
//   stage_id uuid NOT NULL REFERENCES league_stages(id) ON DELETE CASCADE;
//   athlete_id uuid NOT NULL REFERENCES athlete_profiles(user_id) ON DELETE
//   CASCADE; position_group text NOT NULL CHECK IN (mesmos seis grupos),
//   guardando o grupo no momento da publicação; published_at timestamptz
//   NOT NULL default now(). PRIMARY KEY (stage_id, athlete_id): um atleta
//   aparece uma única vez na lista de cada etapa.
//
// Grupo válido é o CHECK de catálogo nas duas tabelas; não há FK composta
// de call_ups para as vagas — existência da linha de vagas e contagem de
// vagas são revalidadas pela publicação na tarefa 3.2.

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
)

const (
	// nomeMigracaoLigas é a identidade fixa da migração da tarefa 1.2.
	// Qualquer outra versão posterior à base pertence a outra change e não
	// é revertida, apagada ou contada como a migração de ligas.
	nomeMigracaoLigas = "20261211220000_ligas_e_convocacao.sql"
	// versaoMigracaoLigas é a versão goose de nomeMigracaoLigas.
	versaoMigracaoLigas int64 = 20261211220000
	// versaoFixturePosteriorLigas é a migração sintética embutida pelo
	// harness de overlay, como se uma migração independente posterior já
	// estivesse aplicada.
	versaoFixturePosteriorLigas int64 = 20280101000000
	// nomeFixturePosteriorLigas é o arquivo da fixture em
	// testdata/migracoes_fixture, sobreposto ao //go:embed pelo overlay.
	nomeFixturePosteriorLigas = "20280101000000_fixture_posterior_ligas.sql"
	// variavelFixtureLigas marca a execução interna do overlay, a única que
	// enxerga a fixture embutida.
	variavelFixtureLigas = "SIENA_MIGRACOES_LIGAS_FIXTURE"
)

// migracoesPublicadasAteChange4 são as migrações que a Change 5 encontra no
// banco de quem já passou pelas Changes 2, 3 e 4.
var migracoesPublicadasAteChange4 = []string{
	"0001_categories.sql",
	"20261207120000_users.sql",
	"20261207120100_athlete_profiles.sql",
	"20261207120200_sessions.sql",
	"20261207130000_login_limits.sql",
	"20261207140000_google_flows.sql",
	"20261207150000_cadastro_receipts.sql",
	"20261207160000_cadastro_decisions.sql",
	"20261207170000_cadastro_rejection_actions.sql",
	"20261207180000_password_recovery.sql",
	"20261207190000_cadastro_receipts_versao.sql",
	"20261208120000_perfil_contato_e_preferencias.sql",
	"20261208120100_category_staff.sql",
	"20261208120200_notifications.sql",
	"20261208130000_treinos.sql",
	"20261208130100_push_subscriptions.sql",
	"20261208130200_lembretes_e_entregas.sql",
}

// tabelasDaChange5 é o contrato de tabelas novas da Change 5. A ordem abaixo
// é a de criação: disponíveis, vagas e convocados dependem da etapa.
var tabelasDaChange5 = []string{
	"league_stages",
	"stage_availabilities",
	"league_stage_position_slots",
	"call_ups",
}

// tabelasDaChange5EmOrdemDeRemocao respeita as dependências das FKs para
// simular a lacuna do harness fora de ordem.
var tabelasDaChange5EmOrdemDeRemocao = []string{
	"call_ups",
	"stage_availabilities",
	"league_stage_position_slots",
	"league_stages",
}

// gruposValidosDeLiga são os grupos estáveis de posição do design. O grupo
// gravado na convocação é um destes slugs, nunca o rótulo em português.
var gruposValidosDeLiga = []string{
	"setter",
	"outside_hitter",
	"middle_blocker",
	"opposite",
	"libero",
	"unassigned",
}

// colunaEsperadaDeLiga descreve uma coluna esperada no esquema. Padrao vazio
// significa que o default não é conferido.
type colunaEsperadaDeLiga struct {
	Nome   string
	Tipo   string
	Nulo   string
	Padrao string
}

// contratoDeColunasDaChange5 fixa nomes, tipos, nulabilidade e defaults que
// os testes exercitam e que a migração da tarefa 1.2 precisa implementar.
// IDs e FKs seguem o padrão uuid da base; instantes são timestamptz em UTC.
var contratoDeColunasDaChange5 = map[string][]colunaEsperadaDeLiga{
	"league_stages": {
		{"id", "uuid", "NO", "gen_random_uuid()"},
		{"category_id", "text", "NO", ""},
		{"league_name", "text", "NO", ""},
		{"title", "text", "NO", ""},
		{"starts_at", "timestamp with time zone", "NO", ""},
		{"location", "text", "NO", ""},
		{"availability_deadline_at", "timestamp with time zone", "NO", ""},
		{"publication_forecast_at", "timestamp with time zone", "NO", ""},
		{"status", "text", "NO", "'open_availability'"},
		{"revision", "integer", "NO", "1"},
		{"published_at", "timestamp with time zone", "YES", ""},
		{"cancelled_at", "timestamp with time zone", "YES", ""},
		{"created_at", "timestamp with time zone", "NO", "now()"},
		{"updated_at", "timestamp with time zone", "NO", "now()"},
	},
	"stage_availabilities": {
		{"stage_id", "uuid", "NO", ""},
		{"athlete_id", "uuid", "NO", ""},
		{"available", "boolean", "NO", ""},
		{"revision", "integer", "NO", "1"},
		{"updated_at", "timestamp with time zone", "NO", "now()"},
	},
	"league_stage_position_slots": {
		{"stage_id", "uuid", "NO", ""},
		{"position_group", "text", "NO", ""},
		{"vacancies", "integer", "NO", ""},
	},
	"call_ups": {
		{"stage_id", "uuid", "NO", ""},
		{"athlete_id", "uuid", "NO", ""},
		{"position_group", "text", "NO", ""},
		{"published_at", "timestamp with time zone", "NO", "now()"},
	},
}

func TestMigracoesLigasEConvocacao(t *testing.T) {
	t.Run("Banco vazio recebe o esquema de ligas e convocação", cenarioLigasBancoVazio)
	t.Run("Base da Change 4 ganha o esquema preservando dados", cenarioLigasBaseAnterior)
	t.Run("Integridade da etapa", cenarioLigasIntegridadeEtapa)
	t.Run("Disponibilidade e convocação únicas por etapa e atleta", cenarioLigasUnicidadeParticipacao)
	t.Run("Vagas por grupo não negativas e grupos válidos", cenarioLigasVagasEGrupos)
	t.Run("Repetir o up não reaplica a Change 5", cenarioLigasUpRepetido)
	t.Run("Reverter e reaplicar restaura o esquema da Change 5", cenarioLigasReversao)
}

func cenarioLigasBancoVazio(t *testing.T) {
	pool := bancoDeTeste(t)
	nomes := migracoesNoDisco(t)

	formatoTimestamp := regexp.MustCompile(`^\d{14}_`)
	versaoPorArquivo := make(map[int64]string, len(nomes))
	for _, nome := range nomes {
		if nome == "0001_categories.sql" {
			continue
		}
		if !formatoTimestamp.MatchString(nome) {
			t.Errorf("migração %q fora do padrão de timestamp UTC do goose", nome)
		}
		versao := versaoDe(t, nome)
		if anterior, repetida := versaoPorArquivo[versao]; repetida {
			t.Errorf("versão %d repetida em %q e %q", versao, anterior, nome)
		}
		versaoPorArquivo[versao] = nome
	}
	for _, publicado := range migracoesPublicadasAteChange4 {
		if !contemNome(nomes, publicado) {
			t.Errorf("migração publicada %q sumiu do catálogo; a Change 5 não pode reescrever a base", publicado)
		}
	}
	// O Up roda antes de qualquer asserção de esquema: enquanto a migração
	// de ligas não existir, o vermelho prova a ausência das tabelas depois
	// do Goose, e não apenas a ausência do arquivo no catálogo.
	subir(t, pool)

	if !contemNome(nomes, nomeMigracaoLigas) {
		t.Errorf("migração %q ausente do catálogo depois do Up; o esquema de ligas e convocação não foi criado e o teste fica vermelho", nomeMigracaoLigas)
	}

	esperadas := make([]int64, 0, len(nomes))
	for _, nome := range nomes {
		esperadas = append(esperadas, versaoDe(t, nome))
	}
	if obtidas := versoesAplicadas(t, pool); !reflect.DeepEqual(obtidas, esperadas) {
		t.Fatalf("versões aplicadas = %v; esperadas = %v, na ordem das migrações", obtidas, esperadas)
	}
	if versao, ultima := versaoAplicada(t, pool), esperadas[len(esperadas)-1]; versao != ultima {
		t.Errorf("versão registrada = %d; esperada = %d (última migração)", versao, ultima)
	}

	for _, tabela := range tabelasDaChange5 {
		conferirColunasDeLiga(t, pool, tabela)
	}
	// Próximos eventos da categoria (Home e leitura de agenda) e
	// encerramento das etapas vencidas pelo prazo.
	exigirIndiceDeLiga(t, pool, "league_stages", "category_id", "starts_at", "id")
	exigirIndiceDeLiga(t, pool, "league_stages", "availability_deadline_at", "id")

	if obtidas := categorias(t, pool); len(obtidas) != 4 {
		t.Errorf("catálogo tem %d categorias depois das migrações da Change 5; esperadas 4", len(obtidas))
	}
	for _, tabela := range tabelasDaChange5 {
		if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
			t.Errorf("a migração populou %q com %d linha(s); esperado esquema vazio", tabela, total)
		}
	}

	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de aplicar todas as migrações: %v", err)
	}
	saida := status(t, pool)
	if contemNome(nomes, nomeMigracaoLigas) {
		if linha := linhaDoStatus(t, saida, nomeMigracaoLigas); !linhaAplicada.MatchString(linha) {
			t.Errorf("status não indicou a migração %q como aplicada (linha %q)", nomeMigracaoLigas, linha)
		}
	}
}

func cenarioLigasBaseAnterior(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDeLigas(t)
	subir(t, pool)
	reverterMigracaoDeLigas(t, pool)
	conferirConjuntoAplicado(t, pool, conjuntoBaseComLigas(false),
		versoesDeNomes(t, migracoesPublicadasAteChange4))

	// A base completa da Change 4 tem catálogo, contas, fichas, treinos e
	// avisos; nada de etapas, disponibilidades, vagas ou convocados.
	for _, tabela := range tabelasDaChange5 {
		if tabelaExiste(t, pool, tabela) {
			t.Fatalf("tabela %q já existe na base da Change 4; esperado esquema só depois da Change 5", tabela)
		}
	}
	atleta := criarAtletaDeTreino(t, pool, "liga.base.atleta@siena.invalid", "masc_comp")
	admin := criarAdminDeTreino(t, pool, "liga.base.admin@siena.invalid")
	aviso := inserirAvisoDeTreino(t, pool, atleta, "masc_comp", "league_stage_opened", "liga-base:etapa")
	inicioTreino := time.Date(2026, 12, 10, 22, 30, 0, 0, time.UTC)
	treino := inserirSessaoDeTreino(t, pool, "masc_comp", inicioTreino)

	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Fatal("Pronto aceitou a base da Change 4 com as migrações da Change 5 pendentes; o readyz deveria responder 503")
	}

	subir(t, pool)

	for _, tabela := range tabelasDaChange5 {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q não existe depois de atualizar a base da Change 4", tabela)
		}
	}
	var nomeDoAtleta string
	if err := pool.QueryRow(t.Context(), `
SELECT name
FROM athlete_profiles
WHERE user_id = $1::uuid`, atleta).Scan(&nomeDoAtleta); err != nil {
		t.Fatalf("a ficha do atleta não sobreviveu à migração: %v", err)
	}
	if nomeDoAtleta == "" {
		t.Error("a ficha do atleta ficou sem nome depois da migração")
	}
	var papelDoAdmin string
	if err := pool.QueryRow(t.Context(), `SELECT role FROM users WHERE id = $1::uuid`, admin).Scan(&papelDoAdmin); err != nil {
		t.Fatalf("a conta administrativa não sobreviveu à migração: %v", err)
	}
	if papelDoAdmin != "admin" {
		t.Errorf("papel da conta administrativa = %q; esperado %q", papelDoAdmin, "admin")
	}
	var chaveDoAviso string
	if err := pool.QueryRow(t.Context(), `
SELECT source_event_key
FROM notifications
WHERE id = $1::uuid`, aviso).Scan(&chaveDoAviso); err != nil {
		t.Fatalf("o aviso da base não sobreviveu à migração: %v", err)
	}
	if chaveDoAviso != "liga-base:etapa" {
		t.Errorf("chave do aviso preservado = %q; esperada %q", chaveDoAviso, "liga-base:etapa")
	}
	var treinoExiste bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM training_sessions WHERE id = $1::uuid)`, treino).Scan(&treinoExiste); err != nil {
		t.Fatalf("consultar o treino da base preservado: %v", err)
	}
	if !treinoExiste {
		t.Error("o treino da base não sobreviveu à migração")
	}

	for _, tabela := range tabelasDaChange5 {
		if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
			t.Errorf("tabela %q tem %d linha(s) ao chegar na base da Change 4; esperada vazia", tabela, total)
		}
	}
	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de atualizar a base da Change 4: %v", err)
	}
}

func cenarioLigasIntegridadeEtapa(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDeLigas(t)
	subir(t, pool)

	criarAtletaDeTreino(t, pool, "liga.etapa.atleta1@siena.invalid", "masc_comp")
	criarAtletaDeTreino(t, pool, "liga.etapa.atleta2@siena.invalid", "masc_comp")

	inicio := time.Date(2026, 12, 20, 22, 30, 0, 0, time.UTC)
	prazo := inicio.Add(-72 * time.Hour)
	previsao := inicio.Add(-24 * time.Hour)
	etapa := inserirEtapaDeLiga(t, pool, "masc_comp", inicio)

	t.Run("Etapa válida grava defaults e timestamps", func(t *testing.T) {
		if len(etapa) != 36 {
			t.Errorf("id da etapa = %q; esperado UUID", etapa)
		}
		var (
			liga, titulo, local, estado string
			revisao                     int
			inicioLido                  time.Time
			prazoLido, previsaoLida     time.Time
			publicado, cancelado        sql.NullTime
			criado, atualizado          time.Time
		)
		if err := pool.QueryRow(t.Context(), `
SELECT league_name, title, starts_at, location, availability_deadline_at,
       publication_forecast_at, status, revision, published_at, cancelled_at,
       created_at, updated_at
FROM league_stages
WHERE id = $1::uuid`, etapa).Scan(
			&liga, &titulo, &inicioLido, &local, &prazoLido, &previsaoLida,
			&estado, &revisao, &publicado, &cancelado, &criado, &atualizado); err != nil {
			t.Fatalf("reler a etapa válida: %v", err)
		}
		if liga != "Liga Gaúcha 2026" || titulo != "Etapa de teste" || local != "Ginásio Siena" {
			t.Errorf("etapa = liga %q, título %q, local %q; esperados os valores inseridos", liga, titulo, local)
		}
		if !inicioLido.Equal(inicio) || !prazoLido.Equal(prazo) || !previsaoLida.Equal(previsao) {
			t.Errorf("instantes = início %v, prazo %v, previsão %v; esperados %v, %v, %v",
				inicioLido, prazoLido, previsaoLida, inicio, prazo, previsao)
		}
		if estado != "open_availability" {
			t.Errorf("status inicial = %q; esperado %q (default)", estado, "open_availability")
		}
		if revisao != 1 {
			t.Errorf("revision inicial = %d; esperada 1 (default)", revisao)
		}
		if publicado.Valid || cancelado.Valid {
			t.Errorf("published_at/cancelled_at = %v/%v na etapa nova; esperados nulos", publicado, cancelado)
		}
		if criado.IsZero() || atualizado.IsZero() {
			t.Errorf("created_at/updated_at = %v/%v; esperados preenchidos pelo default", criado, atualizado)
		}
	})

	t.Run("Categoria, textos, estado e revisão restritos", func(t *testing.T) {
		if _, err := inserirEtapaBrutaDeLiga(t, pool, "cat_inexistente", "Liga Gaúcha 2026", "Etapa órfã", "Ginásio Siena",
			"open_availability", 1, inicio, prazo, previsao, sql.NullTime{}, sql.NullTime{}); err == nil {
			t.Error("banco aceitou etapa em categoria inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}

		for _, caso := range []struct {
			nome   string
			liga   string
			titulo string
			local  string
		}{
			{"liga em branco", " ", "Etapa", "Ginásio Siena"},
			{"título em branco", "Liga Gaúcha 2026", " ", "Ginásio Siena"},
			{"local em branco", "Liga Gaúcha 2026", "Etapa", " "},
		} {
			if _, err := inserirEtapaBrutaDeLiga(t, pool, "masc_comp", caso.liga, caso.titulo, caso.local,
				"open_availability", 1, inicio, prazo, previsao, sql.NullTime{}, sql.NullTime{}); err == nil {
				t.Errorf("banco aceitou etapa com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		if _, err := inserirEtapaBrutaDeLiga(t, pool, "masc_comp", "Liga Gaúcha 2026", "Etapa", "Ginásio Siena",
			"open", 1, inicio, prazo, previsao, sql.NullTime{}, sql.NullTime{}); err == nil {
			t.Error("banco aceitou status de etapa fora do catálogo")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		if _, err := inserirEtapaBrutaDeLiga(t, pool, "masc_comp", "Liga Gaúcha 2026", "Etapa", "Ginásio Siena",
			"open_availability", 0, inicio, prazo, previsao, sql.NullTime{}, sql.NullTime{}); err == nil {
			t.Error("banco aceitou etapa com revision zero")
		} else {
			exigirCodigoPg(t, err, "23514")
		}

		// Os quatro estados do ciclo são graváveis: aberta (default, acima),
		// encerrada aguardando lista, publicada e cancelada com histórico.
		for _, caso := range []struct {
			estado     string
			publicado  sql.NullTime
			cancelado  sql.NullTime
		}{
			{"closed_waiting_list", sql.NullTime{}, sql.NullTime{}},
			{"published", sql.NullTime{Time: previsao, Valid: true}, sql.NullTime{}},
			{"cancelled", sql.NullTime{}, sql.NullTime{Time: previsao, Valid: true}},
		} {
			id, err := inserirEtapaBrutaDeLiga(t, pool, "masc_comp", "Liga Gaúcha 2026", "Etapa "+caso.estado, "Ginásio Siena",
				caso.estado, 1, inicio, prazo, previsao, caso.publicado, caso.cancelado)
			if err != nil {
				t.Fatalf("gravar etapa válida com status %q: %v", caso.estado, err)
			}
			var estado string
			if err := pool.QueryRow(t.Context(), `SELECT status FROM league_stages WHERE id = $1::uuid`, id).Scan(&estado); err != nil {
				t.Fatalf("reler o status da etapa %q: %v", caso.estado, err)
			}
			if estado != caso.estado {
				t.Errorf("status gravado = %q; esperado %q", estado, caso.estado)
			}
		}
	})

	t.Run("Ordem cronológica: prazo antes da previsão antes do início", func(t *testing.T) {
		for _, caso := range []struct {
			nome     string
			prazo    time.Time
			previsao time.Time
		}{
			{"prazo igual à previsão", previsao, previsao},
			{"prazo depois da previsão", inicio.Add(-12 * time.Hour), previsao},
			{"previsão igual ao início", prazo, inicio},
			{"previsão depois do início", prazo, inicio.Add(time.Hour)},
			{"prazo igual ao início", inicio, previsao},
			{"prazo depois do início", inicio.Add(time.Hour), previsao},
		} {
			if _, err := inserirEtapaBrutaDeLiga(t, pool, "masc_comp", "Liga Gaúcha 2026", "Etapa "+caso.nome, "Ginásio Siena",
				"open_availability", 1, inicio, caso.prazo, caso.previsao, sql.NullTime{}, sql.NullTime{}); err == nil {
				t.Errorf("banco aceitou etapa com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		// Um minuto de folga em cada fronteira já é uma etapa válida.
		id, err := inserirEtapaBrutaDeLiga(t, pool, "masc_comp", "Liga Gaúcha 2026", "Etapa no limite", "Ginásio Siena",
			"open_availability", 1, inicio, inicio.Add(-2*time.Minute), inicio.Add(-time.Minute), sql.NullTime{}, sql.NullTime{})
		if err != nil {
			t.Fatalf("gravar etapa com prazo e previsão a um minuto das fronteiras: %v", err)
		}
		if len(id) != 36 {
			t.Errorf("id da etapa no limite = %q; esperado UUID", id)
		}

		// Mutações da etapa válida não podem quebrar a ordem nem o catálogo.
		if _, err := pool.Exec(t.Context(), `
UPDATE league_stages
SET availability_deadline_at = publication_forecast_at
WHERE id = $1::uuid`, etapa); err == nil {
			t.Error("banco aceitou adiar o prazo até a previsão de publicação")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		var prazoGravado time.Time
		if err := pool.QueryRow(t.Context(), `
SELECT availability_deadline_at FROM league_stages WHERE id = $1::uuid`, etapa).Scan(&prazoGravado); err != nil {
			t.Fatalf("reler o prazo depois da mutação rejeitada: %v", err)
		}
		if !prazoGravado.Equal(prazo) {
			t.Errorf("prazo = %v depois da mutação rejeitada; esperado %v preservado", prazoGravado, prazo)
		}
		if _, err := pool.Exec(t.Context(), `
UPDATE league_stages
SET starts_at = publication_forecast_at
WHERE id = $1::uuid`, etapa); err == nil {
			t.Error("banco aceitou antecipar o início até a previsão de publicação")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		if _, err := pool.Exec(t.Context(), `
UPDATE league_stages
SET status = 'reopened'
WHERE id = $1::uuid`, etapa); err == nil {
			t.Error("banco aceitou status de etapa fora do catálogo em atualização")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		if _, err := pool.Exec(t.Context(), `
UPDATE league_stages
SET category_id = 'cat_inexistente'
WHERE id = $1::uuid`, etapa); err == nil {
			t.Error("banco aceitou mover a etapa para categoria inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})

	t.Run("Exclusões em cascata preservam a integridade", func(t *testing.T) {
		atleta := criarAtletaDeTreino(t, pool, "liga.cascata.atleta@siena.invalid", "masc_comp")
		etapaCascata := inserirEtapaDeLiga(t, pool, "fem_base", inicio.Add(7*24*time.Hour))
		inserirDisponibilidadeDeLiga(t, pool, etapaCascata, atleta, true)
		inserirVagaDeLiga(t, pool, etapaCascata, "setter", 1)
		inserirConvocacaoDeLiga(t, pool, etapaCascata, atleta, "setter")

		if _, err := pool.Exec(t.Context(), `DELETE FROM league_stages WHERE id = $1::uuid`, etapaCascata); err != nil {
			t.Fatalf("apagar a etapa com participações: %v", err)
		}
		for _, tabela := range []string{"stage_availabilities", "league_stage_position_slots", "call_ups"} {
			if total := contarLinhasDaEtapaDeLiga(t, pool, tabela, etapaCascata); total != 0 {
				t.Errorf("apagar a etapa deixou %d linha(s) em %q; esperado cascata", total, tabela)
			}
		}

		etapaDoAtleta := inserirEtapaDeLiga(t, pool, "masc_comp", inicio.Add(14*24*time.Hour))
		inserirDisponibilidadeDeLiga(t, pool, etapaDoAtleta, atleta, true)
		inserirConvocacaoDeLiga(t, pool, etapaDoAtleta, atleta, "libero")
		if _, err := pool.Exec(t.Context(), `DELETE FROM users WHERE id = $1::uuid`, atleta); err != nil {
			t.Fatalf("apagar a conta do atleta: %v", err)
		}
		var respostas int
		if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM stage_availabilities WHERE athlete_id = $1::uuid`, atleta).Scan(&respostas); err != nil {
			t.Fatalf("contar as disponibilidades do atleta apagado: %v", err)
		}
		if respostas != 0 {
			t.Errorf("apagar a conta deixou %d disponibilidade(s); esperado cascata", respostas)
		}
		var convocacoes int
		if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM call_ups WHERE athlete_id = $1::uuid`, atleta).Scan(&convocacoes); err != nil {
			t.Fatalf("contar as convocações do atleta apagado: %v", err)
		}
		if convocacoes != 0 {
			t.Errorf("apagar a conta deixou %d convocação(ões); esperado cascata", convocacoes)
		}

		// A etapa em fem_base protege a categoria da exclusão (sem cascata
		// da categoria para a etapa, como em training_sessions).
		etapaFemBase := inserirEtapaDeLiga(t, pool, "fem_base", inicio.Add(21*24*time.Hour))
		if _, err := pool.Exec(t.Context(), `DELETE FROM categories WHERE id = 'fem_base'`); err == nil {
			t.Errorf("banco apagou a categoria com a etapa %q ainda existente", etapaFemBase)
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})
}

func cenarioLigasUnicidadeParticipacao(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDeLigas(t)
	subir(t, pool)

	atleta1 := criarAtletaDeTreino(t, pool, "liga.unica.atleta1@siena.invalid", "masc_comp")
	atleta2 := criarAtletaDeTreino(t, pool, "liga.unica.atleta2@siena.invalid", "masc_comp")
	atleta3 := criarAtletaDeTreino(t, pool, "liga.unica.atleta3@siena.invalid", "masc_comp")
	inicio := time.Date(2026, 12, 20, 22, 30, 0, 0, time.UTC)
	etapa := inserirEtapaDeLiga(t, pool, "masc_comp", inicio)
	etapa2 := inserirEtapaDeLiga(t, pool, "masc_comp", inicio.Add(7*24*time.Hour))

	t.Run("Disponibilidade é única por etapa e atleta", func(t *testing.T) {
		inserirDisponibilidadeDeLiga(t, pool, etapa, atleta1, true)

		var disponivel bool
		var revisao int
		var atualizado sql.NullTime
		if err := pool.QueryRow(t.Context(), `
SELECT available, revision, updated_at
FROM stage_availabilities
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid`, etapa, atleta1).Scan(
			&disponivel, &revisao, &atualizado); err != nil {
			t.Fatalf("reler a disponibilidade válida: %v", err)
		}
		if !disponivel || revisao != 1 || !atualizado.Valid {
			t.Errorf("disponibilidade = %t, revisão %d, updated_at válido=%t; esperados true, 1 e preenchido",
				disponivel, revisao, atualizado.Valid)
		}

		// A mesma linha recebe a nova resposta, com a revisão otimista.
		if _, err := pool.Exec(t.Context(), `
UPDATE stage_availabilities
SET available = false, revision = revision + 1, updated_at = now()
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid`, etapa, atleta1); err != nil {
			t.Fatalf("alterar a disponibilidade na mesma linha: %v", err)
		}
		if err := pool.QueryRow(t.Context(), `
SELECT available, revision
FROM stage_availabilities
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid`, etapa, atleta1).Scan(&disponivel, &revisao); err != nil {
			t.Fatalf("reler a disponibilidade alterada: %v", err)
		}
		if disponivel || revisao != 2 {
			t.Errorf("disponibilidade alterada = %t, revisão %d; esperadas false e 2", disponivel, revisao)
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available)
VALUES ($1::uuid, $2::uuid, true)`, etapa, atleta1); err == nil {
			t.Error("banco aceitou segunda disponibilidade do mesmo atleta na mesma etapa")
		} else {
			exigirCodigoPg(t, err, "23505")
		}

		// O mesmo atleta em outra etapa e outro atleta na mesma etapa são
		// respostas distintas e válidas.
		inserirDisponibilidadeDeLiga(t, pool, etapa2, atleta1, true)
		inserirDisponibilidadeDeLiga(t, pool, etapa, atleta2, false)

		if _, err := pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available)
VALUES ($1::uuid, $2::uuid, NULL)`, etapa, atleta3); err == nil {
			t.Error("banco aceitou disponibilidade sem resposta (available nulo)")
		} else {
			exigirCodigoPg(t, err, "23502")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available, revision)
VALUES ($1::uuid, $2::uuid, true, 0)`, etapa, atleta3); err == nil {
			t.Error("banco aceitou disponibilidade com revision zero")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available)
VALUES ('00000000-0000-0000-0000-000000000000', $1::uuid, true)`, atleta1); err == nil {
			t.Error("banco aceitou disponibilidade em etapa inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available)
VALUES ($1::uuid, '00000000-0000-0000-0000-000000000000', true)`, etapa); err == nil {
			t.Error("banco aceitou disponibilidade de atleta inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})

	t.Run("Convocação é única por etapa e atleta e guarda o grupo", func(t *testing.T) {
		inserirConvocacaoDeLiga(t, pool, etapa, atleta1, "setter")

		var grupo string
		var publicado sql.NullTime
		if err := pool.QueryRow(t.Context(), `
SELECT position_group, published_at
FROM call_ups
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid`, etapa, atleta1).Scan(&grupo, &publicado); err != nil {
			t.Fatalf("reler a convocação válida: %v", err)
		}
		if grupo != "setter" {
			t.Errorf("grupo da convocação = %q; esperado %q guardado na publicação", grupo, "setter")
		}
		if !publicado.Valid {
			t.Error("published_at da convocação é nulo; esperado preenchido pelo default")
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO call_ups (stage_id, athlete_id, position_group)
VALUES ($1::uuid, $2::uuid, 'libero')`, etapa, atleta1); err == nil {
			t.Error("banco aceitou segunda convocação do mesmo atleta na mesma etapa, ainda que em outro grupo")
		} else {
			exigirCodigoPg(t, err, "23505")
		}

		inserirConvocacaoDeLiga(t, pool, etapa2, atleta1, "unassigned")
		inserirConvocacaoDeLiga(t, pool, etapa, atleta2, "libero")

		for _, grupoInvalido := range []string{"coach", "central", "Setter", ""} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO call_ups (stage_id, athlete_id, position_group)
VALUES ($1::uuid, $2::uuid, $3)`, etapa, atleta3, grupoInvalido); err == nil {
				t.Errorf("banco aceitou convocação com grupo %q fora do catálogo", grupoInvalido)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO call_ups (stage_id, athlete_id, position_group, published_at)
VALUES ($1::uuid, $2::uuid, 'setter', NULL)`, etapa, atleta3); err == nil {
			t.Error("banco aceitou convocação sem published_at")
		} else {
			exigirCodigoPg(t, err, "23502")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO call_ups (stage_id, athlete_id, position_group)
VALUES ('00000000-0000-0000-0000-000000000000', $1::uuid, 'setter')`, atleta1); err == nil {
			t.Error("banco aceitou convocação em etapa inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO call_ups (stage_id, athlete_id, position_group)
VALUES ($1::uuid, '00000000-0000-0000-0000-000000000000', 'setter')`, etapa); err == nil {
			t.Error("banco aceitou convocação de atleta inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})
}

func cenarioLigasVagasEGrupos(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDeLigas(t)
	subir(t, pool)

	inicio := time.Date(2026, 12, 20, 22, 30, 0, 0, time.UTC)
	etapa := inserirEtapaDeLiga(t, pool, "masc_comp", inicio)
	etapa2 := inserirEtapaDeLiga(t, pool, "masc_comp", inicio.Add(7*24*time.Hour))

	t.Run("Cada grupo tem uma linha de vagas por etapa", func(t *testing.T) {
		vagasEsperadas := map[string]int{
			"setter":         1,
			"outside_hitter": 2,
			"middle_blocker": 2,
			"opposite":       1,
			"libero":         1,
			"unassigned":     3,
		}
		for _, grupo := range gruposValidosDeLiga {
			inserirVagaDeLiga(t, pool, etapa, grupo, vagasEsperadas[grupo])
		}

		linhas, err := pool.Query(t.Context(), `
SELECT position_group, vacancies
FROM league_stage_position_slots
WHERE stage_id = $1::uuid
ORDER BY position_group`, etapa)
		if err != nil {
			t.Fatalf("ler as vagas da etapa: %v", err)
		}
		defer linhas.Close()
		var obtidas []string
		for linhas.Next() {
			var grupo string
			var vagas int
			if err := linhas.Scan(&grupo, &vagas); err != nil {
				t.Fatalf("ler as vagas da etapa: %v", err)
			}
			obtidas = append(obtidas, fmt.Sprintf("%s=%d", grupo, vagas))
		}
		if err := linhas.Err(); err != nil {
			t.Fatalf("ler as vagas da etapa: %v", err)
		}
		esperadas := []string{
			"libero=1",
			"middle_blocker=2",
			"opposite=1",
			"outside_hitter=2",
			"setter=1",
			"unassigned=3",
		}
		if !reflect.DeepEqual(obtidas, esperadas) {
			t.Errorf("vagas da etapa = %v; esperadas %v (todos os grupos)", obtidas, esperadas)
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ($1::uuid, 'setter', 0)`, etapa); err == nil {
			t.Error("banco aceitou segunda linha do mesmo grupo na mesma etapa")
		} else {
			exigirCodigoPg(t, err, "23505")
		}

		// Zero vaga é um valor válido e o mesmo grupo em outra etapa é uma
		// definição independente.
		inserirVagaDeLiga(t, pool, etapa2, "setter", 0)
		inserirVagaDeLiga(t, pool, etapa2, "unassigned", 2)
		var vagasDaEtapa2 int
		if err := pool.QueryRow(t.Context(), `
SELECT vacancies
FROM league_stage_position_slots
WHERE stage_id = $1::uuid AND position_group = 'setter'`, etapa2).Scan(&vagasDaEtapa2); err != nil {
			t.Fatalf("reler as vagas zeradas da segunda etapa: %v", err)
		}
		if vagasDaEtapa2 != 0 {
			t.Errorf("vagas zeradas da segunda etapa = %d; esperado 0", vagasDaEtapa2)
		}
	})

	t.Run("Vagas não negativas e grupo dentro do catálogo", func(t *testing.T) {
		if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ($1::uuid, 'libero', -1)`, etapa2); err == nil {
			t.Error("banco aceitou vagas negativas na criação")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		if _, err := pool.Exec(t.Context(), `
UPDATE league_stage_position_slots
SET vacancies = -1
WHERE stage_id = $1::uuid AND position_group = 'setter'`, etapa); err == nil {
			t.Error("banco aceitou vagas negativas em atualização")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		var vagasDoSetter int
		if err := pool.QueryRow(t.Context(), `
SELECT vacancies
FROM league_stage_position_slots
WHERE stage_id = $1::uuid AND position_group = 'setter'`, etapa).Scan(&vagasDoSetter); err != nil {
			t.Fatalf("reler as vagas rejeitadas: %v", err)
		}
		if vagasDoSetter != 1 {
			t.Errorf("vagas do setter = %d depois da mutação rejeitada; esperado 1 preservado", vagasDoSetter)
		}

		for _, grupoInvalido := range []string{"levantador", "Setter", ""} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ($1::uuid, $2, 1)`, etapa2, grupoInvalido); err == nil {
				t.Errorf("banco aceitou vagas com grupo %q fora do catálogo", grupoInvalido)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ('00000000-0000-0000-0000-000000000000', 'setter', 1)`); err == nil {
			t.Error("banco aceitou vagas em etapa inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}

		if _, err := pool.Exec(t.Context(), `
UPDATE league_stage_position_slots
SET vacancies = 5
WHERE stage_id = $1::uuid AND position_group = 'setter'`, etapa2); err != nil {
			t.Fatalf("ajustar as vagas zeradas para 5: %v", err)
		}
		var vagasAjustadas int
		if err := pool.QueryRow(t.Context(), `
SELECT vacancies
FROM league_stage_position_slots
WHERE stage_id = $1::uuid AND position_group = 'setter'`, etapa2).Scan(&vagasAjustadas); err != nil {
			t.Fatalf("reler as vagas ajustadas: %v", err)
		}
		if vagasAjustadas != 5 {
			t.Errorf("vagas ajustadas da segunda etapa = %d; esperado 5", vagasAjustadas)
		}
	})
}

func cenarioLigasUpRepetido(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDeLigas(t)
	subir(t, pool)
	antes := dumpEsquema(t, pool)
	versoesAntes := versoesAplicadas(t, pool)
	linhasAntes := linhasGoose(t, pool)

	inicio := time.Date(2026, 12, 20, 22, 30, 0, 0, time.UTC)
	etapa := inserirEtapaDeLiga(t, pool, "masc_comp", inicio)

	subir(t, pool)

	if depois := dumpEsquema(t, pool); depois != antes {
		t.Fatalf("esquema mudou na segunda execução do up:\nantes:\n%s\ndepois:\n%s", antes, depois)
	}
	if depois := versoesAplicadas(t, pool); !reflect.DeepEqual(depois, versoesAntes) {
		t.Fatalf("versões mudaram na segunda execução do up: antes = %v, depois = %v", versoesAntes, depois)
	}
	if depois := linhasGoose(t, pool); depois != linhasAntes {
		t.Fatalf("goose_db_version ganhou linhas na segunda execução do up: antes = %d, depois = %d", linhasAntes, depois)
	}
	if total := contarLinhasDeTreino(t, pool, "league_stages"); total != 1 {
		t.Fatalf("a segunda execução do up mexeu nas etapas: total = %d; esperado 1", total)
	}
	var existe bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM league_stages WHERE id = $1::uuid)`, etapa).Scan(&existe); err != nil {
		t.Fatalf("consultar a etapa preservada: %v", err)
	}
	if !existe {
		t.Error("a segunda execução do up removeu a etapa gravada")
	}
}

func cenarioLigasReversao(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)
	antes := dumpEsquema(t, pool)

	exigirMigracaoDeLigas(t)

	atleta := criarAtletaDeTreino(t, pool, "liga.reversao.atleta@siena.invalid", "masc_base")
	admin := criarAdminDeTreino(t, pool, "liga.reversao.admin@siena.invalid")
	aviso := inserirAvisoDeTreino(t, pool, atleta, "masc_base", "league_stage_opened", "liga-reversao:etapa")
	inicio := time.Date(2026, 12, 20, 22, 30, 0, 0, time.UTC)
	treino := inserirSessaoDeTreino(t, pool, "masc_base", inicio)
	etapa := inserirEtapaDeLiga(t, pool, "masc_base", inicio)
	inserirDisponibilidadeDeLiga(t, pool, etapa, atleta, true)
	for _, grupo := range gruposValidosDeLiga {
		inserirVagaDeLiga(t, pool, etapa, grupo, 1)
	}
	inserirConvocacaoDeLiga(t, pool, etapa, atleta, "setter")

	reverterMigracaoDeLigas(t, pool)
	conferirConjuntoAplicado(t, pool, conjuntoBaseComLigas(false),
		versoesDeNomes(t, migracoesPublicadasAteChange4))
	for _, tabela := range tabelasDaChange5 {
		if tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q continuou existindo depois de reverter a Change 5", tabela)
		}
	}
	for _, tabela := range []string{"users", "athlete_profiles", "categories", "notifications", "training_sessions"} {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("reverter a Change 5 removeu a tabela da base %q", tabela)
		}
	}
	var totalDeContas int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM users
WHERE id IN ($1::uuid, $2::uuid)`, atleta, admin).Scan(&totalDeContas); err != nil {
		t.Fatalf("contar as contas depois de reverter a Change 5: %v", err)
	}
	if totalDeContas != 2 {
		t.Errorf("contas da base depois de reverter a Change 5 = %d; esperadas 2 preservadas", totalDeContas)
	}
	var chaveDoAviso string
	if err := pool.QueryRow(t.Context(), `
SELECT source_event_key
FROM notifications
WHERE id = $1::uuid`, aviso).Scan(&chaveDoAviso); err != nil {
		t.Fatalf("o aviso da base não sobreviveu à reversão: %v", err)
	}
	if chaveDoAviso != "liga-reversao:etapa" {
		t.Errorf("chave do aviso preservado = %q; esperada %q", chaveDoAviso, "liga-reversao:etapa")
	}
	var treinoExiste bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM training_sessions WHERE id = $1::uuid)`, treino).Scan(&treinoExiste); err != nil {
		t.Fatalf("consultar o treino depois de reverter a Change 5: %v", err)
	}
	if !treinoExiste {
		t.Error("o treino da base não sobreviveu à reversão")
	}
	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Error("Pronto aceitou a base da Change 4 com as migrações da Change 5 pendentes")
	}

	subir(t, pool)
	if depois := dumpEsquema(t, pool); depois != antes {
		t.Fatalf("esquema depois de reaplicar a Change 5 difere do original:\nantes:\n%s\ndepois:\n%s", antes, depois)
	}
	var nomeDoAtleta string
	if err := pool.QueryRow(t.Context(), `
SELECT name
FROM athlete_profiles
WHERE user_id = $1::uuid`, atleta).Scan(&nomeDoAtleta); err != nil {
		t.Fatalf("a ficha do atleta não sobreviveu à reversão: %v", err)
	}
	if nomeDoAtleta == "" {
		t.Error("a ficha do atleta ficou sem nome depois de reaplicar a Change 5")
	}
	for _, tabela := range tabelasDaChange5 {
		if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
			t.Errorf("tabela %q tem %d linha(s) depois de reaplicar a Change 5; esperada vazia", tabela, total)
		}
	}
}

// exigirMigracaoDeLigas falha de forma explícita enquanto a migração fixa
// da tarefa 1.2 não existe no catálogo: é o vermelho esperado da tarefa 1.1
// antes da implementação. Só a identidade fixa conta como a migração de
// ligas; qualquer outra versão posterior à base é de outra change.
func exigirMigracaoDeLigas(t *testing.T) {
	t.Helper()
	if !contemNome(migracoesNoDisco(t), nomeMigracaoLigas) {
		t.Fatalf("migração %q ausente do catálogo; o esquema de ligas e convocação não existe e o teste fica vermelho", nomeMigracaoLigas)
	}
}

// conjuntoBaseComLigas é o conjunto histórico isolado dos cenários de base,
// reversão e ordem independente: as migrações de produção publicadas até a
// Change 4, mais a migração fixa da tarefa 1.2 e, quando incluirFixture, a
// fixture posterior do overlay. Versões de outras changes ficam fora do
// conjunto e nunca são revertidas, apagadas ou contadas como a de ligas.
func conjuntoBaseComLigas(incluirFixture bool) []string {
	conjunto := make([]string, 0, len(migracoesPublicadasAteChange4)+2)
	conjunto = append(conjunto, migracoesPublicadasAteChange4...)
	conjunto = append(conjunto, nomeMigracaoLigas)
	if incluirFixture {
		conjunto = append(conjunto, nomeFixturePosteriorLigas)
	}
	return conjunto
}

func versoesDeNomes(t *testing.T, nomes []string) []int64 {
	t.Helper()
	versoes := make([]int64, 0, len(nomes))
	for _, nome := range nomes {
		versoes = append(versoes, versaoDe(t, nome))
	}
	return versoes
}

// versoesDoConjuntoAplicadas devolve, na ordem do conjunto, as versões dele
// registradas como aplicadas no goose.
func versoesDoConjuntoAplicadas(t *testing.T, pool *pgxpool.Pool, conjunto []string) []int64 {
	t.Helper()
	aplicadas := make(map[int64]bool)
	for _, versao := range versoesAplicadas(t, pool) {
		aplicadas[versao] = true
	}
	var obtidas []int64
	for _, nome := range conjunto {
		if versao := versaoDe(t, nome); aplicadas[versao] {
			obtidas = append(obtidas, versao)
		}
	}
	return obtidas
}

func conferirConjuntoAplicado(t *testing.T, pool *pgxpool.Pool, conjunto []string, esperado []int64) {
	t.Helper()
	if obtidas := versoesDoConjuntoAplicadas(t, pool, conjunto); !reflect.DeepEqual(obtidas, esperado) {
		t.Errorf("versões aplicadas do conjunto isolado = %v; esperadas = %v", obtidas, esperado)
	}
}

func versaoEstaAplicada(t *testing.T, pool *pgxpool.Pool, versao int64) bool {
	t.Helper()
	var aplicada bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (
  SELECT 1 FROM goose_db_version WHERE is_applied AND version_id = $1
)`, versao).Scan(&aplicada); err != nil {
		t.Fatalf("consultar a versão %d no goose: %v", versao, err)
	}
	return aplicada
}

// reverterMigracaoDeLigas desfaz a migração fixa de ligas com o Down do
// goose. O Down reverte a migração aplicada mais recente, então versões
// aplicadas acima da de ligas são desfeitas antes dela; versões alheias
// abaixo dela permanecem aplicadas e fora do conjunto da 1.2.
func reverterMigracaoDeLigas(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	exigirMigracaoDeLigas(t)
	for versaoEstaAplicada(t, pool, versaoMigracaoLigas) {
		if err := db.MigrarDescer(t.Context(), pool); err != nil {
			t.Fatalf("reverter a migração de ligas %q: %v", nomeMigracaoLigas, err)
		}
	}
}

func conferirColunasDeLiga(t *testing.T, pool *pgxpool.Pool, tabela string) {
	t.Helper()
	if !tabelaExiste(t, pool, tabela) {
		t.Errorf("tabela %q não existe depois das migrações da Change 5", tabela)
		return
	}
	colunas, conhecida := contratoDeColunasDaChange5[tabela]
	if !conhecida {
		t.Fatalf("sem contrato de colunas para %q", tabela)
	}
	for _, esperada := range colunas {
		if !colunaExiste(t, pool, tabela, esperada.Nome) {
			t.Errorf("coluna %s.%s não existe depois das migrações da Change 5", tabela, esperada.Nome)
			continue
		}
		obtida := lerColuna(t, pool, tabela, esperada.Nome)
		if obtida.Tipo != esperada.Tipo || obtida.Nulo != esperada.Nulo {
			t.Errorf("%s.%s = %s, nulável=%s; esperada %s, nulável=%s",
				tabela, esperada.Nome, obtida.Tipo, obtida.Nulo, esperada.Tipo, esperada.Nulo)
		}
		if esperada.Padrao != "" && !strings.Contains(obtida.Padrao, esperada.Padrao) {
			t.Errorf("%s.%s tem padrão %q; esperado conter %q", tabela, esperada.Nome, obtida.Padrao, esperada.Padrao)
		}
	}
}

func exigirIndiceDeLiga(t *testing.T, pool *pgxpool.Pool, tabela string, colunas ...string) {
	t.Helper()
	padrao := regexp.MustCompile(`\(\s*` + strings.Join(colunas, `\s*,\s*`) + `\s*\)`)
	linhas, err := pool.Query(t.Context(), `
SELECT indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = $1`, tabela)
	if err != nil {
		t.Fatalf("consultar os índices de %s: %v", tabela, err)
	}
	defer linhas.Close()

	for linhas.Next() {
		var definicao string
		if err := linhas.Scan(&definicao); err != nil {
			t.Fatalf("ler os índices de %s: %v", tabela, err)
		}
		if padrao.MatchString(definicao) {
			return
		}
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler os índices de %s: %v", tabela, err)
	}
	t.Errorf("tabela %q não tem índice com as colunas (%s) na ordem esperada", tabela, strings.Join(colunas, ", "))
}

// inserirEtapaDeLiga grava uma etapa válida omitindo as colunas com default,
// para exercitar status, revisão e timestamps da migração. O prazo fica 72h
// antes do início e a previsão de publicação, 24h antes.
func inserirEtapaDeLiga(t *testing.T, pool *pgxpool.Pool, categoria string, inicio time.Time) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO league_stages (category_id, league_name, title, starts_at, location,
                          availability_deadline_at, publication_forecast_at)
VALUES ($1, 'Liga Gaúcha 2026', 'Etapa de teste', $2, 'Ginásio Siena', $3, $4)
RETURNING id::text`,
		categoria, inicio, inicio.Add(-72*time.Hour), inicio.Add(-24*time.Hour)).Scan(&id); err != nil {
		t.Fatalf("inserir a etapa válida de %q em %v: %v", categoria, inicio, err)
	}
	return id
}

// inserirEtapaBrutaDeLiga insere com todos os valores explicitados e devolve
// o erro do banco sem falhar o teste, para conferir as restrições.
func inserirEtapaBrutaDeLiga(t *testing.T, pool *pgxpool.Pool, categoria, liga, titulo, local, estado string,
	revisao int, inicio, prazo, previsao time.Time, publicado, cancelado sql.NullTime) (string, error) {
	t.Helper()
	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO league_stages (category_id, league_name, title, starts_at, location,
                          availability_deadline_at, publication_forecast_at,
                          status, revision, published_at, cancelled_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
RETURNING id::text`,
		categoria, liga, titulo, inicio, local, prazo, previsao, estado, revisao, publicado, cancelado).Scan(&id)
	return id, err
}

func inserirVagaDeLiga(t *testing.T, pool *pgxpool.Pool, etapa, grupo string, vagas int) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ($1::uuid, $2, $3)`, etapa, grupo, vagas); err != nil {
		t.Fatalf("inserir as vagas %d do grupo %q na etapa %s: %v", vagas, grupo, etapa, err)
	}
}

func inserirDisponibilidadeDeLiga(t *testing.T, pool *pgxpool.Pool, etapa, atleta string, disponivel bool) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available)
VALUES ($1::uuid, $2::uuid, $3)`, etapa, atleta, disponivel); err != nil {
		t.Fatalf("inserir a disponibilidade do atleta %s na etapa %s: %v", atleta, etapa, err)
	}
}

func inserirConvocacaoDeLiga(t *testing.T, pool *pgxpool.Pool, etapa, atleta, grupo string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), `
INSERT INTO call_ups (stage_id, athlete_id, position_group)
VALUES ($1::uuid, $2::uuid, $3)`, etapa, atleta, grupo); err != nil {
		t.Fatalf("inserir a convocação do atleta %s na etapa %s (%s): %v", atleta, etapa, grupo, err)
	}
}

func contarLinhasDaEtapaDeLiga(t *testing.T, pool *pgxpool.Pool, tabela, etapa string) int {
	t.Helper()
	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM `+tabela+` WHERE stage_id = $1::uuid`, etapa).Scan(&total); err != nil {
		t.Fatalf("contar as linhas de %s da etapa %s: %v", tabela, etapa, err)
	}
	return total
}

// TestMigracoesLigasForaDeOrdem compila este pacote com a fixture posterior
// sobreposta ao embed (como uma migração independente já aplicada em outra
// branch) e executa TestCenarioLigasForaDeOrdem num processo separado. Sem
// banco configurado o teste é pulado, como os demais testes de db.
func TestMigracoesLigasForaDeOrdem(t *testing.T) {
	if os.Getenv(variavelFixtureLigas) == "1" {
		t.Skip("execução interna; o cenário com a fixture roda em TestCenarioLigasForaDeOrdem")
	}
	if os.Getenv("SIENA_TEST_DATABASE_URL") == "" {
		t.Skip("SIENA_TEST_DATABASE_URL não definida; sem banco PostgreSQL para exercitar a ordem inversa")
	}
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skipf("go não encontrado no PATH; não é possível embutir a fixture: %v", err)
	}

	pacote, err := os.Getwd()
	if err != nil {
		t.Fatalf("descobrir o diretório do pacote: %v", err)
	}
	api := filepath.Dir(filepath.Dir(pacote)) // api/internal/db -> api
	origem := filepath.Join(pacote, "testdata", "migracoes_fixture", nomeFixturePosteriorLigas)
	if _, err := os.Stat(origem); err != nil {
		t.Fatalf("fixture %q ausente: %v", origem, err)
	}

	sobreposicao := map[string]string{
		filepath.Join(pacote, "migrations", nomeFixturePosteriorLigas): origem,
	}
	conteudo, err := json.MarshalIndent(map[string]map[string]string{"Replace": sobreposicao}, "", "  ")
	if err != nil {
		t.Fatalf("gerar o arquivo de overlay: %v", err)
	}
	caminhoOverlay := filepath.Join(t.TempDir(), "overlay.json")
	if err := os.WriteFile(caminhoOverlay, conteudo, 0o600); err != nil {
		t.Fatalf("gravar o arquivo de overlay: %v", err)
	}

	comando := exec.CommandContext(t.Context(), goBin, "test",
		"-run", "^TestCenarioLigasForaDeOrdem$",
		"-overlay", caminhoOverlay,
		"-count=1",
		"-timeout", "10m",
		"-v",
		"./internal/db",
	)
	comando.Dir = api
	comando.Env = append(os.Environ(), variavelFixtureLigas+"=1")
	saida, err := comando.CombinedOutput()
	if err != nil {
		t.Fatalf("o cenário fora de ordem da Change 5 falhou: %v\n%s", err, saida)
	}
	if !strings.Contains(string(saida), "--- PASS: TestCenarioLigasForaDeOrdem") {
		t.Fatalf("a execução interna não rodou o cenário (saída sem PASS):\n%s", saida)
	}
}

// TestCenarioLigasForaDeOrdem aplica todas as migrações, inclusive a fixture
// posterior, e depois remove as tabelas e o registro da migração fixa de
// ligas. O conjunto isolado (base + fixa + fixture) fica
// com uma lacuna abaixo da versão mais alta, como no deploy que aplicou a
// migração posterior antes da Change 5. Pronto deve recusar a lacuna e o up
// deve aplicar só a Change 5, sem repetir a mais alta.
func TestCenarioLigasForaDeOrdem(t *testing.T) {
	if os.Getenv(variavelFixtureLigas) != "1" {
		t.Skip("executado só por TestMigracoesLigasForaDeOrdem, que embute a fixture com go -overlay")
	}

	pool := bancoDeTeste(t)
	exigirMigracaoDeLigas(t)
	conjunto := conjuntoBaseComLigas(true)

	subir(t, pool)
	if versao := versaoAplicada(t, pool); versao != versaoFixturePosteriorLigas {
		t.Fatalf("versão registrada = %d; esperada %d (fixture posterior)", versao, versaoFixturePosteriorLigas)
	}
	if marcador := marcadorPosteriorDeLigas(t, pool); marcador != "preservar" {
		t.Fatalf("marcador da fixture posterior = %q; esperado %q", marcador, "preservar")
	}

	// Simula a base que já aplicou a posterior e ainda não recebeu a
	// Change 5: remove as tabelas e as linhas de versão da Change 5.
	for _, tabela := range tabelasDaChange5EmOrdemDeRemocao {
		if _, err := pool.Exec(t.Context(), `DROP TABLE IF EXISTS `+tabela+` CASCADE`); err != nil {
			t.Fatalf("remover a tabela %q para simular a lacuna: %v", tabela, err)
		}
	}
	// Só a migração fixa de ligas sai do registro; versões alheias aplicadas
	// continuam registradas e aplicadas, com os próprios esquemas intactos.
	resultado, err := pool.Exec(t.Context(), `DELETE FROM goose_db_version WHERE version_id = $1`, versaoMigracaoLigas)
	if err != nil {
		t.Fatalf("apagar a versão da migração de ligas %q: %v", nomeMigracaoLigas, err)
	}
	if linhas := resultado.RowsAffected(); linhas != 1 {
		t.Fatalf("linhas apagadas da versão %d = %d; esperada 1", versaoMigracaoLigas, linhas)
	}
	conferirConjuntoAplicado(t, pool, conjunto,
		append(versoesDeNomes(t, migracoesPublicadasAteChange4), versaoFixturePosteriorLigas))
	if versao := versaoAplicada(t, pool); versao != versaoFixturePosteriorLigas {
		t.Fatalf("versão mais alta depois de remover a Change 5 = %d; esperada %d", versao, versaoFixturePosteriorLigas)
	}

	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Fatal("Pronto retornou nil com as migrações da Change 5 pendentes abaixo da versão mais alta; o readyz deveria responder 503")
	}

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações da Change 5 fora de ordem, sem repetir a posterior: %v", err)
	}
	if versao := versaoAplicada(t, pool); versao != versaoFixturePosteriorLigas {
		t.Fatalf("versão mais alta depois do up fora de ordem = %d; esperada %d sem reaplicar a posterior", versao, versaoFixturePosteriorLigas)
	}
	if !versaoEstaAplicada(t, pool, versaoMigracaoLigas) {
		t.Errorf("migração de ligas %q não registrada como aplicada depois do up fora de ordem", nomeMigracaoLigas)
	}
	conferirConjuntoAplicado(t, pool, conjunto, versoesDeNomes(t, conjunto))
	for _, tabela := range tabelasDaChange5 {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q não existe depois do up fora de ordem", tabela)
		}
	}
	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de sanar a lacuna: %v", err)
	}
	if marcador := marcadorPosteriorDeLigas(t, pool); marcador != "preservar" {
		t.Errorf("a fixture posterior foi reaplicada: marcador = %q; esperado %q", marcador, "preservar")
	}
}

func marcadorPosteriorDeLigas(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var marcador string
	if err := pool.QueryRow(t.Context(), `SELECT marcador FROM fixture_posterior_ligas_teste WHERE id = 1`).Scan(&marcador); err != nil {
		t.Fatalf("ler o marcador da fixture posterior: %v", err)
	}
	return marcador
}
