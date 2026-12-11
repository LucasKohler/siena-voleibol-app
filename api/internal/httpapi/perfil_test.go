package httpapi_test

// Testes do requisito "Leitura e edição dos próprios dados em A22" e de
// "Preferências de push persistidas" (spec perfil-atleta) e da decisão D4 do
// design: o atleta ativo lê e edita a própria ficha em uma única transação,
// sempre identificado pela sessão, com revisão de perfil e preferências por
// conta. A persistência é conferida direto no PostgreSQL descartável além da
// leitura seguinte.
//
// O contrato mínimo usado aqui e esperado de 4.2 é:
//
//   - GET /api/atleta/meu-perfil é montado no roteador real com sessão e
//     protegido por httpapi.ExigirAtletaAtivo. Sem sessão válida responde 401
//     "unauthorized"; atleta pendente ou recusado, coach e admin recebem 403
//     "forbidden"; todas as respostas usam Cache-Control: no-store.
//   - o titular recebe 200 com
//     {"athlete":{"name","birth_date","primary_position","secondary_position",
//     "jersey_number","contact_phone"},
//     "category":{"id","name","gender","level"},
//     "preferences":{"push_training_reminders","push_league_and_billing"},
//     "revision"}. A data de nascimento completa sai só para o próprio titular.
//     secondary_position, jersey_number e contact_phone chegam como null quando
//     ausentes. A leitura é sempre da conta da sessão: ID, categoria ou outra
//     conta enviados na URL não mudam o recorte, e a resposta não traz e-mail,
//     papel, status, senha, hash nem a revisão da análise de cadastro.
//   - PATCH /api/atleta/meu-perfil recebe a lista fechada
//     {"revision","name","birth_date","primary_position","secondary_position",
//     "jersey_number","contact_phone","push_training_reminders",
//     "push_league_and_billing"} e responde 200 com o mesmo corpo da leitura, já
//     com a revisão incrementada. Campo fora da lista (user_id, id, role,
//     status, category_id, password, email, phone...) responde 400
//     "invalid_request"; valor inválido responde 422 "invalid_data"; revisão
//     anterior à gravada responde 409 "revision_conflict"; conta ativa sem ficha
//     falha fechado com 500 "internal". A mutação exige Origin igual ao da web
//     (403 caso contrário) e grava dados e preferências na mesma transação.
//   - nome, nascimento como data civil, posição, camisa e telefone seguem as
//     regras de A04/A03: posições da tela, data real e não futura, camisa de 0 a
//     99 e telefone normalizado em E.164. Posição secundária, camisa e telefone
//     podem ser limpos com null. Editar contact_phone não altera users.phone, o
//     hash nem a versão de sessão: o identificador de login continua o mesmo e o
//     contato novo não vira login.
//   - as preferências nascem falsas, pertencem à conta e são lidas em sessões
//     posteriores. A edição não toca em users nem na ficha de outra conta.
//
// A rota, as contas e o catálogo são os reais do app sobre o banco descartável
// do teste. Todos os dados são sintéticos.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strconv"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const caminhoDoMeuPerfil = "/api/atleta/meu-perfil"

// atletaDoMeuPerfil é o bloco editável de A22. A data de nascimento completa só
// é devolvida ao titular; no Clube ela continua reduzida a dia/mês.
type atletaDoMeuPerfil struct {
	Nome              string  `json:"name"`
	Nascimento        string  `json:"birth_date"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
	NumeroDaCamisa    *int    `json:"jersey_number"`
	Contato           *string `json:"contact_phone"`
}

// categoriaDoMeuPerfil é a categoria de leitura exibida no cabeçalho de A22.
type categoriaDoMeuPerfil struct {
	ID     string `json:"id"`
	Nome   string `json:"name"`
	Genero string `json:"gender"`
	Nivel  string `json:"level"`
}

// preferenciasDoMeuPerfil são as duas opções persistidas por conta. Elas não
// concedem permissão do navegador nem substituem inscrição por dispositivo.
type preferenciasDoMeuPerfil struct {
	LembretesDeTreino bool `json:"push_training_reminders"`
	LigaECobranca     bool `json:"push_league_and_billing"`
}

// meuPerfil é o corpo de GET e de PATCH /api/atleta/meu-perfil.
type meuPerfil struct {
	Atleta       atletaDoMeuPerfil       `json:"athlete"`
	Categoria    categoriaDoMeuPerfil    `json:"category"`
	Preferencias preferenciasDoMeuPerfil `json:"preferences"`
	Revisao      int                     `json:"revision"`
}

// pedidoDePerfil é a lista fechada de campos editáveis de A22. Os ponteiros
// distinguem null (limpar) de um valor presente.
type pedidoDePerfil struct {
	Revisao           int     `json:"revision"`
	Nome              string  `json:"name"`
	Nascimento        string  `json:"birth_date"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
	NumeroDaCamisa    *int    `json:"jersey_number"`
	Contato           *string `json:"contact_phone"`
	LembretesDeTreino bool    `json:"push_training_reminders"`
	LigaECobranca     bool    `json:"push_league_and_billing"`
}

// partesDoPerfil preserva os objetos brutos para conferir o conjunto exato de
// campos antes de decodificar a projeção de A22.
type partesDoPerfil struct {
	Atleta       json.RawMessage `json:"athlete"`
	Categoria    json.RawMessage `json:"category"`
	Preferencias json.RawMessage `json:"preferences"`
}

// ambienteDePerfil reúne o roteador real com sessão e o banco descartável. A
// rota de promoção é a única montada pelo harness, como nos demais testes.
type ambienteDePerfil struct {
	servidor http.Handler
	pool     *pgxpool.Pool
}

func novoAmbienteDePerfil(t *testing.T) *ambienteDePerfil {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false)
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	mux := http.NewServeMux()
	mux.Handle("POST "+caminhoDaPromocao, sessoes.Carregar(rotaDePromocao(sessoes)))
	mux.Handle("/", roteador)

	return &ambienteDePerfil{servidor: mux, pool: pool}
}

