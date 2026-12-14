# Spec Delta

## ADDED Requirements

### Requirement: Atalho de Agenda no painel administrativo

B01 e a navegação inferior do admin SHALL oferecer acesso a /admin/agenda. A gestão MUST carregar a categoria atual do seletor administrativo e usar essa categoria como audiência inicial ao abrir um novo evento pelo B08.

#### Scenario: Acesso à gestão e abertura de novo evento
- **WHEN** um admin seleciona Masculino Base em B01, abre a Agenda e aciona a criação de evento
- **THEN** a gestão mostra as ocorrências de Masculino Base e as de todas as categorias
- **AND** B08 inicia com Masculino Base selecionado e requer escolha explícita para publicar para todas as categorias
