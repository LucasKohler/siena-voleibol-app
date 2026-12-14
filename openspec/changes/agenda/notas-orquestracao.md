# Notas de orquestração: agenda
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/change-7
Próxima tarefa: Receber e revisar 2.1. Fechar o lote. A próxima sessão deve retomar 3.1 no worktree existente e despachar 2.2 se 2.1 estiver aceita.

## Decisões (com o porquê)
- Run do Orca run_5925b6c045d9. Tarefas 1.1–4.3 registradas com dependências reais pelo tasks.md.
- Proposta aprovada com "aplicar agenda" e registrada em 5df978f.
- Congelar testes das regras sensíveis após verificar a falha esperada e implementar em sessão distinta.
- O PostgreSQL da porta 5432 rejeitou as credenciais de teste. Usar o PostgreSQL 17 descartável siena-agenda-test-db em 127.0.0.1:57529 com usuário, senha de teste e banco documentados em AGENTS.md.
- 1.1 aceita em cce5a35. Correção pontual da parametrização de início nulo em 58dfacd, preservando o SQLSTATE 23502.
- 1.2 aceita em 9a71c55. Gate aprovado (5 checagens e 678 testes web) e go test ./... -count=1 aprovado com PostgreSQL.
- Na 3.1, validar pelo roteador real e compilar sem referência a símbolos futuros. Com banco, o vermelho esperado é rota ausente. O briefing traz hoje e mes escalares numéricos. Cobrir 29/02 deterministicamente quando houver relógio de referência em 3.2 e no teste de destaque da A10 em 4.1.
- Orca não aceita --retry-of após dispatch bem-sucedido revisado como rejeitado. Reabrir como ready e despachar no mesmo worktree.

## Preferências e correções do Lucas
- Worker Pi e revisor agy com os argumentos de modelos_padrao.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1, tentativa 1, ctx_322825d417ef. O catálogo considerava toda migração posterior como sendo da Agenda.
- 1.1, tentativa 2, ctx_d734dbfca9fe. O Goose ainda executava e revertia migrações posteriores.
- 3.1, tentativa 1, ctx_5fcfeecbec3a. Hoje foi definido como objeto apesar do briefing escalar e a fixture da segunda categoria introduz aniversariante inesperado em março. Task task_5ae77b6320f1 está ready. Retomar em path:C:/Users/lucas/orca/workspaces/siena-app/agenda-3-1-testes-atleta e enviar o briefing C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/agenda-3-1-r2.md.

## Pendências e dúvidas abertas
- 9 tarefas OpenSpec pendentes. Para 2.1 e 3.1, confirmar o gate sem URL e a falha esperada com PostgreSQL.
- O lote alcançou oito resultados na revisão de 3.1. Aguardar somente o 2.1, já despachado, depois rodar o gate de fechamento e abrir nova sessão.

## Workers em andamento (dispatch: tarefa)
- 2.1 · task_2b032a44e879 · pi ctx_bcc3ad737c09 · agenda-2-1-testes-admin. ALVOS api/internal/httpapi/agenda_admin_test.go e api/internal/notificacoes/agenda_test.go.
