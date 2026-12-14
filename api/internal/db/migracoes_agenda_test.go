package db_test

// TestMigracoesAgenda cobre a tarefa 1.1 da change agenda e fixa o contrato
// de esquema do item "Persistência, publicação e recorrência" do design: o
// pedido de publicação idempotente por admin e as ocorrências de eventos do
// clube. Os cenários usam os bancos descartáveis de dbtest e falham enquanto
// a migração da Agenda não existir; não dependem de símbolos Go da
// implementação, só do esquema PostgreSQL. Autorização, recorrência e avisos
// ficam para as tarefas 2.x/3.x.
//
// CONTRATO DE ESQUEMA PARA A TAREFA 1.2
//
// A migração da tarefa 1.2 é exatamente 20261214120000_agenda.sql: acima
// da última migração publicada antes desta change (20261212120200).
// Migrações de outras changes com timestamp posterior à base não fazem
// parte da 1.2 nem são tratadas como dela: os cenários históricos isolam
// o conjunto base publicada + essa migração. Nenhuma migração desta change
// reescreve tabela publicada: só cria as duas tabelas novas abaixo, usando
// text+CHECK no lugar de enums e, como no B03 (treinos), uuid com
// gen_random_uuid() e instantes com default now(). O Down remove exatamente
// o que o Up criou (a ocorrência antes do pedido, respeitando a FK).
//
// club_event_creation_requests
//   id uuid PK default gen_random_uuid(); admin_user_id uuid NOT NULL
//   REFERENCES users(id); idempotency_key text NOT NULL CHECK btrim<>''
//   e length<=200; content_hash text NOT NULL CHECK ^[0-9a-f]{64}$
//   (impressão do conteúdo normalizado, como em B03); created_at
//   timestamptz NOT NULL default now(). UNIQUE (admin_user_id,
//   idempotency_key): o banco garante a unicidade da chave por admin; a
//   mesma chave com conteúdo diferente é conflito de aplicação.
//
// club_events
//   id uuid PK default gen_random_uuid(); creation_request_id uuid NOT NULL
//   REFERENCES club_event_creation_requests(id) (todas as ocorrências de
//   uma publicação, inclusive a série semanal, vinculam-se ao mesmo
//   pedido); category_id text REFERENCES categories(id), NULL = audiência
//   geral; type text NOT NULL CHECK IN ('game','friendly','tryout','social');
//   title text NOT NULL CHECK btrim<>''; starts_at timestamptz NOT NULL;
//   location text NOT NULL CHECK btrim<>''; description text CHECK (NULL ou
//   btrim<>''); revision integer NOT NULL default 1 CHECK >0; created_at/
//   updated_at timestamptz NOT NULL default now(); cancelled_at
//   timestamptz (NULL enquanto vigente). Índice de leitura por
//   (category_id, starts_at) ao menos, como no calendário mensal.

import (
	"database/sql"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
)

// nomeMigracaoAgenda é a identidade fixa da migração da tarefa 1.2.
// Qualquer outra versão posterior à base pertence a outra change e não é
// revertida, apagada ou contada como a migração da Agenda.
const nomeMigracaoAgenda = "20261214120000_agenda.sql"

// versaoMigracaoAgenda é a versão goose de nomeMigracaoAgenda.
const versaoMigracaoAgenda int64 = 20261214120000

// versaoBaseAgenda é a última versão publicada antes da Agenda
// (20261212120200_charge_cancellations.sql): o ponto até onde o cenário
// de base publicada sobe antes de aplicar só a Agenda.
const versaoBaseAgenda int64 = 20261212120200

// migracoesPublicadasAntesDaAgenda são as migrações que a Agenda encontra no
// banco de quem já passou pelas changes anteriores.
var migracoesPublicadasAntesDaAgenda = []string{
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
	"20261209120000_cobrancas.sql",
	"20261209120100_club_settings_pix.sql",
	"20261211220000_ligas_e_convocacao.sql",
	"20261211220100_push_deliveries_liga.sql",
	"20261212120000_charge_receipts.sql",
	"20261212120100_charge_receipt_reviews.sql",
	"20261212120200_charge_cancellations.sql",
}

// tabelasDaAgenda é o contrato de tabelas novas desta change, na ordem de
// criação: as ocorrências dependem do pedido de publicação.
var tabelasDaAgenda = []string{
	"club_event_creation_requests",
	"club_events",
}

// tiposValidosDeEvento são os tipos estáveis de evento do clube (B08): jogo,
// amistoso, seletiva e confraternização, nos slugs do contrato.
var tiposValidosDeEvento = []string{"game", "friendly", "tryout", "social"}

// colunaEsperadaAgenda descreve uma coluna esperada no esquema. Padrao vazio
// significa que o default não é conferido.
type colunaEsperadaAgenda struct {
	Nome   string
	Tipo   string
	Nulo   string
	Padrao string
}

// contratoDeColunasDaAgenda fixa nomes, tipos, nulabilidade e defaults que
// os testes exercitam e que a migração da tarefa 1.2 precisa implementar.
// UUIDs gerados e instantes de criação seguem o padrão do B03.
var contratoDeColunasDaAgenda = map[string][]colunaEsperadaAgenda{
	"club_event_creation_requests": {
		{"id", "uuid", "NO", "gen_random_uuid()"},
		{"admin_user_id", "uuid", "NO", ""},
		{"idempotency_key", "text", "NO", ""},
		{"content_hash", "text", "NO", ""},
		{"created_at", "timestamp with time zone", "NO", "now()"},
	},
	"club_events": {
		{"id", "uuid", "NO", "gen_random_uuid()"},
		{"creation_request_id", "uuid", "NO", ""},
		{"category_id", "text", "YES", ""},
		{"type", "text", "NO", ""},
		{"title", "text", "NO", ""},
		{"starts_at", "timestamp with time zone", "NO", ""},
		{"location", "text", "NO", ""},
		{"description", "text", "YES", ""},
		{"revision", "integer", "NO", "1"},
		{"created_at", "timestamp with time zone", "NO", "now()"},
		{"updated_at", "timestamp with time zone", "NO", "now()"},
		{"cancelled_at", "timestamp with time zone", "YES", ""},
	},
}

