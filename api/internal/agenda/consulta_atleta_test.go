package agenda

import (
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

// TestCombinarItensPropagaConvocacaoAbertaDaEtapa confere que o sinal
// calculado na projeção de ligas chega ao item unificado de origem liga,
// mantendo-o falso nas demais origens.
func TestCombinarItensPropagaConvocacaoAbertaDaEtapa(t *testing.T) {
	inicio := time.Date(2027, time.March, 10, 20, 0, 0, 0, time.UTC)
	itens := combinarItens(
		[]ItemDaAgenda{{Origem: "evento", ID: "00000000-0000-4000-8000-000000000003", Tipo: "friendly", Titulo: "Evento", Inicio: inicio, Local: "Ginásio", Destino: "/agenda?evento=3"}},
		[]ligas.EtapaDaAgenda{
			{ID: "00000000-0000-4000-8000-000000000001", Liga: "Liga", Titulo: "Aberta", Inicio: inicio, Local: "Quadra 1", ConvocacaoAberta: true},
			{ID: "00000000-0000-4000-8000-000000000002", Liga: "Liga", Titulo: "Fechada", Inicio: inicio, Local: "Quadra 2", ConvocacaoAberta: false},
		},
		nil,
	)
	if len(itens) != 3 {
		t.Fatalf("itens = %d, quer evento e duas etapas", len(itens))
	}
	porID := make(map[string]ItemDaAgenda, len(itens))
	for _, item := range itens {
		porID[item.ID] = item
	}
	if !porID["00000000-0000-4000-8000-000000000001"].ConvocacaoAberta {
		t.Errorf("etapa aberta sem ConvocacaoAberta no item unificado: %+v", porID["00000000-0000-4000-8000-000000000001"])
	}
	if porID["00000000-0000-4000-8000-000000000002"].ConvocacaoAberta {
		t.Errorf("etapa fechada marcada como aberta: %+v", porID["00000000-0000-4000-8000-000000000002"])
	}
	if porID["00000000-0000-4000-8000-000000000003"].ConvocacaoAberta {
		t.Errorf("evento marcado como convocação aberta: %+v", porID["00000000-0000-4000-8000-000000000003"])
	}
}

// TestProximoMes confere a virada de mês usada por mes_seguinte,
// inclusive dezembro para janeiro e valores fora do intervalo.
func TestProximoMes(t *testing.T) {
	casos := []struct {
		mes  int
		quer int
	}{
		{1, 2},
		{2, 3},
		{6, 7},
		{11, 12},
		{12, 1},
		{0, 1},
		{-1, 1},
		{13, 1},
	}
	for _, caso := range casos {
		if obtido := proximoMes(caso.mes); obtido != caso.quer {
			t.Errorf("proximoMes(%d) = %d, quer %d", caso.mes, obtido, caso.quer)
		}
	}
}
