# Notas de orquestração: financeiro-pix
Sessão 3 | Codex | 2026-12-12 | ADE: Orca local, Run run_86d0dfbab131 | branch: LucasKohler/change-6
Próxima tarefa: 2.7 [worker] — testes RED de acesso ao comprovante. Progresso 7/20 após aceite de 2.5/2.6.

## Decisões (com o porquê)
- Proposta aprovada, validada estritamente e registrada no commit 18e5637 antes do primeiro lote; preparação 1.1 concluída.
- O gate dos testes dos pares sensíveis exige falha reproduzível pela funcionalidade ausente. Congele em commit só de testes antes de iniciar outro worker para produção. Marque os dois itens e registre aceite somente após o verde do par, com testes sem alterações.
- Preservar acesso global dos admins existentes e prever escopo financeiro explicitamente restrito, validado no servidor. O seletor de categoria B01 é um filtro; coach não recebe acesso financeiro.
- Linha de base verde pelo MCP e pelo validador completo com SIENA_TEST_DATABASE_URL do AGENTS.md apontando para 127.0.0.1:55436. Nos briefings iniciais, use 55436 onde diz 5432. SeaweedFS está saudável em 8333 com bucket inicializado.
- Testes 2.1 conferidos e congelados no commit ce00341. O MCP reproduziu o RED no go vet por `httpapi.ComTransporteDePush` ausente; o RED funcional anterior cobriu rota, destino do aviso e tipo push. Confirme o verde com banco, preserve o commit de testes e só então marque 2.1 e 2.2.
- Correção mecânica da base de testes em b5e9ef8: só removeu import sem uso; validador manteve o RED esperado antes da produção.
- Par 2.1/2.2 aceito em c20c761. Correção exclusiva do cleanup no commit 4c269c0; testes preservados durante a implementação. O validador passou pelo MCP e no shell com PostgreSQL habilitado; 465 testes web passaram. O service worker também passou em quatro verificações direcionadas. Ambos os worktrees filhos e branches removidos pelo Orca imediatamente após o aceite.
- Na publicação, `atleta_ids` ausente indica categoria inteira, vazio ou null é inválido. A migração 20261209120000 usa amount_cents bigint e a transação mantém travas compartilhadas sobre admin e destinatários elegíveis.
- 2.3 RED congelado em 1db5edd, só os dois testes. O MCP confirmou a falha do web pela ausência de PagarComPix, com 465 testes anteriores passando. No shell com PostgreSQL (porta 55436), go vet passou e os cinco TestPixContrato falharam 404/200 pela ausência de rotas. Antes do commit retirei uma linha em branco ao fim do teste Go para passar git diff --check. No Orca, 2.3 foi concluída só para liberar 2.4; os itens do OpenSpec e o aceite dos dois aguardam o verde com banco.
- Correção dos testes BR Code congelada em 60b42df. Validador com PostgreSQL e SIENA_EXIGIR_BANCO_TESTE=1, rodando com a produção rejeitada, reprovou exclusivamente TestPixContratoEspacosNasPontasSaoAparados (400 onde esperado 200). Lint, typecheck e 4 testes direcionados do A12 passaram com essa produção e lock gerado pelo npm no principal. Produção rejeitada e lock preservados no stash 0d3ef4924cd1dbff3161fb3d946ae3ee4da1fd9b.
- 2.3/2.4 aceitas em 4d2aa62. O eng-fluxo e a execução com SIENA_EXIGIR_BANCO_TESTE=1 passaram as cinco checagens, com 469 testes web. Testes inalterados desde o RED de 60b42df. Lock do qrcode.react 4.2.0 recuperado do stash da tentativa anterior. Imediatamente após o commit, D.3 removeu os três filhos aceitos e suas branches. Os dois filhos rejeitados fin-pix-23 e fin-pix-24 foram preservados.
- Sincronização local por rebase sobre origin/main 54a5614 (PR #11 da Change 5). Resolução preserva rotas de ligas e financeiro, validação dos IDs e destinos /convocacoes e /cobrancas em avisos, push e service worker. Validador com PostgreSQL obrigatório passou nas 5 checagens, com 588 testes web. OpenSpec estrito passou. Equivalentes rebased: teste BR Code 3e1bf60, aceite PIX b986989, publicação 89c52a8. Nenhum push ou merge da Change 6.
- Build Go e Next.js também passaram após o sync.
- Revisão independente do sync 54a5614...41e79f9 pelo Antigravity gemini-4-neon high (ctx_e9baf3bf3fa1) sem achados nos quatro arquivos de conflito. Guardas das rotas, UUIDs, carga genérica e destinos de ligas/cobranças aprovados no escopo do sync.
- 2.5 RED congelado em 043d3eb (somente dois testes). Go vet passou e dez testes novos falharam pela rota ausente, incluindo dois no SeaweedFS real, com PostgreSQL obrigatório. MCP passou cinco checagens sem os testes de banco e 588 testes web. No Orca, tarefa original 2.5 concluída só para liberar implementação.
- O vínculo de 2.6 exige nova migração Goose mínima: a tabela charges não registra comprovantes, e cadastro_receipts pertence a outro fluxo. Briefing inclui a migração e mantém congelados os dois testes.
- Em fin-pix-26, Codex supriu go get minio-go/v7 v7.4.1 e go mod tidy por limite do shell do Pi. Pi corrigiu a moldura aws-chunked no PUT de tamanho conhecido. Suítes direcionadas verdes sem skips após correção: 8 HTTP e 2 SeaweedFS com banco obrigatório. Ainda falta validador integral após o gate.
- 2.5/2.6: gate aceito. A implementação remove em rollback definitivo e preserva o objeto se o commit tem resultado incerto. Dez testes congelados de 043d3eb passaram sem skips, incluindo dois no SeaweedFS real. Validador passou pelo eng-fluxo e no shell com PostgreSQL obrigatório 127.0.0.1:55436; 588 testes web.
- O validador inicial da 2.6 corretiva detectou linhas de checksum inconsistentes. O orquestrador recuperou go.sum do filho original fin-pix-26 e executou gofmt em dois arquivos. Nenhuma regra ou teste foi alterado nessa correção mecânica.

## Preferências e correções do Lucas
- Usar eng-fluxo para os gates e Pi por padrão. Dinheiro e comprovantes seguem testes congelados antes de implementação, em sessões distintas.
- Continuar autonomamente, sem merge. O change aprovado é o sexto de sete.
- Passo D.3 reforçado pelo Lucas: imediatamente após o commit que incorpora o trabalho aceito, remova o worktree filho e sua branch com `orca worktree rm --worktree path:<worktree do worker> --force --delete-branch`. Confira antes o caminho absoluto do filho pelo recibo do Orca e pelo worktree. Preserve worktrees rejeitados ou pendentes. No par sensível, faça a limpeza de ambos após o aceite do par.
- Rótulo `[worker]` já aplicado apenas em `tasks.md` e `openspec/config.yaml` no commit 383823b, entre lotes. Preserve esse rótulo. Changes arquivados ficaram como estavam. PRs eng-home #7 e siena-voleibol-app #12.

## Tentativas rejeitadas (tarefa: motivo)
- 2.1 tentativa 1 (ctx_9725d9f3e10a): diff só com testes, mas o teste de Web Push relê inscrição/preferência e não falha se o produtor nunca despachar; falta provar que cobrança e aviso já estão visíveis em outra conexão no instante do push e que rollback não despacha.
- 2.2 tentativa 1: MCP ok sem banco; com PostgreSQL, `t.Context()` cancelado em t.Cleanup de dois testes de rollback. Gate identificou ainda `atleta_ids: null`, intervalo SQL menor que int64 e necessidade de fixar elegibilidade na transação. Produção guardada no stash `rejeitada financeiro-pix 2.2 tentativa 1`.
- 2.3 tentativa 1 (ctx_b94965cb9342, fin-pix-23): userEvent.setup sobrescreve o mock do clipboard; variar SVG não prova integridade do código QR. Gate de diff rejeitado, worktree preservado. Orca recusou retry-of do dispatch concluído com succeeded mesmo após marcar a tarefa failed; lançada correção em filho separado.
- 2.4 tentativa 1 (ctx_7481f1bccfe1, fin-pix-24): antes de aceitar, gate encontrou uma premissa errada do teste congelado e da produção; código Pix copia e cola inclui espaços legítimos no nome do recebedor (manual BCB, campo 59, exemplo Fulano de Tal). Preserve o filho e sua branch; correção de testes em Pi separado, RED comprovado antes de novo Pi de produção.
- 2.5 tentativa 1 (ctx_c3871face665, fin-pix-25): fixtures impunham S3_ENDPOINT sem esquema e S3_SECURE, mas D5/.env.example usam URL completa e S3_BUCKET. Preserve o filho e sua branch. Correção no filho fin-pix-25-s3 já criado sobre a base sincronizada.
- 2.6 tentativa 1 (ctx_5dfdea83104c, fin-pix-26): envioVinculado faz SELECT sem barreira após commit ambíguo. Um commit em curso ainda invisível pode completar após o SELECT negativo, deixando o vínculo sem o objeto removido. Preserve o filho e branch; nenhuma produção integrada.

## Pendências e dúvidas abertas
- No gate com serviços, execute o validador com os testes de PostgreSQL habilitados. O MCP valida sem herdar env de outro processo; complemente com o mesmo comando no shell com SIENA_TEST_DATABASE_URL ajustada quando necessário.
- Após o commit do par, D.3 imediato em fin-pix-25-s3 e fin-pix-26-commit. Preserve os rejeitados. Próximo despacho 2.7 RED com o comportamento de D5 e porta 55436 corrigida no briefing.

## Workers em andamento (dispatch: tarefa)
