# Notas de orquestração: fidelidade-visual-stitch
Sessão 2 | agy (gemini-4-neon, medium) | 2026-12-19 | ADE: MODO ORCA (run_858884eb00a6) | branch: LucasKohler/fidelidade-visual-stitch
Próxima tarefa: 1.5 (testes sensiveis Acesso), 1.6 (testes sensiveis Cobrancas), 2.3 (Convocacoes) e 2.4 (Notificacoes/Perfil) em paralelo a partir de origin/dev

## Decisões (com o porquê)
- Onda 0 (0.1 PR #29, 0.2 PR #30) e 4 fatias da Onda 1 (1.1 PR #34 a5243a33, 1.2 PR #33 8001b1ea, 1.3 PR #32 941d5e7b, 1.4 PR #31 33cbdce3) integradas na dev com conferir_dev ok e worktrees filhos removidos.
- 1.1 (PR #34): R1 5 achados corrigidos; R2 4 achados corrigidos apos gate_c209bff1ff70 (incluindo filtro Base em ProximosDoAtleta na API Go).
- 1.2 (PR #33): R1 3 achados corrigidos (incluindo convocacao_aberta em ItemDaAgenda na API Go); R2 0 alta/0 media/1 baixa justificada.
- 1.3 (PR #32): R1 2 achados corrigidos; R2 0 alta/0 media/2 baixas justificadas.
- 1.4 (PR #31): R1 2 achados corrigidos; R2 2 achados medios corrigidos apos gate_395a94e5f5e8.
- Nota de CI: test/treinos.test.tsx (deep link da semana) apresentou falha intermitente 2x no CI em PRs nao relacionados (passou no rerun).

## Preferências e correções do Lucas
- Trilha Completa | Revisor: Codex (gpt-6.2-sol, high) | Worker: Pi (opencode-go/deepseek-v4.1-flash, max). MCP eng-fluxo via servidor 1mcp (eng-fluxo_1mcp_*).

## Tentativas rejeitadas (tarefa: motivo)

## Pendências e dúvidas abertas
- Onda 1 restante: 1.5 (testes sensiveis Acesso A01-A06/A20) e 1.6 (testes sensiveis Cobrancas Atleta A11/A12) — lembrete: em area sensivel, 1.5+2.1 e 1.6+2.2 formam 1 fatia/PR cada (commitar testes no worktree da fatia, depois outro worker implementa sem alterar testes).
- Onda 2 pronta em paralelo (depende so de 0.1): 2.3 (Convocacoes A15-A17), 2.4 (Notificacoes A21 e Perfil A22) e 2.5 (testes sensiveis Admin Financeiro B06/B07).

## Workers em andamento (dispatch: tarefa)
