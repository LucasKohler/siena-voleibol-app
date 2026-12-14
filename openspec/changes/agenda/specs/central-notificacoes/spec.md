# Spec Delta

## ADDED Requirements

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
