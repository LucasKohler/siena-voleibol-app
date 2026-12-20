# agenda Specification

## Purpose

Reúne atividades do Siena em um calendário para atletas, oferece gestão de eventos à administração e exibe os aniversários do mês.

## Requirements

### Requirement: Publicação de eventos em B08

B08 SHALL permitir ao admin ativo publicar um jogo, amistoso, seletiva ou confraternização, com título, data e horário em America/Sao_Paulo, local e descrição opcional. O admin MUST escolher uma categoria do catálogo ou publicar explicitamente para todas. O sistema MUST confirmar a publicação após persistir as ocorrências.

#### Scenario: Publicação para uma categoria
- **WHEN** o admin publica um amistoso válido para a categoria Feminino Base
- **THEN** a ocorrência fica disponível para atletas ativos dessa categoria na Agenda e se torna elegível para o card da Home

#### Scenario: Publicação para todas as categorias
- **WHEN** o admin publica uma confraternização explicitamente para todas as categorias
- **THEN** cada uma das quatro categorias pode consultar a mesma ocorrência, apresentada uma vez no calendário

#### Scenario: Reenvio de publicação e dados inválidos
- **WHEN** a mesma publicação é reenviada após uma falha de rede ou uma nova requisição informa data impossível, campos obrigatórios ausentes ou categoria desconhecida
- **THEN** o reenvio válido devolve a publicação original e os dados inválidos produzem erro de validação sem gravar ocorrências

#### Scenario: Proteção da gestão
- **WHEN** uma conta sem sessão, um atleta, um coach ou um admin inativo acessa a gestão ou sua API, ou um admin ativo envia uma mutação de origem inválida
- **THEN** o acesso à gestão ou a mutação é recusado sem gravar ocorrências ou avisos

### Requirement: Recorrência semanal de eventos

B08 SHALL oferecer evento avulso e repetição no mesmo dia da semana e horário civil, com data final obrigatória e inclusiva no modo semanal. Cada publicação SHALL gerar de uma a 52 ocorrências, incluindo a primeira. A série MUST ser publicada de forma atômica.

#### Scenario: Repetição com virada de mês
- **WHEN** o admin agenda um jogo na última quinta-feira do mês às 19h e termina a série na segunda quinta-feira do mês seguinte
- **THEN** o sistema publica as três quintas-feiras às 19h em America/Sao_Paulo, incluindo a última

#### Scenario: Limite e falha na publicação
- **WHEN** a data final antecede a primeira ocorrência, a série ultrapassa 52 ocorrências ou uma gravação falha
- **THEN** nenhuma ocorrência dessa publicação fica disponível

### Requirement: Edição e cancelamento por ocorrência

B08 SHALL listar eventos da categoria administrativa selecionada e os eventos para todas as categorias, marcando os cancelados. O admin SHALL editar tipo, título, data, horário, local e descrição ou cancelar uma ocorrência, preservando sua audiência e as demais ocorrências. O sistema MUST rejeitar revisão desatualizada e retirar cancelamentos das consultas do atleta.

#### Scenario: Correção de uma ocorrência futura
- **WHEN** o admin muda a data e o local de uma ocorrência de uma série já publicada
- **THEN** somente aquela ocorrência muda e seus novos dados ficam disponíveis na Agenda e no card da Home quando elegíveis

#### Scenario: Cancelamento confirmado
- **WHEN** o admin cancela uma ocorrência publicada e atualiza a gestão
- **THEN** a gestão a mostra como cancelada e o atleta deixa de encontrá-la na lista e no acesso direto
- **AND** as outras ocorrências da série continuam disponíveis

#### Scenario: Disputa entre admins
- **WHEN** uma edição e um cancelamento chegam com a mesma revisão da ocorrência
- **THEN** só a primeira mutação válida altera o evento e a outra recebe conflito com orientação para recarregar

### Requirement: Calendário mensal da categoria aprovada

A09 SHALL listar eventos vigentes da categoria aprovada ou de todas as categorias, etapas de liga não canceladas e treinos da própria categoria. A consulta MUST derivar o recorte da sessão ativa e usar os limites do mês civil em America/Sao_Paulo. A09 SHALL abrir no mês atual, permitir trocar de mês e ordenar por início com desempate estável.

#### Scenario: Consulta ao calendário com três origens
- **WHEN** o mês tem um evento geral, um da categoria, um de outra categoria, um treino da categoria e etapas elegíveis e canceladas
- **THEN** os dois eventos visíveis, o treino e as etapas elegíveis da categoria aparecem na ordem cronológica, sem itens cancelados ou de outra categoria
- **AND** as marcações do calendário e a lista representam os mesmos itens

#### Scenario: Limite civil do mês e destinos
- **WHEN** há uma atividade à meia-noite no primeiro dia do próximo mês e o atleta abre o mês atual, navega ao próximo e aciona um item
- **THEN** a atividade aparece apenas no próximo mês e o link interno abre a ocorrência do clube, o treino ou a etapa correspondente

#### Scenario: Acesso direto fora do recorte
- **WHEN** o atleta solicita outra categoria ou abre diretamente um evento restrito a outra categoria
- **THEN** a listagem conserva o recorte aprovado e o acesso direto não revela o evento

#### Scenario: Vazio e falha de consulta
- **WHEN** a consulta do mês termina sem itens ou falha em uma fonte necessária
- **THEN** A09 mostra o vazio apenas no primeiro caso e oferece nova tentativa em caso de falha

### Requirement: Aniversariantes do mês de todo o clube

A10 SHALL mostrar os aniversariantes do mês corrente em America/Sao_Paulo entre todos os atletas ativos do Siena. A API MUST expor de cada atleta apenas nome, dia e mês. A10 SHALL ordenar por dia e nome e destacar quem faz aniversário hoje pela mesma data civil.

#### Scenario: Aniversários entre categorias
- **WHEN** um atleta ativo abre A10 e há aniversariantes ativos de categorias diferentes, pendentes, recusados, membros da comissão e aniversariantes de outro mês
- **THEN** aparecem somente os nomes, dias e meses dos atletas ativos que fazem aniversário no mês atual, independentemente da categoria
- **AND** o destaque de hoje também usa somente esses dados

#### Scenario: Atualização do cadastro
- **WHEN** uma atleta corrige a data de nascimento em A22 de outro mês para o mês atual e A10 é reconsultada
- **THEN** a lista apresenta o novo dia e mês da atleta sem expor o ano do nascimento nem a idade

#### Scenario: Dia 29 de fevereiro
- **WHEN** fevereiro de um ano não bissexto tem uma atleta ativa nascida em 29 de fevereiro
- **THEN** A10 mantém 29 de fevereiro na lista do mês e não ativa para ela o destaque de hoje naquele ano

#### Scenario: Acesso sem aprovação e mês sem aniversários
- **WHEN** uma conta sem sessão válida ou sem papel de atleta ativo consulta a API, ou uma conta autorizada abre A10 em um mês sem aniversariantes
- **THEN** o acesso sem autorização é negado e a consulta autorizada exibe estado vazio próprio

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
