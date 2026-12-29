# Spec Delta

## MODIFIED Requirements

### Requirement: Acompanhamento de respostas em B03
B03 SHALL apresentar contadores e listas de confirmados, ausentes e pendentes do mesmo treino na categoria selecionada. A visão de ausentes MUST incluir motivo e observação quando houver. Somente uma sessão de `admin` ativo pode consultar essa visão. Os dados SHALL ser revalidados com B03 visível e em uso, ao voltar para B03 e ao mudar treino ou categoria.

#### Scenario: Resposta atualiza a visão do admin
- **WHEN** um atleta elegível muda de `pending` para `absent` com justificativa e B03 revalida o treino
- **THEN** pendentes cai em um, ausentes sobe em um e a justificativa aparece somente na visão administrativa de ausentes

#### Scenario: Mudança de contexto com leitura em andamento
- **WHEN** o admin seleciona outra categoria enquanto a consulta anterior está em andamento
- **THEN** B03 mostra apenas os dados da nova seleção, inclusive quando a chamada anterior termina depois
