package db_test

import (
	"bytes"
	"errors"
	"os"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
)

// TestBancoDeDados cobre os cenários do requisito "banco-de-dados", a
// prontidão do servidor (design D3) e as migrações por timestamp (D6).
func TestBancoDeDados(t *testing.T) {
	t.Run("Banco vazio recebe todas as migrações", cenarioBancoVazioRecebeTodasAsMigracoes)
	t.Run("Banco com a 0001 recebe as migrações por timestamp", cenarioBancoCom0001RecebeNovasMigracoes)
	t.Run("Toda migração é reversível", cenarioTodaMigracaoEReversivel)
	t.Run("Segunda execução do up", cenarioSegundaExecucaoDoUp)
	t.Run("Status lista as migrações", cenarioStatusListaAsMigracoes)
	t.Run("Servidor não migra ao subir", cenarioServidorNaoMigraAoSubir)
	t.Run("Categorias presentes após migrar", cenarioCategoriasPresentesAposMigrar)
	t.Run("Identificador de categoria é único", cenarioIdentificadorDeCategoriaEUnico)
	t.Run("Naipe e nível restritos", cenarioNaipeENivelRestritos)
	t.Run("Sessão da conexão em UTC", cenarioSessaoDaConexaoEmUTC)
	t.Run("Pronto com erro antes de migrar e nil depois", cenarioProntoAntesEDepoisDeMigrar)
}

type categoria struct {
	ID     string
	Nome   string
	Genero string
	Nivel  string
	Ordem  int
}

func cenarioBancoVazioRecebeTodasAsMigracoes(t *testing.T) {
	pool := bancoDeTeste(t)
	nomes := migracoesNoDisco(t)

	subir(t, pool)

	esperadas := make([]int64, 0, len(nomes))
	for _, nome := range nomes {
		esperadas = append(esperadas, versaoDe(t, nome))
	}
	if obtidas := versoesAplicadas(t, pool); !reflect.DeepEqual(obtidas, esperadas) {
		t.Fatalf("versões aplicadas = %v; esperadas = %v, na ordem das migrações", obtidas, esperadas)
	}
	if versao, ultima := versaoAplicada(t, pool), esperadas[len(esperadas)-1]; versao != ultima {
		t.Fatalf("versão registrada = %d; esperada = %d (última migração)", versao, ultima)
	}
}

func cenarioBancoCom0001RecebeNovasMigracoes(t *testing.T) {
	pool := bancoDeTeste(t)
	nomes := migracoesNoDisco(t)
	if nomes[0] != "0001_categories.sql" {
		t.Fatalf("primeira migração = %q; esperada %q", nomes[0], "0001_categories.sql")
	}

	subir(t, pool)

	// Volta a base ao estado anterior às migrações por timestamp, como se só a
	// 0001 estivesse aplicada.
	for i := len(nomes) - 1; i >= 1; i-- {
		if err := db.MigrarDescer(t.Context(), pool); err != nil {
			t.Fatalf("reverter %q para simular a base na 0001: %v", nomes[i], err)
		}
	}
	versaoBase := versaoDe(t, "0001_categories.sql")
	if versao := versaoAplicada(t, pool); versao != versaoBase {
		t.Fatalf("versão após voltar à base = %d; esperada = %d", versao, versaoBase)
	}

	// Uma categoria cadastrada depois da 0001 precisa sobreviver à chegada das
	// novas migrações.
	if _, err := pool.Exec(t.Context(), `
INSERT INTO categories (id, name, gender, level, sort_order)
VALUES ('cat_legada', 'Categoria Legada', 'female', 'base', 99)`); err != nil {
		t.Fatalf("cadastrar categoria na base antiga: %v", err)
	}
	antes := categorias(t, pool)

	subir(t, pool)

	esperadas := make([]int64, 0, len(nomes))
	for _, nome := range nomes {
		esperadas = append(esperadas, versaoDe(t, nome))
	}
	if obtidas := versoesAplicadas(t, pool); !reflect.DeepEqual(obtidas, esperadas) {
		t.Fatalf("versões aplicadas depois de atualizar a base = %v; esperadas = %v", obtidas, esperadas)
	}
	if depois := categorias(t, pool); !reflect.DeepEqual(depois, antes) {
		t.Fatalf("categorias mudaram ao aplicar as novas migrações sobre a 0001:\nantes = %+v\ndepois = %+v", antes, depois)
	}
}

