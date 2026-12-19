package httpapi_test

// Testes do requisito "Home da categoria aprovada" (spec inicio-atleta) e da
// decisão D2 do design: GET /api/atleta/inicio devolve a identidade de
// apresentação da sessão e a categoria aprovada na ficha, sempre derivada no
// servidor.
//
// O contrato mínimo usado aqui e esperado de 2.2 é:
//
//   - GET /api/atleta/inicio é montado no roteador com sessão e protegido por
//     httpapi.ExigirAtletaAtivo. Sem sessão válida responde 401 "unauthorized";
//     atleta pendente ou recusado, coach e admin recebem 403 "forbidden"; todas
//     as respostas usam Cache-Control: no-store.
//   - o atleta ativo recebe 200 com
//     {"athlete":{"name","primary_position","secondary_position",
//     "jersey_number"},"category":{"id","name","gender","level"}}.
//     secondary_position e jersey_number são null quando a ficha não os tem.
//   - o recorte vem de athlete_profiles.category_id e de categories; categoria
//     enviada pelo cliente na URL ou no corpo é ignorada e a resposta não
//     mistura dados de outra conta ou categoria. Uma reclassificação da ficha
//     aparece na leitura seguinte da mesma sessão.
//   - perfil ausente para uma conta atleta ativa falha fechado com 500
//     "internal": o handler não devolve 200, nem nome, nem categoria.
//   - a resposta não expõe nascimento, contato, credenciais nem a revisão
//     interna.
//
// Cobranças acionáveis na Home (change financeiro-pix, tarefa 2.15;
// contrato mínimo esperado de 2.16):
//
//   - o 200 ganha o campo "charges" ao lado de athlete/category, sempre
//     presente nos dois estados acionáveis, com a forma exata
//     {"charges":{"open":{"count":N,"total_cents":S},
//                  "overdue":{"count":N,"total_cents":S}}}.
//     count e total_cents são inteiros JSON (o total é a soma de
//     amount_cents, nunca um decimal em reais); estado sem cobrança
//     acionável vem {0,0}, nunca omitido nem null.
//   - o recorte é o titular autenticado na categoria aprovada atual da
//     ficha: entram só as charges com athlete_id = titular e
//     category_id = categoria da ficha, nos status open e overdue.
//     paid, cancelled e receipt_under_review ficam fora, assim como a
//     cobrança de outro atleta e a de outra categoria (inclusive a do
//     próprio titular criada antes de uma reclassificação). Categoria
//     enviada pelo cliente continua ignorada.
//   - os acessos atuais não mudam: sem sessão 401 e papel/status diverso
//     de atleta ativo 403, sempre no envelope de erro e sem "charges";
//     conta ativa sem ficha continua 500 sem um 200 parcial.
//
// As cobranças de fixture nascem de INSERT direto em charges, com valores
// distintos em centavos por linha: incluir qualquer linha excluída muda a
// contagem e a soma esperadas do respectivo estado.
//
// A conta, a sessão e o catálogo são os reais do app sobre o PostgreSQL
// descartável do teste. Todos os dados são sintéticos.
//
// TestInicioRotaDeLeituraNoRoteadorReal e TestInicioSemSessaoNoRoteadorReal não
// dependem do PostgreSQL: eles comprovam a rota ainda ausente na base (404)
// antes de 2.2 e continuam valendo como contrato do roteador.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const caminhoDoInicio = "/api/atleta/inicio"

