package httpapi_test

// Testes do cadastro e da edição de sessões de treino (tarefa 2.1), com foco
// nos cenários da spec: série semanal com limite inclusivo, atomização da
// série, repetição da mesma solicitação, conflito de revisão e categoria fixa.
// A falha da segunda ocorrência é forçada por um trigger de fixture no
// PostgreSQL descartável, sem qualquer mudança na API de produção.

import (
	"bytes"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestTreinosContratoCadastroAvulso(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "treinos.cadastro.admin@siena.invalid", "admin", "active")
	cookie := a.abrirSessao(t, admin)

	inicio := quintaDoTreino(t, 2)
	fim := time.Date(inicio.Year(), inicio.Month(), inicio.Day(), 21, 0, 0, 0, fusoDoClube)
	observacoes := "Levar uniforme azul"

	pedido := escritaDeTreino{
		Categoria:   "fem_base",
		Titulo:      "Treino de Quinta",
		Data:        dataCivil(inicio),
		HoraInicio:  horaCivil(inicio),
		HoraFim:     horaCivil(fim),
		Local:       "Ginásio Principal",
		Observacoes: observacoes,
	}

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDosTreinosDoAdmin, pedido, origemDaWeb, cookie,
		map[string]string{"Idempotency-Key": "cadastro-avulso-valido"})
	treinos, corpo := exigirCriacaoDeTreinos(t, resp)
	if len(treinos) != 1 {
		t.Fatalf("criação devolveu %d treino(s), quer 1: %s", len(treinos), corpo)
	}

	criado := treinos[0]
	exigirUUIDDeTreino(t, criado.ID)
	if criado.Categoria != "fem_base" {
		t.Errorf("categoria = %q, quer %q", criado.Categoria, "fem_base")
	}
	if criado.Titulo != pedido.Titulo {
		t.Errorf("titulo = %q, quer %q", criado.Titulo, pedido.Titulo)
	}
	if criado.Local != pedido.Local {
		t.Errorf("local = %q, quer %q", criado.Local, pedido.Local)
	}
	if criado.Observacoes != observacoes {
		t.Errorf("observacoes = %q, quer %q", criado.Observacoes, observacoes)
	}
	if criado.Revisao != 1 {
		t.Errorf("revisao = %d, quer 1", criado.Revisao)
	}
	exigirInstanteDoTreino(t, "inicio", criado.Inicio, inicio.UTC())
	if criado.Fim == nil {
		t.Fatalf("fim veio null, quer %s", fim.UTC().Format(time.RFC3339))
	}
	exigirInstanteDoTreino(t, "fim", *criado.Fim, fim.UTC())

	var (
		categoriaBanco string
		inicioBanco    time.Time
		fimBanco       time.Time
		notasBanco     *string
		revisaoBanco   int
	)
	if err := a.pool.QueryRow(t.Context(), `
SELECT category_id, starts_at, ends_at, notes, revision
FROM training_sessions
WHERE id = $1::uuid`, criado.ID).Scan(&categoriaBanco, &inicioBanco, &fimBanco, &notasBanco, &revisaoBanco); err != nil {
		t.Fatalf("consultar a sessão criada: %v", err)
	}
	if categoriaBanco != "fem_base" {
		t.Errorf("category_id no banco = %q, quer fem_base", categoriaBanco)
	}
	if !inicioBanco.Equal(inicio.UTC()) {
		t.Errorf("starts_at no banco = %s, quer %s", inicioBanco, inicio.UTC())
	}
	if !fimBanco.Equal(fim.UTC()) {
		t.Errorf("ends_at no banco = %s, quer %s", fimBanco, fim.UTC())
	}
	if notasBanco == nil || *notasBanco != observacoes {
		t.Errorf("notes no banco = %v, quer %q", notasBanco, observacoes)
	}
	if revisaoBanco != 1 {
		t.Errorf("revision no banco = %d, quer 1", revisaoBanco)
	}

	lista, _ := exigirListaDeTreinos(t, buscar(t, a.servidor, caminhoDaListaDoAdmin("fem_base"), cookie))
	if len(lista) != 1 || lista[0].ID != criado.ID {
		t.Fatalf("lista do admin = %+v, quer só %q", lista, criado.ID)
	}

	casosInvalidos := []struct {
		nome   string
		pedido escritaDeTreino
	}{
		{"término igual ao início", func() escritaDeTreino {
			p := pedido
			p.HoraFim = p.HoraInicio
			return p
		}()},
		{"término anterior ao início", func() escritaDeTreino {
			p := pedido
			p.HoraFim = "18:00"
			return p
		}()},
		{"título vazio", func() escritaDeTreino {
			p := pedido
			p.Titulo = "   "
			return p
		}()},
		{"data inválida", func() escritaDeTreino {
			p := pedido
			p.Data = "2026-13-01"
			return p
		}()},
		{"hora inválida", func() escritaDeTreino {
			p := pedido
			p.HoraInicio = "25:00"
			return p
		}()},
		{"categoria fora do catálogo", func() escritaDeTreino {
			p := pedido
			p.Categoria = "fem_master"
			return p
		}()},
		{"categoria ausente", func() escritaDeTreino {
			p := pedido
			p.Categoria = ""
			return p
		}()},
		{"local vazio", func() escritaDeTreino {
			p := pedido
			p.Local = "   "
			return p
		}()},
		{"repetição antes da primeira data", func() escritaDeTreino {
			p := pedido
			p.RepetirAte = dataCivil(inicio.AddDate(0, 0, -1))
			return p
		}()},
	}

	for indice, caso := range casosInvalidos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDosTreinosDoAdmin, caso.pedido, origemDaWeb, cookie,
				map[string]string{"Idempotency-Key": "cadastro-invalido-" + strconv.Itoa(indice)})
			exigirRejeicaoDeTreino(t, resp)
		})
	}

	if total := contarSessoesDeTreino(t, a.pool); total != 1 {
		t.Fatalf("as tentativas inválidas mudaram o total para %d, quer 1", total)
	}
}

