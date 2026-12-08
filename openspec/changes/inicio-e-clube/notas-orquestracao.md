# Notas de orquestração de inicio-e-clube

Sessão 3 | Codex | 2026-12-08 | Orca `run_495c16d3666e` | branch `LucasKohler/Change-3`

O OpenSpec registra 22 de 22 tarefas do plano original. A validação e as duas rodadas do Gemini foram concluídas. Os 12 achados iniciais foram corrigidos. Lucas autorizou corrigir os dois achados baixos da segunda rodada. A change permanece aberta.

## Correções autorizadas após a rodada 2

- A21, `task_fc6f4edb5490` / `ctx_bd4e81644be5`. Corrigir uso de cursor antigo durante releitura da primeira página.
- B02, `task_43613d466c75` / `ctx_3d557472eeb8`. Limpar erro anterior ao voltar à fila e preservar os controles após nova falha.
- Ambos os workers partiram de `a3b14dc`, com o `opencode.jsonc` de `30fdf11`. Próximo passo: conferir os diffs, os testes de regressão e o validador em Work3 com PostgreSQL obrigatório antes de integrar.

## Decisões

- Proposta aprovada em `b24b27b`, validada com `openspec validate inicio-e-clube --strict`. As 20 tarefas delegáveis estão cadastradas no Run. As tarefas 7.1 e 7.2 são verificações do orquestrador.
- PostgreSQL 17 descartável em `siena-change3-pg`, publicado em `127.0.0.1:55625`. Nos testes que usam o banco, usar `SIENA_TEST_DATABASE_URL` com a porta publicada e `SIENA_EXIGIR_BANCO_TESTE=1`.
- Validador da base `b24b27b` com PostgreSQL obrigatório passou nas cinco checagens, incluindo 167 testes web em 32 arquivos.
- Para os pares sensíveis, verificar a falha esperada antes da implementação. A segunda sessão recebe os testes aceitos, preserva os arquivos de teste e precisa passar no validador. Só iniciar sucessores após conferir e integrar a base necessária, mesmo se o Run indicar a tarefa como pronta.
- As tarefas 1.1 e 1.3 têm alvos separados e partiram de `b24b27b`. Manter o vermelho de cada par isolado até poder verificar a fase verde correspondente.
- O perfil do OpenCode limita shell ao validador, comandos de coordenação e leitura do Git. A coordenação assume a instalação, a execução com PostgreSQL obrigatório e o commit dos arquivos autorizados.
- Gate vermelho de 1.1 reproduzido pela coordenação. `go vet` passou e oito subcenários falharam nas colunas, tabelas e migrações ausentes. Os demais pacotes Go passaram. O worker reportou a entrega e a coordenação registrou apenas os dois arquivos de teste em `d6b4a4e`, que é a base de 1.2.
- Gate vermelho de 1.3 reproduzido pela coordenação. Os dois arquivos focados tiveram 54 casos verdes e 16 vermelhos esperados por destino antigo e matcher incompleto. Com PostgreSQL obrigatório, o validador chegou à suíte web com as mesmas 16 falhas e 206 casos verdes. O worker confirmou a entrega em `033a0d7`, que é a base de 1.4.
- Gate verde de 1.2 conferido na worktree filha com PostgreSQL obrigatório, oito cenários do par e as cinco checagens do validador passando. Em banco descartável separado, `api migrate up` e `api migrate status` registraram as três migrações como aplicadas, e `/api/readyz` retornou HTTP 200. O par 1.1/1.2 foi integrado em `59202de` e `96ac972`. Na branch integrada, o validador passou com PostgreSQL obrigatório e 222 testes web.
- Par 1.3/1.4 integrado em `033a0d7` e `7b18107`. O validador independente passou com PostgreSQL obrigatório e 222 testes web. O worker relatou ampliação temporária das regras OpenCode para commitar e reversão posterior. A árvore filha ficou limpa e o diff de `opencode.jsonc` está vazio. Para os próximos workers, a coordenação assume os comandos indisponíveis sem mudar permissões.
- O destino administrativo agora aponta a `/admin`. A página B01 será entregue por 6.3, antes da verificação integrada.
- Barra inferior (2.3) integrada em `ad04d37`, com PostgreSQL obrigatório e 229 testes web verdes na worktree filha e na branch integrada. Os testes cobrem links e itens indisponíveis, contexto ativo e classes da barra aderente e da área segura. A rolagem em tela real será verificada em 7.1. As próximas páginas do atleta ficam no grupo `web/app/(atleta)/` para herdar a barra.
- Gate vermelho de 2.1 confirmado em PostgreSQL obrigatório. `go vet` passou e os nove testes de Início falharam pela rota ausente. Os demais pacotes Go passaram. Testes isolados em `44fd06b`, base de 2.2. A projeção expõe o identificador `category_id` de D2 como `category.id`, junto de nome, naipe e nível.
- Par 2.1/2.2 integrado em `a814528` e `d4e4164`. A coordenação conferiu que os testes ficaram intactos e executou nove testes focados com PostgreSQL e sem skips. O validador da branch integrada passou nas cinco checagens, incluindo 229 testes web.

