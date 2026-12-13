# web-push Specification

## Purpose

Permite ao Siena entregar notificações a instalações que deram consentimento, com envio VAPID e navegação por rotas autorizadas do PWA.

## Requirements

### Requirement: Consentimento e inscrição por instalação
O app SHALL solicitar permissão apenas após ação explícita em A06 ou A22 e inscrever a instalação para a conta da sessão com a chave pública VAPID. A inscrição SHALL ser única para a combinação de destino e instalação, com um único titular por vez. O app MUST distinguir os estados de permissão, inscrição e preferência de conta.

#### Scenario: Dois dispositivos e novo opt-in no primeiro
- **WHEN** o mesmo atleta ativa push em dois dispositivos e repete a ativação no primeiro
- **THEN** há duas inscrições ativas e o primeiro dispositivo continua com uma só inscrição

#### Scenario: Conta compartilhada ou perda da inscrição
- **WHEN** o titular sai do app na instalação, a permissão local deixa de existir, ou outra conta usa a mesma instalação e ativa notificações
- **THEN** o app cancela ou reconcilia a inscrição afetada e a instalação deixa de receber novos envios da conta anterior após a desativação ou troca confirmada
- **AND** as inscrições dos demais dispositivos são preservadas

#### Scenario: Mutações sem autorização
- **WHEN** uma requisição tenta gerir inscrição de outra conta ou vem de uma origem inválida
- **THEN** a API rejeita o pedido e preserva as inscrições existentes

### Requirement: Ativação em navegador compatível
O app SHALL verificar suporte e estado do service worker antes de oferecer uma inscrição utilizável. Em iOS e iPadOS, o fluxo SHALL atender o PWA instalado na tela inicial a partir da versão 16.4. Quando o canal não pode ser ativado, o app MUST indicar o estado e manter o fluxo principal da tela disponível.

#### Scenario: PWA iOS instalado ou aberto na aba
- **WHEN** o atleta usa um iPhone com iOS 16.4+ no PWA instalado e toca para ativar, ou abre a tela na aba do navegador sem instalação
- **THEN** na instalação compatível o gesto aciona o fluxo de permissão, e na aba o app orienta instalar sem acionar o pedido indisponível

#### Scenario: Permissão negada, configuração ausente ou falha de inscrição
- **WHEN** a permissão é negada, o servidor não oferece configuração VAPID ou o registro falha
- **THEN** a interface informa o estado sem declarar o dispositivo inscrito e o usuário pode seguir com A06 ou A22

### Requirement: Entrega VAPID e inscrições inválidas
O servidor SHALL autenticar o envio com VAPID e limitar o payload à informação necessária. A configuração privada, os destinos completos e as chaves das inscrições MUST ficar fora das respostas de consulta e dos logs. Um destino expirado ou removido pelo serviço de push MUST deixar de receber novas tentativas.

#### Scenario: Inscrição removida e outros destinos válidos
- **WHEN** o serviço de push devolve 404 ou 410 para uma instalação e aceita o envio para outra do mesmo atleta
- **THEN** somente a inscrição inválida é desativada e a tentativa válida preserva seu resultado

#### Scenario: Resultado de envio desconhecido
- **WHEN** uma tentativa pode ter chegado ao provedor e a API perde a confirmação do resultado
- **THEN** o sistema registra a incerteza e evita reenviar automaticamente a mesma notificação à mesma inscrição

### Requirement: Recepção e clique no service worker
O service worker SHALL mostrar uma notificação visível e resolver seu clique para um destino interno permitido. O clique SHALL focar uma janela elegível ou abrir o destino, respeitando as guardas normais da aplicação. Os handlers MUST preservar as regras de cache e offline existentes.

#### Scenario: Clique em lembrete e boas-vindas
- **WHEN** a pessoa toca em um lembrete de treino com uma janela do PWA aberta, ou em boas-vindas com o PWA fechado
- **THEN** o app abre o treino referenciado em `/treino` ou a Home `/inicio`, respectivamente, sujeito às guardas normais

#### Scenario: Payload inválido ou destino externo
- **WHEN** chega um payload ausente, inválido ou com destino não permitido
- **THEN** o service worker trata a notificação sem navegar para uma origem externa nem expor dados privados

### Requirement: Push de etapas e convocações

O sistema SHALL enfileirar push de abertura, mudança relevante e cancelamento para os destinatários da categoria e de publicação para os convocados. No envio, MUST revalidar estado do atleta, categoria, pertinência do evento e preferência de liga e cobranças. O clique SHALL abrir a etapa correspondente em destino interno permitido, sujeito às guardas do app.

#### Scenario: Convocação e mudança de preferência
- **WHEN** a lista é publicada e um convocado desativa push de liga e cobranças antes do envio
- **THEN** a central preserva o aviso desse atleta, o push é suprimido para ele e nenhum atleta não convocado recebe push de publicação

#### Scenario: Clique em push de liga
- **WHEN** o PWA recebe um clique em push de liga com UUID válido
- **THEN** abre a etapa referenciada em Convocações com autorização de categoria.

### Requirement: Web Push de nova cobrança
Após persistir a cobrança, o financeiro SHALL acionar Web Push de nova cobrança apenas para as instalações ativas de seu titular com a preferência de liga e cobrança habilitada. O payload SHALL evitar valores e dados do comprovante. O clique SHALL abrir `/cobrancas` com as guardas normais do app.

#### Scenario: Entregar ao titular com opt-in
- **WHEN** uma cobrança é publicada para um atleta que habilitou liga e cobrança e tem duas instalações ativas
- **THEN** as duas inscrições ficam elegíveis ao aviso de nova cobrança e o clique abre A11

#### Scenario: Sem permissão ou sem entrega
- **WHEN** o atleta desativou a preferência, não tem inscrição válida ou o push falha
- **THEN** a cobrança persistida e o aviso de A21 continuam disponíveis ao titular
- **AND** sem preferência ou inscrição válida não há tentativa de envio
