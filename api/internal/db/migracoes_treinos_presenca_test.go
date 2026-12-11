package db_test

// TestMigracoesTreinosEPresenca cobre a tarefa 1.1 da Change 4 e fixa o
// contrato de esquema de D1, D3, D4 e do Migration Plan: sessões e respostas,
// idempotência da criação por admin, inscrições de Web Push, fases de lembrete
// e a fila de disparos. Os cenários usam os bancos descartáveis de dbtest e
// falham enquanto as tabelas não existirem; não dependem de símbolos Go da
// implementação, só do esquema PostgreSQL.
//
// CONTRATO DE ESQUEMA PARA A TAREFA 1.2
//
// As migrações da Change 4 seguem YYYYMMDDHHMMSS_descricao.sql, com versão
// acima de versaoBaseChange3 (20261208120200) e abaixo de 20270101000000 (a
// fixture da Change 7). Nenhuma delas altera tabela publicada: só criam as seis
// tabelas novas abaixo, usando text+CHECK no lugar de enums e uuid com
// gen_random_uuid() como na base. O Down de cada migração remove exatamente o
// que o Up criou; no conjunto, a remoção respeita a ordem inversa das FKs.
//
// training_sessions
//   id uuid PK default gen_random_uuid(); category_id text NOT NULL REFERENCES
//   categories(id); title text NOT NULL CHECK btrim<>''; starts_at timestamptz
//   NOT NULL; ends_at timestamptz CHECK (NULL ou > starts_at); location text
//   NOT NULL CHECK btrim<>''; notes text CHECK (NULL ou btrim<>''); series_id
//   uuid; revision integer NOT NULL default 1 CHECK >0; created_at/updated_at
//   timestamptz NOT NULL default now(). Índice (category_id, starts_at, id).
//
// training_creation_requests (idempotência da criação por admin)
//   id uuid PK default gen_random_uuid(); admin_user_id uuid NOT NULL
//   REFERENCES users(id) ON DELETE CASCADE; idempotency_key text NOT NULL
//   CHECK btrim<>'' e length<=200; content_hash text NOT NULL CHECK
//   ^[0-9a-f]{64}$ (SHA-256 hex do conteúdo normalizado: categoria, título,
//   início/fim em UTC, local, observações e fim da série); series_id uuid NOT
//   NULL default gen_random_uuid() (série devolvida no replay); created_at
//   timestamptz NOT NULL default now(). UNIQUE (admin_user_id,
//   idempotency_key). Mesma chave com hash diferente é conflito de aplicação;
//   o banco garante a unicidade da chave.
//
// training_attendance
//   training_id uuid NOT NULL REFERENCES training_sessions(id) ON DELETE
//   CASCADE; athlete_id uuid NOT NULL REFERENCES athlete_profiles(user_id) ON
//   DELETE CASCADE; status text NOT NULL CHECK IN
//   ('pending','going','absent'); reason text CHECK IN
//   ('work','studies','health','travel','injury','other'); note text CHECK
//   (NULL ou btrim<>'' e char_length<=140, contando caracteres e não bytes);
//   revision integer NOT NULL default 1
//   CHECK >0; updated_at timestamptz NOT NULL default now(). PRIMARY KEY
//   (training_id, athlete_id). CHECK (status='absent' OR (reason IS NULL AND
//   note IS NULL)) e CHECK (status<>'absent' OR reason IS NOT NULL). Motivo
//   mapeia os chips de A14: Trabalho/Estudos/Saúde/Viagem/Lesão/Outro.
//
// push_subscriptions
//   id uuid PK default gen_random_uuid(); user_id uuid NOT NULL REFERENCES
//   users(id) ON DELETE CASCADE; installation_id uuid NOT NULL; endpoint text
//   NOT NULL CHECK começa com https:// e length<=2048; p256dh text NOT NULL
//   CHECK length<=200; auth text NOT NULL CHECK length<=100; status text NOT
//   NULL default 'active' CHECK IN ('active','disabled'); welcome_consent
//   boolean NOT NULL default false; created_at/updated_at timestamptz NOT NULL
//   default now(). UNIQUE (endpoint, installation_id); UNIQUE parcial de
//   endpoint WHERE status='active' (um titular por destino); UNIQUE parcial de
//   installation_id WHERE status='active' (uma inscrição ativa por instalação).
//
// training_reminder_phases
//   id uuid PK default gen_random_uuid(); training_id uuid NOT NULL REFERENCES
//   training_sessions(id) ON DELETE CASCADE; phase text NOT NULL CHECK IN
//   ('24h','5h','manual'); created_at timestamptz NOT NULL default now().
//   UNIQUE (training_id, phase): a fase consumida é a vaga do disparo.
//
// push_deliveries
//   id uuid PK default gen_random_uuid(); source_event_key text NOT NULL CHECK
//   btrim<>'' e length<=300; subscription_id uuid NOT NULL REFERENCES
//   push_subscriptions(id) ON DELETE CASCADE; notification_id uuid REFERENCES
//   notifications(id) ON DELETE SET NULL; training_id uuid REFERENCES
//   training_sessions(id) ON DELETE CASCADE; phase text CHECK IN
//   ('24h','5h','manual'); status text NOT NULL default 'pending' CHECK IN
//   ('pending','sending','sent','failed','uncertain'); attempts integer NOT
//   NULL default 0 CHECK >=0; last_attempt_at/sent_at timestamptz; created_at
//   timestamptz NOT NULL default now(). UNIQUE (source_event_key,
//   subscription_id); CHECK ((training_id IS NULL) = (phase IS NULL)).

import (
	"database/sql"
	"errors"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
)

