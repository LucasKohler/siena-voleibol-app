# Notas de orquestração: agenda
Sessão 3 | Codex | 2026-12-14 | ADE: Orca | branch: LucasKohler/change-7
Próxima tarefa: Nenhuma. Implementação, verificação e revisão concluídas.

## Decisões (com o porquê)
- Run do Orca run_5925b6c045d9. Tarefas 1.1–4.3 já registradas; consultar task-list --environment local --run run_5925b6c045d9 --ready --brief. Reutilizar os briefings agenda-<tarefa>.md em C:/Users/lucas/AppData/Local/Temp/eng-fluxo-briefings/.
- Proposta aprovada com "aplicar agenda" e registrada em 5df978f.
- O PostgreSQL da porta 5432 rejeitou as credenciais de teste. Usar o PostgreSQL 17 descartável siena-agenda-test-db em 127.0.0.1:57529 com usuário, senha de teste e banco documentados em AGENTS.md. Informar aos workers via handoff. Não ler .env.
- Testes sensíveis verificados pelo vermelho esperado com PostgreSQL e pelo gate sem a URL. Congelar ao delegar implementação a sessão distinta. MCP rodar_validador usa o ambiente dele; rode também o comando no PowerShell com SIENA_TEST_DATABASE_URL quando precisar de cobertura real do banco.
- 1.1 aceita em cce5a35. Correção pontual da parametrização em 58dfacd, preservando a asserção 23502.
- 1.2 aceita em 9a71c55. Gate aprovado (5 checagens e 678 testes web) e go test ./... -count=1 aprovado com PostgreSQL.
- 2.1 aceita neste lote. Após gofmt, gate completo passou com 5 checagens e 678 testes web; testes novos com PostgreSQL falharam só por rotas 404 e destination null de agenda_event conforme esperado.
- Na 3.1, validar pelo roteador real e compilar sem símbolos futuros. O briefing traz hoje e mes escalares numéricos. Cobrir 29/02 deterministicamente quando houver relógio de referência em 3.2 e no teste de destaque A10 em 4.1.
- Orca não aceita --retry-of após dispatch bem-sucedido rejeitado na revisão. Reabrir como ready e despachar no mesmo worktree.
- 3.1 aceita em 2249b66. Validador sem URL passou nas 5 checagens (678 testes web). Com PostgreSQL na porta 57529 o teste direto do contrato legado passou e os testes das novas rotas falharam exclusivamente por 404, como esperado antes de 3.2. Congelar ambos os arquivos de teste aceitos.
- 2.2 aceita em 83965cf. Validador completo sem URL passou nas 5 checagens (678 testes web). Com PostgreSQL, go test ./... -skip '^TestAgendaAtleta31' -count=1 passou. Exclusão temporária só das rotas de 3.2 ainda por implementar.
- Em ef85876 o Codex corrigiu pontualmente 2.1: o teste do POST passou a conferir o objeto bruto dentro do envelope de publicação. Mesmas asserções e contrato; Pi de 2.2 não alterou testes.
- 4.3 aceita em b10c2ae. Validador passou nas 5 checagens (66 arquivos e 692 testes web). Os únicos ajustes em testes preexistentes são ligados à ativação da navegação do admin.
- Ao despachar 4.1, autorizar explicitamente web/test/cobrancas-atleta-navegacao.test.tsx somente para atualizar a expectativa de disponibilidade de /agenda no caso de atleta e comentário correspondente. Preservar as expectativas administrativas aceitas em 4.3.
- 3.2 aceita em f6a9c2e. Validador completo com PostgreSQL obrigatório passou nas 5 checagens, com 692 testes web. Execução paralela sem URL teve uma falha intermitente de timing no teste web de deep link de Treinos, que passou na execução completa. Testes congelados intactos; cobertura determinística de 29/02 preservada em aniversarios_test.go.
- 4.1 aceita no commit das telas A09 e A10. Gate no worktree principal passou nas 5 checagens e nos 708 testes web (67 arquivos). Aceito o ajuste adicional de layout-atleta.test.tsx, limitado à ativação de /agenda no shell do atleta.
- Lote 2 fechado com cinco aceites. Revisão cruzada pode usar a branch local conforme eng-home/REVIEW.md.
- 4.2 aceita em bea74d4. Gate no worktree principal passou, com 721 testes web.
- 5.1 passou no validador com PostgreSQL em 57529 (go vet, suíte Go incluindo integração, lint, typecheck e 721 testes web), go build ./cmd/api e npm run build.
- 5.1: Playwright/Chromium em 390 e 1440 px na build de produção, com base descartável agenda_browser e duas categorias sintéticas. Confirmados A09 com três origens, isolamento e detalhe 404 indevido, A10 com só nome/dia/mês, B08 e Home. Publicação sem aviso; edição e cancelamento refletidos na Home e com avisos A21 só para o destinatário elegível, ambos levando à Agenda.
- Capturas A09, A10, B08, Home e A21 em C:/Users/lucas/AppData/Roaming/orca/chat-scratch/7ce7cb645e43e10c2b5df9c68cd36762/agenda-evidencias/.
- Revisão cruzada local rodada 1 sobre main...HEAD no commit 98314d6de003086bf2ec354b5d7bb3ab05c12758.
- Revisão API R1 por agy ctx_cc428d422ceb: nenhum achado nos 11 arquivos de produção. Seis arquivos de teste ficaram fora da leitura detalhada do revisor. O validador com PostgreSQL executou a suíte Go.
- Revisão web R1 por agy ctx_96a7c795609b: quatro achados baixos de A09 nos 20 arquivos de produção revisados; oito arquivos de teste não foram inspecionados. Correções delegadas ao Pi: estado antigo ao reabrir evento, 403 no detalhe, alvo de toque do mês atual e aria-current na data corrente.
- Os quatro ajustes web foram aceitos em b52d23af6943050c6980c9991d07f99699ae63e0. Validador no worktree principal passou nas 5 checagens (724 testes web) e npm run build passou. Produção e testes da API idênticos à validação com PostgreSQL.
- Revisão web R2 por agy ctx_9eb294eeea9c, intervalo 98314d6..b52d23a: quatro ajustes da R1 confirmados. Um achado baixo: em acesso direto, GET mensal atrasado sobrescrevia um 403 do detalhe e reabria a folha em carregamento.
- Correção pontual do Codex em ad8c6b3 invalida a resposta mensal pendente e fecha a seleção no 403 do detalhe. Dois casos de regressão (lista 200 e 500 tardias) falharam antes e passaram após o ajuste. Gate final com 726 testes web, builds Go e Next aprovados. A revisão cruzada encerrou na segunda rodada; a correção final foi verificada pelas regressões e pelo validador.
- Agenda: 10 entregas aceitas do Pi, quatro tentativas rejeitadas e reprocessadas e duas correções pontuais assumidas pelo Codex; 83,3% das entregas aceitas/assumidas vieram do Pi. API R1: 0 achados. Web R1/R2: cinco achados corrigidos.
- Após ad8c6b3, go test ./... com PostgreSQL na porta 57529 passou novamente, incluindo a suíte HTTP de integração.

## Preferências e correções do Lucas
- Worker Pi e revisor agy com os argumentos de modelos_padrao.

## Tentativas rejeitadas (tarefa: motivo)
- 1.1, tentativa 1, ctx_322825d417ef. O catálogo considerava toda migração posterior como sendo da Agenda.
- 1.1, tentativa 2, ctx_d734dbfca9fe. O Goose ainda executava e revertia migrações posteriores.
- 3.1, tentativa 1, ctx_5fcfeecbec3a. Hoje foi definido como objeto e a fixture da segunda categoria falhava em março. Corrigido na tentativa 2.
- 4.3, tentativa 1, ctx_46837f4e62ef. Dois testes de navegação (protecao-admin e cobrancas-atleta-navegacao) fora dos ALVOS originais. Novo briefing autoriza somente as expectativas administrativas necessárias para ativar /admin/agenda, preservando a parte de atleta.

## Pendências e dúvidas abertas

## Workers em andamento (dispatch: tarefa)
