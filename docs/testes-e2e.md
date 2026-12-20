# Testes E2E — matriz de cobertura, verificador de lacunas e provas

A suíte E2E (`web/e2e/`, executada por `scripts/testar-e2e.ps1` contra a stack
descartável: Next em produção, API Go, PostgreSQL migrado e SeaweedFS) é
governada pela matriz inicial da tarefa **1.5** do change
`cobertura-e2e-integral`: ela diz, para cada tela A01–A22/B01–B08, cada estado e
cada cenário vigente, qual é o lote dono, como será verificado e qual teste
Playwright já existe — ou que ainda falta.

## Execução local, seleção de casos e relatório (7.2)

O comando único, local e no CI, é o runner descartável:

```powershell
# a partir da raiz do repositório
powershell -NoProfile -File scripts/testar-e2e.ps1
```

Ele sobe PostgreSQL 17 migrado e SeaweedFS privados em projeto Compose
exclusivo, compila e sobe a API Go, gera a massa sintética, faz o build de
produção do Next e roda o Playwright contra essa stack; no fim derruba
tudo, confere contêineres/volumes restantes e imprime o caminho dos logs e
das evidências sanitizadas. Requer `docker` (com Compose), `go`, `node` e
`npm` no PATH. No Windows funciona com PowerShell 5.1 ou 7; no Linux/CI usa
`pwsh`. Sem `node_modules` o runner roda `npm ci` com o lockfile fixado; ele
instala o Chromium headless shell do Playwright, salvo em `--headed`/`--debug`.

### Selecionar casos

Tudo que vem depois das opções do runner é repassado literalmente ao
`playwright test`, então a seleção usa os mesmos filtros do Playwright:

```powershell
# uma spec
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/smoke.spec.ts
# um caso ou grupo pelo título
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/visual.spec.ts --grep A01
# um projeto (chromium e o padrão; os demais são restritos à 2.2)
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/responsividade-navegacao.spec.ts --project=webkit-mobile
# massa sem PIX ou ordem invertida da massa
powershell -NoProfile -File scripts/testar-e2e.ps1 -SemPix e2e/fixtures/verificacao.spec.ts
powershell -NoProfile -File scripts/testar-e2e.ps1 -OrdemInvertida e2e/fixtures/verificacao.spec.ts
```

Os projetos `chromium-desktop` e `webkit-mobile` só descobrem
`responsividade-navegacao.spec.ts` (tarefa 2.2); para rodá-los localmente é
preciso ter o navegador instalado em `web/` (`npx playwright install webkit`;
no Linux, `--with-deps`). O projeto padrão `chromium` usa o dispositivo
Pixel 7 e roda a suíte inteira.

Opções do runner para os contratos congelados e provedores de teste (cada uma
sobe a própria stack descartável):

```powershell
# contrato de tempo congelado (1.3/1.4)
powershell -NoProfile -File scripts/testar-e2e.ps1 -RelogioControlado e2e/zz-contrato-tempo.spec.ts
# integridade congelada (4.3), também com relógio controlado, em stack separada
powershell -NoProfile -File scripts/testar-e2e.ps1 -RelogioControlado e2e/integridade.spec.ts
# contratos controlados de identidade e treinos, em stack própria separada dos congelados
powershell -NoProfile -File scripts/testar-e2e.ps1 -RelogioControlado --grep "relógio controlado" e2e/identidade.spec.ts e2e/treinos.spec.ts
# contrato Web Push com receptor local e VAPID efêmero (6.3)
powershell -NoProfile -File scripts/testar-e2e.ps1 -ProvedorPushLocal e2e/push.spec.ts
# contrato OAuth com provedor local em loopback (3.2)
powershell -NoProfile -File scripts/testar-e2e.ps1 -ProvedorOAuthLocal e2e/identidade-oauth.spec.ts
# ensaio de falha de preparação (gera relatório de falha sem subir a API)
powershell -NoProfile -File scripts/testar-e2e.ps1 -SimularFalhaDePreparacao
# prova local da pós-verificação: injeta resíduo, não publica o pacote e deixa
# apenas <destino>.falha.json fora dele, com saída não zero
powershell -NoProfile -File scripts/testar-e2e.ps1 -SimularFalhaDePreparacao -SimularFalhaEvidencias -DiretorioEvidencias "$env:TEMP\siena-e2e-prova-falha"
```

`-RelatorioMatriz <arquivo>` (usado pelo job padrão do CI) copia o relatório
do verificador de lacunas para dentro do pacote, já sanitizado e validado.

`zz-contrato-tempo.spec.ts` e `integridade.spec.ts` são os dois testes
congelados de relógio: eles colidem nas datas 2030-05-08/09 se reunidos no
mesmo banco, então **cada um roda em sua própria execução/stack** (nunca os
encaixe na mesma chamada do runner). O filtro `--grep "relógio controlado"`
seleciona só os blocos controlados de `identidade.spec.ts` e `treinos.spec.ts`
(três casos de identidade e três de treinos), também em execução/stack própria
separada de cada congelado. O contrato OAuth e o de Push também
falham explicitamente, sem virar skip, se forem forçados sem o provedor/receptor
local correspondente. A rotina de homologação real continua separada em
`docs/homologacao-e2e.md`.

### Relatório, evidências e gate

