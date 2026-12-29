package httpapi_test

import (
	"net/http"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

func TestRoteadorAvisaAGravacaoConcluida(t *testing.T) {
	a := novoAmbienteDeSessao(t, false)
	cookie := abrirSessao(t, a, a.atleta)
	sinais := 0
	roteador := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, a.sessoes,
		httpapi.ComSinalDeGravacao(func() { sinais++ }))

	exigirStatus(t, buscar(t, roteador, caminhoDaSessao, cookie), http.StatusOK)
	exigirStatus(t, enviar(t, roteador, caminhoDoLogout, nil, "http://malicioso.invalid", cookie), http.StatusForbidden)
	if sinais != 0 {
		t.Fatalf("leitura e pedido recusado avisaram %d vezes", sinais)
	}
	exigirStatus(t, enviar(t, roteador, caminhoDoLogout, nil, origemDaWeb, cookie), http.StatusNoContent)
	if sinais != 1 {
		t.Errorf("sinais = %d, quer 1", sinais)
	}
}