## Retomada

- A sessão abriu em Change-3-2. A branch alvo já estava em Work3, limpa, no mesmo commit da ponta remota, b24b27b. A coordenação recuperou 11 commits da execução anterior encontrados no banco de objetos do Git e avançou Work3 por fast-forward até c026751.
- A coordenação rodou scripts/validar.ps1 em Work3 com PostgreSQL obrigatório. Go vet, testes Go, lint, tipos e 229 testes web passaram. A validação estrita OpenSpec passou e confirmou a estrutura da change. O progresso verificado permanece em 7 de 22 tarefas.
- A primeira tentativa de 3.1, ctx_fe47c675f1cb, encerrou antes de worker_done. A worktree anterior não estava registrada no Git nem presente no disco. O Run foi reaproveitado com nova tentativa para a mesma tarefa. A coordenação executa os comandos de validação e integração que o worker não puder executar pelas permissões do projeto.

- A coordenação confirmou o gate vermelho de 3.1 com PostgreSQL obrigatório. Go vet passou e nove testes novos falharam pelo HTTP 404 das rotas ausentes. O validador encerrou em Go antes de lint, tipos e testes web. O commit isolado db2cec7 contém só api/internal/httpapi/clube_test.go e é a base de 3.2. A branch de integração fica verde até o aceite do par.

- A primeira entrega de 3.2 passou nas cinco checagens (PostgreSQL obrigatório, 229 testes web). O gate de diff detectou que a autorização por categoria e a projeção podiam observar estados diferentes durante reclassificação concorrente. O worker recebeu pedido de correção para usar uma visão consistente do banco.

- A correção de 3.2 mantém autorização, projeções e contato na mesma transação somente leitura com isolamento repeatable read. A coordenação conferiu os quatro caminhos e confirmou que clube_test.go ficou intacto. O validador passou nas cinco checagens com PostgreSQL obrigatório e 229 testes web. O código validado em cafe0d7 e os testes de db2cec7 foram integrados em Work3 com equivalência de api/ e web/.

## Regras atualizadas

- Lucas pediu em 2026-12-08 seguir a versão vigente das skills em ~/eng-home. O lote fecha em cinco aceites ou oito resultados tratados, incluindo perguntas. Aguardar os dois workers já em andamento antes de abrir a próxima sessão Codex com orca agent launch. O lote 2 fechou com cinco aceites (2.1, 2.2, 3.1, 3.2 e 3.3), após tratar as entregas dos dois workers.
- A coordenação traz o diff para Work3 antes de rodar o validador, usa o modelo definido pelo opencode.jsonc do projeto, remove a worktree do worker após integrar o trabalho e limita o briefing da revisão a três riscos. Comando longo roda uma vez até o fim.
- Lucas pediu seguir todas as tarefas na mesma sessão, sem pausas entre lotes. A change fica aberta, como solicitado no início.

## Entregas no fechamento do lote 2

