package httpapi_test

// Testes do lote de cobranças de B07 (change financeiro-pix, tarefa 2.1;
// cenários "Publicar para a categoria", "Restringir seleção e gravação
// parcial" e "Publicar para atletas selecionados" da spec financeiro-pix,
// além do aviso em A21 da spec central-notificacoes). O roteador é o real,
// com sessão de teste e PostgreSQL descartável, como em treinos_cadastro_test.go.
//
// CONTRATO CONGELADO, esperado da implementação (2.2). Este arquivo compila
// contra a base atual (não importa pacote financeiro novo) e falha pelo
// comportamento ausente (rota inexistente -> 404; depois, as asserções de
// estado):
//
//	POST /api/admin/cobrancas
//	corpo fechado (DisallowUnknownFields), JSON de treinos:
//	  {"categoria":"fem_base","titulo":"Mensalidade",
//	   "valor_centavos":2590,"vencimento":"2026-12-20",
//	   "atleta_ids":["<uuid>", ...]}        // atleta_ids é opcional
//	  - valor_centavos é inteiro positivo em centavos de real (nunca
//	    decimal em reais); vencimento é data civil YYYY-MM-DD estrita.
//	  - atleta_ids ausente publica para TODOS os atletas ativos da
//	    categoria resolvidos no momento da criação; atleta_ids presente
//	    e vazio ("[]") é inválido; presente, cada id precisa ser de um
//	    atleta ativo da categoria indicada (conjunto: duplicado e id
//	    malformado são inválidos).
//	sucesso: 201, Cache-Control: no-store, envelope exato
//	  {"cobrancas":[{"id","categoria","titulo","valor_centavos",
//	    "vencimento","atleta_id","estado"}]}
//	  um item por destinatário, vencimento ecoado como YYYY-MM-DD e
//	  estado "open" na criação; a ordem da lista não é contratual.
//	erros no envelope único da API:
//	  401 unauthorized      sem sessão válida (Origin válida primeiro)
//	  403 forbidden         Origin ausente/alheia, papel != admin ativo
//	                          ou admin fora do escopo financeiro da
//	                          categoria (ver finance_category_ids abaixo)
//	  400 invalid_request   corpo malformado/aberto, tipo errado,
//	                          categoria/titulo/vencimento ausentes ou
//	                          inválidos, valor_centavos <= 0 ou não
//	                          inteiro, atleta_ids vazio/duplicado/
//	                          malformado
//	  422 invalid_category  categoria fora do catálogo categories
//	  422 invalid_data      seleção com atleta inexistente, conta que
//	                          não é atleta, atleta não ativo ou de
//	                          outra categoria (o lote inteiro cai)
//	  422 no_eligible_recipients  categoria inteira sem nenhum atleta
//	                          ativo elegível
//	  500 internal          falha de gravação no meio do lote (ver o
//	                          teste de rollback: nada fica gravado)
//
// Persistência esperada (migração de 2.2, nomes do banco):
//
//	charges(id uuid PK, category_id text FK categories,
//	  athlete_id uuid FK athlete_profiles(user_id), title text,
//	  amount_cents integer CHECK (> 0), due_date date,
//	  status text DEFAULT 'open' CHECK IN
//	    ('open','overdue','receipt_under_review','paid','cancelled'),
//	  created_at timestamptz)
//	users.finance_category_ids text[] NULL: NULL = todas as categorias
//	  (preserva os admins globais existentes; a migração não pode dar
//	  default restritivo a contas existentes), '{}' (vazio) = nenhuma,
//	  lista preenchida = apenas as categorias indicadas. Coach e
//	  category_staff NÃO são concessão financeira.
//
// Validação, gravação do lote e os avisos charge_created em A21 ocorrem
// numa transação só: uma seleção inelegível ou uma falha na segunda
// cobrança aborta charges e notifications inteiros. O aviso de cada
// cobrança tem type='charge_created',
// source_event_key = resource_id = charges.id::text e
// category_id = charges.category_id; depois da publicação a caixa do
// atleta mostra o aviso com destination="/cobrancas" (o mapeamento do
// destino é exercitado na suíte de notificacoes). O push pós-commit é
// exercitado na suíte do pacote push com o transporte falso e, ponta a
// ponta a partir deste POST, em cobrancas_push_test.go; aqui o roteador
// não tem VAPID configurado, então só se prova que a cobrança e o aviso
// persistem mesmo sem nenhum aparelho elegível.

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const caminhoDasCobrancasDoAdmin = "/api/admin/cobrancas"

const uuidInexistenteDaCobranca = "00000000-0000-4000-8000-00000000beef"

// escritaDeCobranca é o corpo de POST /api/admin/cobrancas. AtletaIDs é
// ponteiro para distinguir campo ausente (nil: categoria inteira) de
// lista explicitamente vazia (apontando para fatia vazia: inválida).
type escritaDeCobranca struct {
	Categoria     string    `json:"categoria"`
	Titulo        string    `json:"titulo"`
	ValorCentavos int64     `json:"valor_centavos"`
	Vencimento    string    `json:"vencimento"`
	AtletaIDs     *[]string `json:"atleta_ids,omitempty"`
}

// cobrancaNaApi é o item da resposta de criação. Vencimento é a data
// civil YYYY-MM-DD, nunca um instante RFC3339.
type cobrancaNaApi struct {
	ID            string `json:"id"`
	Categoria     string `json:"categoria"`
	Titulo        string `json:"titulo"`
	ValorCentavos int64  `json:"valor_centavos"`
	Vencimento    string `json:"vencimento"`
	AtletaID      string `json:"atleta_id"`
	Estado        string `json:"estado"`
}

// listaDeCobrancas é o envelope exato da criação.
type listaDeCobrancas struct {
	Cobrancas []cobrancaNaApi `json:"cobrancas"`
}

