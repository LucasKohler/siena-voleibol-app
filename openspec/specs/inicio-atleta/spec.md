# inicio-atleta Specification

## Purpose

Oferece ao atleta aprovado uma Home própria e define como os módulos do Siena apresentam conteúdo da sua categoria nessa tela.

## Requirements

### Requirement: Home da categoria aprovada
A rota `/inicio` SHALL apresentar nome, posições cadastradas, camisa quando informada e categoria do atleta autenticado, com A07 para Competição e A08 para Base. O servidor MUST obter a categoria aprovada do perfil da sessão e usá-la para autorizar e filtrar as consultas de categoria.

#### Scenario: Home nas quatro categorias
- **WHEN** um atleta ativo de cada uma das quatro categorias entra pelo login ou chega a `/inicio` após aprovação em A06
- **THEN** cada atleta vê seu próprio resumo, com naipe e nível corretos e a variante visual correspondente

#### Scenario: Tentativa de trocar a categoria no cliente
- **WHEN** um atleta de `fem_base` pede a Home com uma categoria diferente na URL ou no corpo da requisição
- **THEN** o recorte permanece derivado de `fem_base` no servidor e a resposta não contém dados da categoria solicitada

#### Scenario: Acesso sem aprovação
- **WHEN** um atleta pendente abre diretamente `/inicio`, `/clube`, `/notificacoes` ou `/meu-perfil`
- **THEN** o Next o encaminha a A06 e a API de atleta ativo responde 403 às chamadas diretas
- **AND** requisições à API sem sessão válida recebem 401

### Requirement: Estados e pontos de integração dos cards
A Home SHALL apresentar quatro cards identificáveis, Próximo treino, Etapa aberta, Cobranças e Agenda. Cada módulo SHALL preencher apenas o seu card quando fornecer dados autorizados. A ausência de dados MUST gerar estado vazio próprio. Falha de consulta MUST ser distinguível do estado vazio.

#### Scenario: Nenhum módulo disponível na Change 3
- **WHEN** a Home é aberta na Change 3 com todos os módulos futuros ausentes
- **THEN** cada um dos quatro cards apresenta seu estado vazio, sem pendências, datas, métricas ou ações simuladas

#### Scenario: Um único módulo fornece dados
- **WHEN** um card recebe dados elegíveis do seu módulo e os demais módulos continuam sem dados
- **THEN** apenas esse card mostra conteúdo e link para o fluxo do próprio módulo

#### Scenario: Falha na renovação dos dados
- **WHEN** a consulta necessária para um card integrado falha
- **THEN** a Home comunica indisponibilidade com opção de tentar de novo e não mostra um estado de sucesso ou ausência de pendência

### Requirement: Atalhos da Home
O cabeçalho da área do atleta SHALL oferecer escudo com acesso a A18 e sino com acesso a A21. O resumo de perfil na Home SHALL abrir A22.

#### Scenario: Navegação pelo cabeçalho e pelo resumo
- **WHEN** o atleta ativa o escudo, o sino ou o resumo pessoal em A07 ou A08
- **THEN** o app abre respectivamente O Clube, Notificações ou Meu Perfil

### Requirement: Próximo treino na Home
O card Próximo treino SHALL mostrar o primeiro treino futuro elegível da categoria aprovada, em ordem de início com desempate por ID. O card MUST apresentar data, horário, local e a resposta do titular e direcionar a `/treino` para o treino exibido. Deve manter os estados de carregamento, vazio e indisponibilidade definidos para os cards.

#### Scenario: Dois treinos empatados e treinos fora do recorte
- **WHEN** há dois treinos futuros da categoria no mesmo horário, outro de categoria alheia e um treino passado
- **THEN** só o treino de menor ID no empate preenche o card com a resposta do próprio atleta
- **AND** abrir o card leva àquele treino, mesmo que a seleção padrão mude enquanto o usuário está na Home

#### Scenario: Retorno após responder em A13
- **WHEN** o atleta responde a um treino em A13 e volta à Home
- **THEN** o card mostra a nova resposta quando ainda aponta para o mesmo treino após revalidar

#### Scenario: Nenhum treino ou falha no módulo
- **WHEN** não existe treino futuro elegível ou a consulta de treino falha
- **THEN** o card mostra “Nenhum treino para mostrar” em caso de sucesso sem dados, e oferece nova tentativa em caso de falha

### Requirement: Etapa aberta na Home

O card Etapa aberta SHALL apresentar a etapa futura com disponibilidade aberta da categoria aprovada, por ordem de início e desempate por ID, com data, horário, local, prazo, resposta do titular e acesso direto à etapa. As regras existentes de carregamento, ausência de dados e falha MUST ser preservadas.

#### Scenario: Duas etapas e uma categoria alheia
- **WHEN** duas etapas abertas da categoria empatam no início e outra categoria tem etapa anterior
- **THEN** o card abre a etapa de menor ID entre as duas e mostra somente os dados autorizados e a resposta do titular.

### Requirement: Pendências financeiras na Home
O card Cobranças de A07 e A08 SHALL mostrar um banner com contagem e valor total em centavos por estado acionável, Em aberto e Atrasada, das cobranças do titular na categoria aprovada. O banner SHALL abrir `/cobrancas`. A Home SHALL preservar seus estados de carregamento, vazio e indisponibilidade.

#### Scenario: Pendências no recorte da sessão
- **WHEN** há cobranças Em aberto e Atrasadas do atleta e cobranças de outros atletas ou categorias
- **THEN** o banner conta e soma somente as cobranças elegíveis do titular e abre A11

#### Scenario: Última pendência resolvida
- **WHEN** a última cobrança acionável entra em análise ou é cancelada e o card é revalidado
- **THEN** a Home não exibe o banner de pendência

#### Scenario: Falha no resumo financeiro
- **WHEN** a consulta das cobranças falha
- **THEN** o card comunica indisponibilidade e oferece nova tentativa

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