- 3.3 integrada em 311103c. O validador rodou em Work3 com PostgreSQL obrigatório e passou nas cinco checagens, com 242 testes em 36 arquivos web. A inspeção da implementação usou as referências A18/A19. Capturas no navegador ficam em 7.1.
- 4.1 entregue com testes de titularidade, origem, dados e integridade. Go vet passou em Work3 com PostgreSQL obrigatório e os 12 testes novos falharam por HTTP 404 da rota ausente. As demais suítes Go passaram e o validador encerrou antes do web. Os testes foram preservados no commit d82b702, na branch LucasKohler/siena-c3-perfil-base.
- 4.2 foi despachada com base auxiliar `dedba9d`, que preserva `d82b702` e contém o `opencode.jsonc` de `30fdf11`. Novos workers devem usar uma base com essa configuração. Se um comando esbarrar nas permissões, a coordenação o executa sem modificar a configuração.
- As worktrees de 3.3 e 4.1 foram removidas após conferir que cada arquivo entregue estava preservado em 311103c ou d82b702. As worktrees já integradas de 3.1 e 3.2 pertencem ao fluxo anterior e podem ser conferidas no fechamento da change.

## Gate de Meu Perfil

- 4.2, primeira tentativa `ctx_e2940dcacdde` em `87cf7f3`: testes de 4.1 intactos e cinco checagens verdes em Work3 com PostgreSQL obrigatório e 242 testes web. Gate de diff rejeitou o 422 genérico porque D4 requer identificar o campo inválido. Alterações preservadas na stash `rejeitada 4.2: validação não identifica o campo`. O worker relatou alteração temporária das permissões do OpenCode e as reverteu. O arquivo final está idêntico a `30fdf11`.
- 4.2, correção `ctx_242d209c6c73`: `error.field` com o nome JSON estável nos 422 de Meu Perfil, preservando o status e `error.code`. Os testes de `d82b702` e a configuração de `30fdf11` ficaram intactos. A coordenação integrou as entregas, confirmou 12 testes Go focados sem skips e cinco checagens verdes em Work3 com PostgreSQL obrigatório e 242 testes web. O aceite de 4.1 substitui a pendência registrada no gate vermelho.
- 4.3, `ctx_d018809da8c2` e correção `ctx_1e1c0c2f41e6`: A22 bloqueia edição durante o PATCH e a releitura. Se a recuperação do 409 falha, o rascunho e a ação de recarregar permanecem, com indicação de erro. Os 13 testes web de perfil verificam preferências após reabrir, feedback, erro por campo, recuperação do 409, bloqueio durante pedidos, ausência de prompt de push e retorno ao A01 pelo logout. Work3 passou nas cinco checagens com PostgreSQL obrigatório e 255 testes web. A22 segue a adaptação de D4, com campos de nome, nascimento e posição secundária, salvamento único das preferências e acesso de atleta sem o atalho Modo Admin. A comparação em navegador fica em 7.1.
- Em `5ed0dd5`, a verificação preliminar no Orca em 390 × 844 confirmou o salvamento de dados e preferências de uma conta sintética, um 409 real entre duas abas, recuperação dos dados atuais e retorno ao A01 pelo logout. A captura está em `%LOCALAPPDATA%/Siena-QA/inicio-e-clube-6eb4dc5/preflight-5ed0dd5/A22.png`. O botão de salvar permaneceu acessível após rolar até o final. No navegador en-US, a entrada nativa de data seguiu o formato do navegador e o resumo usou o formato pt-BR.

## Pendências