const (
	// versaoBaseChange3 é a última migração publicada pela Change 3. As
	// migrações da Change 4 chegam depois dela por timestamp, sem reescrever o
	// que já foi publicado.
	versaoBaseChange3 int64 = 20261208120200
	// versaoFixtureChange7 é a migração sintética embutida pelo harness de
	// overlay, como se a Change 7 já estivesse aplicada.
	versaoFixtureChange7 int64 = 20270101000000
)

// migracoesPublicadasAteChange3 são as migrações que a Change 4 encontra no
// banco de quem já passou pelas Changes 2 e 3.
var migracoesPublicadasAteChange3 = []string{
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
}

// tabelasDaChange4 é o contrato de tabelas novas da Change 4. Nenhuma migração
// desta Change altera as tabelas publicadas; a ordem abaixo é a de criação.
var tabelasDaChange4 = []string{
	"training_sessions",
	"training_creation_requests",
	"training_attendance",
	"push_subscriptions",
	"training_reminder_phases",
	"push_deliveries",
}

// tabelasDaChange4EmOrdemDeRemocao respeita as dependências das FKs para
// simular a lacuna do harness fora de ordem.
var tabelasDaChange4EmOrdemDeRemocao = []string{
	"push_deliveries",
	"training_reminder_phases",
	"training_attendance",
	"training_creation_requests",
	"push_subscriptions",
	"training_sessions",
}

// colunaDoContrato descreve uma coluna esperada no esquema. Padrao vazio
// significa que o default não é conferido.
type colunaDoContrato struct {
	Nome   string
	Tipo   string
	Nulo   string
	Padrao string
}

// contratoDeColunasDaChange4 fixa os nomes, tipos e nulabilidade que os testes
// usam e que a migração da tarefa 1.2 precisa implementar. IDs e FKs seguem o
// padrão uuid da base; instantes são timestamptz em UTC.
var contratoDeColunasDaChange4 = map[string][]colunaDoContrato{
	"training_sessions": {
		{"id", "uuid", "NO", "gen_random_uuid()"},
		{"category_id", "text", "NO", ""},
		{"title", "text", "NO", ""},
		{"starts_at", "timestamp with time zone", "NO", ""},
		{"ends_at", "timestamp with time zone", "YES", ""},
		{"location", "text", "NO", ""},
		{"notes", "text", "YES", ""},
		{"series_id", "uuid", "YES", ""},
		{"revision", "integer", "NO", "1"},
		{"created_at", "timestamp with time zone", "NO", "now()"},
		{"updated_at", "timestamp with time zone", "NO", "now()"},
	},
	"training_creation_requests": {
		{"id", "uuid", "NO", "gen_random_uuid()"},
		{"admin_user_id", "uuid", "NO", ""},
		{"idempotency_key", "text", "NO", ""},
		{"content_hash", "text", "NO", ""},
		{"series_id", "uuid", "NO", "gen_random_uuid()"},
		{"created_at", "timestamp with time zone", "NO", "now()"},
	},
	"training_attendance": {
		{"training_id", "uuid", "NO", ""},
		{"athlete_id", "uuid", "NO", ""},
		{"status", "text", "NO", ""},
		{"reason", "text", "YES", ""},
		{"note", "text", "YES", ""},
		{"revision", "integer", "NO", "1"},
		{"updated_at", "timestamp with time zone", "NO", "now()"},
	},
	"push_subscriptions": {
		{"id", "uuid", "NO", "gen_random_uuid()"},
		{"user_id", "uuid", "NO", ""},
		{"installation_id", "uuid", "NO", ""},
		{"endpoint", "text", "NO", ""},
		{"p256dh", "text", "NO", ""},
		{"auth", "text", "NO", ""},
		{"status", "text", "NO", "'active'"},
		{"welcome_consent", "boolean", "NO", "false"},
		{"created_at", "timestamp with time zone", "NO", "now()"},
		{"updated_at", "timestamp with time zone", "NO", "now()"},
	},
	"training_reminder_phases": {
		{"id", "uuid", "NO", "gen_random_uuid()"},
		{"training_id", "uuid", "NO", ""},
		{"phase", "text", "NO", ""},
		{"created_at", "timestamp with time zone", "NO", "now()"},
	},
	"push_deliveries": {
		{"id", "uuid", "NO", "gen_random_uuid()"},
		{"source_event_key", "text", "NO", ""},
		{"subscription_id", "uuid", "NO", ""},
		{"notification_id", "uuid", "YES", ""},
		{"training_id", "uuid", "YES", ""},
		{"phase", "text", "YES", ""},
		{"status", "text", "NO", "'pending'"},
		{"attempts", "integer", "NO", "0"},
		{"last_attempt_at", "timestamp with time zone", "YES", ""},
		{"sent_at", "timestamp with time zone", "YES", ""},
		{"created_at", "timestamp with time zone", "NO", "now()"},
	},
}

func TestMigracoesTreinosEPresenca(t *testing.T) {
	t.Run("Banco vazio recebe o esquema de treinos e presença", cenarioTreinosBancoVazio)
	t.Run("Base da Change 3 ganha o esquema preservando dados", cenarioTreinosBaseAnterior)
	t.Run("Integridade referencial e estado da presença", cenarioTreinosIntegridade)
	t.Run("Criação idempotente, inscrições e disparos únicos", cenarioTreinosUnicidade)
	t.Run("Repetir o up não reaplica a Change 4", cenarioTreinosUpRepetido)
	t.Run("Reverter e reaplicar restaura o esquema da Change 4", cenarioTreinosReversao)
}

