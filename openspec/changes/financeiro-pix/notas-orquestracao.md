# Notas de orquestração: financeiro-pix
Sessão 2 | Codex | 2026-12-12 | ADE: Orca local, Run run_86d0dfbab131 | branch: LucasKohler/change-6
Próxima tarefa: 2.3 [worker] [TESTES] — conferir diff e confirmar o RED do PIX fixo antes de despachar 2.4. Progresso 3/20.

## Decisões (com o porquê)
- Proposta aprovada, validada estritamente e registrada no commit 18e5637 antes do primeiro lote; preparação 1.1 concluída.
- O gate dos testes dos pares sensíveis exige falha reproduzível pela funcionalidade ausente. Congele em commit só de testes antes de iniciar outro worker para produção. Marque os dois itens e registre aceite somente após o verde do par, com testes sem alterações.
- Preservar acesso global dos admins existentes e prever escopo financeiro explicitamente restrito, validado no servidor. O seletor de categoria B01 é um filtro; coach não recebe acesso financeiro.
- Linha de base verde pelo MCP e pelo validador completo com SIENA_TEST_DATABASE_URL do AGENTS.md apontando para 127.0.0.1:55436. Nos briefings iniciais, use 55436 onde diz 5432. SeaweedFS está saudável em 8333 com bucket inicializado.
- Testes 2.1 conferidos e congelados no commit ce00341. O MCP reproduziu o RED no go vet por `httpapi.ComTransporteDePush` ausente; o RED funcional anterior cobriu rota, destino do aviso e tipo push. Confirme o verde com banco, preserve o commit de testes e só então marque 2.1 e 2.2.
- Correção mecânica da base de testes em b5e9ef8: só removeu import sem uso; validador manteve o RED esperado antes da produção.
- Par 2.1/2.2 aceito em c20c761. Correção exclusiva do cleanup no commit 4c269c0; testes preservados durante a implementação. O validador passou pelo MCP e no shell com PostgreSQL habilitado; 465 testes web passaram. O service worker também passou em quatro verificações direcionadas. Ambos os worktrees filhos e branches removidos pelo Orca imediatamente após o aceite.
- Na publicação, `atleta_ids` ausente indica categoria inteira, vazio ou null é inválido. A migração 20261209120000 usa amount_cents bigint e a transação mantém travas compartilhadas sobre admin e destinatários elegíveis.

## Preferências e correções do Lucas
- Usar eng-fluxo para os gates e Pi por padrão. Dinheiro e comprovantes seguem testes congelados antes de implementação, em sessões distintas.
- Continuar autonomamente, sem merge. O change aprovado é o sexto de sete.
- Passo D.3 reforçado pelo Lucas: imediatamente após o commit que incorpora o trabalho aceito, remova o worktree filho e sua branch com `orca worktree rm --worktree path:<worktree do worker> --force --delete-branch`. Confira antes o caminho absoluto do filho pelo recibo do Orca e pelo worktree. Preserve worktrees rejeitados ou pendentes. No par sensível, faça a limpeza de ambos após o aceite do par.
- Rótulo `[worker]` já aplicado apenas em `tasks.md` e `openspec/config.yaml` no commit 383823b, entre lotes. Preserve esse rótulo. Changes arquivados ficaram como estavam. PRs eng-home #7 e siena-voleibol-app #12.

## Tentativas rejeitadas (tarefa: motivo)
- 2.1 tentativa 1 (ctx_9725d9f3e10a): diff só com testes, mas o teste de Web Push relê inscrição/preferência e não falha se o produtor nunca despachar; falta provar que cobrança e aviso já estão visíveis em outra conexão no instante do push e que rollback não despacha.
- 2.2 tentativa 1: MCP ok sem banco; com PostgreSQL, `t.Context()` cancelado em t.Cleanup de dois testes de rollback. Gate identificou ainda `atleta_ids: null`, intervalo SQL menor que int64 e necessidade de fixar elegibilidade na transação. Produção guardada no stash `rejeitada financeiro-pix 2.2 tentativa 1`.
- 2.3 tentativa 1 (ctx_b94965cb9342, fin-pix-23): userEvent.setup sobrescreve o mock do clipboard; variar SVG não prova integridade do código QR. Gate de diff rejeitado, worktree preservado. Orca recusou retry-of do dispatch concluído com succeeded mesmo após marcar a tarefa failed; lançada correção em filho separado.

## Pendências e dúvidas abertas
- No gate com serviços, execute o validador com os testes de PostgreSQL habilitados. O MCP valida sem herdar env de outro processo; complemente com o mesmo comando no shell com SIENA_TEST_DATABASE_URL ajustada quando necessário.

## Workers em andamento (dispatch: tarefa)
- ctx_536ffc0e8a48: correção do gate 2.3 em fin-pix-23-gate (task_546dca910f1c). Comparar arquivo Go com a tentativa anterior, rodar RED e congelar testes antes de completar a tarefa Orca 2.3 e liberar 2.4.
