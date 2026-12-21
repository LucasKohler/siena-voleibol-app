//go:build !e2econtrole

package main

// Composição padrão do binário da API: sem canal de controle. O
// relógio do servidor é sempre o de parede e nenhum listener extra
// é aberto — a variável SIENA_E2E_CONTROLE_ADDR, se presente por
// engano, recusa a subida em vez de ser ignorada em silêncio, para
// que uma execução de teste nunca creia estar controlada sobre o
// binário padrão. O canal real vive em controle_e2e.go, sob a tag
// e2econtrole, fora deste binário.

import (
	"errors"
	"log/slog"
	"time"
)

// relogioDoServidor, na composição padrão, só repassa o relógio de
// parede: mesma forma da dedicada, sem estado.
type relogioDoServidor struct{}

// Agora lê o relógio de parede do processo.
func (r *relogioDoServidor) Agora() time.Time {
	return time.Now()
}

// prepararRelogioE2E recusa o endereço de controle no binário padrão
// e devolve o relógio de parede sem modo controlado.
func prepararRelogioE2E(getenv func(string) string) (*relogioDoServidor, bool, error) {
	if getenv("SIENA_E2E_CONTROLE_ADDR") != "" {
		return nil, false, errors.New("SIENA_E2E_CONTROLE_ADDR exige o binário dedicado (-tags e2econtrole); o binário padrão não expõe canal de controle")
	}
	return &relogioDoServidor{}, false, nil
}

// subirControleE2E nunca abre listener no binário padrão.
func subirControleE2E(endereco string, _ *slog.Logger, _ *relogioDoServidor, _ executorDeCicloE2E) (func(), error) {
	if endereco != "" {
		return nil, errors.New("SIENA_E2E_CONTROLE_ADDR exige o binário dedicado (-tags e2econtrole); o binário padrão não expõe canal de controle")
	}
	return func() {}, nil
}