O runner define `SIENA_E2E_REPORT_FILE` para o reporter `json` do Playwright
(ver `web/playwright.config.ts`). O JSON bruto fica só no diretório temporário
da execução, é usado como insumo e é apagado no `finally`; nunca é copiado
para o pacote. O pacote sanitizado é montado numa pasta intermediária irmã
(`.e2e-preparo-<id>`) e só é movido para o destino público depois da
validação integral (estrutura, tipos, JSON, segredos e padrões sensíveis),
inclusive quando a falha foi de preparação ou de teste. O destino padrão é
`<temp>/siena-e2e-*/evidencias`; para publicar em outro lugar use
`-DiretorioEvidencias <pasta>` (o CI usa `runner.temp`, fora do repositório),
que é substituído a cada execução. Reutilizar o destino limpa apenas a pasta
do pacote e o diagnóstico reservado `<pasta>.falha.json`: nunca apaga nem
reaproveita irmãos alheios, como relatórios antigos. Depois de publicar o
pacote, o runner gera o índice HTML navegável (com dados e verificador) e o
ZIP portátil dentro do diretório temporário desta execução,
`<temp>/siena-e2e-*/relatorio/` e `<temp>/siena-e2e-*/relatorio.zip` (os
caminhos são impressos no fim da corrida), fora do pacote validado e fora da
pasta pai do destino; assim repetir a execução no mesmo destino nunca publica
HTML/ZIP obsoletos e o upload do CI continua restrito à pasta validada. Isso
vale também quando a falha foi de preparação ou de teste, como descrito na
seção 7.4 abaixo:

```powershell
powershell -NoProfile -File scripts/testar-e2e.ps1 -DiretorioEvidencias .agents/tmp/e2e-evidencias e2e/smoke.spec.ts
```

Um pacote validado contém:

- `relatorio-execucao.json`: revisão (commit), data UTC, ambiente (SO,
  PowerShell, Node, se é GitHub Actions e run/job), seleção, etapa,
  preparação (`ok`/erro), totais (casos, aprovados, falhas, pulados,
  instáveis) e a lista de casos com arquivo, título, navegador, resultado,
  duração, erro sanitizado e metadados de anexos (somente nome e tipo, sem
  caminhos). `relatorio-playwright.json` é uma redução sanitizada derivada do
  reporter, no formato consumido por `verificar.mjs --resultados`: apenas
  arquivo, título, navegador, status, duração e instabilidade por caso — sem
  `config`, `stdout`/`stderr`, bytes inline/base64 de anexos, caminhos de
  anexo nem HTML bruto. `matriz-relatorio.json` é incluído quando o job passa
  `-RelatorioMatriz <arquivo>` (job padrão do CI), já sanitizado e validado
  dentro do pacote; se o arquivo recebido não for JSON válido, ele é omitido
  do pacote e o motivo seguro fica em `logs/diagnostico-evidencias.log`.
- `logs/`: somente os logs de diagnóstico da execução (compose, migrações,
  seed, build, API, web, provedor de teste e Playwright), sanitizados. Quando
  um JSON inválido é omitido (por exemplo, o relatório bruto do Playwright),
  `logs/diagnostico-evidencias.log` registra apenas a mensagem fixa segura,
  sem o conteúdo descartado.
- `falhas/<n>-<caso>/`: nas falhas e nos casos instáveis, `caso.json` com o
  erro e as listas de anexos exportados/excluídos, mais imagens e JSON/TXT
  sanitizados permitidos; o prefixo numérico aceita contadores de 100 ou mais
  (`01`, `02`, ..., `100`). Anexos só são lidos de `playwright-output` da
  própria execução, com o caminho normalizado dentro dessa raiz e sem seguir
  links/reparse points para fora; a lista segura aceita apenas imagens raster
  `png`/`jpg`/`jpeg`/`webp` (com assinatura de arquivo conferida) e
  `json`/`txt` sanitizados. Anexo JSON inválido (ou que ficaria inválido após
  a sanitização) é omitido e registrado com diagnóstico seguro em
  `anexosExcluidos`, sem ecoar o conteúdo. Traces
  (`trace.zip`), vídeos (`webm`/`mp4`), HTML bruto, `log`/`md` de anexo e
  qualquer outra extensão são excluídos; casos com credenciais ou links
  (`identidade`, `identidade-oauth`, `push` e `zz-contrato-tempo`) não exportam
  imagem bruta. Padrões de cookie (inclusive o cookie de sessão em JSON), token,
  JWT, link de recuperação, credenciais em URL, URL assinada, `Authorization`
  e os segredos literais da execução são redigidos e conferidos na
  pós-verificação com os mesmos padrões.

A pós-verificação percorre a pasta intermediária sem seguir links, exige os
dois relatórios JSON válidos (e valida todo JSON presente no pacote), reprova
extensão/estrutura fora do pacote e procura segredo literal, cookie (inclusive
em JSON), link de recuperação, JWT, `Authorization`, token Bearer/Basic,
credencial em URL ou URL assinada nos arquivos de texto. Se algo falhar — na
sanitização, na escrita ou na própria pós-verificação — a pasta intermediária
é removida, o destino público fica ausente (sem resíduo nem pacote parcial) e
o gate termina não zero; um diagnóstico mínimo seguro é gravado **fora do
pacote** em `<destino>.falha.json` (irmão da pasta de publicação) com data,
etapa, seleção, preparação e mensagem sanitizada, sem casos, anexos ou logs.
Assim o upload do CI (`if: always()`) nunca publica material reprovado.

O gate é obrigatório e não mascara resultado: o runner sai diferente de zero
em falha de preparação (e ainda assim grava o pacote validado com o relatório
de falha, o erro e os logs disponíveis), em falha de asserção/regressão visual,
em qualquer caso `skipped` (o runner recusa skip), em qualquer caso instável
(`flaky`), em falha ao gerar/sanitizar evidências (pacote não publicado, só o
 diagnóstico externo mínimo; JSON inválido do reporter também falha o gate com
mensagem segura, sem copiar o conteúdo) ou em falha de limpeza. Um caso
instável ou um diff visual aparece em `relatorio-execucao.json` e em `falhas/`
com o diagnóstico; no instável, `caso.json` preserva o erro e os anexos da
primeira tentativa que falhou (o retry aprovado não apaga esse diagnóstico),
sem alterar baseline nem esconder a falha. Para provar localmente que uma falha de
pós-verificação não publica nada, use
`-SimularFalhaDePreparacao -SimularFalhaEvidencias -DiretorioEvidencias <pasta>`:
o runner injeta um `zip` proibido na pasta intermediária, remove tudo e deixa
apenas `<pasta>.falha.json` ao lado, com saída não zero.

