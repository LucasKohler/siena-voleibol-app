package push

import (
	"regexp"
	"time"
)

// Tipos de payload aceitos pelo service worker. O contrato é fechado: um tipo
// novo exige atualizar o sw.js e o publicador, e o transporte recusa o resto
// antes de qualquer chamada externa.
const (
	TipoLembrete24h         = "training_reminder_24h"
	TipoLembrete5h          = "training_reminder_5h"
	TipoLembreteManual      = "training_reminder_manual"
	TipoAprovacao           = "registration_approved"
	TipoEtapaAberta         = "league_stage_opened"
	TipoEtapaAtualizada     = "league_stage_updated"
	TipoEtapaCancelada      = "league_stage_cancelled"
	TipoConvocacaoPublicada = "callup_published"
	TipoCobrancaCriada      = "charge_created"
)

// Mensagem é o payload entregue ao provedor. Só o tipo e o ID da origem saem:
// o treino nos lembretes, a etapa nos avisos de liga e nenhum ID na aprovação.
// Justificativas, contatos e dados de cadastro nunca entram no push.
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
	EtapaID  string `json:"league_stage_id,omitempty"`

	EntregaID           string    `json:"-"`
	InstanteDaTentativa time.Time `json:"-"`
}

// tipoDeLiga informa se o tipo é um dos quatro avisos de etapa/convocação.
// Os tipos de liga exigem a etapa e recusam o treino; os lembretes fazem o
// inverso. Aprovação e cobrança dispensam os dois IDs.
func tipoDeLiga(tipo string) bool {
	switch tipo {
	case TipoEtapaAberta, TipoEtapaAtualizada, TipoEtapaCancelada, TipoConvocacaoPublicada:
		return true
	default:
		return false
	}
}

// Validar confere o tipo e o ID da sua origem. Os três lembretes exigem um
// UUID de treino sem etapa; os tipos de liga exigem um UUID de etapa sem
// treino. Aprovação e cobrança exigem os dois IDs vazios.
func (m Mensagem) Validar() error {
	switch m.Tipo {
	case TipoLembrete24h, TipoLembrete5h, TipoLembreteManual:
		if !UUIDValido(m.TreinoID) || m.EtapaID != "" {
			return ErrMensagemInvalida
		}
	case TipoEtapaAberta, TipoEtapaAtualizada, TipoEtapaCancelada, TipoConvocacaoPublicada:
		if !UUIDValido(m.EtapaID) || m.TreinoID != "" {
			return ErrMensagemInvalida
		}
	case TipoAprovacao, TipoCobrancaCriada:
		if m.TreinoID != "" || m.EtapaID != "" {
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
