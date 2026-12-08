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
		Inicio:    inicio.AddDate(0, 0, -21),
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
