# Massa sintética E2E (tarefa 1.2)

Preparação da suíte de cobertura integral: banco e bucket privados coerentes,
determinísticos por execução, sem tocar em `.env`, serviços de produção ou
rotas novas do produto. O runner (`scripts/testar-e2e.ps1`) é o dono do
ciclo de vida; esta pasta só descreve e materializa os dados.

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `seed.sql` | Massa completa em SQL transacional: contas/papéis/estados, elenco das quatro categorias, comissão, treinos, ligas, agenda, financeiro, notificações e push. Roda uma vez sobre o banco recém-migrado, depois do `api seed admin`. |
| `dados.ts` | Espelho TypeScript da massa (ids, contas, cobranças, contagens esperadas) para os casos e para a verificação cruzarem API × seed. |
| `contas-sementes.json` | Senhas sintéticas das contas locais da massa, por chave. Só existem para gerar os hashes em tempo de execução; nenhum hash fica no repositório. |
| `semeador.go` | Utilitário de preparação executado pelo runner a partir do módulo `api/` (`go run` avulso, reaproveitando Argon2id e o cliente S3 já fixados). `hashes` gera os PHC no perfil do login; `objetos` sobe e confere os comprovantes no bucket privado. |
| `manifesto-objetos.json` | Chave → arquivo de cada objeto semeado, no formato do servidor (`cobrancas/<cobrança>/<envio>.<ext>`). |
| `arquivos/` | PDF real mínimo, PNG/JPEG reais de 1×1 (em `.b64` para o repo ficar em texto) e um arquivo inválido para os casos de rejeição das tarefas 5.x. |
| `papeis.ts` | Fixtures Playwright: um `BrowserContext` por pessoa, com login real pela A02 (`paginaAdmin`, `paginaAdmin2`, `paginaCoach`, `paginaVisitante`, `abrirPaginaDe(chave)`). |
| `verificacao.spec.ts` | Prova somente-leitura da massa: categorias, papéis/estados, painel/fila, elenco, treinos, ligas, agenda/aniversários, PIX/cobranças/bytes/privacidade e notificações. |

## Como a execução monta a massa

1. Runner sobe PostgreSQL/SeaweedFS isolados, migra o banco vazio e semeia o
   admin principal do smoke (`api seed admin`, senha gerada por execução).
2. `semeador hashes` gera os hashes Argon2id das contas de
   `contas-sementes.json`; o runner substitui os marcadores `__HASH_*__`,
   `__ADMIN_PRINCIPAL_EMAIL__` e `__PIX_CONFIGURADO__` do `seed.sql` e o
   aplica com o `psql` do contêiner. Os intermediários ficam no temp da
   execução e são apagados no `finally`.
3. `semeador objetos` grava cada objeto do manifesto no bucket privado e
   confere **antes da suíte**: HEAD com o tamanho exato e GET anônimo que
   não pode responder 200.
4. API e web sobem; a suíte roda com a configuração sintética da execução
   (`SIENA_E2E_*`), nunca com o `.env` do projeto.

Variante sem PIX: `powershell -NoProfile -File scripts/testar-e2e.ps1 -SemPix`
mantém `club_settings` com nulls (instalação nova) e avisa a verificação via
`SIENA_E2E_SEED_COM_PIX=nao`.

## Determinismo, ordem e isolamento

- **Por execução:** projeto Compose, portas, banco, bucket, senhas do admin
  principal e hashes são novos a cada rodada; duas execuções não compartilham
  nada (o `down -v` do runner confere 0 contêineres/volumes restantes).
- **Dentro da execução:** ids fixos e datas relativas à seed (ângulo no início
  do mês corrente em `America/Sao_Paulo`), então treino+etapa+evento dividem o
  mês, aniversariantes caem no mês corrente e vencimentos ficam passados/
  futuros em qualquer dia de execução.
- **Ordem dos casos:** a massa é preparada uma vez por execução e a
  verificação é somente leitura; casos futuros que mutarem estado devem
  pedir massa própria pelos fluxos da UI ou re-semeando via runner, nunca
  depender da ordem em que rodaram antes. A prova roda os mesmos casos na
  ordem direta e, dentro da mesma execução (sem reconstruir a stack por
  caso), na ordem invertida via `SIENA_E2E_ORDEM_INVERTIDA=1` /
  `-OrdemInvertida` (ver Prova). As datas das ligas derivam do instante da
  seed: a etapa aberta mantém prazo futuro dentro do mês corrente em
  qualquer dia de execução, e fechada/publicada/cancelada têm prazos
  passados coerentes com o estado persistido (a 502 segue no mês seguinte).

