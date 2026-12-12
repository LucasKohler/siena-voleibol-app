# Notas de orquestração de ligas-e-convocacao

Lote 4 retomado em 2026-12-12. Orquestrador Codex. Run Orca local `run_dfc53d7bdec4`. Branch de integração `LucasKohler/change-5`, base do lote `acf4c55`.

Lote 2 fechado com as tarefas 3.1, 3.2, 4.1 e 4.2 aceitas. Progresso ao fim do lote 2: 8 de 15. Lote 3 fechado com B04 e B05 aceitas. Progresso de 10 de 15 tarefas. Lote 4 começa pela 5.3, disponibilidade do atleta (A15 e A17). Base do lote 3: 688a048.

## Base e decisões

- Proposta validada em `2847520`. A base inclui `origin/main` em `fe149dc` pelo merge `3cc81de`. Lucas aprovou as sete decisões do design e autorizou iniciar em sessão separada. O primeiro dispatch somente leitura (`task_245acfd5d809` / `ctx_ad8e27d1ec70`) foi planejamento.
- Lucas autorizou separadamente corrigir a seleção das versões no teste legado de treinos. O Pi preservou as asserções e limitou o cenário às três versões da Change 4. Commit `9546091` após passar o validador.
- PostgreSQL 17 descartável `siena-change5-gate-pg` deve ser consultado com docker port siena-change5-gate-pg 5432/tcp antes de cada gate. Na abertura do lote 4, respondeu na porta 62011. Configure `SIENA_EXIGIR_BANCO_TESTE=1` e `SIENA_TEST_DATABASE_URL` com usuário e senha de exemplo do AGENTS.md, banco postgres e sslmode=disable, sem ler .env. A integração tem dependências web instaladas. Rode `powershell -NoProfile -File scripts/validar.ps1` nela.

## Entregas aceitas

- 1.1 e 1.2: oito cenários de migração deram vermelho sem skips antes da implementação e passaram depois. Testes em `c96aa3e`, SQL em `6b2db03`, aceite e compatibilidade em `9546091`. A primeira versão dos testes foi devolvida porque atribuía migrações posteriores à 1.2. O ajuste fixou a identidade em `20261211220000_ligas_e_convocacao.sql`.
- 2.1: nove testes HTTP deram vermelho por rotas ausentes com banco obrigatório, sem skips. O teste de serviço ainda não compilava sem código de produção. Testes congelados em `bf83d27`. Na 2.2, foi autorizada uma correção mecânica para passar a função a `erroDe`, preservando a asserção de `ErrNaoEncontrado`.
- 2.2: primeira entrega (`task_bd14089d9066` / `ctx_97287c96aea2`) devolvida para validar o limite das vagas, normalizar a precisão dos instantes e reler o relógio após carregar as vagas. Ajustes entregues (`task_5b14616f8ba0` / `ctx_b570f4a1b06c`). Integração conferida com 12 testes focados verdes sem skips e as cinco checagens do validador completo, incluindo 465 testes web.
- 4 de 15 tarefas OpenSpec aceitas ao fim do lote 1. Aceites e devoluções detalhados em `.agents/orquestracao.log`.

## Entregas do lote 2

- 3.1: a primeira entrega (`task_fdcb7f0056a4` / `ctx_c1f57663f88a`) foi devolvida pela regra de posição e pela asserção de rollback. Na entrega corrigida (`task_45aaeb2dd5bd` / `ctx_75f101a21664`), nove testes HTTP falharam por 404 com PostgreSQL obrigatório, sem skips. O teste de serviço ainda dependia da API da 3.2 para compilar. Testes integrados em `6b660aa`.
- 3.2: Pi em nova sessão (`task_97e6b075adfe` / `ctx_39e27aabc38b`). Implementou candidatos, publicação transacional, lista e agenda. A 4.2 registra os avisos dentro da transação da mutação.
- Dois ajustes mecânicos autorizados no teste de serviço: renomear a variável que sombreava o tipo `tentativa` e usar `canceladoEm` na fixture de agenda. As asserções foram preservadas.
- Aceite de 3.1 e 3.2 com 15 testes focados sem skips e as cinco checagens de `scripts/validar.ps1` na integração com PostgreSQL obrigatório, incluindo 465 testes web.

- 4.1: Pi (`task_b5deef4733d6` / `ctx_f375b79ab32a`), ajustado em `task_15b095b88be5` / `ctx_f8c20af42e72` para exigir recusa de push de liga sem item de fila. Testes congelados após verificar o vermelho de 15 testes Go, com um aprovado, sem skips e com PostgreSQL obrigatório, e 21 falhas esperadas e três sucessos do service worker. Typecheck web passou.

