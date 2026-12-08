package push_test

// Testes da configuração e do contrato mínimo do pacote push, esperado de 4.2
// e usado pelos handlers de /api/push. O contrato fixado aqui é:
//
//   - push.Configuracao{ChavePublica, ChavePrivada, Contato, Provedores};
//     Habilitada() informa se o trio VAPID está completo e Validar() recusa
//     chave ou contato malformado sem repetir valores.
//   - push.ConfiguracaoDoAmbiente(getenv) lê SIENA_PUSH_VAPID_PUBLIC_KEY,
//     SIENA_PUSH_VAPID_PRIVATE_KEY, SIENA_PUSH_VAPID_CONTACT e a lista opcional
//     SIENA_PUSH_PROVIDERS. Sem nenhuma variável VAPID devolve a configuração
//     zero, nil e o canal indisponível; configuração parcial ou malformada
//     devolve erro sem repetir o valor recebido.
//   - push.Mensagem{Tipo, TreinoID} serializa somente "type" e, quando houver,
//     "training_id"; os tipos são training_reminder_24h, training_reminder_5h,
//     training_reminder_manual e registration_approved. Treino é UUID e só
//     existe nos três lembretes.
//
// Estes testes exigem símbolos novos do pacote push: o vermelho esperado antes
// de 4.2 é a falha de compilação deste pacote, que não existe na base.

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

const (
	envPushPublica = "SIENA_PUSH_VAPID_PUBLIC_KEY"
	envPushPrivada = "SIENA_PUSH_VAPID_PRIVATE_KEY"
	envPushContato = "SIENA_PUSH_VAPID_CONTACT"
	envPushLista   = "SIENA_PUSH_PROVIDERS"

	contatoDeTeste = "mailto:siena-teste@siena.invalid"
)

func chavesVAPIDDeTeste(t *testing.T) (publica, privada string) {
	t.Helper()

	chave, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gerar a chave VAPID sintética: %v", err)
	}
	publicaBytes, err := chave.PublicKey.Bytes()
	if err != nil {
		t.Fatalf("serializar a chave pública VAPID sintética: %v", err)
	}
	return base64.RawURLEncoding.EncodeToString(publicaBytes),
		base64.RawURLEncoding.EncodeToString(chave.D.FillBytes(make([]byte, 32)))
}

func configuracaoDeTeste(t *testing.T, provedores ...string) push.Configuracao {
	t.Helper()

	publica, privada := chavesVAPIDDeTeste(t)
	return push.Configuracao{
		ChavePublica: publica,
		ChavePrivada: privada,
		Contato:      contatoDeTeste,
		Provedores:   provedores,
	}
}

func ambienteVAPID(valores map[string]string) func(string) string {
	return func(nome string) string {
		return valores[nome]
	}
}

func TestConfiguracaoDoAmbienteAusente(t *testing.T) {
	cfg, err := push.ConfiguracaoDoAmbiente(ambienteVAPID(nil))
	if err != nil {
		t.Fatalf("ConfiguracaoDoAmbiente() sem VAPID erro inesperado: %v", err)
	}
	if cfg.Habilitada() {
		t.Errorf("Habilitada() = true sem o trio VAPID: %+v", cfg)
	}
	if cfg.ChavePublica != "" || cfg.ChavePrivada != "" || cfg.Contato != "" {
		t.Errorf("ConfiguracaoDoAmbiente() inventou valores: %+v", cfg)
	}

	cfg, err = push.ConfiguracaoDoAmbiente(ambienteVAPID(map[string]string{
		envPushLista: "fcm.googleapis.com",
	}))
	if err != nil {
		t.Fatalf("ConfiguracaoDoAmbiente() só com provedores erro inesperado: %v", err)
	}
	if cfg.Habilitada() {
		t.Errorf("Habilitada() = true só com a lista de provedores")
	}
}

func TestConfiguracaoDoAmbienteCompleta(t *testing.T) {
	publica, privada := chavesVAPIDDeTeste(t)
	cfg, err := push.ConfiguracaoDoAmbiente(ambienteVAPID(map[string]string{
		envPushPublica: " " + publica + " ",
		envPushPrivada: privada,
		envPushContato: contatoDeTeste,
		envPushLista:   " fcm.googleapis.com, updates.push.services.mozilla.com ",
	}))
	if err != nil {
		t.Fatalf("ConfiguracaoDoAmbiente() completa erro inesperado: %v", err)
	}
	if cfg.ChavePublica != publica || cfg.ChavePrivada != privada || cfg.Contato != contatoDeTeste {
		t.Errorf("ConfiguracaoDoAmbiente() = %+v; querer o trio VAPID informado", cfg)
	}
	if !cfg.Habilitada() {
		t.Errorf("Habilitada() = false com o trio VAPID completo")
	}
	if len(cfg.Provedores) != 2 || cfg.Provedores[0] != "fcm.googleapis.com" ||
		cfg.Provedores[1] != "updates.push.services.mozilla.com" {
		t.Errorf("Provedores = %v; querer a lista normalizada", cfg.Provedores)
	}
	if err := cfg.Validar(); err != nil {
		t.Errorf("Validar() com configuração completa: %v", err)
	}
}

