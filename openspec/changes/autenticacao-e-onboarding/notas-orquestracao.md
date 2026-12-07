# Notas de orquestração de autenticacao-e-onboarding

Lote 2 | Codex | 2026-12-07 | Orca `run_2299950635a5` | branch `LucasKohler/autenticacao-e-onboarding`

Próxima tarefa: 4.1, testes de credenciais locais e política de senha.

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
- Dependências do par 2 preparadas pelo orquestrador no commit `573d2df`, com `go mod verify` verde. Ajustar dependências diretas e hashes após o código de 2.2.
- 2.2 aceito na segunda tentativa. Testes de 2.1 executaram com PostgreSQL obrigatório e o validador completo passou. A verificação temporária de origem confirmou a normalização de porta padrão e a rejeição de cabeçalho duplicado ou com caminho. `go mod tidy` e `go mod verify` concluídos.
- Para 3.1 e 3.2: testar a proteção Go com `httpapi.ExigirAdmin(sessoes *autenticacao.Sessoes, proximo http.Handler) http.Handler` em mux exclusivo do teste, com `sessoes.Carregar` e o pool PostgreSQL. Reutilizar `sessoes.Estado` e a emissão sintética com `Promover`. Usar `pending_approval` como admin sem status ativo. A API responde 401 sem sessão válida e 403 para sessão válida sem papel `admin` ativo. O Next protege `web/app/admin/layout.tsx` no servidor, consultando o `GET /api/auth/session` com `cache: 'no-store'` e somente o cookie `siena_sessao`, usando `API_URL` de `next.config.ts` como destino interno. Redirecionar ausência de sessão para `/login` e sessão sem permissão para `/`. Para o red da tarefa de testes, conferir o comportamento possível com a base atual separadamente de eventuais símbolos e arquivos que só chegam em 3.2. A rota de teste fica fora do app de produção.
- 3.1 aceito, encerrando o lote 1 com cinco tarefas aceitas. No teste temporário sem o middleware ainda ausente, PostgreSQL confirmou cinco falhas de autorização e o admin ativo passou. O Vitest executou as seis asserções com um layout temporário sem proteção, todas vermelhas como esperado. Os testes permanentes só compilam com o middleware e o layout de 3.2.
- 3.2 deve manter `ExigirAdmin` reutilizável nas operações de B02, aplicar a regra no layout real e preservar 401/403 na futura fachada administrativa. Responder 500 no Go a falha de leitura do banco e falhar de forma fechada no Next diante de resposta inválida ou indisponível. Restringir a renderização administrativa a papel e status atestados pela API. As rotas funcionais de B02 serão ligadas na tarefa 11.2.
- 3.2 aceito com as cinco checagens do validador, PostgreSQL obrigatório e 59 testes web. Verificação temporária com o middleware Go pelo rewrite real do Next confirmou 401 para visitante, 403 para atleta, coach e admin inativo e 200 para admin ativo. Corrigi o layout para recusar a resposta de sessão sem `user_id`; a asserção temporária passou após a correção.
- Para o par 4, use `POST /api/auth/login` com JSON `identifier` e `password`; sucesso 200 com o estado de `GET /api/auth/session` e o cookie emitido por `Sessoes.Promover`. Os dois tipos de falha de credenciais recebem 401 com o mesmo corpo. Defina os testes da política e do hash em `autenticacao`, reutilizáveis para A03 e A20. Para conferir submissão direta da política antes dos endpoints de A03 e A20, use uma rota de fixture exclusivamente no harness que invoque o mesmo validador de senha do módulo. Os endpoints reais de A03/A20 serão testados nos pares 9 e 14. A02 usa fetch de mesma origem e a referência visual local. O teste de montagem do layout ou rota deve ficar separado das verificações contra a base quando faltarem arquivos novos.

## Pendências

- Despachar 4.1 e conferir as asserções de credenciais, política de senha e A02.
- Verificação integrada 16.1 e revisão Gemini após a implementação.

## Tentativas rejeitadas

- 2.2 tentativa 1 (`ctx_634e9903c51f`): testes de sessão passaram com PostgreSQL. O gate de código encontrou validação parcial de `Origin`, exceção de `Secure` para `0.0.0.0` e gravação de identidade antes de `RenewToken` retornar com sucesso. Corrigir no worker antes de integrar.

## Workers em andamento

- 4.1 aguarda despacho na tarefa `task_b35c35737e2a`.