### GitHub Actions

O workflow `.github/workflows/e2e.yml` integra o mesmo runner ao GitHub
Actions, sem contas Google/VAPID reais e sem alterar o
`.github/workflows/validar.yml` (validador e build continuam preservados). Ele
roda em matriz, cada job em sua própria stack descartável, com
`fail-fast: false`; os dois contratos congelados de relógio continuam em
jobs/stacks separados, e o contrato controlado de identidade+treinos também
roda em job/stack própria:

| Job | Seleção | Cobre |
| --- | --- | --- |
| `padrao` | `scripts/testar-e2e.ps1` | suíte completa (Chromium móvel, desktop e WebKit móvel), incluindo `matriz.spec.mts`; roda também `verificar.mjs --estrito --json` |
| `oauth` | `-ProvedorOAuthLocal e2e/identidade-oauth.spec.ts` | contrato OAuth local (6 casos) |
| `push` | `-ProvedorPushLocal e2e/push.spec.ts` | contrato Web Push local (receptor loopback + VAPID efêmero) |
| `relogio-tempo` | `-RelogioControlado e2e/zz-contrato-tempo.spec.ts` | contrato de tempo congelado em stack própria |
| `relogio-integridade` | `-RelogioControlado e2e/integridade.spec.ts` | integridade congelada em stack separada da anterior |
| `relogio-identidade-treinos` | `-RelogioControlado --grep "relógio controlado" e2e/identidade.spec.ts e2e/treinos.spec.ts` | contratos controlados de identidade (3 casos) e treinos (3 casos) em stack própria, separada dos congelados |

No job `padrao`, a verificação estrita da matriz grava
`${{ runner.temp }}/matriz-e2e/matriz-relatorio.json` fora da pasta de
publicação e registra o código de saída em `matriz-resultado.json`; mesmo que
ela reprove por lacuna ou erro estrutural, o passo do runner continua e executa
a suíte na sua própria stack, recebendo o relatório da matriz via
`-RelatorioMatriz` para incluí-lo no pacote validado. O passo do runner também
continua se a suíte falhar; ao final o job falha se qualquer um dos dois
diagnósticos falhar, e o resumo do Actions mostra separadamente os totais da
suíte, a preparação/etapa e os totais/código da matriz estrita (inclusive o
diagnóstico externo seguro se o pacote não tiver sido publicado). Os artefatos
são publicados sempre em `if: always()`, mas somente a pasta
`${{ runner.temp }}/evidencias-e2e` **já validada** é enviada como
`e2e-evidencias-<job>-<run_attempt>` (por 14 dias): em falha de teste ou
preparação o pacote validado traz o diagnóstico; em falha de
geração/sanitização a pasta não existe (o upload falha com
`if-no-files-found: error` e nenhum resíduo é publicado, só o diagnóstico
irmão fora do pacote aparece no resumo). O gate hospedado em si só ocorre em
`push`, `pull_request` ou `workflow_dispatch` (não é disparado por commit local
sem push; os comandos desta seção reproduzem o gate localmente).

## Índice HTML e ZIP de evidências (7.4)

O gerador isolado `scripts/e2e/relatorio.mjs` consome um ou mais pacotes
sanitizados da 7.2 (o mesmo formato de `relatorio-execucao.json`, reduzido
`relatorio-playwright.json`, `matriz-relatorio.json` quando presente, `logs/`
e `falhas/`), a matriz atual (`web/e2e/matriz/cobertura`), o relatório do
verificador (`--json`) e `docs/homologacao-e2e.md`. Ele produz, sem subir
stack, uma pasta navegável fora do pacote e um ZIP portátil:

- `index.html`: resumo, execuções/origem/commit/seleção/plataforma, histórico
de resultados conflitantes, **30 telas**, **jornadas/lotes e todos os 251
cenários** (`indice-dados.json` traz os mesmos dados), lacunas, bloqueios,
não executados, homologação pendente, provas visuais e divergências
observadas;
- `indice-dados.json`: dados completos para 7.5/7.6 consumirem;
- `verificacao.json`: checagens de links relativos, âncoras, contagens
(30/30 telas, 251 cenários), JSON válidos e ausência de caminhos absolutos,
links absolutos ou saídas brutas (traces, vídeo, HTML bruto, zip);
- `homologacao-registro.md` e `evidencias/execucoes/<execução>/`: cópias
sanitizadas dos relatórios, logs e falhas/imagens da origem.

Critérios de leitura: resultado `skipped`/bloqueado nunca vira aceite; cenário
com vínculo de `observacao` fica **parcial**; cenário de entrada
`+homologacao` sem vínculo `homologacao: true` fica **homologação pendente**,
mesmo com contrato local aprovado; lacuna `SEM_TESTE` fica explícita; se o
mesmo teste tiver resultados distintos entre execuções/navegadores, ambos os
lados são preservados e prevalece o pior (falha > bloqueado > não executado).
A16 aparece como divergência observada quando há falha visual/funcional nos
pacotes, e falha da jornada 7.1 registra a intermitência de publicação
observada. A comparação entre o `matriz-relatorio.json` histórico de cada
pacote e a matriz atual mostra diferenças de revisão sem esconder o
histórico; não transforma vínculo parcial nem contrato local em aceite.

Agregação manual (por exemplo, os pacotes dos jobs `padrao`, `oauth`, `push`,
`relogio-tempo` e `relogio-integridade`, preservando os dois specs congelados
em stacks distintas):

