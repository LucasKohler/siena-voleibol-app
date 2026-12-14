# Notas de orquestração: cobertura-e2e-integral
Sessão 2 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/Testes-E2E
Próxima tarefa: 2.1 — concluir gate do Pi em andamento e passar o plantão após o retorno

## Decisões (com o porquê)
- Run run_9e004abdc2f8 retomada na sessão sucessora. Proposta cb4853d, stack 1.1 em 64cd66d, Agenda Change 7 integrada em 2c153fe e 1.2 aceita na base local 05fa1ea.
- A base integrada aplicou 20261214120000_agenda.sql e repetiu o smoke real com limpeza. A cobertura própria da Agenda está em 6.1.
- Pular setup dos filhos E2E porque copia .env. Usar dependências do lockfile e configuração sintética.
- Se o despacho succeeded falhar no gate, reabrir a tarefa e despachar no worktree existente com briefing por handoff. --retry-of exige despacho falho.
- Em 1.1, Playwright 1.66.0 no Node 26/Windows com cache compartilhado preservado. O cache 1255/ffmpeg foi restaurado.
- 1.2 aceita após correção de uma linha no registro Playwright, passando a função com fixtures desestruturadas diretamente (Pi ctx_eae60f5682c5). Modo direto com PIX: siena-e2e-25040-05c803e8, 10/10. Modo inverso sem PIX: siena-e2e-20940-188f06cf, 10/10. Projetos, portas e recursos independentes, limpeza zero/zero em ambos. Validador web com 726 testes e validador completo com 5 checagens aprovados.
- 1.3 aceita no segundo despacho Pi ctx_0e054e0a45f1. Tag contrato13 passou nos seis casos com PostgreSQL e SeaweedFS reais. Tag contrato13suporte falhou exclusivamente em NovoServicoComRelogio e httpapi.ComRelogio, como esperado. Playwright siena-e2e-6060-8f42fa3e executou oito casos e todos falharam somente por CONTRATO13-PRECONDICAO-AUSENTE, sem skip. Limpeza zero/zero e validador completo com cinco checagens e 726 testes web aprovados.
- Briefing 1.4 pronto em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/cobertura-e2e-integral-1.4.md. A tarefa 1.4 deve passar as asserções congeladas e demonstrar o ciclo normal do binário padrão.
- 1.4 candidato em stash 81a2de4 e no filho e2e-1-4-relogio-jobs. Go com as duas tags passou 8/8 com PostgreSQL e SeaweedFS. Validador completo verde. Modo padrão siena-e2e-42508-96829580 iniciou ciclo real e passou 10/10. Modo controlado siena-e2e-43484-311b3c68 passou 3/8. Ambos limparam 0/0.
- 1.3 reaceita em 1a95281. O Pi isolou a cobrança da guarda, alinhou o relógio da página e acertou a leitura de error.code. Correção menor do orquestrador preservou microssegundos do timestamp Go/PostgreSQL ao calcular 90 dias. Integrada temporariamente com o candidato 1.4, siena-e2e-42868-e6b04af2 passou 8/8, limpou 0/0 e o validador passou 5/5 (726 testes web).
- 1.3 pós-correção sem controle: siena-e2e-29332-724d4a35 confirmou 8/8 falhas explícitas da pré-condição, sem skip, e limpeza 0/0.
- 1.4 aceita em 9429f88, Pi ctx_d82802b37007. Relógio compartilhado cobre a leitura da guarda, modo dedicado segue a parede até PUT, modo padrão usa relógio vivo em cada etapa. Go com ambas tags 8/8 em PostgreSQL e SeaweedFS descartáveis, Playwright controlado siena-e2e-17292-7687bc9f 8/8 com spec 1.3 intacto, padrão siena-e2e-39828-52298811 10/10 com ciclo periódico inicial no log. Limpeza 0/0 nos dois runners, validador 5/5 e filho removido.
- Briefing 1.5 em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/cobertura-e2e-integral-1.5.md. Na sessão 2, aceitaram-se 1.3 e 1.4. Houve sete devolutivas válidas tratadas dos workers até o aceite 1.5; a rejeição técnica de worker_done sem task-id foi reenviada.
- 1.5 aceita em e76faa9. Coleta das duas seleções sem erro: 30 telas (Agenda incluída), 251 cenários, 26 vinculados (15 parciais), 225 SEM_TESTE, 15 cenários com homologação pendente. Auto-teste 7/7, runner siena-e2e-41240-55430abd 4/4, limpeza 0/0 e validador 5/5. Correção menor do orquestrador usou test.info() e normalizou arquivos do Playwright relativos a e2e/. Modo estrito deve continuar vermelho enquanto houver lacunas.
- 2.1 é a última devolutiva que cabe neste lote pelo limite de oito. Briefing em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/cobertura-e2e-integral-2.1.md. A revisão das referências deve tentar projeto Stitch original da proposta; preservar alternativa reproduzível nos HTMLs locais e registrar bloqueio, se houver.
- 2.1: confirmados A01 e A14. Pi entrega infraestrutura e comandos. Orquestrador captura duas vezes, revisa pares e testa diff negativo. CDN pinado Tailwind 3.4.17 com forms 0.5.10 e container-queries 0.1.1 respondeu HTTP 200 no ambiente do gate. Pergunta respondida em msg_b6fa265a6b82. Limite de devolutivas atingido com a pergunta; concluir gate do despacho aberto antes de iniciar sucessora.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1 — três tentativas por stderr do Compose no PS 5.1, extração do Chromium 1187 e ExitCode vazio. Aceite após correção menor do handle e seletor exato. Duas rodadas reais e uma falha simulada confirmaram limpeza. Validador web com 678 testes.
- 1.2 — primeira tentativa: falso positivo de marcadores em comentário abortou antes do psql, com limpeza. Lint reprovou papeis.ts. Segunda: 9/10, a etapa 501 fechou por prazo vencido, com limpeza zero/zero e 726 testes do validador web. Terceira: descoberta Playwright recusou wrapper sem desestruturação, corrigido em uma linha.
- 1.3 — Pi ctx_8fb919869822 rejeitado: 5 contratos baseline Go passaram com PostgreSQL e SeaweedFS, treinos falhou por binding não usado e comparação text = uuid na consulta de avisos. Tag contrato13suporte falhou apenas nos símbolos esperados. Validador e runner E2E falharam no build por incompatibilidade com fixtures e tipos; execução siena-e2e-39404-0e07ef6e limpou zero/zero. Candidato em stash 26c4dab.
- 1.4 — Pi ctx_29940a1afb5d: no modo controlado a página avançou 4 ms, código de erro foi lido do campo errado e o ciclo de lembretes removeu o comprovante da seed antes do cenário de guarda. Reaberta 1.3 e 1.4 devolvida a pending sem alterar as regras do contrato.
- 1.5 — Pi ctx_5b6f708e8aa8 rejeitado. Erro de sintaxe em verificar.mjs; após ajuste diagnóstico de uma linha, coleta oficial falhou nos dois modos com import.meta fora de módulo em matriz.spec.ts, mascarado em 26 erros de vínculo. Validador geral 5/5, auto-teste real 4/5, estático 5/5, 30 telas/251 cenários e estrito vermelho conforme lacunas iniciais. Candidata em 2cb98d6. Revisão em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/cobertura-e2e-integral-1.5-revisao.md.

## Pendências e dúvidas abertas
- Manter as 30 telas, Agenda integrada, homologação real Google OAuth e Web Push e evidências completas.
- 1.1 verificada no PowerShell 5.1. A 7.2 valida a plataforma do CI.

## Workers em andamento (dispatch: tarefa)
- ctx_52f77e86b0ce: 2.1 Comparação com o Stitch (Pi, filho e2e-2-1-stitch, --setup skip, handoff msg_ae3be4c39c3a).
