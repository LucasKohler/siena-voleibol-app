# Notas de orquestração: cobertura-e2e-integral
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/Testes-E2E
Próxima tarefa: 1.1 — Validar o retry do runner no PowerShell 5.1

## Decisões (com o porquê)
- Run do Orca: run_9e004abdc2f8. As 26 tarefas delegáveis estão cadastradas com dependências.
- Proposta aprovada preservada no commit local cb4853d. Esta é a sessão de implementação autorizada.
- Pular o setup padrão dos worktrees E2E, que copia arquivos .env. Usar dependências do lockfile e configuração sintética explícita.
- O validador web passou com 678 testes na tentativa 1. O runner E2E está sujeito ao próprio gate; retorno succeeded do worker não é aceite do orquestrador.

## Preferências e correções do Lucas
- Seguir os lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas na mensagem final da Run o relatório navegável e o ZIP de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1 tentativa 1 (ctx_1893948b85df): o PowerShell 5.1 trata stderr normal do Compose como exceção na subida e na limpeza. Dois projetos sem resíduos após o retorno do Docker. Tentativa preservada no stash.
- O Orca não aceita --retry-of para um despacho succeeded que falhou só no gate. Reabri a mesma tarefa e usei o worktree filho existente, com novo briefing via handoff.

## Pendências e dúvidas abertas
- Aceitar 1.1 só com duas execuções bem-sucedidas, diagnóstico controlado de falha, limpeza verificada e validador web.
- Integrar localmente a Agenda (fb8283d) antes dos lotes que dependem dela. O merge-tree simulou sem conflito.
- Manter 30 telas, Agenda integrada, homologação real Google OAuth/Web Push e evidências completas no aceite.

## Workers em andamento (dispatch: tarefa)
- 1.1 tentativa 2: Pi ctx_a4153640314d, task_fd652b00884b, worktree e2e-integral-11. Lockfile sincronizado e copiado para o worker.