func TestMigracoesAgenda(t *testing.T) {
	t.Run("Banco vazio recebe o esquema da Agenda", cenarioAgendaBancoVazio)
	t.Run("Base publicada ganha o esquema preservando dados", cenarioAgendaBasePublicada)
	t.Run("Pedido de publicação é único por chave e admin", cenarioAgendaPedidoUnico)
	t.Run("Evento respeita FKs, audiência geral, tipos e revisão", cenarioAgendaEventoIntegro)
	t.Run("Repetir o up não reaplica a Agenda", cenarioAgendaUpRepetido)
	t.Run("Reverter e reaplicar restaura o esquema da Agenda", cenarioAgendaReversao)
}

func cenarioAgendaBancoVazio(t *testing.T) {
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
	for _, publicado := range migracoesPublicadasAntesDaAgenda {
		if !contemNome(nomes, publicado) {
			t.Errorf("migração publicada %q sumiu do catálogo; a Agenda não pode reescrever a base", publicado)
		}
	}

	// O Up roda antes de qualquer asserção de esquema: enquanto a migração
	// da Agenda não existir, o vermelho prova a ausência das tabelas depois
	// do Goose, e não apenas a ausência do arquivo no catálogo.
	subir(t, pool)

	if !contemNome(nomes, nomeMigracaoAgenda) {
		t.Errorf("migração %q ausente do catálogo depois do Up; o esquema de eventos do clube não foi criado e o teste fica vermelho", nomeMigracaoAgenda)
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

	for _, tabela := range tabelasDaAgenda {
		conferirColunasDaAgenda(t, pool, tabela)
	}
	// Leitura do calendário por categoria e início (design, decisão 1).
	exigirIndiceDaAgenda(t, pool, "club_events", "category_id", "starts_at")

	if obtidas := categorias(t, pool); len(obtidas) != 4 {
		t.Errorf("catálogo tem %d categorias depois das migrações da Agenda; esperadas 4", len(obtidas))
	}
	for _, tabela := range tabelasDaAgenda {
		if tabelaExiste(t, pool, tabela) {
			if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
				t.Errorf("a migração populou %q com %d linha(s); esperado esquema vazio", tabela, total)
			}
		}
	}

	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de aplicar todas as migrações: %v", err)
	}
	saida := status(t, pool)
	if contemNome(nomes, nomeMigracaoAgenda) {
		if linha := linhaDoStatus(t, saida, nomeMigracaoAgenda); !linhaAplicada.MatchString(linha) {
			t.Errorf("status não indicou a migração %q como aplicada (linha %q)", nomeMigracaoAgenda, linha)
		}
	}
}

func cenarioAgendaBasePublicada(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDaAgenda(t)
	// O provider é limitado ao conjunto base publicada + Agenda: este
	// cenário não aplica nem reverte nenhum arquivo de outra change.
	provedor := provedorBaseComAgenda(t, pool)
	if _, err := provedor.UpTo(t.Context(), versaoBaseAgenda); err != nil {
		t.Fatalf("aplicar a base publicada até a versão %d: %v", versaoBaseAgenda, err)
	}
	conferirConjuntoAplicado(t, pool, conjuntoBaseComAgenda(),
		versoesDeNomes(t, migracoesPublicadasAntesDaAgenda))

	// A base publicada tem catálogo, contas, fichas, treinos, etapas e
	// cobranças; nada de pedidos ou eventos do clube.
	for _, tabela := range tabelasDaAgenda {
		if tabelaExiste(t, pool, tabela) {
			t.Fatalf("tabela %q já existe na base publicada; esperado esquema só depois da Agenda", tabela)
		}
	}
	inicio := time.Date(2027, 1, 15, 22, 30, 0, 0, time.UTC)
	atleta := criarAtletaDeTreino(t, pool, "agenda.base.atleta@siena.invalid", "masc_comp")
	admin := criarAdminDeTreino(t, pool, "agenda.base.admin@siena.invalid")
	aviso := inserirAvisoDeTreino(t, pool, atleta, "masc_comp", "agenda_event", "agenda-base:evento")
	treino := inserirSessaoDeTreino(t, pool, "masc_comp", inicio)
	etapa := inserirEtapaDeLiga(t, pool, "masc_comp", inicio)

	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Fatal("Pronto aceitou a base publicada com a migração da Agenda pendente; o readyz deveria responder 503")
	}

	if _, err := provedor.Up(t.Context()); err != nil {
		t.Fatalf("aplicar a migração da Agenda sobre a base publicada: %v", err)
	}

	for _, tabela := range tabelasDaAgenda {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q não existe depois de atualizar a base publicada", tabela)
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
	if chaveDoAviso != "agenda-base:evento" {
		t.Errorf("chave do aviso preservado = %q; esperada %q", chaveDoAviso, "agenda-base:evento")
	}
	var treinoExiste bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM training_sessions WHERE id = $1::uuid)`, treino).Scan(&treinoExiste); err != nil {
		t.Fatalf("consultar o treino da base preservado: %v", err)
	}
	if !treinoExiste {
		t.Error("o treino da base não sobreviveu à migração")
	}
	var etapaExiste bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM league_stages WHERE id = $1::uuid)`, etapa).Scan(&etapaExiste); err != nil {
		t.Fatalf("consultar a etapa da base preservada: %v", err)
	}
	if !etapaExiste {
		t.Error("a etapa da base não sobreviveu à migração")
	}

	for _, tabela := range tabelasDaAgenda {
		if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
			t.Errorf("tabela %q tem %d linha(s) ao chegar na base publicada; esperada vazia", tabela, total)
		}
	}
	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de atualizar a base publicada: %v", err)
	}
}

