//go:build !e2econtrole

package main

// Composição padrão do Web Push: o binário comum usa somente a
// configuração VAPID do ambiente, sem receptor sintético. A composição
// dedicada com receptor de teste vive em push_e2e.go, sob a tag
// e2econtrole, e não altera este binário.

import (
	"log/slog"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

func montarPushDaComposicao(
	sessoes *autenticacao.Sessoes,
	_ func(string) string,
	_ *slog.Logger,
) (*push.Servico, []httpapi.OpcaoDoRoteador, func(), error) {
	return httpapi.NovoServicoDePush(sessoes), nil, func() {}, nil
}
