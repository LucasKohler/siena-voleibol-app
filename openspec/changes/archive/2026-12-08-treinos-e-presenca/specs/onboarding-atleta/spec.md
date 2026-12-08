# Spec Delta

## MODIFIED Requirements

### Requirement: Destino após a aprovação
O app SHALL encaminhar para `/inicio` quando um atleta ativo entra ou quando A06 consulta e confirma a aprovação. O destino é o mesmo para as quatro categorias. A transição confirmada para `active` em B02 SHALL gerar o aviso de boas-vindas e oferecer push às instalações que consentiram em receber a aprovação.

#### Scenario: Aprovação vista pelo atleta
- **WHEN** um atleta aprovado entra ou atualiza A06 com uma sessão ainda válida
- **THEN** o navegador vai para `/inicio`

#### Scenario: Primeira ativação confirmada em B02
- **WHEN** B02 aprova um cadastro ou libera um cadastro recusado e a decisão é gravada com sucesso
- **THEN** o atleta recebe um aviso de boas-vindas em A21 e cada instalação ainda elegível inscrita para aprovação recebe no máximo um push com destino à Home
- **AND** a aprovação e o aviso em A21 independem do consentimento para push e do resultado do envio

#### Scenario: Decisão sem ativação ou repetição
- **WHEN** B02 apenas recusa, reclassifica, confirma uma decisão que falha ou repete a mesma aprovação
- **THEN** não há novos avisos de boas-vindas nem disparos duplicados

## ADDED Requirements

### Requirement: Opt-in para aviso de aprovação em A06
A06 SHALL oferecer “Ativar notificações” ao titular autenticado que aguarda aprovação. O consentimento MUST ser vinculado ao dispositivo e ao aviso de aprovação. A inscrição SHALL funcionar durante `pending_approval` sem ampliar o acesso às demais rotas ou ações do atleta ativo.

#### Scenario: Ativação enquanto o cadastro está em análise
- **WHEN** um atleta pendente toca em “Ativar notificações”, concede permissão e a inscrição é gravada
- **THEN** A06 confirma a inscrição para a aprovação e as rotas reservadas a atletas ativos seguem protegidas
- **AND** essa ação não ativa automaticamente a preferência de lembretes de treino da conta
