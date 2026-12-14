# Notas de orquestração: agenda
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/change-7
Próxima tarefa: 1.1 — Receber e validar os testes da migração, depois despachar 1.2

## Decisões (com o porquê)
- Run do Orca run_5925b6c045d9. Tarefas 1.1–4.3 registradas com dependências reais pelo tasks.md.
- Proposta aprovada com "aplicar agenda" e registrada no commit 5df978f para que worktrees filhos recebam os artefatos.
- Ordem para as regras sensíveis: congelar testes com red esperado verificado, depois implementar em sessão distinta. O gate completo é a única entrada aprovada no repositório.
- PostgreSQL local deste worktree está disponível na porta 5432 para testes de integração. Usar a configuração de teste documentada em AGENTS.md sem ler .env.

## Preferências e correções do Lucas
- Worker Pi e revisor agy com os argumentos de modelos_padrao.

## Tentativas rejeitadas (tarefa: motivo)

## Pendências e dúvidas abertas
- 11 tarefas OpenSpec pendentes. Usar os contratos dos briefings do Run para manter o alinhamento entre SQL, API, testes e web.

## Workers em andamento (dispatch: tarefa)
- 1.1 · task_8b3446f9c199 · pi ctx_322825d417ef · agenda-1-1-testes-migracao. ALVOS api/internal/db/migracoes_agenda_test.go.