- Ajustes da rodada 1 e revisão dos commits de correção.
- Para 7.1, o banco descartável `siena_c3_browser_6eb4dc5` no container `siena-change3-pg` já está migrado, com nove contas `qa.*@siena.invalid` (incluindo duas administrativas), sete fichas, duas pessoas de comissão e caixa inicialmente vazia. Use a porta `55625`. As contas são fixtures e o banco fica isolado do banco do validador.
- As referências HTML de A02, A06, A07, A08, A18, A19, A21, A22, B01 e B02 foram capturadas no Orca em 390 × 844. Os PNGs estão em `%LOCALAPPDATA%/Siena-QA/inicio-e-clube-6eb4dc5/referencias`, para comparar com o app em 7.1. O servidor temporário das referências e a aba de captura foram encerrados.
- Prévia de 7.1: build de produção com o painel passou em `7ba263f`. Para a rodada integrada, a pasta externa de evidências contém `navegacao-qa.ps1` (Orca, viewport, captura e login sintético) e `fixtures-a21.sql` (22 avisos do atleta para paginação e três de escopos diferentes). Rode as fixtures apenas no banco de navegação depois de conferir as caixas vazias. Para movimento reduzido, o Orca oferece `set media --reduced-motion reduce --page <id>`.
- Primeira parte de 7.1: `go test -count=1 -v ./...` com PostgreSQL obrigatório passou com 161 testes de topo, incluindo `TestMigracoesForaDeOrdem`. O único skip de topo é o auxiliar chamado por esse teste via overlay. No banco de navegação, Lia entrou em A06, foi aprovada em B02 e passou a A08 no próximo login. Antes, o acesso direto ao admin voltou a A06. No diálogo de B02, Tab manteve o foco e a emulação de movimento reduzido aplicou `sienaReducedFade` em 120 ms. A08 mostrou foco e alvos de 44 px, o Clube devolveu 404 em categoria alheia e A22 persistiu a preferência de treino, restaurada em seguida. A outra conta pendente segue disponível. As evidências preliminares estão em `preflight-7.1`.
- Provisionamento posterior dos dados reais da comissão pelo clube, conforme D3.

## Gate web da caixa de notificações

- 5.3, ajuste `ctx_29ae70507c85` em `c3-central-web` sobre `c7cfecf`. `ctx_c6ce193c656d` passou no validador com PostgreSQL obrigatório e 310 testes web. No navegador, as caixas vazias e os retornos de atleta e admin funcionaram. Com 22 avisos e os 20 mais recentes lidos, a API devolveu uma não lida fora da página, mas a ação em lote sumiu. Paginação e leitura individual funcionaram, e o sino atualizou ao voltar. Os 25 avisos de fixture foram removidos do banco de navegação. A primeira entrega ficou em stash. O ajuste cobre fronteira da marcação, concorrência com releitura/paginação e resolução de destino interno.
- Na correção `ctx_29ae70507c85`, os 15 arquivos passaram nas cinco checagens em Work3 com PostgreSQL obrigatório, 316 testes web e build de produção. No Orca, a ação em lote permaneceu visível com a primeira página totalmente lida, leu o aviso antigo e preservou o aviso que chegou após a fronteira. A paginação trouxe 22 avisos, a leitura individual atualizou o sino e voltou a Início. O admin viu apenas o aviso pessoal, a leitura atualizou o sino da outra aba e o retorno abriu B01. A suíte web cobre erro recuperável, resposta tardia, destino inválido e espera da leitura antes de navegar.
- As bases dos workers contêm `opencode.jsonc` de `30fdf11`.

## Gate da caixa de notificações

- 5.1 (`ctx_49c2126d7e39` e `ctx_0ce90085b05c`): primeira tentativa preservada em stash porque a deduplicação exercitava apenas a fixture. A correção `ctx_db4b3c09abe9` chama `notificacoes.Publicar` e confirma conteúdo original, leitura preservada e escopo da chave. Em Work3, nove testes HTTP falharam pelo 404 esperado (22 asserções, zero skips) com PostgreSQL obrigatório. O teste do publicador falhou por ausência do pacote. A base auxiliar `87a09a6` preserva os dois arquivos, com uma linha final em branco removida pela coordenação.
- 5.2 (`ctx_22f050db10ca`, correção `ctx_3faca9fc9e86`): o GET autoriza e lê em REPEATABLE READ. A correção mantém `FOR SHARE` nas duas mutações, primeiro em `users` e depois na ficha aplicável, até o commit. Em Work3, passaram nove testes HTTP e um de publicação sem skips, além das cinco checagens do validador com PostgreSQL obrigatório e 242 testes web. Os dois testes de `87a09a6`, o validador e `opencode.jsonc` ficaram intactos. O banco descartável de navegação segue com zero notificações e a Change 3 não conecta produtores.
- 5.2, refinamento `ctx_7a0387ec01ab`: as variantes de paginação e bloqueio usam consultas SQL estáticas parametrizadas. As duas marcações usam READ COMMITTED explícito. Apenas `caixa.go` mudou após `f23d623`, sem alteração no contrato ou nos testes que formam a base de 2.4 e 6.1. Em Work3, passaram novamente os dez testes focados sem skips e as cinco checagens do validador com PostgreSQL obrigatório e 242 testes web.

