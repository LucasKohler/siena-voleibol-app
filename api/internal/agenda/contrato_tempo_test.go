//go:build contrato13

package agenda_test

// Contrato 1.3 (cobertura-e2e-integral) — virada de mês civil da Agenda em
// America/Sao_Paulo, com o relógio injetado que agenda.NovoServicoComRelogio
// já aceita. Congela para a 1.4, sem alterar as asserções depois:
//
//   - a janela do mês é semiaberta [dia 1 às 00:00, dia 1 do mês seguinte
//     às 00:00) no fuso do clube: a atividade exatamente à meia-noite do
//     dia 1 pertence ao mês que começa (inclusive), e a atividade
//     exatamente à meia-noite do dia 1 do mês seguinte já é do mês seguinte
//     (exclusiva no fim) — um segundo antes da virada ainda é o mês velho;
//   - a consulta sem o parâmetro mes usa o mês civil do relógio: em
//     31/03 23:59:59 (SP) é 2027-03; exatamente em 01/04 00:00:00 (SP) já
//     é 2027-04, com os itens trocados pela releitura;
//   - os próximos itens são estritamente futuros (starts_at > agora): um
//     segundo antes do início o item aparece; exatamente no início, não.
//
// Seleção explícita (a suíte padrão, sem a tag, nem compila este arquivo):
//
//	go test -tags contrato13 ./internal/agenda/ -run TestContrato13Agenda -count=1 -v
//
// (a partir de api/, com SIENA_TEST_DATABASE_URL; reaproveita o pool e as
// contas sintéticas de consulta_test.go deste pacote.)

import (
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/agenda"
)

// IDs fixos das ocorrências do contrato: fevereiro-final, virada de março,
// meio de março e virada de abril, todos na categoria da atleta.
const (
	eventoContrato13Fev   = "00000000-0000-4000-8000-00000000c001"
	eventoContrato13Mar1  = "00000000-0000-4000-8000-00000000c002"
	eventoContrato13Mar15 = "00000000-0000-4000-8000-00000000c003"
	eventoContrato13Abr1  = "00000000-0000-4000-8000-00000000c004"
)

// inserirEventoContrato13 grava uma publicação e a ocorrência pedida,
// como a massa da Agenda (pedido de criação + evento vigente).
func inserirEventoContrato13(t *testing.T, a *ambienteConsultaAgenda31, adminID, eventoID, pedidoID, titulo string, inicio time.Time) {
	t.Helper()
	ctx := t.Context()
	if _, err := a.pool.Exec(ctx, `
INSERT INTO club_event_creation_requests (id, admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, $2::uuid, $3,
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')`,
		pedidoID, adminID, "contrato13-"+eventoID); err != nil {
		t.Fatalf("gravar o pedido do evento %q: %v", titulo, err)
	}
	if _, err := a.pool.Exec(ctx, `
INSERT INTO club_events (id, creation_request_id, category_id, type, title, starts_at, location, revision, cancelled_at)
VALUES ($1::uuid, $2::uuid, 'fem_base', 'social', $3, $4, 'Quadra do Contrato', 1, NULL)`,
		eventoID, pedidoID, titulo, inicio); err != nil {
		t.Fatalf("gravar o evento %q: %v", titulo, err)
	}
}

// idsDosItensContrato13 projeta só os IDs, na ordem devolvida.
func idsDosItensContrato13(itens []agenda.ItemDaAgenda) []string {
	ids := make([]string, 0, len(itens))
	for _, item := range itens {
		ids = append(ids, item.ID)
	}
	return ids
}

