# Notas de orquestração: cobertura-e2e-integral
Sessão 10 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: Aguardar 10.1 e 10.3; ao concluir cada uma, preencher vaga com 10.4–10.6 antes do gate 3 (lote 10: 1/5 aceitas)

## Decisões (com o porquê)
- Sessão 10 (agy): base E2E (b10cf30) integrada sobre origin/dev pós-Stitch (eec9d4a) no commit f978f34. Validação pós-merge: api OK, web OK (888 testes), matriz 35 erros CENARIO_SEM_MATRIZ e 0 órfãos. Diagnóstico inicial: 132/195 passaram, 63 falharam.
- 10.2 aceita (pi ctx_96a8f618e2e7) e integrada na branch: Home/Clube/Perfil + visuais A01/A07/A08/A14/A18/A19/A22 pós-Stitch, 32/32 E2E no worker, validar.ps1 -Parte web OK (888 testes), matriz caiu de 35 para 27 erros estruturais e 0 órfãos. Incluído web/e2e/visual/capturar.ts nos ALVOS (esperarHomeEstavel 3 cards Base + data BR).
- 10.1 (ctx_ba53bcd8c9f9) ficou 57 min sem sinal: enviado lembrete de status (msg_35b196758a16). Vaga da 10.2 preenchida com 10.3 Agenda (pi ctx_cb0582c9d58d em e2e-10-3). Limite de 2 E2E simultâneos mantido.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- Histórico completo das sessões 1–9 preservado em b10cf30 e no log .agents/orquestracao.log.

## Pendências e dúvidas abertas
- Usar stacks separadas para e2e/integridade.spec.ts e e2e/zz-contrato-tempo.spec.ts com -RelogioControlado. Limite de 2 E2E simultâneos na máquina.
- 7.5 aberta até concluir 10.1–10.7, revalidar todos os perfis, revisar com Codex e entregar HTML navegável e ZIP sanitizado na Run. Exceções aprovadas por Lucas: Google OAuth real e Web Push real.

## Workers em andamento (dispatch: tarefa)
- pi ctx_ba53bcd8c9f9: 10.1 (e2e-10-1, lembrete enviado)
- pi ctx_cb0582c9d58d: 10.3 (e2e-10-3)
