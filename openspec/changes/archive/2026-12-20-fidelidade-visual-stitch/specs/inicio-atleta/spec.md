## ADDED Requirements

### Requirement: Composição visual da Home fiel ao Stitch (A07 e A08)
A Home do atleta aprovado (`A07` Competição e `A08` Base) SHALL apresentar cabeçalho com escudo e sino, cartão herói escuro (`bg-noite`) com barra/percentual de frequência em treinos, faixa destacada de cobrança em aberto quando houver pendência, resposta rápida de presença direto no card do próximo treino e seção mensal de agenda.

#### Scenario: Cartão herói com frequência do atleta
- **WHEN** o atleta aprovado acessa `/inicio`
- **THEN** o cartão herói exibe nome, categoria, posição/camisa e a barra visual com percentual de frequência do atleta nos treinos

#### Scenario: Faixa colorida de cobrança em aberto
- **WHEN** o atleta possui cobranças em aberto ou vencidas
- **THEN** a Home exibe a faixa colorida destacada (`bg-carmim-100` / `border-carmim-200`) com o resumo da pendência e link direto para `/cobrancas`

#### Scenario: Resposta de presença direto no card do próximo treino
- **WHEN** existe um próximo treino aberto para resposta na Home
- **THEN** o card do próximo treino permite confirmar presença ("Eu vou") ou abrir a justificativa de ausência ("Não vou") diretamente a partir da Home com feedback de toast

#### Scenario: Início Base omite etapa de liga
- **WHEN** um atleta de categoria Base (`A08`) acessa `/inicio`
- **THEN** a Home segue a composição do Stitch sem exibir bloco de etapa/convocação de liga
