# Homologação E2E — Google OAuth e Web Push

Este documento é o roteiro reproduzível e o formulário de registro da
homologação externa exigida pela tarefa **7.3** do change
`cobertura-e2e-integral` (seção “Provedores, relatório e aceite” do
`design.md`). Ele cobre as duas fronteiras que o contrato local não consegue
provar sozinho: **entrada real com Google** e **entrega/clique reais de Web
Push em dispositivo real**.

O resultado do contrato local e o resultado da homologação real são coisas
diferentes:

- **Contrato local (CI e runner descartável):** exercita o código do Siena
  contra um provedor OAuth sintético em loopback e um receptor de push
  sintético em loopback, com chaves e credenciais efêmeras da própria
  execução. Roda sem conta Google, sem VAPID de produção, sem dispositivo
  físico e sem qualquer serviço externo. Pode aparecer como aprovado na
  matriz, mas **não** quita a pendência `HOMOLOGACAO_PENDENTE`.
- **Homologação real:** exige conta Google dedicada e dispositivos/PWA reais
  em HTTPS. Só pode ser concluída com o registro preenchido na seção
  [Registro de homologação](#registro-de-homologação), com cenário,
  plataforma real, revisão, data e resultado, revisados no gate. O vínculo
  `homologacao: true` da matriz só é marcado depois dessa execução e revisão
  (tarefas 7.3/7.5); nenhum vínculo de homologação real é declarado nesta
  preparação.

## 1. Rotina automatizada sem contas externas (CI e local)

A rotina de CI/PR deve continuar determinística e sem contas ou segredos
externos. O workflow atual (`.github/workflows/validar.yml`) roda o validador
e o build sem Google/VAPID reais; o gate E2E da 7.2 deve preservar esse
recorte e usar somente o runner descartável abaixo.

Comandos reproduzíveis (a partir da raiz do repositório):

```powershell
# 1) Verificador da matriz (sempre; não sobe stack)
node web/e2e/matriz/verificar.mjs

# 2) Suíte normal: sem Google real e sem VAPID (a API sobe sem configuração
#    de push; o caso de configuração ausente de push.spec.ts é exercitado)
powershell -NoProfile -File scripts/testar-e2e.ps1

# 3) Contrato OAuth local (provedor sintético em loopback, chave efêmera):
#    6 casos de e2e/identidade-oauth.spec.ts
powershell -NoProfile -File scripts/testar-e2e.ps1 -ProvedorOAuthLocal e2e/identidade-oauth.spec.ts

# 4) Contrato Push local (receptor sintético em loopback, par VAPID efêmero,
#    relógio controlado): 12 casos de e2e/push.spec.ts
powershell -NoProfile -File scripts/testar-e2e.ps1 -ProvedorPushLocal e2e/push.spec.ts
```

O que o runner garante sem contas externas:

- `scripts/testar-e2e.ps1` remove do processo as variáveis herdadas de
  Google, VAPID e provedores e só entrega à API/Playwright a configuração
  sintética explícita da execução. Sem `-ProvedorOAuthLocal`, o binário
  padrão preserva apenas os endpoints oficiais do Google e falha de forma
  explícita se o contrato OAuth for forçado sem provedor — nunca vira skip
  nem homologação real. Sem `-ProvedorPushLocal`, não há receptor nem VAPID.
- O provedor OAuth local (`scripts/e2e/provedor-oauth.mjs`) e o receptor de
  push vivem em loopback, usam chaves/clientes sintéticos gerados por
  execução e são encerrados no `finally`. A API encaminha apenas o destino
  de teste `https://push.e2e.invalid` para o receptor local. O runner remove
  os recursos do Compose e os arquivos temporários de configuração, e
  preserva os logs e resultados para conferência e sanitização.
- Os casos de contrato OAuth e Push usam `trace: 'off'` e não gravam
  Authorization, token, endpoint completo, corpo cifrado ou chave privada em
  logs, trace ou relatório. Os eventos de push/clique do service worker no
  Playwright são **eventos de teste**, identificados como tais, e não
  substituem a entrega/clique reais.
- O relatório da matriz mantém `homologacaoPendente` para as entradas
  `+homologacao` (as de web-push/opt-in da 6.3 e a evidência de integrações
  externas da 7.3) enquanto não existir registro real revisado. O contrato
  local da 7.3 fica vinculado como prova parcial em
  `web/e2e/matriz/cobertura/7.3.json`, sem `homologacao: true`.

Sanitização obrigatória de qualquer saída/artefato de execução:

- Não anexar cookies, `siena_sessao`, tokens, códigos/estados OAuth, links de
  recuperação, URLs assinadas, chaves VAPID privadas/públicas de produção,
  endpoints completos de push, `Authorization`, corpo cifrado ou dados
  pessoais reais.
- Usar somente dados sintéticos/descartáveis na stack local. Em homologação,
  usar conta dedicada do projeto e mascarar/recortar e-mail, nome e
  identificadores pessoais nas capturas; registrar apenas o que prova o
  estado e o destino (telas, mensagens, resultado observado e caminhos
  relativos das evidências sanitizadas).
- Limpeza ao final de cada execução/rodada: encerrar sessões de teste,
  remover perfis/contextos descartáveis e inscrições de teste quando a
  plataforma permitir, confirmar que o projeto Compose/processos do runner
  local não ficaram (contêineres e volumes restantes = 0) e conferir que
  nenhum arquivo sensível ficou no pacote de evidências.

## 2. Roteiro de homologação real — Google OAuth

### Pré-requisitos

1. URL pública de homologação em **HTTPS** com o cliente Google OAuth real
   configurado no servidor (segredos somente no cofre/ambiente do servidor;
   nunca no repositório, documento, log ou captura).
2. Conta Google **dedicada** ao Siena (não usar conta pessoal), combinada com
   o clube para os testes; começar com a conta sem vínculo com o Siena para
   provar o primeiro acesso e depois reutilizá-la para provar o retorno.
3. Registrar antes de começar: revisão candidata (commit SHA implantado em
   homologação), URL/ambiente, data e hora em `America/Sao_Paulo`, sistema e
   navegador usados. Se a conta ou o ambiente HTTPS estiver indisponível, o
   caso fica `PENDENTE`/`BLOQUEADO` — não se conclui por contrato local.
4. Navegador em perfil limpo/anônimo, sem sessão prévia do Siena.

### Passos e critérios por cenário

| Cenário | Roteiro | Esperado |
| --- | --- | --- |
| **GO-01 — Primeiro acesso com Google** | Abrir A01 (`/`) em perfil limpo e tocar em “Continuar com Google”. Autenticar com a conta dedicada ainda sem vínculo, concluir o consentimento e voltar ao app. Conferir A04 (`/cadastro/dados`) pré-preenchida com os dados disponíveis do Google; completar os dados sintéticos e a categoria (A05) e enviar para análise. Sair da conta e repetir “Continuar com Google” com a mesma conta. | Retorno ao app em A04 com nome/e-mail do provedor, sem sessão de conta errada e sem duplicar cadastro; envio termina em A06 (`/cadastro/em-analise`) com sessão `athlete/pending_approval`. No retorno seguinte, a mesma identidade vinculada cai em A06 pela regra de status, não em A04 nem na Home. |
| **GO-02 — Conta Google já cadastrada e ativa** | Com o admin, aprovar em B02 a conta criada em GO-01 (ou usar uma conta dedicada já aprovada), encerrar a sessão do atleta e abrir A01/A02 em perfil limpo. Tocar em “Continuar com Google” e autenticar com a conta vinculada ativa. | Entrada direta na Home (`/inicio`, A07/A08 conforme a categoria), com a sessão da conta vinculada correta; a conta Google não cria vínculo duplicado nem pede novo cadastro. |
| **GO-03 — Resposta inválida, recusa ou conflito** | a) Repetir o início do fluxo e cancelar/negar o consentimento no Google, ou voltar com callback inválido/estado adulterado; b) tentar uma identidade Google cujo e-mail já pertence a outra conta local (conflito). | O app volta ao login (A02/A01) com orientação de erro, sem sessão autenticada, sem criar conta e sem alterar vínculos existentes. Registrar o estado observado e a mensagem exibida. |

