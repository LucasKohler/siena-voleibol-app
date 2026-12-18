package httpapi_test

// Testes das projeções de treinos (tarefa 2.1): próximo treino da Home com
// desempate por ID, lista do atleta pela faixa civil, distribuição sobre os
// atletas ativos elegíveis e acesso restrito às justificativas de terceiros.
// As respostas são montadas com fixtures reais no PostgreSQL descartável; as
// rotas continuam sendo as do roteador com sessão.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	idDoTreinoPassado          = "00000000-0000-4000-8000-000000000000"
	idDoPrimeiroNoEmpate       = "00000000-0000-4000-8000-000000000001"
	idDoSegundoNoEmpate        = "00000000-0000-4000-8000-000000000002"
	idDoTreinoDeOutraCategoria = "00000000-0000-4000-8000-000000000003"
	idDoTreinoPosterior        = "00000000-0000-4000-8000-000000000004"
)

func TestTreinosContratoProximoTreinoNoEmpate(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atletaA := a.criarAtletaDoTreino(t, "treinos.proximo.a@siena.invalid", "Atleta que Vai", "fem_base", "active", posicaoPadraoDoAtleta)
	atletaB := a.criarAtletaDoTreino(t, "treinos.proximo.b@siena.invalid", "Atleta Sem Resposta", "fem_base", "active", posicaoPadraoDoAtleta)
	atletaSemCategoria := a.criarAtletaDoTreino(t, "treinos.proximo.sem.treino@siena.invalid", "Atleta Sem Treino", "fem_comp", "active", posicaoPadraoDoAtleta)

	inicio := quintaDoTreino(t, 2)
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		ID:        idDoTreinoPassado,
		Categoria: "fem_base",
		Inicio:    inicio.AddDate(0, 0, -28),
		Local:     "Quadra Passada",
	})
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		ID:        idDoTreinoDeOutraCategoria,
		Categoria: "masc_comp",
		Inicio:    inicio,
		Local:     "Quadra Alheia",
	})
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		ID:        idDoSegundoNoEmpate,
		Categoria: "fem_base",
		Inicio:    inicio,
		Local:     "Quadra do Empate",
	})
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		ID:        idDoPrimeiroNoEmpate,
		Categoria: "fem_base",
		Inicio:    inicio,
		Local:     "Quadra do Empate",
	})
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		ID:        idDoTreinoPosterior,
		Categoria: "fem_base",
		Inicio:    inicio.Add(2 * time.Hour),
		Local:     "Quadra Posterior",
	})
	inserirRespostaDeTreino(t, a.pool, idDoPrimeiroNoEmpate, atletaA.ID, "going", "", "")

	cookieA := a.abrirSessao(t, atletaA)
	cookieB := a.abrirSessao(t, atletaB)
	cookieSemTreino := a.abrirSessao(t, atletaSemCategoria)

	resp := buscar(t, a.servidor, caminhoDoProximoTreino, cookieA)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)

	proximo := decodificarCorpo[proximoTreinoNaApi](t, corpo)
	if proximo.ID != idDoPrimeiroNoEmpate {
		t.Errorf("id do próximo treino = %q, quer o menor ID no empate %q: %s", proximo.ID, idDoPrimeiroNoEmpate, corpo)
	}
	if proximo.Resposta != "going" {
		t.Errorf("resposta = %q, quer going", proximo.Resposta)
	}
	if proximo.Local != "Quadra do Empate" {
		t.Errorf("local = %q, quer Quadra do Empate", proximo.Local)
	}
	if proximo.Fim != nil {
		t.Errorf("fim = %v, quer null", proximo.Fim)
	}
	exigirInstanteDoTreino(t, "inicio", proximo.Inicio, inicio.UTC())

	var bruto map[string]json.RawMessage
	if err := json.Unmarshal(corpo, &bruto); err != nil {
		t.Fatalf("próximo treino não é objeto JSON: %v (%s)", err, corpo)
	}
	for _, campo := range []string{"id", "inicio", "fim", "local", "resposta"} {
		if _, existe := bruto[campo]; !existe {
			t.Errorf("próximo treino sem o campo %q: %s", campo, corpo)
		}
	}
	if _, envelope := bruto["treinos"]; envelope {
		t.Errorf("próximo treino veio com envelope: %s", corpo)
	}

	for _, proibido := range []string{idDoTreinoPassado, idDoSegundoNoEmpate, idDoTreinoDeOutraCategoria,
		idDoTreinoPosterior, "Quadra Passada", "Quadra Alheia", "Quadra Posterior"} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("o próximo treino expôs %q: %s", proibido, corpo)
		}
	}

	resp = buscar(t, a.servidor, caminhoDoProximoTreino, cookieB)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	proximoB := decodificarCorpo[proximoTreinoNaApi](t, corpoDaResposta(t, resp))
	if proximoB.ID != idDoPrimeiroNoEmpate || proximoB.Resposta != "pending" {
		t.Errorf("próximo sem resposta = %+v, quer %q com pending", proximoB, idDoPrimeiroNoEmpate)
	}

	detalheB, _ := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAtleta(idDoPrimeiroNoEmpate), cookieB))
	if detalheB.Totais == nil {
		t.Fatalf("detalhe do empate veio sem totais")
	}
	if *detalheB.Totais != (totaisDoTreino{Going: 1, Absent: 0, Pending: 1, Total: 2}) {
		t.Errorf("totais do empate = %+v, quer 1/0/1/2", *detalheB.Totais)
	}
	if detalheB.Resposta == nil || detalheB.Resposta.Estado != "pending" {
		t.Errorf("resposta implícita = %+v, quer pending", detalheB.Resposta)
	}

	resp = buscar(t, a.servidor, caminhoDoProximoTreino, cookieSemTreino)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	if valor := strings.TrimSpace(string(corpoDaResposta(t, resp))); valor != "null" {
		t.Errorf("próximo treino sem sessão elegível = %q, quer null", valor)
	}
}

