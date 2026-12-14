# Notas de orquestração: cobertura-e2e-integral
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/Testes-E2E
Próxima tarefa: 1.1 — Validar o Playwright atualizado e o gate de limpeza

## Decisões (com o porquê)
- Run do Orca: run_9e004abdc2f8. As 26 tarefas delegáveis foram cadastradas com dependências.
- Proposta aprovada preservada no commit local cb4853d. Esta é a sessão de implementação autorizada.
- Pular setup dos filhos E2E porque copia .env. Usar dependências do lockfile e configuração sintética explícita.
- O Orca não aceita --retry-of para despacho succeeded que falhou no gate. Reabrir a tarefa com status ready e despachar no worktree existente, com briefing por handoff.

## Preferências e correções do Lucas
- Seguir os lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas na mensagem final da Run o relatório navegável e o ZIP de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1 tentativa 1 (ctx_1893948b85df): validador web passou com 678 testes. Runner falhou em stderr normal do Compose no PowerShell 5.1.
- 1.1 tentativa 2 (ctx_a4153640314d): migrações, seed, prontidão da API e bucket privado (HEAD anônimo 403) confirmados. Extração do Chromium 1187 travou com Node 26/Windows; Playwright 1.66.0 instalou Chromium 1259 com sucesso fora do runner. Limpeza do Docker foi efetiva mas relatou falha por $? falso com código zero.
- Tentativas rejeitadas guardadas em stashes nominados. A instalação 1.55 removeu revisões anteriores do cache Playwright; preservar cache compartilhado com PLAYWRIGHT_SKIP_BROWSER_GC=1 e verificar restauração da revisão 1255.

## Pendências e dúvidas abertas
- Aceitar 1.1 só com duas execuções bem-sucedidas, diagnóstico controlado de falha, limpeza verificada e validador web.
- Integrar localmente a Agenda (fb8283d) antes dos lotes que dependem dela. O merge-tree simulou sem conflito.
- Manter 30 telas, Agenda integrada, homologação real Google OAuth/Web Push e evidências completas no aceite.

## Workers em andamento (dispatch: tarefa)
- 1.1 tentativa 3: Pi ctx_6d2399a77a48, task_fd652b00884b, worktree e2e-integral-11.