```powershell
# a partir da raiz do repositório; repita --execucao para cada pacote
node scripts/e2e/relatorio.mjs `
  --execucao <pacote-padrao> --execucao <pacote-oauth> --execucao <pacote-push> `
  --execucao <pacote-relogio-tempo> --execucao <pacote-relogio-integridade> `
  --run-orca <id-da-run> `
  --saida <pasta-relatorio> --zip <arquivo.zip>

# o runner também expõe a entrada de agregação sem subir a stack
# (aceita separar os pacotes por vírgula ou ponto e vírgula)
powershell -NoProfile -File scripts/testar-e2e.ps1 -RelatorioPacotes <p1>,<p2> -RelatorioSaida <pasta> -RelatorioZip <arquivo.zip>
```

Use `--pendencia` para cada bloqueio de aceite observado. Use
`--evidencia-aprovada <manifesto.json>` para incluir uma prova de sucesso.
O manifesto informa `id`, `proveniencia`, `revisao`, `data`, `resultado`,
`arquivo` e `titulo` iguais aos do vínculo na matriz, além de `arquivos`
com caminhos relativos ao manifesto. O campo `decisao` registra o estado da
revisão visual, quando aplicável.

O gerador grava primeiro numa pasta intermediária irmã, roda a
`verificação` antes de publicar e recusa destino que contenha o repositório ou
que seja a raiz do volume; o ZIP é gravado fora da pasta do pacote e inclui
todos os arquivos gerados com caminhos relativos. Use destinos novos ou pastas
vazias para geração e extração. Para conferir fora do
diretório da run, extraia o ZIP em pasta separada e rode:

```powershell
node scripts/e2e/relatorio.mjs --extrair <arquivo.zip> <pasta-extraida>
node scripts/e2e/relatorio.mjs --conferir <pasta-extraida>
# atalhos equivalentes pelo runner, sem subir stack:
powershell -NoProfile -File scripts/testar-e2e.ps1 -RelatorioExtrairZip <arquivo.zip> -RelatorioDestino <pasta-extraida>
powershell -NoProfile -File scripts/testar-e2e.ps1 -RelatorioConferir <pasta-extraida>
```

A execução normal do runner já chama o gerador automaticamente após publicar
as evidências sanitizadas, gravando o índice e o ZIP no diretório temporário
da execução (`<temp>/siena-e2e-*/relatorio/` e
`<temp>/siena-e2e-*/relatorio.zip`), inclusive no caminho de falha de
preparação ou de teste; se a geração/verificação do índice falhar, o runner
termina não zero e não expõe a pasta/ZIP parciais.

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `scripts/e2e/relatorio.mjs` | Gerador isolado do índice HTML/ZIP sanitizado da 7.4: consome pacotes da 7.2, a matriz e o registro de homologação; valida links/âncoras/contagens e exporta `indice-dados.json` para 7.5/7.6. |
| --- | --- |
| `web/e2e/matriz/cobertura/` | A matriz, versionada e legível por máquina: `telas.json` (30 telas com rota, exportação do Stitch e estados significativos) e um `<lote>.json` por tarefa dona (uma entrada por Requirement vigente). Cada lote edita só o seu arquivo, para os lotes andarem em paralelo. |
| `web/e2e/matriz/gerar.mjs` | (Re)gera a matriz a partir de `openspec/specs/*/spec.md` (incluindo Agenda), da spec da change e de `screens/`. Preserva os vínculos de teste já preenchidos. |
| `web/e2e/matriz/verificar.mjs` | Verificador de lacunas (CLI Node, sem dependências além do Playwright já fixado). Compara inventário × matriz × specs × testes realmente descobertos por `playwright test --list` (normal, contrato de tempo, OAuth e push); com `--resultados`, distingue seleção parcial de integral e trata resultado aprovado, falho, pulado e ausente. |
| `web/e2e/matriz.spec.mts` | A mesma análise dentro do runner E2E real, porém em **varredura estática** dos títulos literais, sem executar `--list`: o resultado declara `modoDescoberta` estático e `descobertaReal: false`, sem alegar descoberta real. Erro estrutural reprova a suíte; lacuna planejada vira anotação do caso. É `.mts` (ESM de verdade) porque o verificador usa `import.meta` — num `.ts`, transpilado para CommonJS pelo Playwright, a coleta moria com `SyntaxError`; a correção dispensa mudar a configuração global. |
| `web/e2e/fixtures/` | Massa sintética, contextos por papel e verificação da seed (tarefas 1.2–1.4) — os testes já existentes que a matriz vincula. |
| `web/e2e/visual.spec.ts` | Pilotos visuais da tarefa 2.1 (A01 e A14): captura lado a lado Stitch/app em 390 × 844 e diff contra as baselines revisadas. Ver a seção própria abaixo. |
| `web/e2e/visual-<modulo>.spec.ts` | Pares visuais de um módulo: caso, roteiro e teste no mesmo arquivo, com `executarCasoVisual(caso, browser, info, roteiro)`. Par novo nasce aqui, sem tocar em `casos.ts`, `capturar.ts` nem `visual.spec.ts`. |
| `web/e2e/visual/` | `executar.ts` (gera ou compara um par), `casos.ts` (registro dos pilotos: referência, estado, viewport, máscaras planejadas), `capturar.ts` (captura do HTML com recursos estabilizados e do app), `comparar.ts` (diff de pixels e par lado a lado). |
| `web/e2e/visual/baselines/` | PNGs revisados (`<caso>--stitch.png`, `<caso>--app.png`), máscaras medidas na geração (`<caso>--mascaras.json`) `<caso>--revisao.json` (revisão humana do par: referência, divergências e decisão) e `manifesto.json` (o que é comum a todos: viewport, projeto do Stitch, estabilização). |

## Esquema da matriz

