// Package push implementa a inscrição Web Push por instalação e o transporte
// VAPID usado pelos lembretes do Siena. O pacote não conhece os handlers nem o
// Next: recebe o destino e a mensagem já autorizados pelo chamador e devolve um
// resultado classificado, para a fila distinguir erro temporário, inscrição
// expirada e resultado indeterminado.
package push

import "errors"

var (
	// ErrDestinoInvalido indica endpoint fora da allowlist, sem HTTPS, com
	// credenciais, IP literal, redirecionamento ou chaves malformadas. A
	// inscrição não é desativada: o destino pode ser um erro de configuração
	// do cliente, não uma remoção confirmada pelo provedor.
	ErrDestinoInvalido = errors.New("destino de push inválido")
	// ErrInscricaoExpirada indica 404/410 confirmados pelo provedor. É o único
	// resultado que desativa a inscrição atingida.
	ErrInscricaoExpirada = errors.New("inscrição de push expirada")
	// ErrEnvioTemporario indica 408, 429, 5xx ou falha de rede antes da
	// confirmação. A inscrição é preservada.
	ErrEnvioTemporario = errors.New("envio de push temporariamente indisponível")
	// ErrInscricaoInvalida indica inscrição inexistente, desativada ou de uma
	// conta que não está ativa. Nenhuma chamada externa é feita.
	ErrInscricaoInvalida = errors.New("inscrição de push inválida")
	// ErrSessaoInvalida indica que a sessão persistida deixou de existir,
	// expirou, mudou de versão ou não pertence mais a um atleta autorizado
	// antes da gravação. Nenhuma escrita de inscrição é feita.
	ErrSessaoInvalida = errors.New("sessão de push inválida")
	// ErrMensagemInvalida indica tipo desconhecido, treino ausente ou treino
	// fora do formato UUID.
	ErrMensagemInvalida = errors.New("mensagem de push inválida")
	// ErrIndisponivel indica canal sem o trio VAPID configurado.
	ErrIndisponivel = errors.New("canal de push indisponível")
)