func TestTreinosContratoSerieInclusiva(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "treinos.serie.admin@siena.invalid", "admin", "active")
	cookie := a.abrirSessao(t, admin)

	primeiro := quintaDoTreino(t, 2)
	segundo := primeiro.AddDate(0, 0, 7)
	pedido := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     "Treino Semanal",
		Data:       dataCivil(primeiro),
		HoraInicio: horaCivil(primeiro),
		Local:      "Quadra Original",
		RepetirAte: dataCivil(segundo),
	}

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminhoDosTreinosDoAdmin, pedido, origemDaWeb, cookie,
		map[string]string{"Idempotency-Key": "serie-inclusiva"})
	treinos, corpo := exigirCriacaoDeTreinos(t, resp)
	if len(treinos) != 2 {
		t.Fatalf("série devolveu %d sessão(ões), quer 2 (limite inclusivo): %s", len(treinos), corpo)
	}

	primeiraSessao, encontrada := treinoNoInstante(t, treinos, primeiro.UTC())
	if !encontrada {
		t.Fatalf("a série não trouxe a primeira quinta: %s", corpo)
	}
	segundaSessao, encontrada := treinoNoInstante(t, treinos, segundo.UTC())
	if !encontrada {
		t.Fatalf("a série não trouxe a segunda quinta: %s", corpo)
	}
	if primeiraSessao.ID == segundaSessao.ID {
		t.Fatalf("as duas ocorrências usaram o mesmo ID %q", primeiraSessao.ID)
	}
	exigirUUIDDeTreino(t, primeiraSessao.ID)
	exigirUUIDDeTreino(t, segundaSessao.ID)

	// As ocorrências da mesma solicitação compartilham um identificador de série
	// não nulo, como D1 exige para o agrupamento.
	var seriesDistintas, seriesNulas int
	if err := a.pool.QueryRow(t.Context(), `
SELECT count(DISTINCT series_id), count(*) FILTER (WHERE series_id IS NULL)
FROM training_sessions
WHERE id IN ($1::uuid, $2::uuid)`, primeiraSessao.ID, segundaSessao.ID).Scan(&seriesDistintas, &seriesNulas); err != nil {
		t.Fatalf("consultar a série das ocorrências: %v", err)
	}
	if seriesDistintas != 1 || seriesNulas != 0 {
		t.Errorf("série das ocorrências = %d distinta(s), %d nula(s), quer 1 e 0",
			seriesDistintas, seriesNulas)
	}
	if primeiraSessao.Fim != nil || segundaSessao.Fim != nil {
		t.Errorf("fim deveria ser null sem hora_fim: %v / %v", primeiraSessao.Fim, segundaSessao.Fim)
	}
	if primeiraSessao.Local != "Quadra Original" || segundaSessao.Local != "Quadra Original" {
		t.Errorf("local das ocorrências = %q / %q, quer Quadra Original", primeiraSessao.Local, segundaSessao.Local)
	}

	lista, _ := exigirListaDeTreinos(t, buscar(t, a.servidor, caminhoDaListaDoAdmin("fem_base"), cookie))
	if len(lista) != 2 {
		t.Fatalf("lista do admin depois da série devolveu %d sessão(ões), quer 2", len(lista))
	}
	if !instanteRFC3339(t, "inicio", lista[0].Inicio).Before(instanteRFC3339(t, "inicio", lista[1].Inicio)) {
		t.Errorf("lista fora da ordem de início: %+v", lista)
	}

	revisao := primeiraSessao.Revisao
	edicao := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     primeiraSessao.Titulo,
		Data:       dataCivil(primeiro),
		HoraInicio: horaCivil(primeiro),
		Local:      "Quadra Um",
		Revisao:    &revisao,
	}
	resp = requisitarTreino(t, a.servidor, http.MethodPatch,
		caminhoDoTreinoDoAdmin(primeiraSessao.ID), edicao, origemDaWeb, cookie, nil)
	exigirStatusAceito(t, resp, http.StatusOK, http.StatusNoContent)
	exigirSemCache(t, resp)

	detalhePrimeira, _ := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(primeiraSessao.ID), cookie))
	if detalhePrimeira.Local != "Quadra Um" {
		t.Errorf("local da primeira depois da edição = %q, quer Quadra Um", detalhePrimeira.Local)
	}

	_, corpoSegunda := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(segundaSessao.ID), cookie))
	if !bytes.Contains(corpoSegunda, []byte("Quadra Original")) {
		t.Errorf("editar uma ocorrência alterou a outra: %s", corpoSegunda)
	}

	conflito := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     primeiraSessao.Titulo,
		Data:       dataCivil(primeiro),
		HoraInicio: horaCivil(primeiro),
		Local:      "Quadra do Conflito",
		Revisao:    &revisao,
	}
	exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPatch,
		caminhoDoTreinoDoAdmin(primeiraSessao.ID), conflito, origemDaWeb, cookie, nil),
		http.StatusConflict, "")

	_, corpoPrimeira := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(primeiraSessao.ID), cookie))
	if bytes.Contains(corpoPrimeira, []byte("Quadra do Conflito")) {
		t.Errorf("o conflito de revisão alterou a primeira ocorrência: %s", corpoPrimeira)
	}

	atual, _ := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(primeiraSessao.ID), cookie))
	revisaoAtual := atual.Revisao
	invalida := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     atual.Titulo,
		Data:       dataCivil(primeiro),
		HoraInicio: horaCivil(primeiro),
		HoraFim:    "18:00",
		Local:      "Quadra Inválida",
		Revisao:    &revisaoAtual,
	}
	exigirRejeicaoDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPatch,
		caminhoDoTreinoDoAdmin(primeiraSessao.ID), invalida, origemDaWeb, cookie, nil))

	_, corpoPrimeira = exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(primeiraSessao.ID), cookie))
	if bytes.Contains(corpoPrimeira, []byte("Quadra Inválida")) {
		t.Errorf("a edição inválida alterou a primeira ocorrência: %s", corpoPrimeira)
	}

	if total := contarSessoesDeTreino(t, a.pool); total != 2 {
		t.Fatalf("a série terminou com %d sessão(ões), quer 2", total)
	}
}

