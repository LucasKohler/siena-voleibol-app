# Spec Delta

## MODIFIED Requirements

### Requirement: Barra inferior
A barra inferior SHALL ser um `nav` com nome “Navegação principal”, fixa no fim da coluna (`sticky bottom-0`, fundo translúcido com `backdrop-blur`, borda superior `outline`), com 5 itens de ícone e rótulo, cada um com área de toque de pelo menos 44×44px. A variante `atleta` MUST ter Início, Agenda, Treino, Convocações e Cobranças e a variante `admin`, Painel, Agenda, Treinos, Convocações e Financeiro. Destinos entregues SHALL ter links e itens futuros MUST indicar indisponibilidade.

#### Scenario: Itens do atleta
- **WHEN** a barra é renderizada na variante `atleta`
- **THEN** ela mostra, nesta ordem, Início, Agenda, Treino, Convocações e Cobranças, com links para os destinos entregues

#### Scenario: Itens do admin
- **WHEN** a barra é renderizada na variante `admin`
- **THEN** ela mostra, nesta ordem, Painel, Agenda, Treinos, Convocações e Financeiro, com links para os destinos entregues

#### Scenario: Item ativo
- **WHEN** a rota atual corresponde ao item Agenda e o módulo está disponível
- **THEN** só o link Agenda tem `aria-current="page"` e a cor `text-carmim-600`

#### Scenario: Indicador de pendência
- **WHEN** a barra recebe pendência no item Cobranças com o módulo disponível
- **THEN** o link Cobranças mostra o ponto `bg-carmim-600`
- **AND** o nome acessível do link indica que há pendência

#### Scenario: Navegação disponível na Change 3
- **WHEN** o atleta ou o admin usa a barra na Change 3
- **THEN** Início navega a `/inicio` ou Painel leva a `/admin`, conforme o papel
- **AND** cada item futuro é anunciado como indisponível e não dispara navegação para uma rota ausente
- **AND** o último conteúdo de listas pode ser rolado sem ficar coberto pela barra

#### Scenario: Navegação disponível na Change 4
- **WHEN** o atleta ou o admin usa a barra
- **THEN** Início e Treino navegam respectivamente a `/inicio` e `/treino` na área do atleta, e Painel e Treinos a `/admin` e `/admin/treinos` na área administrativa
- **AND** cada item futuro é anunciado como indisponível e não dispara navegação para uma rota ausente
- **AND** o último conteúdo de listas pode ser rolado sem ficar coberto pela barra