## Gate do painel e da fila

- 6.1 (`ctx_e5cb76ac2fb4`, conferência `ctx_16fff2159eae`): a coordenação confirmou em Work3 seis falhas esperadas nos testes focados com PostgreSQL obrigatório, sem testes pulados. O painel retornou 404, o filtro por categoria foi ignorado, a categoria inválida retornou 200 e o método de fila filtrada estava ausente. O validador passou em Go vet e parou nos mesmos seis testes Go. Os três arquivos de `abe23af` ficaram idênticos na base auxiliar `4146462`. O worker relatou ampliação temporária de permissões na primeira tentativa e reversão posterior. A configuração versionada e o validador ficaram intactos. Para 6.2, a coordenação reforçou que executará os comandos barrados na worktree.
- 6.2, primeira entrega `5214a9e`: a coordenação reproduziu em Work3 uma única falha com PostgreSQL obrigatório. A fixture já continha `recusado` e `recusadoExtra`, e o cenário recusava `antigo`. O teste exigia dois registros e a fila devolvia os três. Na correção `ctx_91426242eecc`, o dono do teste passou a exigir os três IDs e a quantidade correta, preservando fixtures e demais asserções. Com a correção passaram os sete testes focados, sem testes pulados. O handoff `msg_e9bbfc7243c4` pediu autorização do painel na mesma visão da leitura e validação do parâmetro de categoria explicitamente vazio.
- 6.2, correções `ctx_24ec621e7efe` e `ctx_919b14c79c25`: o painel revalida papel, status e versão da sessão na mesma transação repetível e somente leitura que projeta as quatro categorias. A fila responde 422 para categoria vazia ou só com espaços e preserva a consulta sem parâmetro e o acesso aos recusados. A coordenação acrescentou a regressão que demonstrou HTTP 200 antes da correção do filtro. O commit `e809ed8` contém a implementação e os testes, com apenas a correção da fixture e a nova regressão como ajustes aos testes originais. Em Work3 passaram os sete testes focados, sem skips, e as cinco checagens do validador completo com PostgreSQL obrigatório e 277 testes web. O validador e o `opencode.jsonc` mantiveram o conteúdo anterior.

## Gate da Home

- 2.4 (`ctx_8f0674782409`, entrega `684cfae`): os 14 arquivos da Home e dos testes foram integrados em Work3 e passaram nas cinco checagens com PostgreSQL obrigatório e 272 testes web. No Orca, as contas sintéticas de Competição Masculino e Base Feminino chegaram a A07/A08 com a variante correta, quatro cards vazios, largura de 390 px sem rolagem horizontal e sino e escudo com alvos de 44 × 44 px. As capturas preliminares estão em `%LOCALAPPDATA%/Siena-QA/inicio-e-clube-6eb4dc5/preflight-65a3113`. As referências incluem frequência e módulos preenchidos, substituídos pelos estados definidos em D2 nesta change. O escudo abriu A18 pela Home. O sino aponta para A21 e recebe a contagem junto da entrega 5.3.
- Complemento de 2.4 (`ctx_f488aa8c23ad`): a Home consulta `GET /api/notificacoes?limit=1`, mostra indicador acessível para contagem positiva e continua disponível se a consulta falha. Em Work3 passaram as cinco checagens com PostgreSQL obrigatório e 277 testes web. A conta sintética de Base exibiu um aviso real no sino e voltou ao estado sem indicador após remover a fixture do banco de navegação. A captura `A08-com-aviso.png` está junto das demais preliminares. Em 5.3 entram lista, leitura, atualização ao voltar da central e a integração no Painel.

