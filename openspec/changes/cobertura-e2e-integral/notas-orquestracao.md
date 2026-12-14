# Notas de orquestração: cobertura-e2e-integral
Sessão 1 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/Testes-E2E
Próxima tarefa: 1.3 — Congelar testes de contrato de tempo e persistência antes da implementação da 1.4

## Decisões (com o porquê)
- Run run_9e004abdc2f8 com 26 tarefas delegáveis. Proposta em cb4853d, stack 1.1 em 64cd66d e Agenda da Change 7 integrada localmente em 2c153fe.
- A base integrada aplicou 20261214120000_agenda.sql e repetiu o smoke real com limpeza. A cobertura própria da Agenda está na 6.1.
- Pular setup dos filhos E2E porque copia .env. Usar dependências do lockfile e configuração sintética.
- Se o despacho succeeded falhar no gate, reabrir a tarefa e despachar no worktree existente com briefing por handoff. --retry-of exige despacho falho.
- Em 1.1, Playwright 1.66.0 no Node 26/Windows com cache compartilhado preservado. O cache 1255/ffmpeg foi restaurado.
- 1.2 aceita após correção de uma linha no registro Playwright, passando a função com fixtures desestruturadas diretamente (Pi ctx_eae60f5682c5). Modo direto com PIX: siena-e2e-25040-05c803e8, 10/10. Modo inverso sem PIX: siena-e2e-20940-188f06cf, 10/10. Projetos, portas e recursos independentes; limpeza zero/zero em ambos. Validador web com 726 testes e validador completo com 5 checagens aprovados.
- Lote 1 fechado. Briefing de 1.3 criado pelo MCP em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/cobertura-e2e-integral-1.3.md. Vincular a sessão seguinte à mesma Run e iniciar 1.3 (task_7c00ad7da4fd) em worktree filho, base HEAD local, --setup skip. Executar a prova explícita de falha inicial antes de marcar 1.3.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da Run, relatório navegável e ZIP de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1 — três tentativas rejeitadas por stderr do Compose no PS 5.1, extração do Chromium 1187 e ExitCode vazio. Aceite após correção menor do handle e seletor exato. Duas rodadas reais e uma falha simulada confirmaram a limpeza. Validador web aprovou lint, tipos e 678 testes.
- 1.2 — primeira tentativa: siena-e2e-30600-2177f2ea abortou antes do psql por falso positivo do detector de marcadores em comentário, com limpeza confirmada. Lint reprovou papeis.ts. Provas de inversão de ordem e treino sem elegíveis pendentes. Candidato preservado no filho e em stash localizado.
- 1.2 — segunda tentativa: seed e objetos aceitos na preparação, 9/10 casos passaram. A etapa 501 foi fechada pelo serviço porque o prazo já havia vencido. Limpeza confirmou zero recursos (siena-e2e-42328-32580ed7). Validador web aprovou lint, tipos e 726 testes.
- 1.2 — na terceira entrega, a descoberta Playwright recusou o wrapper com parâmetro sem desestruturação. Corrigida uma linha, sem mexer em asserções ou fixtures.

## Pendências e dúvidas abertas
- Manter as 30 telas, Agenda integrada, homologação real Google OAuth/Web Push e evidências completas.
- 1.1 verificada no PowerShell 5.1. A 7.2 valida a plataforma do CI.

## Workers em andamento (dispatch: tarefa)
