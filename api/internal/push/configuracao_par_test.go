package push_test

// Regressão defensiva do achado Web Push 4: Validar precisa conferir que a
// chave pública e a privada formam o mesmo par P-256. Validar cada metade em
// separado aceita uma configuração em que o servidor assina com uma chave e
// anuncia outra, quebrando o VAPID só no provedor. A mensagem de erro continua
// genérica e nunca repete o material recebido.

import (
	"strings"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

func TestConfiguracaoValidarRecusaParVAPIDIncompativel(t *testing.T) {
	publicaA, privadaA := chavesVAPIDDeTeste(t)
	publicaB, privadaB := chavesVAPIDDeTeste(t)
	if publicaA == publicaB || privadaA == privadaB {
		t.Fatal("as duas chaves sintéticas coincidiram; gerar um par novo")
	}

	cfgValida := push.Configuracao{
		ChavePublica: publicaA,
		ChavePrivada: privadaA,
		Contato:      contatoDeTeste,
	}
	if err := cfgValida.Validar(); err != nil {
		t.Fatalf("Validar() recusou o par VAPID coerente: %v", err)
	}

	cfgIncompativel := push.Configuracao{
		ChavePublica: publicaA,
		ChavePrivada: privadaB,
		Contato:      contatoDeTeste,
	}
	err := cfgIncompativel.Validar()
	if err == nil {
		t.Fatal("Validar() aceitou chave pública de um par com a privada de outro")
	}
	for _, valor := range []string{publicaA, privadaB, contatoDeTeste} {
		if strings.Contains(err.Error(), valor) {
			t.Errorf("o erro expôs material da configuração: %s", err)
		}
	}
}
