# Home e etapa aberta

## ADDED Requirements

### Requirement: Etapa aberta na Home

O card Etapa aberta SHALL apresentar a etapa futura com disponibilidade aberta da categoria aprovada, por ordem de início e desempate por ID, com data, horário, local, prazo, resposta do titular e acesso direto à etapa. As regras existentes de carregamento, ausência de dados e falha MUST ser preservadas.

#### Scenario: Duas etapas e uma categoria alheia
- **WHEN** duas etapas abertas da categoria empatam no início e outra categoria tem etapa anterior
- **THEN** o card abre a etapa de menor ID entre as duas e mostra somente os dados autorizados e a resposta do titular.
