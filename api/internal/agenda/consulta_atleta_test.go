package agenda

import "testing"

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