// abrirSessao promove a conta sintética pela mesma operação que o login e a
// conclusão do cadastro usam.
func (a *ambienteDePerfil) abrirSessao(t *testing.T, conta contaSintetica) *http.Cookie {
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

// criarAtletaDoPerfil grava a conta e a ficha como a aprovação de B02 deixa o
// atleta em A22. users.phone continua sendo o identificador de login e
// contact_phone o WhatsApp da ficha.
func criarAtletaDoPerfil(t *testing.T, a *ambienteDePerfil, opcoes opcoesDoAtleta) contaSintetica {
	t.Helper()

	if opcoes.Categoria == "" {
		opcoes.Categoria = "masc_comp"
	}
	if opcoes.Nome == "" {
		opcoes.Nome = "Atleta do Perfil"
	}
	if opcoes.PosicaoPrincipal == "" {
		opcoes.PosicaoPrincipal = "Levantador"
	}
	return criarAtletaDoClube(t, a.pool, opcoes)
}

// pedidoAPartirDe monta o formulário completo com os dados atuais, como A22
// reenvia a lista fechada a cada salvamento.
func pedidoAPartirDe(atual meuPerfil, revisao int) pedidoDePerfil {
	return pedidoDePerfil{
		Revisao:           revisao,
		Nome:              atual.Atleta.Nome,
		Nascimento:        atual.Atleta.Nascimento,
		PosicaoPrincipal:  atual.Atleta.PosicaoPrincipal,
		PosicaoSecundaria: atual.Atleta.PosicaoSecundaria,
		NumeroDaCamisa:    atual.Atleta.NumeroDaCamisa,
		Contato:           atual.Atleta.Contato,
		LembretesDeTreino: atual.Preferencias.LembretesDeTreino,
		LigaECobranca:     atual.Preferencias.LigaECobranca,
	}
}

// mapaDoPedido converte o formulário em um mapa para os cenários que variam,
// omitem ou acrescentam um campo sem depender da lista fechada do tipo.
func mapaDoPedido(t *testing.T, pedido pedidoDePerfil) map[string]any {
	t.Helper()

	bruto, err := json.Marshal(pedido)
	if err != nil {
		t.Fatalf("remontar o pedido de perfil: %v", err)
	}
	var campos map[string]any
	if err := json.Unmarshal(bruto, &campos); err != nil {
		t.Fatalf("ler os campos do pedido de perfil: %v", err)
	}
	return campos
}

// patchearCru envia uma mutação JSON com Origin opcional (vazio deixa o
// cabeçalho ausente) e o cookie de sessão indicado.
func patchearCru(t *testing.T, servidor http.Handler, caminho string, corpo []byte, origem string, cookie *http.Cookie) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPatch, caminho, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, cookie)
}

// patchearJSON monta o corpo JSON de A22 e envia a mutação.
func patchearJSON(t *testing.T, servidor http.Handler, caminho string, corpo any, origem string, cookie *http.Cookie) *http.Response {
	t.Helper()

	dados, err := json.Marshal(corpo)
	if err != nil {
		t.Fatalf("montar o corpo de %s: %v", caminho, err)
	}
	return patchearCru(t, servidor, caminho, dados, origem, cookie)
}

// exigirMeuPerfil confere status, cache privado e decodifica A22, devolvendo
// também o corpo bruto para as checagens de campos e vazamento.
func exigirMeuPerfil(t *testing.T, resp *http.Response, status int) (meuPerfil, []byte) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[meuPerfil](t, corpo), corpo
}

// perfilDoTitular lê A22 como o próprio atleta e exige 200.
func perfilDoTitular(t *testing.T, a *ambienteDePerfil, cookie *http.Cookie) meuPerfil {
	t.Helper()

	perfil, _ := exigirMeuPerfil(t, buscar(t, a.servidor, caminhoDoMeuPerfil, cookie), http.StatusOK)
	return perfil
}

// fichaPersistida é o estado de athlete_profiles conferido direto no banco.
type fichaPersistida struct {
	Nome              string
	Nascimento        string
	PosicaoPrincipal  string
	PosicaoSecundaria sql.NullString
	Camisa            sql.NullInt64
	Contato           sql.NullString
	Revisao           int
	Lembretes         bool
	LigaECobranca     bool
}

func lerFichaPersistida(t *testing.T, pool *pgxpool.Pool, usuarioID string) fichaPersistida {
	t.Helper()

	var ficha fichaPersistida
	err := pool.QueryRow(t.Context(), `
SELECT name,
       birth_date::text,
       primary_position,
       secondary_position,
       jersey_number::bigint,
       contact_phone,
       profile_revision,
       push_training_reminders,
       push_league_and_billing
FROM athlete_profiles
WHERE user_id = $1::uuid`, usuarioID).Scan(
		&ficha.Nome,
		&ficha.Nascimento,
		&ficha.PosicaoPrincipal,
		&ficha.PosicaoSecundaria,
		&ficha.Camisa,
		&ficha.Contato,
		&ficha.Revisao,
		&ficha.Lembretes,
		&ficha.LigaECobranca,
	)
	if err != nil {
		t.Fatalf("ler a ficha persistida da conta %q: %v", usuarioID, err)
	}
	return ficha
}

// contaPersistida reúne os campos de users que a edição de perfil não pode
// alterar: identificador de login, hash e versão de sessão.
type contaPersistida struct {
	Telefone sql.NullString
	Hash     sql.NullString
	Versao   int
}

func lerContaPersistida(t *testing.T, pool *pgxpool.Pool, usuarioID string) contaPersistida {
	t.Helper()

	var conta contaPersistida
	err := pool.QueryRow(t.Context(), `
SELECT phone, password_hash, session_version
FROM users
WHERE id = $1::uuid`, usuarioID).Scan(&conta.Telefone, &conta.Hash, &conta.Versao)
	if err != nil {
		t.Fatalf("ler a conta persistida %q: %v", usuarioID, err)
	}
	return conta
}

// TestMeuPerfilRotaDeLeituraEEdicaoNoRoteadorReal confere que as duas operações
// existem no roteador real: GET exige sessão (401), PATCH exige a origem do app
// (403) antes da sessão, PATCH com origem e sem sessão responde 401 e outros
// métodos respondem 405. Antes de 4.2 os caminhos são desconhecidos e respondem
// 404, que é a falha esperada do perfil ainda ausente. Este caso não depende do
// PostgreSQL de teste.
func TestMeuPerfilRotaDeLeituraEEdicaoNoRoteadorReal(t *testing.T) {
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	exigirErroDoCadastro(t, buscar(t, servidor, caminhoDoMeuPerfil, nil), http.StatusUnauthorized, "unauthorized")

	corpo := []byte(`{"revision":1,"name":"Atleta Sintética","birth_date":"1998-03-14","primary_position":"Levantador","secondary_position":null,"jersey_number":null,"contact_phone":null,"push_training_reminders":false,"push_league_and_billing":false}`)
	exigirErroDoCadastro(t, patchearCru(t, servidor, caminhoDoMeuPerfil, corpo, "", nil), http.StatusForbidden, "forbidden")
	exigirErroDoCadastro(t, patchearCru(t, servidor, caminhoDoMeuPerfil, corpo, "https://outro-app.invalid", nil), http.StatusForbidden, "forbidden")
	exigirErroDoCadastro(t, patchearCru(t, servidor, caminhoDoMeuPerfil, corpo, origemDaWeb, nil), http.StatusUnauthorized, "unauthorized")

	for _, metodo := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		req := httptest.NewRequest(metodo, caminhoDoMeuPerfil, nil)
		exigirStatus(t, requisicao(t, servidor, req, nil), http.StatusMethodNotAllowed)
	}
}

