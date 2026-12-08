# painel-administrativo Specification

## Purpose

Oferece ao administrador uma visão do clube por categoria e um caminho direto às pendências administrativas daquela categoria.

## Requirements

### Requirement: Painel e seletor fixo de categoria
B01 em `/admin` SHALL ser o destino principal do admin ativo e manter o seletor das quatro categorias visível no topo ao rolar. A seleção MUST persistir na mesma origem por conta e sincronizar entre as abas abertas da conta no mesmo navegador. A API MUST autorizar o painel para o admin ativo.

#### Scenario: Entrada e acesso entre papéis
- **WHEN** um admin ativo conclui o login
- **THEN** o app abre B01
- **AND** o seletor das quatro categorias continua acessível ao rolar o painel
- **AND** atletas e coaches não obtêm os dados do painel pela rota direta ou por consulta à API

#### Scenario: Seleção em outra aba
- **WHEN** o admin muda a categoria em uma aba e abre ou retorna a B01 ou B02 em outra aba do mesmo navegador
- **THEN** a segunda aba reflete a escolha e usa a categoria atual para as pendências
- **AND** uma segunda conta administrativa no mesmo navegador não herda a seleção

#### Scenario: Preferência inexistente ou inválida
- **WHEN** o painel é aberto sem preferência válida da conta
- **THEN** usa a primeira categoria do catálogo na ordem publicada

### Requirement: Badges e fila por categoria
O badge de cada categoria SHALL refletir o total de pendências daquela categoria. Na Change 3, esse total MUST incluir apenas cadastros de atleta em `pending_approval`. O atalho correspondente em B01 SHALL abrir B02 com a fila da categoria selecionada. A Change 6 SHALL adicionar os comprovantes em análise ao total.

#### Scenario: Cadastros contados nos recortes corretos
- **WHEN** há atletas ativos, pendentes e recusados em categorias diferentes
- **THEN** cada badge corresponde ao número de cadastros pendentes da própria categoria e zero não exibe badge
- **AND** o atalho abre a fila pendente da categoria selecionada

#### Scenario: Reclassificação e decisão atualizam os totais
- **WHEN** um cadastro pendente troca de categoria ou a análise é concluída em B02
- **THEN** após atualizar o painel os badges refletem a categoria e o estado gravados

#### Scenario: Contrato para o financeiro
- **WHEN** a composição recebe três cadastros pendentes e dois comprovantes em análise da categoria
- **THEN** o contrato do total resulta em cinco e mantém três como a contagem de cadastros que aponta para B02