Seção `telas`: `id` (`A01`…`B08`), `nome`, `rota` na aplicação (web/app),
`exportacao` (`screens/<pasta>/<arquivo>.html`, conferida contra o disco) e
`estadosSignificativos` — os estados da tela que os lotes seguintes precisam
exercitar (vazio, erro, permissões, sobreposições como A12/A14, destaque de hoje
em A10 etc.). Telas compartilhadas por rota (A07/A08 em `/inicio`; A15/A16/A17 em
`/convocacoes`) se distinguem pelos estados e cenários, não pela URL.

Seção `cenarios`: uma entrada por `### Requirement` vigente (100 no total:
93 das specs em `openspec/specs`, 7 da spec `verificacao-ponta-a-ponta` desta
change), com:

- `id`, `titulo`, `moduloSpec`, `requisito`, `spec` (caminho da spec dona);
- `cenariosSpec`: os títulos literais dos `#### Scenario` daquele requisito,
  na ordem da spec — 251 cenários no total;
- `telas`: telas exercitadas (vazio = transversal sem tela própria, como
  `api-plataforma`, `banco-de-dados` e `design-system-web`);
- `papel`, `categoria`: atores e recorte esperados do caso;
- `lote`: número da tarefa do change dona do caso (ex.: `4.1`, `6.1`);
- `verificacao`: `playwright`, `integracao-go`, `playwright+integracao-go` ou
  com `+homologacao` quando o aceite exige dispositivo/provedor real (7.3/7.5);
- `testes`: vínculos **esparsos** por cenário —
  `{cenario, arquivo, titulo, selecao?, observacao?, homologacao?}`. `titulo` é o título
  literal registrado no Playwright; `selecao` registra seleção especial (só o
  contrato de tempo, com `SIENA_E2E_CONTRATO_TEMPO=1`); `observacao` limita o
  que o vínculo prova (ex.: massa 1.2 somente-leitura via API, com a tela do
  lote ainda devida) — cenário cujo vínculo tem `observacao` conta como
  **parcial** (`comTesteParcial`), nunca como cobertura plena;
  `homologacao: true` marca a evidência do provedor real (7.3/7.5), sem a qual
  cenário de entrada `+homologacao` permanece pendente mesmo com caso local
  vinculado. **Cenário sem entrada em `testes` é lacuna explícita**,
  atribuída ao `lote` da entrada. Os totais do relatório são **por cenário
  distinto**, não por número de vínculos (um cenário pode ter vários vínculos
  futuros — contrato local agora, homologação depois); o total de vínculos
  vai à parte, em `vinculos`.

## Como (re)gerar

```powershell
cd web
node e2e/matriz/gerar.mjs
```

Cenário novo numa spec entra na lista do seu requisito sem vínculo (lacuna
`SEM_TESTE` até o lote escrever o caso); requisito novo vira entrada nova;
tela nova em `screens/` nasce com rota/estados vazios, que o verificador
reporta como erro até `SCREEN_META` em `gerar.mjs` ser completada. Os vínculos
de `testes` já preenchidos são preservados — a partir daqui,
quem preenche vínculo é o lote, editando o seu `cobertura/<lote>.json` (e o título precisa ser o
literal que o Playwright registra; ver asserções dinâmicas da massa em
`fixtures/verificacao.spec.ts`, cujos títulos vivem em `titulo:`).

## Como verificar (a cada lote)

```powershell
cd web
node e2e/matriz/verificar.mjs             # relatório; exit 1 só com erro estrutural
node e2e/matriz/verificar.mjs --json ../matriz-relatorio.json
node e2e/matriz/verificar.mjs --estrito   # exit 1 também com SEM_TESTE/COBERTURA_PARCIAL/órfão/homologação pendente
node e2e/matriz/verificar.mjs --resultados ../run.json --selecao-parcial   # explicita o escopo se o JSON não trouxer seleção
```

Dentro do runner real, a análise roda como caso da suíte:

```powershell
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/matriz.spec.mts
```

O relatório imprime totais, cenários por tela (30/30, incluindo B08/A09/A10),
a tabela por lote (entradas, cenários, com teste, sem teste), os erros e as
lacunas. Com `--json`, grava o relatório completo para o índice final da
tarefa 7.4 consumir.

### Modos de descoberta de testes

1. **Descoberta real (padrão):** `playwright test --list` nas quatro seleções
   (normal, contrato de tempo, contrato OAuth e contrato push), sem subir
   navegador — só coleta.
   É ela que pega título renomeado de verdade, inclusive os registrados por
   laço na massa. Exige `node_modules` instalado; sem ele, o verificador avisa
   e degrada para o modo estático (nunca finge o outro). Se a coleta falhar
   (erro de sintaxe num spec, timeout etc.), ela **não** vira lista vazia: o
   relatório emite um `COLETA_FALHOU` por seleção falha, com código de saída e
   trecho do diagnóstico, e suprime os `REFERENCIA_*` por vínculo — falha de
   coleta nunca se confunde com título renomeado.
2. **Estática (`--sem-descoberta`, e sempre dentro de `matriz.spec.mts`):**
   o título literal precisa aparecer no texto do arquivo referenciado; a
   análise informa `modoDescoberta` estático e `descobertaReal: false`
   (`matriz.spec.mts` não executa `--list` nem se declara descoberta real).
3. **Prévia (`--descobertos <json>`):** lista `[{arquivo, titulo}]` produzida
   por outra etapa (CI/7.4) no lugar de rodar o `--list` local.
4. **Resultados (`--resultados <json>`):** JSON do reporter `json` de uma
   execução real, `relatorio-execucao.json`/`relatorio-playwright.json`
   sanitizados ou lista simplificada `[{arquivo, titulo, status}]`. O escopo
   vem de `selecao`/`integral`/`parcial` no JSON ou de
   `--selecao-parcial`/`--selecao-integral`; `suíte completa (sem filtro)` é
   integral, qualquer seleção com filtro é parcial, e lista sem metadado é
   indeterminada. Aprovado, falho (`TESTE_FALHOU`), pulado (`TESTE_SKIP`) e
   ausente são distinguidos: ausência só vira `TESTE_NAO_EXECUTADO` quando a
   seleção é integral (um teste não selecionado no recorte parcial não é
   falha). Resultados nunca apagam `SEM_TESTE`, `COBERTURA_PARCIAL` ou
   `HOMOLOGACAO_PENDENTE`.