func cenarioTreinosBancoVazio(t *testing.T) {
	pool := bancoDeTeste(t)
	nomes := migracoesNoDisco(t)
	novas := migracoesDaChange4(t)
	if len(novas) == 0 {
		t.Fatalf("nenhuma migração da Change 4 encontrada acima de %d; o esquema de treinos não existe e o teste fica vermelho", versaoBaseChange3)
	}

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
	for _, publicado := range migracoesPublicadasAteChange3 {
		if !contemNomePublicado(nomes, publicado) {
			t.Errorf("migração publicada %q sumiu do catálogo; a Change 4 não pode reescrever a base", publicado)
		}
	}
	for _, nova := range novas {
		versao := versaoDe(t, nova)
		if versao <= versaoBaseChange3 {
			t.Errorf("migração da Change 4 %q tem versão %d; esperada acima de %d", nova, versao, versaoBaseChange3)
		}
		if versao >= versaoFixtureChange7 {
			t.Errorf("migração da Change 4 %q tem versão %d; esperada abaixo de %d (fixture da Change 7)", nova, versao, versaoFixtureChange7)
		}
	}

	subir(t, pool)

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

	for _, tabela := range tabelasDaChange4 {
		conferirTabelaDoContrato(t, pool, tabela)
	}
	exigirIndiceDeTreino(t, pool, "training_sessions", "category_id", "starts_at", "id")

	if obtidas := categorias(t, pool); len(obtidas) != 4 {
		t.Errorf("catálogo tem %d categorias depois das migrações da Change 4; esperadas 4", len(obtidas))
	}
	for _, tabela := range []string{"training_sessions", "training_creation_requests", "push_subscriptions"} {
		if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
			t.Errorf("a migração populou %q com %d linha(s); esperado esquema vazio", tabela, total)
		}
	}

	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de aplicar todas as migrações: %v", err)
	}
	saida := status(t, pool)
	for _, nome := range novas {
		if linha := linhaDoStatus(t, saida, nome); !linhaAplicada.MatchString(linha) {
			t.Errorf("status não indicou a migração %q como aplicada (linha %q)", nome, linha)
		}
	}
}

func cenarioTreinosBaseAnterior(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)
	descerAteBaseChange3(t, pool)

	// A base da Change 3 tem catálogo, contas, fichas e avisos; nada de
	// treinos, inscrições ou fila de disparo.
	atleta := criarAtletaDeTreino(t, pool, "treino.base.atleta@siena.invalid", "masc_comp")
	admin := criarAdminDeTreino(t, pool, "treino.base.admin@siena.invalid")
	aviso := inserirAvisoDeTreino(t, pool, atleta, "masc_comp", "training_reminder_24h", "treino-base:24h")

	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Fatal("Pronto aceitou a base da Change 3 com as migrações da Change 4 pendentes; o readyz deveria responder 503")
	}

	subir(t, pool)

	for _, tabela := range tabelasDaChange4 {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q não existe depois de atualizar a base da Change 3", tabela)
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
	if chaveDoAviso != "treino-base:24h" {
		t.Errorf("chave do aviso preservado = %q; esperada %q", chaveDoAviso, "treino-base:24h")
	}

	for _, tabela := range tabelasDaChange4 {
		if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
			t.Errorf("tabela %q tem %d linha(s) ao chegar na base da Change 3; esperada vazia", tabela, total)
		}
	}
	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de atualizar a base da Change 3: %v", err)
	}
}

