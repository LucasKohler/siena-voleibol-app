# Spec Delta

## ADDED Requirements

### Requirement: Próximas atividades no card Agenda

A07 e A08 SHALL mostrar no card Agenda até três atividades futuras elegíveis para o calendário do atleta, ordenadas por início com desempate estável. Cada item MUST apresentar tipo, título, data e destino interno. O card SHALL manter carregamento, estado vazio e falha com nova tentativa e oferecer “Ver agenda” em /agenda após uma consulta bem-sucedida.

#### Scenario: Recorte, limite e ordem na Home
- **WHEN** há mais de três atividades futuras elegíveis, um evento passado, outro cancelado e atividades restritas a outra categoria
- **THEN** o card mostra os três primeiros itens elegíveis e seus destinos, e “Ver agenda” abre A09

#### Scenario: Publicação, edição e cancelamento aparecem na próxima consulta
- **WHEN** a Home é revalidada após a publicação de um evento mais próximo, a mudança de horário de uma ocorrência ou o seu cancelamento
- **THEN** a ordem e os itens do card refletem o estado atual da Agenda

#### Scenario: Indisponibilidade da Agenda
- **WHEN** a consulta do card falha ou responde com uma lista vazia
- **THEN** a Home oferece nova tentativa em caso de falha e mostra “Nenhum evento para mostrar” com acesso a A09 em caso de sucesso sem atividades
