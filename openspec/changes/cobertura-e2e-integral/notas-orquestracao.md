# Notas de orquestração: cobertura-e2e-integral
Sessão 12 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: Conferir R3.2-A e R3.2-B no gate 3, integrar e fechar 7.5 com bateria completa + HTML/ZIP

## Decisões (com o porquê)
- Sessão 11 (agy): 10.6 (709dbb1, 54/54 E2E) e 10.7 (ab59edc, jornada 1/1, matriz 0 erros/0 órfãos, --auto-teste 21/21) aceitas. Fix pg_locks em api/internal/treinos/integridade_test.go (5bf1d19) — validar.ps1 com Postgres+SeaweedFS passou 5/5.
- Revisão Codex R3.1 (ctx_61845a3ba1d2, f978f34..5bf1d19): 7 achados corrigidos por R3-A (86d3d15) e R3-B (a759533), integrados em 77b36cb. Revisão Codex R3.2 (ctx_e46ffb49491a): 6 achados finais.
- Sessão 12 (agy): lançados R3.2-A e R3.2-B em paralelo (2 workers Pi) para corrigir os 6 achados da R3.2 antes da bateria final 7.5 na Run run_9e004abdc2f8.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)

## Pendências e dúvidas abertas
- Aguardar conclusão de R3.2-A e R3.2-B, conferir no gate 3, integrar na branch e rodar bateria completa 7.5 (validar.ps1 com Postgres+SeaweedFS, todos os perfis E2E com caminhos curtos em -DiretorioEvidencias, pacote consolidado HTML navegável + ZIP sanitizado), marcar [x] em 7.5 e entregar links diretos na Run. Exceções aprovadas por Lucas: Google OAuth real e Web Push real.

## Workers em andamento (dispatch: tarefa)
- pi ctx_26596cea4773: R3.2-A (task_f7f2109e44c8, e2e-r32-a)
- pi ctx_c1b47c30e782: R3.2-B (task_0cda07f3d289, e2e-r32-b)
