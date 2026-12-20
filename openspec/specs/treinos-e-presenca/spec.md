# treinos-e-presenca Specification

## Purpose

Organiza os treinos por categoria e permite ao atleta responder antes do início. Dá à administração os dados da sessão, as justificativas e os meios de lembrar quem ainda não respondeu.

## Requirements

### Requirement: Cadastro de sessões por categoria em B03
B03 SHALL permitir que um `admin` ativo crie e edite sessões na categoria selecionada. Cada sessão MUST ter título, início e local. Término e observações são opcionais. Se informado, o término MUST ser posterior ao início. A aplicação MUST interpretar e exibir os horários em `America/Sao_Paulo`.

#### Scenario: Cadastro e edição de treino avulso
- **WHEN** o admin cria um treino às 19h30 na categoria feminina base e depois edita o local
- **THEN** B03 mostra a edição no mesmo treino e A13 apresenta 19h30 e o local atualizado para atletas elegíveis dessa categoria

#### Scenario: Dados inválidos ou categoria trocada
- **WHEN** o término informado é anterior ou igual ao início, ou o ID a editar pertence a outra categoria que a selecionada
- **THEN** a API rejeita a operação sem alterar a sessão

### Requirement: Recorrência semanal opcional
No cadastro, B03 SHALL oferecer repetição semanal até uma data final inclusiva. O sistema MUST manter o dia da semana e o horário local definidos, gravar cada ocorrência como sessão própria e permitir editar uma ocorrência individualmente. O cadastro da série MUST ser atômico e tolerar repetição da mesma solicitação.

#### Scenario: Limite inclusivo da série
- **WHEN** o admin agenda um treino de quinta às 19h30 com término da série na segunda quinta
- **THEN** ficam disponíveis duas sessões com IDs distintos, ambas às 19h30, e editar o local de uma preserva o da outra

#### Scenario: Limite inválido, repetição ou falha
- **WHEN** a data final é anterior à primeira data, a gravação falha entre duas ocorrências ou uma requisição válida é reenviada com a mesma chave
- **THEN** respectivamente nenhum treino é gravado, a série inteira é revertida ou a série já gravada é devolvida sem novas sessões

### Requirement: Responder ao treino em A13 e A14
O atleta ativo SHALL consultar o treino da sua categoria e gravar a própria resposta enquanto o prazo estiver aberto. “Eu vou” MUST registrar `going` em um toque e exibir “Confirmado” e o toast “Alterar”. “Não vou” MUST abrir A14. Só o envio de motivo válido e observação opcional MUST registrar `absent`. Sem resposta, o atleta fica `pending`.

#### Scenario: Confirmação e desfazer
- **WHEN** o atleta toca em “Eu vou” e, depois da confirmação da API, toca em “Alterar” no toast dentro do prazo
- **THEN** a confirmação aparece antes do desfazer e a resposta volta a `pending` após a segunda confirmação da API
- **AND** ele pode escolher uma resposta novamente

#### Scenario: Justificativa, cancelamento e troca de resposta
- **WHEN** o atleta abre A14, fecha sem enviar ou tenta enviar sem motivo válido, e depois envia motivo válido com observação opcional
- **THEN** as primeiras ações preservam a resposta e a última registra `absent` e a justificativa
- **AND** mudar posteriormente para `going` dentro do prazo retira a justificativa da resposta atual

#### Scenario: Alteração concorrente e erro de gravação
- **WHEN** uma edição mais recente já foi gravada em outra aba e chega uma ação de desfazer do toast antigo, ou a gravação falha
- **THEN** o estado válido é preservado e a interface permite consultar a resposta atual ou tentar de novo conforme o erro

### Requirement: Prazo e titularidade da resposta
O servidor MUST aceitar resposta inicial, alteração e desfazer somente antes de `início − 3h`, com base no relógio do servidor e na sessão selecionada. MUST verificar a conta ativa, a categoria vigente e a titularidade em cada gravação. A interface SHALL mostrar o prazo e indicar seu encerramento.

#### Scenario: Último instante antes do fechamento
- **WHEN** o treino começa às 19h30 em São Paulo e o próprio atleta elegível tenta responder às 16h29min59s e alterar às 16h30
- **THEN** a primeira operação é aceita, a segunda é recusada e o estado gravado é preservado

#### Scenario: Atleta fora do recorte
- **WHEN** uma conta pendente ou um atleta de outra categoria tenta ler ou alterar o treino por ID, ou um atleta tenta responder por um colega
- **THEN** a API nega a operação sem divulgar a presença, a lista ou as justificativas e sem gravar alterações

### Requirement: Distribuição e lista de confirmados em A13
A13 SHALL mostrar, para o treino selecionado, os totais de `going`, `absent` e `pending` e suas proporções sobre o total de atletas ativos elegíveis da categoria. Atletas ativos dessa categoria SHALL poder abrir a lista nominal de `going`. A resposta de A13 MUST omitir a identidade e a justificativa das ausências de terceiros.

