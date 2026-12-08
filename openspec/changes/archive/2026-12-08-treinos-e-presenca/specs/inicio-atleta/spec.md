# Spec Delta

## ADDED Requirements

### Requirement: Próximo treino na Home
O card Próximo treino SHALL mostrar o primeiro treino futuro elegível da categoria aprovada, em ordem de início com desempate por ID. O card MUST apresentar data, horário, local e a resposta do titular e direcionar a `/treino` para o treino exibido. Deve manter os estados de carregamento, vazio e indisponibilidade definidos para os cards.

#### Scenario: Dois treinos empatados e treinos fora do recorte
- **WHEN** há dois treinos futuros da categoria no mesmo horário, outro de categoria alheia e um treino passado
- **THEN** só o treino de menor ID no empate preenche o card com a resposta do próprio atleta
- **AND** abrir o card leva àquele treino, mesmo que a seleção padrão mude enquanto o usuário está na Home

#### Scenario: Retorno após responder em A13
- **WHEN** o atleta responde a um treino em A13 e volta à Home
- **THEN** o card mostra a nova resposta quando ainda aponta para o mesmo treino após revalidar

#### Scenario: Nenhum treino ou falha no módulo
- **WHEN** não existe treino futuro elegível ou a consulta de treino falha
- **THEN** o card mostra “Nenhum treino para mostrar” em caso de sucesso sem dados, e oferece nova tentativa em caso de falha