// identidadeDaHome é o resumo de apresentação do atleta: o que A07/A08 mostram
// antes dos cards. Posição secundária e camisa são opcionais na ficha.
type identidadeDaHome struct {
	Nome              string  `json:"name"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
	NumeroDaCamisa    *int    `json:"jersey_number"`
}

// categoriaDaHome é a categoria aprovada que recorta a Home: o nível escolhe
// A07/A08 e o naipe aparece nos rótulos.
type categoriaDaHome struct {
	ID     string `json:"id"`
	Nome   string `json:"name"`
	Genero string `json:"gender"`
	Nivel  string `json:"level"`
}

// resumoDaHome é o corpo de GET /api/atleta/inicio.
type resumoDaHome struct {
	Atleta                      identidadeDaHome `json:"athlete"`
	Categoria                   categoriaDaHome  `json:"category"`
	Cobrancas                   cobrancasDaHome  `json:"charges"`
	FrequenciaTreinosPercentual *int             `json:"frequencia_treinos_percentual"`
}

// estadoFinanceiroDaHome é a contagem e a soma em centavos de um estado
// acionável (open ou overdue) do titular na categoria aprovada.
type estadoFinanceiroDaHome struct {
	Quantidade      int   `json:"count"`
	TotalEmCentavos int64 `json:"total_cents"`
}

// cobrancasDaHome é o bloco "charges": sempre os dois estados acionáveis,
// inclusive quando ambos estão zerados.
type cobrancasDaHome struct {
	EmAberto  estadoFinanceiroDaHome `json:"open"`
	Atrasadas estadoFinanceiroDaHome `json:"overdue"`
}

// ambienteDeInicio reúne o roteador real com sessão e o banco descartável. A
// rota de promoção é a única montada pelo harness, como nos testes de sessão.
type ambienteDeInicio struct {
	servidor http.Handler
	pool     *pgxpool.Pool
}

func novoAmbienteDeInicio(t *testing.T) *ambienteDeInicio {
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

	return &ambienteDeInicio{servidor: mux, pool: pool}
}

// abrirSessao promove a conta sintética pela mesma operação que o login e a
// conclusão do cadastro usam.
func (a *ambienteDeInicio) abrirSessao(t *testing.T, conta contaSintetica) *http.Cookie {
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

// criarAtletaDaHome grava a conta sintética e a ficha com a categoria indicada,
// como a aprovação de B02 deixa o atleta na Home. Posição secundária e camisa
// são opcionais, como na ficha real.
func criarAtletaDaHome(
	t *testing.T,
	pool *pgxpool.Pool,
	email, nome, categoriaID, status string,
	posicaoSecundaria *string,
	numeroDaCamisa *int,
) contaSintetica {
	t.Helper()

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}
	conta := criarContaDeLogin(t, pool, email, "", "athlete", status, hash)

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, secondary_position, jersey_number, category_id
)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3, $4, $5)`,
		conta.ID, nome, posicaoSecundaria, numeroDaCamisa, categoriaID); err != nil {
		t.Fatalf("criar o perfil sintético da conta %q: %v", conta.ID, err)
	}
	return conta
}

// exigirResumoDaHome confere status, cache privado e decodifica a Home,
// devolvendo também o corpo bruto para as checagens de vazamento.
func exigirResumoDaHome(t *testing.T, resp *http.Response, status int) (resumoDaHome, []byte) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[resumoDaHome](t, corpo), corpo
}

// inserirCobrancaFinanceiraDaHome grava uma cobrança direto em charges, no
// atleta, categoria, estado e valor em centavos pedidos, e devolve o id.
// O vencimento acompanha o estado da fixture (atrasadas/pagas/canceladas
// vencidas, demais futuras) para nenhum vencimento contradizer o status.
func inserirCobrancaFinanceiraDaHome(
	t *testing.T,
	pool *pgxpool.Pool,
	atletaID, categoria, estado string,
	valorCentavos int64,
) string {
	t.Helper()

	vencimento := "2030-01-10"
	if estado == "overdue" || estado == "paid" || estado == "cancelled" {
		vencimento = "2020-01-10"
	}
	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, 'Cobrança de fixture da Home', $3, $4::date, $5)