func cenarioAgendaPedidoUnico(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDaAgenda(t)
	subir(t, pool)

	admin := criarAdminDeTreino(t, pool, "agenda.pedido.admin@siena.invalid")
	outroAdmin := criarAdminDeTreino(t, pool, "agenda.pedido.admin2@siena.invalid")

	t.Run("Chave é única por admin, com defaults do B03", func(t *testing.T) {
		hashValido := strings.Repeat("a", 64)
		pedido := inserirPedidoDaAgenda(t, pool, admin, "publicacao-1", hashValido)
		if len(pedido) != 36 {
			t.Errorf("id do pedido = %q; esperado UUID gerado pelo default", pedido)
		}

		var (
			adminGravado string
			chaveGravada string
			hashGravado  string
			criadoEm     time.Time
		)
		if err := pool.QueryRow(t.Context(), `
SELECT admin_user_id::text, idempotency_key, content_hash, created_at
FROM club_event_creation_requests
WHERE id = $1::uuid`, pedido).Scan(&adminGravado, &chaveGravada, &hashGravado, &criadoEm); err != nil {
			t.Fatalf("reler o pedido válido: %v", err)
		}
		if adminGravado != admin || chaveGravada != "publicacao-1" || hashGravado != hashValido {
			t.Errorf("pedido = admin %q, chave %q, hash %q; esperados os valores inseridos", adminGravado, chaveGravada, hashGravado)
		}
		if criadoEm.IsZero() {
			t.Error("created_at do pedido é zero; esperado preenchido pelo default")
		}

		// A mesma chave do mesmo admin falha com qualquer conteúdo: o banco
		// garante a unicidade e a aplicação compara o hash para devolver a
		// publicação original ou conflito.
		for _, caso := range []struct {
			nome string
			hash string
		}{
			{"mesmo conteúdo", hashValido},
			{"conteúdo diferente", strings.Repeat("b", 64)},
		} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, 'publicacao-1', $2)`, admin, caso.hash); err == nil {
				t.Errorf("banco aceitou a segunda chave %q do mesmo admin (%s)", "publicacao-1", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23505")
			}
		}

		// A mesma chave para outro admin e outra chave para o mesmo admin
		// são pedidos distintos e válidos.
		inserirPedidoDaAgenda(t, pool, outroAdmin, "publicacao-1", hashValido)
		inserirPedidoDaAgenda(t, pool, admin, "publicacao-2", hashValido)
		if total := contarLinhasDeTreino(t, pool, "club_event_creation_requests"); total != 3 {
			t.Errorf("pedidos gravados = %d; esperados 3", total)
		}
	})

	t.Run("Chave e impressão seguem o padrão do B03", func(t *testing.T) {
		hashValido := strings.Repeat("a", 64)
		for _, caso := range []struct {
			nome  string
			chave string
			hash  string
		}{
			{"chave em branco", "   ", hashValido},
			{"chave acima de 200 caracteres", strings.Repeat("k", 201), hashValido},
			{"hash curto", "publicacao-hash-curto", strings.Repeat("a", 63)},
			{"hash longo", "publicacao-hash-longo", strings.Repeat("a", 65)},
			{"hash em maiúsculas", "publicacao-hash-maiusculo", strings.Repeat("A", 64)},
			{"hash fora do hexadecimal", "publicacao-hash-invalido", strings.Repeat("g", 64)},
			{"hash vazio", "publicacao-hash-vazio", ""},
		} {
			if _, err := pool.Exec(t.Context(), `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, $2, $3)`, admin, caso.chave, caso.hash); err == nil {
				t.Errorf("banco aceitou pedido com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		// A fronteira válida: chave de exatos 200 caracteres com hash
		// hexadecimal minúsculo de 64 caracteres.
		inserirPedidoDaAgenda(t, pool, outroAdmin, strings.Repeat("k", 200), hashValido)

		if _, err := pool.Exec(t.Context(), `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ('00000000-0000-0000-0000-000000000000', 'publicacao-orfa', $1)`, hashValido); err == nil {
			t.Error("banco aceitou pedido de admin inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}

		for _, caso := range []struct {
			nome string
			sql  string
			args []any
		}{
			{"admin nulo", `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES (NULL, 'publicacao-nula-admin', $1)`, []any{hashValido}},
			{"chave nula", `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, NULL, $2)`, []any{admin, hashValido}},
			{"hash nulo", `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, 'publicacao-nula-hash', NULL)`, []any{admin}},
		} {
			if _, err := pool.Exec(t.Context(), caso.sql, caso.args...); err == nil {
				t.Errorf("banco aceitou pedido com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23502")
			}
		}
	})
}

func cenarioAgendaEventoIntegro(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDaAgenda(t)
	subir(t, pool)

	admin := criarAdminDeTreino(t, pool, "agenda.evento.admin@siena.invalid")
	pedido := inserirPedidoDaAgenda(t, pool, admin, "evento-1", strings.Repeat("a", 64))
	inicio := time.Date(2027, 1, 15, 22, 30, 0, 0, time.UTC) // 19h30 em São Paulo

	t.Run("Evento válido grava defaults e vínculo com o pedido", func(t *testing.T) {
		evento := inserirEventoDaAgenda(t, pool, pedido, "fem_base", "friendly", "Amistoso de teste", inicio, "Ginásio Siena", "")
		if len(evento) != 36 {
			t.Errorf("id do evento = %q; esperado UUID gerado pelo default", evento)
		}

		var (
			pedidoGravado  string
			categoria      sql.NullString
			tipo           string
			titulo         string
			inicioLido     time.Time
			local          string
			descricao      sql.NullString
			revisao        int
			criadoEm       time.Time
			atualizadoEm   time.Time
			canceladoEm    sql.NullTime
		)
		if err := pool.QueryRow(t.Context(), `
