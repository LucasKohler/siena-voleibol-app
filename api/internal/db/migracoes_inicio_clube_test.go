package db_test

// TestMigracoesInicioEClube cobre o Migration Plan e as decisões D3–D5 da
// Change 3 no esquema: contato do perfil, revisão e preferências, comissão
// escopada pela categoria e caixa de notificações com deduplicação. Os
// cenários usam bancos descartáveis do dbtest e recriam a base da Change 2
// pelas próprias migrações publicadas.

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

// versaoBaseChange2 é a última migração publicada pela Change 2 (autenticação
// e onboarding). As migrações da Change 3 chegam depois dela, por timestamp,
// sem reescrever o que já foi publicado.
const versaoBaseChange2 int64 = 20261207190000

// migracoesPublicadasNaChange2 são as migrações que a Change 3 encontra no
// banco de quem já passou pela Change 2.
var migracoesPublicadasNaChange2 = []string{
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
}

func TestMigracoesInicioEClube(t *testing.T) {
	t.Run("Banco vazio recebe as estruturas da Change 3", cenarioBancoVazioInicioEClube)
	t.Run("Base da Change 2 ganha contato, revisão e preferências", cenarioBaseChange2GanhaPerfil)
	t.Run("Comissão fica escopada pela categoria", cenarioComissaoEscopadaPelaCategoria)
	t.Run("Avisos deduplicam e preservam a leitura", cenarioAvisosDeduplicam)
	t.Run("Reverter e reaplicar restaura o esquema da Change 3", cenarioReversaoInicioEClube)
}

func cenarioBancoVazioInicioEClube(t *testing.T) {
	pool := bancoDeTeste(t)
	nomes := migracoesNoDisco(t)

	for _, publicado := range migracoesPublicadasNaChange2 {
		if !contemNome(nomes, publicado) {
			t.Errorf("migração publicada %q sumiu do catálogo; a Change 3 não pode reescrever a base", publicado)
		}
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

	subir(t, pool)

	esperadas := make([]int64, 0, len(nomes))
	for _, nome := range nomes {
		esperadas = append(esperadas, versaoDe(t, nome))
	}
	if obtidas := versoesAplicadas(t, pool); !reflect.DeepEqual(obtidas, esperadas) {
		t.Errorf("versões aplicadas = %v; esperadas = %v, na ordem das migrações", obtidas, esperadas)
	}
	if versao, ultima := versaoAplicada(t, pool), esperadas[len(esperadas)-1]; versao != ultima {
		t.Errorf("versão registrada = %d; esperada = %d (última migração)", versao, ultima)
	}

	for _, tabela := range []string{"category_staff", "notifications"} {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q não existe depois de migrar um banco vazio", tabela)
		}
	}

	colunasDaFicha := []struct {
		nome   string
		tipo   string
		nulo   string
		padrao string
	}{
		{"contact_phone", "text", "YES", ""},
		{"profile_revision", "integer", "NO", "1"},
		{"push_training_reminders", "boolean", "NO", "false"},
		{"push_league_and_billing", "boolean", "NO", "false"},
	}
	for _, esperada := range colunasDaFicha {
		if !colunaExiste(t, pool, "athlete_profiles", esperada.nome) {
			t.Errorf("coluna athlete_profiles.%s não existe depois de migrar um banco vazio", esperada.nome)
			continue
		}
		obtida := lerColuna(t, pool, "athlete_profiles", esperada.nome)
		if obtida.Tipo != esperada.tipo || obtida.Nulo != esperada.nulo {
			t.Errorf("athlete_profiles.%s = %s, nulável=%s; esperada %s, nulável=%s",
				esperada.nome, obtida.Tipo, obtida.Nulo, esperada.tipo, esperada.nulo)
		}
		if esperada.padrao != "" && !strings.Contains(obtida.Padrao, esperada.padrao) {
			t.Errorf("athlete_profiles.%s tem padrão %q; esperado %q", esperada.nome, obtida.Padrao, esperada.padrao)
		}
	}

	if obtidas := categorias(t, pool); len(obtidas) != 4 {
		t.Errorf("catálogo tem %d categorias depois das migrações da Change 3; esperadas 4", len(obtidas))
	}

	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Errorf("Pronto depois de aplicar todas as migrações: %v", err)
	}
	saida := status(t, pool)
	for _, nome := range migracoesDaChange3(t) {
		if linha := linhaDoStatus(t, saida, nome); !linhaAplicada.MatchString(linha) {
			t.Errorf("status não indicou a migração %q como aplicada (linha %q)", nome, linha)
		}
	}
}

