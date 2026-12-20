## ADDED Requirements

### Requirement: Fidelidade visual de Convocações do atleta (A15, A16 e A17)
A tela `/convocacoes` SHALL apresentar abas "Disponibilidade" e "Convocados" conforme o Stitch. Na lista publicada (`A16`), o cartão MUST exibir taxa da etapa, horário de apresentação, data de publicação e nomes sem truncamento indevido; no estado em breve (`A17`), MUST oferecer o botão "Lembrar quando publicar".

#### Scenario: Abas Disponibilidade e Convocados em A15–A17
- **WHEN** o atleta de categoria competição abre `/convocacoes`
- **THEN** a tela apresenta as abas "Disponibilidade" e "Convocados" no topo conforme o Stitch

#### Scenario: Lista publicada completa em A16
- **WHEN** a etapa selecionada tem convocação publicada
- **THEN** a aba "Convocados" mostra taxa, horário de apresentação, data de publicação e nomes dos convocados sem truncamento indevido

#### Scenario: Estado em breve com ação de lembrete em A17
- **WHEN** a etapa selecionada ainda não tem convocação publicada
- **THEN** a aba "Convocados" exibe o estado "Lista em breve" com o botão "Lembrar quando publicar"

### Requirement: Fidelidade visual da gestão de etapas e convocações (B04 e B05)
As telas administrativas de lançamento de etapa (`B04`) e montagem de convocação (`B05`) SHALL seguir a hierarquia visual, cartões, selos de estado, campos `dd/mm/aaaa` / `HHhMM` e barras de ação do protótipo do Google Stitch, mantendo a validação atômica de publicação.

#### Scenario: Composição visual fiel em B04 e B05
- **WHEN** o administrador acessa `/admin/etapas` ou `/admin/convocacoes`
- **THEN** os formulários, grupos de atletas e ações de publicação seguem o layout, raios e espaçamentos do Stitch