func cenarioTodaMigracaoEReversivel(t *testing.T) {
	pool := bancoDeTeste(t)
	nomes := migracoesNoDisco(t)

	subir(t, pool)
	antes := dumpEsquema(t, pool)

	for i := len(nomes) - 1; i >= 0; i-- {
		if err := db.MigrarDescer(t.Context(), pool); err != nil {
			t.Fatalf("reverter a migração %q: %v", nomes[i], err)
		}
	}
	if versao := versaoAplicada(t, pool); versao != 0 {
		t.Fatalf("versão após reverter todas as migrações = %d; esperada = 0", versao)
	}
	if existe := tabelaExiste(t, pool, "categories"); existe {
		t.Fatal("tabela categories continuou existindo após reverter todas as migrações")
	}

	subir(t, pool)
	if depois := dumpEsquema(t, pool); depois != antes {
		t.Fatalf("esquema depois de reaplicar as migrações difere do original:\nantes:\n%s\ndepois:\n%s", antes, depois)
	}
}

func cenarioSegundaExecucaoDoUp(t *testing.T) {
	pool := bancoDeTeste(t)

	subir(t, pool)
	antes := categorias(t, pool)
	versaoAntes := versaoAplicada(t, pool)
	linhasAntes := linhasGoose(t, pool)

	subir(t, pool)

	if depois := categorias(t, pool); !reflect.DeepEqual(depois, antes) {
		t.Fatalf("categorias mudaram na segunda execução do up:\nantes = %+v\ndepois = %+v", antes, depois)
	}
	if versaoDepois := versaoAplicada(t, pool); versaoDepois != versaoAntes {
		t.Fatalf("versão mudou na segunda execução do up: antes = %d, depois = %d", versaoAntes, versaoDepois)
	}
	if linhasDepois := linhasGoose(t, pool); linhasDepois != linhasAntes {
		t.Fatalf("goose_db_version ganhou linhas na segunda execução do up: antes = %d, depois = %d", linhasAntes, linhasDepois)
	}
}

func cenarioStatusListaAsMigracoes(t *testing.T) {
	pool := bancoDeTeste(t)
	nomes := migracoesNoDisco(t)

	virgem := status(t, pool)
	for _, nome := range nomes {
		linha := linhaDoStatus(t, virgem, nome)
		if !linhaPendente(linha) {
			t.Errorf("status num banco virgem não indicou a migração %q como pendente (linha %q):\n%s", nome, linha, virgem)
		}
	}

	subir(t, pool)
	aplicado := status(t, pool)
	for _, nome := range nomes {
		linha := linhaDoStatus(t, aplicado, nome)
		if linhaPendente(linha) || !linhaAplicada.MatchString(linha) {
			t.Errorf("status com tudo aplicado não indicou a migração %q como aplicada (linha %q):\n%s", nome, linha, aplicado)
		}
	}

	for range nomes {
		if err := db.MigrarDescer(t.Context(), pool); err != nil {
			t.Fatalf("reverter as migrações para conferir o status pendente: %v", err)
		}
	}
	pendente := status(t, pool)
	for _, nome := range nomes {
		linha := linhaDoStatus(t, pendente, nome)
		if !linhaPendente(linha) {
			t.Errorf("status sem nada aplicado não indicou a migração %q como pendente (linha %q):\n%s", nome, linha, pendente)
		}
	}
}

// linhaAplicada reconhece a marca positiva de aplicação: a data em que o goose
// aplicou a migração (ano com 4 dígitos) ou a palavra applied/aplicada.
var linhaAplicada = regexp.MustCompile(`\b(19|20)\d\d\b|applied|aplicada`)

// linhaPendente informa se a linha do status marca a migração como pendente
// (o goose imprime "Pending"; a saída de MigrarStatus é normalizada em minúsculas).
func linhaPendente(linha string) bool {
	return strings.Contains(linha, "pending") || strings.Contains(linha, "pendente")
}

// linhaDoStatus devolve a única linha da saída de MigrarStatus que cita a
// migração nome, para conferir o estado de cada migração separadamente.
func linhaDoStatus(t *testing.T, saida, nome string) string {
	t.Helper()
	alvo := strings.ToLower(nome)
	var encontrada string
	var vezes int
	for _, linha := range strings.Split(saida, "\n") {
		if strings.Contains(linha, alvo) {
			encontrada = linha
			vezes++
		}
	}
	if vezes != 1 {
		t.Fatalf("status citou a migração %q em %d linhas; esperado exatamente 1:\n%s", nome, vezes, saida)
	}
	return encontrada
}

