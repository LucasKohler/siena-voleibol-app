package push_test

// Regressão defensiva do achado Web Push 3: uma falha de conexão anterior à
// escrita do pedido é conhecida e pode ser tentada de novo, mas EOF ou reset
// depois de o corpo ter sido escrito, ou a perda da resposta, não provam que o
// provedor deixou de aceitar a entrega. Nesses casos o resultado precisa ser
// Indeterminado e o transporte não pode repetir o POST sozinho.
//
// O RoundTrip falso é local: a falha é devolvida sem servidor, sem DNS do
// provedor e sem rede.

import (
	"errors"
	"io"
	"net"
	"net/http"
	"syscall"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

func TestTransporteClassificaFalhaAntesDoEnvioEPerdaDepoisDaEscrita(t *testing.T) {
	casos := []struct {
		nome              string
		erro              error
		lerCorpo          bool
		querIndeterminado bool
	}{
		{
			// A conexão foi recusada antes de qualquer byte do pedido sair.
			nome:              "conexão recusada antes do envio",
			erro:              &net.OpError{Op: "dial", Net: "tcp", Err: syscall.ECONNREFUSED},
			lerCorpo:          false,
			querIndeterminado: false,
		},
		{
			// O pedido inteiro foi escrito e o provedor fechou antes da resposta.
			nome:              "EOF depois da escrita",
			erro:              io.ErrUnexpectedEOF,
			lerCorpo:          true,
			querIndeterminado: true,
		},
		{
			// O pedido foi escrito e a conexão foi reiniciada sem resposta.
			nome:              "reset depois da escrita",
			erro:              &net.OpError{Op: "read", Net: "tcp", Err: syscall.ECONNRESET},
			lerCorpo:          true,
			querIndeterminado: true,
		},
		{
			// A resposta se perdeu depois do envio; não há como saber se o
			// provedor a aceitou.
			nome:              "resposta perdida depois do envio",
			erro:              io.EOF,
			lerCorpo:          true,
			querIndeterminado: true,
		},
	}

	cfg := configuracaoDeTeste(t, provedorDeTeste)
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			tentativas := 0
			corpoLido := false
			cliente := &http.Client{Transport: rodadaDeTeste(func(req *http.Request) (*http.Response, error) {
				tentativas++
				if caso.lerCorpo {
					corpo, err := io.ReadAll(req.Body)
					if err != nil {
						t.Errorf("ler o corpo do pedido: %v", err)
					}
					corpoLido = len(corpo) > 0
				}
				return nil, caso.erro
			})}

			transporte, err := push.NovoTransporteVAPID(cfg, cliente)
			if err != nil {
				t.Fatalf("NovoTransporteVAPID() erro inesperado: %v", err)
			}
			resultado := transporte.Enviar(t.Context(), destinoDeTeste(t),
				push.Mensagem{Tipo: "registration_approved"}, 0)

			if !errors.Is(resultado.Erro, push.ErrEnvioTemporario) {
				t.Errorf("Erro = %v; querer ErrEnvioTemporario", resultado.Erro)
			}
			if resultado.Status != 0 {
				t.Errorf("Status = %d numa falha de rede; querer 0", resultado.Status)
			}
			if resultado.Indeterminado != caso.querIndeterminado {
				t.Errorf("Indeterminado = %v; querer %v (%s)", resultado.Indeterminado,
					caso.querIndeterminado, caso.nome)
			}
			if tentativas != 1 {
				t.Errorf("o transporte fez %d tentativas; querer 1 (sem retentativa automática)", tentativas)
			}
			if caso.lerCorpo && !corpoLido {
				t.Error("o RoundTrip devolveu a falha pós-escrita sem ter recebido o corpo do POST")
			}
			if !caso.lerCorpo && corpoLido {
				t.Error("a falha pré-envio leu o corpo, logo não é comprovadamente anterior à escrita")
			}
		})
	}
}
