package httpapi_test

// Testes dos requisitos "Central e indicador de não lidas", "Persistência de
// leitura" e "Contrato de produção de avisos" (spec central-notificacoes) e da
// decisão D5 do design: a caixa é lida por destinatário, recortada pela
// categoria vigente do atleta, ordenada de forma estável por (created_at, id)
// e tem a leitura confirmada no PostgreSQL descartável do teste.
//
// O contrato mínimo usado aqui e esperado de 5.2 é:
//
//   - GET /api/notificacoes é montado no roteador real com sessão e atende as
//     duas telas de A21: o atleta ativo recebe só os avisos do próprio
//     destinatário na categoria vigente da ficha; o admin ativo recebe a
//     própria caixa pessoal, com ou sem categoria, e o category_id enviado
//     pelo cliente é ignorado (a seleção de B01 não redefine a caixa). Sem
//     sessão válida responde 401 "unauthorized"; atleta pendente, recusado,
//     coach e admin inativo recebem 403 "forbidden"; sessão revogada recebe
//     401. Todas as respostas usam Cache-Control: no-store.
//   - a consulta devolve 200 com
//     {"notifications":[{"id","type","title","body","created_at","read_at",
//     "destination"}],"next_cursor","latest_id","unread_count"}.
//     notifications chega como [] (nunca null) quando a caixa está vazia;
//     next_cursor e latest_id são null; unread_count é 0. latest_id é o id do
//     primeiro aviso da página e é null sem itens. read_at e destination são
//     null quando ausentes. source_event_key, recipient_user_id e category_id
//     não saem na carga. Um tipo sem destino disponível no app chega com
//     destination null e continua legível.
//   - a ordem é created_at DESC, id DESC. ?limit=N (1..50, padrão 20) limita a
//     página e ?cursor=<next_cursor> continua a partir da última posição da
//     página anterior, sem repetir nem pular avisos, inclusive com created_at
//     iguais. unread_count conta todo o escopo, inclusive fora da página.
//   - PATCH /api/notificacoes/{id}/ler marca como lido um aviso próprio e
//     responde 200 com {"unread_count"} recalculado no escopo. Repetir a
//     marcação responde 200 e preserva o read_at da primeira leitura. Aviso de
//     outra conta, de categoria anterior ou inexistente responde 404
//     "not_found" sem alterar a leitura.
//   - PATCH /api/notificacoes/ler-ate recebe {"id"} com um aviso próprio da
//     listagem como limite superior e marca somente os avisos até esse limite,
//     com read_at nulo; responde 200 com {"unread_count"}. Avisos mais recentes
//     que o limite continuam não lidos. Aviso fora do escopo responde 404.
//   - as duas mutações exigem Origin igual ao da web; origem ausente ou
//     diferente responde 403 "forbidden" sem tocar no read_at.
//   - a deduplicação dos produtores não é exercitada aqui: ela pertence ao
//     contrato interno de publicação coberto em
//     api/internal/notificacoes/publicacao_test.go, com Publicar e NovoAviso
//     que 5.2 implementará. Este arquivo cobre só as rotas HTTP da caixa; não
//     há API pública de criação.
//
// Os testes dependem do PostgreSQL descartável só para montar as fixtures e
// conferir a persistência. A rota, as contas e o catálogo são os reais do app.
// Foram escritos para compilar contra a base da Change 3 e falhar pelo
// comportamento ausente (404 do roteador e caixa não montada), sem importar
// um pacote de notificações que 5.2 ainda vai criar. Todos os dados são
// sintéticos.

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

const caminhoDaCaixa = "/api/notificacoes"

// caminhoDaLerAte marca em lote até o aviso informado no corpo.
const caminhoDaLerAte = caminhoDaCaixa + "/ler-ate"

// caminhoDoAvisoLido marca um aviso próprio como lido.
func caminhoDoAvisoLido(id string) string {
	return caminhoDaCaixa + "/" + id + "/ler"
}

// caminhoDaCaixaComLimite monta a leitura com o tamanho de página do cenário.
func caminhoDaCaixaComLimite(limite int) string {
	return caminhoDaCaixa + "?limit=" + strconv.Itoa(limite)
}

// avisoDaCaixa é a projeção de A21: texto, instante, estado de leitura e o
// destino interno quando o tipo tem um disponível. A chave do evento e o
// destinatário não saem na carga.
type avisoDaCaixa struct {
	ID       string  `json:"id"`
	Tipo     string  `json:"type"`
	Titulo   string  `json:"title"`
	Corpo    string  `json:"body"`
	CriadoEm string  `json:"created_at"`
	LidoEm   *string `json:"read_at"`
	Destino  *string `json:"destination"`
}

// caixaDeNotificacoes é o corpo de GET /api/notificacoes.
type caixaDeNotificacoes struct {
	Avisos      []avisoDaCaixa `json:"notifications"`
	Proximo     *string        `json:"next_cursor"`
	MaisRecente *string        `json:"latest_id"`
	NaoLidas    int            `json:"unread_count"`
}

// contagemDaCaixa é a resposta das duas mutações de leitura.
type contagemDaCaixa struct {
	NaoLidas int `json:"unread_count"`
}

// ambienteDaCaixa reúne o roteador real com sessão e o banco descartável. A
// rota de promoção é a única montada pelo harness, como nos demais testes.
type ambienteDaCaixa struct {
	servidor http.Handler
	pool     *pgxpool.Pool
}

func novoAmbienteDaCaixa(t *testing.T) *ambienteDaCaixa {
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

	return &ambienteDaCaixa{servidor: mux, pool: pool}
}

// abrirSessao promove a conta sintética pela mesma operação que o login e a
// conclusão do cadastro usam.
func (a *ambienteDaCaixa) abrirSessao(t *testing.T, conta contaSintetica) *http.Cookie {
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

// hashDeSenhaDaCaixa evita repetir o cálculo do hash nas contas de admin e de
// coach, que não têm ficha de atleta.
func hashDeSenhaDaCaixa(t *testing.T) string {
	t.Helper()

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}
	return hash
}

// avisoSintetico descreve uma linha de notifications como o produtor interno
// deixaria no banco. Categoria vazia grava NULL (aviso administrativo sem
// recorte de categoria); LidoEm nil grava read_at NULL.
type avisoSintetico struct {
	Destinatario string
	Categoria    string
	Tipo         string
	Chave        string
	Titulo       string
	Corpo        string
	CriadoEm     time.Time
	LidoEm       *time.Time
}

// criarAviso grava a fixture direto na tabela real de 1.2 e devolve o id. A
// leitura é sempre confirmada pelo PostgreSQL além da resposta da API.
func criarAviso(t *testing.T, pool *pgxpool.Pool, aviso avisoSintetico) string {
	t.Helper()

	if aviso.Tipo == "" {
		aviso.Tipo = "training_reminder_24h"
	}
	if aviso.Corpo == "" {
		aviso.Corpo = "Corpo sintético do aviso"
	}
	var lidoEm any
	if aviso.LidoEm != nil {
		lidoEm = *aviso.LidoEm
	}

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO notifications (
  recipient_user_id, category_id, type, source_event_key, title, body, created_at, read_at
)
VALUES ($1::uuid, NULLIF($2, ''), $3, $4, $5, $6, $7, $8)
RETURNING id::text`,
		aviso.Destinatario, aviso.Categoria, aviso.Tipo, aviso.Chave,
		aviso.Titulo, aviso.Corpo, aviso.CriadoEm, lidoEm,
	).Scan(&id)
	if err != nil {
		t.Fatalf("criar o aviso sintético %q: %v", aviso.Titulo, err)
	}
	return id
}

// lerLeituraDoAviso devolve o read_at atual sem passar pela API.
func lerLeituraDoAviso(t *testing.T, pool *pgxpool.Pool, id string) sql.NullTime {
	t.Helper()

	var leitura sql.NullTime
	err := pool.QueryRow(t.Context(), `
SELECT read_at FROM notifications WHERE id = $1::uuid`, id).Scan(&leitura)
	if err != nil {
		t.Fatalf("consultar a leitura do aviso %q: %v", id, err)
	}
	return leitura
}

// totalDeAvisos conta as linhas da caixa inteira no banco de teste.
func totalDeAvisos(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM notifications`).Scan(&total); err != nil {
		t.Fatalf("contar os avisos do banco de teste: %v", err)
	}
	return total
}