func TestTreinosContratoReplayDoCadastro(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	adminA := a.criarContaDoTreino(t, "treinos.replay.a@siena.invalid", "admin", "active")
	adminB := a.criarContaDoTreino(t, "treinos.replay.b@siena.invalid", "admin", "active")
	cookieA := a.abrirSessao(t, adminA)
	cookieB := a.abrirSessao(t, adminB)

	primeiro := quintaDoTreino(t, 2)
	segundo := primeiro.AddDate(0, 0, 7)
	pedido := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     "Treino Repetido",
		Data:       dataCivil(primeiro),
		HoraInicio: horaCivil(primeiro),
		Local:      "Quadra Repetida",
		RepetirAte: dataCivil(segundo),
	}
	cabecalho := map[string]string{"Idempotency-Key": "replay-da-serie"}

	primeiraCriacao, _ := exigirCriacaoDeTreinos(t, requisitarTreino(t, a.servidor, http.MethodPost,
		caminhoDosTreinosDoAdmin, pedido, origemDaWeb, cookieA, cabecalho))
	if len(primeiraCriacao) != 2 {
		t.Fatalf("primeira criação devolveu %d sessão(ões), quer 2", len(primeiraCriacao))
	}
	idsOriginais := idsDosTreinos(primeiraCriacao)

	replay, corpoReplay := exigirCriacaoDeTreinos(t, requisitarTreino(t, a.servidor, http.MethodPost,
		caminhoDosTreinosDoAdmin, pedido, origemDaWeb, cookieA, cabecalho))
	exigirMesmosIDs(t, idsOriginais, idsDosTreinos(replay))
	if total := contarSessoesDeTreino(t, a.pool); total != 2 {
		t.Fatalf("o replay gravou %d sessão(ões), quer 2: %s", total, corpoReplay)
	}

	divergente := pedido
	divergente.Local = "Quadra Divergente"
	exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPost,
		caminhoDosTreinosDoAdmin, divergente, origemDaWeb, cookieA, cabecalho), http.StatusConflict, "")
	if total := contarSessoesDeTreino(t, a.pool); total != 2 {
		t.Fatalf("o conflito de chave gravou %d sessão(ões), quer 2", total)
	}
	detalhe, _ := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(idsOriginais[0]), cookieA))
	if detalhe.Local != "Quadra Repetida" {
		t.Errorf("local depois do conflito = %q, quer Quadra Repetida", detalhe.Local)
	}

	outraConta, _ := exigirCriacaoDeTreinos(t, requisitarTreino(t, a.servidor, http.MethodPost,
		caminhoDosTreinosDoAdmin, pedido, origemDaWeb, cookieB, cabecalho))
	if len(outraConta) != 2 {
		t.Fatalf("a mesma chave em outra conta devolveu %d sessão(ões), quer 2", len(outraConta))
	}
	if total := contarSessoesDeTreino(t, a.pool); total != 4 {
		t.Fatalf("a chave por conta terminou com %d sessão(ões), quer 4", total)
	}
	idsDaOutraConta := idsDosTreinos(outraConta)
	for _, id := range idsDaOutraConta {
		for _, original := range idsOriginais {
			if id == original {
				t.Fatalf("a segunda conta reutilizou o ID %q da primeira", id)
			}
		}
	}
}