func TestContrato13AgendaViradaDeMesSemiaberta(t *testing.T) {
	a := novoAmbienteConsultaAgenda31(t)
	ctx := t.Context()

	atletaID, versaoAtleta := a.criarAtletaConsulta31(t,
		"contrato13.agenda.atleta@siena.invalid", "Atleta do Contrato de Agenda", "fem_base", "active")
	adminID, _ := a.criarContaConsulta31(t, "contrato13.agenda.admin@siena.invalid", "admin", "active")

	// Instantes absolutos das meias-noites civis de America/Sao_Paulo
	// (UTC−03:00, sem horário de verão): 01/03 00:00 SP = 03:00Z.
	fevFinal := time.Date(2027, time.March, 1, 2, 59, 59, 0, time.UTC)   // 28/02 23:59:59 SP
	viradaMarco := time.Date(2027, time.March, 1, 3, 0, 0, 0, time.UTC)   // 01/03 00:00:00 SP
	meioMarco := time.Date(2027, time.March, 15, 15, 0, 0, 0, time.UTC)   // 15/03 12:00 SP
	viradaAbril := time.Date(2027, time.April, 1, 3, 0, 0, 0, time.UTC)   // 01/04 00:00:00 SP
	ultimoSegundoMarco := viradaAbril.Add(-time.Second)                  // 31/03 23:59:59 SP

	inserirEventoContrato13(t, a, adminID, eventoContrato13Fev,
		"00000000-0000-4000-8000-00000000c101", "Evento Contrato Fev Final", fevFinal)
	inserirEventoContrato13(t, a, adminID, eventoContrato13Mar1,
		"00000000-0000-4000-8000-00000000c102", "Evento Contrato Virada Marco", viradaMarco)
	inserirEventoContrato13(t, a, adminID, eventoContrato13Mar15,
		"00000000-0000-4000-8000-00000000c103", "Evento Contrato Meio Marco", meioMarco)
	inserirEventoContrato13(t, a, adminID, eventoContrato13Abr1,
		"00000000-0000-4000-8000-00000000c104", "Evento Contrato Virada Abril", viradaAbril)

	relogioAtual := ultimoSegundoMarco
	servico := agenda.NovoServicoComRelogio(a.pool, func() time.Time { return relogioAtual })

	// Janela explícita de março: [01/03, 01/04) — inclui a virada de março
	// (início inclusivo), exclui fevereiro-final e a virada de abril
	// (fim exclusivo), em ordem cronológica.
	marco, err := servico.ItensDoMes(ctx, atletaID, versaoAtleta, "2027-03")
	if err != nil {
		t.Fatalf("ItensDoMes 2027-03: %v", err)
	}
	if marco.Mes != "2027-03" {
		t.Fatalf("mês devolvido = %q, quer 2027-03", marco.Mes)
	}
	esperadosMarco := []string{eventoContrato13Mar1, eventoContrato13Mar15}
	obtidos := idsDosItensContrato13(marco.Itens)
	if len(obtidos) != len(esperadosMarco) {
		t.Fatalf("itens de 2027-03 = %v, quer %v", obtidos, esperadosMarco)
	}
	for i, esperado := range esperadosMarco {
		if obtidos[i] != esperado {
			t.Fatalf("itens de 2027-03 = %v, quer %v (início inclusivo, fim exclusivo)", obtidos, esperadosMarco)
		}
	}

	fevereiro, err := servico.ItensDoMes(ctx, atletaID, versaoAtleta, "2027-02")
	if err != nil {
		t.Fatalf("ItensDoMes 2027-02: %v", err)
	}
	if ids := idsDosItensContrato13(fevereiro.Itens); len(ids) != 1 || ids[0] != eventoContrato13Fev {
		t.Fatalf("itens de 2027-02 = %v, quer só %q", ids, eventoContrato13Fev)
	}

	abril, err := servico.ItensDoMes(ctx, atletaID, versaoAtleta, "2027-04")
	if err != nil {
		t.Fatalf("ItensDoMes 2027-04: %v", err)
	}
	if ids := idsDosItensContrato13(abril.Itens); len(ids) != 1 || ids[0] != eventoContrato13Abr1 {
		t.Fatalf("itens de 2027-04 = %v, quer só %q", ids, eventoContrato13Abr1)
	}

	// Sem parâmetro, um segundo antes da virada: ainda março.
	corrente1, err := servico.ItensDoMes(ctx, atletaID, versaoAtleta, "")
	if err != nil {
		t.Fatalf("ItensDoMes sem mes em 31/03 23:59:59 SP: %v", err)
	}
	if corrente1.Mes != "2027-03" {
		t.Fatalf("mês corrente um segundo antes da virada = %q, quer 2027-03", corrente1.Mes)
	}

	// Sem parâmetro, exatamente à meia-noite de 01/04: já abril, com os
	// itens da releitura trocados (persistência/fronteira observável).
	relogioAtual = viradaAbril
	corrente2, err := servico.ItensDoMes(ctx, atletaID, versaoAtleta, "")
	if err != nil {
		t.Fatalf("ItensDoMes sem mes em 01/04 00:00:00 SP: %v", err)
	}
	if corrente2.Mes != "2027-04" {
		t.Fatalf("mês corrente no instante exato da virada = %q, quer 2027-04", corrente2.Mes)
	}
	if ids := idsDosItensContrato13(corrente2.Itens); len(ids) != 1 || ids[0] != eventoContrato13Abr1 {
		t.Fatalf("itens do mês corrente após a virada = %v, quer só %q", ids, eventoContrato13Abr1)
	}

	// Próximos estritamente futuros: 1s antes do início o item é o próximo;
	// exatamente no início ele já não é.
	relogioAtual = viradaMarco.Add(-time.Second)
	proximos, err := servico.ProximosItens(ctx, atletaID, versaoAtleta)
	if err != nil {
		t.Fatalf("ProximosItens em virada−1s: %v", err)
	}
	if len(proximos) == 0 || proximos[0].ID != eventoContrato13Mar1 {
		t.Fatalf("próximo item em início−1s = %+v, quer primeiro %q", proximos, eventoContrato13Mar1)
	}

	relogioAtual = viradaMarco
	proximos, err = servico.ProximosItens(ctx, atletaID, versaoAtleta)
	if err != nil {
		t.Fatalf("ProximosItens no início exato: %v", err)
	}
	for _, item := range proximos {
		if item.ID == eventoContrato13Mar1 {
			t.Fatalf("próximos no instante exato do início incluem %q; quer estritamente futuros: %+v",
				eventoContrato13Mar1, proximos)
		}
	}
	if len(proximos) == 0 || proximos[0].ID != eventoContrato13Mar15 {
		t.Fatalf("próximo item no início exato = %+v, quer primeiro %q", proximos, eventoContrato13Mar15)
	}
}