// patchJSONComSessao envia as mutações de leitura com o mesmo formato do
// navegador: JSON, Origin do app e o cookie da sessão.
func patchJSONComSessao(t *testing.T, servidor http.Handler, caminho string, corpo any, origem string, cookie *http.Cookie) *http.Response {
	t.Helper()

	dados, err := json.Marshal(corpo)
	if err != nil {
		t.Fatalf("montar o corpo de %s: %v", caminho, err)
	}

	req := httptest.NewRequest(http.MethodPatch, caminho, bytes.NewReader(dados))
	req.Header.Set("Content-Type", "application/json")
	if origem != "" {
		req.Header.Set("Origin", origem)
	}
	return requisicao(t, servidor, req, cookie)
}

// exigirCaixaDaApi confere status, cache privado e decodifica a caixa,
// devolvendo também o corpo bruto para as checagens de vazamento.
func exigirCaixaDaApi(t *testing.T, resp *http.Response, status int) (caixaDeNotificacoes, []byte) {
	t.Helper()

	exigirStatus(t, resp, status)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[caixaDeNotificacoes](t, corpo), corpo
}

// exigirContagemDaCaixa confere o 200 da mutação e devolve a contagem.
func exigirContagemDaCaixa(t *testing.T, resp *http.Response) contagemDaCaixa {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	return decodificarCorpo[contagemDaCaixa](t, corpoDaResposta(t, resp))
}

// idsDosAvisos devolve os ids na ordem entregue pela API.
func idsDosAvisos(caixa caixaDeNotificacoes) []string {
	ids := make([]string, len(caixa.Avisos))
	for i, aviso := range caixa.Avisos {
		ids[i] = aviso.ID
	}
	return ids
}

// avisoParaOrdenar é a referência mínima para calcular a ordem esperada.
type avisoParaOrdenar struct {
	ID       string
	CriadoEm time.Time
}

// idsNaOrdemDaCaixa calcula created_at DESC, id DESC. O id canônico em
// hexadecimal compara na mesma ordem dos bytes do uuid no PostgreSQL.
func idsNaOrdemDaCaixa(avisos []avisoParaOrdenar) []string {
	ordenados := append([]avisoParaOrdenar(nil), avisos...)
	sort.Slice(ordenados, func(i, j int) bool {
		if !ordenados[i].CriadoEm.Equal(ordenados[j].CriadoEm) {
			return ordenados[i].CriadoEm.After(ordenados[j].CriadoEm)
		}
		return ordenados[i].ID > ordenados[j].ID
	})
	ids := make([]string, len(ordenados))
	for i, aviso := range ordenados {
		ids[i] = aviso.ID
	}
	return ids
}

// exigirSemVazamentoNaCaixa garante que ids e chaves de eventos fora do
// recorte, campos internos e dados de outra conta não aparecem no corpo.
func exigirSemVazamentoNaCaixa(t *testing.T, corpo []byte, proibidos ...string) {
	t.Helper()

	for _, proibido := range proibidos {
		if proibido != "" && bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a resposta da caixa expôs %q: %s", proibido, corpo)
		}
	}
}

// TestCaixaRotaDeLeituraNoRoteadorReal confere que a caixa existe no roteador
// com sessão e é de leitura: um POST responde 405 no mux. Antes de 5.2 o
// caminho é desconhecido e responde 404, que é a falha esperada da central
// ainda ausente. Este caso não depende do PostgreSQL de teste.
func TestCaixaRotaDeLeituraNoRoteadorReal(t *testing.T) {
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	exigirErroDoCadastro(t, buscar(t, servidor, caminhoDaCaixa, nil), http.StatusUnauthorized, "unauthorized")
	exigirStatus(t, enviar(t, servidor, caminhoDaCaixa, nil, "", nil), http.StatusMethodNotAllowed)
}

// TestCaixaInicialVazia cobre o cenário "Central inicial para atleta ou
// admin": a Change 3 abre a caixa vazia, sem evento gerado pela aplicação e
// sem indicador de pendência ou ação de marcar lidas.
func TestCaixaInicialVazia(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	if total := totalDeAvisos(t, a.pool); total != 0 {
		t.Fatalf("o banco recém-migrado tem %d avisos; a Change 3 abre a caixa vazia", total)
	}

	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.vazia.atleta@siena.invalid",
		Nome:      "Atleta da Caixa Vazia",
		Categoria: "masc_comp",
	})
	admin := criarContaDeLogin(t, a.pool, "caixa.vazia.admin@siena.invalid", "", "admin", "active", hashDeSenhaDaCaixa(t))

	casos := []struct {
		nome  string
		conta contaSintetica
	}{
		{"atleta ativo", atleta},
		{"admin ativo", admin},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			cookie := a.abrirSessao(t, caso.conta)
			caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, cookie), http.StatusOK)

			if caixa.Avisos == nil {
				t.Errorf("notifications = null, quer []")
			}
			if len(caixa.Avisos) != 0 {
				t.Errorf("a caixa inicial veio com %d avisos: %s", len(caixa.Avisos), corpo)
			}
			if caixa.NaoLidas != 0 {
				t.Errorf("unread_count = %d, quer 0", caixa.NaoLidas)
			}
			if caixa.Proximo != nil {
				t.Errorf("next_cursor = %q, quer null", *caixa.Proximo)
			}
			if caixa.MaisRecente != nil {
				t.Errorf("latest_id = %q, quer null", *caixa.MaisRecente)
			}
			if !bytes.Contains(corpo, []byte(`"notifications":[]`)) {
				t.Errorf("o corpo não trouxe a lista vazia: %s", corpo)
			}
			if bytes.Contains(corpo, []byte(`"notifications":null`)) {
				t.Errorf("a lista vazia veio como null: %s", corpo)
			}
		})
	}

	// A leitura das duas telas não cria evento nenhum.
	if total := totalDeAvisos(t, a.pool); total != 0 {
		t.Errorf("as leituras da caixa criaram %d avisos; a Change 3 não gera eventos", total)
	}
}