// TestMeuPerfilLeituraDoTitular cobre o cenário "Leitura e edição dos próprios
// dados": o titular recebe os próprios campos, a categoria de leitura, as
// preferências e a revisão, sem nenhum campo de outra conta ou interno. A URL
// com outro titular e outra categoria não muda o recorte.
func TestMeuPerfilLeituraDoTitular(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	secundaria := "Oposto"
	camisa := 7
	contato := "+5511999990011"
	telefoneDeLogin := "+5511999990001"
	email := "perfil.leitura@siena.invalid"

	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email:             email,
		Nome:              "Atleta do Perfil",
		Categoria:         "masc_comp",
		Nascimento:        "1998-03-14",
		PosicaoPrincipal:  "Levantador",
		PosicaoSecundaria: &secundaria,
		Camisa:            &camisa,
		TelefoneDeLogin:   telefoneDeLogin,
		Contato:           &contato,
	})
	outra := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email:      "perfil.leitura.outra@siena.invalid",
		Nome:       "Atleta de Outra Conta",
		Categoria:  "fem_base",
		Nascimento: "2001-11-30",
		Contato:    &[]string{"+5511999990022"}[0],
	})
	cookie := a.abrirSessao(t, conta)

	perfil, corpo := exigirMeuPerfil(t, buscar(t, a.servidor, caminhoDoMeuPerfil, cookie), http.StatusOK)

	exigirCampos(t, corpo, "athlete", "category", "preferences", "revision")
	var partes partesDoPerfil
	if err := json.Unmarshal(corpo, &partes); err != nil {
		t.Fatalf("separar os blocos de A22: %v (corpo: %s)", err, corpo)
	}
	exigirCamposDoObjeto(t, camposDoClubeJSON(t, partes.Atleta),
		"name", "birth_date", "primary_position", "secondary_position", "jersey_number", "contact_phone")
	exigirCamposDoObjeto(t, camposDoClubeJSON(t, partes.Categoria),
		"id", "name", "gender", "level")
	exigirCamposDoObjeto(t, camposDoClubeJSON(t, partes.Preferencias),
		"push_training_reminders", "push_league_and_billing")

	if perfil.Atleta.Nome != "Atleta do Perfil" {
		t.Errorf("name = %q, quer %q", perfil.Atleta.Nome, "Atleta do Perfil")
	}
	if perfil.Atleta.Nascimento != "1998-03-14" {
		t.Errorf("birth_date = %q, quer %q", perfil.Atleta.Nascimento, "1998-03-14")
	}
	if perfil.Atleta.PosicaoPrincipal != "Levantador" ||
		perfil.Atleta.PosicaoSecundaria == nil || *perfil.Atleta.PosicaoSecundaria != secundaria {
		t.Errorf("posições = %q/%v, quer Levantador/%q", perfil.Atleta.PosicaoPrincipal, perfil.Atleta.PosicaoSecundaria, secundaria)
	}
	if perfil.Atleta.NumeroDaCamisa == nil || *perfil.Atleta.NumeroDaCamisa != camisa {
		t.Errorf("jersey_number = %v, quer %d", perfil.Atleta.NumeroDaCamisa, camisa)
	}
	if perfil.Atleta.Contato == nil || *perfil.Atleta.Contato != contato {
		t.Errorf("contact_phone = %v, quer %q", perfil.Atleta.Contato, contato)
	}
	if perfil.Categoria.ID != "masc_comp" || perfil.Categoria.Nome != "Masculino Competição" ||
		perfil.Categoria.Genero != "male" || perfil.Categoria.Nivel != "competition" {
		t.Errorf("category = %+v, quer masc_comp/Masculino Competição/male/competition", perfil.Categoria)
	}
	if perfil.Preferencias.LembretesDeTreino || perfil.Preferencias.LigaECobranca {
		t.Errorf("preferências iniciais = %+v, quer as duas desligadas", perfil.Preferencias)
	}
	if perfil.Revisao != 1 {
		t.Errorf("revision = %d, quer 1 na primeira leitura", perfil.Revisao)
	}

	exigirSemVazamento(t, corpo,
		email, telefoneDeLogin, "password", "senha_hash", "session_version",
		"role", "status", "user_id", "profile_revision", "revision_analysis",
		"Atleta de Outra Conta", "2001-11-30", "+5511999990022", outra.ID, "fem_base")

	// A URL pedindo outro titular ou outra categoria continua devolvendo a
	// ficha da sessão, sem misturar os dados da outra conta.
	caminhoComPedido := caminhoDoMeuPerfil + "?user_id=" + outra.ID + "&category_id=fem_base&revision=99"
	comPedido, corpoComPedido := exigirMeuPerfil(t, buscar(t, a.servidor, caminhoComPedido, cookie), http.StatusOK)
	if !reflect.DeepEqual(comPedido, perfil) {
		t.Errorf("a URL com outro titular mudou a leitura: %+v (corpo: %s)", comPedido, corpoComPedido)
	}
	exigirSemVazamento(t, corpoComPedido,
		"Atleta de Outra Conta", "2001-11-30", "+5511999990022", outra.ID, "fem_base")
}

// TestMeuPerfilLeituraComCamposOpcionaisNulos confere que a ficha sem posição
// secundária, camisa e contato chega com null explícito, sem inventar valores.
func TestMeuPerfilLeituraComCamposOpcionaisNulos(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email:            "perfil.opcionais@siena.invalid",
		Nome:             "Atleta Sem Opcionais",
		Categoria:        "fem_base",
		Nascimento:       "2000-02-29",
		PosicaoPrincipal: "Central",
	})
	cookie := a.abrirSessao(t, conta)

	perfil, corpo := exigirMeuPerfil(t, buscar(t, a.servidor, caminhoDoMeuPerfil, cookie), http.StatusOK)
	if perfil.Atleta.PosicaoSecundaria != nil || perfil.Atleta.NumeroDaCamisa != nil || perfil.Atleta.Contato != nil {
		t.Errorf("opcionais = %v/%v/%v, quer null/null/null",
			perfil.Atleta.PosicaoSecundaria, perfil.Atleta.NumeroDaCamisa, perfil.Atleta.Contato)
	}
	if perfil.Atleta.Nascimento != "2000-02-29" {
		t.Errorf("birth_date = %q, quer %q", perfil.Atleta.Nascimento, "2000-02-29")
	}
	for _, campo := range []string{
		`"secondary_position":null`,
		`"jersey_number":null`,
		`"contact_phone":null`,
		`"push_training_reminders":false`,
		`"push_league_and_billing":false`,
	} {
		if !bytes.Contains(corpo, []byte(campo)) {
			t.Errorf("a leitura não trouxe %s: %s", campo, corpo)
		}
	}
}