## Prova

Ordem direta numa execução limpa — smoke real da 1.1 mais todos os casos da
massa na ordem do arquivo, com PIX configurado:

```powershell
powershell -NoProfile -File scripts/testar-e2e.ps1
```

Variante sem PIX (a mesma suíte; o caso financeiro espera `codigo_pix` null):

```powershell
powershell -NoProfile -File scripts/testar-e2e.ps1 -SemPix
```

Ordem invertida dentro da mesma execução (a stack é montada uma única vez;
não há reconstrução por caso): `-OrdemInvertida` define
`SIENA_E2E_ORDEM_INVERTIDA=1` para o processo do Playwright, e
`verificacao.spec.ts` registra os mesmos nove casos invertidos. O log mostra
a ordem duas vezes — no rótulo do passo do runner
(`executando o Playwright (ordem invertida da massa: SIENA_E2E_ORDEM_INVERTIDA=1)`)
e na linha `[massa 1.2] ordem invertida (9 casos): ...` que a spec imprime,
além dos títulos que o reporter emite na ordem de execução. A execução
direta continua valendo: sem a chave (e sem a variável) a ordem é a do
arquivo, selecionar arquivo/caso pelo argumento continua funcionando e o
smoke roda normalmente fora da inversão.

```powershell
powershell -NoProfile -File scripts/testar-e2e.ps1 -SemPix -OrdemInvertida
```

A mesma inversão pela variável, sem a chave do runner (útil ao chamar a
spec direto com o ambiente da execução já montado):

```powershell
$env:SIENA_E2E_ORDEM_INVERTIDA = '1'
powershell -NoProfile -File scripts/testar-e2e.ps1 e2e/fixtures/verificacao.spec.ts
```

O caso financeiro isolado, na variante sem PIX:

```powershell
powershell -NoProfile -File scripts/testar-e2e.ps1 -SemPix e2e/fixtures/verificacao.spec.ts --grep 'financeiro:.*privacidade'
```

Isolamento e bytes: cada invocação do runner é uma execução limpa (projeto
Compose único, portas, banco e bucket novos, com `down -v` conferindo 0
contêineres e 0 volumes restantes no log). Em toda execução o semeador grava
e confere os objetos antes da suíte (HEAD com o tamanho exato e GET anônimo
que não responde 200), e o caso financeiro confere de novo os bytes lidos
pela URL assinada (atleta e admin) contra os arquivos versionados e a
privacidade sem credencial para cada objeto. Como a ordem invertida roda os
mesmos nove casos, sem re-semeadura entre eles, dentro de uma única
execução limpa e reproduz os mesmos resultados da ordem direta, nenhum
caso depende do estado deixado pelo anterior. A prova da tarefa são duas
execuções limpas: a direta com PIX e a invertida com `-SemPix`.

As asserções de relação estão em `verificacao.spec.ts` (um `test` por módulo:
categorias/papéis/estados, painel/fila, clube, treinos — distribuição
conhecida e sessão sem elegíveis —, ligas, agenda,
financeiro/bytes/privacidade, notificações).

## Limites conhecidos da massa 1.2

- Séries de treino/evento são materializadas como linhas ligadas pelo
  `series_id`/pedido de criação; os DTOs públicos de lista não expõem o
  vínculo, então a verificação confere as ocorrências e revisões, não um
  campo de série.
- "Sem elegíveis" em treino é genuíno: a sessão 406 está na categoria
  fixture `e2e_sem_elegiveis`, sem nenhuma ficha de atleta. As quatro
  categorias oficiais seguem populadas e são conferidas à parte; catálogo e
  painel incluem a linha zerada da fixture.
- A massa não tenta login Google nem entrega push real: identidade externa
  aparece como ficha `google_sub` (fluxos em 3.2/6.3) e inscrições push
  aparecem como linhas ativas/desativadas (entrega real em 6.3).

## Contrato de tempo e persistência (1.3, congelado para a 1.4)