SELECT creation_request_id::text, category_id, type, title, starts_at, location,
       description, revision, created_at, updated_at, cancelled_at
FROM club_events
WHERE id = $1::uuid`, evento).Scan(
			&pedidoGravado, &categoria, &tipo, &titulo, &inicioLido, &local,
			&descricao, &revisao, &criadoEm, &atualizadoEm, &canceladoEm); err != nil {
			t.Fatalf("reler o evento válido: %v", err)
		}
		if pedidoGravado != pedido {
			t.Errorf("creation_request_id = %q; esperado o pedido %q", pedidoGravado, pedido)
		}
		if !categoria.Valid || categoria.String != "fem_base" {
			t.Errorf("category_id = %q (nulável=%t); esperado %q", categoria.String, categoria.Valid, "fem_base")
		}
		if tipo != "friendly" || titulo != "Amistoso de teste" || local != "Ginásio Siena" {
			t.Errorf("evento = tipo %q, título %q, local %q; esperados os valores inseridos", tipo, titulo, local)
		}
		if !inicioLido.Equal(inicio) {
			t.Errorf("starts_at = %v; esperado %v", inicioLido, inicio)
		}
		if descricao.Valid {
			t.Errorf("description = %q no evento sem descrição; esperado nulo (opcional)", descricao.String)
		}
		if revisao != 1 {
			t.Errorf("revision inicial = %d; esperada 1 (default)", revisao)
		}
		if criadoEm.IsZero() || atualizadoEm.IsZero() {
			t.Errorf("created_at/updated_at = %v/%v; esperados preenchidos pelos defaults", criadoEm, atualizadoEm)
		}
		if canceladoEm.Valid {
			t.Errorf("cancelled_at = %v no evento novo; esperado nulo", canceladoEm.Time)
		}
	})

	t.Run("Audiência geral é category_id nulo", func(t *testing.T) {
		geral := inserirEventoDaAgenda(t, pool, pedido, "", "social", "Confraternização geral", inicio.Add(24*time.Hour), "Sede do clube", "Aberto a todas as categorias")

		var (
			categoria sql.NullString
			descricao sql.NullString
		)
		if err := pool.QueryRow(t.Context(), `
SELECT category_id, description
FROM club_events
WHERE id = $1::uuid`, geral).Scan(&categoria, &descricao); err != nil {
			t.Fatalf("reler o evento de audiência geral: %v", err)
		}
		if categoria.Valid {
			t.Errorf("category_id = %q no evento geral; esperado nulo", categoria.String)
		}
		if !descricao.Valid || descricao.String != "Aberto a todas as categorias" {
			t.Errorf("description = %q (nulável=%t); esperado o texto inserido", descricao.String, descricao.Valid)
		}

		// A audiência fica gravada por ocorrência: uma consulta pelo evento
		// geral a encontra sem categoria e a do recorte acha só a sua.
		var gerais, daCategoria int
		if err := pool.QueryRow(t.Context(), `
SELECT
  (SELECT count(*) FROM club_events WHERE category_id IS NULL),
  (SELECT count(*) FROM club_events WHERE category_id = 'fem_base')`).Scan(&gerais, &daCategoria); err != nil {
			t.Fatalf("contar por audiência: %v", err)
		}
		if gerais != 1 || daCategoria != 1 {
			t.Errorf("contagens = gerais %d, fem_base %d; esperadas 1 e 1", gerais, daCategoria)
		}

		// Publicar para uma categoria e depois tornar geral (e voltar) é uma
		// mudança de audiência gravável na mesma ocorrência.
		restrito := inserirEventoDaAgenda(t, pool, pedido, "masc_comp", "game", "Jogo de teste", inicio.Add(48*time.Hour), "Ginásio Siena", "")
		if _, err := pool.Exec(t.Context(), `
UPDATE club_events SET category_id = NULL WHERE id = $1::uuid`, restrito); err != nil {
			t.Fatalf("tornar o evento de audiência geral: %v", err)
		}
		if _, err := pool.Exec(t.Context(), `
UPDATE club_events SET category_id = 'fem_comp' WHERE id = $1::uuid`, restrito); err != nil {
			t.Fatalf("restringir o evento à categoria fem_comp: %v", err)
		}
		var categoriaFinal sql.NullString
		if err := pool.QueryRow(t.Context(), `