func TestTreinosContratoListaPorFaixaCivil(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atleta := a.criarAtletaDoTreino(t, "treinos.lista.atleta@siena.invalid", "Atleta da Lista", "fem_base", "active", posicaoPadraoDoAtleta)
	cookie := a.abrirSessao(t, atleta)

	inicio := quintaDoTreino(t, 2)
	diaUm := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    inicio,
		Local:     "Quadra Dia Um",
	})
	diaDois := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    inicio.Add(24 * time.Hour),
		Local:     "Quadra Dia Dois",
	})
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    inicio.Add(-24 * time.Hour),
		Local:     "Quadra Antes",
	})
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Inicio:    inicio.Add(5 * 24 * time.Hour),
		Local:     "Quadra Depois",
	})
	inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "masc_comp",
		Inicio:    inicio,
		Local:     "Quadra de Outra Categoria",
	})

	faixa := url.Values{
		"de":  {dataCivil(inicio)},
		"ate": {dataCivil(inicio.Add(24 * time.Hour))},
	}
	lista, corpo := exigirListaDeTreinos(t, buscar(t, a.servidor,
		caminhoDosTreinosDoAtleta+"?"+faixa.Encode(), cookie))
	if len(lista) != 2 {
		t.Fatalf("lista da faixa = %d sessão(ões), quer 2: %s", len(lista), corpo)
	}
	if lista[0].ID != diaUm || lista[1].ID != diaDois {
		t.Errorf("ordem da faixa = %q/%q, quer %q/%q", lista[0].ID, lista[1].ID, diaUm, diaDois)
	}
	if !instanteRFC3339(t, "inicio", lista[0].Inicio).Equal(inicio.UTC()) {
		t.Errorf("primeiro início = %s, quer %s", lista[0].Inicio, inicio.UTC())
	}
	for _, proibido := range []string{"Quadra Antes", "Quadra Depois", "Quadra de Outra Categoria"} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("a faixa expôs %q: %s", proibido, corpo)
		}
	}

	umDia := url.Values{"de": {dataCivil(inicio)}, "ate": {dataCivil(inicio)}}
	lista, corpo = exigirListaDeTreinos(t, buscar(t, a.servidor,
		caminhoDosTreinosDoAtleta+"?"+umDia.Encode(), cookie))
	if len(lista) != 1 || lista[0].ID != diaUm {
		t.Fatalf("lista de um dia = %+v, quer só %q: %s", lista, diaUm, corpo)
	}

	vazia := url.Values{
		"de":  {dataCivil(inicio.Add(20 * 24 * time.Hour))},
		"ate": {dataCivil(inicio.Add(21 * 24 * time.Hour))},
	}
	lista, corpo = exigirListaDeTreinos(t, buscar(t, a.servidor,
		caminhoDosTreinosDoAtleta+"?"+vazia.Encode(), cookie))
	if len(lista) != 0 {
		t.Fatalf("lista vazia = %+v, quer nenhuma sessão: %s", lista, corpo)
	}
	if bytes.Contains(corpo, []byte(`"treinos":null`)) {
		t.Errorf("lista vazia veio como null: %s", corpo)
	}
}