func cenarioBaseChange2GanhaPerfil(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)

	for _, coluna := range []string{"contact_phone", "profile_revision", "push_training_reminders", "push_league_and_billing"} {
		if !colunaExiste(t, pool, "athlete_profiles", coluna) {
			t.Errorf("coluna athlete_profiles.%s não existe depois das migrações da Change 3", coluna)
		}
	}
	descerAteBaseChange2(t, pool)

	// Base da Change 2: uma conta local por telefone, uma local por e-mail e
	// uma conta Google, todas com ficha de atleta já revisada.
	telefone := "+5511999990001"
	comTelefone := criarAtletaComPerfil(t, pool, "Atleta Com Telefone", "", telefone, "", "masc_comp")
	semTelefone := criarAtletaComPerfil(t, pool, "Atleta Sem Telefone", "atleta.sem.telefone@siena.invalid", "", "", "fem_base")
	google := criarAtletaComPerfil(t, pool, "Atleta Google", "atleta.google@siena.invalid", "", "google-sub-sintetico", "fem_comp")

	var nomeAntes, categoriaAntes string
	if err := pool.QueryRow(t.Context(), `
SELECT name, category_id
FROM athlete_profiles
WHERE user_id = $1::uuid`, comTelefone).Scan(&nomeAntes, &categoriaAntes); err != nil {
		t.Fatalf("ler a ficha antes das migrações da Change 3: %v", err)
	}

	subir(t, pool)

	ficha := lerFichaInicial(t, pool, comTelefone)
	if !ficha.Contato.Valid || ficha.Contato.String != telefone {
		t.Errorf("contact_phone = %q (nulável=%t); esperado %q copiado de users.phone", ficha.Contato.String, ficha.Contato.Valid, telefone)
	}
	if ficha.Revisao != 1 {
		t.Errorf("profile_revision = %d; esperada 1 na primeira versão da ficha", ficha.Revisao)
	}
	if ficha.LembreteDeTreino || ficha.AvisosDeLigaECobranca {
		t.Errorf("preferências iniciais = treino:%t liga/cobrança:%t; esperadas ambas falsas",
			ficha.LembreteDeTreino, ficha.AvisosDeLigaECobranca)
	}

	for _, conta := range []struct {
		nome string
		id   string
	}{
		{"local por e-mail", semTelefone},
		{"Google", google},
	} {
		ficha := lerFichaInicial(t, pool, conta.id)
		if ficha.Contato.Valid {
			t.Errorf("%s sem telefone ganhou contact_phone %q; esperado nulo", conta.nome, ficha.Contato.String)
		}
		if ficha.Revisao != 1 {
			t.Errorf("%s: profile_revision = %d; esperada 1", conta.nome, ficha.Revisao)
		}
	}

	var telefoneDaConta sql.NullString
	if err := pool.QueryRow(t.Context(), `SELECT phone FROM users WHERE id = $1::uuid`, comTelefone).Scan(&telefoneDaConta); err != nil {
		t.Fatalf("ler o identificador de login: %v", err)
	}
	if !telefoneDaConta.Valid || telefoneDaConta.String != telefone {
		t.Errorf("users.phone = %q (nulável=%t); esperado %q preservado na migração", telefoneDaConta.String, telefoneDaConta.Valid, telefone)
	}

	var nomeDepois, categoriaDepois string
	if err := pool.QueryRow(t.Context(), `
SELECT name, category_id
FROM athlete_profiles
WHERE user_id = $1::uuid`, comTelefone).Scan(&nomeDepois, &categoriaDepois); err != nil {
		t.Fatalf("reler a ficha depois das migrações da Change 3: %v", err)
	}
	if nomeDepois != nomeAntes || categoriaDepois != categoriaAntes {
		t.Errorf("migração alterou dados da ficha: nome %q -> %q, categoria %q -> %q",
			nomeAntes, nomeDepois, categoriaAntes, categoriaDepois)
	}

	// Remover o contato da ficha não pode mexer no identificador de login.
	if _, err := pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET contact_phone = NULL