func cenarioServidorNaoMigraAoSubir(t *testing.T) {
	pool := bancoDeTeste(t)

	var tabelas string
	err := pool.QueryRow(t.Context(), `
SELECT coalesce(string_agg(table_name, ', ' ORDER BY table_name), '')
FROM information_schema.tables
WHERE table_schema = 'public'`).Scan(&tabelas)
	if err != nil {
		t.Fatalf("consultar as tabelas do banco vazio: %v", err)
	}
	if tabelas != "" {
		t.Fatalf("Abrir criou tabelas no banco vazio: %s", tabelas)
	}
}

func cenarioCategoriasPresentesAposMigrar(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)

	esperadas := []categoria{
		{"masc_comp", "Masculino Competição", "male", "competition", 1},
		{"masc_base", "Masculino Base", "male", "base", 2},
		{"fem_comp", "Feminino Competição", "female", "competition", 3},
		{"fem_base", "Feminino Base", "female", "base", 4},
	}
	if obtidas := categorias(t, pool); !reflect.DeepEqual(obtidas, esperadas) {
		t.Fatalf("categorias = %+v; esperadas = %+v (ordenadas por sort_order)", obtidas, esperadas)
	}
}

func cenarioIdentificadorDeCategoriaEUnico(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)

	_, err := pool.Exec(t.Context(), `
INSERT INTO categories (id, name, gender, level, sort_order)
VALUES ('masc_comp', 'Categoria Repetida', 'male', 'competition', 5)`)
	if err == nil {
		t.Fatal("banco aceitou uma categoria com o identificador 'masc_comp' repetido")
	}
	exigirCodigoPg(t, err, "23505")
}

func cenarioNaipeENivelRestritos(t *testing.T) {
	pool := bancoDeTeste(t)
	subir(t, pool)

	t.Run("Nível juvenil", func(t *testing.T) {
		_, err := pool.Exec(t.Context(), `
INSERT INTO categories (id, name, gender, level, sort_order)
VALUES ('masc_juvenil', 'Masculino Juvenil', 'male', 'juvenil', 5)`)
		if err == nil {
			t.Fatal("banco aceitou uma categoria com level 'juvenil'")
		}
		exigirCodigoPg(t, err, "23514")
	})

	t.Run("Naipe misto", func(t *testing.T) {
		_, err := pool.Exec(t.Context(), `
INSERT INTO categories (id, name, gender, level, sort_order)
VALUES ('genero_misto', 'Gênero Misto', 'misto', 'competition', 6)`)
		if err == nil {
			t.Fatal("banco aceitou uma categoria com gender 'misto'")
		}
		exigirCodigoPg(t, err, "23514")
	})
}

func cenarioSessaoDaConexaoEmUTC(t *testing.T) {
	pool := bancoDeTeste(t)

	var fuso string
	if err := pool.QueryRow(t.Context(), `SHOW timezone`).Scan(&fuso); err != nil {
		t.Fatalf("consultar o timezone da conexão: %v", err)
	}
	if fuso != "UTC" {
		t.Fatalf("SHOW timezone = %q; esperado %q", fuso, "UTC")
	}
}

func cenarioProntoAntesEDepoisDeMigrar(t *testing.T) {
	pool := bancoDeTeste(t)

	if err := db.Pronto(t.Context(), pool); err == nil {
		t.Fatal("Pronto retornou nil num banco sem migrações; esperado erro")
	}
	subir(t, pool)
	if err := db.Pronto(t.Context(), pool); err != nil {
		t.Fatalf("Pronto depois de migrar: %v", err)
	}
}

func bancoDeTeste(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func subir(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações: %v", err)
	}
}

func migracoesNoDisco(t *testing.T) []string {
	t.Helper()
	entradas, err := os.ReadDir("migrations")
	if err != nil {
		t.Fatalf("ler o diretório migrations: %v", err)
	}
	var nomes []string
	for _, entrada := range entradas {
		if entrada.IsDir() || !strings.HasSuffix(entrada.Name(), ".sql") {
			continue
		}
		nomes = append(nomes, entrada.Name())
	}
	sort.Strings(nomes)
	if len(nomes) == 0 {
		t.Fatal("nenhuma migração .sql encontrada em migrations/")
	}
	return nomes
}

