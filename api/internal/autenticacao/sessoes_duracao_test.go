package autenticacao

import (
	"testing"
	"testing/synctest"
)

// A limpeza da biblioteca consultaria o banco a cada 5 minutos, mesmo sem uso.
// Uma rotina ainda viva no fim da bolha derruba o teste.
func TestArmazenamentoNaoLigaLimpezaPeriodica(t *testing.T) {
	synctest.Test(t, func(*testing.T) {
		novoArmazenamentoDeSessoes(nil)
	})
}