WHERE user_id = $1::uuid`, comTelefone); err != nil {
		t.Fatalf("limpar o contato da ficha: %v", err)
	}
	if ficha := lerFichaInicial(t, pool, comTelefone); ficha.Contato.Valid {
		t.Errorf("contact_phone = %q depois de limpar; esperado nulo", ficha.Contato.String)
	}
	if err := pool.QueryRow(t.Context(), `SELECT phone FROM users WHERE id = $1::uuid`, comTelefone).Scan(&telefoneDaConta); err != nil {
		t.Fatalf("reler o identificador de login depois de limpar o contato: %v", err)
	}
	if !telefoneDaConta.Valid || telefoneDaConta.String != telefone {
		t.Errorf("users.phone = %q depois de limpar o contato; esperado %q preservado", telefoneDaConta.String, telefone)
	}

	if _, err := pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET contact_phone = '11999990001'
WHERE user_id = $1::uuid`, comTelefone); err == nil {
		t.Error("banco aceitou contact_phone fora do padrão E.164")
	} else {
		exigirCodigoPg(t, err, "23514")
	}

	if _, err := pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET profile_revision = 0
WHERE user_id = $1::uuid`, comTelefone); err == nil {
		t.Error("banco aceitou profile_revision igual a zero")
	} else {
		exigirCodigoPg(t, err, "23514")
	}
}

func cenarioComissaoEscopadaPelaCategoria(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)

	for _, coluna := range []string{"id", "category_id", "display_name", "function_label"} {
		if !colunaExiste(t, pool, "category_staff", coluna) {
			t.Errorf("coluna category_staff.%s não existe", coluna)
		}
	}
	for _, proibida := range []string{"user_id", "role"} {
		if colunaExiste(t, pool, "category_staff", proibida) {
			t.Errorf("category_staff.%s não deve existir: o vínculo de comissão não é conta de login", proibida)
		}
	}

	primeiro := inserirVinculoDaComissao(t, pool, "masc_comp", "Ana Técnica", "Técnica")
	inserirVinculoDaComissao(t, pool, "fem_comp", "Ana Técnica", "Técnica")
	inserirVinculoDaComissao(t, pool, "masc_comp", "Bruno Auxiliar", "Auxiliar técnico")
	if len(primeiro) != 36 {
		t.Errorf("id do vínculo = %q; esperado UUID", primeiro)
	}

	if obtidos, esperados := resumoDosVinculos(t, pool, "masc_comp"), []string{
		"Ana Técnica · Técnica",
		"Bruno Auxiliar · Auxiliar técnico",
	}; !reflect.DeepEqual(obtidos, esperados) {
		t.Errorf("vínculos de masc_comp = %v; esperados %v", obtidos, esperados)
	}
	if obtidos, esperados := resumoDosVinculos(t, pool, "fem_comp"), []string{
		"Ana Técnica · Técnica",
	}; !reflect.DeepEqual(obtidos, esperados) {
		t.Errorf("vínculos de fem_comp = %v; esperados %v", obtidos, esperados)
	}
	if obtidos := resumoDosVinculos(t, pool, "masc_base"); len(obtidos) != 0 {
		t.Errorf("categoria sem comissão devolveu vínculos: %v", obtidos)
	}

	var totalDeContas int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM users`).Scan(&totalDeContas); err != nil {
		t.Fatalf("contar as contas depois de cadastrar a comissão: %v", err)
	}
	if totalDeContas != 0 {
		t.Errorf("cadastrar comissão criou %d conta(s); o vínculo não atribui papel de login", totalDeContas)
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO category_staff (category_id, display_name, function_label)
VALUES ('cat_inexistente', 'Profissional Órfão', 'Técnico')`); err == nil {
		t.Error("banco aceitou vínculo de comissão em categoria inexistente")
	} else {
		exigirCodigoPg(t, err, "23503")
	}

	for _, caso := range []struct {
		nome   string
		funcao string
	}{
		{" ", "Técnica"},
		{"Ana Técnica", " "},
	} {
		if _, err := pool.Exec(t.Context(), `
INSERT INTO category_staff (category_id, display_name, function_label)
VALUES ('masc_comp', $1, $2)`, caso.nome, caso.funcao); err == nil {
			t.Errorf("banco aceitou vínculo com nome %q e função %q em branco", caso.nome, caso.funcao)
		} else {
			exigirCodigoPg(t, err, "23514")
		}
	}
}

func cenarioAvisosDeduplicam(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)

	atleta := criarAtletaComPerfil(t, pool, "Atleta Da Caixa", "atleta.caixa@siena.invalid", "", "", "masc_comp")
	admin := criarContaAdministrativa(t, pool, "admin.caixa@siena.invalid")

	for _, coluna := range []struct {
		nome string
		tipo string
		nulo string
	}{
		{"id", "uuid", "NO"},
		{"recipient_user_id", "uuid", "NO"},
		{"category_id", "text", "YES"},
		{"type", "text", "NO"},
		{"source_event_key", "text", "NO"},
		{"title", "text", "NO"},
		{"body", "text", "NO"},
		{"created_at", "timestamp with time zone", "NO"},
		{"read_at", "timestamp with time zone", "YES"},
	} {
		if !colunaExiste(t, pool, "notifications", coluna.nome) {
			t.Errorf("coluna notifications.%s não existe", coluna.nome)
			continue
		}
		obtida := lerColuna(t, pool, "notifications", coluna.nome)
		if obtida.Tipo != coluna.tipo || obtida.Nulo != coluna.nulo {
			t.Errorf("notifications.%s = %s, nulável=%s; esperada %s, nulável=%s",
				coluna.nome, obtida.Tipo, obtida.Nulo, coluna.tipo, coluna.nulo)
		}
	}

	// Aviso administrativo sem categoria é permitido; o aviso do atleta fica
	// na categoria vigente.
	inserirAviso(t, pool, admin, "", "admin_notice", "aviso-admin-1", "Aviso do clube", "Corpo do aviso")
	idDoAtleta := inserirAviso(t, pool, atleta, "masc_comp", "training_reminder_24h", "treino-1", "Treino amanhã", "Corpo do treino")

	if leitura := leituraDoAviso(t, pool, idDoAtleta); leitura.Valid {
		t.Errorf("read_at = %v no aviso novo; esperado nulo", leitura.Time)
	}

	instanteDaLeitura := time.Date(2026, 12, 8, 15, 30, 0, 0, time.UTC)
	if _, err := pool.Exec(t.Context(), `
UPDATE notifications
SET read_at = $2
WHERE id = $1::uuid`, idDoAtleta, instanteDaLeitura); err != nil {
		t.Fatalf("marcar o aviso como lido: %v", err)
	}

	// O produtor repete o mesmo evento de negócio com a chave estável: o
	// registro e a leitura original são preservados.
	repetirAviso(t, pool, atleta, "masc_comp", "training_reminder_24h", "treino-1", "Treino amanhã", "Corpo do treino")
	if total := totalDeAvisos(t, pool); total != 2 {
		t.Fatalf("total de avisos depois da repetição = %d; esperado 2 (um do atleta e um do admin)", total)
	}
	leitura := leituraDoAviso(t, pool, idDoAtleta)
	if !leitura.Valid || !leitura.Time.Equal(instanteDaLeitura) {
		t.Errorf("read_at = %v depois da repetição; esperado %v preservado", leitura.Time, instanteDaLeitura)
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO notifications (recipient_user_id, category_id, type, source_event_key, title, body)
VALUES ($1::uuid, 'masc_comp', 'training_reminder_24h', 'treino-1', 'Treino amanhã', 'Corpo do treino')`,
		atleta); err == nil {
		t.Error("banco aceitou o mesmo evento do mesmo tipo para o mesmo destinatário sem deduplicar")
	} else {
		exigirCodigoPg(t, err, "23505")
	}

	inserirAviso(t, pool, atleta, "masc_comp", "league_stage_opened", "treino-1", "Etapa aberta", "Corpo da etapa")
	inserirAviso(t, pool, admin, "", "training_reminder_24h", "treino-1", "Treino amanhã", "Corpo do treino")
	if total := totalDeAvisos(t, pool); total != 4 {
		t.Errorf("total de avisos = %d; esperados 4 com a mesma chave em outro tipo e outro destinatário", total)
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO notifications (recipient_user_id, category_id, type, source_event_key, title, body)
VALUES ('00000000-0000-0000-0000-000000000000', NULL, 'agenda_event', 'evento-orfao', 'Aviso', 'Corpo')`); err == nil {
		t.Error("banco aceitou aviso para destinatário inexistente")
	} else {
		exigirCodigoPg(t, err, "23503")
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO notifications (recipient_user_id, category_id, type, source_event_key, title, body)
VALUES ($1::uuid, 'cat_inexistente', 'agenda_event', 'evento-orfao', 'Aviso', 'Corpo')`, atleta); err == nil {
		t.Error("banco aceitou aviso em categoria inexistente")
	} else {
		exigirCodigoPg(t, err, "23503")
	}

	exigirIndiceDeLeituraDosAvisos(t, pool)
}

