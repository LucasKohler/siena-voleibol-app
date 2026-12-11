# Central de avisos de liga

## ADDED Requirements

### Requirement: Avisos de etapas e convocações

A21 SHALL receber abertura, mudança de data, horário ou local e cancelamento para a categoria da etapa, e publicação para os convocados. O sistema MUST persistir cada evento uma vez por destinatário, com navegação interna para a etapa e leitura independente da preferência de push.

#### Scenario: Preferência desligada e repetição
- **WHEN** a mesma alteração de data é processada novamente para um destinatário com push desativado
- **THEN** permanece um único aviso daquela alteração em A21, apontando para a etapa, sem push.