RETURNING id::text`,
		categoria, atletaID, valorCentavos, vencimento, estado).Scan(&id)
	if err != nil {
		t.Fatalf("criar a cobrança de fixture do atleta %q: %v", atletaID, err)
	}
	return id
}

// exigirCobrancasDaHome confere o bloco "charges" exato do corpo: os três
// campos do topo, os dois estados acionáveis sempre presentes e, em cada
// um, só count e total_cents inteiros com os valores esperados. Devolve o
// bloco decodificado para quem também compara pela struct do resumo.
func exigirCobrancasDaHome(
	t *testing.T,
	corpo []byte,
	quantidadeAberta int,
	totalAberto int64,
	quantidadeAtrasada int,
	totalAtrasado int64,
) cobrancasDaHome {
	t.Helper()

	exigirCampos(t, corpo, "athlete", "category", "charges", "frequencia_treinos_percentual")

	var topo map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &topo); err != nil {
		t.Fatalf("o corpo da Home não é um objeto JSON: %v (%s)", err, corpo)
	}
	brutoCharges, temCharges := topo["charges"]
	if !temCharges {
		t.Fatalf("o corpo não trouxe o bloco charges: %s", corpo)
	}
	var porEstado map[string]json.RawMessage
	if err := json.Unmarshal(brutoCharges, &porEstado); err != nil {
		t.Fatalf("charges não é um objeto JSON: %v (%s)", err, brutoCharges)
	}
	exigirCamposDoObjeto(t, porEstado, "open", "overdue")

	bloco := cobrancasDaHome{}
	for _, estado := range []string{"open", "overdue"} {
		var item map[string]json.RawMessage
		if err := json.Unmarshal(porEstado[estado], &item); err != nil {
			t.Fatalf("charges.%s não é um objeto JSON: %v (%s)", estado, err, porEstado[estado])
		}
		exigirCamposDoObjeto(t, item, "count", "total_cents")
		var resumo estadoFinanceiroDaHome
		if err := json.Unmarshal(porEstado[estado], &resumo); err != nil {
			t.Fatalf("charges.%s não decodifica como inteiros: %v (%s)", estado, err, porEstado[estado])
		}
		if estado == "open" {
			bloco.EmAberto = resumo
			if resumo.Quantidade != quantidadeAberta || resumo.TotalEmCentavos != totalAberto {
				t.Errorf("charges.open = {count:%d total_cents:%d}, quer {%d %d} (só open do titular na categoria aprovada)",
					resumo.Quantidade, resumo.TotalEmCentavos, quantidadeAberta, totalAberto)
			}
		} else {
			bloco.Atrasadas = resumo
			if resumo.Quantidade != quantidadeAtrasada || resumo.TotalEmCentavos != totalAtrasado {
				t.Errorf("charges.overdue = {count:%d total_cents:%d}, quer {%d %d} (só overdue do titular na categoria aprovada)",
					resumo.Quantidade, resumo.TotalEmCentavos, quantidadeAtrasada, totalAtrasado)
			}
		}
	}
	return bloco
}

// TestInicioRotaDeLeituraNoRoteadorReal confere que a rota existe no roteador
// com sessão e é de leitura: um POST responde 405 no mux, sem alcançar a sessão
// nem o banco. Antes de 2.2 o caminho é desconhecido e responde 404, que é a
// falha esperada da Home ainda ausente. Este caso não depende do PostgreSQL de
// teste.
func TestInicioRotaDeLeituraNoRoteadorReal(t *testing.T) {
	// A construção do roteador não consulta o banco; o 405 é decidido pelo
	// mux antes de qualquer middleware de sessão.
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	resp := enviar(t, servidor, caminhoDoInicio, nil, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusMethodNotAllowed)
}

// TestInicioSemSessaoNoRoteadorReal confere o 401 da rota real sem cookie,
// antes de qualquer leitura de perfil. Também não depende do PostgreSQL: sem
// identidade gravada na sessão, a autorização responde sem consultar a ficha.
func TestInicioSemSessaoNoRoteadorReal(t *testing.T) {
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	exigirErroDoCadastro(t, buscar(t, servidor, caminhoDoInicio, nil), http.StatusUnauthorized, "unauthorized")
}

// TestInicioMatrizDasQuatroCategorias cobre o cenário "Home nas quatro
// categorias": cada atleta ativo vê o próprio resumo, com o naipe e o nível da
// categoria aprovada na ficha.
func TestInicioMatrizDasQuatroCategorias(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	secundaria := "Oposta"
	camisa := 7
	casos := []struct {
		categoriaID   string
		categoriaNome string
		genero        string
		nivel         string
	}{
		{"masc_comp", "Masculino Competição", "male", "competition"},
		{"masc_base", "Masculino Base", "male", "base"},
		{"fem_comp", "Feminino Competição", "female", "competition"},
		{"fem_base", "Feminino Base", "female", "base"},
	}

	for _, caso := range casos {
		t.Run(caso.categoriaID, func(t *testing.T) {
			nomeDoAtleta := "Atleta da " + caso.categoriaNome
			conta := criarAtletaDaHome(t, a.pool,
				"inicio."+caso.categoriaID+"@siena.invalid", nomeDoAtleta,
				caso.categoriaID, "active", &secundaria, &camisa)
			cookie := a.abrirSessao(t, conta)

			resumo, corpo := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, cookie), http.StatusOK)

			if resumo.Atleta.Nome != nomeDoAtleta {
				t.Errorf("name = %q, quer %q (corpo: %s)", resumo.Atleta.Nome, nomeDoAtleta, corpo)
			}
			if resumo.Atleta.PosicaoPrincipal != "Levantadora" {
				t.Errorf("primary_position = %q, quer %q", resumo.Atleta.PosicaoPrincipal, "Levantadora")
			}
			if resumo.Atleta.PosicaoSecundaria == nil || *resumo.Atleta.PosicaoSecundaria != secundaria {
				t.Errorf("secondary_position = %v, quer %q", resumo.Atleta.PosicaoSecundaria, secundaria)
			}
			if resumo.Atleta.NumeroDaCamisa == nil || *resumo.Atleta.NumeroDaCamisa != camisa {
				t.Errorf("jersey_number = %v, quer %d", resumo.Atleta.NumeroDaCamisa, camisa)
			}
			if resumo.Categoria.ID != caso.categoriaID {
				t.Errorf("category.id = %q, quer %q", resumo.Categoria.ID, caso.categoriaID)
			}
			if resumo.Categoria.Nome != caso.categoriaNome {
				t.Errorf("category.name = %q, quer %q", resumo.Categoria.Nome, caso.categoriaNome)
			}
			if resumo.Categoria.Genero != caso.genero {
				t.Errorf("category.gender = %q, quer %q", resumo.Categoria.Genero, caso.genero)
			}
			if resumo.Categoria.Nivel != caso.nivel {
				t.Errorf("category.level = %q, quer %q", resumo.Categoria.Nivel, caso.nivel)
			}
		})
	}
}

// TestInicioFichaSemCamposOpcionais confere que a ausência de posição
// secundária e de camisa chega como null, sem inventar valores.
func TestInicioFichaSemCamposOpcionais(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	conta := criarAtletaDaHome(t, a.pool,
		"inicio.sem.opcionais@siena.invalid", "Atleta Sem Opcionais",
		"fem_base", "active", nil, nil)
	cookie := a.abrirSessao(t, conta)

	resumo, corpo := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, cookie), http.StatusOK)

	if resumo.Atleta.PosicaoSecundaria != nil {
		t.Errorf("secondary_position = %v, quer null", resumo.Atleta.PosicaoSecundaria)
	}
	if resumo.Atleta.NumeroDaCamisa != nil {
		t.Errorf("jersey_number = %v, quer null", resumo.Atleta.NumeroDaCamisa)
	}
	if resumo.FrequenciaTreinosPercentual != nil {
		t.Errorf("frequencia_treinos_percentual = %v, quer null sem treinos encerrados", *resumo.FrequenciaTreinosPercentual)
	}
	for _, campo := range []string{`"secondary_position":null`, `"jersey_number":null`, `"frequencia_treinos_percentual":null`} {
		if !bytes.Contains(corpo, []byte(campo)) {
			t.Errorf("o corpo não trouxe %s: %s", campo, corpo)
		}
	}
}

// TestInicioFrequenciaDeTreinos confere o percentual inteiro de presenças
// confirmadas do atleta nos treinos já encerrados da categoria aprovada e
// realizados depois da entrada da conta: apenas o próprio atleta participa
// do numerador, treinos futuros, de outras categorias e anteriores à
// entrada ficam fora, e sem confirmação o percentual é zero. Quem entrou
// depois de todos os treinos encerrados recebe null, não 0.
func TestInicioFrequenciaDeTreinos(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	conta := criarAtletaDaHome(t, a.pool,
		"inicio.frequencia@siena.invalid", "Atleta da Frequência", "fem_base", "active", nil, nil)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET created_at = now() - interval '10 days'
WHERE id = $1::uuid`, conta.ID); err != nil {
		t.Fatalf("retroagir a entrada da atleta da frequência: %v", err)
	}
	cookie := a.abrirSessao(t, conta)

	criarSessao := func(categoria, titulo string, diasAtras int) string {
		t.Helper()
		var id string
		err := a.pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location)
