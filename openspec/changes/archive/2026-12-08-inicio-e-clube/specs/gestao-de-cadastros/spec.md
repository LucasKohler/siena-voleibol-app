# Spec Delta

## ADDED Requirements

### Requirement: Filtro da fila pendente por categoria
B02 SHALL usar a categoria compartilhada do painel para mostrar a fila pendente ao navegar a partir de B01. A API SHALL aceitar filtro opcional restrito ao catálogo e preservar a consulta de pendentes sem filtro. O recorte da fila pendente MUST preservar as ações e a área de gestão de contas.

#### Scenario: Abertura com filtro e consulta sem filtro
- **WHEN** o admin abre a fila por B01 com uma categoria selecionada e consulta a API também sem filtro
- **THEN** a fila da tela contém apenas os pendentes da categoria e a consulta sem filtro continua devolvendo todos os pendentes

#### Scenario: Filtro inválido ou fila de recusados
- **WHEN** o cliente pede um filtro de categoria desconhecido para os pendentes ou o admin abre a gestão de recusados
- **THEN** o filtro inválido recebe 422 e a gestão continua permitindo localizar contas recusadas e fazer recuperação conforme as permissões existentes
