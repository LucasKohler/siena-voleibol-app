# Spec Delta

## ADDED Requirements

### Requirement: Web Push de nova cobrança
Após persistir a cobrança, o financeiro SHALL acionar Web Push de nova cobrança apenas para as instalações ativas de seu titular com a preferência de liga e cobrança habilitada. O payload SHALL evitar valores e dados do comprovante. O clique SHALL abrir `/cobrancas` com as guardas normais do app.

#### Scenario: Entregar ao titular com opt-in
- **WHEN** uma cobrança é publicada para um atleta que habilitou liga e cobrança e tem duas instalações ativas
- **THEN** as duas inscrições ficam elegíveis ao aviso de nova cobrança e o clique abre A11

#### Scenario: Sem permissão ou sem entrega
- **WHEN** o atleta desativou a preferência, não tem inscrição válida ou o push falha
- **THEN** a cobrança persistida e o aviso de A21 continuam disponíveis ao titular
- **AND** sem preferência ou inscrição válida não há tentativa de envio
