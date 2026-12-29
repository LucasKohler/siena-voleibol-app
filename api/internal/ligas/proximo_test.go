package ligas_test

import (
	"testing"
	"time"
)

func TestProximoPrazoConsideraSoEtapasAbertas(t *testing.T) {
	agora := time.Date(2027, time.March, 1, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	etapa := func(prazo time.Time, estado string) string {
		return inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
			Categoria: "fem_base", Titulo: "Etapa " + estado, Estado: estado,
			PrazoDisponibilidade: prazo,
			PrevisaoPublicacao:   prazo.Add(24 * time.Hour),
			Inicio:               prazo.Add(48 * time.Hour),
		})
	}
	exigir := func(quer *time.Time) {
		t.Helper()
		prazo, ha, err := a.servico.ProximoPrazo(t.Context())
		if err != nil {
			t.Fatalf("ProximoPrazo: %v", err)
		}
		if ha != (quer != nil) {
			t.Fatalf("há prazo = %v (%v), quer %v", ha, prazo, quer != nil)
		}
		if quer != nil && !prazo.Equal(*quer) {
			t.Errorf("próximo prazo = %v, quer %v", prazo, *quer)
		}
	}

	exigir(nil)
	for _, estado := range []string{"published", "cancelled", "closed_waiting_list"} {
		etapa(agora.Add(time.Hour), estado)
	}
	exigir(nil)

	etapa(agora.Add(72*time.Hour), "open_availability")
	menor := agora.Add(24 * time.Hour)
	etapa(menor, "open_availability")
	exigir(&menor)

	// Prazo vencido e ainda não encerrado: o trabalho é agora.
	vencido := menor.Add(time.Minute)
	a.fixarAgora(vencido)
	exigir(&vencido)
	if encerradas, err := a.servico.EncerrarVencidas(t.Context()); err != nil || encerradas != 1 {
		t.Fatalf("EncerrarVencidas = %d, %v; quer 1, nil", encerradas, err)
	}
	restante := agora.Add(72 * time.Hour)
	exigir(&restante)
}