Evidências seguras de cada cenário: capturas de A04/A06/Home ou do retorno de
erro, com dados pessoais mascarados e sem URL completa de callback, `code`,
`state`, cookie ou token. Guardar os caminhos relativos no registro.

## 3. Roteiro de homologação real — Web Push

### Plataformas reais exigidas

Cobrir, no mínimo, uma execução real em cada uma das plataformas previstas
no design, registrando modelo/dispositivo, versão do sistema, navegador e
modo de instalação:

- **Android com Chrome** (PWA instalado ou aba do Chrome, conforme o fluxo).
- **iOS/iPadOS 16.4+ com PWA instalado na tela inicial** (Web Push só no PWA
  instalado; na aba do Safari o app deve orientar a instalação sem acionar
  pedido de permissão indisponível).
- **Desktop compatível** (Chrome/Edge/Firefox atual em desktop).

Se alguma plataforma/dispositivo não estiver disponível, as linhas
correspondentes permanecem `PENDENTE`/`BLOQUEADO`; o contrato local não as
substitui.

### Pré-requisitos

1. URL pública de homologação em **HTTPS**, com manifest/service worker
   reais, chaves VAPID de homologação configuradas no servidor e o app
   instalável. As chaves privadas não entram em documento, log ou evidência.
2. Contas sintéticas dedicadas: atleta pendente em A06, atleta ativo com
   preferência de liga/cobrança ligada e desligada, e admin para aprovar,
   criar treino/etapa/cobrança e publicar. Não usar dados pessoais reais.