`../zz-contrato-tempo.spec.ts` fixa antes/no-limite/depois de recuperação
assistida, treinos e lembretes 24h/5h, ligas, virada de mês da Agenda,
vencimento e guarda de comprovantes, sempre com releitura do estado.
Fronteiras: resposta de treino e de liga e acesso de recuperação são
EXCLUSIVOS no limite; janelas de lembrete e de mês são semiabertas
(início inclusivo, fim exclusivo); encerramento de liga e guarda são
INCLUSIVOS no limite; vencimento só transiciona após o dia civil do clube.

A suíte só registra com a seleção explícita (sem a flag, o runner padrão
segue verde e o arquivo avisa no log). Desde a 1.4, o modo controlado do
runner compila o binário dedicado, sobe o canal e liga a seleção:

```powershell
powershell -NoProfile -File scripts/testar-e2e.ps1 -RelogioControlado e2e/zz-contrato-tempo.spec.ts
```

O canal de controle (loopback, fora da API pública) é o suporte da tarefa
1.4: `PUT/GET /relogio` fixa e relê o relógio do servidor; `POST /ciclo`
roda um ciclo dos jobs e devolve contagens por etapa
(`etapas_encerradas`, `cobrancas_vencidas`, `comprovantes_removidos`,
`lembretes{fases,avisos,entregas,enviados,falhas,indeterminados}`). Sem o
canal, cada caso falha na pré-condição — nunca em skip. Os casos Go
espelhados rodam com tags explícitas a partir de `api/`:
`go test -tags contrato13 ./... -run TestContrato13 -count=1 -v` (baseline
já sustentado pelas APIs atuais) e
`go test -tags contrato13suporte ./... -run TestContrato13Suporte -count=1 -v`
(relógio do serviço de treinos e opção `ComRelogio` do roteador, entregues
pela 1.4). O arquivo `zz-` roda por último na seleção do diretório porque
fixar o relógio global e rodar o ciclo afeta a massa compartilhada.

Composição da 1.4: o binário dedicado (`-tags e2econtrole`, só no modo
controlado) alimenta sessões de autenticação, roteador (treinos, ligas,
agenda e financeiro via `httpapi.ComRelogio`) e executores do ciclo com
uma única fonte de tempo mutável; o ciclo manual usa o instantâneo
fixado para os executores existentes, e a passagem periódica é desligada
nesse modo para não disputar as contagens. O listener de controle é
separado das rotas públicas, só escuta em loopback e morre com o processo
da execução ao fim da run. O relógio começa na parede e só congela no
primeiro `PUT /relogio` explícito — o binário dedicado sem endereço de
controle (sem listener) segue permanentemente na parede, sem congelar
no instante da subida. O binário padrão não tem a tag nem o listener:
com `SIENA_E2E_CONTROLE_ADDR` presente ele se recusa a subir, e o runner
comprova no modo padrão a passagem inicial do ciclo periódico no log da
API; no caminho padrão cada etapa do ciclo (liga, vencimentos, guarda)
consulta o relógio vivo na sua vez, e só a passagem disparada sob
controle usa um único instantâneo para todas as etapas. A decisão de
leitura da guarda (`envioForaDaGuarda`, nas consultas do atleta e do
admin) usa o relógio do serviço financeiro, o mesmo limite inclusivo de
90 dias da passagem da guarda — API e job elegem o envio fora da guarda
no mesmo instante. Preservados o relógio real do upload/banco
(`submitted_at`) e a validade real da URL assinada/confirmação no
armazenamento. O caso E2E da guarda tem cobrança e envio próprios e
restaura o relógio real antes de prepará-los, então a primeira leitura
desse envio não depende do instante herdado do caso anterior.

Idade de sessão e saltos do relógio (observação ao contrato): os casos
movem a data para frente e para trás entre fronteiras. As sessões SCS
expiram pela expiração real de 24h gravada no login dentro da execução
— o relógio falso não envelhece nem rejuvenece cookie algum —, enquanto
limite de tentativas e recuperação assistida seguem o relógio controlado
(de onde a fronteira de 30 minutos sai). Por isso cada caso fixa o
instante no início e relê o estado depois de cada mutação, em vez de
depender da idade da sessão aberta pelas fixtures.