func TestTreinosContratoTotaisEJustificativas(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	atletaA := a.criarAtletaDoTreino(t, "treinos.totais.a@siena.invalid", "Ana Confirmada", "fem_base", "active", "Levantadora")
	atletaB := a.criarAtletaDoTreino(t, "treinos.totais.b@siena.invalid", "Bia Confirmada", "fem_base", "active", "Oposta")
	atletaC := a.criarAtletaDoTreino(t, "treinos.totais.c@siena.invalid", "Carla Ausente", "fem_base", "active", "Central")
	atletaD := a.criarAtletaDoTreino(t, "treinos.totais.d@siena.invalid", "Dora Pendente", "fem_base", "active", "Líbero")
	atletaPendente := a.criarAtletaDoTreino(t, "treinos.totais.pendente@siena.invalid", "Paula Em Análise", "fem_base", "pending_approval", "Ponteira")
	atletaRecusada := a.criarAtletaDoTreino(t, "treinos.totais.recusada@siena.invalid", "Rita Recusada", "fem_base", "rejected", "Ponteira")
	atletaOutraCategoria := a.criarAtletaDoTreino(t, "treinos.totais.outra@siena.invalid", "Olga Outra Categoria", "masc_comp", "active", "Levantadora")

	admin := a.criarContaDoTreino(t, "treinos.totais.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	inicio := quintaDoTreino(t, 2)
	treinoFem := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Titulo:    "Treino com Justificativas",
		Inicio:    inicio,
		Local:     "Quadra dos Totais",
	})
	treinoMasc := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "masc_comp",
		Inicio:    inicio,
		Local:     "Quadra Masculina",
	})
	treinoVazio := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_comp",
		Inicio:    inicio,
		Local:     "Quadra Sem Elegíveis",
	})

	inserirRespostaDeTreino(t, a.pool, treinoFem, atletaA.ID, "going", "", "")
	inserirRespostaDeTreino(t, a.pool, treinoFem, atletaB.ID, "going", "", "")
	inserirRespostaDeTreino(t, a.pool, treinoFem, atletaC.ID, "absent", justificativaDaAusenciaDB, observacaoDaAusencia)
	inserirRespostaDeTreino(t, a.pool, treinoFem, atletaPendente.ID, "going", "", "")
	inserirRespostaDeTreino(t, a.pool, treinoFem, atletaRecusada.ID, "going", "", "")
	inserirRespostaDeTreino(t, a.pool, treinoMasc, atletaOutraCategoria.ID, "going", "", "")

	cookieA := a.abrirSessao(t, atletaA)
	cookieB := a.abrirSessao(t, atletaB)
	cookieD := a.abrirSessao(t, atletaD)
	cookieOutraCategoria := a.abrirSessao(t, atletaOutraCategoria)

	detalhe, corpo := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAtleta(treinoFem), cookieA))
	if detalhe.ID != treinoFem || detalhe.Categoria != "fem_base" {
		t.Errorf("sessão do detalhe = %q/%q, quer %q/fem_base", detalhe.ID, detalhe.Categoria, treinoFem)
	}
	if detalhe.Totais == nil {
		t.Fatalf("detalhe veio sem totais: %s", corpo)
	}
	if *detalhe.Totais != (totaisDoTreino{Going: 2, Absent: 1, Pending: 1, Total: 4}) {
		t.Errorf("totais = %+v, quer 2/1/1/4: %s", *detalhe.Totais, corpo)
	}
	if len(detalhe.Confirmados) != 2 {
		t.Errorf("confirmados = %d, quer 2: %s", len(detalhe.Confirmados), corpo)
	}
	if detalhe.RespostaAberta == nil || !*detalhe.RespostaAberta {
		t.Errorf("resposta_aberta = %v, quer true", detalhe.RespostaAberta)
	}
	instanteInicio := instanteRFC3339(t, "inicio", detalhe.Inicio)
	instantePrazo := instanteRFC3339(t, "prazo_resposta", detalhe.PrazoResposta)
	if !instantePrazo.Equal(instanteInicio.Add(-3 * time.Hour)) {
		t.Errorf("prazo_resposta = %s, quer início − 3h (%s)", instantePrazo,
			instanteInicio.Add(-3*time.Hour))
	}
	if detalhe.Resposta == nil || detalhe.Resposta.Estado != "going" {
		t.Fatalf("resposta do titular = %+v, quer going", detalhe.Resposta)
	}
	if detalhe.Resposta.Motivo != nil || detalhe.Resposta.Observacao != nil {
		t.Errorf("a confirmação carregou justificativa: %+v", detalhe.Resposta)
	}

	for _, esperado := range []string{"Ana Confirmada", "Bia Confirmada", "Levantadora", "Oposta"} {
		if !bytes.Contains(corpo, []byte(esperado)) {
			t.Errorf("o detalhe do atleta não trouxe %q: %s", esperado, corpo)
		}
	}
	for _, proibido := range []string{"Carla Ausente", "Dora Pendente", "Paula Em Análise", "Rita Recusada",
		"Olga Outra Categoria", justificativaDaAusenciaHTTP, observacaoDaAusencia,
		`"ausentes"`, `"pendentes"`} {
		if bytes.Contains(corpo, []byte(proibido)) {
			t.Errorf("o detalhe do atleta expôs %q: %s", proibido, corpo)
		}
	}

	detalheAdmin, corpoAdmin := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(treinoFem), cookieAdmin))
	if detalheAdmin.Totais == nil {
		t.Fatalf("detalhe do admin veio sem totais: %s", corpoAdmin)
	}
	if *detalheAdmin.Totais != (totaisDoTreino{Going: 2, Absent: 1, Pending: 1, Total: 4}) {
		t.Errorf("totais do admin = %+v, quer 2/1/1/4", *detalheAdmin.Totais)
	}
	if len(detalheAdmin.Confirmados) != 2 || len(detalheAdmin.Ausentes) != 1 || len(detalheAdmin.Pendentes) != 1 {
		t.Errorf("listas do admin = %d/%d/%d, quer 2/1/1",
			len(detalheAdmin.Confirmados), len(detalheAdmin.Ausentes), len(detalheAdmin.Pendentes))
	}
	for _, esperado := range []string{"Carla Ausente", "Dora Pendente", justificativaDaAusenciaHTTP, observacaoDaAusencia} {
		if !bytes.Contains(corpoAdmin, []byte(esperado)) {
			t.Errorf("a visão administrativa não trouxe %q: %s", esperado, corpoAdmin)
		}
	}
	for _, proibido := range []string{"Paula Em Análise", "Rita Recusada", "Olga Outra Categoria"} {
		if bytes.Contains(corpoAdmin, []byte(proibido)) {
			t.Errorf("a visão administrativa expôs %q: %s", proibido, corpoAdmin)
		}
	}

	// Outro atleta ativo da categoria enxerga os confirmados, nunca as
	// justificativas de terceiros.
	detalheB, corpoB := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAtleta(treinoFem), cookieB))
	if len(detalheB.Confirmados) != 2 {
		t.Errorf("confirmados vistos por B = %d, quer 2", len(detalheB.Confirmados))
	}
	for _, proibido := range []string{"Carla Ausente", justificativaDaAusenciaHTTP, observacaoDaAusencia, `"ausentes"`} {
		if bytes.Contains(corpoB, []byte(proibido)) {
			t.Errorf("o detalhe de B expôs %q: %s", proibido, corpoB)
		}
	}

	// A resposta implícita de quem não tem linha continua pending e o detalhe
	// mantém o denominador da categoria.
	detalheD, _ := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAtleta(treinoFem), cookieD))
	if detalheD.Resposta == nil || detalheD.Resposta.Estado != "pending" {
		t.Errorf("resposta implícita de D = %+v, quer pending", detalheD.Resposta)
	}
	if detalheD.Totais == nil || detalheD.Totais.Total != 4 {
		t.Errorf("totais vistos por D = %+v, quer total 4", detalheD.Totais)
	}

	// O titular ausente vê a própria justificativa traduzida para o valor HTTP,
	// mas continua sem as listas nominais de terceiros.
	cookieC := a.abrirSessao(t, atletaC)
	detalheC, corpoC := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAtleta(treinoFem), cookieC))
	if detalheC.Resposta == nil || detalheC.Resposta.Estado != "absent" {
		t.Fatalf("resposta do titular ausente = %+v, quer absent: %s", detalheC.Resposta, corpoC)
	}
	if detalheC.Resposta.Motivo == nil || *detalheC.Resposta.Motivo != justificativaDaAusenciaHTTP {
		t.Errorf("motivo = %v, quer %q", detalheC.Resposta.Motivo, justificativaDaAusenciaHTTP)
	}
	if detalheC.Resposta.Observacao == nil || *detalheC.Resposta.Observacao != observacaoDaAusencia {
		t.Errorf("observacao = %v, quer %q", detalheC.Resposta.Observacao, observacaoDaAusencia)
	}
	for _, proibido := range []string{"Dora Pendente", `"ausentes"`, `"pendentes"`} {
		if bytes.Contains(corpoC, []byte(proibido)) {
			t.Errorf("o detalhe do titular ausente expôs %q: %s", proibido, corpoC)
		}
	}

	// Conta pendente ou de outra categoria não alcança a sessão.
	cookiePendente := a.abrirSessao(t, atletaPendente)
	exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treinoFem), cookiePendente),
		http.StatusForbidden, "forbidden")
	exigirErroDeTreino(t, buscar(t, a.servidor, caminhoDoTreinoDoAtleta(treinoFem), cookieOutraCategoria),
		http.StatusNotFound, "not_found")

	// Categoria sem atletas elegíveis: totais zerados e listas vazias.
	detalheVazio, corpoVazio := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(treinoVazio), cookieAdmin))
	if detalheVazio.Totais == nil {
		t.Fatalf("detalhe vazio veio sem totais: %s", corpoVazio)
	}
	if *detalheVazio.Totais != (totaisDoTreino{Going: 0, Absent: 0, Pending: 0, Total: 0}) {
		t.Errorf("totais vazios = %+v, quer 0/0/0/0", *detalheVazio.Totais)
	}
	if len(detalheVazio.Confirmados) != 0 || len(detalheVazio.Ausentes) != 0 || len(detalheVazio.Pendentes) != 0 {
		t.Errorf("listas vazias = %d/%d/%d, quer 0/0/0",
			len(detalheVazio.Confirmados), len(detalheVazio.Ausentes), len(detalheVazio.Pendentes))
	}
	for _, esperado := range []string{`"confirmados":[]`, `"ausentes":[]`, `"pendentes":[]`, `"total":0`} {
		if !bytes.Contains(corpoVazio, []byte(esperado)) {
			t.Errorf("a projeção vazia não trouxe %s: %s", esperado, corpoVazio)
		}
	}
}