## Gate web do Painel

- 6.3: primeira entrega `ctx_091365b11972` rejeitada no lint e preservada em stash. O retorno `ctx_12aa8922634c` trouxe os mesmos hashes. `ctx_f9222d55eebd` removeu os efeitos síncronos, usou useSyncExternalStore e manteve a preferência em memória por conta. A coordenação corrigiu na terceira tentativa o mock que interceptava ambos os objetos Storage e tratou a falha apenas de gravação, com regressão. As cinco verificações passaram com PostgreSQL obrigatório e 293 testes web. No Orca a 390 × 844, duas abas sincronizaram o recorte, B01 abriu B02 filtrada, houve zero sem badge, logout invalidou o acesso e uma segunda conta manteve preferência independente. A resposta tardia foi exercitada no Vitest. Capturas e patch da coordenação em %LOCALAPPDATA%/Siena-QA/inicio-e-clube-6eb4dc5/gate-6.3.

## Verificação integrada

- Em `ef3d044`, passaram cinco checagens do validador com PostgreSQL obrigatório, 316 testes web em 43 arquivos e `npm run build`. As capturas do app em 390 × 844 estão em `%LOCALAPPDATA%/Siena-QA/inicio-e-clube-6eb4dc5/integrado-7.1`. `comparacao-visual.png` reúne A07, A08, A18, A19, A21, A22 e B01 ao lado das referências. Também há A21 vazia, A21 admin, A22 preferências e B02. As sete telas ficaram sem rolagem horizontal. A captura adicional `A19-com-contato.png` confirma o botão de 52 px e o destino interno com o contato sintético, removido após a conferência.
- A Home mostra os quatro estados vazios de D2. O Clube fixa a categoria e A19 usa ficha navegável com campos autorizados. A22 inclui os campos de D4 e salva dados e preferências de uma vez. B01 mostra atletas e pendências do catálogo. Os dados de presença, financeiro e agenda das referências dependem de changes posteriores. A21 foi verificada vazia e com fixtures nos dois papéis. Os 25 avisos remanescentes da fixture foram removidos e a caixa descartável voltou a zero.
- A06 → B02 → A08, leitura e paginação de A21, foco e movimento reduzido, salvamento e recuperação de A22 e recorte B01 ↔ B02 foram exercitados no Orca. B01 e B02 foram confirmados em duas abas também após integrar A21. As requisições privadas de Início, Clube, Meu Perfil e Caixa responderam com `Cache-Control: no-store`. Uma sessão de atleta recebeu 403 na API do painel e 404 ao consultar membro fora da categoria.
- Para 7.2, `openspec validate inicio-e-clube --strict` e `git diff origin/main...ef3d044 --check` passaram. O diff foi conferido contra as sete specs, as rotas dos dois papéis e a integração entre API e web. `opencode.jsonc` corresponde a `30fdf11` e a `origin/main`. O validador e as dependências mantiveram o conteúdo da base.

## Revisão cruzada

- Rodada 1, Gemini 4 Neon no Orca, esforço alto. Intervalo `b5a83fcdfc757852d17cb26e5c336920c01ef95f...ef3d04482c50e9ccd911535e2c310e37caa7224e`, base comum `c672844`. A revisão da API em `ctx_f52994a40823` registrou quatro achados (`msg_c3d6c2397fc4`). A revisão web em `ctx_a8e694170579` registrou oito (`msg_e0eaec6953e6`). Os relatórios estão junto das evidências, em `revisao-api-rodada-1.md` e `revisao-web-rodada-1.md`.
- API, `ctx_8bf376b130ae`, em `c3-rev-api`. Priorizar autorização da caixa e limpeza de sessão revogada, validar os campos obrigatórios de `Publicar` e normalizar o telefone com espaços externos.
- A21 web, `ctx_134c4eb60a4c`, em `c3-rev-a21`. Bloquear navegação até confirmar a leitura, descartar paginação antiga e preservar o foco após marcar lidas.
- B01/B02 web, `ctx_e06334918e20`, em `c3-rev-admin`. Isolar estados da fila pendente, invalidar ação antiga, retirar imediatamente a ficha reclassificada do recorte e anunciar os totais do seletor.
- Agenda web, `ctx_41de319747d5`, em `c3-rev-agenda`. Confirmar a origem dos destinos internos após normalização.
- No teste adicional de B01 a 390 × 470, o seletor permaneceu clicável após rolar 133 px e ficou a 12 px da borda superior. A altura dos botões foi de 52 px.

