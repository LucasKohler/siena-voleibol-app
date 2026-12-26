# Spec Delta

## MODIFIED Requirements

### Requirement: Tipografia e ícones servidos pelo próprio app
O app SHALL usar Plus Jakarta Sans (pesos 500, 600, 700 e 800) como fonte de todo o texto e Material Symbols Outlined para ícones, ambos servidos pelo próprio domínio do app, sem requisição a servidores de fontes de terceiros em tempo de execução. A fonte de ícones SHALL conter somente os ícones usados pelo app e MUST ter no máximo 60 KB. O uso de um ícone ausente da fonte MUST ser detectado pelas checagens do projeto, antes de chegar ao usuário.

#### Scenario: Fonte aplicada no corpo
- **WHEN** qualquer página é renderizada
- **THEN** o `body` usa a família Plus Jakarta Sans

#### Scenario: Sem fonte de terceiros
- **WHEN** o HTML de uma página é inspecionado
- **THEN** não há `<link>` para `fonts.googleapis.com` nem `fonts.gstatic.com`

#### Scenario: Tamanho da fonte de ícones
- **WHEN** o arquivo da fonte de ícones servido pelo app é medido
- **THEN** ele tem no máximo 60 KB

#### Scenario: Ícone fora da lista
- **WHEN** uma tela passa a usar um ícone que não está na lista da fonte
- **THEN** a checagem de tipos do web falha

#### Scenario: Lista e arquivo divergentes
- **WHEN** a lista de ícones muda sem que a fonte seja gerada de novo
- **THEN** um teste do web falha e indica o comando que gera a fonte
