# Notas de orquestração: cobertura-e2e-integral
Sessão 3 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/Testes-E2E
Próxima tarefa: 3.1 — Casos de identidade (task_346d6a229664), Run run_9e004abdc2f8

## Decisões (com o porquê)
- Run run_9e004abdc2f8 retomada na sessão sucessora. Proposta cb4853d, stack 1.1 em 64cd66d, Agenda Change 7 integrada em 2c153fe e 1.2 aceita na base local 05fa1ea.
- A base integrada aplicou 20261214120000_agenda.sql e repetiu o smoke real com limpeza. A cobertura própria da Agenda está em 6.1.
- Pular setup dos filhos E2E porque copia .env. Usar dependências do lockfile e configuração sintética.
- Se o despacho succeeded falhar no gate, reabrir a tarefa e despachar no worktree existente com briefing por handoff. --retry-of exige despacho falho.
- Em 1.1, Playwright 1.66.0 no Node 26/Windows com cache compartilhado preservado. O cache 1255/ffmpeg foi restaurado.
- 1.2 aceita após correção de uma linha no registro Playwright, passando a função com fixtures desestruturadas diretamente (Pi ctx_eae60f5682c5). Modo direto com PIX: siena-e2e-25040-05c803e8, 10/10. Modo inverso sem PIX: siena-e2e-20940-188f06cf, 10/10. Projetos, portas e recursos independentes, limpeza zero/zero em ambos. Validador web com 726 testes e validador completo com 5 checagens aprovados.
- 1.3 aceita no segundo despacho Pi ctx_0e054e0a45f1. Tag contrato13 passou nos seis casos com PostgreSQL e SeaweedFS reais. Tag contrato13suporte falhou exclusivamente em NovoServicoComRelogio e httpapi.ComRelogio, como esperado. Playwright siena-e2e-6060-8f42fa3e executou oito casos e todos falharam somente por CONTRATO13-PRECONDICAO-AUSENTE, sem skip. Limpeza zero/zero e validador completo com cinco checagens e 726 testes web aprovados.
- 1.3 reaceita em 1a95281. O Pi isolou a cobrança da guarda, alinhou o relógio da página e acertou a leitura de error.code. Correção menor do orquestrador preservou microssegundos do timestamp Go/PostgreSQL ao calcular 90 dias. Integrada temporariamente com o candidato 1.4, siena-e2e-42868-e6b04af2 passou 8/8, limpou 0/0 e o validador passou 5/5 (726 testes web).
- 1.3 pós-correção sem controle: siena-e2e-29332-724d4a35 confirmou 8/8 falhas explícitas da pré-condição, sem skip, e limpeza 0/0.
- 1.4 aceita em 9429f88, Pi ctx_d82802b37007. Relógio compartilhado cobre a leitura da guarda, modo dedicado segue a parede até PUT, modo padrão usa relógio vivo em cada etapa. Go com ambas tags 8/8 em PostgreSQL e SeaweedFS descartáveis, Playwright controlado siena-e2e-17292-7687bc9f 8/8 com spec 1.3 intacto, padrão siena-e2e-39828-52298811 10/10 com ciclo periódico inicial no log. Limpeza 0/0 nos dois runners, validador 5/5 e filho removido.
- 1.5 aceita em e76faa9. Coleta das duas seleções sem erro: 30 telas (Agenda incluída), 251 cenários, 26 vinculados (15 parciais), 225 SEM_TESTE, 15 cenários com homologação pendente. Auto-teste 7/7, runner siena-e2e-41240-55430abd 4/4, limpeza 0/0 e validador 5/5. Correção menor do orquestrador usou test.info() e normalizou arquivos do Playwright relativos a e2e/. Modo estrito deve continuar vermelho enquanto houver lacunas.
- 2.1 aceita em 1b125b9 (Pi ctx_52f77e86b0ce, filho removido). Stitch online consultado e quadros A01/A14 confirmados, sem revisão/exportação aprovada mais recente identificada. Usados os HTMLs locais com SHA-256. Revisão visual do piloto registrada no manifesto. Ajuste menor do orquestrador vinculou aprovação do manifesto aos hashes dos PNGs, HTML e máscaras, usando LF nos textos.
- 2.1: geração siena-e2e-30244-20d997b7 2/2. Comparações siena-e2e-40092-0441c518 e siena-e2e-43804-4197b264 2/2 cada e zero pixels acima do limiar fora das máscaras. A14 variou até 2 níveis por canal (limiar 8). Prova negativa siena-e2e-41344-78d8615a reprovou A01 com 2.715/329.160 pixels e PNG de diff, A14 passou. Alteração revertida. Limpeza 0/0 em todas. Validador 5/5 (726 testes web). Matriz 30 telas, 251 cenários, 28 vinculados (17 parciais), 223 SEM_TESTE, 15 homologações pendentes; 0 erros na coleta.
- 44 evidências visuais sanitizadas de 2.1 (pares, PNGs, diffs e manifestos): C:/Users/lucas/AppData/Roaming/orca/chat-scratch/70fe64810e6fbf9ab1b3179e546973dd/run_9e004abdc2f8/evidencias-2.1. Reaproveitar na entrega de 7.4 como evidência do piloto, preservando o resultado explícito da alteração deliberada.
- Sessão sucessora retomou d4468bd com 6/28 aceitas e caixa de entrada vazia. A 2.2 valida Chromium móvel e desktop e WebKit móvel; preservar a seleção dos pilotos e confirmar a integração de CI em 7.2.
- Pi não pode instalar dependências nem rodar o E2E pela whitelist. Orquestrador roda gates na base; WebKit 2405 já instalado pelo Playwright local com cache preservado.
- 2.2: corrigir a acessibilidade já especificada da barra com tabIndex=0 nos links disponíveis. Prova mínima em WebKit Windows confirmou que Tab pula links implícitos e alcança links com tabindex explícito. Encaminhar esta linha para a revisão cruzada.
- 2.2 aceita (Pi ctx_40301c9e0ac5): runner siena-e2e-28500-8bb6a001 passou 8/8 em Chromium móvel, 8/8 em desktop e 8/8 em WebKit móvel; pilotos A01/A14 2/2. Contratos controlados siena-e2e-38144-c3c2ed65 8/8. Ambos limparam 0/0. Web 3/3 com 726 testes. Matriz 30 telas/251 cenários, 37 vinculados (20 parciais), 214 sem teste, 15 homologações pendentes e 0 erros.
- Evidências da 2.2: 18 PNGs e resultados sanitizados de 26 casos em C:/Users/lucas/AppData/Roaming/orca/chat-scratch/c20531a6542d8ecaa084f16d59f526cb/run_9e004abdc2f8/evidencias-2.2. Usar no índice/ZIP da 7.4.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1 — três tentativas por stderr do Compose no PS 5.1, extração do Chromium 1187 e ExitCode vazio. Aceite após correção menor do handle e seletor exato. Duas rodadas reais e uma falha simulada confirmaram limpeza. Validador web com 678 testes.
- 1.2 — primeira tentativa: falso positivo de marcadores em comentário abortou antes do psql, com limpeza. Lint reprovou papeis.ts. Segunda: 9/10, a etapa 501 fechou por prazo vencido, com limpeza zero/zero e 726 testes do validador web. Terceira: descoberta Playwright recusou wrapper sem desestruturação, corrigido em uma linha.
- 1.3 — Pi ctx_8fb919869822 rejeitado: 5 contratos baseline Go passaram com PostgreSQL e SeaweedFS, treinos falhou por binding não usado e comparação text = uuid na consulta de avisos. Tag contrato13suporte falhou apenas nos símbolos esperados. Validador e runner E2E falharam no build por incompatibilidade com fixtures e tipos; execução siena-e2e-39404-0e07ef6e limpou zero/zero. Candidato em stash 26c4dab.
- 1.4 — Pi ctx_29940a1afb5d: no modo controlado a página avançou 4 ms, código de erro foi lido do campo errado e o ciclo de lembretes removeu o comprovante da seed antes do cenário de guarda. Reaberta 1.3 e 1.4 devolvida a pending sem alterar as regras do contrato.
- 1.5 — Pi ctx_5b6f708e8aa8 rejeitado. Erro de sintaxe em verificar.mjs; após ajuste diagnóstico de uma linha, coleta oficial falhou nos dois modos com import.meta fora de módulo em matriz.spec.ts, mascarado em 26 erros de vínculo. Validador geral 5/5, auto-teste real 4/5, estático 5/5, 30 telas/251 cenários e estrito vermelho conforme lacunas iniciais. Candidata em 2cb98d6. Revisão em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/cobertura-e2e-integral-1.5-revisao.md.
- 2.2 — Pi ctx_55a051ecfccf falhou por 503 do opencode-go antes de entregar. Validador não rodou; retry no mesmo filho.
- 2.2 — Pi ctx_78dc96c3e45b: web 3/3 e 726 testes, matriz 30 telas/251 cenários/37 vinculados (20 parciais), sem erros. Runner siena-e2e-9600-cd0e5d4c: 5/8 por projeto, pilotos 2/2, limpeza 0/0. Foco capturou link da Home em Chromium e não alcançou links em WebKit; Clube extraiu iniciais em Chromium e leu antes de carregar em WebKit; coluna leu div de largura zero. Candidata guardada em stash por ALVOS.
- 2.2 — Pi ctx_b28581926344: runner siena-e2e-44908-047ca4fa, 25/26 (pilotos 2/2), única falha em Alt+Tab no WebKit móvel. Layout, Clube e teclado Chromium passaram. Limpeza 0/0, validador web 3/3 e matriz 0 erros. Candidata em stash por ALVOS.

## Pendências e dúvidas abertas
- Manter as 30 telas, Agenda integrada, homologação real Google OAuth e Web Push e evidências completas.
- 1.1 verificada no PowerShell 5.1. A 7.2 valida a plataforma do CI.
- 2.1 registrou as divergências A01/A14 no manifesto. Levar os pontos de fidelidade à revisão das telas em 3.4/4.1 e a decisão de produto dos desvios em aberto ao aceite 7.5. A14 tem máscara apenas na região dinâmica já documentada; usar os diffs e as imagens do gate como evidência.
- 2.1 foi conferida no ambiente Windows existente. Conferir as comparações na plataforma do CI em 7.2.

## Workers em andamento (dispatch: tarefa)
