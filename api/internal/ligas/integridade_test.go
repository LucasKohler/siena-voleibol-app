package ligas_test

// Testes congelados de integridade de ligas e convocação (tarefa 4.3).
//
// Cobrem disputa de revisão na disponibilidade, fechamento concorrente pelo
// prazo, autorização sem efeitos, publicação concorrente com seleções
// distintas, falha parcial da fila desfazendo mutação e contagens estáveis
// após repetição e conflito. Usam o serviço real sobre o PostgreSQL
// descartável e os helpers de fixture do próprio pacote.

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

func escritaNovaIntegridade43(agora time.Time) ligas.Escrita {
	return ligas.Escrita{
		Categoria:            "fem_base",
		Liga:                 "Liga Integridade 4.3",
		Titulo:               "Etapa Integridade 4.3",
		Local:                "Ginásio 4.3",
		Inicio:               agora.Add(72 * time.Hour),
		PrazoDisponibilidade: agora.Add(24 * time.Hour),
		PrevisaoPublicacao:   agora.Add(48 * time.Hour),
		Vagas:                vagasCompletasConvocacao31(1, 1, 1, 1, 1, 1),
	}
}

func escritaDeEtapaIntegridade43(etapa ligas.Etapa, revisao *int, local string) ligas.Escrita {
	return ligas.Escrita{
		Categoria:            etapa.Categoria,
		Liga:                 etapa.Liga,
		Titulo:               etapa.Titulo,
		Local:                local,
		Inicio:               etapa.Inicio,
		PrazoDisponibilidade: etapa.PrazoDisponibilidade,
		PrevisaoPublicacao:   etapa.PrevisaoPublicacao,
		Vagas:                copiarVagasDeLigasServico(etapa.Vagas),
		Revisao:              revisao,
	}
}

