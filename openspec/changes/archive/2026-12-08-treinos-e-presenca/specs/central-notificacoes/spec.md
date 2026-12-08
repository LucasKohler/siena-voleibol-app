# Spec Delta

## MODIFIED Requirements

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