func cenarioTreinosIntegridade(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)

	atleta1 := criarAtletaDeTreino(t, pool, "treino.integridade.atleta1@siena.invalid", "masc_comp")
	atleta2 := criarAtletaDeTreino(t, pool, "treino.integridade.atleta2@siena.invalid", "masc_comp")
	atleta3 := criarAtletaDeTreino(t, pool, "treino.integridade.atleta3@siena.invalid", "masc_comp")
	atleta4 := criarAtletaDeTreino(t, pool, "treino.integridade.atleta4@siena.invalid", "masc_comp")

	inicio := time.Date(2026, 12, 10, 22, 30, 0, 0, time.UTC) // 19h30 em São Paulo
	treino := inserirSessaoDeTreino(t, pool, "masc_comp", inicio)

	t.Run("Sessão exige categoria existente e intervalo válido", func(t *testing.T) {
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ('cat_inexistente', 'Treino', $1, 'Ginásio Siena')`, inicio); err == nil {
			t.Error("banco aceitou treino em categoria inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}

		for _, fim := range []time.Time{inicio, inicio.Add(-time.Hour)} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location)
VALUES ('masc_comp', 'Treino', $1, $2, 'Ginásio Siena')`, inicio, fim); err == nil {
				t.Errorf("banco aceitou término %v não posterior ao início %v", fim, inicio)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		for _, caso := range []struct {
			nome string
			sql  string
			args []any
		}{
			{"título em branco", `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ('masc_comp', ' ', $1, 'Ginásio Siena')`, []any{inicio}},
			{"local em branco", `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ('masc_comp', 'Treino', $1, ' ')`, []any{inicio}},
			{"observação em branco", `
INSERT INTO training_sessions (category_id, title, starts_at, location, notes)
VALUES ('masc_comp', 'Treino', $1, 'Ginásio Siena', ' ')`, []any{inicio}},
			{"revisão zero", `
INSERT INTO training_sessions (category_id, title, starts_at, location, revision)
VALUES ('masc_comp', 'Treino', $1, 'Ginásio Siena', 0)`, []any{inicio}},
		} {
			if _, err := pool.Exec(t.Context(), caso.sql, caso.args...); err == nil {
				t.Errorf("banco aceitou treino com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		serie := "9f1c2f7e-3b4a-4c5d-8e6f-0a1b2c3d4e5f"
		var completa string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location, notes, series_id)
VALUES ('masc_comp', 'Treino completo', $1, $2, 'Ginásio Siena', 'Chegar 15 minutos antes', $3::uuid)
RETURNING id::text`, inicio, inicio.Add(90*time.Minute), serie).Scan(&completa); err != nil {
			t.Fatalf("inserir treino completo: %v", err)
		}
		var serieGravada string
		var fimGravado time.Time
		var revisao int
		var observacao sql.NullString
		if err := pool.QueryRow(t.Context(), `
SELECT series_id::text, ends_at, revision, notes
FROM training_sessions
WHERE id = $1::uuid`, completa).Scan(&serieGravada, &fimGravado, &revisao, &observacao); err != nil {
			t.Fatalf("reler o treino completo: %v", err)
		}
		if serieGravada != serie {
			t.Errorf("series_id gravado = %q; esperado %q", serieGravada, serie)
		}
		if !fimGravado.Equal(inicio.Add(90 * time.Minute)) {
			t.Errorf("ends_at gravado = %v; esperado %v", fimGravado, inicio.Add(90*time.Minute))
		}
		if revisao != 1 {
			t.Errorf("revision inicial = %d; esperada 1", revisao)
		}
		if !observacao.Valid || observacao.String != "Chegar 15 minutos antes" {
			t.Errorf("notes gravada = %q (nulável=%t); esperada a observação informada", observacao.String, observacao.Valid)
		}
	})

	t.Run("Presença restringe estado, motivo e observação", func(t *testing.T) {
		inserirPresencaDeTreino(t, pool, treino, atleta1, "going", "", "")
		inserirPresencaDeTreino(t, pool, treino, atleta2, "absent", "injury", "Entorse no tornozelo")
		inserirPresencaDeTreino(t, pool, treino, atleta3, "pending", "", "")

		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, $2::uuid, 'maybe')`, treino, atleta4); err == nil {
			t.Error("banco aceitou estado de presença fora de pending/going/absent")
		} else {
			exigirCodigoPg(t, err, "23514")
		}

		for _, caso := range []struct {
			nome   string
			estado string
			motivo any
			nota   any
		}{
			{"ausência sem motivo", "absent", nil, nil},
			{"confirmação com motivo", "going", "work", nil},
			{"pendente com observação", "pending", nil, "Justificativa"},
			{"motivo fora do catálogo", "absent", "sick", nil},
			{"observação acima de 140 caracteres", "absent", "other", strings.Repeat("a", 141)},
			{"observação em branco", "absent", "other", "   "},
		} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status, reason, note)
VALUES ($1::uuid, $2::uuid, $3, NULLIF($4::text, ''), NULLIF($5::text, ''))`,
				treino, atleta4, caso.estado, caso.motivo, caso.nota); err == nil {
				t.Errorf("banco aceitou presença com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, $2::uuid, 'going')`, treino, atleta1); err == nil {
			t.Error("banco aceitou segunda resposta do mesmo atleta no mesmo treino")
		} else {
			exigirCodigoPg(t, err, "23505")
		}

		notaNoLimite := strings.Repeat("á", 140)
		inserirPresencaDeTreino(t, pool, treino, atleta4, "absent", "travel", notaNoLimite)
		var revisao int
		if err := pool.QueryRow(t.Context(), `
SELECT revision
FROM training_attendance
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treino, atleta4).Scan(&revisao); err != nil {
			t.Fatalf("ler a revisão da presença: %v", err)
		}
		if revisao != 1 {
			t.Errorf("revision inicial da presença = %d; esperada 1", revisao)
		}

		if _, err := pool.Exec(t.Context(), `
UPDATE training_attendance
SET status = 'going'
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treino, atleta4); err == nil {
			t.Error("banco aceitou trocar para going mantendo motivo e observação")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		if _, err := pool.Exec(t.Context(), `
UPDATE training_attendance
SET status = 'going', reason = NULL, note = NULL, revision = revision + 1, updated_at = now()
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treino, atleta4); err != nil {
			t.Fatalf("trocar para going limpando motivo e observação: %v", err)
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ('00000000-0000-0000-0000-000000000000', $1::uuid, 'going')`, atleta1); err == nil {
			t.Error("banco aceitou presença em treino inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, '00000000-0000-0000-0000-000000000000', 'going')`, treino); err == nil {
			t.Error("banco aceitou presença de atleta inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})

	t.Run("Exclusões em cascata preservam a integridade", func(t *testing.T) {
		outroTreino := inserirSessaoDeTreino(t, pool, "fem_base", inicio.Add(24*time.Hour))
		inserirPresencaDeTreino(t, pool, outroTreino, atleta1, "going", "", "")

		if _, err := pool.Exec(t.Context(), `DELETE FROM training_sessions WHERE id = $1::uuid`, outroTreino); err != nil {
			t.Fatalf("apagar o treino com presença: %v", err)
		}
		if total := contarPresencasDoTreino(t, pool, outroTreino); total != 0 {
			t.Errorf("apagar o treino deixou %d presença(s); esperado cascata", total)
		}

		if _, err := pool.Exec(t.Context(), `DELETE FROM users WHERE id = $1::uuid`, atleta2); err != nil {
			t.Fatalf("apagar a conta do atleta ausente: %v", err)
		}
		if total := contarPresencasDoAtleta(t, pool, atleta2); total != 0 {
			t.Errorf("apagar a conta deixou %d presença(s); esperado cascata", total)
		}

		treinoFem := inserirSessaoDeTreino(t, pool, "fem_base", inicio.Add(48*time.Hour))
		if _, err := pool.Exec(t.Context(), `DELETE FROM categories WHERE id = 'fem_base'`); err == nil {
			t.Errorf("banco apagou a categoria com o treino %q ainda existente", treinoFem)
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})
}

func cenarioTreinosUnicidade(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)

	admin := criarAdminDeTreino(t, pool, "treino.unico.admin@siena.invalid")
	outroAdmin := criarAdminDeTreino(t, pool, "treino.unico.admin2@siena.invalid")
	atleta1 := criarAtletaDeTreino(t, pool, "treino.unico.atleta1@siena.invalid", "masc_comp")
	atleta2 := criarAtletaDeTreino(t, pool, "treino.unico.atleta2@siena.invalid", "masc_comp")
	inicio := time.Date(2026, 12, 10, 22, 30, 0, 0, time.UTC)
	treino := inserirSessaoDeTreino(t, pool, "masc_comp", inicio)

	t.Run("Criação por admin é idempotente pela chave", func(t *testing.T) {
		hash := strings.Repeat("a", 64)
		var serie string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO training_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, 'criacao-1', $2)
RETURNING series_id::text`, admin, hash).Scan(&serie); err != nil {
			t.Fatalf("gravar a chave de criação: %v", err)
		}
		if len(serie) != 36 {
			t.Errorf("series_id devolvido = %q; esperado UUID", serie)
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, 'criacao-1', $2)`, admin, strings.Repeat("b", 64)); err == nil {
			t.Error("banco aceitou a mesma chave de criação do mesmo admin com conteúdo diferente")
		} else {
			exigirCodigoPg(t, err, "23505")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, 'criacao-1', $2)`, outroAdmin, hash); err != nil {
			t.Fatalf("gravar a mesma chave para outro admin: %v", err)
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, 'criacao-2', $2)`, admin, hash); err != nil {
			t.Fatalf("gravar outra chave do mesmo admin: %v", err)
		}

		for _, caso := range []struct {
			nome  string
			chave string
			hash  string
		}{
			{"hash curto", "criacao-hash-curto", strings.Repeat("a", 63)},
			{"hash em maiúsculas", "criacao-hash-maiusculo", strings.Repeat("A", 64)},
			{"chave em branco", "   ", strings.Repeat("a", 64)},
			{"chave acima de 200", strings.Repeat("k", 201), strings.Repeat("a", 64)},
		} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO training_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, $2, $3)`, admin, caso.chave, caso.hash); err == nil {
				t.Errorf("banco aceitou criação idempotente com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ('00000000-0000-0000-0000-000000000000', 'criacao-orfa', $1)`, hash); err == nil {
			t.Error("banco aceitou chave de criação de admin inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})

	t.Run("Inscrição é única por instalação e por destino ativo", func(t *testing.T) {
		instalacaoA := "11111111-1111-4111-8111-111111111111"
		instalacaoB := "22222222-2222-4222-8222-222222222222"
		instalacaoC := "33333333-3333-4333-8333-333333333333"
		endpointA := "https://push.example.test/inscricao-a"
		endpointB := "https://push.example.test/inscricao-b"
		endpointC := "https://push.example.test/inscricao-c"

		subA := inserirInscricaoDeTreino(t, pool, atleta1, instalacaoA, endpointA, true)
		subB := inserirInscricaoDeTreino(t, pool, atleta1, instalacaoB, endpointB, false)
		var status string
		var consentimento bool
		if err := pool.QueryRow(t.Context(), `
SELECT status, welcome_consent
FROM push_subscriptions
WHERE id = $1::uuid`, subA).Scan(&status, &consentimento); err != nil {
			t.Fatalf("ler a inscrição recém-criada: %v", err)
		}
		if status != "active" || !consentimento {
			t.Errorf("inscrição = status %q, consentimento %t; esperados active e true", status, consentimento)
		}
		if subA == subB {
			t.Errorf("as duas instalações receberam a mesma inscrição %q", subA)
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES ($1::uuid, $2::uuid, $3, $4, $5)`,
			atleta1, instalacaoA, endpointA, chaveP256dhSintetica, authSintetico); err == nil {
			t.Error("banco aceitou a mesma inscrição de destino e instalação")
		} else {
			exigirCodigoPg(t, err, "23505")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES ($1::uuid, $2::uuid, $3, $4, $5)`,
			atleta1, instalacaoC, endpointA, chaveP256dhSintetica, authSintetico); err == nil {
			t.Error("banco aceitou o mesmo destino ativo em outra instalação")
		} else {
			exigirCodigoPg(t, err, "23505")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES ($1::uuid, $2::uuid, $3, $4, $5)`,
			atleta1, instalacaoA, endpointC, chaveP256dhSintetica, authSintetico); err == nil {
			t.Error("banco aceitou uma segunda inscrição ativa na mesma instalação")
		} else {
			exigirCodigoPg(t, err, "23505")
		}

		if _, err := pool.Exec(t.Context(), `
UPDATE push_subscriptions
SET status = 'disabled', updated_at = now()
WHERE id = $1::uuid`, subA); err != nil {
			t.Fatalf("desativar a inscrição da instalação A: %v", err)
		}
		subC := inserirInscricaoDeTreino(t, pool, atleta1, instalacaoA, endpointC, false)
		subD := inserirInscricaoDeTreino(t, pool, atleta1, instalacaoC, endpointA, false)
		if subC == subA || subD == subA {
			t.Error("a reinscrição reaproveitou o identificador da inscrição desativada")
		}

		for _, caso := range []struct {
			nome       string
			instalacao string
			endpoint   string
			status     string
		}{
			{"destino sem HTTPS", "77777777-7777-4777-8777-777777777777", "http://push.example.test/inseguro", "active"},
			{"estado fora de active/disabled", "88888888-8888-4888-8888-888888888888", "https://push.example.test/estado", "expired"},
		} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth, status)
VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)`,
				atleta1, caso.instalacao, caso.endpoint, chaveP256dhSintetica, authSintetico, caso.status); err == nil {
				t.Errorf("banco aceitou inscrição com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES ('00000000-0000-0000-0000-000000000000', $1::uuid, $2, $3, $4)`,
			"99999999-9999-4999-8999-999999999999", "https://push.example.test/orfa", chaveP256dhSintetica, authSintetico); err == nil {
			t.Error("banco aceitou inscrição de usuário inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})

	t.Run("Fase é única por treino e disparo por evento", func(t *testing.T) {
		for _, fase := range []string{"24h", "5h", "manual"} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO training_reminder_phases (training_id, phase)
VALUES ($1::uuid, $2)`, treino, fase); err != nil {
				t.Fatalf("gravar a fase %q: %v", fase, err)
			}
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_reminder_phases (training_id, phase)
VALUES ($1::uuid, '24h')`, treino); err == nil {
			t.Error("banco aceitou duas fases iguais para o mesmo treino")
		} else {
			exigirCodigoPg(t, err, "23505")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_reminder_phases (training_id, phase)
VALUES ($1::uuid, '3h')`, treino); err == nil {
			t.Error("banco aceitou fase fora de 24h/5h/manual")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO training_reminder_phases (training_id, phase)
VALUES ('00000000-0000-0000-0000-000000000000', '24h')`); err == nil {
			t.Error("banco aceitou fase de treino inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}

		instalacaoA := "44444444-4444-4444-8444-444444444444"
		instalacaoB := "55555555-5555-4555-8555-555555555555"
		subA := inserirInscricaoDeTreino(t, pool, atleta1, instalacaoA, "https://push.example.test/fila-a", false)
		subB := inserirInscricaoDeTreino(t, pool, atleta2, instalacaoB, "https://push.example.test/fila-b", false)
		aviso := inserirAvisoDeTreino(t, pool, atleta1, "masc_comp", "training_reminder_24h", "treino-fila:"+treino+":24h")
		chaveDoEvento := "training:" + treino + ":24h"

		var entregaComAviso string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO push_deliveries (source_event_key, subscription_id, notification_id, training_id, phase)
VALUES ($1, $2::uuid, $3::uuid, $4::uuid, '24h')
RETURNING id::text`, chaveDoEvento, subA, aviso, treino).Scan(&entregaComAviso); err != nil {
			t.Fatalf("enfileirar o disparo do primeiro aparelho: %v", err)
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO push_deliveries (source_event_key, subscription_id, notification_id, training_id, phase)
VALUES ($1, $2::uuid, $3::uuid, $4::uuid, '24h')`, chaveDoEvento, subA, aviso, treino); err == nil {
			t.Error("banco aceitou dois itens do mesmo evento para a mesma inscrição")
		} else {
			exigirCodigoPg(t, err, "23505")
		}

		var entregaDoOutroAparelho string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO push_deliveries (source_event_key, subscription_id, training_id, phase)
VALUES ($1, $2::uuid, $3::uuid, '24h')
RETURNING id::text`, chaveDoEvento, subB, treino).Scan(&entregaDoOutroAparelho); err != nil {
			t.Fatalf("enfileirar o disparo do segundo aparelho: %v", err)
		}

		for _, caso := range []struct {
			nome string
			sql  string
			args []any
		}{
			{"estado fora da fila", `
INSERT INTO push_deliveries (source_event_key, subscription_id, status)
VALUES ('evento-estado', $1::uuid, 'queued')`, []any{subA}},
			{"tentativas negativas", `
INSERT INTO push_deliveries (source_event_key, subscription_id, attempts)
VALUES ('evento-tentativas', $1::uuid, -1)`, []any{subA}},
			{"treino sem fase", `
INSERT INTO push_deliveries (source_event_key, subscription_id, training_id)
VALUES ('evento-treino', $1::uuid, $2::uuid)`, []any{subA, treino}},
			{"fase sem treino", `
INSERT INTO push_deliveries (source_event_key, subscription_id, phase)
VALUES ('evento-fase', $1::uuid, '24h')`, []any{subA}},
		} {
			if _, err := pool.Exec(t.Context(), caso.sql, caso.args...); err == nil {
				t.Errorf("banco aceitou disparo com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		if _, err := pool.Exec(t.Context(), `
INSERT INTO push_deliveries (source_event_key, subscription_id)
VALUES ('evento-inscricao-orfa', '00000000-0000-0000-0000-000000000000')`); err == nil {
			t.Error("banco aceitou disparo para inscrição inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO push_deliveries (source_event_key, subscription_id, notification_id)
VALUES ('evento-aviso-orfao', $1::uuid, '00000000-0000-0000-0000-000000000000')`, subA); err == nil {
			t.Error("banco aceitou disparo apontando para aviso inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}

		var entregaDeAprovacao string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO push_deliveries (source_event_key, subscription_id)
VALUES ('registration_approved:teste', $1::uuid)
RETURNING id::text`, subB).Scan(&entregaDeAprovacao); err != nil {
			t.Fatalf("enfileirar boas-vindas sem treino: %v", err)
		}

		if _, err := pool.Exec(t.Context(), `DELETE FROM notifications WHERE id = $1::uuid`, aviso); err != nil {
			t.Fatalf("apagar o aviso do disparo: %v", err)
		}
		var avisoDaEntrega sql.NullString
		if err := pool.QueryRow(t.Context(), `
SELECT notification_id::text
FROM push_deliveries
WHERE id = $1::uuid`, entregaComAviso).Scan(&avisoDaEntrega); err != nil {
			t.Fatalf("reler o aviso do disparo: %v", err)
		}
		if avisoDaEntrega.Valid {
			t.Errorf("notification_id = %q depois de apagar o aviso; esperado nulo", avisoDaEntrega.String)
		}

		if _, err := pool.Exec(t.Context(), `DELETE FROM push_subscriptions WHERE id = $1::uuid`, subA); err != nil {
			t.Fatalf("apagar a inscrição do primeiro aparelho: %v", err)
		}
		if total := contarLinhasDeTreino(t, pool, "push_deliveries"); total != 2 {
			t.Errorf("fila depois de apagar a inscrição = %d item(ns); esperados 2 (o outro aparelho e as boas-vindas)", total)
		}
		var existe bool
		if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM push_deliveries WHERE id = $1::uuid)`, entregaDoOutroAparelho).Scan(&existe); err != nil {
			t.Fatalf("consultar o disparo do outro aparelho: %v", err)
		}
		if !existe {
			t.Error("apagar uma inscrição removeu o disparo de outra")
		}
		var total int
		if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM push_deliveries WHERE id = $1::uuid`, entregaDeAprovacao).Scan(&total); err != nil {
			t.Fatalf("consultar o disparo de boas-vindas: %v", err)
		}
		if total != 1 {
			t.Error("apagar uma inscrição removeu o disparo de boas-vindas de outra inscrição")
		}
	})
}

func cenarioTreinosUpRepetido(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)
	antes := dumpEsquema(t, pool)
	versoesAntes := versoesAplicadas(t, pool)
	linhasAntes := linhasGoose(t, pool)

	inicio := time.Date(2026, 12, 10, 22, 30, 0, 0, time.UTC)
	treino := inserirSessaoDeTreino(t, pool, "masc_comp", inicio)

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
	if total := contarLinhasDeTreino(t, pool, "training_sessions"); total != 1 {
		t.Fatalf("a segunda execução do up mexeu nos treinos: total = %d; esperado 1", total)
	}
	var existe bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM training_sessions WHERE id = $1::uuid)`, treino).Scan(&existe); err != nil {
		t.Fatalf("consultar o treino preservado: %v", err)
	}
	if !existe {
		t.Error("a segunda execução do up removeu o treino gravado")
	}
}

func cenarioTreinosReversao(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)
	antes := dumpEsquema(t, pool)

	novas := migracoesDaChange4(t)
	if len(novas) == 0 {
		t.Fatalf("sem migrações da Change 4 não há o que reverter")
	}

	atleta := criarAtletaDeTreino(t, pool, "treino.reversao.atleta@siena.invalid", "masc_base")
	admin := criarAdminDeTreino(t, pool, "treino.reversao.admin@siena.invalid")
	inserirAvisoDeTreino(t, pool, atleta, "masc_base", "agenda_event", "evento-reversao")
	inicio := time.Date(2026, 12, 10, 22, 30, 0, 0, time.UTC)
	treino := inserirSessaoDeTreino(t, pool, "masc_base", inicio)
	inserirPresencaDeTreino(t, pool, treino, atleta, "going", "", "")
	inserirInscricaoDeTreino(t, pool, atleta, "66666666-6666-4666-8666-666666666666", "https://push.example.test/reversao", true)

	for i := len(novas) - 1; i >= 0; i-- {
		if err := db.MigrarDescer(t.Context(), pool); err != nil {
			t.Fatalf("reverter a migração %q: %v", novas[i], err)
		}
	}
	if versao := versaoAplicada(t, pool); versao != versaoBaseChange3 {
		t.Fatalf("versão depois de reverter a Change 4 = %d; esperada a base %d", versao, versaoBaseChange3)
	}
	for _, tabela := range tabelasDaChange4 {
		if tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q continuou existindo depois de reverter a Change 4", tabela)
		}
	}
	for _, tabela := range []string{"users", "athlete_profiles", "categories", "notifications"} {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("reverter a Change 4 removeu a tabela da base %q", tabela)
		}
	}
	var totalDeContas int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM users
WHERE id IN ($1::uuid, $2::uuid)`, atleta, admin).Scan(&totalDeContas); err != nil {
		t.Fatalf("contar as contas depois de reverter a Change 4: %v", err)
	}
	if totalDeContas != 2 {
		t.Errorf("contas da base depois de reverter a Change 4 = %d; esperadas 2 preservadas", totalDeContas)
	}
	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Error("Pronto aceitou a base da Change 3 com as migrações da Change 4 pendentes")
	}

	subir(t, pool)
	if depois := dumpEsquema(t, pool); depois != antes {
		t.Fatalf("esquema depois de reaplicar a Change 4 difere do original:\nantes:\n%s\ndepois:\n%s", antes, depois)
	}
	var nomeDoAtleta string
	if err := pool.QueryRow(t.Context(), `
SELECT name
FROM athlete_profiles
WHERE user_id = $1::uuid`, atleta).Scan(&nomeDoAtleta); err != nil {
		t.Fatalf("a ficha do atleta não sobreviveu à reversão: %v", err)
	}
	if nomeDoAtleta == "" {
		t.Error("a ficha do atleta ficou sem nome depois de reaplicar a Change 4")
	}
	for _, tabela := range tabelasDaChange4 {
		if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
			t.Errorf("tabela %q tem %d linha(s) depois de reaplicar a Change 4; esperada vazia", tabela, total)
		}
	}
}

// migracoesDaChange4 devolve as migrações posteriores à base da Change 3. Este
// worktree recebe só migrações da Change 4 acima dessa base.
func migracoesDaChange4(t *testing.T) []string {
	t.Helper()
	var nomes []string
	for _, nome := range migracoesNoDisco(t) {
		if versaoDe(t, nome) > versaoBaseChange3 {
			nomes = append(nomes, nome)
		}
	}
	return nomes
}

// descerAteBaseChange3 reverte as migrações da Change 4 para recriar a base que
// já passou pela Change 3.
func descerAteBaseChange3(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	novas := migracoesDaChange4(t)
	if len(novas) == 0 {
		t.Fatalf("sem migrações da Change 4, a base da Change 3 não pode ser recriada")
	}
	for i := len(novas) - 1; i >= 0; i-- {
		if err := db.MigrarDescer(t.Context(), pool); err != nil {
			t.Fatalf("reverter a migração %q para voltar à base da Change 3: %v", novas[i], err)
		}
	}
	if versao := versaoAplicada(t, pool); versao != versaoBaseChange3 {
		t.Fatalf("versão depois de voltar à base da Change 3 = %d; esperada = %d", versao, versaoBaseChange3)
	}
}

func contemNomePublicado(nomes []string, alvo string) bool {
	for _, nome := range nomes {
		if nome == alvo {
			return true
		}
	}
	return false
}

func conferirTabelaDoContrato(t *testing.T, pool *pgxpool.Pool, tabela string) {
	t.Helper()
	if !tabelaExiste(t, pool, tabela) {
		t.Errorf("tabela %q não existe depois das migrações da Change 4", tabela)
		return
	}
	colunas, conhecida := contratoDeColunasDaChange4[tabela]
	if !conhecida {
		t.Fatalf("sem contrato de colunas para %q", tabela)
	}
	for _, esperada := range colunas {
		obtida, ok := lerColunaDoContrato(t, pool, tabela, esperada.Nome)
		if !ok {
			continue
		}
		if obtida.Tipo != esperada.Tipo || obtida.Nulo != esperada.Nulo {
			t.Errorf("%s.%s = %s, nulável=%s; esperada %s, nulável=%s",
				tabela, esperada.Nome, obtida.Tipo, obtida.Nulo, esperada.Tipo, esperada.Nulo)
		}
		if esperada.Padrao != "" && !strings.Contains(obtida.Padrao, esperada.Padrao) {
			t.Errorf("%s.%s tem padrão %q; esperado %q", tabela, esperada.Nome, obtida.Padrao, esperada.Padrao)
		}
	}
}

func lerColunaDoContrato(t *testing.T, pool *pgxpool.Pool, tabela, coluna string) (colunaDoContrato, bool) {
	t.Helper()
	var obtida colunaDoContrato
	err := pool.QueryRow(t.Context(), `
SELECT data_type, is_nullable, coalesce(column_default, '')
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
		tabela, coluna).Scan(&obtida.Tipo, &obtida.Nulo, &obtida.Padrao)
	if errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("coluna %s.%s não existe", tabela, coluna)
		return colunaDoContrato{}, false
	}
	if err != nil {
		t.Fatalf("ler a coluna %s.%s: %v", tabela, coluna, err)
	}
	return obtida, true
}

func exigirIndiceDeTreino(t *testing.T, pool *pgxpool.Pool, tabela string, colunas ...string) {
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

const (
	chaveP256dhSintetica = "BOrq-sintetica-chave-p256dh"
	authSintetico        = "auth-sintetico"
)

func criarAtletaDeTreino(t *testing.T, pool *pgxpool.Pool, email, categoria string) string {
	t.Helper()
	var usuarioID string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico', 'athlete', 'active')
RETURNING id::text`, email).Scan(&usuarioID); err != nil {
		t.Fatalf("criar a conta sintética do atleta %q: %v", email, err)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '2005-05-20', 'Central', $3)`,
		usuarioID, "Atleta "+email, categoria); err != nil {
		t.Fatalf("criar a ficha sintética do atleta %q: %v", email, err)
	}
	return usuarioID
}

func criarAdminDeTreino(t *testing.T, pool *pgxpool.Pool, email string) string {
	t.Helper()
	var usuarioID string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico', 'admin', 'active')
RETURNING id::text`, email).Scan(&usuarioID); err != nil {
		t.Fatalf("criar a conta administrativa sintética %q: %v", email, err)
	}
	return usuarioID
}

func inserirSessaoDeTreino(t *testing.T, pool *pgxpool.Pool, categoria string, inicio time.Time) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ($1, 'Treino de teste', $2, 'Ginásio Siena')
RETURNING id::text`, categoria, inicio).Scan(&id); err != nil {
		t.Fatalf("inserir o treino de %q em %v: %v", categoria, inicio, err)
	}
	return id
}

func inserirPresencaDeTreino(t *testing.T, pool *pgxpool.Pool, treino, atleta, estado, motivo, observacao string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status, reason, note)
VALUES ($1::uuid, $2::uuid, $3, NULLIF($4::text, ''), NULLIF($5::text, ''))`,
		treino, atleta, estado, motivo, observacao); err != nil {
		t.Fatalf("inserir a presença %q do atleta %s no treino %s: %v", estado, atleta, treino, err)
	}
}

func inserirInscricaoDeTreino(t *testing.T, pool *pgxpool.Pool, usuario, instalacao, endpoint string, consentimento bool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth, welcome_consent)
VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)
RETURNING id::text`,
		usuario, instalacao, endpoint, chaveP256dhSintetica, authSintetico, consentimento).Scan(&id); err != nil {
		t.Fatalf("inscrever a instalação %s do usuário %s: %v", instalacao, usuario, err)
	}
	return id
}

func inserirAvisoDeTreino(t *testing.T, pool *pgxpool.Pool, destinatario, categoria, tipo, chave string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO notifications (recipient_user_id, category_id, type, source_event_key, title, body)
VALUES ($1::uuid, $2, $3, $4, 'Treino amanhã', 'Corpo do treino')
RETURNING id::text`, destinatario, categoria, tipo, chave).Scan(&id); err != nil {
		t.Fatalf("inserir o aviso de treino %q: %v", chave, err)
	}
	return id
}

func contarLinhasDeTreino(t *testing.T, pool *pgxpool.Pool, tabela string) int {
	t.Helper()
	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM `+tabela).Scan(&total); err != nil {
		t.Fatalf("contar as linhas de %s: %v", tabela, err)
	}
	return total
}

func contarPresencasDoTreino(t *testing.T, pool *pgxpool.Pool, treino string) int {
	t.Helper()
	var total int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM training_attendance
WHERE training_id = $1::uuid`, treino).Scan(&total); err != nil {
		t.Fatalf("contar as presenças do treino %s: %v", treino, err)
	}
	return total
}

func contarPresencasDoAtleta(t *testing.T, pool *pgxpool.Pool, atleta string) int {
	t.Helper()
	var total int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM training_attendance
WHERE athlete_id = $1::uuid`, atleta).Scan(&total); err != nil {
		t.Fatalf("contar as presenças do atleta %s: %v", atleta, err)
	}
	return total
}