func cenarioReversaoInicioEClube(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)
	antes := dumpEsquema(t, pool)

	novas := migracoesDaChange3(t)
	if len(novas) == 0 {
		t.Fatalf("sem migrações da Change 3 não há o que reverter")
	}

	telefone := "+5511988887777"
	atleta := criarAtletaComPerfil(t, pool, "Atleta Da Reversão", "atleta.reversao@siena.invalid", telefone, "", "masc_base")
	inserirAviso(t, pool, atleta, "masc_base", "agenda_event", "evento-reversao", "Evento", "Corpo do evento")

	for i := len(novas) - 1; i >= 0; i-- {
		if err := db.MigrarDescer(t.Context(), pool); err != nil {
			t.Fatalf("reverter a migração %q: %v", novas[i], err)
		}
	}
	if versao := versaoAplicada(t, pool); versao != versaoBaseChange2 {
		t.Fatalf("versão depois de reverter a Change 3 = %d; esperada a base %d", versao, versaoBaseChange2)
	}

	for _, tabela := range []string{"category_staff", "notifications"} {
		if tabelaExiste(t, pool, tabela) {
			t.Errorf("tabela %q continuou existindo depois de reverter a Change 3", tabela)
		}
	}
	for _, coluna := range []string{"contact_phone", "profile_revision", "push_training_reminders", "push_league_and_billing"} {
		if colunaExiste(t, pool, "athlete_profiles", coluna) {
			t.Errorf("coluna athlete_profiles.%s continuou existindo depois de reverter a Change 3", coluna)
		}
	}
	for _, tabela := range []string{"users", "athlete_profiles", "categories"} {
		if !tabelaExiste(t, pool, tabela) {
			t.Errorf("reverter a Change 3 removeu a tabela da base %q", tabela)
		}
	}
	var fichasDaBase int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM athlete_profiles
