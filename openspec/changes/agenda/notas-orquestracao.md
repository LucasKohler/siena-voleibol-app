# Notas de orquestração: agenda
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/change-7
Próxima tarefa: 1.1 — Conferir o catálogo Goose restrito, aceitar os testes e despachar 1.2

## Decisões (com o porquê)
- Run do Orca run_5925b6c045d9. Tarefas 1.1–4.3 registradas com dependências reais pelo tasks.md.
- Proposta aprovada com "aplicar agenda" e registrada no commit 5df978f para que worktrees filhos recebam os artefatos.
- Congelar testes das regras sensíveis após verificar a falha esperada e implementar em sessão distinta. O gate completo é a única entrada aprovada no repositório.
- O PostgreSQL da porta 5432 rejeitou as credenciais de teste. Usar o PostgreSQL 17 descartável siena-agenda-test-db em 127.0.0.1:57529 com usuário, senha de teste e banco documentados em AGENTS.md.
- A 1ª tentativa da 1.1 reproduziu o vermelho esperado em PostgreSQL. Orca não aceita --retry-of após um dispatch bem-sucedido revisado como rejeitado. Reabrir a mesma tarefa como ready e iniciar no mesmo worktree.

## Preferências e correções do Lucas
- Worker Pi e revisor agy com os argumentos de modelos_padrao.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1, tentativa 1, ctx_322825d417ef. O catálogo considerava toda migração futura como sendo da Agenda.
- 1.1, tentativa 2, ctx_d734dbfca9fe. A lista fixa só filtrava as asserções, enquanto o Goose ainda executava e revertia migrações posteriores. O terceiro briefing especifica Goose Provider em fstest.MapFS limitado à base publicada e à Agenda.

## Pendências e dúvidas abertas
- 11 tarefas OpenSpec pendentes. Usar os contratos dos briefings do Run para manter o alinhamento entre SQL, API, testes e web.

## Workers em andamento (dispatch: tarefa)
- 1.1 · task_8b3446f9c199 · pi ctx_4a0bc87f6572 · agenda-1-1-testes-migracao. ALVOS api/internal/db/migracoes_agenda_test.go.