3. Registrar revisão (commit SHA), data/hora, dispositivo, sistema,
   navegador/versão, modo instalado e resultado antes de cada rodada.
4. Para cada dispositivo, registrar explicitamente o estado da permissão
   (aceita ou negada) e se o app estava aberto ou fechado no momento do
   envio/clique. Anotar somente o estado observado e o destino alcançado,
   sem endpoint completo, chave, token ou payload privado.

### Passos e critérios por cenário

| Cenário | Roteiro | Esperado |
| --- | --- | --- |
| **PUSH-01 — Opt-in em A06 e boas-vindas (permissão aceita)** | Cadastrar atleta sintético pela UI e deixá-lo em A06 pendente. Tocar em “Ativar notificações” e aceitar a permissão no dispositivo. Aprovar o cadastro em B02. Observar a chegada da notificação de boas-vindas; tocar nela com o PWA fechado e, em nova rodada, com o app aberto. | O gesto explícito registra a inscrição da instalação (sem pedir permissão antes do toque). A aprovação entrega a notificação pelo provedor real; o clique abre a Home (`/inicio`, A07/A08) com as guardas normais, sem duplicar o aviso. |
| **PUSH-02 — Inscrição por instalação, dois dispositivos e troca de conta** | Ativar push na mesma conta em dois dispositivos (duas inscrições ativas). Repetir a ativação no primeiro. Sair da conta em um dispositivo; em seguida entrar com outra conta e ativar push nesse mesmo dispositivo. Conferir a entrega no outro dispositivo preservado. | Cada dispositivo mantém uma única inscrição ativa; novo opt-in no primeiro não duplica nem apaga o segundo. A saída/troca reconcilia a inscrição do dispositivo afetado e ele deixa de receber envios da conta anterior; o outro dispositivo continua recebendo. |
| **PUSH-03 — Permissão negada ou canal indisponível** | Em dispositivo compatível, recusar a permissão ao tocar em ativar. Em iPhone/iPad, abrir A22 na aba do Safari (sem instalar) e conferir a orientação; depois instalar o PWA e repetir. | Permissão negada mostra estado próprio sem declarar o dispositivo inscrito nem criar inscrição; o fluxo principal de A06/A22 continua utilizável. Na aba do Safari iOS/iPadOS, o app orienta instalar sem acionar pedido de permissão; no PWA instalado, o gesto aciona o fluxo normal. |
| **PUSH-04 — Lembrete de treino (app aberto e fechado)** | Criar/ajustar treino para atleta inscrito com resposta pendente e disparar lembrete (24h/5h ou manual pelo fluxo previsto). Observar a notificação com o PWA aberto e repetir com o PWA fechado; tocar na notificação nas duas situações. | A notificação é entregue pelo provedor real somente ao elegível com preferência e inscrição válida. O clique abre o treino referenciado (`/treino`, A13/A14) nas duas situações, com foco/janela ou abertura sujeitos às guardas do app. |
| **PUSH-05 — Push de liga e convocação** | Com atleta inscrito e preferência de liga/cobrança ligada, publicar etapa/lista de convocação em B04/B05. Observar a entrega e tocar na notificação com o app aberto e fechado. Repetir com um convocado que desligou a preferência antes do envio. | O clique em push de liga com UUID válido abre Convocações/etapa (`/convocacoes`, A15/A16) com autorização de categoria. Com a preferência desligada, o push é suprimido para esse atleta, a central A21 preserva o aviso e nenhum não convocado recebe push de publicação. |
| **PUSH-06 — Nova cobrança (duas instalações e preferência)** | Com o atleta titular com preferência ligada e duas instalações ativas, publicar uma cobrança em B07. Observar a entrega nas duas instalações e tocar para abrir o destino. Repetir com preferência desligada ou sem inscrição válida. | As duas inscrições ativas recebem o aviso de nova cobrança sem valores/dados do comprovante no payload; o clique abre A11 (`/cobrancas`) com as guardas normais. Sem preferência ou sem inscrição válida não há tentativa de envio; a cobrança persistida e o aviso em A21 continuam disponíveis. |
| **PUSH-07 — Inscrição removida e outro destino válido** | Em um dos dispositivos, remover a inscrição (limpar dados do site/desinstalar o PWA ou revogar a permissão) mantendo o outro dispositivo ativo. Disparar novo aviso elegível e conferir o estado no servidor e a entrega no dispositivo restante. | A inscrição removida deixa de receber novas tentativas e é desativada; o outro destino válido continua recebendo. Anotar o erro observado sem expor endpoint/chaves. O caso de resultado de envio desconhecido é coberto pelo contrato local (6.3), pois não se induz falha de rede real de forma determinística no provedor. |

