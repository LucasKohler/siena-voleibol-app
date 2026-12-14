# Notas de orquestração: cobertura-e2e-integral
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/Testes-E2E
Próxima tarefa: 1.2 — Conferir seed sintético, objetos privados e contextos por papel

## Decisões (com o porquê)
- Run do Orca: run_9e004abdc2f8. As 26 tarefas delegáveis estão cadastradas com dependências.
- Proposta preservada em cb4853d. Stack 1.1 aceita em 64cd66d. Agenda da Change 7 (fb8283d) integrada localmente no merge 2c153fe antes da 1.2.
- A base integrada aplicou 20261214120000_agenda.sql, compilou as rotas da Agenda e passou novamente o login real (siena-e2e-26680-fa0cfa4d). Os testes E2E próprios da Agenda seguem na 6.1.
- Pular setup dos filhos E2E porque copia .env. Usar dependências do lockfile e configuração sintética explícita.
- O Orca não aceita --retry-of para despacho succeeded que falhou só no gate. Reabrir a tarefa com status ready e despachar no worktree existente, com briefing por handoff.
- Em 1.1, confirmar Playwright 1.66.0 no Node 26/Windows e preservar o cache compartilhado. O cache 1255/ffmpeg removido durante a primeira instalação foi restaurado.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas na mensagem final da Run o relatório navegável e o ZIP de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1: três tentativas rejeitadas por stderr do Compose no PS 5.1, extração do Chromium 1187 e ExitCode vazio após WaitForExit. Correção pequena do orquestrador mantém o handle aberto e dá match exato no card para evitar colisão com textos acessíveis das categorias. Log preservado.
- 1.1 validada: siena-e2e-38840-f7faeae3 e siena-e2e-21232-57761408 aprovaram o login e a limpeza. siena-e2e-34384-6cb1109c validou diagnóstico e limpeza na falha simulada. Validador web aprovou lint, tipos e 678 testes. Os logs do runner estão no temp local.

## Pendências e dúvidas abertas
- Manter 30 telas, Agenda integrada, homologação real Google OAuth/Web Push e evidências completas no aceite.
- O runner 1.1 foi verificado no Windows PowerShell 5.1. A tarefa 7.2 deve validar a execução na plataforma do workflow de CI.

## Workers em andamento (dispatch: tarefa)
- 1.2 — Pi ctx_f5814c95cb3c, task_ad5466e85b63, worktree e2e-integral-12. Briefing complementar enviado. Worktree 1.1 removido após o commit.
