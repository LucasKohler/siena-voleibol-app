package httpapi_test

// Testes do requisito "Diretório por categoria aprovada", da ficha com campos
// limitados e do contato por WhatsApp (spec diretorio-do-clube) e da decisão D3
// do design: o Clube lê somente a categoria aprovada da sessão, projeta campos
// próprios por tipo de membro e só redireciona ao WhatsApp por um destino
// interno que revalida a visibilidade e o contato a cada acesso.
//
// O contrato mínimo usado aqui e esperado de 3.2 é:
//
//   - GET /api/atleta/clube/membros, GET /api/atleta/clube/membros/{tipo}/{id}
//     e GET /api/atleta/clube/membros/atleta/{id}/whatsapp são montados no
//     roteador real com sessão e protegidos por httpapi.ExigirAtletaAtivo. Sem
//     sessão válida respondem 401 "unauthorized"; atleta pendente ou recusado,
//     coach e admin recebem 403 "forbidden"; todas as respostas usam
//     Cache-Control: no-store. As rotas são de leitura: POST responde 405.
//   - a listagem devolve {"category":{"id","name"},
//     "athletes":[{"id","name","primary_position","secondary_position"}],
//     "staff":[{"id","name","function_label"}]}, somente com atletas ativos da
//     categoria da ficha da sessão e vínculos de category_staff daquela
//     categoria. Cada seção é ordenada por nome e ID e a categoria do cliente
//     na URL é ignorada. Seção sem vínculos chega como [] (nunca null). O
//     atleta da própria sessão também é um atleta ativo da categoria e aparece
//     na listagem.
//   - a ficha de atleta devolve {"member":{"id","name",
//     "category":{"id","name"},"primary_position","secondary_position",
//     "jersey_number","birth_day","birth_month","has_whatsapp_contact",
//     "frequencia_treinos_percentual","total_convocacoes","ano_entrada"}}. Só o
//     dia e o mês do nascimento saem na carga; ano de nascimento, idade,
//     e-mail e telefone não saem. A ficha de comissão devolve
//     {"member":{"id","name","category":{"id","name"},"function_label","ano_entrada"}}.
//   - membro inexistente, de outra categoria, pendente, recusado ou de tipo
//     inválido responde o mesmo 404 uniforme, com o mesmo corpo, para não
//     revelar a existência do membro fora do recorte.
//   - o destino de WhatsApp responde 302 para https://wa.me/<digitos>, sem o
//     "+", com no-store e Referrer-Policy: no-referrer. Ele relê a sessão, a
//     categoria, o status do membro e athlete_profiles.contact_phone: contato
//     ausente, removido ou membro que deixou de ser visível antes do clique
//     respondem o mesmo 404. users.phone é identificador de login e não vale
//     como contato. A listagem, a ficha e a URL interna não carregam o
//     telefone; só o redirecionamento explicitamente pedido o expõe.
//
// A listagem e as duas fichas exercitam a consulta real sobre o PostgreSQL
// descartável do teste (atletas ativos, categoria da sessão, ordenação e
// projeções). Os testes foram escritos para compilar contra a base da Change 3
// e falhar pelo comportamento ausente (404 do roteador e campos vazios), sem
// depender de um pacote de consulta que 3.2 ainda vai criar.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sort"
	"strconv"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const caminhoDosMembrosDoClube = "/api/atleta/clube/membros"

// caminhoDoMembro monta a ficha pelo tipo aceito pela rota: atleta ou comissao.
func caminhoDoMembro(tipo, id string) string {
	return caminhoDosMembrosDoClube + "/" + tipo + "/" + id
}

// caminhoDoWhatsapp é o único link do botão de A19. O telefone nunca entra na
// URL interna: o identificador do membro basta e o destino relê o contato.
func caminhoDoWhatsapp(id string) string {
	return caminhoDoMembro("atleta", id) + "/whatsapp"
}

// categoriaDoClube é o recorte exibido em A18/A19.
type categoriaDoClube struct {
	ID   string `json:"id"`
	Nome string `json:"name"`
}

// atletaDaLista é a projeção de A18: nome e posições para a busca e o filtro.
type atletaDaLista struct {
	ID                string  `json:"id"`
	Nome              string  `json:"name"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
}

// comissaoDaLista é a seção própria da comissão, com nome e função do clube.
type comissaoDaLista struct {
	ID     string `json:"id"`
	Nome   string `json:"name"`
	Funcao string `json:"function_label"`
}

// listaDoClube é o corpo de GET /api/atleta/clube/membros.
type listaDoClube struct {
	Categoria         categoriaDoClube  `json:"category"`
	Atletas           []atletaDaLista   `json:"athletes"`
	Comissao          []comissaoDaLista `json:"staff"`
	TotalMembrosClube int               `json:"total_membros_clube"`
	Cidade            string            `json:"cidade"`
	AnoFundacao       int               `json:"ano_fundacao"`
}

// fichaCrua preserva o objeto do membro para conferir o conjunto exato de
// campos antes de decodificar a projeção do tipo.
type fichaCrua struct {
	Membro json.RawMessage `json:"member"`
}

// fichaDoAtleta é a projeção de A19 para atleta: dia/mês, nunca a data
// completa, e o booleano de contato em vez do telefone.
type fichaDoAtleta struct {
	ID                string           `json:"id"`
	Nome              string           `json:"name"`
	Categoria         categoriaDoClube `json:"category"`
	PosicaoPrincipal  string           `json:"primary_position"`
	PosicaoSecundaria *string          `json:"secondary_position"`
	NumeroDaCamisa    *int             `json:"jersey_number"`
	DiaDoNascimento              int              `json:"birth_day"`
	MesDoNascimento              int              `json:"birth_month"`
	TemWhatsapp                  bool             `json:"has_whatsapp_contact"`
	FrequenciaTreinosPercentual *int             `json:"frequencia_treinos_percentual"`
	TotalConvocacoes           int              `json:"total_convocacoes"`
	AnoEntrada                 *int             `json:"ano_entrada"`
}

// fichaDaComissao é a projeção de A19 para comissão.
type fichaDaComissao struct {
	ID         string           `json:"id"`
	Nome       string           `json:"name"`
	Categoria  categoriaDoClube `json:"category"`
	Funcao     string           `json:"function_label"`
	AnoEntrada *int             `json:"ano_entrada"`
}

// ambienteDoClube reúne o roteador real com sessão e o banco descartável.
type ambienteDoClube struct {
	servidor http.Handler
	pool     *pgxpool.Pool
}

func novoAmbienteDoClube(t *testing.T) *ambienteDoClube {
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

	return &ambienteDoClube{servidor: mux, pool: pool}
}

// abrirSessao promove a conta sintética pela mesma operação que o login e a
// conclusão do cadastro usam.
func (a *ambienteDoClube) abrirSessao(t *testing.T, conta contaSintetica) *http.Cookie {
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

// opcoesDoAtleta descreve a conta e a ficha sintéticas. Os padrões escondem da
// chamada só o que o cenário não varia.
type opcoesDoAtleta struct {
	ID                string
	Email             string
	Nome              string
	Categoria         string
	Papel             string
	Status            string
	Nascimento        string
	PosicaoPrincipal  string
	PosicaoSecundaria *string
	Camisa            *int
	TelefoneDeLogin   string
	Contato           *string
}

// criarAtletaDoClube grava a conta e a ficha como a aprovação de B02 deixa o
// atleta no Clube. users.phone (login) e contact_phone (WhatsApp) são campos
// distintos de propósito.
func criarAtletaDoClube(t *testing.T, pool *pgxpool.Pool, opcoes opcoesDoAtleta) contaSintetica {
	t.Helper()

	if opcoes.Papel == "" {
		opcoes.Papel = "athlete"
	}
	if opcoes.Status == "" {
		opcoes.Status = "active"
	}
	if opcoes.Nascimento == "" {
		opcoes.Nascimento = "1998-03-14"
	}
	if opcoes.PosicaoPrincipal == "" {
		opcoes.PosicaoPrincipal = "Levantadora"
	}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}

	var conta contaSintetica
	err = pool.QueryRow(t.Context(), `
INSERT INTO users (id, email, phone, password_hash, role, status)
VALUES (COALESCE(NULLIF($1, '')::uuid, gen_random_uuid()),
        NULLIF($2, '')::text,
        NULLIF($3, '')::text,
        $4, $5, $6)
RETURNING id::text, session_version`,
		opcoes.ID, opcoes.Email, opcoes.TelefoneDeLogin, hash, opcoes.Papel, opcoes.Status,
	).Scan(&conta.ID, &conta.Versao)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", opcoes.Email, err)
	}

	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, secondary_position,
  jersey_number, category_id, contact_phone
)
VALUES ($1::uuid, $2, $3::date, $4, $5, $6, $7, $8)`,
		conta.ID, opcoes.Nome, opcoes.Nascimento, opcoes.PosicaoPrincipal,
		opcoes.PosicaoSecundaria, opcoes.Camisa, opcoes.Categoria, opcoes.Contato,
	); err != nil {
		t.Fatalf("criar a ficha sintética da conta %q: %v", conta.ID, err)
	}
	return conta
}