// TestMeuPerfilSessaoAusenteOuSemPapel cobre a autorização das duas operações:
// 401 sem sessão, cookie forjado ou versão obsoleta; 403 para pendente,
// recusado, coach e admin.
func TestMeuPerfilSessaoAusenteOuSemPapel(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	pendente := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.sessao.pendente@siena.invalid", Nome: "Pendente do Perfil",
		Categoria: "masc_comp", Status: "pending_approval",
	})
	recusado := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.sessao.recusado@siena.invalid", Nome: "Recusado do Perfil",
		Categoria: "masc_comp", Status: "rejected",
	})
	revogado := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.sessao.revogado@siena.invalid", Nome: "Revogado do Perfil",
		Categoria: "masc_comp",
	})
	coach := criarContaDeLogin(t, a.pool, "perfil.sessao.coach@siena.invalid", "", "coach", "active", hash)
	admin := criarContaDeLogin(t, a.pool, "perfil.sessao.admin@siena.invalid", "", "admin", "active", hash)

	cookieRevogado := a.abrirSessao(t, revogado)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, revogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética: %v", err)
	}

	corpoValido := []byte(`{"revision":1,"name":"Atleta Autorizada","birth_date":"1998-03-14","primary_position":"Levantador","secondary_position":null,"jersey_number":null,"contact_phone":null,"push_training_reminders":false,"push_league_and_billing":false}`)
	exigir := func(t *testing.T, cookie *http.Cookie, status int, codigo string) {
		t.Helper()
		exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDoMeuPerfil, cookie), status, codigo)
		exigirErroDoCadastro(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil, corpoValido, origemDaWeb, cookie), status, codigo)
	}

	t.Run("sem sessão", func(t *testing.T) {
		exigir(t, nil, http.StatusUnauthorized, "unauthorized")
	})
	t.Run("cookie forjado", func(t *testing.T) {
		exigir(t, &http.Cookie{Name: nomeDoCookie, Value: "token-forjado"}, http.StatusUnauthorized, "unauthorized")
	})
	t.Run("sessão revogada", func(t *testing.T) {
		exigir(t, cookieRevogado, http.StatusUnauthorized, "unauthorized")
	})

	casos := []struct {
		nome   string
		cookie *http.Cookie
	}{
		{"atleta pendente", a.abrirSessao(t, pendente)},
		{"atleta recusado", a.abrirSessao(t, recusado)},
		{"coach ativo", a.abrirSessao(t, coach)},
		{"admin ativo", a.abrirSessao(t, admin)},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigir(t, caso.cookie, http.StatusForbidden, "forbidden")
		})
	}

	// Controle: o atleta ativo lê e edita a própria ficha.
	ativo := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.sessao.ativo@siena.invalid", Nome: "Atleta Autorizada",
		Categoria: "masc_comp",
	})
	cookieAtivo := a.abrirSessao(t, ativo)
	exigirStatus(t, buscar(t, a.servidor, caminhoDoMeuPerfil, cookieAtivo), http.StatusOK)
	exigirStatus(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil, corpoValido, origemDaWeb, cookieAtivo), http.StatusOK)
}

// TestMeuPerfilEdicaoValidaPersisteERefleteNaHome cobre o cenário "Edição
// válida": a transação grava nome, nascimento, posições, camisa, telefone e
// preferências, incrementa a revisão e a leitura seguinte e a Home refletem os
// campos. Limpar posição secundária, camisa e contato também persiste e o botão
// de WhatsApp do Clube desaparece na leitura seguinte.
func TestMeuPerfilEdicaoValidaPersisteERefleteNaHome(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	secundaria := "Oposto"
	camisa := 7
	contato := "+5511999990011"
	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email:             "perfil.edicao@siena.invalid",
		Nome:              "Atleta do Perfil",
		Categoria:         "masc_comp",
		Nascimento:        "1998-03-14",
		PosicaoPrincipal:  "Levantador",
		PosicaoSecundaria: &secundaria,
		Camisa:            &camisa,
		TelefoneDeLogin:   "+5511999990001",
		Contato:           &contato,
	})
	cookie := a.abrirSessao(t, conta)
	atual := perfilDoTitular(t, a, cookie)

	pedido := pedidoAPartirDe(atual, atual.Revisao)
	pedido.Nome = "  Atleta Editada  "
	pedido.Nascimento = "1999-05-14"
	pedido.PosicaoPrincipal = "Central"
	pedido.PosicaoSecundaria = &[]string{"Líbero"}[0]
	pedido.NumeroDaCamisa = &[]int{12}[0]
	pedido.Contato = &[]string{"(51) 98888-7777"}[0]
	pedido.LembretesDeTreino = true
	pedido.LigaECobranca = false

	editado, corpo := exigirMeuPerfil(t, patchearJSON(t, a.servidor, caminhoDoMeuPerfil, pedido, origemDaWeb, cookie), http.StatusOK)

	if editado.Atleta.Nome != "Atleta Editada" {
		t.Errorf("name = %q, quer %q (nome aparado como em A04)", editado.Atleta.Nome, "Atleta Editada")
	}
	if editado.Atleta.Nascimento != "1999-05-14" {
		t.Errorf("birth_date = %q, quer %q", editado.Atleta.Nascimento, "1999-05-14")
	}
	if editado.Atleta.PosicaoPrincipal != "Central" ||
		editado.Atleta.PosicaoSecundaria == nil || *editado.Atleta.PosicaoSecundaria != "Líbero" {
		t.Errorf("posições = %q/%v, quer Central/Líbero", editado.Atleta.PosicaoPrincipal, editado.Atleta.PosicaoSecundaria)
	}
	if editado.Atleta.NumeroDaCamisa == nil || *editado.Atleta.NumeroDaCamisa != 12 {
		t.Errorf("jersey_number = %v, quer 12", editado.Atleta.NumeroDaCamisa)
	}
	if editado.Atleta.Contato == nil || *editado.Atleta.Contato != "+5551988887777" {
		t.Errorf("contact_phone = %v, quer %q normalizado", editado.Atleta.Contato, "+5551988887777")
	}
	if !editado.Preferencias.LembretesDeTreino || editado.Preferencias.LigaECobranca {
		t.Errorf("preferências = %+v, quer lembretes ligados e liga/cobrança desligados", editado.Preferencias)
	}
	if editado.Revisao != atual.Revisao+1 {
		t.Errorf("revision da resposta = %d, quer %d", editado.Revisao, atual.Revisao+1)
	}

	// Persistência real da transação.
	ficha := lerFichaPersistida(t, a.pool, conta.ID)
	if ficha.Nome != "Atleta Editada" || ficha.Nascimento != "1999-05-14" ||
		ficha.PosicaoPrincipal != "Central" || !ficha.PosicaoSecundaria.Valid ||
		ficha.PosicaoSecundaria.String != "Líbero" || !ficha.Camisa.Valid ||
		ficha.Camisa.Int64 != 12 || !ficha.Contato.Valid ||
		ficha.Contato.String != "+5551988887777" || ficha.Revisao != 2 ||
		!ficha.Lembretes || ficha.LigaECobranca {
		t.Errorf("ficha persistida = %+v, quer os campos editados, revisão 2 e preferências true/false (corpo: %s)", ficha, corpo)
	}
	contaAntes := lerContaPersistida(t, a.pool, conta.ID)

	// A leitura seguinte devolve exatamente o mesmo perfil.
	releitura, corpoReleitura := exigirMeuPerfil(t, buscar(t, a.servidor, caminhoDoMeuPerfil, cookie), http.StatusOK)
	if !reflect.DeepEqual(releitura, editado) {
		t.Errorf("releitura = %+v, quer o corpo do PATCH %+v (corpo: %s)", releitura, editado, corpoReleitura)
	}

	// A Home lê a mesma ficha na próxima carga.
	home, corpoHome := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, cookie), http.StatusOK)
	if home.Atleta.Nome != "Atleta Editada" || home.Atleta.PosicaoPrincipal != "Central" ||
		home.Atleta.PosicaoSecundaria == nil || *home.Atleta.PosicaoSecundaria != "Líbero" ||
		home.Atleta.NumeroDaCamisa == nil || *home.Atleta.NumeroDaCamisa != 12 {
		t.Errorf("Home após a edição = %+v, quer os campos persistidos (corpo: %s)", home.Atleta, corpoHome)
	}

	// A ficha do Clube reflete os mesmos campos e anuncia o contato novo.
	respFichaDoClube := buscar(t, a.servidor, caminhoDoMembro("atleta", conta.ID), cookie)
	exigirStatus(t, respFichaDoClube, http.StatusOK)
	fichaDoClube := decodificarCorpo[fichaDoAtleta](t,
		decodificarCorpo[fichaCrua](t, corpoDaResposta(t, respFichaDoClube)).Membro)
	if fichaDoClube.Nome != "Atleta Editada" || fichaDoClube.PosicaoPrincipal != "Central" ||
		fichaDoClube.PosicaoSecundaria == nil || *fichaDoClube.PosicaoSecundaria != "Líbero" ||
		fichaDoClube.NumeroDaCamisa == nil || *fichaDoClube.NumeroDaCamisa != 12 ||
		!fichaDoClube.TemWhatsapp {
		t.Errorf("ficha do Clube após a edição = %+v, quer os campos persistidos e contato visível", fichaDoClube)
	}

	// O contato novo alimenta o destino de WhatsApp do Clube.
	respWhatsapp := buscar(t, a.servidor, caminhoDoWhatsapp(conta.ID), cookie)
	exigirStatus(t, respWhatsapp, http.StatusFound)
	if local := respWhatsapp.Header.Get("Location"); local != "https://wa.me/5551988887777" {
		t.Errorf("Location do WhatsApp = %q, quer https://wa.me/5551988887777", local)
	}

	// Limpar posição secundária, camisa e contato é uma edição válida e o
	// botão do Clube desaparece na leitura seguinte.
	pedidoLimpar := pedidoAPartirDe(editado, editado.Revisao)
	pedidoLimpar.PosicaoSecundaria = nil
	pedidoLimpar.NumeroDaCamisa = nil
	pedidoLimpar.Contato = nil
	limpo, corpoLimpo := exigirMeuPerfil(t, patchearJSON(t, a.servidor, caminhoDoMeuPerfil, pedidoLimpar, origemDaWeb, cookie), http.StatusOK)

	if limpo.Revisao != 3 {
		t.Errorf("revision depois de limpar = %d, quer 3 (corpo: %s)", limpo.Revisao, corpoLimpo)
	}
	if limpo.Atleta.PosicaoSecundaria != nil || limpo.Atleta.NumeroDaCamisa != nil || limpo.Atleta.Contato != nil {
		t.Errorf("opcionais depois de limpar = %v/%v/%v, quer null/null/null",
			limpo.Atleta.PosicaoSecundaria, limpo.Atleta.NumeroDaCamisa, limpo.Atleta.Contato)
	}
	ficha = lerFichaPersistida(t, a.pool, conta.ID)
	if ficha.PosicaoSecundaria.Valid || ficha.Camisa.Valid || ficha.Contato.Valid || ficha.Revisao != 3 {
		t.Errorf("ficha depois de limpar = %+v, quer opcionais nulos e revisão 3", ficha)
	}

	respFichaDoClube = buscar(t, a.servidor, caminhoDoMembro("atleta", conta.ID), cookie)
	exigirStatus(t, respFichaDoClube, http.StatusOK)
	fichaDoClube = decodificarCorpo[fichaDoAtleta](t,
		decodificarCorpo[fichaCrua](t, corpoDaResposta(t, respFichaDoClube)).Membro)
	if fichaDoClube.TemWhatsapp || fichaDoClube.NumeroDaCamisa != nil {
		t.Errorf("ficha do Clube depois de limpar = %+v, quer sem camisa e sem contato", fichaDoClube)
	}

	respWhatsapp = buscar(t, a.servidor, caminhoDoWhatsapp(conta.ID), cookie)
	exigirStatus(t, respWhatsapp, http.StatusNotFound)
	if local := respWhatsapp.Header.Get("Location"); local != "" {
		t.Errorf("WhatsApp sem contato devolveu Location %q", local)
	}

	// A limpeza não mexe na conta: login, hash e versão continuam iguais.
	contaDepois := lerContaPersistida(t, a.pool, conta.ID)
	if contaDepois != contaAntes {
		t.Errorf("conta depois das edições = %+v, quer %+v sem alteração", contaDepois, contaAntes)
	}
}

