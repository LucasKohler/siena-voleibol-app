# Notas de orquestração: agenda
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/change-7
Próxima tarefa: 1.2 — Receber SQL e ajuste pontual da parametrização, validar com PostgreSQL e despachar 2.1 e 3.1

## Decisões (com o porquê)
- Run do Orca run_5925b6c045d9. Tarefas 1.1–4.3 registradas com dependências reais pelo tasks.md.
- Proposta aprovada com "aplicar agenda" e registrada no commit 5df978f.
- Congelar testes das regras sensíveis após verificar a falha esperada e implementar em sessão distinta.
- O PostgreSQL da porta 5432 rejeitou as credenciais de teste. Usar o PostgreSQL 17 descartável siena-agenda-test-db em 127.0.0.1:57529 com usuário, senha de teste e banco documentados em AGENTS.md.
- 1.1 aceita em cce5a35. Gate passou sem banco e o teste novo em PostgreSQL falhou conforme esperado pela migração ausente. Nos casos históricos, o Goose lê um MapFS fixo.
- Ao aplicar a migração, o Pi encontrou erro de parametrização do caso início nulo aceito em 1.1: dois argumentos para um placeholder. Foi autorizada apenas a correção dos valores enviados à consulta, com a asserção SQLSTATE 23502 preservada.
- Orca não aceita --retry-of após um dispatch bem-sucedido revisado como rejeitado. Reabrir a mesma tarefa como ready e despachar no mesmo worktree.

## Preferências e correções do Lucas
- Worker Pi e revisor agy com os argumentos de modelos_padrao.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1, tentativa 1, ctx_322825d417ef. O catálogo considerava toda migração futura como sendo da Agenda.
- 1.1, tentativa 2, ctx_d734dbfca9fe. A lista fixa só filtrava as asserções, enquanto o Goose ainda executava e revertia migrações posteriores.

## Pendências e dúvidas abertas
- 10 tarefas OpenSpec pendentes. Usar os contratos dos briefings do Run para manter o alinhamento entre SQL, API, testes e web.

## Workers em andamento (dispatch: tarefa)
- 1.2 · task_9e3b2ad1d430 · pi ctx_d5fda55c873a · agenda-1-2-migracao. ALVO api/internal/db/migrations/20261214120000_agenda.sql mais a parametrização do único caso do teste autorizado na mensagem msg_519a507a7c25.