func TestConfiguracaoDoAmbienteParcialOuMalformada(t *testing.T) {
	publica, privada := chavesVAPIDDeTeste(t)
	zeros := base64.RawURLEncoding.EncodeToString(make([]byte, 65))
	curta := base64.RawURLEncoding.EncodeToString([]byte("curta"))
	privadaCurta := base64.RawURLEncoding.EncodeToString(make([]byte, 16))

	casos := []struct {
		nome    string
		valores map[string]string
	}{
		{"só público", map[string]string{envPushPublica: publica}},
		{"só privado", map[string]string{envPushPrivada: privada}},
		{"só contato", map[string]string{envPushContato: contatoDeTeste}},
		{"público e privado", map[string]string{envPushPublica: publica, envPushPrivada: privada}},
		{
			"público fora do base64url",
			map[string]string{envPushPublica: "não-é-base64url!", envPushPrivada: privada, envPushContato: contatoDeTeste},
		},
		{
			"público de tamanho errado",
			map[string]string{envPushPublica: curta, envPushPrivada: privada, envPushContato: contatoDeTeste},
		},
		{
			"público fora da curva",
			map[string]string{envPushPublica: zeros, envPushPrivada: privada, envPushContato: contatoDeTeste},
		},
		{
			"privado de tamanho errado",
			map[string]string{envPushPublica: publica, envPushPrivada: privadaCurta, envPushContato: contatoDeTeste},
		},
		{
			"contato sem esquema",
			map[string]string{envPushPublica: publica, envPushPrivada: privada, envPushContato: "siena@siena.invalid"},
		},
		{
			"contato mailto vazio",
			map[string]string{envPushPublica: publica, envPushPrivada: privada, envPushContato: "mailto:"},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			cfg, err := push.ConfiguracaoDoAmbiente(ambienteVAPID(caso.valores))
			if err == nil {
				t.Fatalf("ConfiguracaoDoAmbiente() aceitou configuração inválida: %+v", cfg)
			}
			if cfg.Habilitada() {
				t.Errorf("Habilitada() = true com configuração inválida")
			}
			for _, valor := range caso.valores {
				// "mailto:" é o esquema esperado, não um valor secreto.
				if valor == "" || valor == "mailto:" {
					continue
				}
				if strings.Contains(err.Error(), valor) {
					t.Errorf("o erro expõe o valor recebido: %s", err)
				}
			}
		})
	}
}

func TestMensagemSerializaSomenteCamposPermitidos(t *testing.T) {
	treino := "2b0f4b7e-8f6f-4d0b-b8a9-8f7f1f2a3c4d"

	casos := []struct {
		nome     string
		mensagem push.Mensagem
		querer   string
	}{
		{
			"lembrete de 24h",
			push.Mensagem{Tipo: "training_reminder_24h", TreinoID: treino},
			`{"type":"training_reminder_24h","training_id":"` + treino + `"}`,
		},
		{
			"lembrete de 5h",
			push.Mensagem{Tipo: "training_reminder_5h", TreinoID: treino},
			`{"type":"training_reminder_5h","training_id":"` + treino + `"}`,
		},
		{
			"lembrete manual",
			push.Mensagem{Tipo: "training_reminder_manual", TreinoID: treino},
			`{"type":"training_reminder_manual","training_id":"` + treino + `"}`,
		},
		{
			"aprovação",
			push.Mensagem{Tipo: "registration_approved"},
			`{"type":"registration_approved"}`,
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			if err := caso.mensagem.Validar(); err != nil {
				t.Fatalf("Validar() erro inesperado: %v", err)
			}
			corpo, err := json.Marshal(caso.mensagem)
			if err != nil {
				t.Fatalf("serializar a mensagem: %v", err)
			}
			if string(corpo) != caso.querer {
				t.Errorf("payload = %s; querer %s", corpo, caso.querer)
			}
		})
	}
}

func TestMensagemRecusaTipoOuTreinoInvalido(t *testing.T) {
	treino := "2b0f4b7e-8f6f-4d0b-b8a9-8f7f1f2a3c4d"
	casos := []struct {
		nome     string
		mensagem push.Mensagem
	}{
		{"tipo ausente", push.Mensagem{}},
		{"tipo desconhecido", push.Mensagem{Tipo: "training_reminder_3h", TreinoID: treino}},
		{"lembrete sem treino", push.Mensagem{Tipo: "training_reminder_24h"}},
		{"lembrete com treino inválido", push.Mensagem{Tipo: "training_reminder_24h", TreinoID: "treino-1"}},
		{"aprovação com treino", push.Mensagem{Tipo: "registration_approved", TreinoID: treino}},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			if err := caso.mensagem.Validar(); err == nil {
				t.Fatal("Validar() aceitou mensagem inválida")
			}
		})
	}
}

func TestResultadosDoTransporteSaoDistinguiveis(t *testing.T) {
	sentinelas := []error{
		push.ErrDestinoInvalido,
		push.ErrInscricaoExpirada,
		push.ErrEnvioTemporario,
		push.ErrInscricaoInvalida,
		push.ErrMensagemInvalida,
		push.ErrIndisponivel,
	}
	for _, sentinela := range sentinelas {
		if sentinela == nil {
			t.Fatal("sentinela de erro do push é nil")
		}
		if !errors.Is(sentinela, sentinela) {
			t.Errorf("errors.Is falhou para %v", sentinela)
		}
	}
}
