# Notas de orquestração de ligas-e-convocacao

Lote 4 fechado em 2026-12-12. Orquestrador Codex. Run Orca local `run_dfc53d7bdec4`, branch `LucasKohler/change-5`, base do lote `acf4c55`. Progresso de 14 de 15 tarefas.

Lote 5 em andamento. Próxima ação na 6.2: retomar a segunda rodada dos dois revisores após a liberação da cota do Antigravity.

## Decisões e preferências do Lucas

- Lucas aprovou as sete decisões do design e autorizou executar os gates. Usar os mesmos modelos da tabela do AGENTS.md. Revisar pela branch local, conforme ~/eng-home/REVIEW.md.
- Proposta em `2847520`. Base comum `fe149dc9875991e4423a4690c1168866e4410a3d`, trazida pelo merge `3cc81de`. A correção autorizada no teste legado de treinos está em `9546091`.
- PostgreSQL 17 obrigatório. Consulte `docker port siena-change5-gate-pg 5432/tcp` antes de cada gate. Nesta execução publicou 62011. Use `SIENA_EXIGIR_BANCO_TESTE=1` e configure `SIENA_TEST_DATABASE_URL` com os dados de exemplo do AGENTS.md e essa porta. O worktree de integração tem as dependências web.
- O histórico completo dos quatro lotes até a 5.5 está nas notas em `a8d39e4` e no log `.agents/orquestracao.log`.

## Entregas do lote 4

- 5.3 em `76e3817` (Pi `ctx_41e688177abc`). A15 e A17 corrigiram edição após prazo, texto sobre destinatários e releitura canônica antes de novo envio. Gate com 549 testes web. A rota integra seletor de etapa, estados e confirmação explícita.
- 5.4 em `10dfacb` (Pi `ctx_1f95fa39be17`). A16 usa grupos e resultado pessoal oficiais, apaga a lista quando a releitura falha e preserva a resposta no cancelamento. Gate com 566 testes web.
- 5.5 em `a8d39e4` (Pi `ctx_d8751b9cd743`). Home seleciona a próxima elegível, retira o card na fronteira do prazo, liga o card à etapa e habilita Convocações na barra. Ajuste pequeno na integração moveu a atualização para o callback do temporizador, satisfazendo o lint de efeitos React. Gate com 575 testes web. Filhos Pi removidos após o aceite.
- 6.1 aceita com as cinco checagens de `scripts/validar.ps1`, 575 testes web em 55 arquivos, `go test -count=1 ./...` com PostgreSQL obrigatório, build `go build -o <temporário>/siena-api.exe ./cmd/api` e `npm run build` no web. Evidência em `%TEMP%/siena-change5-6-1` e log do validador em `%TEMP%/siena-change5-5-5-aceite-gate.log`.
- Playwright com API sintética em 390×844 e 1440×900 confirmou B04 (CRUD e confirmação de cancelamento), B05 (cotas, publicação e releitura após resposta 503), A15/A17 (envio, alteração e encerramento), A16 (resultado pessoal, retirada da lista após 404 e cancelamento) e Home (próxima etapa, prazo, deep link e barra). Capturas e logs nas subpastas da evidência.
- Testes de integração reais incluem `TestEtapasLeituraPorCategoriaEAutorizacao`, `TestDisponibilidadeDoAtletaFluxoRevisaoETitularidade`, `TestConvocacaoListaPublicadaA16` e `TestServicoLiga41FilaRevalidaTitularCategoriaPreferenciaEEstado`. Vitest também cobre retirada do card vencido sem foco, com ou sem próxima etapa.

## Revisão e validação do lote 5

- Primeira rodada local, somente leitura, de `fe149dc...bcf9e667d3197e5f65b26e78784f77cfefcff916`, com Antigravity Gemini 4 Neon, esforço high. API `ctx_e4993e70ef73`: normalizar o UUID nos avisos e pushes de publicação, edição e cancelamento e proteger a revalidação da conta do admin contra revogação concorrente nas três mutações de etapa.
- Web `ctx_7bc6f01c28ec`: acompanhar query da rota de Convocações em navegação cliente, travar envio duplo em B04, exibir a etapa criada quando o snapshot era de outra categoria e reler ao dispensar os modais de B04 após conflito ou resultado incerto.
- API: Pi `ctx_41495a5b1988` reproduziu as seis falhas de regressão (integradas em `ee370f0`). Pi `ctx_0ac8915c5d56` corrigiu UUID canônico e bloqueio do admin, em `b6cd0b2`. As seis regressões passaram no worktree de integração.
- Web: Pi `ctx_83acca9cd86d` reproduziu oito falhas de regressão, com 56 casos passando nos três arquivos (testes em `0d70c33`). Pi `ctx_f68a2b1bdd38` corrigiu os quatro achados, em `67c13f7`.
- Gate em `67c13f79e4e58c0f51f50117150682c041dff410`: cinco checagens de `scripts/validar.ps1` passaram com PostgreSQL obrigatório, porta publicada 62011 consultada pelo Docker e testes Go sem cache. Web 584 testes, 55 arquivos. Builds Go e Next passaram. Playwright no build Next com API sintética confirmou Home, deep link e navegação pela barra saindo de outra etapa e de link indisponível, em 390×844 e 1440×900. Evidências em `%TEMP%/siena-change5-6-2-gate`.

## Pendências

- Segunda rodada restrita a `bcf9e66..67c13f7`, mesmos revisores e modelos. API `ctx_105f836fb585` e web `ctx_34de6f695b45` receberam os briefings no mesmo Run. Ambos ficaram ociosos após erro de cota individual, com prazo informado de cerca de 21 h 52 min para ser restabelecida e sem `worker_done`. Retomar nesses despachos quando a cota voltar. Manter 6.2 em aberto até receber os dois pareceres. Push e PR aguardam autorização específica.
