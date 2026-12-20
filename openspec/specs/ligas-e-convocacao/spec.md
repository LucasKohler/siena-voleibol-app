# ligas-e-convocacao Specification

## Purpose

Permitir que o Siena publique etapas por categoria, recolha disponibilidade e divulgue uma lista oficial de atletas convocados.

## Requirements

### Requirement: Gerenciamento da etapa por categoria

O admin ativo SHALL criar etapa para uma categoria com liga, título, local, data e hora, prazo anterior ao evento, previsão de publicação entre prazo e evento e vagas por grupo. O servidor MUST validar categoria, datas e vagas e aplicar autorização em todas as mutações. O admin SHALL atualizar a logística e cancelar a etapa preservando histórico. Vagas e prazo só podem mudar enquanto a disponibilidade estiver aberta. A previsão pode mudar até publicar.

#### Scenario: Cadastro e autorização
- **WHEN** um admin envia uma etapa válida para a categoria selecionada, ou um atleta tenta a mesma operação
- **THEN** a primeira é aberta nessa categoria e a segunda é rejeitada sem gravar etapa

#### Scenario: Ajuste e cancelamento
- **WHEN** o admin muda o local de uma etapa publicada e depois a cancela
- **THEN** o local é atualizado com a lista preservada, e o cancelamento mantém o histórico e retira a etapa das projeções de abertas e da agenda

### Requirement: Prazo e disponibilidade

O atleta ativo SHALL consultar etapas da categoria da sessão e registrar ou alterar uma única resposta por etapa enquanto aberta e antes do prazo. O sistema MUST fechar automaticamente e impedir alterações desde o prazo mesmo se o job estiver atrasado. A interface SHALL mostrar A15 antes da resposta com prazo aberto e A17 após resposta ou encerramento, com previsão de publicação e opção de alterar apenas dentro do prazo.

#### Scenario: Revisão antes do prazo
- **WHEN** o atleta registra “Não posso” e depois altera para “Posso ir” antes do prazo
- **THEN** a leitura reflete a última resposta e A17 permite alterá-la enquanto houver prazo

#### Scenario: Fronteira do prazo e categoria
- **WHEN** chega uma alteração no instante do prazo antes de o job persistir o estado, ou uma tentativa de acesso de outra categoria
- **THEN** ambas são rejeitadas sem alterar a resposta e o encerramento é efetivo desde o prazo

### Requirement: Montagem e publicação atômica

B05 SHALL agrupar apenas atletas ativos disponíveis pela posição principal ou pela secundária quando a principal estiver vazia, com normalização das variantes do catálogo e grupo Sem posição para o restante. O admin SHALL ver o contador de vagas por grupo e publicar uma lista fixa após o prazo. O servidor MUST revalidar categoria, disponibilidade, grupo e vagas na mesma transação da publicação.

#### Scenario: Duas publicações concorrentes
- **WHEN** dois admins tentam publicar a mesma etapa encerrada
- **THEN** somente uma publicação vence, com lista e eventos consistentes

#### Scenario: Seleção inválida
- **WHEN** o pedido inclui um indisponível, atleta de outra categoria, seleção duplicada ou grupo acima das vagas
- **THEN** a publicação inteira é rejeitada sem gravar lista nem evento

### Requirement: Consulta da lista publicada

A lista publicada SHALL estar disponível em A16 para toda a categoria e SHALL identificar ao titular se ele foi convocado.

#### Scenario: Visualização de A16
- **WHEN** um convocado, um atleta não convocado da mesma categoria e um atleta de outra categoria consultam a lista
- **THEN** os dois primeiros veem a mesma lista com seu estado pessoal, e o terceiro não recebe os dados

### Requirement: Contrato de leitura para agenda

O módulo SHALL oferecer leitura das etapas não canceladas da categoria autorizada por intervalo, com identidade, liga, título, início e local.

#### Scenario: Leitura por categoria e data
- **WHEN** a agenda pede um intervalo com etapas elegíveis, canceladas e de categoria alheia
- **THEN** recebe só as elegíveis do recorte, sem respostas ou lista de atletas.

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
