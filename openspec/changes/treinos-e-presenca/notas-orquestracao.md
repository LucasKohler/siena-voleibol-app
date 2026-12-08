# Notas de orquestração: treinos-e-presenca
Sessão 2 | Codex | 2026-12-08 | Orca run_eedc9634783a | LucasKohler/Change-4
Próxima tarefa: 5.2 job, fila e endpoint manual. Validar 5.1 e 5.2 juntas antes do aceite.
Abertura do lote 2: 13/21 tarefas aceitas. HEAD de implementação e2e0e2d, checkpoint do lote 1 em 52fedea. Base do diff 6475c67. Proposta aprovada em 3fdeaf2. Run reassociado e caixa conferida sem mensagens. PostgreSQL 17 descartável ativo.

## Decisões (com o porquê)
- Tasks.md registra o aceite por gate integrado, inclusive quando o Run já mostra testes ou entregas intermediárias como completed. Preserve os pares teste/implementação sensível em OpenCode separado, a versão congelada do patch e o Git local.
- Proposta e spec fixam lembretes de 24h e 5h, resposta até início menos 3h e horários civis America/Sao_Paulo. Inscrição opaca por sessão/instalação, geração em push_subscriptions.revision e push_deliveries.subscription_revision.
- O transporte Web Push valida allowlist, fixa IP público no dial, preserva TLS/SNI do provedor, rejeita proxy herdado e redirecionamento, e compara titular e geração antes de desativar após 404/410.

## Preferências e correções do Lucas
- A orientação atual substitui a sessão única. Releia ~/eng-home/.agents/skills/orquestrar-deepseek/SKILL.md (Lote e F). Continue até o fim sem aguardar Lucas entre lotes. Saia só com workers tratados, commite o checkpoint, abra a sucessora pelo passo F e repasse a instrução a cada sessão.
- Sem ler ou imprimir .env, chaves ou tokens reais, sem push, PR, merge, deploy ou archive. Gemini por diff local conforme ~/eng-home/REVIEW.md. Gates finais e jornadas em produção mesmo com pendência externa.
- Somente na conclusão ou em bloqueio concreto sem recuperação autorizada, envie resumo final também a orca_session_id:7fe255ff-115b-43b9-9f14-d90e14c94479 por orca orchestration send --environment local --type handoff, com progresso, commit, evidências, revisão e pendências. A sessão sucessora nasce via orca agent launch.

## Evidências e tentativas
- 1.1/1.2: seis cenários de integridade com PostgreSQL 17, Up/Down e overlay fora de ordem com fixture independente da Change 7 verdes. 2.1/2.2: dez TestTreinosContrato verdes, sem skips, depois de 404 vermelho. 3.1/3.2/3.3 e 4.3: A13/A14, Home, B03 e service worker aceitos no validador.
- 4.1/4.2: patch 4.1 final SHA-256 B566B52E9CD3D86146E80593328E43A444BD748AC00F0D35077E9CB0349F7383, 29 testes focados de push e 5 de config verdes. 4.2 precisou de ajustes de DNS no dial, WNS/Apple e geração. Cinco gates e 410 testes web em ee9c4f3.
- 2.3: ctx_b8d851e69238 encerrou sem worker_done. Arquivos recuperados, gofmt/go vet limpos, 2 unitários verdes e 8 provas HTTP vermelhas por 404 real no PostgreSQL obrigatório. Patch siena-change4-2.3.patch SHA-256 ABA8C31927466F39EDC04A9500BA81C00DABB2F38CA9723F0ED9ABDA2DFDCB65, importado intacto em worker distinto (2.4 ctx_03038c153ab3). O arquivo temporário zz_validacao_local_test.go foi removido sob pedido do worker. Aceitas 2.3/2.4. A escrita bloqueia sessão, conta, ficha e presença antes de conferir o relógio e gravar. Revisão ausente ou nula recusada, zero válido. Dois testes unitários e oito HTTP sem skips, e cinco gates com 434 testes web. Logs TEMP/siena-change4-gate-2.3-2.4-final.log e siena-change4-2.3-2.4-verbose.log.
- 4.4: ctx_4694e1b66e1a inicial rejeitado por TypeScript TS2322, reconciliação confundindo leitura falha com inscrição ausente, retry de desativação e texto de 3h em A22. Patch inicial preservado em stash. Correção OpenCode ctx_4426704a7283 passou tipos e testes focados antes de ajustes finais de ESLint e 5xx ambíguo. 4.4 aceita em 56ef1c1: cinco gates com PostgreSQL obrigatório, 434 testes web e build de produção. Edge integrado no mesmo build chegou a A06. Em duas tentativas o PUT não foi emitido. Na segunda, PushManager.subscribe continuou pendente 35s com permissão concedida e gesto ativo. Evidências TEMP/siena-change4-build-4.4.log e siena-change4-edge-optin2.log.
- OpenSpec estrito passou 13/13 no baseline. Build de produção intermediário em cd347b5. Prévia real de A03–A06 → B02 → Home, série/edição individual de B03, deep link Home → A13 e A14 sem motivo pré-selecionado. Chromium 159, 390×844: capturas em %TEMP%/siena-change4-app-preflight, referentes em %TEMP%/siena-change4-references; comparação visual parcial registrada no histórico do lote.
- Edge 158.0.4370.61 abriu e revogou inscrição WNS real em preflight. Chromium recebeu notificação via injeção CDP no service worker. Prova de entrega pelo app e clique desktop ainda pendente. iOS real pendente de entrega e clique porque este Windows/Orca não disponibiliza aparelho. A emulação não equivale à prova nativa.