// TestMeuPerfilLoginPreservadoAoEditarContato cobre a separação entre users.phone
// (identificador de login) e athlete_profiles.contact_phone (WhatsApp): editar ou
// limpar o contato não troca credenciais, a senha continua entrando pelo telefone
// antigo e o contato novo não vira identificador de login.
func TestMeuPerfilLoginPreservadoAoEditarContato(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	contato := "+5511999990011"
	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email:           "perfil.login@siena.invalid",
		Nome:            "Atleta do Login",
		Categoria:       "masc_comp",
		TelefoneDeLogin: telefoneE164,
		Contato:         &contato,
	})
	cookieAntigo := a.abrirSessao(t, conta)
	atual := perfilDoTitular(t, a, cookieAntigo)
	contaAntes := lerContaPersistida(t, a.pool, conta.ID)

	pedido := pedidoAPartirDe(atual, atual.Revisao)
	pedido.Contato = &[]string{"(51) 98888-7777"}[0]
	editado, corpo := exigirMeuPerfil(t, patchearJSON(t, a.servidor, caminhoDoMeuPerfil, pedido, origemDaWeb, cookieAntigo), http.StatusOK)
	if editado.Atleta.Contato == nil || *editado.Atleta.Contato != "+5551988887777" {
		t.Fatalf("contact_phone = %v, quer %q (corpo: %s)", editado.Atleta.Contato, "+5551988887777", corpo)
	}

	depois := lerContaPersistida(t, a.pool, conta.ID)
	if !depois.Telefone.Valid || depois.Telefone.String != telefoneE164 {
		t.Errorf("users.phone = %v, quer %q preservado", depois.Telefone, telefoneE164)
	}
	if depois.Hash != contaAntes.Hash || depois.Versao != contaAntes.Versao {
		t.Errorf("credenciais mudaram com a edição de contato: antes %+v, depois %+v", contaAntes, depois)
	}

	// O telefone antigo continua sendo o identificador de login.
	corpoLogin, err := json.Marshal(pedidoDeLogin{Identificador: "(51) 99812-4407", Senha: senhaDeTeste})
	if err != nil {
		t.Fatalf("montar o login pelo telefone antigo: %v", err)
	}
	respLogin := enviarJSON(t, a.servidor, caminhoDoLogin, corpoLogin, origemDaWeb)
	exigirStatus(t, respLogin, http.StatusOK)
	exigirSemCache(t, respLogin)
	cookieNovo := cookieDaResposta(t, respLogin, nomeDoCookie)
	if cookieNovo == nil {
		t.Fatal("o login pelo telefone antigo não emitiu o cookie da sessão")
	}
	corpoLoginLido := corpoDaResposta(t, respLogin)
	if estado := decodificarCorpo[estadoDaSessao](t, corpoLoginLido); estado.UsuarioID != conta.ID {
		t.Errorf("login pelo telefone antigo abriu a conta %q, quer %q", estado.UsuarioID, conta.ID)
	}

	// A sessão nova lê a ficha editada, inclusive o contato persistido.
	perfilNaNovaSessao := perfilDoTitular(t, a, cookieNovo)
	if perfilNaNovaSessao.Atleta.Contato == nil || *perfilNaNovaSessao.Atleta.Contato != "+5551988887777" ||
		perfilNaNovaSessao.Revisao != editado.Revisao {
		t.Errorf("perfil na sessão nova = %+v, quer contato novo e revisão %d", perfilNaNovaSessao, editado.Revisao)
	}

	// O contato de WhatsApp não é identificador de login.
	corpoComContato, err := json.Marshal(pedidoDeLogin{Identificador: "+5551988887777", Senha: senhaDeTeste})
	if err != nil {
		t.Fatalf("montar o login pelo contato novo: %v", err)
	}
	exigirErroDoCadastro(t, enviarJSON(t, a.servidor, caminhoDoLogin, corpoComContato, origemDaWeb), http.StatusUnauthorized, "invalid_credentials")

	// A sessão anterior também continua válida: a edição de perfil não revoga
	// sessões como uma troca de senha.
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookieAntigo), http.StatusOK)
}