// criarVinculoDoClube grava um vínculo da comissão. O vínculo não cria conta de
// login: só nome de exibição e função.
func criarVinculoDoClube(t *testing.T, pool *pgxpool.Pool, id, categoria, nome, funcao string) string {
	t.Helper()

	var vinculoID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO category_staff (id, category_id, display_name, function_label)
VALUES (COALESCE(NULLIF($1, '')::uuid, gen_random_uuid()), $2, $3, $4)
RETURNING id::text`, id, categoria, nome, funcao).Scan(&vinculoID)
	if err != nil {
		t.Fatalf("criar o vínculo de comissão %q em %q: %v", nome, categoria, err)
	}
	return vinculoID
}

// exigirCampos confere o conjunto exato de campos do objeto JSON. Campos fora
// do contrato também falham, como exige a projeção própria do diretório.
func exigirCampos(t *testing.T, corpo []byte, esperados ...string) {
	t.Helper()

	var objeto map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &objeto); err != nil {
		t.Fatalf("corpo não é um objeto JSON válido: %v (corpo: %s)", err, corpo)
	}
	exigirCamposDoObjeto(t, objeto, esperados...)
}

func exigirCamposDoObjeto(t *testing.T, objeto map[string]json.RawMessage, esperados ...string) {
	t.Helper()

	obtidos := make([]string, 0, len(objeto))
	for campo := range objeto {
		obtidos = append(obtidos, campo)
	}
	sort.Strings(obtidos)
	sort.Strings(esperados)

	if !reflect.DeepEqual(obtidos, esperados) {
		t.Errorf("campos = %v, quer %v", obtidos, esperados)
	}
}

// exigirSemVazamento confere que o corpo não repete os valores ou os nomes de
// campos que o diretório precisa manter fora das cargas.
func exigirSemVazamento(t *testing.T, corpo []byte, proibidos ...string) {
	t.Helper()

	for _, proibido := range proibidos {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("o corpo expôs %q: %s", proibido, corpo)
		}
	}
}

// idsDaLista devolve os IDs na ordem recebida, para conferir a ordenação por
// nome e ID sem depender da formatação do restante da carga.
func idsDaLista(t *testing.T, atletas []atletaDaLista) []string {
	t.Helper()

	ids := make([]string, 0, len(atletas))
	for _, atleta := range atletas {
		ids = append(ids, atleta.ID)
	}
	return ids
}

// TestClubeRotaDeLeituraNoRoteadorReal confere que as três leituras existem no
// roteador com sessão e não aceitam POST. Antes de 3.2 os caminhos são
// desconhecidos e respondem 404, que é a falha esperada do diretório ausente.
// Este caso não depende do PostgreSQL de teste.
func TestClubeRotaDeLeituraNoRoteadorReal(t *testing.T) {
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	leitura := caminhoDoMembro("atleta", "00000000-0000-0000-0000-000000000001")
	casos := []struct {
		nome    string
		caminho string
	}{
		{"listagem", caminhoDosMembrosDoClube},
		{"ficha de atleta", leitura},
		{"destino de WhatsApp", caminhoDoWhatsapp("00000000-0000-0000-0000-000000000001")},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, caso.caminho, nil)
			resp := requisicao(t, servidor, req, nil)
			exigirStatus(t, resp, http.StatusMethodNotAllowed)

			exigirErroDoCadastro(t, buscar(t, servidor, caso.caminho, nil), http.StatusUnauthorized, "unauthorized")
		})
	}
}

// TestClubeConsultaListaEComissaoDaCategoria cobre o cenário "Busca, posição e
// comissão" na fronteira da consulta: somente atletas ativos da categoria da
// sessão, comissão separada da mesma categoria, cada seção ordenada por nome e
// ID, categoria do cliente ignorada e recorte que acompanha a ficha. Também
// cobre a seção vazia quando a categoria ainda não tem comissão cadastrada.
func TestClubeConsultaListaEComissaoDaCategoria(t *testing.T) {
	a := novoAmbienteDoClube(t)

	secundaria := "Levantadora"
	camisa := 7
	contatoDaAna := "+5511999990011"
	contatoDoBruno := "+5511999990022"
	contatoDaVisitante := "+5511999990033"
	contatoDeFora := "+5511999990044"

	ana1 := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:                "00000000-0000-0000-0000-000000000001",
		Email:             "clube.ana1@siena.invalid",
		Nome:              "Ana",
		Categoria:         "masc_comp",
		PosicaoSecundaria: &secundaria,
		Camisa:            &camisa,
		TelefoneDeLogin:   "+5511999990001",
		Contato:           &contatoDaAna,
	})
	criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:               "00000000-0000-0000-0000-000000000002",
		Email:            "clube.ana2@siena.invalid",
		Nome:             "Ana",
		Categoria:        "masc_comp",
		PosicaoPrincipal: "Oposta",
	})
	bruno := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:               "00000000-0000-0000-0000-000000000003",
		Email:            "clube.bruno@siena.invalid",
		Nome:             "Bruno",
		Categoria:        "masc_comp",
		PosicaoPrincipal: "Ponteiro",
		Contato:          &contatoDoBruno,
	})
	visitante := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000004",
		Email:     "clube.visitante@siena.invalid",
		Nome:      "Zuleica",
		Categoria: "masc_comp",
		Contato:   &contatoDaVisitante,
	})
	base := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000005",
		Email:     "clube.base@siena.invalid",
		Nome:      "Atleta da Base",
		Categoria: "fem_base",
	})

	// Fora do recorte: outra categoria, pendente, recusado, coach e admin com
	// ficha na categoria da sessão.
	criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000006",
		Email:     "clube.fora@siena.invalid",
		Nome:      "Fora da Categoria",
		Categoria: "fem_comp",
		Contato:   &contatoDeFora,
	})
	criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000007",
		Email:     "clube.pendente@siena.invalid",
		Nome:      "Atleta Pendente",
		Categoria: "masc_comp",
		Status:    "pending_approval",
	})
	criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000008",
		Email:     "clube.recusada@siena.invalid",
		Nome:      "Atleta Recusada",
		Categoria: "masc_comp",
		Status:    "rejected",
	})
	criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000009",
		Email:     "clube.coach@siena.invalid",
		Nome:      "Treinador",
		Categoria: "masc_comp",
		Papel:     "coach",
	})
	criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000010",
		Email:     "clube.admin@siena.invalid",
		Nome:      "Administradora",
		Categoria: "masc_comp",
		Papel:     "admin",
	})

	tecnica1 := criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000101", "masc_comp", "Ana Técnica", "Técnica")
	tecnica2 := criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000102", "masc_comp", "Ana Técnica", "Auxiliar técnica")
	auxiliar := criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000103", "masc_comp", "Bruno Auxiliar", "Auxiliar técnico")
	criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000104", "fem_comp", "Técnica de Fora", "Técnica")
	// O mesmo profissional também está vinculado a outra categoria: a
	// contagem global de pessoas precisa continuar somando uma única vez.
	criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000105", "fem_comp", "Ana Técnica", "Técnica")

	cookie := a.abrirSessao(t, visitante)
	resp := buscar(t, a.servidor, caminhoDosMembrosDoClube, cookie)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	exigirCampos(t, corpo, "category", "athletes", "staff", "total_membros_clube", "cidade", "ano_fundacao")
	lista := decodificarCorpo[listaDoClube](t, corpo)
	if lista.Categoria.ID != "masc_comp" || lista.Categoria.Nome != "Masculino Competição" {
		t.Errorf("category = %+v, quer masc_comp/Masculino Competição", lista.Categoria)
	}
	// 6 atletas ativos com ficha + 3 pessoas distintas na comissão (Ana
	// Técnica tem vínculos em duas categorias e conta uma vez) = 9.
	if lista.TotalMembrosClube != 9 || lista.Cidade != "Porto Alegre" || lista.AnoFundacao != 2000 {
		t.Errorf("dados institucionais = total %d cidade %q fundação %d, quer 9/Porto Alegre/2000",
			lista.TotalMembrosClube, lista.Cidade, lista.AnoFundacao)
	}

	esperados := []string{ana1.ID, "00000000-0000-0000-0000-000000000002", bruno.ID, visitante.ID}
	if obtidos := idsDaLista(t, lista.Atletas); !reflect.DeepEqual(obtidos, esperados) {
		t.Fatalf("ordem dos atletas = %v, quer %v (nome e ID)", obtidos, esperados)
	}
	for _, atleta := range lista.Atletas {
		exigirCamposDoObjeto(t, camposDoClube(t, atleta), "id", "name", "primary_position", "secondary_position")
	}
	if lista.Atletas[0].Nome != "Ana" || lista.Atletas[0].PosicaoPrincipal != "Levantadora" ||
		lista.Atletas[0].PosicaoSecundaria == nil || *lista.Atletas[0].PosicaoSecundaria != secundaria {
		t.Errorf("primeiro atleta = %+v, quer Ana/Levantadora/%s", lista.Atletas[0], secundaria)
	}
	if lista.Atletas[2].ID != bruno.ID || lista.Atletas[2].PosicaoPrincipal != "Ponteiro" {
		t.Errorf("terceiro atleta = %+v, quer Bruno/Ponteiro", lista.Atletas[2])
	}

	esperadosDaComissao := []string{tecnica1, tecnica2, auxiliar}
	obtidosDaComissao := make([]string, 0, len(lista.Comissao))
	for _, membro := range lista.Comissao {
		obtidosDaComissao = append(obtidosDaComissao, membro.ID)
		exigirCamposDoObjeto(t, camposDoClube(t, membro), "id", "name", "function_label")
	}
	if !reflect.DeepEqual(obtidosDaComissao, esperadosDaComissao) {
		t.Fatalf("ordem da comissão = %v, quer %v (nome e ID)", obtidosDaComissao, esperadosDaComissao)
	}
	if lista.Comissao[0].Nome != "Ana Técnica" || lista.Comissao[0].Funcao != "Técnica" {
		t.Errorf("primeiro vínculo = %+v, quer Ana Técnica/Técnica", lista.Comissao[0])
	}

	// A categoria enviada pelo cliente não muda o recorte do servidor.
	for _, sufixo := range []string{"?category_id=fem_comp", "?category=fem_comp&category_id=fem_comp"} {
		comPedido := buscar(t, a.servidor, caminhoDosMembrosDoClube+sufixo, cookie)
		exigirStatus(t, comPedido, http.StatusOK)
		if outro := corpoDaResposta(t, comPedido); !bytes.Equal(outro, corpo) {
			t.Errorf("a URL %q alterou a listagem da categoria da sessão: %s", sufixo, outro)
		}
	}

	// Nada de outra categoria, conta não ativa, papel de login ou contato sai
	// na carga de A18.
	exigirSemVazamento(t, corpo,
		"Fora da Categoria", "Atleta Pendente", "Atleta Recusada", "Treinador", "Administradora",
		"Técnica de Fora", "clube.fora@siena.invalid", "clube.pendente@siena.invalid",
		contatoDaAna, contatoDoBruno, contatoDaVisitante, contatoDeFora,
		"birth_date", "birth_day", "birth_month", "jersey_number", "contact_phone", `"phone"`, `"email"`,
	)

	// Reclassificação da ficha: a leitura seguinte já usa a nova categoria e a
	// seção de comissão vazia chega como lista vazia, não null.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET category_id = 'fem_base', updated_at = now()
WHERE user_id = $1::uuid`, visitante.ID); err != nil {
		t.Fatalf("reclassificar a ficha da sessão: %v", err)
	}

	resp = buscar(t, a.servidor, caminhoDosMembrosDoClube, cookie)
	exigirStatus(t, resp, http.StatusOK)
	corpo = corpoDaResposta(t, resp)
	lista = decodificarCorpo[listaDoClube](t, corpo)
	if lista.Categoria.ID != "fem_base" || lista.Categoria.Nome != "Feminino Base" {
		t.Errorf("category depois da reclassificação = %+v, quer fem_base/Feminino Base", lista.Categoria)
	}
	if obtidos, esperados := idsDaLista(t, lista.Atletas), []string{base.ID, visitante.ID}; !reflect.DeepEqual(obtidos, esperados) {
		t.Errorf("atletas de fem_base = %v, quer %v", obtidos, esperados)
	}
	if len(lista.Comissao) != 0 {
		t.Errorf("comissão de fem_base = %+v, quer vazia", lista.Comissao)
	}
	if !bytes.Contains(corpo, []byte(`"staff":[]`)) {
		t.Errorf("seção de comissão vazia não chegou como []: %s", corpo)
	}
}