WHERE user_id = $1::uuid`, atleta).Scan(&fichasDaBase); err != nil {
		t.Fatalf("contar a ficha depois de reverter a Change 3: %v", err)
	}
	if fichasDaBase != 1 {
		t.Errorf("ficha da base depois de reverter a Change 3 = %d; esperada 1 preservada", fichasDaBase)
	}
	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Error("Pronto aceitou a base da Change 2 com as migrações da Change 3 pendentes")
	}

	subir(t, pool)
	if depois := dumpEsquema(t, pool); depois != antes {
		t.Fatalf("esquema depois de reaplicar a Change 3 difere do original:\nantes:\n%s\ndepois:\n%s", antes, depois)
	}
	if ficha := lerFichaInicial(t, pool, atleta); !ficha.Contato.Valid || ficha.Contato.String != telefone {
		t.Errorf("contact_phone = %q depois de reaplicar a Change 3; esperado %q recopiado de users.phone", ficha.Contato.String, telefone)
	}
}

// migracoesDaChange3 devolve as migrações posteriores à base da Change 2. Se
// nenhuma existir, o teste falha sem interromper os demais cenários.
func migracoesDaChange3(t *testing.T) []string {
	t.Helper()
	var nomes []string
	for _, nome := range migracoesNoDisco(t) {
		if versaoDe(t, nome) > versaoBaseChange2 {
			nomes = append(nomes, nome)
		}
	}
	if len(nomes) == 0 {
		t.Errorf("nenhuma migração da Change 3 encontrada: esperada ao menos uma migração por timestamp acima de %d", versaoBaseChange2)
	}
	return nomes
}

// descerAteBaseChange2 reverte as migrações da Change 3 para recriar a base
// que já passou pela Change 2.
func descerAteBaseChange2(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	novas := migracoesDaChange3(t)
	if len(novas) == 0 {
		t.Fatalf("sem migrações da Change 3, a base da Change 2 não pode ser recriada")
	}
	for i := len(novas) - 1; i >= 0; i-- {
		if err := db.MigrarDescer(t.Context(), pool); err != nil {
			t.Fatalf("reverter a migração %q para voltar à base da Change 2: %v", novas[i], err)
		}
	}
	if versao := versaoAplicada(t, pool); versao != versaoBaseChange2 {
		t.Fatalf("versão depois de voltar à base da Change 2 = %d; esperada = %d", versao, versaoBaseChange2)
	}
}

func contemNome(nomes []string, alvo string) bool {
	for _, nome := range nomes {
		if nome == alvo {
			return true
		}
	}
	return false
}

func colunaExiste(t *testing.T, pool *pgxpool.Pool, tabela, coluna string) bool {
	t.Helper()
	var existe bool
	err := pool.QueryRow(t.Context(), `
