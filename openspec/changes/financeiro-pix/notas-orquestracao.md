# Notas de orquestração: financeiro-pix
Sessão 1 | Codex | 2026-12-12 | ADE: Orca local, Run run_86d0dfbab131 | branch: LucasKohler/change-6
Próxima tarefa: Conferir resultado e congelar testes 2.1, então iniciar implementação 2.2 em outro worker (task_98082878442b).

## Decisões (com o porquê)
- Proposta aprovada, validada estritamente e registrada no commit 18e5637 antes do primeiro lote; preparação 1.1 concluída.
- O gate dos testes dos pares sensíveis exige falha reproduzível pela funcionalidade ausente. Congele em commit só de testes antes de iniciar outro worker para produção. Marque os dois itens e registre aceite somente após o verde do par, com testes sem alterações.
- Preservar acesso global dos admins existentes e prever escopo financeiro explicitamente restrito, validado no servidor. O seletor de categoria B01 é um filtro; coach não recebe acesso financeiro.
- Linha de base verde pelo MCP e pelo validador completo com SIENA_TEST_DATABASE_URL do AGENTS.md apontando para 127.0.0.1:55436. Nos briefings iniciais, use 55436 onde diz 5432. SeaweedFS está saudável em 8333 com bucket inicializado.

## Preferências e correções do Lucas
- Usar eng-fluxo para os gates e Pi por padrão. Dinheiro e comprovantes seguem testes congelados antes de implementação, em sessões distintas.
- Continuar autonomamente, sem merge. O change aprovado é o sexto de sete.
- Passo D.3 reforçado pelo Lucas: imediatamente após o commit que incorpora o trabalho aceito, remova o worktree filho e sua branch com `orca worktree rm --worktree path:<worktree do worker> --force --delete-branch`. Confira antes o caminho absoluto do filho pelo recibo do Orca e pelo worktree. Preserve worktrees rejeitados ou pendentes. No par sensível, faça a limpeza de ambos após o aceite do par.

## Tentativas rejeitadas (tarefa: motivo)

## Pendências e dúvidas abertas
- No gate com serviços, execute o validador com os testes de PostgreSQL habilitados. O MCP valida sem herdar env de outro processo; complemente com o mesmo comando no shell com SIENA_TEST_DATABASE_URL ajustada quando necessário.

## Workers em andamento (dispatch: tarefa)
- 2.1 — Pi ctx_9725d9f3e10a, task_73a42137a106, worktree filho financeiro-21-testes. Recebeu a correção de porta por mensagem.