// camposDoClube devolve os campos de um item já decodificado, usando a
// re-codificação para reaproveitar a conferência de conjunto exato.
func camposDoClube(t *testing.T, item any) map[string]json.RawMessage {
	t.Helper()

	bruto, err := json.Marshal(item)
	if err != nil {
		t.Fatalf("remontar o item do Clube: %v", err)
	}
	var campos map[string]json.RawMessage
	if err := json.Unmarshal(bruto, &campos); err != nil {
		t.Fatalf("ler os campos do item do Clube: %v", err)
	}
	return campos
}

// TestClubeFichaDoAtletaComCamposLimitados cobre o cenário "Consulta a membro
// da categoria": A19 recebe só os campos previstos, com aniversário em dia/mês
// e o booleano de contato, sem ano, idade, e-mail ou telefone.
func TestClubeFichaDoAtletaComCamposLimitados(t *testing.T) {
	a := novoAmbienteDoClube(t)

	secundaria := "Oposta"
	camisa := 7
	contato := "+5511999990011"
	email := "clube.ficha@siena.invalid"
	telefoneDeLogin := "+5511999990001"

	alvo := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:                "00000000-0000-0000-0000-000000000201",
		Email:             email,
		Nome:              "Atleta da Ficha",
		Categoria:         "masc_comp",
		Nascimento:        "1998-03-14",
		PosicaoPrincipal:  "Levantadora",
		PosicaoSecundaria: &secundaria,
		Camisa:            &camisa,
		TelefoneDeLogin:   telefoneDeLogin,
		Contato:           &contato,
	})
	visitante := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000202",
		Email:     "clube.ficha.visitante@siena.invalid",
		Nome:      "Visitante da Ficha",
		Categoria: "masc_comp",
	})
	cookie := a.abrirSessao(t, visitante)

	resp := buscar(t, a.servidor, caminhoDoMembro("atleta", alvo.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	exigirCampos(t, corpo, "member")
	crua := decodificarCorpo[fichaCrua](t, corpo)
	exigirCamposDoObjeto(t, camposDoClubeJSON(t, crua.Membro),
		"id", "name", "category", "primary_position", "secondary_position",
		"jersey_number", "birth_day", "birth_month", "has_whatsapp_contact",
		"frequencia_treinos_percentual", "total_convocacoes", "ano_entrada")

	ficha := decodificarCorpo[fichaDoAtleta](t, crua.Membro)
	if ficha.ID != alvo.ID || ficha.Nome != "Atleta da Ficha" {
		t.Errorf("membro = %q/%q, quer %q/Atleta da Ficha", ficha.ID, ficha.Nome, alvo.ID)
	}
	if ficha.Categoria.ID != "masc_comp" || ficha.Categoria.Nome != "Masculino Competição" {
		t.Errorf("category = %+v, quer masc_comp/Masculino Competição", ficha.Categoria)
	}
	if ficha.PosicaoPrincipal != "Levantadora" || ficha.PosicaoSecundaria == nil || *ficha.PosicaoSecundaria != secundaria {
		t.Errorf("posições = %q/%v, quer Levantadora/%s", ficha.PosicaoPrincipal, ficha.PosicaoSecundaria, secundaria)
	}
	if ficha.NumeroDaCamisa == nil || *ficha.NumeroDaCamisa != camisa {
		t.Errorf("jersey_number = %v, quer %d", ficha.NumeroDaCamisa, camisa)
	}
	if ficha.DiaDoNascimento != 14 || ficha.MesDoNascimento != 3 {
		t.Errorf("aniversário = %d/%d, quer 14/3", ficha.DiaDoNascimento, ficha.MesDoNascimento)
	}
	if !ficha.TemWhatsapp {
		t.Error("has_whatsapp_contact = false, quer true com contato cadastrado na ficha")
	}
	if ficha.FrequenciaTreinosPercentual != nil {
		t.Errorf("frequencia_treinos_percentual = %v, quer null sem treinos encerrados", *ficha.FrequenciaTreinosPercentual)
	}
	if ficha.TotalConvocacoes != 0 {
		t.Errorf("total_convocacoes = %d, quer 0 sem convocações", ficha.TotalConvocacoes)
	}
	if ficha.AnoEntrada == nil || *ficha.AnoEntrada < 2000 {
		t.Errorf("ano_entrada = %v, quer o ano de entrada da ficha", ficha.AnoEntrada)
	}

	exigirSemVazamento(t, corpo,
		"1998", "birth_date", "birth_year", `"age"`, `"email"`, `"phone"`, "contact_phone",
		email, telefoneDeLogin, contato, "5511999990011",
		"attendance", "presence", "history", `"stats"`, "presenca", "historico", "wa.me",
	)

	// Ficha sem posição secundária, camisa e contato: nulls explícitos e
	// booleano falso, sem inventar dados.
	semOpcionais := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:         "00000000-0000-0000-0000-000000000203",
		Email:      "clube.ficha.sem.opcionais@siena.invalid",
		Nome:       "Atleta Sem Opcionais",
		Categoria:  "masc_comp",
		Nascimento: "2000-02-29",
	})
	resp = buscar(t, a.servidor, caminhoDoMembro("atleta", semOpcionais.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo = corpoDaResposta(t, resp)
	crua = decodificarCorpo[fichaCrua](t, corpo)
	ficha = decodificarCorpo[fichaDoAtleta](t, crua.Membro)

	if ficha.PosicaoSecundaria != nil || ficha.NumeroDaCamisa != nil || ficha.TemWhatsapp {
		t.Errorf("opcionais = %v/%v/%t, quer null/null/false", ficha.PosicaoSecundaria, ficha.NumeroDaCamisa, ficha.TemWhatsapp)
	}
	if ficha.DiaDoNascimento != 29 || ficha.MesDoNascimento != 2 {
		t.Errorf("aniversário = %d/%d, quer 29/2", ficha.DiaDoNascimento, ficha.MesDoNascimento)
	}
	for _, campo := range []string{`"secondary_position":null`, `"jersey_number":null`, `"has_whatsapp_contact":false`} {
		if !bytes.Contains(corpo, []byte(campo)) {
			t.Errorf("a ficha não trouxe %s: %s", campo, corpo)
		}
	}
	exigirSemVazamento(t, corpo, "2000", "2000-02-29", "birth_date", "birth_year", "presenca", "historico")
}

// TestClubeFrequenciaIgnoraTreinosAntesDaEntrada confere que a frequência
// da ficha conta apenas treinos encerrados realizados depois que o atleta
// entrou no clube: o atleta antigo tem 100% no treino passado, enquanto o
// novato com resposta pendente no mesmo treino recebe null, não 0.
func TestClubeFrequenciaIgnoraTreinosAntesDaEntrada(t *testing.T) {
	a := novoAmbienteDoClube(t)

	alvo := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000901",
		Email:     "clube.frequencia.alvo@siena.invalid",
		Nome:      "Atleta Antigo",
		Categoria: "masc_comp",
	})
	novato := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000902",
		Email:     "clube.frequencia.novato@siena.invalid",
		Nome:      "Atleta Novato",
		Categoria: "masc_comp",
	})
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET created_at = now() - interval '10 days'
WHERE id = $1::uuid`, alvo.ID); err != nil {
		t.Fatalf("retroagir a entrada do atleta antigo: %v", err)
	}

	var treino string
	if err := a.pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location)
VALUES ('masc_comp', 'Treino antes da entrada do novato', now() - interval '3 days',
        now() - interval '3 days' + interval '1 hour', 'Quadra do Clube')
RETURNING id::text`).Scan(&treino); err != nil {
		t.Fatalf("criar o treino encerrado do clube: %v", err)
	}
	for _, presenca := range []struct {
		atleta string
		status string
	}{
		{alvo.ID, "going"},
		{novato.ID, "pending"},
	} {
		if _, err := a.pool.Exec(t.Context(), `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, $2::uuid, $3)`, treino, presenca.atleta, presenca.status); err != nil {
			t.Fatalf("registrar a presença de fixture: %v", err)
		}
	}

	cookie := a.abrirSessao(t, alvo)
	resp := buscar(t, a.servidor, caminhoDoMembro("atleta", alvo.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	fichaAlvo := decodificarCorpo[fichaDoAtleta](t,
		decodificarCorpo[fichaCrua](t, corpoDaResposta(t, resp)).Membro)
	if fichaAlvo.FrequenciaTreinosPercentual == nil || *fichaAlvo.FrequenciaTreinosPercentual != 100 {
		t.Fatalf("frequencia_treinos_percentual do atleta antigo = %v, quer 100", fichaAlvo.FrequenciaTreinosPercentual)
	}

	resp = buscar(t, a.servidor, caminhoDoMembro("atleta", novato.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	corpoNovato := corpoDaResposta(t, resp)
	fichaNovato := decodificarCorpo[fichaDoAtleta](t, decodificarCorpo[fichaCrua](t, corpoNovato).Membro)
	if fichaNovato.FrequenciaTreinosPercentual != nil {
		t.Fatalf("frequencia_treinos_percentual do novato = %d, quer null sem treino após a entrada: %s",
			*fichaNovato.FrequenciaTreinosPercentual, corpoNovato)
	}
	if !bytes.Contains(corpoNovato, []byte(`"frequencia_treinos_percentual":null`)) {
		t.Errorf("a ficha do novato não trouxe frequencia_treinos_percentual null: %s", corpoNovato)
	}
}

// camposDoClubeJSON decodifica o objeto bruto preservado em fichaCrua.
func camposDoClubeJSON(t *testing.T, bruto json.RawMessage) map[string]json.RawMessage {
	t.Helper()

	var campos map[string]json.RawMessage
	if err := json.Unmarshal(bruto, &campos); err != nil {
		t.Fatalf("ler os campos do membro: %v", err)
	}
	return campos
}

// TestClubeFichaDaComissaoComCamposLimitados cobre a projeção própria da
// comissão: nome, categoria e função, sem campos de atleta nem contato.
func TestClubeFichaDaComissaoComCamposLimitados(t *testing.T) {
	a := novoAmbienteDoClube(t)

	visitante := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000301",
		Email:     "clube.comissao.visitante@siena.invalid",
		Nome:      "Visitante da Comissão",
		Categoria: "fem_comp",
	})
	vinculo := criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000302", "fem_comp", "Camila Técnica", "Técnica")
	cookie := a.abrirSessao(t, visitante)

	resp := buscar(t, a.servidor, caminhoDoMembro("comissao", vinculo), cookie)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	exigirCampos(t, corpo, "member")
	crua := decodificarCorpo[fichaCrua](t, corpo)
	exigirCamposDoObjeto(t, camposDoClubeJSON(t, crua.Membro), "id", "name", "category", "function_label", "ano_entrada")

	ficha := decodificarCorpo[fichaDaComissao](t, crua.Membro)
	if ficha.ID != vinculo || ficha.Nome != "Camila Técnica" || ficha.Funcao != "Técnica" {
		t.Errorf("membro da comissão = %+v, quer %s/Camila Técnica/Técnica", ficha, vinculo)
	}
	if ficha.Categoria.ID != "fem_comp" || ficha.Categoria.Nome != "Feminino Competição" {
		t.Errorf("category = %+v, quer fem_comp/Feminino Competição", ficha.Categoria)
	}
	if ficha.AnoEntrada == nil || *ficha.AnoEntrada < 2000 {
		t.Errorf("ano_entrada = %v, quer o ano de entrada do vínculo", ficha.AnoEntrada)
	}

	exigirSemVazamento(t, corpo,
		"primary_position", "secondary_position", "jersey_number", "birth_day", "birth_month",
		"has_whatsapp_contact", "contact_phone", `"phone"`, `"email"`, "wa.me",
	)

	var totalDeContas int
	if err := a.pool.QueryRow(t.Context(), `SELECT count(*) FROM users`).Scan(&totalDeContas); err != nil {
		t.Fatalf("contar as contas: %v", err)
	}
	if totalDeContas != 1 {
		t.Errorf("vínculo de comissão criou conta de login: total = %d, quer 1 (só a visitante)", totalDeContas)
	}
}

// TestClubeMembroForaDoRecorte404Uniforme cobre o cenário "Membro fora do
// recorte": membro de outra categoria, pendente, recusado, inexistente e tipo
// inválido devolvem o mesmo 404, sem revelar nome, categoria ou contato.
func TestClubeMembroForaDoRecorte404Uniforme(t *testing.T) {
	a := novoAmbienteDoClube(t)

	visitante := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000401",
		Email:     "clube.404.visitante@siena.invalid",
		Nome:      "Visitante do 404",
		Categoria: "masc_comp",
	})
	visivel := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000402",
		Email:     "clube.404.visivel@siena.invalid",
		Nome:      "Membro Visível",
		Categoria: "masc_comp",
	})
	contato := "+5511999990044"
	outraCategoria := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000403",
		Email:     "clube.404.outra@siena.invalid",
		Nome:      "Atleta de Outra Categoria",
		Categoria: "fem_comp",
		Contato:   &contato,
	})
	pendente := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000404",
		Email:     "clube.404.pendente@siena.invalid",
		Nome:      "Atleta Pendente do 404",
		Categoria: "masc_comp",
		Status:    "pending_approval",
	})
	recusado := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000405",
		Email:     "clube.404.recusado@siena.invalid",
		Nome:      "Atleta Recusado do 404",
		Categoria: "masc_comp",
		Status:    "rejected",
	})
	comissaoVisivel := criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000406", "masc_comp", "Comissão Visível", "Técnica")
	comissaoDeFora := criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000407", "fem_comp", "Comissão de Fora", "Técnica")
	cookie := a.abrirSessao(t, visitante)

	// Controle: o membro do recorte abre normalmente. Sem ele, os 404 abaixo
	// poderiam passar por acidente na base sem a rota.
	exigirStatus(t, buscar(t, a.servidor, caminhoDoMembro("atleta", visivel.ID), cookie), http.StatusOK)
	exigirStatus(t, buscar(t, a.servidor, caminhoDoMembro("comissao", comissaoVisivel), cookie), http.StatusOK)

	inexistente := "00000000-0000-0000-0000-0000000004ff"
	resp := buscar(t, a.servidor, caminhoDoMembro("atleta", inexistente), cookie)
	exigirStatus(t, resp, http.StatusNotFound)
	exigirSemCache(t, resp)
	referencia := corpoDaResposta(t, resp)
	erro := decodificarCorpo[erroDaApi](t, referencia)
	if erro.Erro.Codigo != "not_found" || erro.Erro.Mensagem == "" {
		t.Fatalf("404 de referência = %+v, quer not_found com mensagem", erro.Erro)
	}

	casos := []struct {
		nome     string
		caminho  string
		proibido []string
	}{
		{"atleta de outra categoria", caminhoDoMembro("atleta", outraCategoria.ID), []string{"Atleta de Outra Categoria", contato, "fem_comp"}},
		{"atleta pendente", caminhoDoMembro("atleta", pendente.ID), []string{"Atleta Pendente do 404", pendente.ID}},
		{"atleta recusado", caminhoDoMembro("atleta", recusado.ID), []string{"Atleta Recusado do 404"}},
		{"atleta inexistente", caminhoDoMembro("atleta", inexistente), nil},
		{"atleta com ID inválido", caminhoDoMembro("atleta", "nao-e-uuid"), nil},
		{"comissão de outra categoria", caminhoDoMembro("comissao", comissaoDeFora), []string{"Comissão de Fora", "fem_comp"}},
		{"comissão inexistente", caminhoDoMembro("comissao", inexistente), nil},
		{"comissão com ID inválido", caminhoDoMembro("comissao", "nao-e-uuid"), nil},
		{"tipo inválido", caminhoDoMembro("tecnico", visivel.ID), []string{"Membro Visível"}},
		{"ID de atleta como comissão", caminhoDoMembro("comissao", visivel.ID), []string{"Membro Visível"}},
		{"ID de comissão como atleta", caminhoDoMembro("atleta", comissaoVisivel), []string{"Comissão Visível"}},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := buscar(t, a.servidor, caso.caminho, cookie)
			exigirStatus(t, resp, http.StatusNotFound)
			exigirSemCache(t, resp)
			corpo := corpoDaResposta(t, resp)
			if !bytes.Equal(corpo, referencia) {
				t.Errorf("404 de %q = %s, quer o mesmo corpo do 404 uniforme %s", caso.nome, corpo, referencia)
			}
			exigirSemVazamento(t, corpo, caso.proibido...)
		})
	}

	// A listagem continua mostrando só o recorte, mesmo com os membros acima
	// existindo em outras categorias ou status.
	resp = buscar(t, a.servidor, caminhoDosMembrosDoClube, cookie)
	exigirStatus(t, resp, http.StatusOK)
	lista := decodificarCorpo[listaDoClube](t, corpoDaResposta(t, resp))
	if obtidos := idsDaLista(t, lista.Atletas); !reflect.DeepEqual(obtidos, []string{visivel.ID, visitante.ID}) {
		t.Errorf("atletas da listagem = %v, quer somente %s e %s", obtidos, visivel.ID, visitante.ID)
	}
}