- 4.2: Pi em nova sessão no filho c5-avisos-liga, base 9d2757f, task_9104e3bdac6d / ctx_5b34b8ee3718. Primeira entrega devolvida para conferir a lista oficial antes do push de publicação e exigir revisão na chave de atualização. O teste de logística precisava conferir unicidade por chave e a fixture HTTP de destino desconhecido usava um tipo que passou a ter rota.
- Na correção (task_3aabf608c4fa / ctx_d653cfffd500), o Pi comprovou o vermelho antes do ajuste do SQL. O teste de atualização mantém o total de três avisos, um por revisão, e o teste HTTP mantém a asserção de destino nulo com tipo sintético desconhecido.
- Aceite de 4.1 e 4.2 na integração: cinco checagens de scripts/validar.ps1 com PostgreSQL obrigatório na porta 58065. 489 testes web, dos quais 24 exercitam especificamente o service worker de liga. Sem workers em andamento.

## Retomada

- Lote 3 começa pela 5.1 com Pi, protótipo B04 e rotas da 2.2 como referência. A contagem atual inclui as quatro tarefas do lote 1 e as quatro aceitas no lote 2.
- As telas, os builds de produção e a revisão cruzada permanecem pendentes. O Run Orca continua sendo run_dfc53d7bdec4 na branch LucasKohler/change-5.

## Entregas do lote 3

- 5.1 B04, consulta e navegação: Pi task_41a897d1218e / ctx_954c37f99f54. Integração com as cinco checagens do validador, PostgreSQL obrigatório e 489 testes web. A primeira parte está integrada e o item 5.1 aguarda o formulário e a conferência visual.
- A porta publicada pelo Docker mudou para 62011 ao religar o mesmo contêiner. Resolva sempre com docker port siena-change5-gate-pg 5432/tcp antes do validador. A falha de conexão do Pi na porta antiga não se repetiu na integração.
- 5.1 formulário B04: Pi no filho c5-b04-form, task_e60ed8194be6 / ctx_c6e1eaf3f3d8, base 74be3b4. Após o retorno, validar integração com PostgreSQL e conferir a tela com o protótipo.
- Formulário passou no validador completo com PostgreSQL obrigatório e 498 testes web. Devolvido porque resposta antiga de mutação pode fechar a ação nova ao trocar de categoria. Correção no mesmo filho: task_a895ce41bafe / ctx_5b112bce7649.
- Aceite da 5.1 após a correção: validador completo com PostgreSQL obrigatório, 501 testes web. Playwright com API sintética confirmou a renderização de lista, criação, edição e confirmação de cancelamento em 390×844 e 1440×900. Capturas em siena-b04-visual-1453b628 na pasta temporária local. O formulário abre em painel deslizante, com os campos de previsão e vagas, categoria única e sem taxa ou rascunho, conforme o design aprovado.
- 5.2 B05, consulta e seleção: Pi no filho c5-b05-selecao, task_9855fa4d6e63 / ctx_3de5ee3b8fa0, base 4031382. Após o retorno, conferir o diff e o gate com PostgreSQL obrigatório. A publicação fica para a segunda parte da 5.2.
- Primeira entrega da seleção B05 devolvida. Go, lint e typecheck passaram no gate com PostgreSQL obrigatório. Vitest teve 502 testes verdes e 1 falha no teste novo de cotas, por devolver a fixture antiga fora da corrida. A correção (	ask_3844ec66ff53 / ctx_16bc435f68d2) inclui a entrada na barra de admin e o tratamento de candidatos na revalidação. A 5.2 permanece aberta.
- B05 consulta e seleção integradas após a correção. Gate completo com PostgreSQL obrigatório, 505 testes web. O teste do layout agora verifica o link de Convocações na barra. Playwright com API sintética confirmou navegação desde B04, seis grupos e bloqueio por cota em 390×844 e 1440×900, com capturas em siena-b05-visual-aa4e4c53 na pasta temporária. A 5.2 continua aberta até a publicação.
- 5.2 B05 publicação iniciada com Pi no filho c5-b05-publicacao, task_60ae8729add3 / ctx_ef65c616e70e, base 0d2e35f. O gate de integração deve cobrir confirmação, concorrência, estado publicado e conferir o CTA em Playwright.
- Primeira entrega da publicação B05 devolvida após o gate com PostgreSQL obrigatório. Go, lint e typecheck passaram. Vitest teve 507 verdes e 11 falhas com seletor de botão incorreto. Playwright reproduziu que fechar a confirmação após 503 devolve CTA habilitado sem reler o estado. Pi corrige no mesmo filho, task_e6d287499c4d / ctx_80ffd3333074. Roteiro sintético na pasta temporária siena-b05-publicacao-f9951c8c.
- Aceite da 5.2 após correção do Pi. Na integração, ajustamos a sintaxe e as opções dos seletores do teste, derivamos os indicadores de leitura do recorte e revalidamos a lista ao selecionar outra etapa para mostrar publicação concluída em segundo plano. Gate completo com PostgreSQL obrigatório, 523 testes web em 53 arquivos. Playwright com API sintética confirmou confirmação, publicação e recuperação de 503 após gravação em 390×844 e 1440×900, com capturas em siena-b05-publicacao-f9951c8c na pasta temporária. A confirmação usa o painel deslizante compartilhado do Siena.