SELECT EXISTS (
  SELECT 1
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2
)`, tabela, coluna).Scan(&existe)
	if err != nil {
		t.Fatalf("consultar a coluna %s.%s: %v", tabela, coluna, err)
	}
	return existe
}

type colunaDoEsquema struct {
	Tipo   string
	Nulo   string
	Padrao string
}

func lerColuna(t *testing.T, pool *pgxpool.Pool, tabela, coluna string) colunaDoEsquema {
	t.Helper()
	var obtida colunaDoEsquema
	err := pool.QueryRow(t.Context(), `
SELECT data_type, is_nullable, coalesce(column_default, '')
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, tabela, coluna).Scan(
		&obtida.Tipo,
		&obtida.Nulo,
		&obtida.Padrao,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("coluna %s.%s não existe", tabela, coluna)
	}
	if err != nil {
		t.Fatalf("ler a coluna %s.%s: %v", tabela, coluna, err)
	}
	return obtida
}

func criarAtletaComPerfil(t *testing.T, pool *pgxpool.Pool, nome, email, telefone, googleSub, categoria string) string {
	t.Helper()
	var usuarioID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, phone, google_sub, password_hash, role, status)
VALUES (NULLIF($1, '')::text, NULLIF($2, '')::text, NULLIF($3, '')::text,
        CASE WHEN NULLIF($3, '')::text IS NULL THEN 'hash-sintetico' ELSE NULL END,
        'athlete', 'active')
RETURNING id::text`, email, telefone, googleSub).Scan(&usuarioID)
	if err != nil {
		t.Fatalf("criar a conta sintética do atleta: %v", err)
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, secondary_position, jersey_number, category_id)
VALUES ($1::uuid, $2, '2004-03-10', 'Ponteiro', NULL, 7, $3)`,
		usuarioID, nome, categoria); err != nil {
		t.Fatalf("criar a ficha sintética do atleta: %v", err)
	}
	return usuarioID
}

