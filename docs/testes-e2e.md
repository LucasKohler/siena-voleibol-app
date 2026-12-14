# Testes E2E — matriz de cobertura, verificador de lacunas e provas

A suíte E2E (`web/e2e/`, executada por `scripts/testar-e2e.ps1` contra a stack
descartável: Next em produção, API Go, PostgreSQL migrado e SeaweedFS) é
governada pela matriz inicial da tarefa **1.5** do change
`cobertura-e2e-integral`: ela diz, para cada tela A01–A22/B01–B08, cada estado e
cada cenário vigente, qual é o lote dono, como será verificado e qual teste
Playwright já existe — ou que ainda falta.

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `web/e2e/matriz/cobertura.json` | A matriz, versionada e legível por máquina: seção `telas` (30 telas com rota, exportação do Stitch e estados significativos) e seção `cenarios` (uma entrada por Requirement vigente). |
| `web/e2e/matriz/gerar.mjs` | (Re)gera a matriz a partir de `openspec/specs/*/spec.md` (incluindo Agenda), da spec da change e de `screens/`. Preserva os vínculos de teste já preenchidos no JSON. |
| `web/e2e/matriz/verificar.mjs` | Verificador de lacunas (CLI Node, sem dependências além do Playwright já fixado). Compara inventário × matriz × specs × testes realmente descobertos. |
| `web/e2e/matriz.spec.mts` | A mesma análise dentro do runner E2E real: erro estrutural reprova a suíte; lacuna planejada vira anotação do caso. É `.mts` (ESM de verdade) porque o verificador usa `import.meta` — num `.ts`, transpilado para CommonJS pelo Playwright, a coleta moria com `SyntaxError`; a correção dispensa mudar a configuração global. |
| `web/e2e/fixtures/` | Massa sintética, contextos por papel e verificação da seed (tarefas 1.2–1.4) — os testes já existentes que a matriz vincula. |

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
de `testes` já preenchidos são preservados do JSON anterior — a partir daqui,
quem preenche vínculo é o lote, editando o JSON (e o título precisa ser o
literal que o Playwright registra; ver asserções dinâmicas da massa em
`fixtures/verificacao.spec.ts`, cujos títulos vivem em `titulo:`).

## Como verificar (a cada lote)