// TestCaixaSomenteDoDestinatarioECategoriaAtual cobre o cenário "Avisos por
// destinatário e categoria": a lista e a contagem incluem só os avisos da
// própria conta na categoria vigente da ficha, em ordem estável, sem expor o
// outro destinatário, a categoria anterior ou a chave do evento.
func TestCaixaSomenteDoDestinatarioECategoriaAtual(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.recorte.atleta@siena.invalid",
		Nome:      "Atleta Da Caixa",
		Categoria: "masc_comp",
	})
	outro := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.recorte.outro@siena.invalid",
		Nome:      "Outro Atleta",
		Categoria: "masc_comp",
	})
	admin := criarContaDeLogin(t, a.pool, "caixa.recorte.admin@siena.invalid", "", "admin", "active", hashDeSenhaDaCaixa(t))

	base := time.Date(2026, 12, 8, 9, 0, 0, 0, time.UTC)
	lidaEm := base.Add(30 * time.Minute)

	idLido := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "training_reminder_24h",
		Chave: "recorte-treino-lido", Titulo: "Treino de ontem", Corpo: "Treino já lido",
		CriadoEm: base, LidoEm: &lidaEm,
	})
	idNovo := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "league_stage_opened",
		Chave: "recorte-etapa-nova", Titulo: "Etapa aberta", Corpo: "Etapa da categoria",
		CriadoEm: base.Add(10 * time.Minute),
	})
	idOutro := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: outro.ID, Categoria: "masc_comp", Tipo: "training_reminder_24h",
		Chave: "recorte-outro-atleta", Titulo: "Treino do outro", Corpo: "Não é da sessão",
		CriadoEm: base.Add(20 * time.Minute),
	})
	idAntigo := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "fem_comp", Tipo: "charge_created",
		Chave: "recorte-categoria-antiga", Titulo: "Cobrança antiga", Corpo: "Categoria anterior",
		CriadoEm: base.Add(30 * time.Minute),
	})
	idAdmin := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: admin.ID, Categoria: "", Tipo: "admin_notice",
		Chave: "recorte-aviso-admin", Titulo: "Aviso do clube", Corpo: "Caixa do admin",
		CriadoEm: base.Add(40 * time.Minute),
	})

	cookie := a.abrirSessao(t, atleta)
	caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, cookie), http.StatusOK)

	if quer := []string{idNovo, idLido}; !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Errorf("ids = %v, quer %v (corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}
	if caixa.NaoLidas != 1 {
		t.Errorf("unread_count = %d, quer 1 (só o aviso novo)", caixa.NaoLidas)
	}
	if caixa.MaisRecente == nil || *caixa.MaisRecente != idNovo {
		t.Errorf("latest_id = %v, quer %q", caixa.MaisRecente, idNovo)
	}
	if caixa.Proximo != nil {
		t.Errorf("next_cursor = %q, quer null com a caixa inteira numa página", *caixa.Proximo)
	}
	if aviso := caixa.Avisos[1]; aviso.LidoEm == nil {
		t.Errorf("o aviso %q veio sem read_at", aviso.ID)
	}
	if aviso := caixa.Avisos[0]; aviso.LidoEm != nil {
		t.Errorf("o aviso %q veio com read_at %q; quer null", aviso.ID, *aviso.LidoEm)
	}
	for _, aviso := range caixa.Avisos {
		if aviso.Destino != nil {
			t.Errorf("destination do tipo %q = %q, quer null sem destino disponível", aviso.Tipo, *aviso.Destino)
		}
	}
	exigirSemVazamentoNaCaixa(t, corpo,
		idOutro, "recorte-outro-atleta", "Treino do outro",
		idAntigo, "recorte-categoria-antiga", "Cobrança antiga",
		idAdmin, "recorte-aviso-admin", "Aviso do clube",
		"source_event_key", "recipient_user_id", "category_id",
		atleta.ID, outro.ID, admin.ID,
	)

	// A categoria enviada pelo cliente não muda o recorte da sessão.
	caixaComCategoria, corpoComCategoria := exigirCaixaDaApi(t,
		buscar(t, a.servidor, caminhoDaCaixa+"?category_id=fem_comp", cookie), http.StatusOK)
	if quer := []string{idNovo, idLido}; !slices.Equal(idsDosAvisos(caixaComCategoria), quer) {
		t.Errorf("ids com category_id do cliente = %v, quer %v (corpo: %s)",
			idsDosAvisos(caixaComCategoria), quer, corpoComCategoria)
	}
	exigirSemVazamentoNaCaixa(t, corpoComCategoria, idAntigo, "Cobrança antiga")

	// Cada conta vê só a própria caixa; o aviso sem categoria é do admin.
	caixaDoOutro, corpoDoOutro := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, a.abrirSessao(t, outro)), http.StatusOK)
	if quer := []string{idOutro}; !slices.Equal(idsDosAvisos(caixaDoOutro), quer) {
		t.Errorf("ids do outro atleta = %v, quer %v (corpo: %s)", idsDosAvisos(caixaDoOutro), quer, corpoDoOutro)
	}
}

// TestCaixaCategoriaAntigaSaiDoRecorte confere que a reclassificação muda o
// recorte na leitura seguinte: o aviso da categoria anterior deixa de ser
// listado e deixa de poder ser marcado, sem alterar a leitura guardada.
func TestCaixaCategoriaAntigaSaiDoRecorte(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.reclassificada@siena.invalid",
		Nome:      "Atleta Reclassificada",
		Categoria: "masc_comp",
	})
	base := time.Date(2026, 12, 8, 11, 0, 0, 0, time.UTC)
	idAntigo := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "training_reminder_3h",
		Chave: "reclassificacao-aviso-antigo", Titulo: "Treino da categoria antiga",
		CriadoEm: base,
	})

	cookie := a.abrirSessao(t, atleta)
	caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, cookie), http.StatusOK)
	if quer := []string{idAntigo}; !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Fatalf("ids antes da reclassificação = %v, quer %v (corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}

	if _, err := a.pool.Exec(t.Context(), `
UPDATE athlete_profiles
SET category_id = 'fem_base', updated_at = now()
WHERE user_id = $1::uuid`, atleta.ID); err != nil {
		t.Fatalf("reclassificar a ficha sintética: %v", err)
	}

	caixa, corpo = exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, cookie), http.StatusOK)
	if len(caixa.Avisos) != 0 || caixa.NaoLidas != 0 {
		t.Errorf("depois da reclassificação a caixa = %+v, quer vazia (corpo: %s)", caixa, corpo)
	}

	// Aviso da categoria anterior não pode ser marcado nem pelo id próprio.
	exigirErroDoCadastro(t,
		patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idAntigo), nil, origemDaWeb, cookie),
		http.StatusNotFound, "not_found")
	exigirErroDoCadastro(t,
		patchJSONComSessao(t, a.servidor, caminhoDaLerAte, map[string]string{"id": idAntigo}, origemDaWeb, cookie),
		http.StatusNotFound, "not_found")
	if leitura := lerLeituraDoAviso(t, a.pool, idAntigo); leitura.Valid {
		t.Errorf("read_at do aviso da categoria antiga = %v; a tentativa não podia gravar", leitura.Time)
	}

	idNovo := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "fem_base", Tipo: "training_reminder_24h",
		Chave: "reclassificacao-aviso-novo", Titulo: "Treino da categoria atual",
		CriadoEm: base.Add(10 * time.Minute),
	})
	caixa, corpo = exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, cookie), http.StatusOK)
	if quer := []string{idNovo}; !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Errorf("ids depois da nova categoria = %v, quer %v (corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}
}