VALUES ($1, $2, now() - make_interval(days => $3::int),
        now() - make_interval(days => $3::int) + interval '1 hour', 'Quadra da Frequência')
RETURNING id::text`, categoria, titulo, diasAtras).Scan(&id)
		if err != nil {
			t.Fatalf("criar o treino sintético %q: %v", titulo, err)
		}
		return id
	}

	participado := criarSessao("fem_base", "Treino com presença", 3)
	pendente := criarSessao("fem_base", "Treino sem resposta", 2)
	_ = criarSessao("fem_base", "Treino sem registro", 1)
	futuro := criarSessao("fem_base", "Treino futuro", -1)
	outraCategoria := criarSessao("masc_comp", "Treino de outra categoria", 4)
	_ = pendente

	for _, item := range []struct {
		treino string
		status string
		dias    int
	}{
		{participado, "going", 3},
		{futuro, "going", -1},
		{outraCategoria, "going", 4},
	} {
		if _, err := a.pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status, updated_at)
VALUES ($1::uuid, $2::uuid, $3, now() - make_interval(days => $4::int))`,
			item.treino, conta.ID, item.status, item.dias); err != nil {
			t.Fatalf("gravar a presença sintética: %v", err)
		}
	}

	resumo, corpo := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, cookie), http.StatusOK)
	if resumo.FrequenciaTreinosPercentual == nil || *resumo.FrequenciaTreinosPercentual != 33 {
		t.Fatalf("frequencia_treinos_percentual = %v, quer 33 (1 de 3 treinos encerrados): %s",
			resumo.FrequenciaTreinosPercentual, corpo)
	}

	// Um treino encerrado sem nenhuma confirmação do atleta resulta em 0,
	// não em nil: há denominador, só não há presença confirmada.
	zerado := criarAtletaDaHome(t, a.pool,
		"inicio.frequencia.zero@siena.invalid", "Atleta Sem Presença", "masc_base", "active", nil, nil)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET created_at = now() - interval '2 days'