// TestMeuPerfilPreferenciasPersistemEmOutraSessao cobre o cenário "Preferências
// iniciais e verificação em outra sessão": as duas opções nascem desligadas,
// ativar só lembretes de treino persiste e uma sessão posterior vê apenas essa
// opção ligada. A ficha de outra conta não muda.
func TestMeuPerfilPreferenciasPersistemEmOutraSessao(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.preferencias@siena.invalid", Nome: "Atleta das Preferências",
		Categoria: "masc_comp",
	})
	outra := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.preferencias.outra@siena.invalid", Nome: "Atleta Sem Preferências",
		Categoria: "masc_comp",
	})
	cookie := a.abrirSessao(t, conta)

	inicial := perfilDoTitular(t, a, cookie)
	if inicial.Preferencias.LembretesDeTreino || inicial.Preferencias.LigaECobranca {
		t.Fatalf("preferências iniciais = %+v, quer as duas desligadas", inicial.Preferencias)
	}

	pedido := pedidoAPartirDe(inicial, inicial.Revisao)
	pedido.LembretesDeTreino = true
	pedido.LigaECobranca = false
	editado, _ := exigirMeuPerfil(t, patchearJSON(t, a.servidor, caminhoDoMeuPerfil, pedido, origemDaWeb, cookie), http.StatusOK)
	if !editado.Preferencias.LembretesDeTreino || editado.Preferencias.LigaECobranca {
		t.Fatalf("preferências depois de salvar = %+v, quer treino ligado e liga/cobrança desligado", editado.Preferencias)
	}

	ficha := lerFichaPersistida(t, a.pool, conta.ID)
	if !ficha.Lembretes || ficha.LigaECobranca {
		t.Errorf("preferências persistidas = %+v, quer treino ligado e liga/cobrança desligado", ficha)
	}

	// Outra sessão da mesma conta: login real por e-mail e leitura de A22.
	corpoLogin, err := json.Marshal(pedidoDeLogin{Identificador: "perfil.preferencias@siena.invalid", Senha: senhaDeTeste})
	if err != nil {
		t.Fatalf("montar o login da conta: %v", err)
	}
	respLogin := enviarJSON(t, a.servidor, caminhoDoLogin, corpoLogin, origemDaWeb)
	exigirStatus(t, respLogin, http.StatusOK)
	cookieOutraSessao := cookieDaResposta(t, respLogin, nomeDoCookie)
	if cookieOutraSessao == nil {
		t.Fatal("o login não emitiu o cookie da sessão")
	}
	corpoDaResposta(t, respLogin)

	naOutraSessao := perfilDoTitular(t, a, cookieOutraSessao)
	if !naOutraSessao.Preferencias.LembretesDeTreino || naOutraSessao.Preferencias.LigaECobranca {
		t.Errorf("preferências na outra sessão = %+v, quer treino ligado e liga/cobrança desligado", naOutraSessao.Preferencias)
	}
	if naOutraSessao.Revisao != editado.Revisao {
		t.Errorf("revision na outra sessão = %d, quer %d", naOutraSessao.Revisao, editado.Revisao)
	}

	// A segunda opção também é persistida, sem trocar a primeira.
	pedido2 := pedidoAPartirDe(naOutraSessao, naOutraSessao.Revisao)
	pedido2.LembretesDeTreino = false
	pedido2.LigaECobranca = true
	segundo, _ := exigirMeuPerfil(t, patchearJSON(t, a.servidor, caminhoDoMeuPerfil, pedido2, origemDaWeb, cookieOutraSessao), http.StatusOK)
	if segundo.Preferencias.LembretesDeTreino || !segundo.Preferencias.LigaECobranca {
		t.Errorf("preferências depois do segundo salvamento = %+v, quer treino desligado e liga/cobrança ligado", segundo.Preferencias)
	}

	ficha = lerFichaPersistida(t, a.pool, conta.ID)
	if ficha.Lembretes || !ficha.LigaECobranca || ficha.Revisao != 3 {
		t.Errorf("ficha depois do segundo salvamento = %+v, quer false/true e revisão 3", ficha)
	}

	// A conta vizinha continua com as opções iniciais.
	outraFicha := lerFichaPersistida(t, a.pool, outra.ID)
	if outraFicha.Lembretes || outraFicha.LigaECobranca || outraFicha.Revisao != 1 {
		t.Errorf("ficha da outra conta = %+v, quer preferências desligadas e revisão 1", outraFicha)
	}

	// Preferências não alteram credenciais nem revogam a sessão que salvou.
	contaDepois := lerContaPersistida(t, a.pool, conta.ID)
	if contaDepois.Versao != 1 {
		t.Errorf("session_version = %d, quer 1 sem revogação por preferência", contaDepois.Versao)
	}
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookieOutraSessao), http.StatusOK)
}

