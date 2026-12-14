# Notas de orquestração: cobertura-e2e-integral
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/Testes-E2E
Próxima tarefa: 1.1 — Conferir retorno e validar stack descartável

## Decisões (com o porquê)
- Run do Orca: run_9e004abdc2f8. As 26 tarefas delegáveis estão cadastradas com dependências.
- Proposta aprovada preservada no commit local cb4853d, base do primeiro worker.
- Esta é a sessão de implementação autorizada. Seguir os lotes sem confirmação.
- Pular o setup padrão dos worktrees E2E, pois copia arquivos .env do checkout principal. Usar somente dependências do lockfile e configuração sintética explícita.

## Preferências e correções do Lucas
- Sem push e sem PR sem autorização.
- Entregar ao Lucas na mensagem final da Run os links diretos para o relatório navegável e o ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)

## Pendências e dúvidas abertas
- Integrar localmente a Agenda da Change 7 (fb8283d) antes dos lotes que dependem dela.
- Manter as 30 telas, Agenda e homologação real de Google OAuth e Web Push no aceite.
- Validar 1.1 com o validador web cadastrado, mais duas execuções limpas do runner, login pela mesma origem e teste de diagnóstico/limpeza por falha.

## Workers em andamento (dispatch: tarefa)
- 1.1 — Pi, task_fd652b00884b, ctx_1893948b85df, worktree filho e2e-integral-11. Aguardar worker_done pelo Orca.