// TestCaixaPaginacaoEstavel cobre o cursor (created_at, id): a sequência de
// páginas não repete nem pula avisos, inclusive com created_at iguais, e a
// contagem de não lidas considera todo o escopo, não só a página.
func TestCaixaPaginacaoEstavel(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.paginacao@siena.invalid",
		Nome:      "Atleta Da Paginação",
		Categoria: "fem_comp",
	})
	base := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)

	// Duas duplas compartilham o instante para exercitar o desempate pelo id.
	definicoes := []struct {
		chave  string
		titulo string
		em     time.Time
	}{
		{"pagina-1", "Aviso 1", base.Add(5 * time.Minute)},
		{"pagina-2", "Aviso 2", base.Add(4 * time.Minute)},
		{"pagina-3", "Aviso 3", base.Add(4 * time.Minute)},
		{"pagina-4", "Aviso 4", base.Add(3 * time.Minute)},
		{"pagina-5", "Aviso 5", base.Add(2 * time.Minute)},
		{"pagina-6", "Aviso 6", base.Add(1 * time.Minute)},
	}
	referencias := make([]avisoParaOrdenar, 0, len(definicoes))
	for _, definicao := range definicoes {
		id := criarAviso(t, a.pool, avisoSintetico{
			Destinatario: atleta.ID, Categoria: "fem_comp", Tipo: "agenda_event",
			Chave: definicao.chave, Titulo: definicao.titulo, CriadoEm: definicao.em,
		})
		referencias = append(referencias, avisoParaOrdenar{ID: id, CriadoEm: definicao.em})
	}
	esperados := idsNaOrdemDaCaixa(referencias)

	cookie := a.abrirSessao(t, atleta)
	caminho := caminhoDaCaixaComLimite(2)
	obtidos := make([]string, 0, len(esperados))
	for pagina := 0; pagina < 10; pagina++ {
		caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminho, cookie), http.StatusOK)

		if len(caixa.Avisos) > 2 {
			t.Errorf("página %d trouxe %d avisos com limit=2 (corpo: %s)", pagina, len(caixa.Avisos), corpo)
		}
		if caixa.NaoLidas != len(definicoes) {
			t.Errorf("página %d: unread_count = %d, quer %d (o escopo inteiro)",
				pagina, caixa.NaoLidas, len(definicoes))
		}
		// A referência para leitura em lote é o aviso mais recente da
		// listagem carregada; na primeira página ele é o topo da caixa.
		if pagina == 0 && len(caixa.Avisos) > 0 {
			if caixa.MaisRecente == nil || *caixa.MaisRecente != caixa.Avisos[0].ID {
				t.Errorf("latest_id da primeira página = %v, quer o primeiro aviso %q",
					caixa.MaisRecente, caixa.Avisos[0].ID)
			}
		}
		obtidos = append(obtidos, idsDosAvisos(caixa)...)

		if caixa.Proximo == nil {
			break
		}
		caminho = caminhoDaCaixaComLimite(2) + "&cursor=" + url.QueryEscape(*caixa.Proximo)
		if pagina == 9 {
			t.Fatal("a paginação não terminou em dez páginas")
		}
	}

	if !slices.Equal(obtidos, esperados) {
		t.Errorf("ordem paginada = %v, quer %v (created_at DESC, id DESC sem repetir nem pular)", obtidos, esperados)
	}
}

// TestCaixaAvisoMaisRecenteConcorrente cobre "avisos posteriores ao limite da
// lista permanecem não lidos": marcar até o aviso mais recente da listagem
// carregada não alcança um aviso que chegou depois, de outra aba ou de outro
// pedido.
func TestCaixaAvisoMaisRecenteConcorrente(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.concorrente@siena.invalid",
		Nome:      "Atleta Da Concorrência",
		Categoria: "masc_base",
	})
	base := time.Date(2026, 12, 8, 13, 0, 0, 0, time.UTC)

	idAntigo := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_base", Tipo: "training_reminder_24h",
		Chave: "concorrente-antigo", Titulo: "Aviso antigo", CriadoEm: base,
	})
	idLimite := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_base", Tipo: "training_reminder_3h",
		Chave: "concorrente-limite", Titulo: "Aviso limite", CriadoEm: base.Add(time.Minute),
	})

	cookie := a.abrirSessao(t, atleta)
	caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixaComLimite(1), cookie), http.StatusOK)
	if quer := []string{idLimite}; !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Fatalf("ids da página carregada = %v, quer %v (corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}
	if caixa.NaoLidas != 2 {
		t.Fatalf("unread_count da página carregada = %d, quer 2", caixa.NaoLidas)
	}
	if caixa.MaisRecente == nil || *caixa.MaisRecente != idLimite {
		t.Fatalf("latest_id = %v, quer %q", caixa.MaisRecente, idLimite)
	}

	// O aviso mais recente chega depois da listagem carregada.
	idConcorrente := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_base", Tipo: "league_stage_opened",
		Chave: "concorrente-novo", Titulo: "Aviso que chegou depois", CriadoEm: base.Add(2 * time.Minute),
	})

	contagem := exigirContagemDaCaixa(t,
		patchJSONComSessao(t, a.servidor, caminhoDaLerAte, map[string]string{"id": *caixa.MaisRecente}, origemDaWeb, cookie))
	if contagem.NaoLidas != 1 {
		t.Errorf("unread_count depois de ler até o limite = %d, quer 1 (o aviso concorrente)", contagem.NaoLidas)
	}

	for _, id := range []string{idAntigo, idLimite} {
		if leitura := lerLeituraDoAviso(t, a.pool, id); !leitura.Valid {
			t.Errorf("read_at do aviso %q ficou nulo; devia estar lido", id)
		}
	}
	if leitura := lerLeituraDoAviso(t, a.pool, idConcorrente); leitura.Valid {
		t.Errorf("read_at do aviso concorrente = %v; avisos posteriores ao limite continuam não lidos", leitura.Time)
	}

	caixa, corpo = exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, cookie), http.StatusOK)
	if quer := []string{idConcorrente, idLimite, idAntigo}; !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Errorf("ids depois da leitura em lote = %v, quer %v (corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}
	if caixa.NaoLidas != 1 {
		t.Errorf("unread_count = %d, quer 1", caixa.NaoLidas)
	}
}