## Pendências e ambiente
- Reassocie run_eedc9634783a com run-use e processe check. DAG de lembretes 5.1 após 2.4 e 4.2, 5.2 após 5.1, 5.3 após 5.2, 5.4 após 5.3 e 5.5 após 3.3 e 5.2. IDs e briefings já estão no Run. Briefings e utilitários no %TEMP% com prefixo siena-change4-.
- Go 1.26.3, Node 26.13.0 e dependências web no principal. Docker siena-change4-pg (17, 127.0.0.1:64776, trust, postgres) já usado nos testes. Use %TEMP%/siena-change4-gate.ps1 <nome> para scripts/validar.ps1, SIENA_EXIGIR_BANCO_TESTE=1 e GOFLAGS=-count=1. Para isolar evidência, rode testes focados com -v e confira SKIP.
- 6.1–6.3: no diff final, repita validador, openspec validate --all --strict, verificação Change 7 e build de produção. Modelo de briefing separado API e web em %TEMP%/siena-change4-review-{api,web}.modelo.md. Conduzir Gemini e registrar SHA/veredito.
- Roteiros %TEMP%/siena-change4-journey.cjs com --responses (B03/Home/A13/A14) e --push (opt-in, preferência e logout no Edge). Faça build Next com API_URL=http://127.0.0.1:8104 e binário Go %TEMP%/siena-change4-journey-api.exe, sem carregar dotenv. Use nome de banco descartável novo por execução. Bancos siena_change4_jornada_optin e siena_change4_jornada_optin2 já usados. siena_change4_jornada_respostas está reservado à primeira prova de respostas. Roteiros usam identidades e VAPID efêmeros em memória. Amplie com B03 manual, A21 automático e clique real quando 5.x estiver aceita.
- Confira filhos antigos antes da limpeza final. Preserve qualquer diff pendente, rejeitado ou não incorporado. Sem apagar trabalho alheio.

## Lote 2
- 5.1, ctx_271ceff12786: três arquivos de teste revisados, patch TEMP/siena-change4-5.1.patch SHA-256 5E6FA5CBAC06B57E563220DE110F5DE5B870C77BE2842DC9E1A2114DECCE73F6. Gate obrigatório parou no vermelho de compilação de ExecutorDeLembretes e AgendarLembreteManual. TestPublicarLembretesDeTreinoPorSessaoEFase passou isolado no PostgreSQL. Evidência TEMP/siena-change4-5.1-red.log.
- 5.2: complemento TEMP/siena-change4-5.2-handoff.md. A leitura que carrega o destino do provedor deve exigir o titular e a revisão esperados na fila na própria query, para proteger troca de conta concorrente.

- 5.2 primeira tentativa, ctx_de439dca4c8e: cinco gates locais com PostgreSQL obrigatório e 434 testes web passaram, mas o diff foi rejeitado. Relógio do início reaproveitado por todo o dreno, leitura final sem revalidar critérios de treino e contagem manual separada da inserção podem gerar envio fora da janela ou sucesso com zero entregas. Tentativa em stash e patch TEMP/siena-change4-5.1-5.2-attempt1.patch. Log de gate TEMP/siena-change4-5.1-5.2-attempt1.log. Correção detalhada em TEMP/siena-change4-5.2-retry2.md.

- 5.2 tentativa 2, ctx_58223d5e0e38: os três pontos foram corrigidos. Gate local com PostgreSQL obrigatório e 434 testes web passou. Patch TEMP/siena-change4-5.1-5.2-attempt2.patch SHA-256 35D45D6CF3A8F550E6F345AE8789F25124ED403F4577BB19CAC562AE020F4D31, também em stash. Retorno pontual por TTL envelhecer durante SELECT/DNS, com POST possível após expiração. Briefing TEMP/siena-change4-5.2-retry3.md.

## Workers em andamento
- 5.2 em correção, tarefa Orca task_c685a3b23d2d. 5.3 e 5.5 aguardam aceite local do par.