## Retomada do lote 4

- Continua no Run run_dfc53d7bdec4 e branch LucasKohler/change-5. Base no commit que aceitou a publicação B05 e fechou o lote 3. A próxima tarefa é 5.3 com Pi, protótipos A15/A17 e rotas de disponibilidade da 2.2. Em seguida 5.4 (A16 e estados terminais) e 5.5 (Home e habilitação de Convocações na barra do atleta). Builds de produção e revisão cruzada continuam pendentes. Descobrir a porta do PostgreSQL pelo Docker antes de rodar o gate obrigatório.

- 5.3 A15/A17 entregue por Pi no filho c5-a15-a17, task_a3f9f5b70f1a / ctx_47775564e189, base acf4c55. Ao retorno, conferir escopo e diff, rodar o gate completo com PostgreSQL obrigatório na integração e verificar A15/A17 em 390×844 e 1440×900 antes do aceite. Depois, despachar 5.4.
- Primeira entrega da 5.3 passou nas cinco checagens com PostgreSQL obrigatório na porta 62011 e 545 testes web. Gate de diff devolveu o formulário de edição ativo após prazo, a promessa de aviso a todos e a liberação de novo envio antes da releitura canônica. Cópia de integração preservada no stash 5.3 primeira tentativa. Segunda tentativa com o mesmo Pi no filho c5-a15-a17, task_cd59bf7a2b81 / ctx_41e688177abc. Aceite e evidência visual pendentes.
- 5.3 aceita após a correção do Pi e dois ajustes locais de sincronização em Vitest (timeout da fronteira e releitura de conflito adiada) e remoção de supressão de lint sem uso. Gate completo com PostgreSQL obrigatório e 549 testes web. Playwright com API sintética confirmou A15, A17, envio, alteração e encerramento em 390×844 e 1440×900. Capturas em siena-a15-a17-visual-acf4c55 na pasta temporária. A rota usa seleção de etapa e estados, com confirmação explícita, conforme design aprovado. Progresso de 11 de 15. Próxima 5.4 A16 e estados terminais.
- 5.4 A16 em andamento com Pi no filho c5-a16, task_4ef0de52af98 / ctx_9cc7db2c4026, base 76e3817. Ao retorno, conferir variantes de convocação e cancelamento, isolamento na troca de etapa, validador com PostgreSQL obrigatório e Playwright. Depois, despachar 5.5.
- Primeira entrega da 5.4 passou com PostgreSQL obrigatório e 562 testes web. Revisão devolveu a lista persistente após 404 de revalidação, enquanto a leitura de detalhe pode atrasar ou falhar. Cópia em stash e correção no filho c5-a16 com o mesmo Pi, task_942d37d76a5a / ctx_1f95fa39be17.
- 5.4 aceita com PostgreSQL obrigatório e 566 testes web. Playwright com API sintética verificou convocado, não convocado, retirada da lista após 404 com detalhe pendente e cancelamento com resposta preservada em 390×844 e 1440×900. Capturas em siena-a16-visual-76e3817 na pasta temporária. A tela usa o cartão e a seleção de etapa do fluxo integrado, lista apenas dados oficiais da API. Progresso de 12 de 15. Próxima 5.5 Home e barra do atleta.
- 5.5 Home e barra em andamento com Pi no filho c5-home-liga, task_fbc55508d464 / ctx_eeafa082ce01, base 10dfacb. Ao retorno, gate PostgreSQL obrigatório e verificar card, destino direto e barra. 6.1 builds e cinco telas, 6.2 revisão Gemini.
- Primeira entrega da 5.5 passou com PostgreSQL obrigatório e 573 testes web. Revisão devolveu o card que mantém etapa vencida na Home em primeiro plano até ocorrer foco ou navegação. Cópia em stash e correção no mesmo filho com Pi, task_6fc1e5a651fe / ctx_d8751b9cd743.

- 5.5 aceita após correção do Pi. Na integração, a decisão de atualizar passou para o callback do temporizador para atender ao lint de efeitos React. Gate completo com PostgreSQL obrigatório, 575 testes web em 55 arquivos. Playwright com API sintética confirmou a próxima etapa, prazo, resposta pendente, link direto e barra em 390×844 e 1440×900. Capturas na pasta temporária siena-change5-6-1/home. Progresso de 13 de 15.