// TestClubeWhatsappRedirecionaContatoVisivel cobre o cenário "Contato
// disponível": o destino é uma leitura que relê a visibilidade e o contato a
// cada acesso e redireciona para o wa.me com os dígitos, sem abrir a conversa
// na carga da ficha.
func TestClubeWhatsappRedirecionaContatoVisivel(t *testing.T) {
	a := novoAmbienteDoClube(t)

	contato := "+5511999990011"
	alvo := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:              "00000000-0000-0000-0000-000000000501",
		Email:           "clube.whatsapp.alvo@siena.invalid",
		Nome:            "Atleta Com Contato",
		Categoria:       "masc_comp",
		TelefoneDeLogin: "+5511999990001",
		Contato:         &contato,
	})
	visitante := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000502",
		Email:     "clube.whatsapp.visitante@siena.invalid",
		Nome:      "Visitante do WhatsApp",
		Categoria: "masc_comp",
	})
	cookie := a.abrirSessao(t, visitante)

	// A ficha anuncia o contato sem incluir o telefone e sem link externo.
	resp := buscar(t, a.servidor, caminhoDoMembro("atleta", alvo.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	corpo := corpoDaResposta(t, resp)
	ficha := decodificarCorpo[fichaDoAtleta](t, decodificarCorpo[fichaCrua](t, corpo).Membro)
	if !ficha.TemWhatsapp {
		t.Fatal("has_whatsapp_contact = false, quer true antes do clique")
	}
	exigirSemVazamento(t, corpo, contato, "5511999990011", "wa.me", "whatsapp_url")

	// Acesso direto ao destino interno: revalida a sessão e o contato atuais e
	// redireciona só a ação explícita.
	resp = buscar(t, a.servidor, caminhoDoWhatsapp(alvo.ID), cookie)
	exigirStatus(t, resp, http.StatusFound)
	exigirSemCache(t, resp)
	if local := resp.Header.Get("Location"); local != "https://wa.me/5511999990011" {
		t.Errorf("Location = %q, quer https://wa.me/5511999990011", local)
	}
	if politica := resp.Header.Get("Referrer-Policy"); politica != "no-referrer" {
		t.Errorf("Referrer-Policy = %q, quer no-referrer", politica)
	}

	// O destino é GET: um POST não alcança a sessão nem o banco.
	req := httptest.NewRequest(http.MethodPost, caminhoDoWhatsapp(alvo.ID), nil)
	resp = requisicao(t, a.servidor, req, cookie)
	exigirStatus(t, resp, http.StatusMethodNotAllowed)
	if local := resp.Header.Get("Location"); local != "" {
		t.Errorf("POST no destino de WhatsApp devolveu Location %q", local)
	}
}

// TestClubeWhatsappContatoAusenteOuVisibilidadeAlterada cobre o cenário
// "Contato ausente ou membro inacessível": contato só no identificador de
// login não vale, remover o contato esconde o botão na leitura seguinte e o
// link interno anterior devolve 404; reclassificar ou recusar o membro entre a
// ficha e o clique também invalida o link.
func TestClubeWhatsappContatoAusenteOuVisibilidadeAlterada(t *testing.T) {
	a := novoAmbienteDoClube(t)

	contato := "+5511999990011"
	comContato := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:              "00000000-0000-0000-0000-000000000601",
		Email:           "clube.contato.com@siena.invalid",
		Nome:            "Atleta Com Contato",
		Categoria:       "masc_comp",
		TelefoneDeLogin: "+5511999990001",
		Contato:         &contato,
	})
	semContato := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:              "00000000-0000-0000-0000-000000000602",
		Email:           "clube.contato.sem@siena.invalid",
		Nome:            "Atleta Só Com Login",
		Categoria:       "masc_comp",
		TelefoneDeLogin: "+5511999990002",
	})
	reclassificavel := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000603",
		Email:     "clube.contato.reclassificar@siena.invalid",
		Nome:      "Atleta Reclassificável",
		Categoria: "masc_comp",
		Contato:   &contato,
	})
	recusavel := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000604",
		Email:     "clube.contato.recusar@siena.invalid",
		Nome:      "Atleta Recusável",
		Categoria: "masc_comp",
		Contato:   &contato,
	})
	visitante := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000605",
		Email:     "clube.contato.visitante@siena.invalid",
		Nome:      "Visitante do Contato",
		Categoria: "masc_comp",
	})
	comissao := criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000606", "masc_comp", "Comissão Sem WhatsApp", "Técnica")
	cookie := a.abrirSessao(t, visitante)

	// Referência do 404 uniforme para comparar todos os acessos inválidos.
	resp := buscar(t, a.servidor, caminhoDoWhatsapp("00000000-0000-0000-0000-0000000006ff"), cookie)
	exigirStatus(t, resp, http.StatusNotFound)
	exigirSemCache(t, resp)
	referencia := corpoDaResposta(t, resp)
	if local := resp.Header.Get("Location"); local != "" {
		t.Errorf("404 do WhatsApp devolveu Location %q", local)
	}

	exigirNaoEncontradoDoWhatsapp := func(t *testing.T, caminho string, proibidos ...string) {
		t.Helper()
		resp := buscar(t, a.servidor, caminho, cookie)
		exigirStatus(t, resp, http.StatusNotFound)
		exigirSemCache(t, resp)
		corpo := corpoDaResposta(t, resp)
		if !bytes.Equal(corpo, referencia) {
			t.Errorf("corpo = %s, quer o 404 uniforme %s", corpo, referencia)
		}
		if local := resp.Header.Get("Location"); local != "" {
			t.Errorf("acesso inválido ao WhatsApp devolveu Location %q", local)
		}
		exigirSemVazamento(t, corpo, proibidos...)
	}

	// users.phone é identificador de login, não contato de WhatsApp.
	resp = buscar(t, a.servidor, caminhoDoMembro("atleta", semContato.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	ficha := decodificarCorpo[fichaDoAtleta](t, decodificarCorpo[fichaCrua](t, corpoDaResposta(t, resp)).Membro)
	if ficha.TemWhatsapp {
		t.Error("has_whatsapp_contact = true usando users.phone; o contato deve vir de contact_phone")
	}
	exigirNaoEncontradoDoWhatsapp(t, caminhoDoWhatsapp(semContato.ID), "5511999990002")

	// Remover o contato antes do clique: o botão some e o link anterior falha.
	resp = buscar(t, a.servidor, caminhoDoMembro("atleta", comContato.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	if !decodificarCorpo[fichaDoAtleta](t, decodificarCorpo[fichaCrua](t, corpoDaResposta(t, resp)).Membro).TemWhatsapp {
		t.Fatal("has_whatsapp_contact = false antes de remover o contato")
	}
	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET contact_phone = NULL, updated_at = now()
WHERE user_id = $1::uuid`, comContato.ID); err != nil {
		t.Fatalf("remover o contato da ficha: %v", err)
	}
	resp = buscar(t, a.servidor, caminhoDoMembro("atleta", comContato.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	if decodificarCorpo[fichaDoAtleta](t, decodificarCorpo[fichaCrua](t, corpoDaResposta(t, resp)).Membro).TemWhatsapp {
		t.Error("has_whatsapp_contact = true depois de remover contact_phone")
	}
	exigirNaoEncontradoDoWhatsapp(t, caminhoDoWhatsapp(comContato.ID), contato, "5511999990011")

	// Reclassificação entre a ficha e o clique.
	resp = buscar(t, a.servidor, caminhoDoMembro("atleta", reclassificavel.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	if !decodificarCorpo[fichaDoAtleta](t, decodificarCorpo[fichaCrua](t, corpoDaResposta(t, resp)).Membro).TemWhatsapp {
		t.Fatal("has_whatsapp_contact = false antes da reclassificação")
	}
	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET category_id = 'fem_comp', updated_at = now()
WHERE user_id = $1::uuid`, reclassificavel.ID); err != nil {
		t.Fatalf("reclassificar o membro: %v", err)
	}
	exigirNaoEncontradoDoWhatsapp(t, caminhoDoWhatsapp(reclassificavel.ID), "Atleta Reclassificável")
	exigirStatus(t, buscar(t, a.servidor, caminhoDoMembro("atleta", reclassificavel.ID), cookie), http.StatusNotFound)

	// Recusa depois da ficha: deixa de ser atleta ativo e o link falha.
	resp = buscar(t, a.servidor, caminhoDoMembro("atleta", recusavel.ID), cookie)
	exigirStatus(t, resp, http.StatusOK)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET status = 'rejected', updated_at = now()
WHERE id = $1::uuid`, recusavel.ID); err != nil {
		t.Fatalf("recusar o membro: %v", err)
	}
	exigirNaoEncontradoDoWhatsapp(t, caminhoDoWhatsapp(recusavel.ID), "Atleta Recusável")

	// Comissão não tem contato de WhatsApp. O caminho de comissão pode nem ser
	// uma rota registrada (o botão de A19 aponta só para atleta), então basta o
	// 404 sem redirecionamento; o corpo uniforme é exigido no recorte de atleta.
	resp = buscar(t, a.servidor, caminhoDoMembro("comissao", comissao)+"/whatsapp", cookie)
	exigirStatus(t, resp, http.StatusNotFound)
	if local := resp.Header.Get("Location"); local != "" {
		t.Errorf("WhatsApp de comissão devolveu Location %q", local)
	}
	exigirSemVazamento(t, corpoDaResposta(t, resp), "Comissão Sem WhatsApp")

	// Membro de outra categoria com contato continua invisível.
	contatoDeFora := "+5511999990044"
	fora := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000607",
		Email:     "clube.contato.fora@siena.invalid",
		Nome:      "Atleta de Fora Com Contato",
		Categoria: "fem_comp",
		Contato:   &contatoDeFora,
	})
	exigirNaoEncontradoDoWhatsapp(t, caminhoDoWhatsapp(fora.ID), "Atleta de Fora Com Contato", contatoDeFora)

	// Pendente com contato também não abre A19 nem o destino externo.
	pendente := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000608",
		Email:     "clube.contato.pendente@siena.invalid",
		Nome:      "Atleta Pendente Com Contato",
		Categoria: "masc_comp",
		Status:    "pending_approval",
		Contato:   &contato,
	})
	exigirNaoEncontradoDoWhatsapp(t, caminhoDoWhatsapp(pendente.ID), "Atleta Pendente Com Contato")
}

// TestClubeSessaoAusenteOuSemPapel cobre a autorização das três leituras:
// 401 sem sessão, cookie forjado ou versão obsoleta; 403 para pendente,
// recusado, coach e admin.
func TestClubeSessaoAusenteOuSemPapel(t *testing.T) {
	a := novoAmbienteDoClube(t)

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas sintéticas: %v", err)
	}

	alvo := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000701",
		Email:     "clube.sessao.alvo@siena.invalid",
		Nome:      "Alvo da Sessão",
		Categoria: "masc_comp",
	})
	pendente := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000702",
		Email:     "clube.sessao.pendente@siena.invalid",
		Nome:      "Pendente da Sessão",
		Categoria: "masc_comp",
		Status:    "pending_approval",
	})
	recusado := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000703",
		Email:     "clube.sessao.recusado@siena.invalid",
		Nome:      "Recusado da Sessão",
		Categoria: "masc_comp",
		Status:    "rejected",
	})
	revogado := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000704",
		Email:     "clube.sessao.revogado@siena.invalid",
		Nome:      "Revogado da Sessão",
		Categoria: "masc_comp",
	})

	coach := criarContaDeLogin(t, a.pool, "clube.sessao.coach@siena.invalid", "", "coach", "active", hash)
	admin := criarContaDeLogin(t, a.pool, "clube.sessao.admin@siena.invalid", "", "admin", "active", hash)

	cookieRevogado := a.abrirSessao(t, revogado)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, revogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética: %v", err)
	}

	caminhos := []string{
		caminhoDosMembrosDoClube,
		caminhoDoMembro("atleta", alvo.ID),
		caminhoDoWhatsapp(alvo.ID),
	}

	exigir := func(t *testing.T, cookie *http.Cookie, status int, codigo string) {
		t.Helper()
		for _, caminho := range caminhos {
			exigirErroDoCadastro(t, buscar(t, a.servidor, caminho, cookie), status, codigo)
		}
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

	// Controle: o atleta ativo da categoria abre a listagem.
	visitante := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000705",
		Email:     "clube.sessao.visitante@siena.invalid",
		Nome:      "Visitante Ativo",
		Categoria: "masc_comp",
	})
	exigirStatus(t, buscar(t, a.servidor, caminhoDosMembrosDoClube, a.abrirSessao(t, visitante)), http.StatusOK)
}

// TestClubeSemTelefoneNasCargas reúne a checagem explícita de privacidade: as
// cargas de A18/A19 e as respostas de erro não repetem o telefone em nenhum
// formato; só o redirecionamento pedido pelo botão o expõe, no Location.
func TestClubeSemTelefoneNasCargas(t *testing.T) {
	a := novoAmbienteDoClube(t)

	contato := "+5511999990011"
	email := "clube.privacidade.alvo@siena.invalid"
	telefoneDeLogin := "+5511999990001"
	alvo := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:              "00000000-0000-0000-0000-000000000801",
		Email:           email,
		Nome:            "Alvo da Privacidade",
		Categoria:       "masc_comp",
		TelefoneDeLogin: telefoneDeLogin,
		Contato:         &contato,
	})
	visitante := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		ID:        "00000000-0000-0000-0000-000000000802",
		Email:     "clube.privacidade.visitante@siena.invalid",
		Nome:      "Visitante da Privacidade",
		Categoria: "masc_comp",
	})
	comissao := criarVinculoDoClube(t, a.pool, "00000000-0000-0000-0000-000000000803", "masc_comp", "Comissão da Privacidade", "Técnica")
	cookie := a.abrirSessao(t, visitante)

	proibidos := []string{
		contato, "5511999990011", telefoneDeLogin, "5511999990001",
		email, "contact_phone", `"phone"`, `"email"`, "wa.me", "whatsapp_url",
	}

	casos := []struct {
		nome      string
		resp      *http.Response
		status    int
		proibidos []string
	}{
		{"listagem", buscar(t, a.servidor, caminhoDosMembrosDoClube, cookie), http.StatusOK, proibidos},
		{"ficha de atleta", buscar(t, a.servidor, caminhoDoMembro("atleta", alvo.ID), cookie), http.StatusOK, proibidos},
		{"ficha de comissão", buscar(t, a.servidor, caminhoDoMembro("comissao", comissao), cookie), http.StatusOK, proibidos},
		{"404 de membro inexistente", buscar(t, a.servidor, caminhoDoMembro("atleta", "00000000-0000-0000-0000-0000000008ff"), cookie), http.StatusNotFound, proibidos},
		{"401 sem sessão", buscar(t, a.servidor, caminhoDosMembrosDoClube, nil), http.StatusUnauthorized, proibidos},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirStatus(t, caso.resp, caso.status)
			exigirSemCache(t, caso.resp)
			exigirSemVazamento(t, corpoDaResposta(t, caso.resp), caso.proibidos...)
		})
	}

	// O único lugar com o número é o destino externo pedido explicitamente.
	resp := buscar(t, a.servidor, caminhoDoWhatsapp(alvo.ID), cookie)
	exigirStatus(t, resp, http.StatusFound)
	exigirSemCache(t, resp)
	if local := resp.Header.Get("Location"); local != "https://wa.me/5511999990011" {
		t.Errorf("Location = %q, quer https://wa.me/5511999990011", local)
	}
	if politica := resp.Header.Get("Referrer-Policy"); politica != "no-referrer" {
		t.Errorf("Referrer-Policy = %q, quer no-referrer", politica)
	}
}
