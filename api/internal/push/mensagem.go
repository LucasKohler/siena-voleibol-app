package push

import (
	"regexp"
	"time"
)

// Tipos de payload aceitos pelo service worker. O contrato é fechado: um tipo
// novo exige atualizar o sw.js e o publicador, e o transporte recusa o resto
// antes de qualquer chamada externa.
const (
	TipoLembrete24h    = "training_reminder_24h"
	TipoLembrete5h     = "training_reminder_5h"
	TipoLembreteManual = "training_reminder_manual"
	TipoAprovacao      = "registration_approved"
)

// Mensagem é o payload entregue ao provedor. Só o tipo e o ID do treino saem:
// justificativas, contatos e dados de cadastro nunca entram no push.
//
// EntregaID e InstanteDaTentativa são metadados internos da fila durável, não
// serializados: quando presentes, o serviço exige o item sending e revalida na
// mesma leitura que carrega o destino a inscrição, a conta, a ficha, o opt-in,
// a resposta, o prazo ou o consentimento. O instante é o relógio da tentativa,
// preservando o ciclo determinístico dos testes e mantendo o TTL fiel ao início
// vigente do treino.
type Mensagem struct {
	Tipo     string `json:"type"`
	TreinoID string `json:"training_id,omitempty"`

	EntregaID           string    `json:"-"`
	InstanteDaTentativa time.Time `json:"-"`
}

// Validar confere o tipo e a presença do treino. Os três lembretes exigem um
// UUID; registration_approved não aceita treino.
func (m Mensagem) Validar() error {
	switch m.Tipo {
	case TipoLembrete24h, TipoLembrete5h, TipoLembreteManual:
		if !UUIDValido(m.TreinoID) {
			return ErrMensagemInvalida
		}
	case TipoAprovacao:
		if m.TreinoID != "" {
			return ErrMensagemInvalida
		}
	default:
		return ErrMensagemInvalida
	}
	return nil
}

var uuidCanonico = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`)

// UUIDValido informa se o texto é um UUID canônico de versão 1 a 5 com variante
// RFC 4122. O PostgreSQL também recusaria o valor, mas validar antes evita uma
// consulta e uma mensagem de erro que repita o identificador recebido.
func UUIDValido(valor string) bool {
	return uuidCanonico.MatchString(valor)
}