// TestIntegridade43DisponibilidadeDisputaAutorizacaoEPrazo fixa um único
// vencedor por revisão na disputa de disponibilidade, a repetição do perdedor
// sem alterar a linha, a troca válida incrementando a revisão sobre a única
// linha, a recusa de autorização sem efeitos e o fechamento pelo prazo com
// revisão incrementada uma única vez mesmo em passagens concorrentes.
func TestIntegridade43DisponibilidadeDisputaAutorizacaoEPrazo(t *testing.T) {
	agora := time.Date(2031, time.January, 10, 15, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "integridade.disponibilidade.admin@siena.invalid", "admin", "active")
	atletaID, versaoAtleta := a.criarAtleta(t, "integridade.disponibilidade.atleta@siena.invalid",
		"Atleta Disponibilidade 4.3", "fem_base", "active")
	outraCategoriaID, versaoOutra := a.criarAtleta(t, "integridade.disponibilidade.outra@siena.invalid",
		"Outra Categoria 4.3", "fem_comp", "active")
	coachID, versaoCoach := a.criarConta(t, "integridade.disponibilidade.coach@siena.invalid", "coach", "active")
	inativoID, versaoInativo := a.criarConta(t, "integridade.disponibilidade.inativo@siena.invalid", "admin", "pending_approval")

	etapa, err := a.servico.Criar(ctx, adminID, versaoAdmin, escritaNovaIntegridade43(agora))
	if err != nil {
		t.Fatalf("Criar() etapa da disponibilidade: %v", err)
	}
	if etapa.Revisao != 1 || etapa.Estado != "open_availability" {
		t.Fatalf("etapa criada = %q/revisão %d, quer open_availability/1", etapa.Estado, etapa.Revisao)
	}

	type resultadoDisponibilidade43 struct {
		rotulo   string
		resposta ligas.Disponibilidade
		err      error
	}
	disparar := make(chan struct{})
	resultados := make(chan resultadoDisponibilidade43, 2)
	var espera sync.WaitGroup
	for _, caso := range []struct {
		rotulo     string
		disponivel bool
	}{{"disponivel", true}, {"indisponivel", false}} {
		caso := caso
		espera.Add(1)
		go func() {
			defer espera.Done()
			<-disparar
			resposta, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapa.ID,
				ligas.PedidoDeDisponibilidade{Disponivel: caso.disponivel, Revisao: revisaoPtrDeLigas(0)})
			resultados <- resultadoDisponibilidade43{rotulo: caso.rotulo, resposta: resposta, err: err}
		}()
	}
	close(disparar)
	espera.Wait()
	close(resultados)

	vencedor := ""
	disponivelVencedor := false
	perdedores := 0
	for resultado := range resultados {
		if resultado.err == nil {
			if vencedor != "" {
				t.Errorf("disputa de disponibilidade: mais de um vencedor (%q e %q)", vencedor, resultado.rotulo)
			}
			vencedor = resultado.rotulo
			disponivelVencedor = resultado.resposta.Disponivel
			if resultado.resposta.Revisao != 1 {
				t.Errorf("revisão do vencedor = %d, quer 1", resultado.resposta.Revisao)
			}
			if resultado.resposta.Disponivel != (resultado.rotulo == "disponivel") {
				t.Errorf("resposta do vencedor = %+v, quer o valor do rótulo %q", resultado.resposta, resultado.rotulo)
			}
			continue
		}
		if !errors.Is(resultado.err, ligas.ErrConflitoRevisao) {
			t.Errorf("disputa de disponibilidade (%s): erro = %v, quer ErrConflitoRevisao", resultado.rotulo, resultado.err)
		}
		perdedores++
	}
	if vencedor == "" || perdedores != 1 {
		t.Fatalf("disputa de disponibilidade: vencedor=%q perdedores=%d, quer 1/1", vencedor, perdedores)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapa.ID, atletaID, disponivelVencedor, 1)
	if linhas := contarLinhas41(t, a.pool, `SELECT count(*) FROM stage_availabilities WHERE stage_id = '`+etapa.ID+`'`); linhas != 1 {
		t.Errorf("linhas de disponibilidade após disputa = %d, quer 1", linhas)
	}

	pedidoPerdedor := ligas.PedidoDeDisponibilidade{Disponivel: !disponivelVencedor, Revisao: revisaoPtrDeLigas(0)}
	if _, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapa.ID, pedidoPerdedor); !errors.Is(err, ligas.ErrConflitoRevisao) {
		t.Errorf("repetição do pedido perdedor: erro = %v, quer ErrConflitoRevisao", err)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapa.ID, atletaID, disponivelVencedor, 1)
	if linhas := contarLinhas41(t, a.pool, `SELECT count(*) FROM stage_availabilities`); linhas != 1 {
		t.Errorf("linhas de disponibilidade após repetição perdedora = %d, quer 1", linhas)
	}

	trocada, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapa.ID,
		ligas.PedidoDeDisponibilidade{Disponivel: !disponivelVencedor, Revisao: revisaoPtrDeLigas(1)})
	if err != nil {
		t.Fatalf("ResponderDisponibilidade() troca com revisão 1: %v", err)
	}
	if trocada.Revisao != 2 || trocada.Disponivel != !disponivelVencedor {
		t.Errorf("troca de disponibilidade = %+v, quer disponivel=%t/revisão 2", trocada, !disponivelVencedor)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapa.ID, atletaID, !disponivelVencedor, 2)

	// Autorização e validação recusam sem gravar nem alterar contagens.
	escrita := escritaNovaIntegridade43(agora)
	if _, err := a.servico.Criar(ctx, coachID, versaoCoach, escrita); !errors.Is(err, ligas.ErrPapelNaoAutorizado) {
		t.Errorf("Criar() por coach: erro = %v, quer ErrPapelNaoAutorizado", err)
	}
	if _, err := a.servico.Criar(ctx, inativoID, versaoInativo, escrita); !errors.Is(err, ligas.ErrPapelNaoAutorizado) {
		t.Errorf("Criar() por admin inativo: erro = %v, quer ErrPapelNaoAutorizado", err)
	}
	if _, err := a.servico.Criar(ctx, adminID, versaoAdmin+1, escrita); !errors.Is(err, ligas.ErrSessaoRevogada) {
		t.Errorf("Criar() com sessão revogada: erro = %v, quer ErrSessaoRevogada", err)
	}
	if _, err := a.servico.ResponderDisponibilidade(ctx, outraCategoriaID, versaoOutra, etapa.ID,
		ligas.PedidoDeDisponibilidade{Disponivel: true, Revisao: revisaoPtrDeLigas(0)}); !errors.Is(err, ligas.ErrNaoEncontrado) {
		t.Errorf("disponibilidade de atleta de outra categoria: erro = %v, quer ErrNaoEncontrado", err)
	}
	if _, err := a.servico.ResponderDisponibilidade(ctx, adminID, versaoAdmin, etapa.ID,
		ligas.PedidoDeDisponibilidade{Disponivel: true, Revisao: revisaoPtrDeLigas(0)}); !errors.Is(err, ligas.ErrPapelNaoAutorizado) {
		t.Errorf("disponibilidade por admin: erro = %v, quer ErrPapelNaoAutorizado", err)
	}
	// A revisão da disponibilidade do atleta não altera a revisão da etapa:
	// a etapa segue na 1. Uma edição válida avança para 2 e torna a revisão 1
	// comprovadamente obsoleta para a tentativa seguinte, que conflita sem
	// gravar.
	if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, etapa.ID,
		escritaDeEtapaIntegridade43(etapa, revisaoPtrDeLigas(0), "Local inválido 4.3")); !errors.Is(err, ligas.ErrValidacao) {
		t.Errorf("Editar() com revisão 0: erro = %v, quer ErrValidacao sem efeitos", err)
	}
	editada, err := a.servico.Editar(ctx, adminID, versaoAdmin, etapa.ID,
		escritaDeEtapaIntegridade43(etapa, revisaoPtrDeLigas(1), "Local válido 4.3"))
	if err != nil {
		t.Fatalf("Editar() válido com revisão 1: %v", err)
	}
	if editada.Revisao != 2 || editada.Local != "Local válido 4.3" {
		t.Errorf("etapa editada = %q/revisão %d, quer Local válido 4.3/2", editada.Local, editada.Revisao)
	}
	if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, etapa.ID,
		escritaDeEtapaIntegridade43(etapa, revisaoPtrDeLigas(1), "Local que não pode gravar")); !errors.Is(err, ligas.ErrConflitoRevisao) {
		t.Errorf("Editar() com revisão 1 após avanço para 2: erro = %v, quer ErrConflitoRevisao", err)
	}
	if total := contarEtapasDeLigasServico(t, a.pool); total != 1 {
		t.Errorf("etapas após tentativas negadas = %d, quer 1", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM stage_availabilities`); total != 1 {
		t.Errorf("disponibilidades após tentativas negadas = %d, quer 1", total)
	}
	detalhe, err := a.servico.DetalheDoAdmin(ctx, adminID, versaoAdmin, etapa.ID)
	if err != nil {
		t.Fatalf("DetalheDoAdmin() após tentativas negadas: %v", err)
	}
	if detalhe.Local != "Local válido 4.3" || detalhe.Revisao != 2 {
		t.Errorf("etapa após tentativas negadas = %q/revisão %d, quer Local válido 4.3/2", detalhe.Local, detalhe.Revisao)
	}
	revisaoAntesDoEncerramento := detalhe.Revisao

	// No instante exato do prazo a resposta já fecha; o job concorrente
	// persiste o estado e sobe a revisão uma única vez.
	a.fixarAgora(etapa.PrazoDisponibilidade)
	if _, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapa.ID,
		ligas.PedidoDeDisponibilidade{Disponivel: disponivelVencedor, Revisao: revisaoPtrDeLigas(2)}); !errors.Is(err, ligas.ErrPrazoEncerrado) {
		t.Errorf("disponibilidade no instante exato do prazo: erro = %v, quer ErrPrazoEncerrado", err)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapa.ID, atletaID, !disponivelVencedor, 2)

	dispararEncerramento := make(chan struct{})
	encerramentos := make(chan struct {
		quantidade int
		err        error
	}, 2)
	var esperaEncerramento sync.WaitGroup
	for i := 0; i < 2; i++ {
		esperaEncerramento.Add(1)
		go func() {
			defer esperaEncerramento.Done()
			<-dispararEncerramento
			quantidade, err := a.servico.EncerrarVencidas(ctx)
			encerramentos <- struct {
				quantidade int
				err        error
			}{quantidade, err}
		}()
	}
	close(dispararEncerramento)
	esperaEncerramento.Wait()
	close(encerramentos)
	somaEncerradas := 0
	for encerramento := range encerramentos {
		if encerramento.err != nil {
			t.Errorf("EncerrarVencidas() concorrente: erro = %v", encerramento.err)
		}
		somaEncerradas += encerramento.quantidade
	}
	if somaEncerradas != 1 {
		t.Errorf("etapas encerradas pelas duas passagens concorrentes = %d, quer 1", somaEncerradas)
	}
	linha := exigirEstadoDeLigas(t, a.pool, etapa.ID, "closed_waiting_list")
	if linha.Revisao != revisaoAntesDoEncerramento+1 {
		t.Errorf("revisão após encerramento = %d, quer %d (a anterior + o encerramento uma vez)",
			linha.Revisao, revisaoAntesDoEncerramento+1)
	}
	if restantes, err := a.servico.EncerrarVencidas(ctx); err != nil {
		t.Errorf("EncerrarVencidas() repetido: erro = %v", err)
	} else if restantes != 0 {
		t.Errorf("EncerrarVencidas() repetido = %d, quer 0", restantes)
	}
	if depois := exigirEstadoDeLigas(t, a.pool, etapa.ID, "closed_waiting_list"); depois.Revisao != revisaoAntesDoEncerramento+1 {
		t.Errorf("revisão após encerramento repetido = %d, quer %d preservada",
			depois.Revisao, revisaoAntesDoEncerramento+1)
	}
	if _, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapa.ID,
		ligas.PedidoDeDisponibilidade{Disponivel: disponivelVencedor, Revisao: revisaoPtrDeLigas(2)}); !errors.Is(err, ligas.ErrPrazoEncerrado) {
		t.Errorf("disponibilidade após encerramento persistido: erro = %v, quer ErrPrazoEncerrado", err)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapa.ID, atletaID, !disponivelVencedor, 2)
}

// TestIntegridade43PublicacaoConcorrenteSelecaoUnica fixa que duas
// publicações concorrentes com a mesma revisão e seleções distintas gravam
// apenas a lista, os avisos e as entregas da vencedora; a perdedora responde
// conflito e repetir não altera contagens.
func TestIntegridade43PublicacaoConcorrenteSelecaoUnica(t *testing.T) {
	agora := time.Date(2031, time.February, 10, 15, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	admin1, versao1 := a.criarConta(t, "integridade.publicacao.admin1@siena.invalid", "admin", "active")
	admin2, versao2 := a.criarConta(t, "integridade.publicacao.admin2@siena.invalid", "admin", "active")
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa Integral 4.3 Publicação",
		Inicio:               agora.Add(48 * time.Hour),
		PrazoDisponibilidade: agora.Add(-2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		Vagas:                vagasCompletasConvocacao31(2, 2, 1, 1, 1, 1),
	})
	atleta1, _ := a.criarAtletaAvisos41(t, "integridade.publicacao.atleta1@siena.invalid",
		"Atleta Um 4.3", "fem_base", "active", true, false)
	sub1, _, _ := criarInscricaoAvisos41(t, a.pool, atleta1)
	atleta2, _ := a.criarAtletaAvisos41(t, "integridade.publicacao.atleta2@siena.invalid",
		"Atleta Dois 4.3", "fem_base", "active", true, false)
	sub2, _, _ := criarInscricaoAvisos41(t, a.pool, atleta2)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, atleta1, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, atleta2, true)

	type resultadoPublicacao43 struct {
		alvo  string
		lista ligas.ListaPublicada
		err   error
	}
	disparar := make(chan struct{})
	resultados := make(chan resultadoPublicacao43, 2)
	var espera sync.WaitGroup
	for _, caso := range []struct {
		adminID string
		versao  int
		alvo    string
	}{{admin1, versao1, atleta1}, {admin2, versao2, atleta2}} {
		caso := caso
		espera.Add(1)
		go func() {
			defer espera.Done()
			<-disparar
			lista, err := a.servico.Publicar(ctx, caso.adminID, caso.versao, etapaID, ligas.PedidoDePublicacao{
				Revisao:    2,
				Convocados: []ligas.Selecionado{{AtletaID: caso.alvo, Grupo: "setter"}},
			})
			resultados <- resultadoPublicacao43{alvo: caso.alvo, lista: lista, err: err}
		}()
	}
	close(disparar)
	espera.Wait()
	close(resultados)

	vencedor := ""
	perdedor := ""
	for resultado := range resultados {
		if resultado.err == nil {
			if vencedor != "" {
				t.Errorf("publicação concorrente: mais de um vencedor (%q e %q)", vencedor, resultado.alvo)
			}
			vencedor = resultado.alvo
			if resultado.lista.Etapa.Estado != "published" || resultado.lista.Etapa.Revisao != 3 {
				t.Errorf("lista vencedora = %q/revisão %d, quer published/3",
					resultado.lista.Etapa.Estado, resultado.lista.Etapa.Revisao)
			}
			if len(resultado.lista.Convocados) != 1 || resultado.lista.Convocados[0].ID != resultado.alvo ||
				resultado.lista.Convocados[0].Grupo != "setter" {
				t.Errorf("convocados da vencedora = %+v, quer só %q como setter", resultado.lista.Convocados, resultado.alvo)
			}
			continue
		}
		if !errors.Is(resultado.err, ligas.ErrConflitoRevisao) {
			t.Errorf("publicação concorrente perdedora (%q): erro = %v, quer ErrConflitoRevisao", resultado.alvo, resultado.err)
		}
		perdedor = resultado.alvo
	}
	if vencedor == "" || perdedor == "" {
		t.Fatalf("publicação concorrente: vencedor=%q perdedor=%q, quer ambos definidos", vencedor, perdedor)
	}

	linha := exigirEstadoDeLigas(t, a.pool, etapaID, "published")
	if linha.Revisao != 3 || !linha.Publicado.Valid {
		t.Errorf("etapa publicada no banco = revisão %d published_at=%v, quer 3 com published_at", linha.Revisao, linha.Publicado)
	}
	convocados := lerConvocacoesConvocacao31(t, a.pool, etapaID)
	if len(convocados) != 1 || convocados[vencedor] != "setter" {
		t.Errorf("call_ups após disputa = %v, quer somente %q como setter", convocados, vencedor)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM call_ups WHERE stage_id = '`+etapaID+`'`); total != 1 {
		t.Errorf("total de call_ups após disputa = %d, quer 1", total)
	}

	chave := "callup_published:" + etapaID
	vencedorID, perdedorID := vencedor, perdedor
	vencedorSub, perdedorSub := sub1, sub2
	if vencedorID == atleta2 {
		vencedorSub, perdedorSub = sub2, sub1
	}
	exigirAvisoLiga41(t, "publicação concorrente/vencedor", a.pool, vencedorID,
		"callup_published", chave, etapaID, "fem_base")
	exigirSemAvisoLiga41(t, "publicação concorrente/perdedor", a.pool, perdedorID, "callup_published")
	exigirEntregaPorChave41(t, "publicação concorrente/vencedor", a.pool, vencedorSub, chave)
	exigirSemEntregaPorChave41(t, "publicação concorrente/perdedor", a.pool, perdedorSub, chave)
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 1 {
		t.Errorf("avisos totais após disputa = %d, quer 1 (só o convocado vencedor)", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 1 {
		t.Errorf("entregas totais após disputa = %d, quer 1 (só a inscrição do vencedor)", total)
	}

	if _, err := a.servico.Publicar(ctx, admin1, versao1, etapaID, ligas.PedidoDePublicacao{
		Revisao:    2,
		Convocados: []ligas.Selecionado{{AtletaID: perdedorID, Grupo: "setter"}},
	}); !errors.Is(err, ligas.ErrConflitoRevisao) {
		t.Errorf("repetição da seleção perdedora: erro = %v, quer ErrConflitoRevisao", err)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM call_ups`); total != 1 {
		t.Errorf("call_ups após repetição perdedora = %d, quer 1", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 1 {
		t.Errorf("avisos após repetição perdedora = %d, quer 1", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 1 {
		t.Errorf("entregas após repetição perdedora = %d, quer 1", total)
	}
}

// TestIntegridade43PublicacaoFalhaParcialDesfazERetentativaUnica prova que a
// falha ao enfileirar o push desfaz call_ups, estado, published_at, avisos e
// entregas da publicação inteira, e que a retentativa grava cada item uma
// única vez; repetir depois conflita sem alterar contagens.
func TestIntegridade43PublicacaoFalhaParcialDesfazERetentativaUnica(t *testing.T) {
	agora := time.Date(2031, time.March, 10, 15, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "integridade.publicacao.atomica.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa Integral 4.3 Falha",
		Inicio:               agora.Add(48 * time.Hour),
		PrazoDisponibilidade: agora.Add(-2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		Vagas:                vagasCompletasConvocacao31(2, 2, 1, 1, 1, 1),
	})
	atleta1, _ := a.criarAtletaAvisos41(t, "integridade.publicacao.atomica1@siena.invalid",
		"Atleta Atômica Um 4.3", "fem_base", "active", true, false)
	sub1, _, _ := criarInscricaoAvisos41(t, a.pool, atleta1)
	atleta2, _ := a.criarAtletaAvisos41(t, "integridade.publicacao.atomica2@siena.invalid",
		"Atleta Atômica Dois 4.3", "fem_base", "active", false, false)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, atleta1, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, atleta2, true)

	pedido := ligas.PedidoDePublicacao{
		Revisao: 2,
		Convocados: []ligas.Selecionado{
			{AtletaID: atleta1, Grupo: "setter"},
			{AtletaID: atleta2, Grupo: "setter"},
		},
	}

	instalarFalhaNaFila41(t, a.pool)
	if _, err := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, pedido); err == nil {
		t.Fatal("Publicar() com falha na fila: erro = nil, quer falha dentro da transação")
	}
	linha := exigirEstadoDeLigas(t, a.pool, etapaID, "closed_waiting_list")
	if linha.Revisao != 2 || linha.Publicado.Valid {
		t.Errorf("etapa após falha da publicação = revisão %d published_at=%v, quer 2 sem published_at", linha.Revisao, linha.Publicado)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM call_ups`); total != 0 {
		t.Errorf("call_ups após falha = %d, quer 0", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos após falha = %d, quer 0", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 0 {
		t.Errorf("entregas após falha = %d, quer 0", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM stage_availabilities`); total != 2 {
		t.Errorf("disponibilidades após falha = %d, quer 2 preservadas", total)
	}
	removerFalhaNaFila41(t, a.pool)

	publicada, err := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, pedido)
	if err != nil {
		t.Fatalf("Publicar() retentativa após remover a falha: %v", err)
	}
	if publicada.Etapa.Estado != "published" || publicada.Etapa.Revisao != 3 || len(publicada.Convocados) != 2 {
		t.Errorf("publicação retentada = %+v, quer published/revisão 3 com 2 convocados", publicada)
	}
	linha = exigirEstadoDeLigas(t, a.pool, etapaID, "published")
	if linha.Revisao != 3 || !linha.Publicado.Valid {
		t.Errorf("etapa após retentativa = revisão %d published_at=%v, quer 3 com published_at", linha.Revisao, linha.Publicado)
	}
	if convocados := lerConvocacoesConvocacao31(t, a.pool, etapaID); len(convocados) != 2 {
		t.Errorf("call_ups após retentativa = %d, quer 2", len(convocados))
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 2 {
		t.Errorf("avisos após retentativa = %d, quer 2 (um por convocado)", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 1 {
		t.Errorf("entregas após retentativa = %d, quer 1 (só o opt-in com inscrição)", total)
	}
	chave := "callup_published:" + etapaID
	exigirAvisoLiga41(t, "publicação retentada/atleta1", a.pool, atleta1, "callup_published", chave, etapaID, "fem_base")
	exigirAvisoLiga41(t, "publicação retentada/atleta2", a.pool, atleta2, "callup_published", chave, etapaID, "fem_base")
	exigirEntregaPorChave41(t, "publicação retentada/push", a.pool, sub1, chave)

	if _, err := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, pedido); !errors.Is(err, ligas.ErrConflitoRevisao) {
		t.Errorf("republicar com a mesma revisão: erro = %v, quer ErrConflitoRevisao", err)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM call_ups`); total != 2 {
		t.Errorf("call_ups após repetição = %d, quer 2", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 2 {
		t.Errorf("avisos após repetição = %d, quer 2", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 1 {
		t.Errorf("entregas após repetição = %d, quer 1", total)
	}
}

// TestIntegridade43EditarECancelarFalhaParcialEAutorizacao prova que a mesma
// atomicidade vale para edição de logística e cancelamento: falha na fila não
// deixa estado, aviso nem entrega; removida a falha, a mutação grava e avisa
// uma única vez; repetir com revisão antiga não duplica nada; e papel sem
// permissão não altera a etapa.
func TestIntegridade43EditarECancelarFalhaParcialEAutorizacao(t *testing.T) {
	agora := time.Date(2031, time.April, 10, 15, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "integridade.edicao.admin@siena.invalid", "admin", "active")
	coachID, versaoCoach := a.criarConta(t, "integridade.edicao.coach@siena.invalid", "coach", "active")
	atletaID, _ := a.criarAtletaAvisos41(t, "integridade.edicao.atleta@siena.invalid",
		"Atleta Edição 4.3", "fem_base", "active", true, false)
	subID, _, _ := criarInscricaoAvisos41(t, a.pool, atletaID)
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa Integral 4.3 Edição",
		Inicio:               agora.Add(72 * time.Hour),
		PrazoDisponibilidade: agora.Add(24 * time.Hour),
		PrevisaoPublicacao:   agora.Add(48 * time.Hour),
		Estado:               "open_availability",
		Revisao:              1,
		Vagas:                vagasCompletasConvocacao31(1, 1, 1, 1, 1, 1),
	})
	etapa, err := a.servico.DetalheDoAdmin(ctx, adminID, versaoAdmin, etapaID)
	if err != nil {
		t.Fatalf("DetalheDoAdmin() etapa inicial: %v", err)
	}

	pedidoEdicao := escritaDeEtapaIntegridade43(etapa, revisaoPtrDeLigas(1), "Ginásio Editado 4.3")
	instalarFalhaNaFila41(t, a.pool)
	if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, etapaID, pedidoEdicao); err == nil {
		t.Fatal("Editar() com falha na fila: erro = nil, quer falha dentro da transação")
	}
	linha := exigirEstadoDeLigas(t, a.pool, etapaID, "open_availability")
	if linha.Revisao != 1 {
		t.Errorf("revisão após edição falha = %d, quer 1 preservada", linha.Revisao)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 0 {
		t.Errorf("avisos após edição falha = %d, quer 0", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 0 {
		t.Errorf("entregas após edição falha = %d, quer 0", total)
	}
	removerFalhaNaFila41(t, a.pool)

	if _, err := a.servico.Editar(ctx, coachID, versaoCoach, etapaID, pedidoEdicao); !errors.Is(err, ligas.ErrPapelNaoAutorizado) {
		t.Errorf("Editar() por coach: erro = %v, quer ErrPapelNaoAutorizado", err)
	}
	editada, err := a.servico.Editar(ctx, adminID, versaoAdmin, etapaID, pedidoEdicao)
	if err != nil {
		t.Fatalf("Editar() retentativa sem falha: %v", err)
	}
	if editada.Revisao != 2 || editada.Local != "Ginásio Editado 4.3" {
		t.Errorf("etapa editada = %q/revisão %d, quer Ginásio Editado 4.3/2", editada.Local, editada.Revisao)
	}
	chaveAtualizada := "league_stage_updated:" + etapaID + ":2"
	exigirAvisoLiga41(t, "edição retentada", a.pool, atletaID, "league_stage_updated", chaveAtualizada, etapaID, "fem_base")
	exigirEntregaPorChave41(t, "edição retentada", a.pool, subID, chaveAtualizada)
	if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, etapaID,
		escritaDeEtapaIntegridade43(etapa, revisaoPtrDeLigas(1), "Outro local 4.3")); !errors.Is(err, ligas.ErrConflitoRevisao) {
		t.Errorf("Editar() repetido com revisão 1: erro = %v, quer ErrConflitoRevisao", err)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 1 {
		t.Errorf("avisos após edição repetida = %d, quer 1", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 1 {
		t.Errorf("entregas após edição repetida = %d, quer 1", total)
	}

	instalarFalhaNaFila41(t, a.pool)
	if _, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, etapaID, 2); err == nil {
		t.Fatal("Cancelar() com falha na fila: erro = nil, quer falha dentro da transação")
	}
	linha = exigirEstadoDeLigas(t, a.pool, etapaID, "open_availability")
	if linha.Revisao != 2 || linha.Cancelado.Valid {
		t.Errorf("etapa após cancelamento falho = revisão %d cancelled_at=%v, quer 2 sem cancelled_at", linha.Revisao, linha.Cancelado)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 1 {
		t.Errorf("avisos após cancelamento falho = %d, quer 1 preservado", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 1 {
		t.Errorf("entregas após cancelamento falho = %d, quer 1 preservada", total)
	}
	removerFalhaNaFila41(t, a.pool)

	cancelada, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, etapaID, 2)
	if err != nil {
		t.Fatalf("Cancelar() retentativa sem falha: %v", err)
	}
	if cancelada.Estado != "cancelled" || cancelada.Revisao != 3 {
		t.Errorf("etapa cancelada = %q/revisão %d, quer cancelled/3", cancelada.Estado, cancelada.Revisao)
	}
	linha = exigirEstadoDeLigas(t, a.pool, etapaID, "cancelled")
	if linha.Revisao != 3 || !linha.Cancelado.Valid {
		t.Errorf("etapa cancelada no banco = revisão %d cancelled_at=%v, quer 3 com cancelled_at", linha.Revisao, linha.Cancelado)
	}
	chaveCancelada := "league_stage_cancelled:" + etapaID
	exigirAvisoLiga41(t, "cancelamento retentado", a.pool, atletaID, "league_stage_cancelled", chaveCancelada, etapaID, "fem_base")
	exigirEntregaPorChave41(t, "cancelamento retentado", a.pool, subID, chaveCancelada)
	if _, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, etapaID, 2); !errors.Is(err, ligas.ErrConflitoRevisao) {
		t.Errorf("Cancelar() repetido com revisão 2: erro = %v, quer ErrConflitoRevisao", err)
	}
	if _, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, etapaID, 3); !errors.Is(err, ligas.ErrAlteracaoNaoPermitida) {
		t.Errorf("Cancelar() repetido com revisão 3: erro = %v, quer ErrAlteracaoNaoPermitida", err)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM notifications`); total != 2 {
		t.Errorf("avisos após cancelamento repetido = %d, quer 2 (atualização + cancelamento)", total)
	}
	if total := contarLinhas41(t, a.pool, `SELECT count(*) FROM push_deliveries`); total != 2 {
		t.Errorf("entregas após cancelamento repetido = %d, quer 2 (atualização + cancelamento)", total)
	}
}
