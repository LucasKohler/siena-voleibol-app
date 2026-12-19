# Notas de orquestração: fidelidade-visual-stitch
Sessão 3 | agy (gemini-4-neon, medium) | 2026-12-19 | ADE: MODO ORCA (run_858884eb00a6) | branch: LucasKohler/fidelidade-visual-stitch
Próxima tarefa: 2.5 (testes sensiveis Admin Financeiro B06/B07), 3.1 (Admin Painel/Cadastros), 3.2 (Admin Treinos/Etapas/Convocacoes) e 3.4 (Admin Novo Evento B08) em paralelo a partir de origin/dev

## Decisões (com o porquê)
- Onda 0 (0.1 PR #29, 0.2 PR #30), Onda 1 (1.1 PR #34, 1.2 PR #33, 1.3 PR #32, 1.4 PR #31) e todas as telas do atleta da Onda 1/2 integradas na dev com conferir_dev ok e worktrees filhos removidos.
- Sessao 3 integrou 4 fatias na dev: 2.4 Notificacoes/Perfil (PR #35 a9f43fdb, R1 3 justificados), 1.5+2.1 Acesso sensivel (PR #38 a6cdf5a0, R1 1 medio corrigido + 4 justificados, R2 0 achados), 2.3 Convocacoes (PR #36 e9eb6cd3, R1 5 corrigidos + 1 justificado, R2 2 corrigidos via decisao autonoma), 1.6+2.2 Cobrancas/PIX sensivel (PR #37 3747da52, R1 5 corrigidos + 1 justificado, R2 4 medios corrigidos via decisao autonoma).
- Em 1.5+2.1, cadastro-dados.test.tsx foi alinhado a CampoDataBR na fase 1.5 para que 2.1 nao tocasse em testes. Em 1.6+2.2, QR atualizado para size 192 / level H com escudo h-7 w-7 e testes extras em cobrancas-atleta-revisao-r1.test.tsx mantendo cobrancas-atleta-fidelidade.test.tsx intocado.

## Preferências e correções do Lucas
- Trilha Completa | Revisor: Codex (gpt-6.2-sol, medium) | Worker: Pi (opencode-go/deepseek-v4.1-flash, max). MCP eng-fluxo direto no agy (sem prefixo). Modo autonomo ativo ate 19/12 20:09.

## Tentativas rejeitadas (tarefa: motivo)

## Pendências e dúvidas abertas
- Onda 3 pronta em paralelo (4 workers a partir de origin/dev): 2.5 (testes sensiveis Admin Financeiro B06/B07), 3.1 (Admin Painel B01 e Cadastros B02), 3.2 (Admin Treinos B03, Etapas B04 e Convocacoes B05) e 3.4 (Admin Novo Evento B08).
- Apos aceitar 2.5, commitar testes no worktree da fatia e lancar 3.3 (implementacao Admin Financeiro B06/B07) em sessao nova no mesmo worktree sem alterar testes. Depois Onda 4 (4.1 auditoria final com Codex).

## Workers em andamento (dispatch: tarefa)
