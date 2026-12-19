# Notas de Orquestração — fidelidade-visual-stitch

- Sessão: 1 (Lote 1 concluído) | Orquestrador: agy (`gemini-4-neon`, medium) | ADE: MODO ORCA | Branch: `LucasKohler/fidelidade-visual-stitch`
- Run do Orca: `run_858884eb00a6`
- Trilha: Completa | Revisor: Codex (`gpt-6.2-sol`, high) | Worker: Pi (`opencode-go/deepseek-v4.1-flash`, max)
- MCP `eng-fluxo`: disponível via servidor `1mcp` com prefixo `eng-fluxo_1mcp_<nome>` (ex.: `eng-fluxo_1mcp_modelos_padrao`, `eng-fluxo_1mcp_merge_seguro`, `eng-fluxo_1mcp_conferir_dev`, `eng-fluxo_1mcp_fila`, `eng-fluxo_1mcp_briefing_criar`), mesmo não aparecendo na lista padrão de MCPs.

## Decisões e ajustes
- `0.1`: adicionados `web/test/tokens.test.ts`, `web/test/catalogo.test.tsx`, `web/test/notificacoes-sino.test.tsx` aos ALVOS; aceito ajuste mínimo do sino em `inicio.test.tsx` e `b03-treinos.test.tsx`. `gate_8419006bd515` resolvido pelo Lucas ("Corrigir os dois pontos" da R2) e corrigido em `e0835ee`.
- `0.2`: adicionado `api/internal/httpapi/sessao.go` aos ALVOS para registrar `GET /api/admin/financeiro/cobrancas` + testes HTTP em `consultas_financeiras_test.go`.
- Onda 0 100% integrada na `dev` e worktrees filhos removidos.

## Estado das fatias (Onda 0 concluída na `dev`)
- `[x]` `0.1` (Design System base): PR #29 (`e0835ee`) · R1 (`codex ctx_ff025740d2b2`) 4 corrigidos · R2 (`codex ctx_e0de64e5e3d8`) 2 corrigidos após portão · mergeado na `dev` (`cff1532d`) · `conferir_dev` OK · worktree removido.
- `[x]` `0.2` (API Go extensões aditivas): PR #30 (`62f10f9`) · R1 (`codex ctx_3ca5020a2505`) 7 corrigidos · R2 (`codex ctx_88b9b8262421`) 0 alta, 0 média, 3 baixa (justificados) · mergeado na `dev` (`cb76fd35`) · `conferir_dev` OK · worktree removido.

## Próxima sessão (Lote 2)
- Usar `eng-fluxo_1mcp_*` pelo servidor `1mcp` desde o início (`eng-fluxo_1mcp_briefing_criar`, `eng-fluxo_1mcp_conferir_diff`, `eng-fluxo_1mcp_rodar_validador`, `eng-fluxo_1mcp_provar_falha`, `eng-fluxo_1mcp_merge_seguro`, `eng-fluxo_1mcp_conferir_dev`).
- Após `git fetch origin`, lançar até 4 fatias independentes da **Onda 1** em paralelo a partir de `origin/dev`: `1.1` (Home A07/A08), `1.2` (Agenda/Aniversários A09/A10), `1.3` (Treino/Ausência A13/A14), `1.4` (O Clube A18/A19), mais `1.5` (testes sensíveis Acesso) e `1.6` (testes sensíveis Cobranças Atleta).
