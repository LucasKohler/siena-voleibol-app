# Web Push de liga

## ADDED Requirements

### Requirement: Push de etapas e convocações

O sistema SHALL enfileirar push de abertura, mudança relevante e cancelamento para os destinatários da categoria e de publicação para os convocados. No envio, MUST revalidar estado do atleta, categoria, pertinência do evento e preferência de liga e cobranças. O clique SHALL abrir a etapa correspondente em destino interno permitido, sujeito às guardas do app.

#### Scenario: Convocação e mudança de preferência
- **WHEN** a lista é publicada e um convocado desativa push de liga e cobranças antes do envio
- **THEN** a central preserva o aviso desse atleta, o push é suprimido para ele e nenhum atleta não convocado recebe push de publicação

#### Scenario: Clique em push de liga
- **WHEN** o PWA recebe um clique em push de liga com UUID válido
- **THEN** abre a etapa referenciada em Convocações com autorização de categoria.
