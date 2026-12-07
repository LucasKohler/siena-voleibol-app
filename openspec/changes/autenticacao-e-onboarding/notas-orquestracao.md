# Notas de orquestração de autenticacao-e-onboarding

Sessão 1 | Codex | 2026-12-07 | Orca `run_2299950635a5` | branch `LucasKohler/autenticacao-e-onboarding`

Próxima tarefa: 2.1, testes de sessão revogável e proteção de origem.

## Decisões

- Proposta validada com `openspec validate autenticacao-e-onboarding --strict` e registrada em `ed902fb` para que as worktrees filhas tenham os artefatos.
- As 30 tarefas delegáveis estão cadastradas no Run em ordem de dependência. Cada implementação deve receber o commit dos testes aceitos do par.
- PostgreSQL 17 descartável `siena-lumpfish-auth-pg`, publicado apenas em `127.0.0.1:50298`. O orquestrador executa as verificações com `SIENA_EXIGIR_BANCO_TESTE=1`. O harness cria e remove um banco por teste.
- O validador da base passou nas cinco checagens, com PostgreSQL obrigatório e 53 testes no web.
- Na fase de testes, o gate confirma compilação e falha no comportamento esperado. Na fase de implementação, exige a suíte verde e os testes do par preservados.
- 1.1 aceito com PostgreSQL 17. Banco vazio, upgrade, repetição e reversão passaram. A lacuna falhou em `db.Pronto`, que aceitou a base com uma versão anterior pendente, como previsto antes da implementação.
- 1.2 aceito com o validador completo e PostgreSQL obrigatório. A lacuna passou após a implementação. `0001_categories.sql` preservada. Novas migrações criam `users`, `athlete_profiles` e `sessions`.
- Para o par 2, use `GET /api/auth/session` para consultar a sessão e `POST /api/auth/logout` para sair. Teste a rotação com uma rota disponível apenas no harness, usando a mesma operação de promoção de sessão que o login e o cadastro usarão. A ausência de sessão retorna 401 e a origem ausente ou inválida em mutações retorna 403. O checkout inicial ainda não oferece essas rotas. Aproveite o roteador real para comprovar ao menos uma falha observável na API antes de 2.2 e anote no relatório o contrato Go mínimo esperado pelo teste de promoção. Todos os dados devem ser de teste.

## Pendências

- Despachar 2.1 para cobrir os atributos do cookie, rotação, logout, versão obsoleta, cache privado e proteção de origem.
- Verificação integrada 16.1 e revisão Gemini após a implementação.

## Workers em andamento

- 2.1 aguarda despacho na tarefa `task_8f95c9c98c4b`.