Evidências seguras de cada cenário: captura da notificação e da tela de
destino após o clique, estado de permissão/inscrição exibido no app e
anotação textual do provedor/dispositivo, sem endpoint completo, chave,
token, cookie ou dado pessoal real. Guardar os caminhos relativos no
registro.

## 4. Registro de homologação

Cada linha abaixo é uma execução de homologação real. Para **concluir** uma
linha, os cinco campos obrigatórios — **cenário**, **plataforma real**,
**revisão**, **data** e **resultado** — precisam estar preenchidos, e o
resultado deve ser `APROVADO` com evidência sanitizada revisada. `PENDENTE`,
`BLOQUEADO` ou campo vazio mantêm a homologação pendente e impedem o
`homologacao: true` na matriz.

- **Cenário:** identificador e nome do roteiro (`GO-01`…`GO-03`,
  `PUSH-01`…`PUSH-07`) ou cenário da matriz correspondente.
- **Plataforma real:** dispositivo/modelo, versão do sistema, navegador/versão
  e, no caso de push, modo instalado (PWA/aba); em Google, sistema e
  navegador do desktop.
- **Revisão:** commit SHA da revisão candidata efetivamente implantada em
  homologação (o mesmo que o pacote de evidências e a matriz referenciam) e,
  quando houver, identificação do revisor/aceite.
- **Data:** data e hora da execução em `America/Sao_Paulo` (ISO 8601 ou
  `AAAA-MM-DD HH:mm -03:00`).
- **Resultado:** `APROVADO`, `REPROVADO`, `BLOQUEADO` ou `PENDENTE`, com
  observação curta do que foi observado.
- **Evidências sanitizadas:** caminhos relativos no pacote de evidências
  (capturas, texto de resultado) sem material de autenticação ou dados
  pessoais.

Modelo de registro (preencher apenas após execução real e revisão):