// TestCaixaMarcacaoDeLeituraPersiste cobre "Leitura persiste e atualiza o
// sino" e "Tentativa de marcar aviso alheio": a primeira data de leitura é
// preservada em repetições, a contagem é recalculada e a sessão em outra aba
// enxerga o mesmo estado.
func TestCaixaMarcacaoDeLeituraPersiste(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.leitura.atleta@siena.invalid",
		Nome:      "Atleta Da Leitura",
		Categoria: "fem_comp",
	})
	outro := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.leitura.outro@siena.invalid",
		Nome:      "Outro Atleta Da Leitura",
		Categoria: "fem_comp",
	})
	base := time.Date(2026, 12, 8, 14, 0, 0, 0, time.UTC)

	idAntigo := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "fem_comp", Tipo: "training_reminder_24h",
		Chave: "leitura-antigo", Titulo: "Aviso antigo", CriadoEm: base,
	})
	idRecente := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "fem_comp", Tipo: "training_reminder_3h",
		Chave: "leitura-recente", Titulo: "Aviso recente", CriadoEm: base.Add(time.Minute),
	})
	idAlheio := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: outro.ID, Categoria: "fem_comp", Tipo: "training_reminder_24h",
		Chave: "leitura-alheio", Titulo: "Aviso alheio", CriadoEm: base.Add(2 * time.Minute),
	})

	cookie := a.abrirSessao(t, atleta)

	contagem := exigirContagemDaCaixa(t,
		patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idRecente), nil, origemDaWeb, cookie))
	if contagem.NaoLidas != 1 {
		t.Errorf("unread_count depois de marcar um = %d, quer 1", contagem.NaoLidas)
	}
	primeiraLeitura := lerLeituraDoAviso(t, a.pool, idRecente)
	if !primeiraLeitura.Valid {
		t.Fatal("read_at ficou nulo depois de marcar o aviso como lido")
	}

	// Outra aba da mesma conta enxerga o estado persistido e a contagem nova.
	caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, a.abrirSessao(t, atleta)), http.StatusOK)
	if quer := []string{idRecente, idAntigo}; !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Errorf("ids na outra aba = %v, quer %v (corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}
	if caixa.NaoLidas != 1 {
		t.Errorf("unread_count na outra aba = %d, quer 1", caixa.NaoLidas)
	}
	if caixa.Avisos[0].LidoEm == nil {
		t.Errorf("o aviso %q veio sem read_at na releitura", idRecente)
	}

	// Repetir a marcação não muda a primeira data de leitura.
	contagem = exigirContagemDaCaixa(t,
		patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idRecente), nil, origemDaWeb, cookie))
	if contagem.NaoLidas != 1 {
		t.Errorf("unread_count na marcação repetida = %d, quer 1", contagem.NaoLidas)
	}
	segundaLeitura := lerLeituraDoAviso(t, a.pool, idRecente)
	if !segundaLeitura.Time.Equal(primeiraLeitura.Time) {
		t.Errorf("read_at mudou na repetição: %v, quer %v preservado", segundaLeitura.Time, primeiraLeitura.Time)
	}

	// Marcar a lista até o aviso mais recente alcança os anteriores.
	if caixa.MaisRecente == nil || *caixa.MaisRecente != idRecente {
		t.Fatalf("latest_id = %v, quer %q", caixa.MaisRecente, idRecente)
	}
	contagem = exigirContagemDaCaixa(t,
		patchJSONComSessao(t, a.servidor, caminhoDaLerAte, map[string]string{"id": *caixa.MaisRecente}, origemDaWeb, cookie))
	if contagem.NaoLidas != 0 {
		t.Errorf("unread_count depois de ler a lista = %d, quer 0", contagem.NaoLidas)
	}
	leituraDoAntigo := lerLeituraDoAviso(t, a.pool, idAntigo)
	if !leituraDoAntigo.Valid {
		t.Error("read_at do aviso anterior ficou nulo depois de ler a lista")
	}
	if leitura := lerLeituraDoAviso(t, a.pool, idRecente); !leitura.Time.Equal(primeiraLeitura.Time) {
		t.Errorf("read_at mudou no lote: %v, quer %v preservado", leitura.Time, primeiraLeitura.Time)
	}

	// Repetir o lote também preserva as datas já gravadas.
	exigirContagemDaCaixa(t,
		patchJSONComSessao(t, a.servidor, caminhoDaLerAte, map[string]string{"id": *caixa.MaisRecente}, origemDaWeb, cookie))
	if leitura := lerLeituraDoAviso(t, a.pool, idRecente); !leitura.Time.Equal(primeiraLeitura.Time) {
		t.Errorf("read_at mudou na repetição do lote: %v, quer %v preservado", leitura.Time, primeiraLeitura.Time)
	}
	if leitura := lerLeituraDoAviso(t, a.pool, idAntigo); !leitura.Time.Equal(leituraDoAntigo.Time) {
		t.Errorf("read_at do aviso anterior mudou na repetição do lote: %v, quer %v", leitura.Time, leituraDoAntigo.Time)
	}

	// Aviso de outra conta responde o mesmo 404, sem tocar na leitura alheia.
	exigirErroDoCadastro(t,
		patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idAlheio), nil, origemDaWeb, cookie),
		http.StatusNotFound, "not_found")
	if leitura := lerLeituraDoAviso(t, a.pool, idAlheio); leitura.Valid {
		t.Errorf("read_at do aviso alheio = %v; a outra conta não podia marcar", leitura.Time)
	}
	exigirErroDoCadastro(t,
		patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido("00000000-0000-0000-0000-000000000000"), nil, origemDaWeb, cookie),
		http.StatusNotFound, "not_found")

	// Origem ausente ou estranha não altera a leitura.
	idPendente := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "fem_comp", Tipo: "agenda_event",
		Chave: "leitura-pendente", Titulo: "Aviso pendente", CriadoEm: base.Add(3 * time.Minute),
	})
	for _, origem := range []string{"", "http://malicioso.invalid"} {
		resp := patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idPendente), nil, origem, cookie)
		exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
	}
	if leitura := lerLeituraDoAviso(t, a.pool, idPendente); leitura.Valid {
		t.Errorf("read_at do aviso pendente = %v; a origem inválida não podia gravar", leitura.Time)
	}
	caixa, _ = exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, cookie), http.StatusOK)
	if caixa.NaoLidas != 1 {
		t.Errorf("unread_count depois das origens inválidas = %d, quer 1", caixa.NaoLidas)
	}
}

// TestCaixaDoAdminEPessoal cobre o terceiro destinatário do cenário "Avisos
// por destinatário e categoria": o admin lê a própria caixa com ou sem
// categoria, a seleção de B01 não redefine a caixa e a conta de outro admin
// não aparece.
func TestCaixaDoAdminEPessoal(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	admin := criarContaDeLogin(t, a.pool, "caixa.admin@siena.invalid", "", "admin", "active", hashDeSenhaDaCaixa(t))
	outroAdmin := criarContaDeLogin(t, a.pool, "caixa.admin.outro@siena.invalid", "", "admin", "active", hashDeSenhaDaCaixa(t))
	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.admin.atleta@siena.invalid",
		Nome:      "Atleta Do Admin",
		Categoria: "masc_comp",
	})

	base := time.Date(2026, 12, 8, 15, 0, 0, 0, time.UTC)
	idSemCategoria := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: admin.ID, Categoria: "", Tipo: "admin_notice",
		Chave: "admin-sem-categoria", Titulo: "Aviso administrativo", CriadoEm: base,
	})
	idComCategoria := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: admin.ID, Categoria: "fem_base", Tipo: "league_stage_opened",
		Chave: "admin-com-categoria", Titulo: "Etapa da categoria", CriadoEm: base.Add(time.Minute),
	})
	idOutroAdmin := criarAviso(t, a.pool, avisoSintetico{
		Destinatario: outroAdmin.ID, Categoria: "", Tipo: "admin_notice",
		Chave: "admin-outro", Titulo: "Aviso do outro admin", CriadoEm: base.Add(2 * time.Minute),
	})
	_ = criarAviso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "training_reminder_24h",
		Chave: "admin-atleta", Titulo: "Aviso do atleta", CriadoEm: base.Add(3 * time.Minute),
	})

	cookie := a.abrirSessao(t, admin)
	quer := []string{idComCategoria, idSemCategoria}

	caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa+"?category_id=fem_base", cookie), http.StatusOK)
	if !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Errorf("ids do admin = %v, quer %v (corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}
	if caixa.NaoLidas != 2 {
		t.Errorf("unread_count do admin = %d, quer 2", caixa.NaoLidas)
	}
	exigirSemVazamentoNaCaixa(t, corpo, idOutroAdmin, "Aviso do outro admin", "Aviso do atleta")

	// Trocar a categoria da seleção não muda a caixa pessoal do admin.
	caixa, corpo = exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa+"?category_id=masc_comp", cookie), http.StatusOK)
	if !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Errorf("ids do admin com outra seleção = %v, quer %v (corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}

	// O admin também marca os próprios avisos.
	contagem := exigirContagemDaCaixa(t,
		patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idSemCategoria), nil, origemDaWeb, cookie))
	if contagem.NaoLidas != 1 {
		t.Errorf("unread_count do admin depois de marcar um = %d, quer 1", contagem.NaoLidas)
	}

	// Aviso de outro admin continua fora do escopo.
	exigirErroDoCadastro(t,
		patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idOutroAdmin), nil, origemDaWeb, cookie),
		http.StatusNotFound, "not_found")
	if leitura := lerLeituraDoAviso(t, a.pool, idOutroAdmin); leitura.Valid {
		t.Errorf("read_at do aviso do outro admin = %v; não podia ser marcado", leitura.Time)
	}
}