## Como interpretar as lacunas

Erros estruturais (exit 1 sempre; na suíte, caso reprovado):

| Tipo | Significado |
| --- | --- |
| `TELA_SEM_MATRIZ` / `TELA_SEM_CENARIO` | Tela em `screens/` sem entrada na matriz, ou sem nenhum cenário vinculado |
| `CENARIO_SEM_MATRIZ` | `#### Scenario` vigente sem referência em nenhuma entrada |
| `CENARIO_DUPLICADO_NA_MATRIZ`, `CENARIO_EM_REQUISITO_ERRADO`, `CENARIO_INEXISTENTE`, `REQUISITO_INEXISTENTE` | Referência quebrada: duplicada, no requisito errado ou inexistente na spec |
| `ROTA_VAZIA`, `ESTADOS_VAZIOS`, `EXPORTACAO_DIVERGE`, `TELA_DESCONHECIDA`, `ID_DUPLICADO`, `CAMPO_VAZIO` | Linha da matriz incompleta ou divergente do disco |
| `TESTE_ARQUIVO_INEXISTENTE`, `TESTE_CENARIO_FORA_DA_ENTRADA` | Vínculo aponta para arquivo ou cenário que não existe |
| `REFERENCIA_NAO_DESCOBERTA` | O teste referenciado não está na lista real do Playwright: foi renomeado/removido sem atualizar a matriz |
| `REFERENCIA_NAO_LITERAL` | (modo estático) o título não aparece literal no arquivo |
| `TESTE_SKIP` / `TESTE_SKIP_ESTATICO` | Caso referenciado pulado na execução, ou arquivo com `.skip`/`.fixme`. O estático é por arquivo: basta um skip nele para os vínculos daquele arquivo entrarem em erro até o skip sair. Na execução, o skip é **grudento**: um `skipped` de qualquer navegador/execução nunca é sobrescrito pelo `passed` de outra para o mesmo teste |
| `TESTE_FALHOU` | Resultado da execução com status de falha (`failed`, `timedOut`, `interrupted` etc.) para o vínculo; vale também em seleção parcial |
| `TESTE_NAO_EXECUTADO` | Vínculo ausente do resultado cuja seleção é **integral** (`suíte completa (sem filtro)`); em seleção parcial/indeterminada a ausência não é erro |
| `COLETA_FALHOU` | O `playwright test --list` (normal, contrato de tempo, OAuth ou push) falhou: a lista é inconclusiva, então não há `REFERENCIA_NAO_DESCOBERTA` por vínculo — a linha traz seleção, código e diagnóstico da coleta |

Lacunas planejadas (exit 1 só com `--estrito` — o gate do aceite final):

| Tipo | Significado |
| --- | --- |
| `SEM_TESTE` | Cenário vigente ainda sem caso; a linha diz entrada, cenário, telas e lote dono |
| `COBERTURA_PARCIAL` | Cenário cujos vínculos têm todos `observacao` (nenhum vínculo integral): há prova parcial, mas não cobertura plena; reprova no `--estrito` e não é quitado por resultado aprovado |
| `TESTE_ORFAO` | Teste descoberto sem referência na matriz (fora `e2e/matriz.spec.mts`, o próprio verificador) — evidência executando sem dono |
| `HOMOLOGACAO_PENDENTE` | Cenário de entrada `+homologacao` ainda sem vínculo `homologacao: true` (evidência real de Google/Push, 7.3/7.5). Pendência ortogonal: vale mesmo quando já existe caso local/contrato vinculado, e no `--estrito` reprova junto com `SEM_TESTE`/`COBERTURA_PARCIAL` |

## Estado inicial honesto (1.5)

30/30 telas no inventário e na matriz (B08 com 10 cenários referenciados;
A09 com 16; A10 com 4); 100 entradas; 251 cenários de spec; **28 cenários já
com teste vinculado (28 vínculos — totais por cenário distinto) e 223 lacunas
`SEM_TESTE` atribuídas a lote** — nenhuma cobertura é fingida. Os 26 vínculos
originais são só o que já passou no runner real:
o smoke 1.1 (1 login), a massa somente-leitura 1.2 (16 relações via API) e o
contrato de tempo congelado 1.3/executado em 1.4 (9 fronteiras); os outros 2
são os pilotos visuais da tarefa 2.1 (A01/A14), **parciais** porque cobrem
dois dos estados exigidos pelo aceite visual da entrega. Onde o
vínculo é parcial, a `observacao` do vínculo diz o que falta (tipicamente: a
tela do lote, via UI) — são **17 cenários parciais** (`comTesteParcial`) dos
28. E **15 cenários** de entradas `+homologacao` estão `HOMOLOGACAO_PENDENTE`
(14 no lote 6.3: web-push e opt-in de A06; 1 no 7.3: evidência de integrações
externas), nenhum quitado por contrato local.

Por lote (cenários / com teste / sem teste): 1.5: 1/0/1 · 2.2: 24/0/24 ·
3.1: 40/3/37 · 3.2: 3/0/3 · 3.3: 31/2/29 · 3.4: 7/1/6 · 4.1: 17/5/12 ·
4.2: 8/3/5 · 5.1: 24/6/18 · 6.1: 18/3/15 · 6.2: 15/1/14 · 6.3: 14/0/14 ·
6.4: 38/1/37 · 7.2: 1/0/1 · 7.3: 1/0/1 · 7.4: 2/0/2 · 7.5: 7/3/4 (os 2 a mais são os pilotos visuais parciais da 2.1 na entrada de fidelidade).
As 8 entradas com `+homologacao` (web-push, opt-in de A06 e a evidência de
integrações externas) só fecham com homologação real nas tarefas 7.3/7.5;
contrato local aprovado não as quita.

