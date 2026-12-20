## ADDED Requirements

### Requirement: Indicador de sino discreto e fidelidade visual de Notificações (A21)
O sino de notificações SHALL indicar pendências não lidas com um ponto discreto (sem badge numérico visível), mantendo a contagem exata no `aria-label`. A tela `A21` SHALL seguir o agrupamento temporal ("Hoje", "Esta semana", "Anteriores"), cartões e rodapé do Stitch.

#### Scenario: Sino usa ponto discreto com contagem acessível
- **WHEN** o usuário possui 1 ou mais notificações não lidas
- **THEN** o botão do sino exibe um ponto indicador visual sem número sobreposto
- **AND** o `aria-label` do botão informa a contagem exata de notificações não lidas

#### Scenario: Agrupamento e rodapé em A21
- **WHEN** o usuário abre `/notificacoes`
- **THEN** as notificações são agrupadas em "Hoje", "Esta semana" e "Anteriores" com o layout de cards e rodapé alinhados ao Stitch