// instalarFalhaNaSegundaSessao cria um trigger que aborta qualquer inserção de
// sessão no instante da segunda ocorrência da série. O alvo fica numa tabela de
// fixture, então o teste não depende do nome ou do ID gerado pela API.
func instalarFalhaNaSegundaSessao(t *testing.T, pool *pgxpool.Pool, instante time.Time) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
CREATE TABLE segunda_sessao_com_falha (
  starts_at timestamptz NOT NULL
)`); err != nil {
		t.Fatalf("criar a tabela de falha da série: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `INSERT INTO segunda_sessao_com_falha (starts_at) VALUES ($1)`, instante); err != nil {
		t.Fatalf("marcar o instante da falha da série: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION falhar_na_segunda_sessao_de_teste()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM segunda_sessao_com_falha WHERE starts_at = NEW.starts_at) THEN
    RAISE EXCEPTION 'falha sintética na segunda sessão da série';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql`); err != nil {
		t.Fatalf("criar a função de falha da série: %v", err)
	}
	if _, err := pool.Exec(t.Context(), `
CREATE TRIGGER training_sessions_falha_de_teste
BEFORE INSERT ON training_sessions
FOR EACH ROW EXECUTE FUNCTION falhar_na_segunda_sessao_de_teste()`); err != nil {
		t.Fatalf("criar o trigger de falha da série: %v", err)
	}
}

func removerFalhaNaSegundaSessao(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	comandos := []string{
		`DROP TRIGGER IF EXISTS training_sessions_falha_de_teste ON training_sessions`,
		`DROP FUNCTION IF EXISTS falhar_na_segunda_sessao_de_teste()`,
		`DROP TABLE IF EXISTS segunda_sessao_com_falha`,
	}
	for _, comando := range comandos {
		if _, err := pool.Exec(t.Context(), comando); err != nil {
			t.Fatalf("remover o fixture de falha da série: %v", err)
		}
	}
}

