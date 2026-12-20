# Notas de orquestração: cobertura-e2e-integral
Sessão 10 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: Aguardar 10.4 e 10.5 (4ª e 5ª do lote 10); após aceitar ambas, fechar lote 10 e abrir sessão 11 para 10.6, 10.7 e 7.5

## Decisões (com o porquê)
- Sessão 10 (agy): base E2E (b10cf30) integrada sobre origin/dev pós-Stitch (eec9d4a) no commit f978f34. Diagnóstico inicial: 132/195 passaram, 63 falharam; matriz 35 erros CENARIO_SEM_MATRIZ e 0 órfãos.
- 10.2 aceita (pi ctx_96a8f618e2e7): Home/Clube/Perfil + visuais A01/A07/A08/A14/A18/A19/A22 (32/32 E2E, 888 web, matriz 35->27 erros). Worktree e2e-10-2 removido.
- 10.1 aceita (pi ctx_ba53bcd8c9f9): Entrada/Admin A02-A06/A20/B01/B02 (47/47 E2E, 888 web, diff ok, matriz 27->21 erros). Worktree e2e-10-1 removido.
- 10.3 aceita (pi ctx_cb0582c9d58d): Agenda A09/A10 real determinístico/B08 em /admin/agenda/novo-evento (26/26 E2E, 888 web, diff ok, matriz 21->16 erros, 0 órfãos). Nota do worker: produção B08 não tem foco explícito de chegada no formulário (1º Tab vai a Voltar para a agenda). Worktree e2e-10-3 removido.
- Em andamento (fecham o teto de 5 aceites do lote 10): 10.4 Treinos/Ligas (pi ctx_0dad9a041e74, retomado para concluir visuais/baselines/matriz) e 10.5 Financeiro (pi ctx_7bf562796564). 10.6 e 10.7 ficam para o lote 11.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- Histórico completo das sessões 1–9 preservado em b10cf30 e no log .agents/orquestracao.log.

## Pendências e dúvidas abertas
- Usar stacks separadas para e2e/integridade.spec.ts e e2e/zz-contrato-tempo.spec.ts com -RelogioControlado. Limite de 2 E2E simultâneos na máquina.
- 7.5 aberta até concluir 10.1–10.7, revalidar todos os perfis, revisar com Codex e entregar HTML navegável e ZIP sanitizado na Run. Exceções aprovadas por Lucas: Google OAuth real e Web Push real.

## Workers em andamento (dispatch: tarefa)
- pi ctx_0dad9a041e74: 10.4 (e2e-10-4, retomado)
- pi ctx_7bf562796564: 10.5 (e2e-10-5)