// TestMeuPerfilCamposProtegidosSaoRejeitadosSemGravar cobre o cenário
// "Tentativa de editar outra conta ou campos protegidos": ID, papel, status,
// categoria, credenciais e qualquer campo fora da lista fechada são recusados
// antes de gravar. A URL com outro titular não desvia a edição.
func TestMeuPerfilCamposProtegidosSaoRejeitadosSemGravar(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.protegido@siena.invalid", Nome: "Atleta Protegida",
		Categoria: "masc_comp",
	})
	outra := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.protegido.outra@siena.invalid", Nome: "Atleta de Fora",
		Categoria: "fem_comp",
	})
	cookie := a.abrirSessao(t, conta)
	antes := perfilDoTitular(t, a, cookie)
	base := mapaDoPedido(t, pedidoAPartirDe(antes, antes.Revisao))

	casos := []struct {
		campo string
		valor any
	}{
		{"user_id", outra.ID},
		{"id", outra.ID},
		{"role", "admin"},
		{"status", "active"},
		{"category_id", "fem_comp"},
		{"profile_revision", 99},
		{"revision_analysis", 2},
		{"password", "Senha@123"},
		{"password_hash", "hash-forjado"},
		{"email", "outra@example.invalid"},
		{"phone", "+5511999990099"},
	}

	for _, caso := range casos {
		t.Run(caso.campo, func(t *testing.T) {
			pedido := maps.Clone(base)
			pedido[caso.campo] = caso.valor
			corpo, err := json.Marshal(pedido)
			if err != nil {
				t.Fatalf("montar o corpo com %q: %v", caso.campo, err)
			}
			exigirErroDoCadastro(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil, corpo, origemDaWeb, cookie),
				http.StatusBadRequest, "invalid_request")

			depois := perfilDoTitular(t, a, cookie)
			if !reflect.DeepEqual(depois, antes) {
				t.Errorf("o campo %q alterou o perfil: %+v, quer %+v", caso.campo, depois, antes)
			}
		})
	}

	for _, campo := range []string{"name", "birth_date", "primary_position"} {
		t.Run(campo+" ausente", func(t *testing.T) {
			pedido := maps.Clone(base)
			delete(pedido, campo)
			corpo, err := json.Marshal(pedido)
			if err != nil {
				t.Fatalf("montar o corpo sem %q: %v", campo, err)
			}
			exigirErroDoCadastro(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil, corpo, origemDaWeb, cookie),
				http.StatusUnprocessableEntity, "invalid_data")
		})
	}

	ficha := lerFichaPersistida(t, a.pool, conta.ID)
	if ficha.Nome != "Atleta Protegida" || ficha.Revisao != 1 {
		t.Errorf("ficha depois das tentativas = %+v, quer nome e revisão originais", ficha)
	}
	fichaDaOutra := lerFichaPersistida(t, a.pool, outra.ID)
	if fichaDaOutra.Nome != "Atleta de Fora" || fichaDaOutra.Revisao != 1 {
		t.Errorf("ficha da outra conta = %+v, quer intacta", fichaDaOutra)
	}

	// A titularidade vem da sessão: pedir outra conta na URL não desvia a
	// edição, que continua acontecendo na própria ficha.
	pedidoValido := pedidoAPartirDe(antes, antes.Revisao)
	pedidoValido.Nome = "Atleta Protegida Editada"
	exigirMeuPerfil(t, patchearJSON(t, a.servidor,
		caminhoDoMeuPerfil+"?user_id="+outra.ID, pedidoValido, origemDaWeb, cookie), http.StatusOK)

	ficha = lerFichaPersistida(t, a.pool, conta.ID)
	if ficha.Nome != "Atleta Protegida Editada" || ficha.Revisao != 2 {
		t.Errorf("ficha da sessão depois da edição = %+v, quer o nome editado e revisão 2", ficha)
	}
	fichaDaOutra = lerFichaPersistida(t, a.pool, outra.ID)
	if fichaDaOutra.Nome != "Atleta de Fora" || fichaDaOutra.Revisao != 1 {
		t.Errorf("a URL com outro titular alterou a ficha alheia: %+v", fichaDaOutra)
	}
}

// TestMeuPerfilDadosInvalidosNaoAlteram cobre o cenário "Validação e edição
// concorrente" na parte de validação: nome vazio, data impossível ou futura,
// posição fora da tela, camisa fora de 0–99 e telefone fora de E.164 respondem
// 422 sem gravar nem avançar a revisão. Corpo malformado responde 400.
func TestMeuPerfilDadosInvalidosNaoAlteram(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	secundaria := "Oposto"
	camisa := 7
	contato := "+5511999990011"
	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email:             "perfil.invalidos@siena.invalid",
		Nome:              "Atleta dos Inválidos",
		Categoria:         "masc_comp",
		Nascimento:        "1998-03-14",
		PosicaoPrincipal:  "Levantador",
		PosicaoSecundaria: &secundaria,
		Camisa:            &camisa,
		Contato:           &contato,
	})
	cookie := a.abrirSessao(t, conta)
	antes := perfilDoTitular(t, a, cookie)
	base := mapaDoPedido(t, pedidoAPartirDe(antes, antes.Revisao))

	casos := []struct {
		nome    string
		alterar func(map[string]any)
	}{
		{"nome vazio", func(p map[string]any) { p["name"] = "" }},
		{"nome em branco", func(p map[string]any) { p["name"] = "   " }},
		{"nascimento fora do formato", func(p map[string]any) { p["birth_date"] = "14/03/1998" }},
		{"nascimento inexistente", func(p map[string]any) { p["birth_date"] = "1998-02-30" }},
		{"nascimento futuro", func(p map[string]any) { p["birth_date"] = "2999-01-01" }},
		{"posição fora da tela", func(p map[string]any) { p["primary_position"] = "Atacante" }},
		{"posição secundária fora da tela", func(p map[string]any) { p["secondary_position"] = "Atacante" }},
		{"camisa abaixo de zero", func(p map[string]any) { p["jersey_number"] = -1 }},
		{"camisa acima de 99", func(p map[string]any) { p["jersey_number"] = 100 }},
		{"telefone curto", func(p map[string]any) { p["contact_phone"] = "1234" }},
		{"telefone com letras", func(p map[string]any) { p["contact_phone"] = "telefone" }},
		{"revisão zero", func(p map[string]any) { p["revision"] = 0 }},
		{"revisão ausente", func(p map[string]any) { delete(p, "revision") }},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			pedido := maps.Clone(base)
			caso.alterar(pedido)
			corpo, err := json.Marshal(pedido)
			if err != nil {
				t.Fatalf("montar o corpo inválido: %v", err)
			}
			exigirErroDoCadastro(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil, corpo, origemDaWeb, cookie),
				http.StatusUnprocessableEntity, "invalid_data")

			depois := perfilDoTitular(t, a, cookie)
			if !reflect.DeepEqual(depois, antes) {
				t.Errorf("o caso %q alterou o perfil: %+v, quer %+v", caso.nome, depois, antes)
			}
		})
	}

	t.Run("corpo malformado", func(t *testing.T) {
		exigirErroDoCadastro(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil,
			[]byte(`{"revision":`), origemDaWeb, cookie), http.StatusBadRequest, "invalid_request")
	})

	t.Run("tipo errado no campo", func(t *testing.T) {
		pedido := maps.Clone(base)
		pedido["revision"] = "1"
		corpo, err := json.Marshal(pedido)
		if err != nil {
			t.Fatalf("montar o corpo com tipo errado: %v", err)
		}
		exigirErroDoCadastro(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil, corpo, origemDaWeb, cookie),
			http.StatusBadRequest, "invalid_request")
	})

	ficha := lerFichaPersistida(t, a.pool, conta.ID)
	if ficha.Nome != "Atleta dos Inválidos" || ficha.Nascimento != "1998-03-14" ||
		ficha.PosicaoPrincipal != "Levantador" || ficha.Revisao != 1 ||
		!ficha.Contato.Valid || ficha.Contato.String != contato {
		t.Errorf("ficha depois dos dados inválidos = %+v, quer o último estado válido", ficha)
	}
}

