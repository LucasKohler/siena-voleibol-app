# Notas de orquestração de autenticacao-e-onboarding

Sessão 1 | Codex | 2026-12-07 | Orca `run_2299950635a5` | branch `LucasKohler/autenticacao-e-onboarding`

Próxima tarefa: 2.2, sessão revogável e proteção de origem na API.

## Decisões

- Proposta validada com `openspec validate autenticacao-e-onboarding --strict` e registrada em `ed902fb` para que as worktrees filhas tenham os artefatos.
- As 30 tarefas delegáveis estão cadastradas no Run em ordem de dependência. Cada implementação deve receber o commit dos testes aceitos do par.
- PostgreSQL 17 descartável `siena-lumpfish-auth-pg`, publicado apenas em `127.0.0.1:50298`. O orquestrador executa as verificações com `SIENA_EXIGIR_BANCO_TESTE=1`. O harness cria e remove um banco por teste.
- O validador da base passou nas cinco checagens, com PostgreSQL obrigatório e 53 testes no web.
- Na fase de testes, o gate confirma compilação e falha no comportamento esperado. Na fase de implementação, exige a suíte verde e os testes do par preservados.
- 1.1 aceito com PostgreSQL 17. Banco vazio, upgrade, repetição e reversão passaram. A lacuna falhou em `db.Pronto`, que aceitou a base com uma versão anterior pendente, como previsto antes da implementação.
- 1.2 aceito com o validador completo e PostgreSQL obrigatório. A lacuna passou após a implementação. `0001_categories.sql` preservada. Novas migrações criam `users`, `athlete_profiles` e `sessions`.
- Para o par 2, use `GET /api/auth/session` para consultar a sessão e `POST /api/auth/logout` para sair. Teste a rotação com uma rota disponível apenas no harness, usando a mesma operação de promoção de sessão que o login e o cadastro usarão. A ausência de sessão retorna 401 e a origem ausente ou inválida em mutações retorna 403. O checkout inicial ainda não oferece essas rotas. Aproveite o roteador real para comprovar ao menos uma falha observável na API antes de 2.2 e anote no relatório o contrato Go mínimo esperado pelo teste de promoção. Todos os dados devem ser de teste.
- Contrato do par 2: `autenticacao.NovasSessoes(pool *pgxpool.Pool, origemWeb string, seguro bool) *Sessoes`, `(*Sessoes).Carregar(http.Handler) http.Handler`, `(*Sessoes).Promover(ctx context.Context, usuarioID string, versao int) error` e `httpapi.NovoRoteadorComSessao(log *slog.Logger, pronto func(context.Context) error, sessoes *autenticacao.Sessoes) http.Handler`. Manter a assinatura de `NovoRoteador` para os chamadores atuais. A rota de promoção do harness existe só no teste. Os testes permanentes usam o contrato estático. Para o gate de 2.1, reproduzir as asserções HTTP contra o roteador original com uma adaptação temporária de teste, pois os símbolos usados pela suíte completa só chegam em 2.2.
- 2.1 aceito: executei as mesmas asserções de status e cache do teste permanente com `go test -overlay` sobre o roteador original. Houve cinco respostas 404 em vez de 401/403 e as quatro checagens de `no-store` falharam como esperado. A suíte permanente passa a compilar quando 2.2 acrescentar os símbolos. Só a homologação de 2.2 confirma os cenários com PostgreSQL.
- 2.2 deve ligar o novo roteador em `api/cmd/api/main.go`. Leia `SIENA_WEB_ORIGIN` no processo da API, com `http://localhost:3000` como padrão para o dev existente. Valide que é uma origem HTTP(S) sem caminho, consulta, fragmento ou credenciais e use o host configurado para escolher `Secure` fora de localhost/loopback. Compare o cabeçalho de mutações ao valor configurado com `Origin` ausente ou divergente em 403. As respostas de sessão usam `Cache-Control: no-store`, inclusive erros. Use os helpers JSON e os middlewares existentes. Preserve os fluxos de migração e saúde.

## Pendências

- Rodar os testes de sessão e o validador completo com PostgreSQL obrigatório no gate de 2.2.
- Verificação integrada 16.1 e revisão Gemini após a implementação.

## Workers em andamento

- 2.2 aguarda despacho na tarefa `task_7983ccc62414`.