SELECT category_id FROM club_events WHERE id = $1::uuid`, restrito).Scan(&categoriaFinal); err != nil {
			t.Fatalf("reler a audiência final: %v", err)
		}
		if !categoriaFinal.Valid || categoriaFinal.String != "fem_comp" {
			t.Errorf("category_id final = %q (nulável=%t); esperado %q", categoriaFinal.String, categoriaFinal.Valid, "fem_comp")
		}
	})

	t.Run("Categoria e pedido são FKs obrigatórias quando presentes", func(t *testing.T) {
		if _, err := inserirEventoBrutoDaAgenda(t, pool, pedido, "cat_inexistente", "game", "Evento órfão", inicio, "Ginásio Siena", "", 1, sql.NullTime{}); err == nil {
			t.Error("banco aceitou evento em categoria inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
		if _, err := inserirEventoBrutoDaAgenda(t, pool, "00000000-0000-0000-0000-000000000000", "fem_base", "game", "Evento órfão", inicio, "Ginásio Siena", "", 1, sql.NullTime{}); err == nil {
			t.Error("banco aceitou evento vinculado a pedido inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location)
VALUES (NULL, 'fem_base', 'game', 'Evento sem pedido', $1, 'Ginásio Siena')`, inicio); err == nil {
			t.Error("banco aceitou evento sem pedido de publicação")
		} else {
			exigirCodigoPg(t, err, "23502")
		}

		evento := inserirEventoDaAgenda(t, pool, pedido, "fem_base", "tryout", "Seletiva de teste", inicio.Add(72*time.Hour), "Ginásio Siena", "")
		if _, err := pool.Exec(t.Context(), `
UPDATE club_events SET category_id = 'cat_inexistente' WHERE id = $1::uuid`, evento); err == nil {
			t.Error("banco aceitou mover o evento para categoria inexistente")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
		if _, err := pool.Exec(t.Context(), `
UPDATE club_events
SET creation_request_id = '00000000-0000-0000-0000-000000000000'
WHERE id = $1::uuid`, evento); err == nil {
			t.Error("banco aceitou vincular o evento a pedido inexistente em atualização")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
		// A categoria com eventos fica protegida da exclusão, como nas
		// demais FKs de categoria da base.
		if _, err := pool.Exec(t.Context(), `DELETE FROM categories WHERE id = 'fem_base'`); err == nil {
			t.Error("banco apagou a categoria com eventos ainda existentes")
		} else {
			exigirCodigoPg(t, err, "23503")
		}
	})

	t.Run("Tipos: os quatro do B08, nenhum outro", func(t *testing.T) {
		for _, tipo := range tiposValidosDeEvento {
			id := inserirEventoDaAgenda(t, pool, pedido, "masc_base", tipo, "Evento "+tipo, inicio.Add(96*time.Hour), "Ginásio Siena", "")
			var tipoGravado string
			if err := pool.QueryRow(t.Context(), `
SELECT type FROM club_events WHERE id = $1::uuid`, id).Scan(&tipoGravado); err != nil {
				t.Fatalf("reler o evento do tipo %q: %v", tipo, err)
			}
			if tipoGravado != tipo {
				t.Errorf("tipo gravado = %q; esperado %q", tipoGravado, tipo)
			}
		}

		for _, tipoInvalido := range []string{"training", "jogo", "Game", "GAME", "", "friendly "} {
			if _, err := inserirEventoBrutoDaAgenda(t, pool, pedido, "fem_base", tipoInvalido, "Evento inválido", inicio, "Ginásio Siena", "", 1, sql.NullTime{}); err == nil {
				t.Errorf("banco aceitou evento com tipo %q fora do catálogo", tipoInvalido)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location)
VALUES ($1::uuid, 'fem_base', NULL, 'Evento sem tipo', $2, 'Ginásio Siena')`, pedido, inicio); err == nil {
			t.Error("banco aceitou evento sem tipo")
		} else {
			exigirCodigoPg(t, err, "23502")
		}

		// A restrição vale também na edição, e a mutação rejeitada preserva
		// o tipo gravado.
		turno := inserirEventoDaAgenda(t, pool, pedido, "fem_base", "social", "Evento do turno", inicio.Add(120*time.Hour), "Sede do clube", "")
		if _, err := pool.Exec(t.Context(), `
UPDATE club_events SET type = 'training' WHERE id = $1::uuid`, turno); err == nil {
			t.Error("banco aceitou mudar o tipo para fora do catálogo")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		var tipoPreservado string
		if err := pool.QueryRow(t.Context(), `
SELECT type FROM club_events WHERE id = $1::uuid`, turno).Scan(&tipoPreservado); err != nil {
			t.Fatalf("reler o tipo depois da mutação rejeitada: %v", err)
		}
		if tipoPreservado != "social" {
			t.Errorf("tipo depois da mutação rejeitada = %q; esperado %q preservado", tipoPreservado, "social")
		}
	})

	t.Run("Textos, início e revisão restritos", func(t *testing.T) {
		for _, caso := range []struct {
			nome      string
			titulo    string
			local     string
			descricao string
		}{
			{"título em branco", " ", "Ginásio Siena", ""},
			{"local em branco", "Evento", " ", ""},
			{"descrição em branco", "Evento", "Ginásio Siena", " "},
		} {
			if _, err := inserirEventoBrutoDaAgenda(t, pool, pedido, "fem_base", "game", caso.titulo, inicio, caso.local, caso.descricao, 1, sql.NullTime{}); err == nil {
				t.Errorf("banco aceitou evento com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}
		for _, caso := range []struct {
			nome    string
			sql     string
			segundo any
		}{
			{"título nulo", `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location)
VALUES ($1::uuid, 'fem_base', 'game', NULL, $2, 'Ginásio Siena')`, inicio},
			{"local nulo", `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location)
VALUES ($1::uuid, 'fem_base', 'game', 'Evento', $2, NULL)`, inicio},
			{"início nulo", `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location)
VALUES ($1::uuid, 'fem_base', 'game', 'Evento', $2, 'Ginásio Siena')`, nil},
		} {
			if _, err := pool.Exec(t.Context(), caso.sql, pedido, caso.segundo); err == nil {
				t.Errorf("banco aceitou evento com %s", caso.nome)
			} else {
				exigirCodigoPg(t, err, "23502")
			}
		}

		for _, revisao := range []int{0, -1} {
			if _, err := inserirEventoBrutoDaAgenda(t, pool, pedido, "fem_base", "game", "Evento", inicio, "Ginásio Siena", "", revisao, sql.NullTime{}); err == nil {
				t.Errorf("banco aceitou evento com revision %d", revisao)
			} else {
				exigirCodigoPg(t, err, "23514")
			}
		}

		evento := inserirEventoDaAgenda(t, pool, pedido, "fem_base", "game", "Evento da revisão", inicio.Add(144*time.Hour), "Ginásio Siena", "")
		if _, err := pool.Exec(t.Context(), `
