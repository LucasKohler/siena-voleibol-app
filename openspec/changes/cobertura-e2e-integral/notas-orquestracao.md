# Notas de orquestração: cobertura-e2e-integral
Sessão 10 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: 10.6 (task_35b78f618989) na Run run_9e004abdc2f8, depois 10.7 (task_7b87c0a59fbb) e 7.5

## Decisões (com o porquê)
- Sessão 10 (agy) fechada com 5/5 tarefas aceitas (100% worker Pi, 0 rejeições) na Run run_9e004abdc2f8. Base E2E (b10cf30) integrada sobre origin/dev pós-Stitch (eec9d4a) em f978f34; diagnóstico inicial 132/195 (63 falhas, 35 cenários novos na matriz).
- 10.2 aceita (pi ctx_96a8f618e2e7): Home/Clube/Perfil + visuais A01/A07/A08/A14/A18/A19/A22 (32/32 E2E, 888 web, matriz 35->27 erros). Worktree removido.
- 10.1 aceita (pi ctx_ba53bcd8c9f9): Entrada/Admin A02-A06/A20/B01/B02 (47/47 E2E, 888 web, matriz 27->21 erros). Worktree removido.
- 10.3 aceita (pi ctx_cb0582c9d58d): Agenda A09/A10 real determinístico/B08 em /admin/agenda/novo-evento (26/26 E2E, 888 web, matriz 21->16 erros). Nota: B08 produção sem foco explícito de chegada no formulário. Worktree removido.
- 10.5 aceita (pi ctx_7bf562796564): Financeiro A11/A12/B06/B07 (31/31 E2E + 3/3 -SemPix, 888 web, matriz 16->12 erros). Worktree removido.
- 10.4 aceita (pi ctx_70e84697f9c3): Treinos e Ligas A13-A17/B03-B05 (24/24 E2E, A16 estável, 888 web, matriz 12->5 erros, 0 órfãos). Worktree removido.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- Nenhuma na sessão 10. Histórico das sessões 1–9 preservado em b10cf30 e .agents/orquestracao.log.

## Pendências e dúvidas abertas
- 10.6 (task_35b78f618989, ready na Run run_9e004abdc2f8): Notificações A21, Responsividade (320px admin + barra/bottom sheet A19), Controles Comuns BR/pílula e 5 cenários restantes na matriz. Lançar a partir de LucasKohler/cobertura-e2e-integral.
- 10.7 (task_7b87c0a59fbb, pending na Run): Jornada contínua, telas.json, manifesto.json, matriz 0 erros/0 órfãos e .github/workflows/e2e.yml. Usar stacks separadas para integridade.spec.ts e zz-contrato-tempo.spec.ts com -RelogioControlado. Limite 2 E2E simultâneos.
- 7.5 aberta: revalidar todos os perfis (padrão direto/invertido, OAuth, Push, -SemPix, tempo, integridade, validar.ps1 com banco obrigatório e SeaweedFS), revisão cruzada Codex, gerar e conferir HTML navegável e ZIP sanitizado na Run (usar caminhos curtos em -DiretorioEvidencias por MAX_PATH no Windows). Exceções aprovadas por Lucas: Google OAuth real e Web Push real.

## Workers em andamento (dispatch: tarefa)
