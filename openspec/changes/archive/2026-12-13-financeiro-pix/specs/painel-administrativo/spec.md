# Spec Delta

## MODIFIED Requirements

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