func TestTreinosContratoRollbackDaSerie(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	admin := a.criarContaDoTreino(t, "treinos.rollback.admin@siena.invalid", "admin", "active")
	atleta := a.criarAtletaDoTreino(t, "treinos.rollback.atleta@siena.invalid", "Atleta do Rollback", "fem_base", "active", posicaoPadraoDoAtleta)
	cookieAdmin := a.abrirSessao(t, admin)
	cookieAtleta := a.abrirSessao(t, atleta)

	primeiro := quintaDoTreino(t, 2)
	segundo := primeiro.AddDate(0, 0, 7)
	pedido := escritaDeTreino{
		Categoria:  "fem_base",
		Titulo:     "Treino que Falha",
		Data:       dataCivil(primeiro),
		HoraInicio: horaCivil(primeiro),
		Local:      "Quadra do Rollback",
		RepetirAte: dataCivil(segundo),
	}
	cabecalho := map[string]string{"Idempotency-Key": "rollback-da-serie"}
	faixa := url.Values{"de": {dataCivil(primeiro)}, "ate": {dataCivil(primeiro)}}

	instalarFalhaNaSegundaSessao(t, a.pool, segundo.UTC())

	exigirErroDeTreino(t, requisitarTreino(t, a.servidor, http.MethodPost, caminhoDosTreinosDoAdmin,
		pedido, origemDaWeb, cookieAdmin, cabecalho), http.StatusInternalServerError, "internal")

	if total := contarSessoesDeTreino(t, a.pool); total != 0 {
		t.Fatalf("a falha da segunda sessão deixou %d sessão(ões) gravada(s)", total)
	}
	if total := contarPedidosDeCriacaoDeTreino(t, a.pool); total != 0 {
		t.Fatalf("a falha da segunda sessão deixou %d pedido(s) de criação", total)
	}

	lista, corpo := exigirListaDeTreinos(t, buscar(t, a.servidor,
		caminhoDosTreinosDoAtleta+"?"+faixa.Encode(), cookieAtleta))
	if len(lista) != 0 {
		t.Fatalf("a lista do atleta depois do rollback = %+v, quer vazia: %s", lista, corpo)
	}

	respProximo := buscar(t, a.servidor, caminhoDoProximoTreino, cookieAtleta)
	exigirStatus(t, respProximo, http.StatusOK)
	exigirSemCache(t, respProximo)
	if bruto := strings.TrimSpace(string(corpoDaResposta(t, respProximo))); bruto != "null" {
		t.Errorf("próximo treino depois do rollback = %q, quer null", bruto)
	}

	listaAdmin, _ := exigirListaDeTreinos(t, buscar(t, a.servidor, caminhoDaListaDoAdmin("fem_base"), cookieAdmin))
	if len(listaAdmin) != 0 {
		t.Fatalf("a lista do admin depois do rollback = %+v, quer vazia", listaAdmin)
	}
	exigirErroDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(uuidDoTreinoInexistente), cookieAdmin), http.StatusNotFound, "not_found")

	removerFalhaNaSegundaSessao(t, a.pool)

	// A chave não foi consumida: a mesma solicitação pode ser refeita depois da
	// falha e cria a série inteira.
	treinos, corpoRetry := exigirCriacaoDeTreinos(t, requisitarTreino(t, a.servidor, http.MethodPost,
		caminhoDosTreinosDoAdmin, pedido, origemDaWeb, cookieAdmin, cabecalho))
	if len(treinos) != 2 {
		t.Fatalf("o retry depois do rollback devolveu %d sessão(ões), quer 2: %s", len(treinos), corpoRetry)
	}
	if total := contarSessoesDeTreino(t, a.pool); total != 2 {
		t.Fatalf("o retry terminou com %d sessão(ões), quer 2", total)
	}

	primeiraSessao, encontrada := treinoNoInstante(t, treinos, primeiro.UTC())
	if !encontrada {
		t.Fatalf("o retry não trouxe a primeira ocorrência: %s", corpoRetry)
	}
	detalhe, corpoDetalhe := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(primeiraSessao.ID), cookieAdmin))
	if detalhe.Totais == nil {
		t.Fatalf("o detalhe depois do retry veio sem totais")
	}
	if *detalhe.Totais != (totaisDoTreino{Going: 0, Absent: 0, Pending: 1, Total: 1}) {
		t.Errorf("totais depois do retry = %+v, quer 0/0/1/1", *detalhe.Totais)
	}
	if len(detalhe.Confirmados) != 0 || len(detalhe.Ausentes) != 0 || len(detalhe.Pendentes) != 1 {
		t.Errorf("listas depois do retry = %d/%d/%d, quer 0/0/1",
			len(detalhe.Confirmados), len(detalhe.Ausentes), len(detalhe.Pendentes))
	}
	// Mesmo vazias, as listas da visão administrativa são arrays, não null.
	for _, esperado := range []string{`"confirmados":[]`, `"ausentes":[]`} {
		if !bytes.Contains(corpoDetalhe, []byte(esperado)) {
			t.Errorf("o detalhe do admin não trouxe %s: %s", esperado, corpoDetalhe)
		}
	}
}