UPDATE club_events SET revision = 0 WHERE id = $1::uuid`, evento); err == nil {
			t.Error("banco aceitou zerar a revisão em atualização")
		} else {
			exigirCodigoPg(t, err, "23514")
		}
		var revisaoPreservada int
		if err := pool.QueryRow(t.Context(), `
SELECT revision FROM club_events WHERE id = $1::uuid`, evento).Scan(&revisaoPreservada); err != nil {
			t.Fatalf("reler a revisão depois da mutação rejeitada: %v", err)
		}
		if revisaoPreservada != 1 {
			t.Errorf("revision depois da mutação rejeitada = %d; esperada 1 preservada", revisaoPreservada)
		}

		// A edição incrementa a revisão na mesma linha, e o cancelamento é o
		// instante gravado em cancelled_at.
		cancelamento := inicio.Add(145 * time.Hour)
		if _, err := pool.Exec(t.Context(), `
UPDATE club_events
SET title = 'Evento corrigido', revision = 2, cancelled_at = $2
WHERE id = $1::uuid`, evento, cancelamento); err != nil {
			t.Fatalf("editar e cancelar a ocorrência: %v", err)
		}
		var (
			tituloLido     string
			revisaoLida    int
			canceladoLido  sql.NullTime
		)
		if err := pool.QueryRow(t.Context(), `
SELECT title, revision, cancelled_at FROM club_events WHERE id = $1::uuid`, evento).Scan(
			&tituloLido, &revisaoLida, &canceladoLido); err != nil {
			t.Fatalf("reler a ocorrência editada e cancelada: %v", err)
		}
		if tituloLido != "Evento corrigido" || revisaoLida != 2 {
			t.Errorf("ocorrência = título %q, revision %d; esperados o título corrigido e a revisão 2", tituloLido, revisaoLida)
		}
		if !canceladoLido.Valid || !canceladoLido.Time.Equal(cancelamento) {
			t.Errorf("cancelled_at = %v depois do cancelamento; esperado %v", canceladoLido, cancelamento)
		}
	})

	t.Run("Série compartilha o pedido de publicação", func(t *testing.T) {
		pedidoSerie := inserirPedidoDaAgenda(t, pool, admin, "serie-semanal", strings.Repeat("c", 64))
		for i := 0; i < 3; i++ {
			inserirEventoDaAgenda(t, pool, pedidoSerie, "fem_base", "game", "Jogo da série", inicio.Add(time.Duration(i)*7*24*time.Hour), "Ginásio Siena", "")
		}
		var ocorrencias int
		if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM club_events WHERE creation_request_id = $1::uuid`, pedidoSerie).Scan(&ocorrencias); err != nil {
			t.Fatalf("contar as ocorrências da série: %v", err)
		}
		if ocorrencias != 3 {
			t.Errorf("ocorrências vinculadas ao pedido da série = %d; esperadas 3", ocorrencias)
		}
	})
}

func cenarioAgendaUpRepetido(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDaAgenda(t)
	// Provider limitado ao conjunto base publicada + Agenda, aplicado
	// duas vezes neste cenário: nenhum arquivo alheio entra no up.
	provedor := provedorBaseComAgenda(t, pool)
	if _, err := provedor.Up(t.Context()); err != nil {
		t.Fatalf("aplicar a base publicada com a Agenda: %v", err)
	}
	antes := dumpEsquema(t, pool)
	// A reexecução é conferida sobre o conjunto histórico isolado (base +
	// Agenda): versões de outras changes não entram na comparação.
	versoesAntes := versoesDoConjuntoAplicadas(t, pool, conjuntoBaseComAgenda())
	linhasAntes := linhasGoose(t, pool)

	admin := criarAdminDeTreino(t, pool, "agenda.up.admin@siena.invalid")
	pedido := inserirPedidoDaAgenda(t, pool, admin, "up-repetido", strings.Repeat("a", 64))
	inicio := time.Date(2027, 1, 15, 22, 30, 0, 0, time.UTC)
	evento := inserirEventoDaAgenda(t, pool, pedido, "masc_comp", "friendly", "Evento preservado", inicio, "Ginásio Siena", "")

	if _, err := provedor.Up(t.Context()); err != nil {
		t.Fatalf("repetir o up do conjunto base publicada mais Agenda: %v", err)
	}

	if depois := dumpEsquema(t, pool); depois != antes {
		t.Fatalf("esquema mudou na segunda execução do up:\nantes:\n%s\ndepois:\n%s", antes, depois)
	}
	conferirConjuntoAplicado(t, pool, conjuntoBaseComAgenda(),
		versoesDeNomes(t, conjuntoBaseComAgenda()))
	if depois := versoesDoConjuntoAplicadas(t, pool, conjuntoBaseComAgenda()); !reflect.DeepEqual(depois, versoesAntes) {
		t.Fatalf("versões do conjunto mudaram na segunda execução do up: antes = %v, depois = %v", versoesAntes, depois)
	}
	if depois := linhasGoose(t, pool); depois != linhasAntes {
		t.Fatalf("goose_db_version ganhou linhas na segunda execução do up: antes = %d, depois = %d", linhasAntes, depois)
	}
	var existe bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM club_events WHERE id = $1::uuid)`, evento).Scan(&existe); err != nil {
		t.Fatalf("consultar o evento preservado: %v", err)
	}
	if !existe {
		t.Error("a segunda execução do up removeu o evento gravado")
	}
	var pedidos int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM club_event_creation_requests WHERE id = $1::uuid`, pedido).Scan(&pedidos); err != nil {
		t.Fatalf("contar o pedido preservado: %v", err)
	}
	if pedidos != 1 {
		t.Errorf("pedidos preservados = %d; esperado 1", pedidos)
	}
}