// TestCaixaSessaoAusenteOuInativa cobre a matriz de autorização das duas
// telas: 401 sem sessão ou com sessão revogada, 403 para pendente, recusado,
// coach e admin inativo, e 200 para atleta e admin ativos. A mutação sem a
// origem do app responde 403 antes de qualquer leitura; com a origem certa, a
// sessão decide 401/403.
func TestCaixaSessaoAusenteOuInativa(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	pendente := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.acesso.pendente@siena.invalid", Nome: "Atleta Pendente",
		Categoria: "masc_comp", Status: "pending_approval",
	})
	recusado := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.acesso.recusado@siena.invalid", Nome: "Atleta Recusado",
		Categoria: "fem_base", Status: "rejected",
	})
	hash := hashDeSenhaDaCaixa(t)
	coach := criarContaDeLogin(t, a.pool, "caixa.acesso.coach@siena.invalid", "", "coach", "active", hash)
	adminInativo := criarContaDeLogin(t, a.pool, "caixa.acesso.admin.inativo@siena.invalid", "", "admin", "pending_approval", hash)
	revogado := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.acesso.revogado@siena.invalid", Nome: "Atleta Revogado",
		Categoria: "masc_base",
	})
	ativo := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.acesso.ativo@siena.invalid", Nome: "Atleta Ativo",
		Categoria: "masc_comp",
	})
	adminAtivo := criarContaDeLogin(t, a.pool, "caixa.acesso.admin@siena.invalid", "", "admin", "active", hash)

	cookieRevogado := a.abrirSessao(t, revogado)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, revogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética: %v", err)
	}
	cookieCoach := a.abrirSessao(t, coach)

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
		{"coach ativo", cookieCoach, http.StatusForbidden, "forbidden"},
		{"admin inativo", a.abrirSessao(t, adminInativo), http.StatusForbidden, "forbidden"},
		{"sessão revogada", cookieRevogado, http.StatusUnauthorized, "unauthorized"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDoCadastro(t, buscar(t, a.servidor, caminhoDaCaixa, caso.cookie), caso.status, caso.codigo)
		})
	}

	// Atleta e admin ativos atravessam a mesma leitura com a caixa vazia.
	for nome, conta := range map[string]contaSintetica{"atleta ativo": ativo, "admin ativo": adminAtivo} {
		t.Run(nome+" na caixa", func(t *testing.T) {
			exigirStatus(t, buscar(t, a.servidor, caminhoDaCaixa, a.abrirSessao(t, conta)), http.StatusOK)
		})
	}

	// Mutações: a origem é checada antes da sessão, como nas demais rotas.
	idInexistente := "00000000-0000-0000-0000-000000000001"
	casosDeOrigem := []struct {
		nome   string
		origem string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem origem com sessão válida", "", a.abrirSessao(t, ativo), http.StatusForbidden, "forbidden"},
		{"origem estranha com sessão válida", "http://malicioso.invalid", a.abrirSessao(t, ativo), http.StatusForbidden, "forbidden"},
		{"sem sessão com origem válida", origemDaWeb, nil, http.StatusUnauthorized, "unauthorized"},
		{"coach com origem válida", origemDaWeb, cookieCoach, http.StatusForbidden, "forbidden"},
	}
	for _, caso := range casosDeOrigem {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDoCadastro(t,
				patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idInexistente), nil, caso.origem, caso.cookie),
				caso.status, caso.codigo)
		})
	}
}

// exigirCookieEncerrado confere que o SCS mandou o navegador apagar o cookie da
// sessão revogada, como no encerramento do fluxo existente.
func exigirCookieEncerrado(t *testing.T, resp *http.Response) {
	t.Helper()

	cookie := cookieDaResposta(t, resp, nomeDoCookie)
	if cookie == nil {
		t.Fatalf("resposta sem Set-Cookie %q para encerrar a sessão revogada", nomeDoCookie)
	}
	if cookie.Value != "" || cookie.MaxAge >= 0 {
		t.Errorf("cookie %q = %q (Max-Age %d); quer valor vazio e expiração",
			cookie.Name, cookie.Value, cookie.MaxAge)
	}
	if cookie.Expires.IsZero() || !cookie.Expires.Before(time.Now()) {
		t.Errorf("Expires do cookie encerrado = %v; quer um instante no passado", cookie.Expires)
	}
}

