# Notas de orquestração: cobertura-e2e-integral
Sessão 2 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/Testes-E2E
Próxima tarefa: 1.4 — validar relógio e ciclo de jobs com contratos congelados e binário padrão

## Decisões (com o porquê)
- Run run_9e004abdc2f8 retomada na sessão sucessora. Proposta cb4853d, stack 1.1 em 64cd66d, Agenda Change 7 integrada em 2c153fe e 1.2 aceita na base local 05fa1ea.
- A base integrada aplicou 20261214120000_agenda.sql e repetiu o smoke real com limpeza. A cobertura própria da Agenda está em 6.1.
- Pular setup dos filhos E2E porque copia .env. Usar dependências do lockfile e configuração sintética.
- Se o despacho succeeded falhar no gate, reabrir a tarefa e despachar no worktree existente com briefing por handoff. --retry-of exige despacho falho.
- Em 1.1, Playwright 1.66.0 no Node 26/Windows com cache compartilhado preservado. O cache 1255/ffmpeg foi restaurado.
- 1.2 aceita após correção de uma linha no registro Playwright, passando a função com fixtures desestruturadas diretamente (Pi ctx_eae60f5682c5). Modo direto com PIX: siena-e2e-25040-05c803e8, 10/10. Modo inverso sem PIX: siena-e2e-20940-188f06cf, 10/10. Projetos, portas e recursos independentes, limpeza zero/zero em ambos. Validador web com 726 testes e validador completo com 5 checagens aprovados.
- 1.3 aceita no segundo despacho Pi ctx_0e054e0a45f1. Tag contrato13 passou nos seis casos com PostgreSQL e SeaweedFS reais. Tag contrato13suporte falhou exclusivamente em NovoServicoComRelogio e httpapi.ComRelogio, como esperado. Playwright siena-e2e-6060-8f42fa3e executou oito casos e todos falharam somente por CONTRATO13-PRECONDICAO-AUSENTE, sem skip. Limpeza zero/zero e validador completo com cinco checagens e 726 testes web aprovados.
- Briefing 1.4 pronto em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/cobertura-e2e-integral-1.4.md. A tarefa 1.4 deve passar as asserções congeladas e demonstrar o ciclo normal do binário padrão.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1 — três tentativas por stderr do Compose no PS 5.1, extração do Chromium 1187 e ExitCode vazio. Aceite após correção menor do handle e seletor exato. Duas rodadas reais e uma falha simulada confirmaram limpeza. Validador web com 678 testes.
- 1.2 — primeira tentativa: falso positivo de marcadores em comentário abortou antes do psql, com limpeza. Lint reprovou papeis.ts. Segunda: 9/10, a etapa 501 fechou por prazo vencido, com limpeza zero/zero e 726 testes do validador web. Terceira: descoberta Playwright recusou wrapper sem desestruturação, corrigido em uma linha.
- 1.3 — Pi ctx_8fb919869822 rejeitado: 5 contratos baseline Go passaram com PostgreSQL e SeaweedFS, treinos falhou por binding não usado e comparação text = uuid na consulta de avisos. Tag contrato13suporte falhou apenas nos símbolos esperados. Validador e runner E2E falharam no build por incompatibilidade com fixtures e tipos; execução siena-e2e-39404-0e07ef6e limpou zero/zero. Candidato em stash 26c4dab.

## Pendências e dúvidas abertas
- Manter as 30 telas, Agenda integrada, homologação real Google OAuth e Web Push e evidências completas.
- 1.1 verificada no PowerShell 5.1. A 7.2 valida a plataforma do CI.

## Workers em andamento (dispatch: tarefa)
- ctx_29940a1afb5d: 1.4 (Pi, filho e2e-1-4-relogio-jobs da base d487f8f, --setup skip, handoff msg_c7b73c8a0469).
