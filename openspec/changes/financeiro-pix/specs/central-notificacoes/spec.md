# Spec Delta

## ADDED Requirements

### Requirement: Aviso de nova cobrança
O financeiro SHALL publicar em A21 um aviso `charge_created` por cobrança criada, com o destinatário, a categoria e a referência da cobrança. O aviso SHALL abrir `/cobrancas` e manter o contrato de deduplicação, leitura e recorte da central.

#### Scenario: Aviso disponível mesmo com push desligado
- **WHEN** uma cobrança é publicada para um atleta sem Web Push habilitado
- **THEN** A21 mostra um aviso de nova cobrança ao titular que abre A11
- **AND** nenhuma outra conta recebe esse aviso

#### Scenario: Publicação repetida do aviso
- **WHEN** a publicação é repetida para a mesma cobrança e o mesmo destinatário
- **THEN** A21 continua com um único aviso e preserva seu estado de leitura