// linhaDeCobrancaPersistida é a cobrança lida direto de charges, sem
// passar pela API.
type linhaDeCobrancaPersistida struct {
	ID            string
	Categoria     string
	Titulo        string
	ValorCentavos int64
	Vencimento    string
	AtletaID      string
	Estado        string
}

// ambienteDeCobrancas reúne o roteador real com sessão, o banco
// descartável e o hash das contas sintéticas, como novoAmbienteDeTreinos.
type ambienteDeCobrancas struct {
	servidor http.Handler
	pool     *pgxpool.Pool
	hash     string
}

func novoAmbienteDeCobrancas(t *testing.T) *ambienteDeCobrancas {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	mux.Handle("/", roteador)

	return &ambienteDeCobrancas{servidor: mux, pool: pool, hash: hash}
}

// abrirSessao promove a conta sintética pela mesma operação do login.
func (a *ambienteDeCobrancas) abrirSessao(t *testing.T, conta contaSintetica) *http.Cookie {
	t.Helper()

	form := url.Values{
		"usuario": {conta.ID},
		"versao":  {strconv.Itoa(conta.Versao)},
	}
	resp := enviar(t, a.servidor, caminhoDaPromocao, form, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusNoContent)

	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("a promoção da conta %q não emitiu o cookie %q", conta.ID, nomeDoCookie)
	}
	return cookie
}

func (a *ambienteDeCobrancas) criarContaDeCobranca(t *testing.T, email, papel, status string) contaSintetica {
	t.Helper()
	return criarContaDeLogin(t, a.pool, email, "", papel, status, a.hash)
}

// criarAtletaDeCobranca grava conta de atleta e ficha na categoria e no
// status pedidos. A preferência de push nasce desligada (default da
// ficha): a cobrança e o aviso em A21 não dependem dela.
func (a *ambienteDeCobrancas) criarAtletaDeCobranca(t *testing.T, email, nome, categoria, status string) contaSintetica {
	t.Helper()

	conta := a.criarContaDeCobranca(t, email, "athlete", status)
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14'::date, $3, $4)`, conta.ID, nome, posicaoPadraoDoAtleta, categoria); err != nil {
		t.Fatalf("criar a ficha sintética da conta %q: %v", conta.ID, err)
	}
	return conta
}

// definirCategoriasFinanceiras grava a projeção de escopo do admin:
// nil = NULL (todas), fatia vazia não nula = nenhuma, lista = somente
// as indicadas. ALTERA users.finance_category_ids direto no banco, como
// um provisionamento faria; nenhuma rota de gestão dessa coluna é
// exercitada nesta tarefa.
func definirCategoriasFinanceiras(t *testing.T, pool *pgxpool.Pool, adminID string, categorias []string) {
	t.Helper()

	var err error
	switch {
	case categorias == nil:
		_, err = pool.Exec(t.Context(), `
UPDATE users SET finance_category_ids = NULL, updated_at = now()
WHERE id = $1::uuid`, adminID)
	case len(categorias) == 0:
		_, err = pool.Exec(t.Context(), `
UPDATE users SET finance_category_ids = ARRAY[]::text[], updated_at = now()
WHERE id = $1::uuid`, adminID)
	default:
		_, err = pool.Exec(t.Context(), `
UPDATE users SET finance_category_ids = $2::text[], updated_at = now()
WHERE id = $1::uuid`, adminID, categorias)
	}
	if err != nil {
		t.Fatalf("definir o escopo financeiro da conta %q: %v", adminID, err)
	}
}

// idsDaCobranca monta o ponteiro da seleção manual. Sem argumentos, a
// fatia é vazia mas não nula: vira "atleta_ids":[] no JSON (uma fatia
// variádica sem argumentos seria nil e marshaleria null, que o contrato
// não exercita).
func idsDaCobranca(ids ...string) *[]string {
	lista := append([]string{}, ids...)
	return &lista
}

// vencimentoFuturoDaCobranca devolve uma data civil dez dias adiante no
// fuso do clube, no formato YYYY-MM-DD do contrato.
func vencimentoFuturoDaCobranca() string {
	return dataCivil(time.Now().In(fusoDoClube).AddDate(0, 0, 10))
}

// requisitarCobrancaCru envia um corpo JSON literal (valor fracionário,
// campo desconhecido) que a escrita tipada não representaria.
func requisitarCobrancaCru(t *testing.T, servidor http.Handler, corpo []byte, cookie *http.Cookie) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, caminhoDasCobrancasDoAdmin, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	return requisicao(t, servidor, req, cookie)
}

// exigirErroDeCobranca confere status, cache privado e código exatos.
func exigirErroDeCobranca(t *testing.T, resp *http.Response, status int, codigo string) {
	t.Helper()
	exigirErroDoCadastro(t, resp, status, codigo)
}

// exigirCriacaoDeCobrancas aceita só 201 e o envelope {cobrancas:[]}
// não nulo, como a criação de treinos aceita o seu envelope.
func exigirCriacaoDeCobrancas(t *testing.T, resp *http.Response) ([]cobrancaNaApi, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusCreated)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	lista := decodificarCorpo[listaDeCobrancas](t, corpo)
	if lista.Cobrancas == nil {
		t.Fatalf("cobrancas veio null; quer lista: %s", corpo)
	}
	return lista.Cobrancas, corpo
}

// exigirUUIDDeCobranca confere o formato canônico em minúsculas.
func exigirUUIDDeCobranca(t *testing.T, id string) {
	t.Helper()

	if len(id) != 36 || strings.Count(id, "-") != 4 {
		t.Fatalf("id = %q, quer UUID", id)
	}
	for _, caractere := range id {
		if !strings.ContainsRune("0123456789abcdef-", caractere) {
			t.Fatalf("id = %q, quer UUID em minúsculas", id)
		}
	}
}

