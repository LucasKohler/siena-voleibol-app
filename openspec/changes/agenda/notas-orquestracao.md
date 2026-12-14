# Notas de orquestração: agenda
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/change-7
Próxima tarefa: Abrir lote 2. Despachar 2.2 (API de gestão e avisos) e retomar 3.1 (ajuste dos testes de leitura), em paralelo se os ALVOS continuarem separados.

## Decisões (com o porquê)
- Run do Orca run_5925b6c045d9. Tarefas 1.1–4.3 já registradas; consultar task-list --environment local --run run_5925b6c045d9 --ready --brief. Reutilizar os briefings agenda-<tarefa>.md em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/.
- Proposta aprovada com "aplicar agenda" e registrada em 5df978f.
- O PostgreSQL da porta 5432 rejeitou as credenciais de teste. Usar o PostgreSQL 17 descartável siena-agenda-test-db em 127.0.0.1:57529 com usuário, senha de teste e banco documentados em AGENTS.md. Informar aos workers via handoff. Não ler .env.
- Testes sensíveis verificados pelo vermelho esperado com PostgreSQL e pelo gate sem a URL. Congelar ao delegar implementação a sessão distinta. MCP rodar_validador usa o ambiente dele; rode também o comando no PowerShell com SIENA_TEST_DATABASE_URL quando precisar de cobertura real do banco.
- 1.1 aceita em cce5a35. Correção pontual da parametrização em 58dfacd, preservando a asserção 23502.
- 1.2 aceita em 9a71c55. Gate aprovado (5 checagens e 678 testes web) e go test ./... -count=1 aprovado com PostgreSQL.
- 2.1 aceita neste lote. Após gofmt, gate completo passou com 5 checagens e 678 testes web; testes novos com PostgreSQL falharam só por rotas 404 e destination null de agenda_event conforme esperado.
- Na 3.1, validar pelo roteador real e compilar sem símbolos futuros. O briefing traz hoje e mes escalares numéricos. Cobrir 29/02 deterministicamente quando houver relógio de referência em 3.2 e no teste de destaque A10 em 4.1.
- Orca não aceita --retry-of após dispatch bem-sucedido rejeitado na revisão. Reabrir como ready e despachar no mesmo worktree.

## Preferências e correções do Lucas
- Worker Pi e revisor agy com os argumentos de modelos_padrao.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1, tentativa 1, ctx_322825d417ef. O catálogo considerava toda migração posterior como sendo da Agenda.
- 1.1, tentativa 2, ctx_d734dbfca9fe. O Goose ainda executava e revertia migrações posteriores.
- 3.1, tentativa 1, ctx_5fcfeecbec3a. Hoje foi definido como objeto e a fixture da segunda categoria causa falha em março. Task task_5ae77b6320f1 está ready. Reusar path:C:/Users/lucas/orca/workspaces/siena-app/agenda-3-1-testes-atleta e enviar o briefing C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/agenda-3-1-r2.md.

## Pendências e dúvidas abertas
- 8 tarefas OpenSpec pendentes. Tarefas prontas: 2.2 task_f0168a990d2a, 3.1 task_5ae77b6320f1. Para 2.2 em worktree novo enviar a URL PostgreSQL e não liberar mudanças nos testes de 2.1.
- Se a nova sessão não herdar AGENTS global neste contexto, aplicar ~/eng-home/AGENTS.md, AGENTS.md do repo e skills tarefa, openspec-apply-change e orquestrar-deepseek.

## Workers em andamento (dispatch: tarefa)