func versaoDe(t *testing.T, nome string) int64 {
	t.Helper()
	prefixo, _, encontrado := strings.Cut(nome, "_")
	if !encontrado {
		t.Fatalf("migração %q sem prefixo numérico", nome)
	}
	versao, err := strconv.ParseInt(prefixo, 10, 64)
	if err != nil {
		t.Fatalf("interpretar a versão da migração %q: %v", nome, err)
	}
	return versao
}

func versaoAplicada(t *testing.T, pool *pgxpool.Pool) int64 {
	t.Helper()
	var versao int64
	err := pool.QueryRow(t.Context(), `
SELECT coalesce(max(version_id), 0)
FROM goose_db_version
WHERE is_applied AND version_id > 0`).Scan(&versao)
	if err != nil {
		t.Fatalf("consultar a versão aplicada: %v", err)
	}
	return versao
}

func versoesAplicadas(t *testing.T, pool *pgxpool.Pool) []int64 {
	t.Helper()
	linhas, err := pool.Query(t.Context(), `
SELECT version_id
FROM goose_db_version
WHERE is_applied AND version_id > 0
ORDER BY id`)
	if err != nil {
		t.Fatalf("consultar as versões aplicadas: %v", err)
	}
	defer linhas.Close()

	var versoes []int64
	for linhas.Next() {
		var versao int64
		if err := linhas.Scan(&versao); err != nil {
			t.Fatalf("ler a versão aplicada: %v", err)
		}
		versoes = append(versoes, versao)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler as versões aplicadas: %v", err)
	}
	return versoes
}

func linhasGoose(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()
	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM goose_db_version`).Scan(&total); err != nil {
		t.Fatalf("contar as linhas de goose_db_version: %v", err)
	}
	return total
}

func dumpEsquema(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	linhas, err := pool.Query(t.Context(), `
SELECT 'coluna ' || table_name || '.' || column_name || ' ' || data_type ||
       ' nulável=' || is_nullable || ' padrão=' || coalesce(column_default, '-')
FROM information_schema.columns
WHERE table_schema = 'public'
UNION ALL
SELECT 'constraint ' || c.contype::text || ' ' || c.conrelid::regclass::text || '.' || c.conname ||
       ' ' || pg_get_constraintdef(c.oid)
FROM pg_constraint c
WHERE c.connamespace = 'public'::regnamespace
  AND c.conrelid <> 0
ORDER BY 1`)
	if err != nil {
		t.Fatalf("consultar o esquema: %v", err)
	}
	defer linhas.Close()

	var dump strings.Builder
	for linhas.Next() {
		var linha string
		if err := linhas.Scan(&linha); err != nil {
			t.Fatalf("ler o esquema: %v", err)
		}
		dump.WriteString(linha)
		dump.WriteByte('\n')
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler o esquema: %v", err)
	}
	return dump.String()
}

func categorias(t *testing.T, pool *pgxpool.Pool) []categoria {
	t.Helper()
	linhas, err := pool.Query(t.Context(), `
SELECT id, name, gender, level, sort_order
FROM categories
ORDER BY sort_order`)
	if err != nil {
		t.Fatalf("consultar as categorias: %v", err)
	}
	defer linhas.Close()

	var lista []categoria
	for linhas.Next() {
		var linha categoria
		if err := linhas.Scan(&linha.ID, &linha.Nome, &linha.Genero, &linha.Nivel, &linha.Ordem); err != nil {
			t.Fatalf("ler a categoria: %v", err)
		}
		lista = append(lista, linha)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler as categorias: %v", err)
	}
	return lista
}

func status(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var saida bytes.Buffer
	if err := db.MigrarStatus(t.Context(), pool, &saida); err != nil {
		t.Fatalf("consultar o status das migrações: %v", err)
	}
	return strings.ToLower(saida.String())
}

func tabelaExiste(t *testing.T, pool *pgxpool.Pool, nome string) bool {
	t.Helper()
	var existe bool
	if err := pool.QueryRow(t.Context(), `SELECT to_regclass($1) IS NOT NULL`, "public."+nome).Scan(&existe); err != nil {
		t.Fatalf("consultar a tabela %q: %v", nome, err)
	}
	return existe
}

func exigirCodigoPg(t *testing.T, err error, codigo string) {
	t.Helper()
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		t.Fatalf("erro %v não é do PostgreSQL", err)
	}
	if pgErr.Code != codigo {
		t.Fatalf("código do erro = %s (%s); esperado = %s", pgErr.Code, pgErr.Message, codigo)
	}
}