// contarCobrancas conta as linhas de charges no banco descartável.
func contarCobrancas(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM charges`).Scan(&total); err != nil {
		t.Fatalf("contar as cobranças persistidas: %v", err)
	}
	return total
}

// cobrancasPersistidas lê charges direto, sem passar pela API.
func cobrancasPersistidas(t *testing.T, pool *pgxpool.Pool) []linhaDeCobrancaPersistida {
	t.Helper()

	linhas, err := pool.Query(t.Context(), `
SELECT id::text, category_id, title, amount_cents, due_date::text, athlete_id::text, status
FROM charges
ORDER BY athlete_id, id`)
	if err != nil {
		t.Fatalf("ler as cobranças persistidas: %v", err)
	}
	defer linhas.Close()

	linhasLidas := make([]linhaDeCobrancaPersistida, 0)
	for linhas.Next() {
		var linha linhaDeCobrancaPersistida
		if err := linhas.Scan(&linha.ID, &linha.Categoria, &linha.Titulo,
			&linha.ValorCentavos, &linha.Vencimento, &linha.AtletaID, &linha.Estado); err != nil {
			t.Fatalf("ler a cobrança persistida: %v", err)
		}
		linhasLidas = append(linhasLidas, linha)
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("percorrer as cobranças persistidas: %v", err)
	}
	return linhasLidas
}

// cobrancaPersistidaDoAtleta localiza a linha do destinatário com o
// valor e o vencimento exatos publicados.
func cobrancaPersistidaDoAtleta(t *testing.T, pool *pgxpool.Pool, atletaID string) linhaDeCobrancaPersistida {
	t.Helper()

	var linha linhaDeCobrancaPersistida
	err := pool.QueryRow(t.Context(), `
SELECT id::text, category_id, title, amount_cents, due_date::text, athlete_id::text, status
FROM charges
WHERE athlete_id = $1::uuid`, atletaID).Scan(&linha.ID, &linha.Categoria, &linha.Titulo,
		&linha.ValorCentavos, &linha.Vencimento, &linha.AtletaID, &linha.Estado)
	if err != nil {
		t.Fatalf("ler a cobrança persistida do atleta %q: %v", atletaID, err)
	}
	return linha
}

// exigirCobrancaPublicada confere um item da resposta contra o pedido.
func exigirCobrancaPublicada(t *testing.T, cobranca cobrancaNaApi, categoria, titulo string, valorCentavos int64, vencimento, atletaID string) {
	t.Helper()

	exigirUUIDDeCobranca(t, cobranca.ID)
	if cobranca.Categoria != categoria {
		t.Errorf("categoria = %q, quer %q", cobranca.Categoria, categoria)
	}
	if cobranca.Titulo != titulo {
		t.Errorf("titulo = %q, quer %q", cobranca.Titulo, titulo)
	}
	if cobranca.ValorCentavos != valorCentavos {
		t.Errorf("valor_centavos = %d, quer %d (centavos exatos)", cobranca.ValorCentavos, valorCentavos)
	}
	if cobranca.Vencimento != vencimento {
		t.Errorf("vencimento = %q, quer %q (data civil YYYY-MM-DD)", cobranca.Vencimento, vencimento)
	}
	if cobranca.AtletaID != atletaID {
		t.Errorf("atleta_id = %q, quer %q", cobranca.AtletaID, atletaID)
	}
	if cobranca.Estado != "open" {
		t.Errorf("estado = %q, quer open na criação", cobranca.Estado)
	}
}

// exigirAvisoDeCobrancaNoBanco confere a linha de A21 da cobrança: tipo,
// destinatário, categoria, chave/recurso estáveis no id da cobrança e
// nenhuma leitura prévia. Título e corpo são do produtor: aqui só se
// exige conteúdo não branco, sem fixar a redação.
func exigirAvisoDeCobrancaNoBanco(t *testing.T, pool *pgxpool.Pool, cobranca cobrancaNaApi) {
	t.Helper()

	var (
		categoria, recurso, titulo, corpo sql.NullString
		lidoEm                            sql.NullTime
	)
	err := pool.QueryRow(t.Context(), `
SELECT category_id, resource_id, title, body, read_at
FROM notifications
WHERE recipient_user_id = $1::uuid
  AND type = 'charge_created'
  AND source_event_key = $2`, cobranca.AtletaID, cobranca.ID).Scan(
		&categoria, &recurso, &titulo, &corpo, &lidoEm)
	if err != nil {
		t.Fatalf("ler o aviso da cobrança %q: %v", cobranca.ID, err)
	}
	if !categoria.Valid || categoria.String != cobranca.Categoria {
		t.Errorf("category_id do aviso = %v, quer %q", categoria, cobranca.Categoria)
	}
	if !recurso.Valid || recurso.String != cobranca.ID {
		t.Errorf("resource_id do aviso = %v, quer o id da cobrança %q", recurso, cobranca.ID)
	}
	if !titulo.Valid || strings.TrimSpace(titulo.String) == "" {
		t.Errorf("o aviso da cobrança %q veio sem título", cobranca.ID)
	}
	if !corpo.Valid || strings.TrimSpace(corpo.String) == "" {
		t.Errorf("o aviso da cobrança %q veio sem corpo", cobranca.ID)
	}
	if lidoEm.Valid {
		t.Errorf("read_at do aviso novo = %v, quer nulo", lidoEm.Time)
	}
}

// instalarFalhaNaCobrancaDoAtleta cria um trigger de fixture que aborta
// a inserção da cobrança do atleta indicado (o "segundo destinatário"
// do teste de rollback). O alvo fica numa tabela do banco descartável e
// é removido no Cleanup do teste, junto do trigger e da função: o
// banco inteiro é jogado fora ao fim, então nada vaza para outras
// suítes mesmo num caminho de falha.
func instalarFalhaNaCobrancaDoAtleta(t *testing.T, pool *pgxpool.Pool, atletaID string) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
CREATE TABLE cobranca_com_falha_de_teste (
  athlete_id uuid NOT NULL
)`); err != nil {
		t.Fatalf("criar a tabela de falha da cobrança: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `INSERT INTO cobranca_com_falha_de_teste (athlete_id) VALUES ($1::uuid)`, atletaID); err != nil {
		t.Fatalf("marcar o atleta da falha da cobrança: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION falhar_na_cobranca_de_teste()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM cobranca_com_falha_de_teste WHERE athlete_id = NEW.athlete_id) THEN
    RAISE EXCEPTION 'falha sintética na segunda cobrança do lote';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql`); err != nil {
		t.Fatalf("criar a função de falha da cobrança: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE TRIGGER charges_falha_de_teste
BEFORE INSERT ON charges
FOR EACH ROW EXECUTE FUNCTION falhar_na_cobranca_de_teste()`); err != nil {
		t.Fatalf("criar o trigger de falha da cobrança: %v", err)
	}
	t.Cleanup(func() { removerFalhaNaCobranca(t, pool) })
}

// removerFalhaNaCobranca desfaz o fixture de rollback. É idempotente
// para poder rodar no Cleanup depois de uma remoção explícita.
// No Cleanup, t.Context() já está cancelado, então a remoção usa um
// contexto novo e curto sobre o pool ainda aberto: o registro deste
// Cleanup é posterior ao do fechamento do pool no ambiente, e a ordem
// LIFO do testing roda a remoção antes de o pool fechar.
func removerFalhaNaCobranca(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	ctx, cancelar := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelar()

	comandos := []string{
		`DROP TRIGGER IF EXISTS charges_falha_de_teste ON charges`,
		`DROP FUNCTION IF EXISTS falhar_na_cobranca_de_teste()`,
		`DROP TABLE IF EXISTS cobranca_com_falha_de_teste`,
	}
	for _, comando := range comandos {
		if _, err := pool.Exec(ctx, comando); err != nil {
			t.Fatalf("remover o fixture de falha da cobrança: %v", err)
		}
	}
}

// TestCobrancasContratoCriacaoParaCategoria cobre "Publicar para a
// categoria": sem atleta_ids, só os atletas ativos da categoria recebem
// cobrança Em aberto com título, valor em centavos e vencimento
// publicados; cada cobrança persiste uma linha e um aviso em A21, e a
// caixa de cada atleta mostra apenas o próprio aviso, com destino
// /cobrancas, mesmo com a preferência de push desligada.
func TestCobrancasContratoCriacaoParaCategoria(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	admin := a.criarContaDeCobranca(t, "cobrancas.categoria.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	ativaA := a.criarAtletaDeCobranca(t, "cobrancas.categoria.a@siena.invalid", "Atleta A", "fem_base", "active")
	ativaB := a.criarAtletaDeCobranca(t, "cobrancas.categoria.b@siena.invalid", "Atleta B", "fem_base", "active")
	_ = a.criarAtletaDeCobranca(t, "cobrancas.categoria.pendente@siena.invalid", "Atleta Pendente", "fem_base", "pending_approval")
	_ = a.criarAtletaDeCobranca(t, "cobrancas.categoria.rejeitada@siena.invalid", "Atleta Rejeitada", "fem_base", "rejected")
	outraCategoria := a.criarAtletaDeCobranca(t, "cobrancas.categoria.outra@siena.invalid", "Atleta de Outra Categoria", "masc_comp", "active")
	_ = a.criarAtletaDeCobranca(t, "cobrancas.categoria.femcomp@siena.invalid", "Atleta Fem Comp", "fem_comp", "active")

	vencimento := vencimentoFuturoDaCobranca()
	pedido := escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Mensalidade de dezembro",
		ValorCentavos: 2590,
		Vencimento:    vencimento,
		// AtletaIDs ausente: publica para a categoria inteira.
	}

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
		pedido, origemDaWeb, cookieAdmin, nil)
	cobrancas, corpo := exigirCriacaoDeCobrancas(t, resp)
	if len(cobrancas) != 2 {
		t.Fatalf("criação para a categoria devolveu %d cobrança(s), quer 2 (só as ativas da categoria): %s",
			len(cobrancas), corpo)
	}

	// O envelope é exato: {"cobrancas":[{...sete campos...}]} sem extras.
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &envelope); err != nil {
		t.Fatalf("a resposta não é um objeto JSON: %v (%s)", err, corpo)
	}
	exigirCamposDoObjeto(t, envelope, "cobrancas")
	var itens []map[string]json.RawMessage
	if err := json.Unmarshal(envelope["cobrancas"], &itens); err != nil {
		t.Fatalf("cobrancas não é uma lista de objetos: %v (%s)", err, corpo)
	}
	for _, item := range itens {
		exigirCamposDoObjeto(t, item,
			"id", "categoria", "titulo", "valor_centavos", "vencimento", "atleta_id", "estado")
	}

	porAtleta := make(map[string]cobrancaNaApi, len(cobrancas))
	for _, cobranca := range cobrancas {
		exigirCobrancaPublicada(t, cobranca, "fem_base", pedido.Titulo, 2590, vencimento, cobranca.AtletaID)
		if _, repetido := porAtleta[cobranca.AtletaID]; repetido {
			t.Fatalf("a categoria publicou duas cobranças para o atleta %q", cobranca.AtletaID)
		}
		porAtleta[cobranca.AtletaID] = cobranca
	}
	for _, atleta := range []contaSintetica{ativaA, ativaB} {
		if _, existe := porAtleta[atleta.ID]; !existe {
			t.Errorf("o atleta ativo %q não recebeu cobrança; resposta: %s", atleta.ID, corpo)
		}
	}

	// O estado persistido é o publicado: uma linha por destinatário com
	// valor em centavos, data civil e status open.
	if total := contarCobrancas(t, a.pool); total != 2 {
		t.Fatalf("charges persistidas = %d, quer 2", total)
	}
	for _, atleta := range []contaSintetica{ativaA, ativaB} {
		linha := cobrancaPersistidaDoAtleta(t, a.pool, atleta.ID)
		quer := porAtleta[atleta.ID]
		if linha.ID != quer.ID {
			t.Errorf("charges.id do atleta %q = %q, quer o id da resposta %q", atleta.ID, linha.ID, quer.ID)
		}
		if linha.Categoria != "fem_base" || linha.Titulo != pedido.Titulo {
			t.Errorf("categoria/titulo persistidos = %q/%q, quer fem_base/%q", linha.Categoria, linha.Titulo, pedido.Titulo)
		}
		if linha.ValorCentavos != 2590 {
			t.Errorf("amount_cents persistido = %d, quer 2590", linha.ValorCentavos)
		}
		if linha.Vencimento != vencimento {
			t.Errorf("due_date persistida = %q, quer %q", linha.Vencimento, vencimento)
		}
		if linha.Estado != "open" {
			t.Errorf("status persistido = %q, quer open", linha.Estado)
		}
		exigirAvisoDeCobrancaNoBanco(t, a.pool, quer)
	}
	if total := totalDeAvisos(t, a.pool); total != 2 {
		t.Fatalf("avisos de A21 publicados = %d, quer 2 (um por cobrança)", total)
	}

	// A caixa da destinatária mostra o próprio aviso, não lido, abrindo
	// /cobrancas; a conta de outra categoria não vê nada.
	caixa, corpoCaixa := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, a.abrirSessao(t, ativaA)), http.StatusOK)
	if len(caixa.Avisos) != 1 {
		t.Fatalf("a caixa da atleta A = %+v, quer 1 aviso: %s", caixa, corpoCaixa)
	}
	aviso := caixa.Avisos[0]
	if aviso.Tipo != "charge_created" {
		t.Errorf("type do aviso = %q, quer charge_created", aviso.Tipo)
	}
	if aviso.Destino == nil || *aviso.Destino != "/cobrancas" {
		t.Errorf("destination do aviso = %v, quer /cobrancas", aviso.Destino)
	}
	if aviso.LidoEm != nil {
		t.Errorf("read_at do aviso = %q, quer null (acabou de ser publicado)", *aviso.LidoEm)
	}
	if caixa.NaoLidas != 1 {
		t.Errorf("unread_count = %d, quer 1", caixa.NaoLidas)
	}
	if bytes.Contains(corpoCaixa, []byte("source_event_key")) || bytes.Contains(corpoCaixa, []byte(porAtleta[ativaB.ID].ID)) {
		t.Errorf("a caixa vazou a chave do evento ou a cobrança de outra atleta: %s", corpoCaixa)
	}

	caixaOutra, _ := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, a.abrirSessao(t, outraCategoria)), http.StatusOK)
	if len(caixaOutra.Avisos) != 0 || caixaOutra.NaoLidas != 0 {
		t.Errorf("a caixa de outra categoria = %+v, quer vazia", caixaOutra)
	}
}

