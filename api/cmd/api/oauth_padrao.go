//go:build !e2econtrole

package main

// Composição padrão do binário da API: só os endpoints oficiais do
// Google para a configuração normal (SIENA_GOOGLE_CLIENT_ID/SECRET pelo
// ambiente). O provedor OAuth local de teste da tarefa 3.2 vive em
// oauth_e2e.go, sob a tag e2econtrole, fora deste binário.

import "github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"

// googleDaComposicao devolve apenas a configuração normal do Google.
func googleDaComposicao(getenv func(string) string, origemWeb string) (autenticacao.ConfigGoogle, bool, error) {
	google, ok := autenticacao.ConfigGoogleDoAmbiente(getenv, origemWeb)
	return google, ok, nil
}