// itemDaListaDaFicha é o item nominal da visão administrativa de B03. O id é
// o vínculo opaco e estável da ficha (o mesmo em todas as leituras), enquanto
// nome, posição, motivo e observação preservam os rótulos do contrato.
type itemDaListaDaFicha struct {
	ID         string  `json:"id"`
	Nome       string  `json:"nome"`
	Posicao    *string `json:"posicao"`
	Motivo     *string `json:"motivo"`
	Observacao *string `json:"observacao"`
}

// exigirFichasDaLista decodifica a projeção administrativa, exige um
// identificador não vazio e distinto por ficha, confere a ordem estável por
// nome e ID e devolve os itens indexados pelo identificador. O conjunto
// esperado é comparado por ID, nunca pelo nome.
func exigirFichasDaLista(
	t *testing.T,
	lista string,
	bruto []json.RawMessage,
	esperadas ...contaSintetica,
) map[string]itemDaListaDaFicha {
	t.Helper()

	itens := make([]itemDaListaDaFicha, 0, len(bruto))
	ids := make([]string, 0, len(bruto))
	for indice, item := range bruto {
		var lido itemDaListaDaFicha
		if err := json.Unmarshal(item, &lido); err != nil {
			t.Fatalf("%s[%d] não é objeto JSON: %v (%s)", lista, indice, err, item)
		}
		if lido.ID == "" {
			t.Errorf("%s[%d] veio sem o identificador da ficha: %s", lista, indice, item)
		}
		itens = append(itens, lido)
		ids = append(ids, lido.ID)
	}
	if !slices.IsSorted(ids) {
		t.Errorf("%s fora da ordem estável por identificador: %v", lista, ids)
	}
	if len(itens) != len(esperadas) {
		t.Errorf("%s = %d ficha(s), quer %d: %v", lista, len(itens), len(esperadas), ids)
	}

	porID := make(map[string]itemDaListaDaFicha, len(itens))
	for _, item := range itens {
		if _, repetido := porID[item.ID]; repetido {
			t.Errorf("%s repetiu o identificador de ficha %q", lista, item.ID)
			continue
		}
		porID[item.ID] = item
	}
	for _, esperada := range esperadas {
		if _, existe := porID[esperada.ID]; !existe {
			t.Errorf("%s não trouxe a ficha %q: %v", lista, esperada.ID, ids)
		}
	}
	return porID
}