```powershell
cd web
node e2e/matriz/verificar.mjs             # relatório; exit 1 só com erro estrutural
node e2e/matriz/verificar.mjs --json ../matriz-relatorio.json
node e2e/matriz/verificar.mjs --estrito   # exit 1 também com qualquer SEM_TESTE/órfão/homologação pendente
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

1. **Descoberta real (padrão):** `playwright test --list` nas duas seleções
   (normal e `SIENA_E2E_CONTRATO_TEMPO=1`), sem subir navegador — só coleta.
   É ela que pega título renomeado de verdade, inclusive os registrados por
   laço na massa. Exige `node_modules` instalado; sem ele, o verificador avisa
   e degrada para o modo estático (nunca finge o outro). Se a coleta falhar
   (erro de sintaxe num spec, timeout etc.), ela **não** vira lista vazia: o
   relatório emite um `COLETA_FALHOU` por seleção falha, com código de saída e
   trecho do diagnóstico, e suprime os `REFERENCIA_*` por vínculo — falha de
   coleta nunca se confunde com título renomeado.
2. **Estática (`--sem-descoberta`, e sempre dentro de `matriz.spec.mts`):**
   o título literal precisa aparecer no texto do arquivo referenciado.
3. **Prévia (`--descobertos <json>`):** lista `[{arquivo, titulo}]` produzida
   por outra etapa (CI/7.4) no lugar de rodar o `--list` local.
4. **Resultados (`--resultados <json>`):** JSON do reporter `json` de uma
   execução real (ou lista simplificada no mesmo espírito,
   `[{arquivo, titulo, status}]`) — é assim que um `skip` de execução aparece.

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
| `COLETA_FALHOU` | O `playwright test --list` (normal ou contrato de tempo) falhou: a lista é inconclusiva, então não há `REFERENCIA_NAO_DESCOBERTA` por vínculo — a linha traz seleção, código e diagnóstico da coleta |

Lacunas planejadas (exit 1 só com `--estrito` — o gate do aceite final):

| Tipo | Significado |
| --- | --- |
| `SEM_TESTE` | Cenário vigente ainda sem caso; a linha diz entrada, cenário, telas e lote dono |
| `TESTE_ORFAO` | Teste descoberto sem referência na matriz (fora `e2e/matriz.spec.mts`, o próprio verificador) — evidência executando sem dono |
| `HOMOLOGACAO_PENDENTE` | Cenário de entrada `+homologacao` ainda sem vínculo `homologacao: true` (evidência real de Google/Push, 7.3/7.5). Pendência ortogonal: vale mesmo quando já existe caso local/contrato vinculado, e no `--estrito` reprova junto com `SEM_TESTE` |

## Estado inicial honesto (1.5)

30/30 telas no inventário e na matriz (B08 com 10 cenários referenciados;
A09 com 16; A10 com 4); 100 entradas; 251 cenários de spec; **26 cenários já
com teste vinculado (26 vínculos — totais por cenário distinto) e 225 lacunas
`SEM_TESTE` atribuídas a lote** — nenhuma cobertura é fingida. Os 26 vínculos
são só o que já passou no runner real:
o smoke 1.1 (1 login), a massa somente-leitura 1.2 (16 relações via API) e o
contrato de tempo congelado 1.3/executado em 1.4 (9 fronteiras). Onde o
vínculo é parcial, a `observacao` do vínculo diz o que falta (tipicamente: a
tela do lote, via UI) — são **15 cenários parciais** (`comTesteParcial`) dos
26. E **15 cenários** de entradas `+homologacao` estão `HOMOLOGACAO_PENDENTE`
(14 no lote 6.3: web-push e opt-in de A06; 1 no 7.3: evidência de integrações
externas), nenhum quitado por contrato local.

Por lote (cenários / com teste / sem teste): 1.5: 1/0/1 · 2.2: 24/0/24 ·
3.1: 40/3/37 · 3.2: 3/0/3 · 3.3: 31/2/29 · 3.4: 7/1/6 · 4.1: 17/5/12 ·
4.2: 8/3/5 · 5.1: 24/6/18 · 6.1: 18/3/15 · 6.2: 15/1/14 · 6.3: 14/0/14 ·
6.4: 38/1/37 · 7.2: 1/0/1 · 7.3: 1/0/1 · 7.4: 2/0/2 · 7.5: 7/1/6.
As 8 entradas com `+homologacao` (web-push, opt-in de A06 e a evidência de
integrações externas) só fecham com homologação real nas tarefas 7.3/7.5;
contrato local aprovado não as quita.

## Demonstrações reproduzíveis das lacunas

Automática (cópias em memória das fontes reais; não toca no repositório):

```powershell
cd web
node e2e/matriz/verificar.mjs --auto-teste
```

Ela deve imprimir `PASS` para: **cenário ausente** (`CENARIO_SEM_MATRIZ`),
**título renomeado** (`REFERENCIA_NAO_DESCOBERTA`), **nova tela sem entrada**
(`TELA_SEM_MATRIZ`, tela `A99` injetada no inventário), **skip**
(`TESTE_SKIP` via resultados injetados e `TESTE_SKIP_ESTATICO` via texto com
`.skip()`), **skip não sobrescrito por aprovado** de outra execução/navegador
(`passed`→`skipped`→`passed` continua `TESTE_SKIP`) e **falha de coleta**
(`COLETA_FALHOU` com o erro específico injetado, sem nenhum
`REFERENCIA_NAO_DESCOBERTA` espúrio), um por linha com o detalhe encontrado.

Manuais equivalentes, sobre cópia da matriz (nunca sobre o arquivo versionado):

```powershell
cd web
Copy-Item e2e/matriz/cobertura.json $env:TEMP\cobertura-copia.json
# renomear no editor o "titulo" do vínculo do smoke, remover um item de
# "cenariosSpec", etc.; depois:
node e2e/matriz/verificar.mjs --matriz $env:TEMP\cobertura-copia.json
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

Fora da 1.5, por desenho: comparações visuais com o Stitch (2.1/2.2 e lotes de
tela), os casos em si, homologação de Google/Push (7.3/7.5), CI (7.2) e o
índice/ZIP de evidências (7.4) — este documento e o `--json` do verificador são
os insumos deles. A spec também registra o limite da varredura estática:
skip condicional em tempo de execução só aparece via `--resultados`, e título
montado por expressão (não literal) só é conferível pela descoberta real.