// TestMeuPerfilConflitoDeRevisaoPreservaUltimoEstado cobre o cenário "Validação
// e edição concorrente" na parte de concorrência: uma revisão anterior à gravada
// responde 409 e não sobrescreve a edição mais nova, inclusive com dois
// salvamentos simultâneos da mesma revisão.
func TestMeuPerfilConflitoDeRevisaoPreservaUltimoEstado(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.conflito@siena.invalid", Nome: "Atleta do Conflito",
		Categoria: "masc_comp",
	})
	cookie := a.abrirSessao(t, conta)
	atual := perfilDoTitular(t, a, cookie)

	primeira := pedidoAPartirDe(atual, atual.Revisao)
	primeira.Nome = "Primeira Edição"
	exigirMeuPerfil(t, patchearJSON(t, a.servidor, caminhoDoMeuPerfil, primeira, origemDaWeb, cookie), http.StatusOK)

	segunda := pedidoAPartirDe(atual, atual.Revisao)
	segunda.Nome = "Edição Atrasada"
	exigirErroDoCadastro(t, patchearJSON(t, a.servidor, caminhoDoMeuPerfil, segunda, origemDaWeb, cookie),
		http.StatusConflict, "revision_conflict")

	depois := perfilDoTitular(t, a, cookie)
	if depois.Atleta.Nome != "Primeira Edição" || depois.Revisao != 2 {
		t.Errorf("perfil depois do conflito = %+v, quer Primeira Edição e revisão 2", depois)
	}
	ficha := lerFichaPersistida(t, a.pool, conta.ID)
	if ficha.Nome != "Primeira Edição" || ficha.Revisao != 2 {
		t.Errorf("ficha depois do conflito = %+v, quer Primeira Edição e revisão 2", ficha)
	}

	// Dois salvamentos simultâneos da mesma revisão: exatamente um vence.
	cookieA := cookie
	cookieB := a.abrirSessao(t, conta)
	concorrenteA := pedidoAPartirDe(depois, depois.Revisao)
	concorrenteA.Nome = "Edição Concorrente A"
	concorrenteB := pedidoAPartirDe(depois, depois.Revisao)
	concorrenteB.Nome = "Edição Concorrente B"

	corpoA, err := json.Marshal(concorrenteA)
	if err != nil {
		t.Fatalf("montar a edição concorrente A: %v", err)
	}
	corpoB, err := json.Marshal(concorrenteB)
	if err != nil {
		t.Fatalf("montar a edição concorrente B: %v", err)
	}

	status := make([]int, 2)
	var wg sync.WaitGroup
	for indice, pedido := range []struct {
		cookie *http.Cookie
		corpo  []byte
	}{{cookieA, corpoA}, {cookieB, corpoB}} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			resp := patchearCru(t, a.servidor, caminhoDoMeuPerfil, pedido.corpo, origemDaWeb, pedido.cookie)
			status[indice] = resp.StatusCode
			_ = resp.Body.Close()
		}()
	}
	wg.Wait()

	vencidas := 0
	conflitadas := 0
	for _, codigo := range status {
		switch codigo {
		case http.StatusOK:
			vencidas++
		case http.StatusConflict:
			conflitadas++
		}
	}
	if vencidas != 1 || conflitadas != 1 {
		t.Fatalf("status dos salvamentos simultâneos = %v, quer exatamente um 200 e um 409", status)
	}

	final := perfilDoTitular(t, a, cookieA)
	if final.Revisao != 3 {
		t.Errorf("revision depois dos salvamentos simultâneos = %d, quer 3", final.Revisao)
	}
	if final.Atleta.Nome != "Edição Concorrente A" && final.Atleta.Nome != "Edição Concorrente B" {
		t.Errorf("nome final = %q, quer o da edição vencedora", final.Atleta.Nome)
	}
	ficha = lerFichaPersistida(t, a.pool, conta.ID)
	if ficha.Nome != final.Atleta.Nome || ficha.Revisao != 3 {
		t.Errorf("ficha final = %+v, quer nome %q e revisão 3", ficha, final.Atleta.Nome)
	}
}

// TestMeuPerfilExigeOrigemNasMutacoes confere que ler não exige Origin, mas
// salvar sem Origin ou com origem estranha responde 403 e não grava.
func TestMeuPerfilExigeOrigemNasMutacoes(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	conta := criarAtletaDoPerfil(t, a, opcoesDoAtleta{
		Email: "perfil.origem@siena.invalid", Nome: "Atleta da Origem",
		Categoria: "masc_comp",
	})
	cookie := a.abrirSessao(t, conta)
	antes := perfilDoTitular(t, a, cookie)

	pedido := pedidoAPartirDe(antes, antes.Revisao)
	pedido.Nome = "Edição Sem Origem"
	corpo, err := json.Marshal(pedido)
	if err != nil {
		t.Fatalf("montar o pedido da origem: %v", err)
	}

	for _, origem := range []string{"", "https://outro-app.invalid", "null"} {
		exigirErroDoCadastro(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil, corpo, origem, cookie),
			http.StatusForbidden, "forbidden")
	}

	depois := perfilDoTitular(t, a, cookie)
	if !reflect.DeepEqual(depois, antes) {
		t.Errorf("origem inválida alterou o perfil: %+v, quer %+v", depois, antes)
	}

	// A leitura não exige Origin e a mutação com a origem do app continua
	// funcionando como controle.
	exigirMeuPerfil(t, buscar(t, a.servidor, caminhoDoMeuPerfil, cookie), http.StatusOK)
	exigirMeuPerfil(t, patchearCru(t, a.servidor, caminhoDoMeuPerfil, corpo, origemDaWeb, cookie), http.StatusOK)
}

// TestMeuPerfilPerfilAusenteFalhaFechado confere que uma conta de atleta ativa
// sem ficha não recebe 200, nome ou categoria: as duas operações respondem 500
// "internal", não criam ficha e mantêm a sessão válida para as demais rotas.
func TestMeuPerfilPerfilAusenteFalhaFechado(t *testing.T) {
	a := novoAmbienteDePerfil(t)

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}
	conta := criarContaDeLogin(t, a.pool, "perfil.sem.ficha@siena.invalid", "", "athlete", "active", hash)
	cookie := a.abrirSessao(t, conta)

	casos := []struct {
		nome string
		resp *http.Response
	}{
		{"leitura", buscar(t, a.servidor, caminhoDoMeuPerfil, cookie)},
		{"edição", patchearCru(t, a.servidor, caminhoDoMeuPerfil,
			[]byte(`{"revision":1,"name":"Atleta Sem Ficha","birth_date":"1998-03-14","primary_position":"Levantador","secondary_position":null,"jersey_number":null,"contact_phone":null,"push_training_reminders":false,"push_league_and_billing":false}`),
			origemDaWeb, cookie)},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirStatus(t, caso.resp, http.StatusInternalServerError)
			exigirSemCache(t, caso.resp)
			corpo := corpoDaResposta(t, caso.resp)
			erro := decodificarCorpo[erroDaApi](t, corpo)
			if erro.Erro.Codigo != "internal" || erro.Erro.Mensagem == "" {
				t.Errorf("erro = %+v, quer internal com mensagem (corpo: %s)", erro.Erro, corpo)
			}
			exigirSemVazamento(t, corpo, `"athlete"`, `"category"`, `"name"`, `"revision"`)
		})
	}

	var total int
	if err := a.pool.QueryRow(t.Context(), `
SELECT count(*) FROM athlete_profiles WHERE user_id = $1::uuid`, conta.ID).Scan(&total); err != nil {
		t.Fatalf("contar as fichas da conta: %v", err)
	}
	if total != 0 {
		t.Errorf("a API criou %d ficha(s) para a conta sem perfil, quer 0", total)
	}

	// A conta continua ativa; só A22 não tem ficha para apresentar.
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusOK)
}