## Captura visual do Stitch e do app — pilotos da tarefa 2.1 (A01 e A14)

A comparação com o Stitch (design, seção “Comparação com o Stitch”) parte
dos HTMLs versionados de `screens/`, sem nunca editá-los. A captura abre o
HTML de `file://` e estabiliza por interceptação de rede os três recursos
externos que ele pede; o app é capturado contra a stack real do runner, no
mesmo viewport. Referência e baseline do app são arquivos separados: a
referência é a foto do HTML do Stitch; a baseline do app é a foto do app
**depois** da revisão humana do par lado a lado, com as divergências
registradas em `web/e2e/visual/baselines/<caso>--revisao.json`. Gerar a baseline
(o modo GERAR abaixo) nunca a aprova — aprovação é esse registro.

### Registro dos pilotos

| Caso | Tela/estado | Referência (Stitch) | App |
| --- | --- | --- | --- |
| `a01-boas-vindas` | A01, visitante sem sessão | `screens/a01-boas-vindas/BoasVindas.html` | `/` (sem login) |
| `a14-justificar-ausencia` | A14, folha aberta sobre A13 com motivo Estudos e detalhes da referência | `screens/a14-treino-ausencia/TreinoAusencia.html` | `/treino?treino=<treino 404 da massa>` como `mascCompTitular`, “Não vou” → Estudos → detalhes preenchidos |

O projeto Stitch `13847326871401280708` foi consultado no gate, com os quadros
A01 e A14 confirmados. A revisão do piloto usa os HTMLs versionados em
`screens/`, já que o gate não identificou uma exportação online aprovada
mais recente. Cada execução grava o seu
`manifesto-execucao.json` com caminho da referência, SHA-256 do HTML, revisão
Git do repo, viewport, estado, hashes dos PNGs e versão do navegador.

### Estabilização (o que é fixado, e onde)

| Recurso | Fixado como |
| --- | --- |
| Viewport | 390 × 844 CSS px, `deviceScaleFactor: 1` (contexto próprio; não herda o Pixel 7 do projeto Chromium) |
| Tailwind do HTML | pedido a `cdn.tailwindcss.com` respondido com `https://cdn.tailwindcss.com/3.4.17?plugins=forms@0.5.10,container-queries@0.1.1` |
| Plus Jakarta Sans | servida de `@fontsource/plus-jakarta-sans` do lockfile (pesos 500–800 pedidos pelo HTML), via interceptação de `fonts.googleapis.com`/`fonts.gstatic.com` |
| Material Symbols | servida de `material-symbols` do lockfile, mesma interceptação |
| Relógio/locale | navegador em `pt-BR`/`America/Sao_Paulo`, relógio fixo em `2025-01-06T12:00:00-03:00` nas duas capturas; `reducedMotion: reduce`, foto com `animations: 'disabled'` e `caret: 'hide'` |
| Qualquer outro recurso externo | abortado e registrado; o caso reprova se a lista não estiver vazia ou se um recurso estabilizado falhar |

### Gerar as baselines (uma vez; depois revisar)

```powershell
$env:SIENA_E2E_VISUAL_ATUALIZAR = '1'
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/visual.spec.ts
Remove-Item Env:SIENA_E2E_VISUAL_ATUALIZAR
```

Arquivos gravados no repo por essa execução:
`web/e2e/visual/baselines/a01-boas-vindas--stitch.png`,
`a01-boas-vindas--app.png`, `a01-boas-vindas--mascaras.json` (e o mesmo trio
`a14-justificar-ausencia--*`). Arquivos da execução, no diretório temporário
que o runner imprime (`logs e saída do Playwright em <temp>\siena-e2e-*`):
`playwright-output\visual\<caso>\lado-a-lado.png` (Stitch à esquerda, app à
direita), `referencia-stitch.png`, `app.png` e `manifesto-execucao.json`.

Revisão humana, obrigatória antes de valer como referência:

1. Abrir o `lado-a-lado.png` de cada caso e comparar hierarquia, espaçamento,
   cores, tipografia, textos e componentes com `docs/DESIGN.md` e
   `docs/revisao-ux-app.md`.
2. Conferir os hashes do `manifesto-execucao.json` com os PNGs gerados.
3. Em `web/e2e/visual/baselines/<caso>--revisao.json`, preencher:
   `revisao.status` → `revisada`, revisor, data, `sha256Html`, `revisaoGit`,
   `sha256ReferenciaPng`, `sha256AppPng` e a `decisao` sobre as divergências.
   Calcular `sha256Mascaras` a partir do arquivo de máscaras gravado. Os
   hashes do HTML e das máscaras usam quebras de linha LF. O modo comparar
   confere o status e os hashes antes do diff.
4. Versionar PNGs, máscaras e revisão juntos.

Atualizar referência é sempre deliberado: o modo comparar nunca promove a
captura obtida a baseline; uma diferença acima da tolerância falha com os
diffs anexados (`diff-referencia-vs-baseline.png`,
`diff-app-vs-baseline.png`) e o caso em `falhas/` das evidências. Se a
alteração for aprovada na revisão do produto/design, repita o ciclo acima
(gerar em pasta limpa com `SIENA_E2E_VISUAL_ATUALIZAR=1`, revisar o par lado a
lado e atualizar `baselines/<caso>--revisao.json` com os novos hashes e a
decisão) e só então rode o modo comparar; sem essa revisão o caso continua
reprovando. Em alguns módulos o modo explícito de revisão pode emitir o JSON
candidato com `SIENA_E2E_REVISAR=1`, mas ele só vale depois da conferência
humana do par — nunca use para mascarar um diff inesperado.

