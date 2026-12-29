# Spec Delta

## Purpose

Define quando a API executa trabalho sem um pedido direto do usuário (lembretes, fechamento de etapas, fila de push, vencimentos e limpezas), de modo que cada tarefa aconteça na hora certa e o banco fique sem consultas quando não há nada a fazer.

## ADDED Requirements

### Requirement: Execução no instante devido
A API SHALL executar os lembretes automáticos de treino e o encerramento da disponibilidade de etapas no instante em que cada um se torna devido, com tolerância de até 5 segundos quando a API e o banco estão disponíveis. Criar, editar ou cancelar um treino ou uma etapa MUST atualizar o próximo instante sem reiniciar a API.

#### Scenario: Lembrete na hora
- **WHEN** existe um treino futuro com atletas pendentes e chega o instante de 24h ou de 5h antes do início
- **THEN** a fase correspondente é processada em até 5 segundos

#### Scenario: Prazo de etapa atingido
- **WHEN** chega o prazo de disponibilidade de uma etapa aberta
- **THEN** a etapa é encerrada em até 5 segundos e a sua revisão sobe uma única vez

#### Scenario: Prazo antecipado por edição
- **WHEN** a API aguarda um prazo distante e o admin muda a etapa ou o treino para um instante mais próximo
- **THEN** a API passa a considerar o novo instante, sem esperar o anterior

### Requirement: Processamento logo após uma gravação
Depois de cada gravação concluída com sucesso pela API, o sistema SHALL processar a fila de push e as transições já devidas, sem atrasar a resposta ao usuário. Gravações simultâneas MAY ser atendidas por um único processamento, desde que ele comece depois da última delas.

#### Scenario: Push de aprovação
- **WHEN** o admin aprova um cadastro com inscrição de push elegível
- **THEN** o envio começa em até 5 segundos e a resposta da aprovação não espera por ele

#### Scenario: Gravação durante um processamento
- **WHEN** uma gravação cria um item na fila enquanto outro processamento está em andamento
- **THEN** um novo processamento acontece em seguida e o item não fica à espera da próxima tarefa agendada

#### Scenario: Recusa de comprovante depois do vencimento
- **WHEN** o admin recusa o comprovante de uma cobrança cujo vencimento já passou
- **THEN** a cobrança reaberta passa para Atrasada em até 5 segundos

#### Scenario: Pedido rejeitado ou de leitura
- **WHEN** a API responde a uma leitura ou rejeita uma gravação
- **THEN** nenhum processamento é disparado por esse pedido

### Requirement: Rotina diária
A API SHALL executar, ao iniciar e uma vez por dia nos primeiros 5 minutos após a meia-noite de America/Sao_Paulo, a passagem das cobranças vencidas para Atrasada, a remoção dos comprovantes fora da guarda e a limpeza das sessões vencidas. A falha de uma dessas tarefas MUST NOT impedir as outras.

#### Scenario: Virada do dia
- **WHEN** termina em São Paulo o dia do vencimento de uma cobrança Em aberto, sem ninguém usar o app
- **THEN** a cobrança passa para Atrasada nos primeiros 5 minutos do dia seguinte

#### Scenario: Armazenamento de arquivos fora do ar
- **WHEN** a remoção de comprovantes falha na rotina diária
- **THEN** cobranças e sessões são processadas normalmente e a remoção é tentada de novo na próxima rotina, sem consultas repetidas ao banco nesse intervalo

### Requirement: Silêncio quando não há trabalho
Sem pedidos dos usuários e sem tarefa devida, a API MUST NOT consultar o banco por conta própria.

#### Scenario: Período ocioso
- **WHEN** a API termina um processamento, a fila está vazia e a próxima tarefa é daqui a várias horas
- **THEN** nenhuma consulta ao banco é feita pelas tarefas de fundo até essa hora

### Requirement: Desligamento sem uso
A API SHALL informar, em uma rota fora de `/api/` e sem consultar o banco, se há trabalho em andamento e o próximo instante em que precisa estar ligada. A hospedagem MAY desligar a API quando ela está parada e MUST religá-la a tempo desse instante ou no primeiro pedido, o que vier antes.

#### Scenario: Lembrete com a API desligada
- **WHEN** ninguém usa o app e o próximo lembrete é daqui a várias horas
- **THEN** a API pode ser desligada, e é religada antes desse instante para o lembrete sair na hora

#### Scenario: Pedido com a API desligada
- **WHEN** alguém abre o app com a API desligada
- **THEN** ela é religada e o pedido é atendido, sem erro para o usuário

#### Scenario: Visitante sem sessão
- **WHEN** chega um pedido sem sessão a uma rota que exige entrada
- **THEN** a resposta é 401 sem religar a API nem acordar o banco

### Requirement: Cópia diária do banco
Com um bucket de backup configurado, a rotina diária SHALL guardar no máximo uma cópia do banco por dia, sem as sessões, e apagar as que têm mais de 30 dias somente depois de gravar uma nova. A falha da cópia MUST NOT impedir as outras tarefas.

#### Scenario: Cópia falha
- **WHEN** a cópia ou o envio falha
- **THEN** nenhuma cópia existente é apagada, nenhuma incompleta é guardada e a falha fica no log

### Requirement: Recuperação de falhas e reinícios
Se o banco estiver indisponível, a API SHALL tentar de novo em intervalos crescentes, de 1 até no máximo 15 minutos, sem encerrar o processo. Ao iniciar, SHALL processar o que ficou devido enquanto esteve parada. Reinício, repetição ou mais de uma réplica MUST NOT duplicar aviso, envio ou transição.

#### Scenario: Banco volta depois de uma falha
- **WHEN** um processamento falha porque o banco está indisponível e depois o banco volta
- **THEN** a API retoma o trabalho em até 15 minutos sem reinício manual

#### Scenario: API parada durante um prazo
- **WHEN** a API fica fora do ar durante o prazo de uma etapa e volta depois
- **THEN** a etapa é encerrada ao iniciar, uma única vez

#### Scenario: Envio interrompido
- **WHEN** a API cai no meio de um envio de push e volta em seguida
- **THEN** o item é marcado como indeterminado depois de 5 minutos e não é reenviado
