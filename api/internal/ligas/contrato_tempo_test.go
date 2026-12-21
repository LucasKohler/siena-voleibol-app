//go:build contrato13

package ligas_test

// Contrato 1.3 (cobertura-e2e-integral) — prazo de disponibilidade de liga
// e o job de encerramento no mesmo instante-limite, com o relógio injetado
// que ligas.NovoServicoComRelogio já aceita. Congela a dupla semântica que a
// 1.4 exercitará no ambiente descartável, sem alterar as asserções depois:
//
//   - a RESPOSTA está aberta somente enquanto agora < prazo (limite
//     EXCLUSIVO): um segundo antes grava e persiste; no instante exato do
//     prazo a leitura já projeta disponibilidade_aberta=false, mesmo com o
//     estado persistido ainda open_availability, e a gravação é recusada
//     com ErrPrazoEncerrado sem tocar a resposta;
//   - o JOB persiste o encerramento quando prazo <= agora (limite
//     INCLUSIVO): no instante exato encerra uma única vez (revisão +1);
//     repetir devolve 0 e não incrementa de novo.
//
// Seleção explícita (a suíte padrão, sem a tag, nem compila este arquivo):
//
//	go test -tags contrato13 ./internal/ligas/ -run TestContrato13Ligas -count=1 -v
//
// (a partir de api/, com SIENA_TEST_DATABASE_URL; reaproveita o ambiente de
// etapas_test.go deste pacote.)

import (
	"errors"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

func TestContrato13LigasPrazoExclusivoNaRespostaInclusivoNoJob(t *testing.T) {
	// 12h00 em America/Sao_Paulo expresso em UTC (sem horário de verão).
	prazo := time.Date(2027, time.March, 12, 15, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, prazo.Add(-time.Second))
	ctx := t.Context()

	atletaID, versaoAtleta := a.criarAtleta(t, "contrato13.ligas.atleta@siena.invalid",
		"Atleta do Contrato de Ligas", "fem_base", "active")

	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Categoria:            "fem_base",
		Titulo:               "Etapa do Contrato de Ligas",
		Inicio:               prazo.Add(48 * time.Hour),
		PrazoDisponibilidade: prazo,
		PrevisaoPublicacao:   prazo.Add(24 * time.Hour),
	})

	// ANTES (prazo−1s): aberta na leitura e a resposta grava, persistida.
	detalhe, err := a.servico.DetalheDoAtleta(ctx, atletaID, versaoAtleta, etapaID)
	if err != nil {
		t.Fatalf("detalhe em prazo−1s: %v", err)
	}
	if !detalhe.DisponibilidadeAberta {
		t.Fatal("disponibilidade_aberta em prazo−1s = false, quer true")
	}
	gravada, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapaID,
		ligas.PedidoDeDisponibilidade{Disponivel: true, Revisao: revisaoPtrDeLigas(0)})
	if err != nil {
		t.Fatalf("responder em prazo−1s: %v", err)
	}
	if !gravada.Disponivel || gravada.Revisao != 1 {
		t.Fatalf("gravação em prazo−1s = %+v, quer true/1", gravada)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapaID, atletaID, true, 1)

	// NO LIMITE EXATO (agora == prazo): a resposta já fechou (exclusivo),
	// mas o estado persistido segue open_availability até o job rodar.
	a.fixarAgora(prazo)
	detalhe, err = a.servico.DetalheDoAtleta(ctx, atletaID, versaoAtleta, etapaID)
	if err != nil {
		t.Fatalf("detalhe no instante do prazo: %v", err)
	}
	if detalhe.DisponibilidadeAberta {
		t.Fatal("disponibilidade_aberta no instante do prazo = true, quer false (limite exclusivo)")
	}
	if detalhe.Estado != "open_availability" {
		t.Errorf("estado persistido no instante do prazo = %q, quer open_availability (job ainda não rodou)", detalhe.Estado)
	}
	if _, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapaID,
		ligas.PedidoDeDisponibilidade{Disponivel: false, Revisao: revisaoPtrDeLigas(1)}); !errors.Is(err, ligas.ErrPrazoEncerrado) {
		t.Fatalf("responder no instante do prazo: erro = %v, quer ErrPrazoEncerrado", err)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapaID, atletaID, true, 1)

	// JOB no limite exato (INCLUSIVO): encerra uma vez, revisão +1.
	encerradas, err := a.servico.EncerrarVencidas(ctx)
	if err != nil {
		t.Fatalf("EncerrarVencidas no instante do prazo: %v", err)
	}
	if encerradas != 1 {
		t.Fatalf("EncerrarVencidas no instante do prazo encerrou %d, quer exatamente 1", encerradas)
	}
	depois := exigirEstadoDeLigas(t, a.pool, etapaID, "closed_waiting_list")
	if depois.Revisao != 2 {
		t.Errorf("revisão após o encerramento no limite = %d, quer 2 (1 + o encerramento)", depois.Revisao)
	}

	// Repetir no mesmo instante: zero, sem nova revisão nem nova contagem.
	encerradas, err = a.servico.EncerrarVencidas(ctx)
	if err != nil {
		t.Fatalf("EncerrarVencidas repetido: %v", err)
	}
	if encerradas != 0 {
		t.Fatalf("EncerrarVencidas repetido encerrou %d, quer 0", encerradas)
	}
	if repetida := lerEtapaNoBancoDeLigas(t, a.pool, etapaID); repetida.Revisao != depois.Revisao {
		t.Errorf("repetir o job mudou a revisão: %d → %d", depois.Revisao, repetida.Revisao)
	}

	// DEPOIS (prazo+1s): a resposta segue recusada — agora já pelo estado
	// persistido encerrado — e o banco guarda a resposta original.
	a.fixarAgora(prazo.Add(time.Second))
	if _, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapaID,
		ligas.PedidoDeDisponibilidade{Disponivel: false, Revisao: revisaoPtrDeLigas(1)}); !errors.Is(err, ligas.ErrPrazoEncerrado) {
		t.Fatalf("responder em prazo+1s: erro = %v, quer ErrPrazoEncerrado", err)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapaID, atletaID, true, 1)
	exigirEstadoDeLigas(t, a.pool, etapaID, "closed_waiting_list")
}