WHERE id = $1::uuid`, zerado.ID); err != nil {
		t.Fatalf("retroagir a entrada da atleta sem presença: %v", err)
	}
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location)
VALUES ('masc_base', 'Treino sem confirmação', now() - interval '1 day', now() - interval '23 hours', 'Quadra da Frequência')`); err != nil {
		t.Fatalf("criar o treino sem confirmação: %v", err)
	}
	resumoZero, corpoZero := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, a.abrirSessao(t, zerado)), http.StatusOK)
	if resumoZero.FrequenciaTreinosPercentual == nil || *resumoZero.FrequenciaTreinosPercentual != 0 {
		t.Fatalf("frequencia_treinos_percentual sem presença = %v, quer 0: %s",
			resumoZero.FrequenciaTreinosPercentual, corpoZero)
	}

	// Uma novata que entrou depois de todos os treinos encerrados não herda
	// os treinos antigos da categoria (mesmo com resposta pendente neles):
	// sem treino elegível o percentual é null, não 0.
	novata := criarAtletaDaHome(t, a.pool,
		"inicio.frequencia.novata@siena.invalid", "Atleta Novata", "fem_base", "active", nil, nil)
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, $2::uuid, 'pending')`, participado, novata.ID); err != nil {
		t.Fatalf("gravar a pendência da novata no treino antigo: %v", err)
	}
	resumoNovata, corpoNovata := exigirResumoDaHome(t,
		buscar(t, a.servidor, caminhoDoInicio, a.abrirSessao(t, novata)), http.StatusOK)
	if resumoNovata.FrequenciaTreinosPercentual != nil {
		t.Fatalf("frequencia_treinos_percentual da novata = %d, quer null sem treino após a entrada: %s",
			*resumoNovata.FrequenciaTreinosPercentual, corpoNovata)
	}
	if !bytes.Contains(corpoNovata, []byte(`"frequencia_treinos_percentual":null`)) {
		t.Errorf("a Home da novata não trouxe frequencia_treinos_percentual null: %s", corpoNovata)
	}
}

// TestInicioSessaoAusenteOuInativa cobre o 401 sem sessão válida e o 403 para
// sessão válida sem a condição de atleta ativo: pendente, recusado, coach,
// admin e versão de sessão obsoleta.
func TestInicioSessaoAusenteOuInativa(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	pendente := criarAtletaDaHome(t, a.pool,
		"inicio.pendente@siena.invalid", "Atleta Pendente", "masc_comp", "pending_approval", nil, nil)
	recusado := criarAtletaDaHome(t, a.pool,
		"inicio.recusado@siena.invalid", "Atleta Recusado", "fem_comp", "rejected", nil, nil)
	coach := criarContaDeLogin(t, a.pool, "inicio.coach@siena.invalid", "", "coach", "active", hash)
	admin := criarContaDeLogin(t, a.pool, "inicio.admin@siena.invalid", "", "admin", "active", hash)
	revogado := criarAtletaDaHome(t, a.pool,
		"inicio.revogado@siena.invalid", "Atleta Revogado", "masc_base", "active", nil, nil)

	cookieRevogado := a.abrirSessao(t, revogado)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, revogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética: %v", err)
	}

	casos := []struct {
		nome   string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
		{"cookie forjado", &http.Cookie{Name: nomeDoCookie, Value: "token-forjado"}, http.StatusUnauthorized, "unauthorized"},
		{"atleta pendente", a.abrirSessao(t, pendente), http.StatusForbidden, "forbidden"},
		{"atleta recusado", a.abrirSessao(t, recusado), http.StatusForbidden, "forbidden"},
		{"coach ativo", a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"admin ativo", a.abrirSessao(t, admin), http.StatusForbidden, "forbidden"},
		{"sessão revogada", cookieRevogado, http.StatusUnauthorized, "unauthorized"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDoInicio, caso.cookie), caso.status, caso.codigo)
		})
	}
}

// TestInicioIgnoraCategoriaDoCliente cobre o cenário "Tentativa de trocar a
// categoria no cliente": a URL e um corpo de GET com outra categoria não
// alteram o recorte do servidor nem trazem dados de outra conta.
func TestInicioIgnoraCategoriaDoCliente(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	nomeDaBase := "Atleta da Base Feminina"
	conta := criarAtletaDaHome(t, a.pool,
		"inicio.cliente.base@siena.invalid", nomeDaBase, "fem_base", "active", nil, nil)
	outra := criarAtletaDaHome(t, a.pool,
		"inicio.cliente.outra@siena.invalid", "Atleta de Outra Categoria", "fem_comp", "active", nil, nil)
	cookie := a.abrirSessao(t, conta)

	caminhos := []string{
		caminhoDoInicio + "?category_id=fem_comp",
		caminhoDoInicio + "?category=fem_comp&category_id=fem_comp&level=competition",
	}
	for _, caminho := range caminhos {
		t.Run("URL "+caminho, func(t *testing.T) {
			resumo, corpo := exigirResumoDaHome(t, buscar(t, a.servidor, caminho, cookie), http.StatusOK)
			exigirRecorteDaBase(t, resumo, corpo, nomeDaBase, outra.ID)
		})
	}

	t.Run("corpo do GET", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, caminhoDoInicio, strings.NewReader(
			`{"category_id":"fem_comp","category":"fem_comp","level":"competition"}`))
		req.Header.Set("Content-Type", "application/json")
		resp := requisicao(t, a.servidor, req, cookie)

		resumo, corpo := exigirResumoDaHome(t, resp, http.StatusOK)
		exigirRecorteDaBase(t, resumo, corpo, nomeDaBase, outra.ID)
	})
}

// exigirRecorteDaBase confere que a resposta permanece em fem_base e que nada
// da outra conta ou da categoria pedida pelo cliente aparece.
func exigirRecorteDaBase(t *testing.T, resumo resumoDaHome, corpo []byte, nomeEsperado, outroUsuarioID string) {
	t.Helper()

	if resumo.Atleta.Nome != nomeEsperado {
		t.Errorf("name = %q, quer %q (corpo: %s)", resumo.Atleta.Nome, nomeEsperado, corpo)
	}
	if resumo.Categoria.ID != "fem_base" || resumo.Categoria.Nome != "Feminino Base" {
		t.Errorf("categoria = %q/%q, quer fem_base/Feminino Base", resumo.Categoria.ID, resumo.Categoria.Nome)
	}
	proibidos := []string{"fem_comp", "Feminino Competição", "Atleta de Outra Categoria", outroUsuarioID}
	for _, proibido := range proibidos {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("o corpo expôs %q: %s", proibido, corpo)
		}
	}
}

// TestInicioRecorteAcompanhaCategoriaDaFicha confere que o servidor lê a
// categoria da ficha a cada requisição: uma reclassificação aparece na mesma
// sessão, sem depender de valor guardado no cookie.
func TestInicioRecorteAcompanhaCategoriaDaFicha(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	conta := criarAtletaDaHome(t, a.pool,
		"inicio.reclassificada@siena.invalid", "Atleta Reclassificada", "masc_comp", "active", nil, nil)
	cookie := a.abrirSessao(t, conta)

	resumo, _ := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, cookie), http.StatusOK)
	if resumo.Categoria.ID != "masc_comp" || resumo.Categoria.Nivel != "competition" {
		t.Fatalf("categoria inicial = %+v, quer masc_comp/competition", resumo.Categoria)
	}

	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET category_id = 'fem_base', updated_at = now()
WHERE user_id = $1::uuid`, conta.ID); err != nil {
		t.Fatalf("reclassificar a ficha sintética: %v", err)
	}

	resumo, corpo := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, cookie), http.StatusOK)
	if resumo.Categoria.ID != "fem_base" || resumo.Categoria.Nome != "Feminino Base" ||
		resumo.Categoria.Genero != "female" || resumo.Categoria.Nivel != "base" {
		t.Errorf("categoria depois da reclassificação = %+v, quer fem_base/Feminino Base/female/base (corpo: %s)", resumo.Categoria, corpo)
	}
}

