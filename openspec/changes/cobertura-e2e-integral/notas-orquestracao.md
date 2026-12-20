# Notas de orquestração: cobertura-e2e-integral
Sessão 11 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: 10.7 (task_7b87c0a59fbb) em andamento; depois 7.5 na Run run_9e004abdc2f8

## Decisões (com o porquê)
- Sessão 10 (agy): 10.1-10.5 aceitas e integradas (5/5 Pi, 0 rejeições; matriz 35->5 erros).
- Sessão 11 (agy): 10.6 aceita (pi ctx_57e7f5f990a0, 709dbb1): Notificações A21, Responsividade 320px/barra/bottom sheet A19 e Controles Comuns BR/pílula (54/54 E2E, 888 web, matriz 0 erros/0 órfãos). Worktree e2e-10-6 removido.
- Sessão 11 (agy): lançando 10.7 (task_7b87c0a59fbb) em e2e-10-7 a partir de LucasKohler/cobertura-e2e-integral.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- Nenhuma na sessão 11. Histórico das sessões 1–10 preservado em .agents/orquestracao.log.

## Pendências e dúvidas abertas
- 10.7 (task_7b87c0a59fbb, ready na Run run_9e004abdc2f8): Jornada contínua, telas.json, manifesto.json, matriz 0 erros/0 órfãos e .github/workflows/e2e.yml. Usar stacks separadas para integridade.spec.ts e zz-contrato-tempo.spec.ts com -RelogioControlado. Limite 2 E2E simultâneos.
- 7.5 aberta: revalidar todos os perfis (padrão direto/invertido, OAuth, Push, -SemPix, tempo, integridade, validar.ps1 com banco obrigatório e SeaweedFS), revisão cruzada Codex, gerar e conferir HTML navegável e ZIP sanitizado na Run (usar caminhos curtos em -DiretorioEvidencias por MAX_PATH no Windows). Exceções aprovadas por Lucas: Google OAuth real e Web Push real.

## Workers em andamento (dispatch: tarefa)
- 10.7 (e2e-10-7) em lançamento