func exigirJustificativaDaFicha(t *testing.T, item itemDaListaDaFicha, motivo, observacao string) {
	t.Helper()

	if item.Motivo == nil || *item.Motivo != motivo {
		t.Errorf("motivo da ficha %q = %v, quer %q", item.ID, item.Motivo, motivo)
	}
	if item.Observacao == nil || *item.Observacao != observacao {
		t.Errorf("observação da ficha %q = %v, quer %q", item.ID, item.Observacao, observacao)
	}
}

// exigirProjecaoDoAtletaSemIdentificador congela o contrato de A13: os
// confirmados continuam somente com nome e posição, sem o identificador da
// ficha usado pela administração, e o corpo não expõe IDs de atletas nem as
// listas de ausentes e pendentes.
func exigirProjecaoDoAtletaSemIdentificador(
	t *testing.T,
	confirmados []json.RawMessage,
	corpo []byte,
	idsDasFichas ...string,
) {
	t.Helper()

	for indice, bruto := range confirmados {
		var item map[string]json.RawMessage
		if err := json.Unmarshal(bruto, &item); err != nil {
			t.Fatalf("confirmado %d de A13 não é objeto JSON: %v (%s)", indice, err, bruto)
		}
		if len(item) != 2 {
			t.Errorf("confirmado %d de A13 = %s, quer somente nome e posicao", indice, bruto)
		}
		for _, campo := range []string{"nome", "posicao"} {
			if _, existe := item[campo]; !existe {
				t.Errorf("confirmado %d de A13 veio sem %q: %s", indice, campo, bruto)
			}
		}
	}
	for _, id := range idsDasFichas {
		if bytes.Contains(corpo, []byte(id)) {
			t.Errorf("o detalhe de A13 expôs o identificador da ficha %q: %s", id, corpo)
		}
	}
	for _, lista := range []string{`"ausentes"`, `"pendentes"`} {
		if bytes.Contains(corpo, []byte(lista)) {
			t.Errorf("o detalhe de A13 expôs a lista %s: %s", lista, corpo)
		}
	}
}