#### Scenario: Denominador e seleção do treino
- **WHEN** o treino selecionado tem 10 elegíveis, 6 confirmados, 1 ausente e 3 sem resposta, e o atleta seleciona outro treino
- **THEN** a primeira distribuição apresenta 60%, 10% e 30%, a lista exibe somente os 6 confirmados e a nova seleção usa os dados da própria sessão

#### Scenario: Sem treino ou sem elegíveis
- **WHEN** a categoria não tem treino disponível ou o treino consultado tem zero elegíveis
- **THEN** a tela exibe o estado vazio correspondente ou os totais zerados, sem divisão por zero ou dados fictícios

### Requirement: Acompanhamento de respostas em B03
B03 SHALL apresentar contadores e listas de confirmados, ausentes e pendentes do mesmo treino na categoria selecionada. A visão de ausentes MUST incluir motivo e observação quando houver. Somente uma sessão de `admin` ativo pode consultar essa visão. Os dados SHALL ser revalidados com B03 aberta e ao mudar treino ou categoria.

#### Scenario: Resposta atualiza a visão do admin
- **WHEN** um atleta elegível muda de `pending` para `absent` com justificativa e B03 revalida o treino
- **THEN** pendentes cai em um, ausentes sobe em um e a justificativa aparece somente na visão administrativa de ausentes

#### Scenario: Mudança de contexto com leitura em andamento
- **WHEN** o admin seleciona outra categoria enquanto a consulta anterior está em andamento
- **THEN** B03 mostra apenas os dados da nova seleção, inclusive quando a chamada anterior termina depois

### Requirement: Lembretes automáticos de 24h e 5h
O sistema SHALL disparar os lembretes a partir de 24h e 5h antes do início, para atletas ativos da categoria que ainda estão `pending`. A entrega push MUST considerar a preferência de treinos e as inscrições elegíveis. Cada etapa MUST gerar no máximo um aviso por atleta e um envio por inscrição. Um lembrete vencido MUST deixar de ser acionável quando o prazo de resposta fecha.

#### Scenario: Horários e elegibilidade
- **WHEN** o treino começa na quinta às 19h30 em São Paulo e há atletas confirmados, ausentes e pendentes, com e sem opt-in
- **THEN** o job considera a quarta às 19h30 e a quinta às 14h30, avalia os pendentes de novo em cada etapa e oferece push somente a inscrições elegíveis com opt-in
- **AND** a resposta continua aberta até a quinta às 16h30

#### Scenario: Execução repetida, concorrência ou retomada
- **WHEN** a mesma janela é processada mais de uma vez ou simultaneamente por réplicas, ou a API retorna após o encerramento do prazo
- **THEN** não há novos disparos para a mesma etapa já processada e nenhum lembrete de resposta é iniciado depois do fechamento

### Requirement: Disparo manual em B03
B03 SHALL oferecer até um disparo manual de push por treino, dentro do prazo de resposta, somente para atletas pendentes da categoria com preferência de treino ativada e inscrição elegível. O sistema MUST registrar o disparo de forma atômica e informar quantos atletas tiveram envio programado.

#### Scenario: Dois pedidos de disparo manual
- **WHEN** dois admins pedem em paralelo o lembrete do mesmo treino com destinatários elegíveis, ou a mesma ação é repetida
- **THEN** só um disparo é registrado e cada inscrição recebe no máximo um envio manual

#### Scenario: Sem destinatários ou fora do prazo
- **WHEN** não há inscrição elegível para os pendentes ou o prazo de resposta já fechou
- **THEN** B03 informa o motivo sem disparar push e uma tentativa sem destinatários não consome o limite

### Requirement: Fidelidade visual de Treino e Ausência (A13, A14 e B03)
A tela de Treino (`A13`) SHALL exibir a faixa semanal completa de 7 dias sem corte em viewport `390x844`; a folha de justificativa (`A14`) SHALL seguir a altura e composição do Stitch preservando o aviso à comissão; a gestão administrativa (`B03`) SHALL exibir a faixa horizontal sem corte e campos `dd/mm/aaaa` / `HHhMM`.

#### Scenario: Faixa semanal de 7 dias em A13
- **WHEN** o atleta abre `/treino` em viewport mobile (`390x844`)
- **THEN** a faixa semanal exibe os 7 dias completos da semana sem corte horizontal

#### Scenario: Folha de justificativa fiel ao Stitch em A14
- **WHEN** o atleta seleciona "Não vou" para justificar ausência
- **THEN** a bottom sheet abre com a composição e altura do Stitch preservando o aviso de visibilidade restrita à comissão técnica

#### Scenario: Faixa horizontal sem corte em B03
- **WHEN** o administrador abre `/admin/treinos` em viewport mobile (`390x844`)
- **THEN** os controles horizontais e indicadores de resposta de presença ficam totalmente legíveis sem corte lateral