func cenarioAgendaReversao(t *testing.T) {
	pool := bancoDeTeste(t)
	exigirMigracaoDaAgenda(t)
	// Provider limitado ao conjunto base publicada + Agenda: o Down
	// único e o re-up deste cenário não tocam arquivos de outras changes.
	provedor := provedorBaseComAgenda(t, pool)
	if _, err := provedor.Up(t.Context()); err != nil {
		t.Fatalf("aplicar a base publicada com a Agenda: %v", err)
	}
	antes := dumpEsquema(t, pool)

	inicio := time.Date(2027, 1, 15, 22, 30, 0, 0, time.UTC)
	atleta := criarAtletaDeTreino(t, pool, "agenda.reversao.atleta@siena.invalid", "masc_base")
	admin := criarAdminDeTreino(t, pool, "agenda.reversao.admin@siena.invalid")
	aviso := inserirAvisoDeTreino(t, pool, atleta, "masc_base", "agenda_event", "agenda-reversao:evento")
	treino := inserirSessaoDeTreino(t, pool, "masc_base", inicio)
	etapa := inserirEtapaDeLiga(t, pool, "masc_base", inicio)
	pedido := inserirPedidoDaAgenda(t, pool, admin, "reversao", strings.Repeat("a", 64))
	inserirEventoDaAgenda(t, pool, pedido, "masc_base", "social", "Evento da reversão", inicio, "Sede do clube", "")

	if _, err := provedor.Down(t.Context()); err != nil {
		t.Fatalf("reverter a migração da Agenda: %v", err)
	}

	// A reversão isolada remove só o esquema da Agenda: o conjunto histórico
	// volta às migrações publicadas antes dela e as tabelas da base
	// continuam de pé, com os dados. Versões alheias fora do conjunto não
	// são contadas como a base nem como a Agenda.
	conferirConjuntoAplicado(t, pool, conjuntoBaseComAgenda(),
		versoesDeNomes(t, migracoesPublicadasAntesDaAgenda))
	for _, tabela := range tabelasDaAgenda {
		if tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q continuou existindo depois de reverter a Agenda", tabela)
		}
	}
	for _, tabela := range []string{"users", "athlete_profiles", "categories", "notifications", "training_sessions", "league_stages"} {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("reverter a Agenda removeu a tabela da base %q", tabela)
		}
	}
	var totalDeContas int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM users
WHERE id IN ($1::uuid, $2::uuid)`, atleta, admin).Scan(&totalDeContas); err != nil {
		t.Fatalf("contar as contas depois de reverter a Agenda: %v", err)
	}
	if totalDeContas != 2 {
		t.Errorf("contas da base depois de reverter a Agenda = %d; esperadas 2 preservadas", totalDeContas)
	}
	var chaveDoAviso string
	if err := pool.QueryRow(t.Context(), `
SELECT source_event_key
FROM notifications
WHERE id = $1::uuid`, aviso).Scan(&chaveDoAviso); err != nil {
		t.Fatalf("o aviso da base não sobreviveu à reversão: %v", err)
	}
	if chaveDoAviso != "agenda-reversao:evento" {
		t.Errorf("chave do aviso preservado = %q; esperada %q", chaveDoAviso, "agenda-reversao:evento")
	}
	var treinoExiste bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM training_sessions WHERE id = $1::uuid)`, treino).Scan(&treinoExiste); err != nil {
		t.Fatalf("consultar o treino depois de reverter a Agenda: %v", err)
	}
	if !treinoExiste {
		t.Error("o treino da base não sobreviveu à reversão")
	}
	var etapaExiste bool
	if err := pool.QueryRow(t.Context(), `
SELECT EXISTS (SELECT 1 FROM league_stages WHERE id = $1::uuid)`, etapa).Scan(&etapaExiste); err != nil {
		t.Fatalf("consultar a etapa depois de reverter a Agenda: %v", err)
	}
	if !etapaExiste {
		t.Error("a etapa da base não sobreviveu à reversão")
	}
	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Error("Pronto aceitou a base publicada com a migração da Agenda pendente")
	}

	if _, err := provedor.Up(t.Context()); err != nil {
		t.Fatalf("reaplicar a migração da Agenda depois da reversão: %v", err)
	}
	conferirConjuntoAplicado(t, pool, conjuntoBaseComAgenda(),
		versoesDeNomes(t, conjuntoBaseComAgenda()))
	if depois := dumpEsquema(t, pool); depois != antes {
		t.Fatalf("esquema depois de reaplicar a Agenda difere do original:\nantes:\n%s\ndepois:\n%s", antes, depois)
	}
	var nomeDoAtleta string
	if err := pool.QueryRow(t.Context(), `
SELECT name
FROM athlete_profiles
WHERE user_id = $1::uuid`, atleta).Scan(&nomeDoAtleta); err != nil {
		t.Fatalf("a ficha do atleta não sobreviveu à reversão: %v", err)
	}
	if nomeDoAtleta == "" {
		t.Error("a ficha do atleta ficou sem nome depois de reaplicar a Agenda")
	}
	for _, tabela := range tabelasDaAgenda {
		if total := contarLinhasDeTreino(t, pool, tabela); total != 0 {
			t.Errorf("tabela %q tem %d linha(s) depois de reaplicar a Agenda; esperada vazia", tabela, total)
		}
	}
}

// exigirMigracaoDaAgenda falha de forma explícita enquanto a migração fixa
// da tarefa 1.2 não existe no catálogo: é o vermelho esperado da tarefa 1.1
// antes da implementação. Só a identidade fixa conta como a migração da
// Agenda; qualquer outra versão posterior à base é de outra change, mesmo
// que exista uma migração posterior alheia no catálogo.
func exigirMigracaoDaAgenda(t *testing.T) {
	t.Helper()
	if !contemNome(migracoesNoDisco(t), nomeMigracaoAgenda) {
		t.Fatalf("migração %q ausente do catálogo; o esquema de eventos do clube não existe e o teste fica vermelho", nomeMigracaoAgenda)
	}
}

