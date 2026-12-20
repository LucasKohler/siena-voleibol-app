# Notas de orquestração: cobertura-e2e-integral
Sessão 10 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: 10.1–10.6 (onda paralela pós-Stitch; lançar até 2 workers E2E simultâneos por vez na Run run_9e004abdc2f8)

## Decisões (com o porquê)
- Sessão 10 (agy): base E2E (b10cf30) integrada sobre origin/dev pós-Stitch (eec9d4a) no commit f978f34. Conflito em orca.yaml resolvido mantendo preparo vigente da dev; sessao.go, convocacao.go, barra-inferior.tsx e orquestracao.log conferidos; proposal.md atualizado para Orquestrador: agy · Revisor: Codex.
- Validação pós-merge: api (go vet + go test) OK, web (lint + typecheck + 888 testes) OK. Matriz estrutural: 30 telas, 251 cenários antigos com 0 órfãos e exatamente 35 erros CENARIO_SEM_MATRIZ dos novos cenários Stitch.
- Diagnóstico E2E inicial em f978f34 (siena-e2e-23800-c45c4cc5, limpeza 0/0): 132/195 passaram, 63 falharam (31 visuais das 30 telas, 1 matriz, 12 agenda/B08, 7 home-clube-perfil, 6 responsividade-navegacao, 2 ligas, 2 treinos, 1 financeiro, 1 jornada-continua). Resumo em scratch/run_9e004abdc2f8/diagnostico-base-f978f34/resumo-falhas.txt. Nota: caminhos longos em -DiretorioEvidencias estouram MAX_PATH no Windows; usar nomes curtos.
- Plano plano-retomada-pos-stitch.md traduzido em Seção 10 do tasks.md: 6 fatias paralelas de domínio (10.1–10.6) sem disputa de ALVOS, seguidas por 10.7 (jornada-continua, telas.json, manifesto.json, CI) e revalidação final + revisão Codex em 7.5. Preservada a Run run_9e004abdc2f8 e os aceites anteriores (37/38).

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- Histórico completo das sessões 1–9 preservado em b10cf30 e no log .agents/orquestracao.log.

## Pendências e dúvidas abertas
- Usar stacks separadas para e2e/integridade.spec.ts e e2e/zz-contrato-tempo.spec.ts com -RelogioControlado. Limite de 2 E2E simultâneos na máquina (trava no runner).
- 7.5 aberta até concluir 10.1–10.7, revalidar todos os perfis (padrão direto/invertido, OAuth, Push, -SemPix, tempo, integridade, validar.ps1 com banco obrigatório e SeaweedFS), revisar com Codex e entregar HTML navegável e ZIP sanitizado na Run. Exceções aprovadas por Lucas: Google OAuth real e Web Push real.

## Workers em andamento (dispatch: tarefa)
