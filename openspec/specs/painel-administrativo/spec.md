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
O badge de cada categoria SHALL somar os cadastros de atleta em `pending_approval` e as cobranças da própria categoria em `receipt_under_review`, uma vez por cobrança. A API SHALL expor `pending_receipts` e `pending_total`, que soma `pending_registrations` e `pending_receipts`. O atalho de cadastros em B01 SHALL abrir B02 com a fila da categoria selecionada e usar apenas `pending_registrations`.

#### Scenario: Cadastros contados nos recortes corretos
- **WHEN** há atletas ativos, pendentes e recusados em categorias diferentes e nenhum comprovante em análise
- **THEN** cada badge corresponde ao número de cadastros pendentes da própria categoria e zero não exibe badge
- **AND** o atalho abre a fila pendente da categoria selecionada

#### Scenario: Reclassificação e decisão atualizam os totais
- **WHEN** um cadastro pendente troca de categoria ou a análise é concluída em B02
- **THEN** após atualizar o painel os badges refletem a categoria e o estado gravados

#### Scenario: Contrato para o financeiro
- **WHEN** há três cadastros pendentes e duas cobranças em análise na categoria, uma delas com envios anteriores
- **THEN** a API devolve `pending_receipts` igual a dois e o badge mostra cinco
- **AND** a contagem de cadastros que aponta para B02 permanece em três

#### Scenario: Revisão atualiza a contagem
- **WHEN** um admin confirma ou recusa um comprovante em análise e o painel é atualizado
- **THEN** a cobrança deixa de compor `pending_receipts` e `pending_total` na sua categoria

### Requirement: Atalho de Agenda no painel administrativo

B01 e a navegação inferior do admin SHALL oferecer acesso a /admin/agenda. A gestão MUST carregar a categoria atual do seletor administrativo e usar essa categoria como audiência inicial ao abrir um novo evento pelo B08.

#### Scenario: Acesso à gestão e abertura de novo evento
- **WHEN** um admin seleciona Masculino Base em B01, abre a Agenda e aciona a criação de evento
- **THEN** a gestão mostra as ocorrências de Masculino Base e as de todas as categorias
- **AND** B08 inicia com Masculino Base selecionado e requer escolha explícita para publicar para todas as categorias
