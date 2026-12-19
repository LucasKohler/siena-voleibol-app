## ADDED Requirements

### Requirement: Fidelidade visual da Agenda do atleta (A09)
A tela de Agenda (`A09`) SHALL usar as abas "Competições" e "Aniversários", exibir o calendário mensal iniciando no domingo (`D S T Q Q S S`), oferecer busca textual para filtrar itens do mês e apresentar selo "Convocação aberta" em itens de etapa aberta, preservando a distinção por origem e destinos próprios.

#### Scenario: Semana inicia no domingo e aba chama Competições
- **WHEN** o atleta abre `/agenda`
- **THEN** a aba ativa exibe o rótulo "Competições", o calendário mensal inicia no domingo e há campo de busca para filtrar os itens do mês

#### Scenario: Selo de convocação aberta no item da agenda
- **WHEN** um item da agenda corresponde a uma etapa de liga com disponibilidade aberta
- **THEN** o cartão exibe o selo visual "Convocação aberta" alinhado ao Stitch

### Requirement: Fidelidade visual de Aniversários com privacidade (A10)
A aba Aniversários (`A10`) SHALL exibir cartão dourado em destaque para aniversariantes do dia atual, listar os demais aniversariantes do mês corrente e exibir uma seção para o mês seguinte, mostrando nome, dia/mês e categoria/posição quando disponíveis, sem exibir idade ou ano de nascimento.

#### Scenario: Aniversariante de hoje com cartão dourado e sem idade
- **WHEN** existe ao menos um atleta fazendo aniversário na data atual
- **THEN** a tela exibe o cartão dourado de destaque com nome, dia/mês e categoria/posição (quando disponíveis)
- **AND** não exibe idade numérica nem ano de nascimento

#### Scenario: Seção do mês seguinte visível
- **WHEN** existem atletas aniversariantes no mês seguinte
- **THEN** a aba exibe a seção do mês seguinte abaixo da lista do mês corrente, mantendo a privacidade da idade

### Requirement: Formulário de Novo Evento em página inteira (B08)
A criação de evento (`B08`) SHALL abrir em página inteira dedicada (`/admin/agenda/novo-evento`) fiel ao layout do Stitch, com campos de data em `dd/mm/aaaa` e hora em `HHhMM`, preservando os tipos vigentes (`Jogo`, `Amistoso`, `Seletiva`, `Confraternização`), seleção explícita de audiência e descrição opcional.

#### Scenario: Formulário de novo evento em página inteira
- **WHEN** o administrador aciona "Novo evento" a partir da gestão de agenda ou do painel
- **THEN** o formulário abre em página inteira dedicada com os tipos vigentes, seleção explícita de audiência, descrição opcional e campos de data/hora no padrão brasileiro