// TestCaixaEntradaInvalidaNaoVenceAutorizacao cobre a ordem das três rotas da
// caixa: papel, status e versão são decididos antes de limit, cursor, corpo ou
// identificador. Uma sessão sem acesso recebe o mesmo 401/403 com entrada
// inválida; atleta e admin ativos mantêm os códigos existentes (400/404).
func TestCaixaEntradaInvalidaNaoVenceAutorizacao(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	pendente := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.invalida.pendente@siena.invalid", Nome: "Atleta Pendente da Entrada",
		Categoria: "masc_comp", Status: "pending_approval",
	})
	recusado := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.invalida.recusado@siena.invalid", Nome: "Atleta Recusado da Entrada",
		Categoria: "fem_base", Status: "rejected",
	})
	hash := hashDeSenhaDaCaixa(t)
	coach := criarContaDeLogin(t, a.pool, "caixa.invalida.coach@siena.invalid", "", "coach", "active", hash)
	adminInativo := criarContaDeLogin(t, a.pool, "caixa.invalida.admin.inativo@siena.invalid", "", "admin", "pending_approval", hash)
	revogado := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.invalida.revogado@siena.invalid", Nome: "Atleta Revogado da Entrada",
		Categoria: "masc_base",
	})
	ativo := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.invalida.ativo@siena.invalid", Nome: "Atleta Ativo da Entrada",
		Categoria: "masc_comp",
	})
	adminAtivo := criarContaDeLogin(t, a.pool, "caixa.invalida.admin@siena.invalid", "", "admin", "active", hash)

	cookieRevogado := a.abrirSessao(t, revogado)
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, revogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética: %v", err)
	}
	cookieCoach := a.abrirSessao(t, coach)

	idInexistente := "00000000-0000-0000-0000-000000000001"
	entradas := []struct {
		nome        string
		statusAtivo int
		codigoAtivo string
		enviar      func(*http.Cookie) *http.Response
	}{
		{
			nome: "limit zero", statusAtivo: http.StatusBadRequest, codigoAtivo: "invalid_request",
			enviar: func(cookie *http.Cookie) *http.Response {
				return buscar(t, a.servidor, caminhoDaCaixa+"?limit=0", cookie)
			},
		},
		{
			nome: "limit acima do máximo", statusAtivo: http.StatusBadRequest, codigoAtivo: "invalid_request",
			enviar: func(cookie *http.Cookie) *http.Response {
				return buscar(t, a.servidor, caminhoDaCaixa+"?limit=51", cookie)
			},
		},
		{
			nome: "cursor malformado", statusAtivo: http.StatusBadRequest, codigoAtivo: "invalid_request",
			enviar: func(cookie *http.Cookie) *http.Response {
				return buscar(t, a.servidor, caminhoDaCaixa+"?cursor=nao-e-cursor", cookie)
			},
		},
		{
			nome: "identificador do aviso malformado", statusAtivo: http.StatusNotFound, codigoAtivo: "not_found",
			enviar: func(cookie *http.Cookie) *http.Response {
				return patchJSONComSessao(t, a.servidor, caminhoDaCaixa+"/nao-e-uuid/ler", nil, origemDaWeb, cookie)
			},
		},
		{
			nome: "aviso inexistente", statusAtivo: http.StatusNotFound, codigoAtivo: "not_found",
			enviar: func(cookie *http.Cookie) *http.Response {
				return patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idInexistente), nil, origemDaWeb, cookie)
			},
		},
		{
			nome: "lote sem identificador", statusAtivo: http.StatusBadRequest, codigoAtivo: "invalid_request",
			enviar: func(cookie *http.Cookie) *http.Response {
				return patchJSONComSessao(t, a.servidor, caminhoDaLerAte, map[string]string{"id": ""}, origemDaWeb, cookie)
			},
		},
		{
			nome: "lote com corpo malformado", statusAtivo: http.StatusBadRequest, codigoAtivo: "invalid_request",
			enviar: func(cookie *http.Cookie) *http.Response {
				return patchearCru(t, a.servidor, caminhoDaLerAte, []byte("{"), origemDaWeb, cookie)
			},
		},
	}

	acessos := []struct {
		nome   string
		cookie *http.Cookie
		status int
		codigo string
	}{
		{"sem sessão", nil, http.StatusUnauthorized, "unauthorized"},
		{"cookie forjado", &http.Cookie{Name: nomeDoCookie, Value: "token-forjado"}, http.StatusUnauthorized, "unauthorized"},
		{"atleta pendente", a.abrirSessao(t, pendente), http.StatusForbidden, "forbidden"},
		{"atleta recusado", a.abrirSessao(t, recusado), http.StatusForbidden, "forbidden"},
		{"coach ativo", cookieCoach, http.StatusForbidden, "forbidden"},
		{"admin inativo", a.abrirSessao(t, adminInativo), http.StatusForbidden, "forbidden"},
		{"sessão revogada", cookieRevogado, http.StatusUnauthorized, "unauthorized"},
	}
	for _, entrada := range entradas {
		t.Run(entrada.nome+" sem acesso", func(t *testing.T) {
			for _, acesso := range acessos {
				t.Run(acesso.nome, func(t *testing.T) {
					exigirErroDoCadastro(t, entrada.enviar(acesso.cookie), acesso.status, acesso.codigo)
				})
			}
		})
	}

	for nome, conta := range map[string]contaSintetica{"atleta ativo": ativo, "admin ativo": adminAtivo} {
		conta := conta
		t.Run(nome+" mantém os códigos da entrada inválida", func(t *testing.T) {
			cookie := a.abrirSessao(t, conta)
			for _, entrada := range entradas {
				t.Run(entrada.nome, func(t *testing.T) {
					exigirErroDoCadastro(t, entrada.enviar(cookie), entrada.statusAtivo, entrada.codigoAtivo)
				})
			}
		})
	}
}

// TestCaixaSessaoRevogadaEncerraCookie cobre o encerramento da sessão atual nas
// três rotas: a versão avançada depois da promoção responde 401 e o SCS expira
// o cookie, como no logout. A negativa de papel (403) preserva a sessão.
func TestCaixaSessaoRevogadaEncerraCookie(t *testing.T) {
	a := novoAmbienteDaCaixa(t)
	idInexistente := "00000000-0000-0000-0000-000000000002"

	rotas := []struct {
		nome   string
		enviar func(*http.Cookie) *http.Response
	}{
		{
			nome: "leitura",
			enviar: func(cookie *http.Cookie) *http.Response {
				return buscar(t, a.servidor, caminhoDaCaixa, cookie)
			},
		},
		{
			nome: "marcar aviso",
			enviar: func(cookie *http.Cookie) *http.Response {
				return patchJSONComSessao(t, a.servidor, caminhoDoAvisoLido(idInexistente), nil, origemDaWeb, cookie)
			},
		},
		{
			nome: "marcar em lote",
			enviar: func(cookie *http.Cookie) *http.Response {
				return patchJSONComSessao(t, a.servidor, caminhoDaLerAte, map[string]string{"id": idInexistente}, origemDaWeb, cookie)
			},
		},
	}
	for indice, rota := range rotas {
		t.Run(rota.nome, func(t *testing.T) {
			conta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
				Email:     "caixa.cookie.revogado." + strconv.Itoa(indice) + "@siena.invalid",
				Nome:      "Atleta do Cookie Revogado",
				Categoria: "masc_base",
			})
			cookie := a.abrirSessao(t, conta)
			if _, err := a.pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, conta.ID); err != nil {
				t.Fatalf("revogar a sessão sintética: %v", err)
			}

			resp := rota.enviar(cookie)
			exigirErroDoCadastro(t, resp, http.StatusUnauthorized, "unauthorized")
			exigirCookieEncerrado(t, resp)
		})
	}

	t.Run("papel sem acesso mantém a sessão", func(t *testing.T) {
		pendente := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
			Email: "caixa.cookie.pendente@siena.invalid", Nome: "Atleta Pendente do Cookie",
			Categoria: "fem_base", Status: "pending_approval",
		})
		cookie := a.abrirSessao(t, pendente)

		resp := buscar(t, a.servidor, caminhoDaCaixa, cookie)
		exigirErroDoCadastro(t, resp, http.StatusForbidden, "forbidden")
		if encerrado := cookieDaResposta(t, resp, nomeDoCookie); encerrado != nil && encerrado.MaxAge < 0 {
			t.Errorf("403 de papel encerrou o cookie %q; só a revogação encerra a sessão atual", nomeDoCookie)
		}
	})
}