// TestInicioPerfilAusente cobre a conta atleta ativa sem ficha: a Home falha
// fechada, sem 200 e sem qualquer dado de apresentação, e a sessão continua
// válida para as demais operações.
func TestInicioPerfilAusente(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}
	conta := criarContaDeLogin(t, a.pool, "inicio.sem.perfil@siena.invalid", "", "athlete", "active", hash)
	cookie := a.abrirSessao(t, conta)

	resp := buscar(t, a.servidor, caminhoDoInicio, cookie)
	exigirStatus(t, resp, http.StatusInternalServerError)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpo)
	if erro.Erro.Codigo != "internal" {
		t.Errorf("código do erro = %q, quer %q (corpo: %s)", erro.Erro.Codigo, "internal", corpo)
	}
	for _, proibido := range []string{`"athlete"`, `"category"`, `"name"`} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a falha expôs o campo %s: %s", proibido, corpo)
		}
	}

	// A conta continua ativa; só a Home não tem ficha para apresentar.
	exigirStatus(t, buscar(t, a.servidor, caminhoDaSessao, cookie), http.StatusOK)
}

// TestInicioRespostasPrivadas confere o Cache-Control: no-store em todas as
// respostas da Home e que o corpo de sucesso não expõe campos internos da ficha
// ou da conta.
func TestInicioRespostasPrivadas(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	// 401 sem sessão e 403 de atleta pendente.
	exigirSemCache(t, buscar(t, a.servidor, caminhoDoInicio, nil))
	pendente := criarAtletaDaHome(t, a.pool,
		"inicio.privada.pendente@siena.invalid", "Atleta Privada Pendente", "fem_base", "pending_approval", nil, nil)
	respPendente := buscar(t, a.servidor, caminhoDoInicio, a.abrirSessao(t, pendente))
	exigirStatus(t, respPendente, http.StatusForbidden)
	exigirSemCache(t, respPendente)

	// 200 com o resumo da própria atleta; a resposta não traz nascimento,
	// contato, credenciais nem a revisão interna.
	conta := criarAtletaDaHome(t, a.pool,
		"inicio.privada.ativa@siena.invalid", "Atleta Privada Ativa", "masc_base", "active", nil, nil)
	resp := buscar(t, a.servidor, caminhoDoInicio, a.abrirSessao(t, conta))
	_, corpo := exigirResumoDaHome(t, resp, http.StatusOK)
	for _, proibido := range []string{"birth_date", "contact_phone", "phone", "email", "password", "revision"} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("o resumo da Home expôs %q: %s", proibido, corpo)
		}
	}

	// 500 da conta sem ficha também é privada.
	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}
	semPerfil := criarContaDeLogin(t, a.pool, "inicio.privada.sem.perfil@siena.invalid", "", "athlete", "active", hash)
	respSemPerfil := buscar(t, a.servidor, caminhoDoInicio, a.abrirSessao(t, semPerfil))
	exigirStatus(t, respSemPerfil, http.StatusInternalServerError)
	exigirSemCache(t, respSemPerfil)
}

