# Notas de orquestração: cobertura-e2e-integral
Sessão 12 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: Aguardar autorização do Lucas para push/PR para dev e arquivamento do change

## Decisões (com o porquê)
- Sessão 12 (agy): corrigidos os 6 achados da R3.2 por R3.2-A (327cdb5, financeiro.spec.ts: B06 fuso SP, A12 -SemPix, B07 finally) e R3.2-B (f3b2601, A10 isolamento de contas colidentes + baseline A10 regenerada, revisaoGit real nas 31 baselines, revisao-visual-r3 sem SHA hardcoded).
- Sessão 12 (agy): na 1ª bateria completa descobrimos 1 falha de ordem em B06 (financeiro-reflexos confirma 35801 centavos em Masculino Competição antes de financeiro.spec.ts); R3.2-C (922a336) corrigiu somando cobranças pagas extras da execução no recebido esperado (26/26 combinado, 23/23 isolado).
- Sessão 12 (agy): bateria final 7.5 concluída sobre a revisão limpa c26d285 com 100% verde: validar.ps1 5/5 (Postgres+SeaweedFS, 894 web), matriz 0 erros/0 órfãos/--auto-teste 21/21, 9 perfis E2E 530/530 aprovados (0 falhas, 0 pulados, 0 instáveis), prova OAuth sem provedor 6/6 falhas esperadas, pacote HTML+ZIP (196 arquivos, SHA-256 0BC87D0D60EA581EEB64DE903FD3D83ECCC08A1E2755CA8D4B1F8D711964D3E4) extraído e conferido (--conferir OK). Tarefa 7.5 marcada [x].

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)

## Pendências e dúvidas abertas
- Change cobertura-e2e-integral 100% concluído (38/38 tarefas [x]). Aguardando autorização do Lucas para push, abertura de PR para dev e arquivamento. Exceções de aceite autorizadas por Lucas: Google OAuth real e Web Push real (10 roteiros HTTPS pendentes em docs/homologacao-e2e.md).
- Pacote consolidado 7.5 (revisão c26d285): HTML em C:/Users/lucas/AppData/Local/Temp/siena-e2e-pos-stitch-75/index.html e ZIP em C:/Users/lucas/AppData/Local/Temp/siena-e2e-pos-stitch-75.zip.

## Workers em andamento (dispatch: tarefa)