// TestCobrancasContratoCriacaoParaSelecionados cobre "Publicar para
// atletas selecionados": com atleta_ids, somente os selecionados
// recebem a cobrança, com valor exato em centavos e vencimento
// informados, um aviso por cobrança.
func TestCobrancasContratoCriacaoParaSelecionados(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	admin := a.criarContaDeCobranca(t, "cobrancas.selecionados.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	selecionadaA := a.criarAtletaDeCobranca(t, "cobrancas.selecionados.a@siena.invalid", "Selecionada A", "fem_comp", "active")
	selecionadaB := a.criarAtletaDeCobranca(t, "cobrancas.selecionados.b@siena.invalid", "Selecionada B", "fem_comp", "active")
	naoSelecionada := a.criarAtletaDeCobranca(t, "cobrancas.selecionados.c@siena.invalid", "Não Selecionada", "fem_comp", "active")

	vencimento := vencimentoFuturoDaCobranca()
	pedido := escritaDeCobranca{
		Categoria:     "fem_comp",
		Titulo:        "Taxa de inscrição do torneio",
		ValorCentavos: 123456,
		Vencimento:    vencimento,
		// Ordem invertida de propósito: a resposta é conferida por
		// destinatário, sem depender da ordem de inserção.
		AtletaIDs: idsDaCobranca(selecionadaB.ID, selecionadaA.ID),
	}

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
		pedido, origemDaWeb, cookieAdmin, nil)
	cobrancas, corpo := exigirCriacaoDeCobrancas(t, resp)
	if len(cobrancas) != 2 {
		t.Fatalf("criação selecionada devolveu %d cobrança(s), quer 2: %s", len(cobrancas), corpo)
	}
	for _, cobranca := range cobrancas {
		exigirCobrancaPublicada(t, cobranca, "fem_comp", pedido.Titulo, 123456, vencimento, cobranca.AtletaID)
		if cobranca.AtletaID != selecionadaA.ID && cobranca.AtletaID != selecionadaB.ID {
			t.Errorf("a seleção publicou para a atleta_id %q, fora da seleção", cobranca.AtletaID)
		}
		exigirAvisoDeCobrancaNoBanco(t, a.pool, cobranca)
	}

	if total := contarCobrancas(t, a.pool); total != 2 {
		t.Fatalf("charges persistidas = %d, quer 2", total)
	}
	linha := cobrancaPersistidaDoAtleta(t, a.pool, selecionadaA.ID)
	if linha.ValorCentavos != 123456 || linha.Vencimento != vencimento {
		t.Errorf("persistido = %d centavos em %q, quer 123456 em %q", linha.ValorCentavos, linha.Vencimento, vencimento)
	}
	var daNaoSelecionada int
	if err := a.pool.QueryRow(t.Context(), `
SELECT count(*) FROM charges WHERE athlete_id = $1::uuid`, naoSelecionada.ID).Scan(&daNaoSelecionada); err != nil {
		t.Fatalf("contar as cobranças da atleta não selecionada: %v", err)
	}
	if daNaoSelecionada != 0 {
		t.Errorf("a atleta não selecionada recebeu %d cobrança(s)", daNaoSelecionada)
	}
	if total := totalDeAvisos(t, a.pool); total != 2 {
		t.Errorf("avisos publicados = %d, quer 2", total)
	}
}