// TestInicioCobrancasPorEstadoNoRecorteDoTitular cobre o cenário
// "Pendências no recorte da sessão": a titular vê, por estado acionável, a
// contagem e a soma inteira em centavos só das suas cobranças open/overdue
// na categoria aprovada. As linhas excluídas têm valores próprios para que
// qualquer inclusão indevida (outro atleta, outra categoria, paga,
// cancelada ou em análise) desvie a contagem e a soma esperadas.
func TestInicioCobrancasPorEstadoNoRecorteDoTitular(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	nomeDaTitular := "Titular Com Cobranças"
	titular := criarAtletaDaHome(t, a.pool,
		"inicio.cobrancas.titular@siena.invalid", nomeDaTitular, "fem_base", "active", nil, nil)
	outro := criarAtletaDaHome(t, a.pool,
		"inicio.cobrancas.outro@siena.invalid", "Atleta Da Mesma Categoria", "fem_base", "active", nil, nil)

	// Acionáveis da titular na categoria aprovada: 2 em aberto, 1 atrasada.
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "fem_base", "open", 2590)
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "fem_base", "open", 1001)
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "fem_base", "overdue", 7007)
	// Não acionáveis da própria titular, todas fora do resumo.
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "fem_base", "receipt_under_review", 31313)
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "fem_base", "paid", 42424)
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "fem_base", "cancelled", 51515)
	// Acionáveis de outro atleta da mesma categoria: fora.
	inserirCobrancaFinanceiraDaHome(t, a.pool, outro.ID, "fem_base", "open", 60606)
	inserirCobrancaFinanceiraDaHome(t, a.pool, outro.ID, "fem_base", "overdue", 70707)
	// Acionáveis da própria titular com a categoria da cobrança diferente
	// da aprovada atual (ex.: criadas antes de uma reclassificação): fora.
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "fem_comp", "open", 80808)
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "fem_comp", "overdue", 90909)

	cookie := a.abrirSessao(t, titular)
	resumo, corpo := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, cookie), http.StatusOK)

	bloco := exigirCobrancasDaHome(t, corpo, 2, 3591, 1, 7007)
	if resumo.Cobrancas != bloco {
		t.Errorf("resumo charges decodificado = %+v, quer o mesmo bloco conferido %+v", resumo.Cobrancas, bloco)
	}
	if resumo.Atleta.Nome != nomeDaTitular || resumo.Categoria.ID != "fem_base" || resumo.Categoria.Nome != "Feminino Base" {
		t.Errorf("identidade/categoria = %q em %q/%q, quer a titular em fem_base/Feminino Base",
			resumo.Atleta.Nome, resumo.Categoria.ID, resumo.Categoria.Nome)
	}
	for _, proibido := range []string{"fem_comp", "Feminino Competição", outro.ID} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("o resumo expôs %q de outra categoria ou de outro atleta: %s", proibido, corpo)
		}
	}
}