// TestTreinosContratoIdentidadeDaFichaNasListasDoAdmin é a prova defensiva do
// achado B03 de 6.3: duas fichas homônimas não podem ser reconciliadas pelo
// nome. Cada uma das três listas administrativas carrega o identificador opaco
// e estável da ficha, itens homônimos ficam separados, e uma atualização que
// move respostas entre as listas mantém cada justificativa na sua ficha. A
// projeção de A13 continua sem qualquer identificador novo.
func TestTreinosContratoIdentidadeDaFichaNasListasDoAdmin(t *testing.T) {
	a := novoAmbienteDeTreinos(t)

	const nomeHomonimo = "Alex Homônimo"
	confirmadoA := a.criarAtletaDoTreino(t, "treinos.homonimos.a@siena.invalid", nomeHomonimo, "fem_base", "active", "Levantadora")
	confirmadoB := a.criarAtletaDoTreino(t, "treinos.homonimos.b@siena.invalid", nomeHomonimo, "fem_base", "active", "Levantadora")
	ausenteA := a.criarAtletaDoTreino(t, "treinos.homonimos.c@siena.invalid", nomeHomonimo, "fem_base", "active", "Levantadora")
	ausenteB := a.criarAtletaDoTreino(t, "treinos.homonimos.d@siena.invalid", nomeHomonimo, "fem_base", "active", "Levantadora")
	pendenteA := a.criarAtletaDoTreino(t, "treinos.homonimos.e@siena.invalid", nomeHomonimo, "fem_base", "active", "Levantadora")
	pendenteB := a.criarAtletaDoTreino(t, "treinos.homonimos.f@siena.invalid", nomeHomonimo, "fem_base", "active", "Levantadora")

	admin := a.criarContaDoTreino(t, "treinos.homonimos.admin@siena.invalid", "admin", "active")
	cookieAdmin := a.abrirSessao(t, admin)

	inicio := quintaDoTreino(t, 2)
	treino := inserirSessaoDeTreino(t, a.pool, fixtureDeTreino{
		Categoria: "fem_base",
		Titulo:    "Treino com Homônimos",
		Inicio:    inicio,
		Local:     "Quadra dos Homônimos",
	})

	inserirRespostaDeTreino(t, a.pool, treino, confirmadoA.ID, "going", "", "")
	inserirRespostaDeTreino(t, a.pool, treino, confirmadoB.ID, "going", "", "")
	inserirRespostaDeTreino(t, a.pool, treino, ausenteA.ID, "absent", justificativaDaAusenciaDB, observacaoDaAusencia)
	inserirRespostaDeTreino(t, a.pool, treino, ausenteB.ID, "absent", "studies", "Prova final da faculdade.")
	// pendenteA e pendenteB não têm linha: o estado pending é implícito.

	detalhe, corpo := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(treino), cookieAdmin))
	if detalhe.Totais == nil {
		t.Fatalf("detalhe com homônimos veio sem totais: %s", corpo)
	}
	if *detalhe.Totais != (totaisDoTreino{Going: 2, Absent: 2, Pending: 2, Total: 6}) {
		t.Fatalf("totais com homônimos = %+v, quer 2/2/2/6: %s", *detalhe.Totais, corpo)
	}

	confirmados := exigirFichasDaLista(t, "confirmados", detalhe.Confirmados, confirmadoA, confirmadoB)
	ausentes := exigirFichasDaLista(t, "ausentes", detalhe.Ausentes, ausenteA, ausenteB)
	pendentes := exigirFichasDaLista(t, "pendentes", detalhe.Pendentes, pendenteA, pendenteB)

	for id, item := range confirmados {
		if item.Nome != nomeHomonimo {
			t.Errorf("confirmado %q = %q, quer o nome compartilhado %q", id, item.Nome, nomeHomonimo)
		}
		if item.Posicao == nil || *item.Posicao != "Levantadora" {
			t.Errorf("posição do confirmado %q = %v, quer Levantadora", id, item.Posicao)
		}
		if item.Motivo != nil || item.Observacao != nil {
			t.Errorf("confirmado %q carregou justificativa: %+v", id, item)
		}
	}
	for id, item := range pendentes {
		if item.Nome != nomeHomonimo {
			t.Errorf("pendente %q = %q, quer o nome compartilhado %q", id, item.Nome, nomeHomonimo)
		}
		if item.Motivo != nil || item.Observacao != nil {
			t.Errorf("pendente %q carregou justificativa: %+v", id, item)
		}
	}
	exigirJustificativaDaFicha(t, ausentes[ausenteA.ID], justificativaDaAusenciaHTTP, observacaoDaAusencia)
	exigirJustificativaDaFicha(t, ausentes[ausenteB.ID], "estudos", "Prova final da faculdade.")

	// A mesma ficha mantém seu ID ao trocar de lista: um confirmado passa a
	// ausente com a própria justificativa e um ausente volta a confirmar. As
	// listas são reordenadas por nome e ID, sem que o nome homônimo misture os
	// itens nem transporte a justificativa de outra ficha.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE training_attendance