// esperarRevalidacaoBloqueada espera a revalidação transacional da mutação
// ficar presa no lock da conta que o teste segura. Assim a revogação acontece
// depois do primeiro gate e antes da leitura protegida do serviço. A transação
// do teste fica ociosa com o lock e a única espera possível no banco do cenário
// é o FOR SHARE da mutação.
func esperarRevalidacaoBloqueada(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	prazo := time.Now().Add(10 * time.Second)
	for time.Now().Before(prazo) {
		var bloqueadas int
		err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM pg_stat_activity
WHERE datname = current_database()
  AND pid <> pg_backend_pid()
  AND wait_event_type = 'Lock'`).Scan(&bloqueadas)
		if err != nil {
			t.Fatalf("consultar a espera pelo lock da conta: %v", err)
		}
		if bloqueadas > 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("a revalidação transacional da caixa não chegou a esperar o lock da conta")
}

// TestCaixaRevogacaoNaRevalidacaoConcorrente cobre a revogação que acontece
// depois da autorização do handler e antes do FOR SHARE do serviço: a mutação
// responde 401 e encerra a sessão atual, expirando o cookie.
func TestCaixaRevogacaoNaRevalidacaoConcorrente(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email: "caixa.cookie.concorrente@siena.invalid", Nome: "Atleta da Revalidação",
		Categoria: "masc_base",
	})
	cookie := a.abrirSessao(t, atleta)

	conexao, err := a.pool.Acquire(t.Context())
	if err != nil {
		t.Fatalf("adquirir a conexão que segura a conta: %v", err)
	}
	defer conexao.Release()

	transacao, err := conexao.Begin(t.Context())
	if err != nil {
		t.Fatalf("abrir a transação que segura a conta: %v", err)
	}
	defer func() { _ = transacao.Rollback(t.Context()) }()

	var segurada int
	if err := transacao.QueryRow(t.Context(), `
SELECT 1 FROM users WHERE id = $1::uuid FOR UPDATE`, atleta.ID).Scan(&segurada); err != nil {
		t.Fatalf("segurar a conta para a revogação concorrente: %v", err)
	}

	respostas := make(chan *http.Response, 1)
	go func() {
		respostas <- patchJSONComSessao(t, a.servidor, caminhoDaLerAte,
			map[string]string{"id": "00000000-0000-0000-0000-000000000003"}, origemDaWeb, cookie)
	}()

	// O primeiro gate lê a versão antiga sem bloquear; a mutação para no FOR
	// SHARE da revalidação. A versão avança e é confirmada sob o mesmo lock.
	esperarRevalidacaoBloqueada(t, a.pool)
	if _, err := transacao.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, atleta.ID); err != nil {
		t.Fatalf("revogar a sessão sob o lock: %v", err)
	}
	if err := transacao.Commit(t.Context()); err != nil {
		t.Fatalf("confirmar a revogação concorrente: %v", err)
	}

	resp := <-respostas
	exigirErroDoCadastro(t, resp, http.StatusUnauthorized, "unauthorized")
	exigirCookieEncerrado(t, resp)
}

// criarAvisoComRecurso grava o aviso com o resource_id do módulo produtor, que
// a central usa para montar o destino interno de treino. Recurso vazio grava
// NULL, como um aviso de aprovação ou um produtor antigo.
func criarAvisoComRecurso(t *testing.T, pool *pgxpool.Pool, aviso avisoSintetico, recurso string) string {
	t.Helper()

	if aviso.Tipo == "" {
		aviso.Tipo = "training_reminder_24h"
	}
	if aviso.Corpo == "" {
		aviso.Corpo = "Corpo sintético do aviso"
	}
	var lidoEm any
	if aviso.LidoEm != nil {
		lidoEm = *aviso.LidoEm
	}

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO notifications (
  recipient_user_id, category_id, type, source_event_key, resource_id, title, body, created_at, read_at
)
VALUES ($1::uuid, NULLIF($2, ''), $3, $4, NULLIF($5, ''), $6, $7, $8, $9)
RETURNING id::text`,
		aviso.Destinatario, aviso.Categoria, aviso.Tipo, aviso.Chave, recurso,
		aviso.Titulo, aviso.Corpo, aviso.CriadoEm, lidoEm,
	).Scan(&id)
	if err != nil {
		t.Fatalf("criar o aviso sintético com recurso %q: %v", aviso.Titulo, err)
	}
	return id
}

// TestCaixaResolveDestinosDeTreinoEAprovacao cobre o cenário "Aviso de treino
// ou de aprovação disponível" da spec central-notificacoes: o lembrete de 24h e
// o de 5h apontam para a sessão referenciada em /treino e a aprovação aponta
// para /inicio. Um tipo sem destino conhecido, um lembrete sem recurso e um
// recurso fora do formato de UUID continuam legíveis sem link quebrado. O
// resource_id é interno e não sai na carga de A21.
func TestCaixaResolveDestinosDeTreinoEAprovacao(t *testing.T) {
	a := novoAmbienteDaCaixa(t)

	atleta := criarAtletaDoClube(t, a.pool, opcoesDoAtleta{
		Email:     "caixa.destinos@siena.invalid",
		Nome:      "Atleta Dos Destinos",
		Categoria: "masc_comp",
	})
	base := time.Date(2026, 12, 8, 18, 0, 0, 0, time.UTC)
	treino24 := "11111111-1111-4111-8111-111111111111"
	treino5 := "22222222-2222-4222-8222-222222222222"

	id24 := criarAvisoComRecurso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "training_reminder_24h",
		Chave: "destino-treino-24h", Titulo: "Treino em 24 horas", CriadoEm: base,
	}, treino24)
	id5 := criarAvisoComRecurso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "training_reminder_5h",
		Chave: "destino-treino-5h", Titulo: "Treino em 5 horas", CriadoEm: base.Add(time.Minute),
	}, treino5)
	idAprovacao := criarAvisoComRecurso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "registration_approved",
		Chave: "destino-aprovacao", Titulo: "Cadastro aprovado", CriadoEm: base.Add(2 * time.Minute),
	}, "")
	idSemRecurso := criarAvisoComRecurso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "training_reminder_24h",
		Chave: "destino-sem-recurso", Titulo: "Lembrete sem recurso", CriadoEm: base.Add(3 * time.Minute),
	}, "")
	idRecursoInvalido := criarAvisoComRecurso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "training_reminder_24h",
		Chave: "destino-recurso-invalido", Titulo: "Lembrete com recurso inválido", CriadoEm: base.Add(4 * time.Minute),
	}, "treino?id=fora")
	idDesconhecido := criarAvisoComRecurso(t, a.pool, avisoSintetico{
		Destinatario: atleta.ID, Categoria: "masc_comp", Tipo: "league_stage_opened",
		Chave: "destino-desconhecido", Titulo: "Etapa aberta", CriadoEm: base.Add(5 * time.Minute),
	}, treino24)

	cookie := a.abrirSessao(t, atleta)
	caixa, corpo := exigirCaixaDaApi(t, buscar(t, a.servidor, caminhoDaCaixa, cookie), http.StatusOK)

	quer := []string{idDesconhecido, idRecursoInvalido, idSemRecurso, idAprovacao, id5, id24}
	if !slices.Equal(idsDosAvisos(caixa), quer) {
		t.Fatalf("ids = %v, quer %v (created_at DESC, id DESC; corpo: %s)", idsDosAvisos(caixa), quer, corpo)
	}

	destinos := make(map[string]string, len(caixa.Avisos))
	semDestino := make(map[string]bool, len(caixa.Avisos))
	for _, aviso := range caixa.Avisos {
		if aviso.Destino == nil {
			semDestino[aviso.ID] = true
			continue
		}
		destinos[aviso.ID] = *aviso.Destino
	}

	if destino := destinos[id24]; destino != "/treino?treino="+treino24 {
		t.Errorf("destination do lembrete de 24h = %q, quer a sessão %q", destino, "/treino?treino="+treino24)
	}
	if destino := destinos[id5]; destino != "/treino?treino="+treino5 {
		t.Errorf("destination do lembrete de 5h = %q, quer a sessão %q", destino, "/treino?treino="+treino5)
	}
	if destino := destinos[idAprovacao]; destino != "/inicio" {
		t.Errorf("destination da aprovação = %q, quer /inicio", destino)
	}
	for _, id := range []string{idSemRecurso, idRecursoInvalido, idDesconhecido} {
		if !semDestino[id] {
			t.Errorf("aviso %q veio com destino %q; sem recurso válido ou sem rota conhecida o destino deve ser null",
				id, destinos[id])
		}
	}

	// O recurso é interno: o aviso expõe só o destino resolvido.
	if bytes.Contains(corpo, []byte(`"resource_id"`)) {
		t.Errorf("a resposta da caixa expôs resource_id: %s", corpo)
	}
	if bytes.Contains(corpo, []byte("treino?id=fora")) {
		t.Errorf("a resposta da caixa expôs o recurso inválido: %s", corpo)
	}
}