// TestInicioCobrancasZeroSemPendenciaAcionavel cobre o cenário "Última
// pendência resolvida" no contrato da API: existindo só cobranças pagas,
// canceladas ou em análise, os dois estados acionáveis vêm presentes e
// zerados ({0,0}), para o card omitir o banner de pendência. Uma conta
// pendente com cobrança aberta continua recebendo só o envelope de erro,
// sem nenhum bloco financeiro.
func TestInicioCobrancasZeroSemPendenciaAcionavel(t *testing.T) {
	a := novoAmbienteDeInicio(t)

	titular := criarAtletaDaHome(t, a.pool,
		"inicio.cobrancas.zero@siena.invalid", "Titular Sem Pendência", "masc_comp", "active", nil, nil)
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "masc_comp", "receipt_under_review", 3333)
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "masc_comp", "paid", 1111)
	inserirCobrancaFinanceiraDaHome(t, a.pool, titular.ID, "masc_comp", "cancelled", 2222)

	resumo, corpo := exigirResumoDaHome(t, buscar(t, a.servidor, caminhoDoInicio, a.abrirSessao(t, titular)), http.StatusOK)
	exigirCobrancasDaHome(t, corpo, 0, 0, 0, 0)
	if resumo.Categoria.ID != "masc_comp" {
		t.Errorf("category.id = %q, quer masc_comp", resumo.Categoria.ID)
	}

	pendente := criarAtletaDaHome(t, a.pool,
		"inicio.cobrancas.pendente@siena.invalid", "Pendente Com Cobrança", "masc_comp", "pending_approval", nil, nil)
	inserirCobrancaFinanceiraDaHome(t, a.pool, pendente.ID, "masc_comp", "open", 4444)
	resp := buscar(t, a.servidor, caminhoDoInicio, a.abrirSessao(t, pendente))
	exigirStatus(t, resp, http.StatusForbidden)
	exigirSemCache(t, resp)
	corpoDoErro := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, corpoDoErro)
	if erro.Erro.Codigo != "forbidden" {
		t.Errorf("código do erro = %q, quer %q (corpo: %s)", erro.Erro.Codigo, "forbidden", corpoDoErro)
	}
	if bytes.Contains(corpoDoErro, []byte(`"charges"`)) {
		t.Errorf("a resposta negada expôs o bloco financeiro: %s", corpoDoErro)
	}
}