// conjuntoBaseComAgenda é o conjunto histórico isolado dos cenários de base,
// reexecução e reversão: as migrações publicadas antes desta change mais a
// migração fixa da tarefa 1.2. Versões de outras changes ficam fora do
// conjunto e nunca são revertidas, apagadas ou contadas como a da Agenda.
func conjuntoBaseComAgenda() []string {
	conjunto := make([]string, 0, len(migracoesPublicadasAntesDaAgenda)+1)
	conjunto = append(conjunto, migracoesPublicadasAntesDaAgenda...)
	conjunto = append(conjunto, nomeMigracaoAgenda)
	return conjunto
}

// provedorBaseComAgenda devolve um goose.Provider cujo catálogo é realmente
// limitado ao conjunto base publicada + Agenda: só os arquivos de
// conjuntoBaseComAgenda entram no MapFS, lidos de migrations/ na própria
// pasta do pacote. Um provider assim montado nunca aplica nem reverte um
// arquivo alheio, mesmo que uma migração posterior de outra change esteja
// embutida no binário. Os cenários que o usam chamam
// exigirMigracaoDaAgenda antes de construí-lo.
func provedorBaseComAgenda(t *testing.T, pool *pgxpool.Pool) *goose.Provider {
	t.Helper()
	catalogo := fstest.MapFS{}
	for _, nome := range conjuntoBaseComAgenda() {
		conteudo, err := os.ReadFile("migrations/" + nome)
		if err != nil {
			t.Fatalf("ler a migração %q para o catálogo isolado: %v", nome, err)
		}
		catalogo[nome] = &fstest.MapFile{Data: conteudo}
	}
	conexao := stdlib.OpenDBFromPool(pool)
	provedor, err := goose.NewProvider(goose.DialectPostgres, conexao, catalogo)
	if err != nil {
		conexao.Close()
		t.Fatalf("preparar o provider isolado da base com a Agenda: %v", err)
	}
	t.Cleanup(func() {
		conexao.Close()
	})
	return provedor
}

func conferirColunasDaAgenda(t *testing.T, pool *pgxpool.Pool, tabela string) {
	t.Helper()
	if !tabelaExiste(t, pool, tabela) {
		t.Errorf("tabela %q não existe depois das migrações da Agenda", tabela)
		return
	}
	colunas, conhecida := contratoDeColunasDaAgenda[tabela]
	if !conhecida {
		t.Fatalf("sem contrato de colunas para %q", tabela)
	}
	for _, esperada := range colunas {
		if !colunaExiste(t, pool, tabela, esperada.Nome) {
			t.Errorf("coluna %s.%s não existe depois das migrações da Agenda", tabela, esperada.Nome)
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

// exigirIndiceDaAgenda exige um índice cujo prefixo de colunas é o informado,
// na ordem: colunas extras depois do prefixo (como o id de desempate das
// demais tabelas) são aceitas.
func exigirIndiceDaAgenda(t *testing.T, pool *pgxpool.Pool, tabela string, colunas ...string) {
	t.Helper()
	prefixo := strings.Join(colunas, `\s*,\s*`)
	ultima := colunas[len(colunas)-1]
	padrao := regexp.MustCompile(`\(\s*` + prefixo[:len(prefixo)-len(ultima)] + regexp.QuoteMeta(ultima) + `(\s*,|\s*\))`)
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
	t.Errorf("tabela %q não tem índice começando por (%s) na ordem esperada", tabela, strings.Join(colunas, ", "))
}

// inserirPedidoDaAgenda grava um pedido válido omitindo id e created_at,
// para exercitar os defaults do B03.
func inserirPedidoDaAgenda(t *testing.T, pool *pgxpool.Pool, admin, chave, hash string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, $2, $3)
RETURNING id::text`, admin, chave, hash).Scan(&id); err != nil {
		t.Fatalf("inserir o pedido %q do admin %s: %v", chave, admin, err)
	}
	return id
}

// inserirEventoDaAgenda grava um evento válido omitindo id, revisão,
// timestamps e cancelled_at, para exercitar os defaults. Categoria vazia
// grava NULL (audiência geral) e descrição vazia grava NULL (opcional).
func inserirEventoDaAgenda(t *testing.T, pool *pgxpool.Pool, pedido, categoria, tipo, titulo string, inicio time.Time, local, descricao string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location, description)
VALUES ($1::uuid, NULLIF($2::text, ''), $3, $4, $5, $6, NULLIF($7::text, ''))
RETURNING id::text`,
		pedido, categoria, tipo, titulo, inicio, local, descricao).Scan(&id); err != nil {
		t.Fatalf("inserir o evento %q (%s) em %v: %v", titulo, tipo, inicio, err)
	}
	return id
}

// inserirEventoBrutoDaAgenda insere com revisão e cancelamento explicitados
// e devolve o erro do banco sem falhar o teste, para conferir as restrições.
func inserirEventoBrutoDaAgenda(t *testing.T, pool *pgxpool.Pool, pedido, categoria, tipo, titulo string,
	inicio time.Time, local, descricao string, revisao int, cancelado sql.NullTime) (string, error) {
	t.Helper()
	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location, description, revision, cancelled_at)
VALUES ($1::uuid, NULLIF($2::text, ''), $3, $4, $5, $6, NULLIF($7::text, ''), $8, $9)
RETURNING id::text`,
		pedido, categoria, tipo, titulo, inicio, local, descricao, revisao, cancelado).Scan(&id)
	return id, err
}