| Cenário | Plataforma real | Revisão | Data | Resultado | Evidências sanitizadas | Revisão/aceite |
| --- | --- | --- | --- | --- | --- | --- |
| GO-01 — Primeiro acesso com Google | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| GO-02 — Conta Google já cadastrada e ativa | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| GO-03 — Resposta inválida, recusa ou conflito | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| PUSH-01 — Opt-in em A06 e boas-vindas | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| PUSH-02 — Inscrição por instalação, dois dispositivos e troca de conta | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| PUSH-03 — Permissão negada ou canal indisponível (inclui iOS/iPadOS na aba e PWA instalado) | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| PUSH-04 — Lembrete de treino (app aberto e fechado) | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| PUSH-05 — Push de liga e convocação | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| PUSH-06 — Nova cobrança (duas instalações e preferência) | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |
| PUSH-07 — Inscrição removida e outro destino válido | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE | PENDENTE |

Estado na preparação da 7.3: **todos os campos de homologação real acima
estão pendentes**. As linhas permanecem assim até a execução em ambiente
HTTPS e dispositivo/conta reais e a revisão no gate (7.5), que então
atualizará o registro e os vínculos `homologacao: true` correspondentes.

### Critérios de conclusão

Para o aceite da tarefa 7.5 da mudança `cobertura-e2e-integral`, Lucas
autorizou as duas exceções estruturadas na seção
[Exceções de aceite 7.5 autorizadas](#5-exceções-de-aceite-75-autorizadas):
Google OAuth real e Web Push real. O Push real fica adiado por
indisponibilidade dos dispositivos previstos. A 7.5 pode ser concluída com
essas exceções quando seus demais critérios forem atendidos. Os dez
roteiros reais permanecem `PENDENTE` e seguem os critérios abaixo para
homologação futura.

1. Todas as linhas obrigatórias de Google e Push previstas para o aceite
   (incluindo Android com Chrome, iOS/iPadOS com PWA instalado e desktop
   compatível, com permissão aceita e negada, app aberto e fechado e destino
   autorizado) têm cenário, plataforma real, revisão, data e resultado
   `APROVADO`, com evidência sanitizada revisada.
2. A revisão registrada é a revisão candidata aprovada; divergência de
   commit invalida a linha e exige nova execução.
3. Conta ou dispositivo indisponível, falha real de entrega ou clique e
   ausência de evidência mantêm a homologação pendente. O efeito sobre
   o aceite da 7.5 segue a tabela estruturada de exceções abaixo, somente
   para a pendência real das linhas/cenários OAuth/Push autorizados. O
   contrato local aprovado continua registrado como evidência sintética
   local, sem promoção de resultado.
4. Incorporar ao pacote de evidências o estado observado do registro,
   inclusive bloqueios. Gravar `homologacao: true` somente após a execução
   real aprovada e revisada na 7.5.

## 5. Exceções de aceite 7.5 autorizadas

A tabela abaixo é a única autorização estruturada lida por
`scripts/e2e/relatorio.mjs`: somente os dois códigos exatos na primeira
célula liberam exceção; texto livre ou outro código não liberam. Cada
exceção dispensa apenas a pendência real de homologação no aceite da 7.5
dos itens do código, sem concluir a homologação real, sem promover
resultado local sintético e sem dispensar falha real, registro obsoleto,
evidência inválida, vínculo ausente, cobertura parcial, lacuna ou decisão
visual pendente.

| Código | Exceção | Itens cobertos |
| --- | --- | --- |
| GOOGLE_OAUTH_REAL | Google OAuth real | Roteiros `GO-01`, `GO-02`, `GO-03`; entrada `verificacao-ponta-a-ponta-evidencia-de-integracoes-externas` |
| WEB_PUSH_REAL | Web Push real | Roteiros `PUSH-01` a `PUSH-07`; entradas `onboarding-atleta-opt-in-para-aviso-de-aprovacao-em-a06`, `web-push-consentimento-e-inscricao-por-instalacao`, `web-push-ativacao-em-navegador-compativel`, `web-push-entrega-vapid-e-inscricoes-invalidas`, `web-push-recepcao-e-clique-no-service-worker`, `web-push-push-de-etapas-e-convocacoes`, `web-push-web-push-de-nova-cobranca` e `verificacao-ponta-a-ponta-evidencia-de-integracoes-externas` |

Os dez roteiros reais permanecem `PENDENTE`; a homologação real não foi
concluída e o resultado local de contrato OAuth/Push continua sintético,
sem promoção de resultado.
