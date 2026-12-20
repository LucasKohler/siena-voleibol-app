# Notas de orquestração: cobertura-e2e-integral
Sessão 11 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: 7.5 revalidação completa de todos os perfis, revisão cruzada Codex e pacote final HTML/ZIP na Run run_9e004abdc2f8

## Decisões (com o porquê)
- Sessão 10 (agy): 10.1-10.5 aceitas e integradas (5/5 Pi, 0 rejeições; matriz 35->5 erros).
- Sessão 11 (agy): 10.6 aceita (pi ctx_57e7f5f990a0, 709dbb1, 54/54 E2E, 888 web, matriz 0 erros). Worktree e2e-10-6 removido.
- Sessão 11 (agy): 10.7 aceita (pi ctx_bd53013771e1, ab59edc, jornada-continua 1/1, matriz 0 erros/0 órfãos, --auto-teste 21/21, 888 web, e2e.yml alinhado a validar.yml). Worktree e2e-10-7 removido.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- Nenhuma na sessão 11. Histórico das sessões 1–10 preservado em .agents/orquestracao.log.

## Pendências e dúvidas abertas
- 7.5 aberta (em andamento na Sessão 11): revalidar todos os perfis (validar.ps1 com banco obrigatório e SeaweedFS, padrão direto/invertido, OAuth com/sem provedor, Push local, -SemPix, tempo e integridade em stacks separadas com -RelogioControlado), revisão cruzada Codex, gerar e conferir HTML navegável e ZIP sanitizado na Run (usar caminhos curtos em -DiretorioEvidencias por MAX_PATH no Windows). Exceções aprovadas por Lucas: Google OAuth real e Web Push real.

## Workers em andamento (dispatch: tarefa)
