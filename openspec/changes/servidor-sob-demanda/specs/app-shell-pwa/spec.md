# Spec Delta

## ADDED Requirements

### Requirement: Atualização dos dados conforme o uso da tela
As telas que se atualizam sozinhas SHALL buscar dados apenas enquanto estão visíveis. B03 (Treinos), B04 (Etapas) e B05 (Convocações) SHALL atualizar a cada 60 segundos enquanto visíveis e em uso, e MUST parar depois de 10 minutos sem toque, clique, rolagem ou tecla. Ao voltar para o app, cada informação MUST ser buscada uma única vez, ainda que o navegador emita vários eventos para a mesma volta.

#### Scenario: Tela do admin em segundo plano
- **WHEN** B03, B04 ou B05 fica em uma aba escondida por vários minutos
- **THEN** nenhuma busca periódica é feita enquanto ela está escondida

#### Scenario: Tela do admin esquecida aberta
- **WHEN** B03, B04 ou B05 fica visível por mais de 10 minutos sem interação
- **THEN** a busca periódica para
- **AND** a primeira interação seguinte atualiza os dados e retoma o ciclo de 60 segundos

#### Scenario: Volta ao app
- **WHEN** o usuário volta ao app e o navegador emite foco, exibição da página e mudança de visibilidade em menos de 1 segundo
- **THEN** cada informação da tela é buscada uma vez, e não uma vez por evento

#### Scenario: Duas voltas separadas
- **WHEN** o usuário sai e volta ao app duas vezes, com mais de 1 segundo entre as voltas
- **THEN** os dados são atualizados em cada volta