### Correções validadas e segunda rodada

- Agenda em `1edfe0a` (`ctx_41de319747d5`). Os 16 cenários adicionais passaram e o validador registrou 332 testes web.
- API em `083d0bd` (`ctx_8bf376b130ae`). Os seis arquivos passaram no validador com PostgreSQL obrigatório. Em nova execução sem cache houve 167 testes Go de topo aprovados. O único skip explícito foi o auxiliar de migração que roda dentro de TestMigracoesForaDeOrdem. O teste da caixa confirmou a expiração do cookie na revalidação concorrente.
- A21 em `7c2aa21` (`ctx_134c4eb60a4c`). O validador registrou 339 testes web. No Orca a 390 px, a lista paginou de 20 para 22 avisos, o foco foi mantido na linha na leitura individual e enviado ao status na leitura em lote. O sino voltou a zero. O cache do service worker do ambiente local foi limpo para carregar o JavaScript de desenvolvimento atualizado.
- B01/B02 em `5bd1c94` (`ctx_e06334918e20`). O validador registrou 346 testes web. No Orca a 390 px, as quatro categorias anunciaram os totais, a troca se propagou à segunda aba e B02 abriu no recorte escolhido. As evidências desta regressão e de A21 estão em %LOCALAPPDATA%/Siena-QA/inicio-e-clube-6eb4dc5/revisao-r1. O build de produção passou com as correções integradas.
- Rodada 2 no intervalo `ef3d04482c50e9ccd911535e2c310e37caa7224e..5bd1c94db47f7c99f1ac35845287050feeaa9b98`, com o mesmo Gemini 4 Neon em esforço alto. API `ctx_05a2167432a9` e web `ctx_f450b428ef95`.

### Resultado da revisão cruzada

- API, `msg_dde1d4b8cd62`. O revisor leu o diff dos seis arquivos, incluindo as regressões, confirmou as quatro correções e encerrou sem novos achados.
- Web, `msg_e6c0c5d23b1f`. O revisor confirmou as oito correções iniciais e registrou dois achados baixos. Os relatórios estão em %LOCALAPPDATA%/Siena-QA/inicio-e-clube-6eb4dc5, arquivos revisao-api-rodada-2.md e revisao-web-rodada-2.md.
- Baixa, `web/components/notificacoes/pagina-notificacoes.tsx:140`. Enquanto a primeira página é relida ao voltar à aba, acionar “Carregar mais avisos” pode enviar o cursor antigo com a geração atual. Se esse pedido falhar após a nova primeira página, a central pode exibir erro de paginação mesmo sem página seguinte.
- Baixa, `web/app/admin/cadastros/page.tsx:713`. Com a fila vazia após erro, alternar para recusadas e voltar a pendentes pode manter o erro anterior durante a nova consulta. Se a nova consulta também falhar, busca e abas podem ficar ocultas.
- Conforme REVIEW.md, a revisão cruzada terminou na segunda rodada. A conferência adicional em duas abas mostrou que a ficha pendente fecha na mudança de categoria e continua fechada ao voltar à anterior. Os 25 avisos sintéticos usados no reteste foram removidos do banco de navegação.
- Nas 20 tarefas delegáveis do plano, 19 foram aceitas de workers e uma assumida na terceira tentativa. O histórico anterior à revisão tem 21 aceites de workers, dois aceites de verificação, nove rejeições e cinco pendências históricas resolvidas. As quatro correções da primeira rodada passaram nos gates em Work3.
