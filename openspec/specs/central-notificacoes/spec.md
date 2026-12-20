# central-notificacoes Specification

## Purpose

Define uma central de avisos por destinatário, com estado de leitura persistido e tipos que os módulos do clube podem alimentar.

## Requirements

### Requirement: Central e indicador de não lidas
A21 SHALL ordenar os avisos visíveis da conta do mais recente ao mais antigo, mostrar o estado de leitura e refletir no sino a contagem não lida. O atleta MUST receber somente avisos próprios da sua categoria atual. A central recebe os lembretes automáticos `training_reminder_24h` e `training_reminder_5h` e o aviso `registration_approved`.

#### Scenario: Central inicial para atleta ou admin
- **WHEN** o atleta abre A21 pelo sino da Home ou um admin ativo abre pelo sino de B01 sem avisos elegíveis
- **THEN** a central apresenta o estado vazio, sem indicador de pendência e sem ação de marcar lidas disponível

#### Scenario: Avisos por destinatário e categoria
- **WHEN** fixtures incluem avisos lidos e não lidos para a própria conta, outra conta e uma categoria anterior do atleta
- **THEN** a tela e a contagem incluem apenas os avisos elegíveis da sessão, em ordem estável

#### Scenario: Falha no carregamento
- **WHEN** a leitura da central falha
- **THEN** A21 oferece nova tentativa e distingue a falha de uma caixa vazia

#### Scenario: Aviso de treino ou de aprovação disponível
- **WHEN** o atleta abre A21 com um aviso automático de treino ou com o aviso de aprovação, inclusive com push desativado
- **THEN** o aviso de treino aponta para a sessão referenciada em `/treino` e o aviso de aprovação aponta para `/inicio`
- **AND** marcar o aviso como lido afeta somente A21 e sua contagem

### Requirement: Persistência de leitura
A21 SHALL permitir marcar como lido um aviso ou marcar o conjunto até o aviso mais recente da listagem carregada. A API MUST confirmar destinatário, escopo e origem e preservar a primeira data de leitura em caso de repetição.

#### Scenario: Leitura persiste e atualiza o sino
- **WHEN** o usuário marca um aviso como lido ou solicita marcar a lista como lida
- **THEN** a alteração é observável ao recarregar a tela em outra aba e a contagem é recalculada
- **AND** avisos posteriores ao limite da lista permanecem não lidos

#### Scenario: Tentativa de marcar aviso alheio
- **WHEN** uma conta autenticada tenta marcar um aviso cujo destinatário ou escopo não lhe pertence
- **THEN** a API responde 404 sem mudar o estado de leitura

### Requirement: Contrato de produção de avisos
Cada aviso SHALL identificar destinatário, tipo, instante, escopo e origem do evento. O sistema MUST deduplicar tentativas de publicar o mesmo evento do mesmo tipo para o mesmo destinatário e resolver os destinos internos pelas regras do tipo. A central SHALL persistir leitura independentemente das preferências ou da entrega de push.

#### Scenario: Repetição de um evento por destinatário
- **WHEN** o mesmo evento e tipo são publicados novamente para o mesmo destinatário de fixture
- **THEN** há um único aviso, com a data de leitura já registrada preservada

#### Scenario: Destino atualmente indisponível
- **WHEN** um aviso de fixture não tem um destino disponível no app
- **THEN** o texto e a ação de leitura continuam disponíveis sem renderizar um link quebrado

### Requirement: Avisos de etapas e convocações

A21 SHALL receber abertura, mudança de data, horário ou local e cancelamento para a categoria da etapa, e publicação para os convocados. O sistema MUST persistir cada evento uma vez por destinatário, com navegação interna para a etapa e leitura independente da preferência de push.

#### Scenario: Preferência desligada e repetição
- **WHEN** a mesma alteração de data é processada novamente para um destinatário com push desativado
- **THEN** permanece um único aviso daquela alteração em A21, apontando para a etapa, sem push.

### Requirement: Aviso de nova cobrança
O financeiro SHALL publicar em A21 um aviso `charge_created` por cobrança criada, com o destinatário, a categoria e a referência da cobrança. O aviso SHALL abrir `/cobrancas` e manter o contrato de deduplicação, leitura e recorte da central.

#### Scenario: Aviso disponível mesmo com push desligado
- **WHEN** uma cobrança é publicada para um atleta sem Web Push habilitado
- **THEN** A21 mostra um aviso de nova cobrança ao titular que abre A11
- **AND** nenhuma outra conta recebe esse aviso

#### Scenario: Publicação repetida do aviso
- **WHEN** a publicação é repetida para a mesma cobrança e o mesmo destinatário
- **THEN** A21 continua com um único aviso e preserva seu estado de leitura

### Requirement: Avisos de edição e cancelamento de eventos do clube

A21 SHALL receber um aviso por alteração efetiva ou cancelamento de ocorrência para cada atleta ativo da audiência autorizada. O aviso SHALL abrir /agenda. A operação MUST preservar a deduplicação e o recorte da Central. Publicação inicial, gravação sem mudança e reenvios da mesma alteração MUST deixar a contagem de avisos intacta. Esses eventos SHALL ser comunicados apenas em A21.

#### Scenario: Alteração de evento de categoria
- **WHEN** o admin muda o local de um evento de uma categoria e a mesma operação é reenviada após o atleta ler o aviso
- **THEN** cada atleta ativo daquela categoria recebe um único aviso que abre A09, com a leitura preservada
- **AND** atletas de outras categorias e contas pendentes ou recusadas não recebem aviso

#### Scenario: Cancelamento de evento geral
- **WHEN** o admin confirma o cancelamento de evento para todas as categorias
- **THEN** cada atleta ativo nas quatro categorias recebe um aviso de cancelamento com destino à Agenda, sem Web Push

#### Scenario: Publicação inicial e gravação sem mudança
- **WHEN** o admin publica um evento ou uma série e reenvia seus dados sem alteração
- **THEN** a Agenda exibe as ocorrências publicadas e A21 permanece sem novos avisos dessas ações

#### Scenario: Falha ao registrar o aviso
- **WHEN** o registro dos avisos de uma edição ou cancelamento falha antes da confirmação
- **THEN** a ocorrência mantém sua versão anterior e nenhum aviso daquela mutação fica disponível

### Requirement: Indicador de sino discreto e fidelidade visual de Notificações (A21)
O sino de notificações SHALL indicar pendências não lidas com um ponto discreto (sem badge numérico visível), mantendo a contagem exata no `aria-label`. A tela `A21` SHALL seguir o agrupamento temporal ("Hoje", "Esta semana", "Anteriores"), cartões e rodapé do Stitch.

#### Scenario: Sino usa ponto discreto com contagem acessível
- **WHEN** o usuário possui 1 ou mais notificações não lidas
- **THEN** o botão do sino exibe um ponto indicador visual sem número sobreposto
- **AND** o `aria-label` do botão informa a contagem exata de notificações não lidas

#### Scenario: Agrupamento e rodapé em A21
- **WHEN** o usuário abre `/notificacoes`
- **THEN** as notificações são agrupadas em "Hoje", "Esta semana" e "Anteriores" com o layout de cards e rodapé alinhados ao Stitch