SET status = 'absent', reason = 'health', note = 'Consulta de rotina.',
    revision = revision + 1, updated_at = now()
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`,
		treino, confirmadoA.ID); err != nil {
		t.Fatalf("atualizar a resposta da ficha %q: %v", confirmadoA.ID, err)
	}
	if _, err := a.pool.Exec(t.Context(), `
UPDATE training_attendance
SET status = 'going', reason = NULL, note = NULL,
    revision = revision + 1, updated_at = now()
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`,
		treino, ausenteA.ID); err != nil {
		t.Fatalf("atualizar a resposta da ficha %q: %v", ausenteA.ID, err)
	}

	detalheAtualizado, corpoAtualizado := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAdmin(treino), cookieAdmin))
	if detalheAtualizado.Totais == nil || *detalheAtualizado.Totais != (totaisDoTreino{Going: 2, Absent: 2, Pending: 2, Total: 6}) {
		t.Fatalf("totais após atualização = %+v, quer 2/2/2/6: %s", detalheAtualizado.Totais, corpoAtualizado)
	}
	confirmadosAtualizados := exigirFichasDaLista(t, "confirmados após atualização",
		detalheAtualizado.Confirmados, confirmadoB, ausenteA)
	ausentesAtualizados := exigirFichasDaLista(t, "ausentes após atualização",
		detalheAtualizado.Ausentes, confirmadoA, ausenteB)
	pendentesAtualizados := exigirFichasDaLista(t, "pendentes após atualização",
		detalheAtualizado.Pendentes, pendenteA, pendenteB)

	if _, aindaConfirmado := confirmadosAtualizados[confirmadoA.ID]; aindaConfirmado {
		t.Errorf("a ficha %q continuou nos confirmados após ficar ausente", confirmadoA.ID)
	}
	if _, aindaAusente := ausentesAtualizados[ausenteA.ID]; aindaAusente {
		t.Errorf("a ficha %q continuou nos ausentes após confirmar", ausenteA.ID)
	}
	exigirJustificativaDaFicha(t, ausentesAtualizados[confirmadoA.ID], "saude", "Consulta de rotina.")
	exigirJustificativaDaFicha(t, ausentesAtualizados[ausenteB.ID], "estudos", "Prova final da faculdade.")
	if len(pendentesAtualizados) != 2 {
		t.Errorf("pendentes após atualização = %d, quer 2", len(pendentesAtualizados))
	}

	// A13 continua estrito: quem confirma enxerga nome e posição dos
	// confirmados, sem o ID da ficha e sem as listas administrativas.
	cookieAtleta := a.abrirSessao(t, confirmadoB)
	detalheAtleta, corpoAtleta := exigirDetalheDeTreino(t, buscar(t, a.servidor,
		caminhoDoTreinoDoAtleta(treino), cookieAtleta))
	if len(detalheAtleta.Confirmados) != 2 {
		t.Errorf("confirmados de A13 = %d, quer 2: %s", len(detalheAtleta.Confirmados), corpoAtleta)
	}
	exigirProjecaoDoAtletaSemIdentificador(t, detalheAtleta.Confirmados, corpoAtleta,
		confirmadoA.ID, confirmadoB.ID, ausenteA.ID, ausenteB.ID, pendenteA.ID, pendenteB.ID)
}