// TestCobrancasContratoValidacaoNaoGravaNada cobre a validação do lote:
// valor em centavos positivo e inteiro, vencimento como data civil
// real, título e categoria presentes, seleção explícita não vazia e
// sem duplicatas. Nenhuma tentativa inválida grava cobrança ou aviso.
func TestCobrancasContratoValidacaoNaoGravaNada(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	admin := a.criarContaDeCobranca(t, "cobrancas.validacao.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)
	atleta := a.criarAtletaDeCobranca(t, "cobrancas.validacao.atleta@siena.invalid", "Atleta da Validação", "fem_base", "active")
	_ = a.criarAtletaDeCobranca(t, "cobrancas.validacao.pendente@siena.invalid", "Pendente de Outra Categoria", "masc_base", "pending_approval")

	vencimento := vencimentoFuturoDaCobranca()
	base := escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Mensalidade válida",
		ValorCentavos: 2590,
		Vencimento:    vencimento,
	}
	com := func(ajustar func(*escritaDeCobranca)) escritaDeCobranca {
		pedido := base
		ajustar(&pedido)
		return pedido
	}

	casos := []struct {
		nome    string
		pedido  escritaDeCobranca
		cru     string
		status  int
		codigo  string
	}{
		{"valor zero", com(func(p *escritaDeCobranca) { p.ValorCentavos = 0 }), "", http.StatusBadRequest, "invalid_request"},
		{"valor negativo", com(func(p *escritaDeCobranca) { p.ValorCentavos = -100 }), "", http.StatusBadRequest, "invalid_request"},
		{"título só com espaços", com(func(p *escritaDeCobranca) { p.Titulo = "   " }), "", http.StatusBadRequest, "invalid_request"},
		{"categoria ausente", com(func(p *escritaDeCobranca) { p.Categoria = "" }), "", http.StatusBadRequest, "invalid_request"},
		{"categoria fora do catálogo", com(func(p *escritaDeCobranca) { p.Categoria = "fem_master" }), "", http.StatusUnprocessableEntity, "invalid_category"},
		{"vencimento ausente", com(func(p *escritaDeCobranca) { p.Vencimento = "" }), "", http.StatusBadRequest, "invalid_request"},
		{"vencimento em formato brasileiro", com(func(p *escritaDeCobranca) { p.Vencimento = "20/12/2026" }), "", http.StatusBadRequest, "invalid_request"},
		{"vencimento com dia inexistente", com(func(p *escritaDeCobranca) { p.Vencimento = "2026-02-30" }), "", http.StatusBadRequest, "invalid_request"},
		{"vencimento com hora", com(func(p *escritaDeCobranca) { p.Vencimento = "2026-12-20T03:00:00Z" }), "", http.StatusBadRequest, "invalid_request"},
		{"atleta_ids explicitamente vazio", com(func(p *escritaDeCobranca) { p.AtletaIDs = idsDaCobranca() }), "", http.StatusBadRequest, "invalid_request"},
		{"atleta_ids duplicado", com(func(p *escritaDeCobranca) { p.AtletaIDs = idsDaCobranca(atleta.ID, atleta.ID) }), "", http.StatusBadRequest, "invalid_request"},
		{"atleta_ids malformado", com(func(p *escritaDeCobranca) { p.AtletaIDs = idsDaCobranca("nao-e-uuid") }), "", http.StatusBadRequest, "invalid_request"},
		{"categoria sem atleta ativo", com(func(p *escritaDeCobranca) { p.Categoria = "masc_base" }), "", http.StatusUnprocessableEntity, "no_eligible_recipients"},
		{"valor fracionário em reais", escritaDeCobranca{},
			`{"categoria":"fem_base","titulo":"Mensalidade","valor_centavos":25.90,"vencimento":"` + vencimento + `"}`,
			http.StatusBadRequest, "invalid_request"},
		{"campo fora do contrato", escritaDeCobranca{},
			`{"categoria":"fem_base","titulo":"Mensalidade","valor_centavos":2590,"vencimento":"` + vencimento + `","atleta_id":"` + atleta.ID + `"}`,
			http.StatusBadRequest, "invalid_request"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			var resp *http.Response
			if caso.cru != "" {
				resp = requisitarCobrancaCru(t, a.servidor, []byte(caso.cru), cookieAdmin)
			} else {
				resp = requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
					caso.pedido, origemDaWeb, cookieAdmin, nil)
			}
			exigirErroDeCobranca(t, resp, caso.status, caso.codigo)
		})
	}

	if total := contarCobrancas(t, a.pool); total != 0 {
		t.Fatalf("as tentativas inválidas gravaram %d cobrança(s), quer 0", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 0 {
		t.Fatalf("as tentativas inválidas publicaram %d aviso(s), quer 0", total)
	}
}

// TestCobrancasContratoSelecaoInelegivelNaoPublicaLote cobre a segunda
// metade de "Restringir seleção e gravação parcial": uma seleção que
// mistura um atleta válido com um inelegível (pendente, rejeitado, de
// outra categoria, inexistente ou conta que não é atleta) não publica
// nada, nem para o válido.
func TestCobrancasContratoSelecaoInelegivelNaoPublicaLote(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	admin := a.criarContaDeCobranca(t, "cobrancas.selecao.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)
	valida := a.criarAtletaDeCobranca(t, "cobrancas.selecao.valida@siena.invalid", "Atleta Válida", "fem_base", "active")
	pendente := a.criarAtletaDeCobranca(t, "cobrancas.selecao.pendente@siena.invalid", "Atleta Pendente", "fem_base", "pending_approval")
	rejeitada := a.criarAtletaDeCobranca(t, "cobrancas.selecao.rejeitada@siena.invalid", "Atleta Rejeitada", "fem_base", "rejected")
	outraCategoria := a.criarAtletaDeCobranca(t, "cobrancas.selecao.outra@siena.invalid", "Atleta de Outra Categoria", "masc_comp", "active")
	contaAdmin := a.criarContaDeCobranca(t, "cobrancas.selecao.conta.admin@siena.invalid", "admin", "active")
	contaCoach := a.criarContaDeCobranca(t, "cobrancas.selecao.conta.coach@siena.invalid", "coach", "active")

	casos := []struct {
		nome       string
		inelegivel string
	}{
		{"atleta pendente", pendente.ID},
		{"atleta rejeitado", rejeitada.ID},
		{"atleta de outra categoria", outraCategoria.ID},
		{"atleta inexistente", uuidInexistenteDaCobranca},
		{"conta de admin na seleção", contaAdmin.ID},
		{"conta de coach na seleção", contaCoach.ID},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			pedido := escritaDeCobranca{
				Categoria:     "fem_base",
				Titulo:        "Mensalidade com inelegível",
				ValorCentavos: 2590,
				Vencimento:    vencimentoFuturoDaCobranca(),
				AtletaIDs:     idsDaCobranca(valida.ID, caso.inelegivel),
			}
			resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
				pedido, origemDaWeb, cookieAdmin, nil)
			exigirErroDeCobranca(t, resp, http.StatusUnprocessableEntity, "invalid_data")
		})
	}

	if total := contarCobrancas(t, a.pool); total != 0 {
		t.Fatalf("as seleções inelegíveis publicaram %d cobrança(s), quer 0 (nem a válida)", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 0 {
		t.Fatalf("as seleções inelegíveis publicaram %d aviso(s), quer 0", total)
	}
}

// TestCobrancasContratoAutorizacaoEEscopoFinanceiro cobre a guarda de
// B07: mutação de admin ativo com origem válida; admin global
// (finance_category_ids NULL) preservado; admin com lista vazia não
// publica nada; admin com lista preenchida publica só nas categorias
// indicadas; coach não vira admin financeiro por category_staff.
func TestCobrancasContratoAutorizacaoEEscopoFinanceiro(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "cobrancas.escopo.global@siena.invalid", "admin", "active")
	adminRestrito := a.criarContaDeCobranca(t, "cobrancas.escopo.restrito@siena.invalid", "admin", "active")
	adminSemEscopo := a.criarContaDeCobranca(t, "cobrancas.escopo.vazio@siena.invalid", "admin", "active")
	adminInativo := a.criarContaDeCobranca(t, "cobrancas.escopo.inativo@siena.invalid", "admin", "pending_approval")
	coach := a.criarContaDeCobranca(t, "cobrancas.escopo.coach@siena.invalid", "coach", "active")
	// O vínculo de comissão na categoria NÃO concede escopo financeiro.
	criarVinculoDoClube(t, a.pool, "", "fem_base", "Treinadora Sintética", "Treinadora")

	atletaFem := a.criarAtletaDeCobranca(t, "cobrancas.escopo.fem@siena.invalid", "Atleta Fem", "fem_base", "active")
	atletaMasc := a.criarAtletaDeCobranca(t, "cobrancas.escopo.masc@siena.invalid", "Atleta Masc", "masc_comp", "active")

	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	definirCategoriasFinanceiras(t, a.pool, adminRestrito.ID, []string{"fem_base"})
	definirCategoriasFinanceiras(t, a.pool, adminSemEscopo.ID, []string{})

	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieRestrito := a.abrirSessao(t, adminRestrito)
	cookieSemEscopo := a.abrirSessao(t, adminSemEscopo)
	cookieInativo := a.abrirSessao(t, adminInativo)
	cookieCoach := a.abrirSessao(t, coach)
	cookieAtleta := a.abrirSessao(t, atletaFem)

	vencimento := vencimentoFuturoDaCobranca()
	casos := []struct {
		nome     string
		categoria string
		origem   string
		cookie   *http.Cookie
		status   int
		codigo   string
	}{
		{"sem sessão", "fem_base", origemDaWeb, nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta", "fem_base", origemDaWeb, cookieAtleta, http.StatusForbidden, "forbidden"},
		{"coach com vínculo de comissão", "fem_base", origemDaWeb, cookieCoach, http.StatusForbidden, "forbidden"},
		{"admin pendente", "fem_base", origemDaWeb, cookieInativo, http.StatusForbidden, "forbidden"},
		{"admin global sem origem", "fem_base", "", cookieGlobal, http.StatusForbidden, "forbidden"},
		{"admin global origem alheia", "fem_base", "http://malicioso.invalid", cookieGlobal, http.StatusForbidden, "forbidden"},
		{"admin com escopo vazio", "fem_base", origemDaWeb, cookieSemEscopo, http.StatusForbidden, "forbidden"},
		{"admin restrito fora do escopo", "masc_comp", origemDaWeb, cookieRestrito, http.StatusForbidden, "forbidden"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			pedido := escritaDeCobranca{
				Categoria:     caso.categoria,
				Titulo:        "Tentativa negada",
				ValorCentavos: 2590,
				Vencimento:    vencimento,
			}
			resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
				pedido, caso.origem, caso.cookie, nil)
			exigirErroDeCobranca(t, resp, caso.status, caso.codigo)
		})
	}
	if total := contarCobrancas(t, a.pool); total != 0 {
		t.Fatalf("as tentativas negadas gravaram %d cobrança(s), quer 0", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 0 {
		t.Fatalf("as tentativas negadas publicaram %d aviso(s), quer 0", total)
	}

	// O admin global continua publicando em qualquer categoria (a
	// projeção NULL preserva o comportamento dos admins existentes).
	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin, escritaDeCobranca{
		Categoria:     "masc_comp",
		Titulo:        "Cobrança do admin global",
		ValorCentavos: 1000,
		Vencimento:    vencimento,
		AtletaIDs:     idsDaCobranca(atletaMasc.ID),
	}, origemDaWeb, cookieGlobal, nil)
	cobrancas, corpo := exigirCriacaoDeCobrancas(t, resp)
	if len(cobrancas) != 1 || cobrancas[0].AtletaID != atletaMasc.ID {
		t.Fatalf("o admin global publicou %+v, quer a cobrança do atleta masc: %s", cobrancas, corpo)
	}

	// O admin restrito publica na categoria indicada.
	resp = requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin, escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Cobrança do admin restrito",
		ValorCentavos: 2000,
		Vencimento:    vencimento,
		AtletaIDs:     idsDaCobranca(atletaFem.ID),
	}, origemDaWeb, cookieRestrito, nil)
	cobrancas, corpo = exigirCriacaoDeCobrancas(t, resp)
	if len(cobrancas) != 1 || cobrancas[0].AtletaID != atletaFem.ID {
		t.Fatalf("o admin restrito publicou %+v, quer a cobrança da atleta fem: %s", cobrancas, corpo)
	}

	// Mesmo dentro da categoria autorizada, atleta de outra categoria
	// na seleção é inelegível: o lote cai sem publicar.
	resp = requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin, escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Seleção cruzada",
		ValorCentavos: 3000,
		Vencimento:    vencimento,
		AtletaIDs:     idsDaCobranca(atletaMasc.ID),
	}, origemDaWeb, cookieRestrito, nil)
	exigirErroDeCobranca(t, resp, http.StatusUnprocessableEntity, "invalid_data")

	if total := contarCobrancas(t, a.pool); total != 2 {
		t.Fatalf("charges após os sucessos = %d, quer 2 (a seleção cruzada não publicou)", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 2 {
		t.Fatalf("avisos após os sucessos = %d, quer 2", total)
	}
}

// TestCobrancasContratoRollbackNaSegundaCobranca cobre a atomicidade do
// lote: a inserção da segunda cobrança destinatária falha (trigger de
// fixture), o pedido responde 500 internal e não fica nenhuma cobrança
// nem aviso — nem o da primeira destinatária já inserida. Removido o
// trigger, a mesma publicação passa inteira.
func TestCobrancasContratoRollbackNaSegundaCobranca(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	admin := a.criarContaDeCobranca(t, "cobrancas.rollback.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)
	primeira := a.criarAtletaDeCobranca(t, "cobrancas.rollback.a@siena.invalid", "Primeira Destinatária", "fem_base", "active")
	segunda := a.criarAtletaDeCobranca(t, "cobrancas.rollback.b@siena.invalid", "Segunda Destinatária", "fem_base", "active")

	pedido := escritaDeCobranca{
		Categoria:     "fem_base",
		Titulo:        "Mensalidade do rollback",
		ValorCentavos: 2590,
		Vencimento:    vencimentoFuturoDaCobranca(),
		AtletaIDs:     idsDaCobranca(primeira.ID, segunda.ID),
	}

	instalarFalhaNaCobrancaDoAtleta(t, a.pool, segunda.ID)

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
		pedido, origemDaWeb, cookieAdmin, nil)
	exigirErroDeCobranca(t, resp, http.StatusInternalServerError, "internal")

	if total := contarCobrancas(t, a.pool); total != 0 {
		t.Fatalf("a falha da segunda cobrança deixou %d cobrança(s); o lote tinha de cair inteiro", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 0 {
		t.Fatalf("a falha da segunda cobrança deixou %d aviso(s); nenhum aviso pode preceder o commit", total)
	}

	// A caixa da primeira destinatária continua vazia: o aviso só pode
	// existir junto da cobrança commitada.
	caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, a.abrirSessao(t, primeira)), http.StatusOK)
	if len(caixa.Avisos) != 0 || caixa.NaoLidas != 0 {
		t.Fatalf("a caixa depois do rollback = %+v, quer vazia: %s", caixa, corpo)
	}

	removerFalhaNaCobranca(t, a.pool)

	// Sem o trigger, a mesma solicitação publica o lote inteiro.
	resp = requisitarTreino(t, a.servidor, http.MethodPost, caminhoDasCobrancasDoAdmin,
		pedido, origemDaWeb, cookieAdmin, nil)
	cobrancas, corpoRetry := exigirCriacaoDeCobrancas(t, resp)
	if len(cobrancas) != 2 {
		t.Fatalf("o retry depois do rollback devolveu %d cobrança(s), quer 2: %s", len(cobrancas), corpoRetry)
	}
	if total := contarCobrancas(t, a.pool); total != 2 {
		t.Fatalf("o retry terminou com %d cobrança(s), quer 2", total)
	}
	if total := totalDeAvisos(t, a.pool); total != 2 {
		t.Fatalf("o retry terminou com %d aviso(s), quer 2", total)
	}
	for _, cobranca := range cobrancas {
		exigirAvisoDeCobrancaNoBanco(t, a.pool, cobranca)
	}
}