### Comparar (uso normal e repetição)

```powershell
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/visual.spec.ts
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/visual.spec.ts --grep A01
```

Sem baseline revisada versionada, o caso reprova com a instrução de geração
— nunca passa calado. Para comprovar estabilidade, execute duas vezes e
confira os diffs de ambas as rodadas. Os hashes no `manifesto-execucao.json`
identificam os arquivos capturados; as áreas mascaradas e pequenas diferenças
de renderização podem alterar o hash. O diff conta um pixel se algum canal
variar mais de 8 e admite até 0,1% dos pixels por lado.
Toda execução anexa ao caso o par lado a lado, as duas capturas, o manifesto
e, no modo comparar, `diff-referencia-vs-baseline.png` e
`diff-app-vs-baseline.png` (pixels divergentes em vermelho).

### Prova do diff vermelho (alteração deliberada)

No gate, uma alteração de layout controlada e reversível tem de reprovar o
caso com artefato de diff. Exemplo sobre a A01 (qualquer mudança equivalente
na folha de A14 vale igual):

```powershell
# 1) em web/app/page.tsx (main da A01): px-space-5 -> px-space-8
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/visual.spec.ts --grep A01
# esperado: caso vermelho; diff-app-vs-baseline.png no diretorio da execucao
# 2) reverter a alteracao feita no passo 1 e repetir:
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/visual.spec.ts --grep A01
# esperado: verde de novo
```

### Máscaras e divergências dos pilotos

A14 mascara só o dinâmico residual, medido na geração e gravado em
`a14-justificar-ausencia--mascaras.json`: o fundo de A13 visível acima da
folha (faixa da semana, cartão e prazo, relativos à seed) e o subtítulo da
folha com a data do treino 404. O conteúdo da folha fica fora das máscaras.
Na A01, a referência de 884 px sofre recorte a 844 px, e as ações cabem no app.
Na A14, o app mostra A13 sob o scrim e conta 40/140 caracteres. O manifesto
registra também as diferenças de estilo e conteúdo a rever no aceite de
fidelidade. A 2.2 amplia a validação para desktop, 320 px e WebKit.

## Demonstrações reproduzíveis das lacunas

Automática (cópias em memória das fontes reais; não toca no repositório):

```powershell
cd web
node e2e/matriz/verificar.mjs --auto-teste
```

Ela deve imprimir `PASS` (15 demonstrações) para: **cenário ausente**
(`CENARIO_SEM_MATRIZ`), **título renomeado** (`REFERENCIA_NAO_DESCOBERTA` e
`REFERENCIA_NAO_LITERAL` na varredura estática, que declara
`descobertaReal: false`), **nova tela sem entrada** (`TELA_SEM_MATRIZ`, tela
`A99` injetada no inventário), **skip** (`TESTE_SKIP` via resultados
injetados e `TESTE_SKIP_ESTATICO` via texto com `.skip()`), **skip não
sobrescrito por aprovado** (`passed`→`skipped`→`passed` continua
`TESTE_SKIP`), **resultado aprovado sem erros e preservando lacunas**,
**resultado falho** (`TESTE_FALHOU`), **ausência em seleção parcial sem
`TESTE_NAO_EXECUTADO`**, **ausência em resultado integral**
(`TESTE_NAO_EXECUTADO`), **cobertura apenas parcial**
(`COBERTURA_PARCIAL` e contagem coerente), **vínculo parcial + integral com
vínculo repetido não é só parcial**, e **falha de coleta** (`COLETA_FALHOU`
com o erro específico injetado, sem nenhum `REFERENCIA_NAO_DESCOBERTA`
espúrio), um por linha com o detalhe encontrado.

Manuais equivalentes, sobre cópia da matriz (nunca sobre o arquivo versionado):

```powershell
cd web
Copy-Item -Recurse e2e/matriz/cobertura $env:TEMP\cobertura-copia
# renomear no editor o "titulo" do vínculo do smoke, remover um item de
# "cenariosSpec", etc.; depois:
node e2e/matriz/verificar.mjs --matriz $env:TEMP\cobertura-copia
# skip de execução: gerar o reporter json de uma seleção com caso pulado e
node e2e/matriz/verificar.mjs --resultados $env:TEMP\run.json
```

Nova tela sem entrada (o inventário lê `screens/` da **raiz do repo** —
criar a pasta a partir de `web/` não demonstra nada — e a pasta precisa de
um `.html`, senão nem entra no inventário como exportação):

```powershell
# a partir da RAIZ do repo (não de web/):
New-Item -ItemType Directory screens\a99-teste -Force
Set-Content screens\a99-teste\Teste.html '<html></html>' -Encoding UTF8
cd web
node e2e/matriz/verificar.mjs   # deve apontar TELA_SEM_MATRIZ para A99
# limpeza, de volta à raiz: Remove-Item -Recurse screens\a99-teste
```

## Fronteiras desta tarefa

Fora da 1.5, por desenho: comparações visuais das demais telas com o Stitch
(2.2 e lotes de tela; os pilotos A01/A14 da 2.1 estão na seção acima), os
casos em si, homologação de Google/Push (7.3/7.5), CI (7.2) e o
o pacote HTML/ZIP de evidências da 7.4, que consome o `--json` do verificador
e o formato da 7.2 e está documentado na seção própria acima. A execução
local/CI e as evidências sanitizadas da 7.2 estão na seção própria acima. A spec
também registra o limite da varredura estática: `matriz.spec.mts` não executa
`playwright test --list`, declara `descobertaReal: false` e confere apenas
títulos literais; skip condicional em tempo de execução só aparece via
`--resultados`, e título montado por expressão (não literal) só é conferível
pela descoberta real da CLI.