func criarContaAdministrativa(t *testing.T, pool *pgxpool.Pool, email string) string {
	t.Helper()
	var usuarioID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico', 'admin', 'active')
RETURNING id::text`, email).Scan(&usuarioID)
	if err != nil {
		t.Fatalf("criar a conta administrativa sintética: %v", err)
	}
	return usuarioID
}

type fichaInicial struct {
	Contato               sql.NullString
	Revisao               int
	LembreteDeTreino      bool
	AvisosDeLigaECobranca bool
}

func lerFichaInicial(t *testing.T, pool *pgxpool.Pool, usuarioID string) fichaInicial {
	t.Helper()
	var ficha fichaInicial
	err := pool.QueryRow(t.Context(), `
SELECT contact_phone, profile_revision, push_training_reminders, push_league_and_billing
FROM athlete_profiles
WHERE user_id = $1::uuid`, usuarioID).Scan(
		&ficha.Contato,
		&ficha.Revisao,
		&ficha.LembreteDeTreino,
		&ficha.AvisosDeLigaECobranca,
	)
	if err != nil {
		t.Fatalf("ler a ficha inicial do atleta: %v", err)
	}
	return ficha
}

func inserirVinculoDaComissao(t *testing.T, pool *pgxpool.Pool, categoria, nome, funcao string) string {
	t.Helper()
	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO category_staff (category_id, display_name, function_label)
VALUES ($1, $2, $3)
RETURNING id::text`, categoria, nome, funcao).Scan(&id)
	if err != nil {
		t.Fatalf("inserir o vínculo de comissão %q em %q: %v", nome, categoria, err)
	}
	return id
}

func resumoDosVinculos(t *testing.T, pool *pgxpool.Pool, categoria string) []string {
	t.Helper()
	linhas, err := pool.Query(t.Context(), `
SELECT display_name || ' · ' || function_label
FROM category_staff
WHERE category_id = $1
ORDER BY display_name, id`, categoria)
	if err != nil {
		t.Fatalf("consultar a comissão de %q: %v", categoria, err)
	}
	defer linhas.Close()

	var resumos []string
	for linhas.Next() {
		var resumo string
		if err := linhas.Scan(&resumo); err != nil {
			t.Fatalf("ler a comissão de %q: %v", categoria, err)
		}
		resumos = append(resumos, resumo)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler a comissão de %q: %v", categoria, err)
	}
	return resumos
}

func inserirAviso(t *testing.T, pool *pgxpool.Pool, destinatario, categoria, tipo, chave, titulo, corpo string) string {
	t.Helper()
	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO notifications (recipient_user_id, category_id, type, source_event_key, title, body)
VALUES ($1::uuid, NULLIF($2, '')::text, $3, $4, $5, $6)
RETURNING id::text`, destinatario, categoria, tipo, chave, titulo, corpo).Scan(&id)
	if err != nil {
		t.Fatalf("inserir o aviso de teste: %v", err)
	}
	return id
}

func repetirAviso(t *testing.T, pool *pgxpool.Pool, destinatario, categoria, tipo, chave, titulo, corpo string) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), `
INSERT INTO notifications (recipient_user_id, category_id, type, source_event_key, title, body)
VALUES ($1::uuid, NULLIF($2, '')::text, $3, $4, $5, $6)
ON CONFLICT (recipient_user_id, type, source_event_key) DO NOTHING`,
		destinatario, categoria, tipo, chave, titulo, corpo); err != nil {
		t.Fatalf("repetir o aviso do mesmo evento: %v", err)
	}
}

func totalDeAvisos(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()
	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM notifications`).Scan(&total); err != nil {
		t.Fatalf("contar os avisos: %v", err)
	}
	return total
}

func leituraDoAviso(t *testing.T, pool *pgxpool.Pool, id string) sql.NullTime {
	t.Helper()
	var leitura sql.NullTime
	if err := pool.QueryRow(t.Context(), `
SELECT read_at
FROM notifications
WHERE id = $1::uuid`, id).Scan(&leitura); err != nil {
		t.Fatalf("ler a marcação do aviso: %v", err)
	}
	return leitura
}

func exigirIndiceDeLeituraDosAvisos(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	var definicao string
	err := pool.QueryRow(t.Context(), `
SELECT indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'notifications'
  AND indexdef ILIKE '%recipient_user_id%'
  AND indexdef ILIKE '%created_at%'
ORDER BY indexname
LIMIT 1`).Scan(&definicao)
	if errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("notifications não tem índice de leitura por destinatário e created_at")
	}
	if err != nil {
		t.Fatalf("consultar os índices de notifications: %v", err)
	}
}
