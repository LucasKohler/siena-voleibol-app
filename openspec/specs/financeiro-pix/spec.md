# financeiro-pix Specification

## Purpose

Define como o Siena publica cobranças e acompanha pagamentos PIX com envio, guarda e revisão manual de comprovantes.

## Requirements

### Requirement: Publicação de cobranças

B07 SHALL permitir ao admin autorizado criar cobranças para todos os atletas ativos de uma categoria ou para atletas ativos selecionados nela, com valor positivo em centavos e vencimento. Cada cobrança SHALL pertencer a um destinatário. A publicação SHALL usar o título, o valor e o vencimento informados em B07.

#### Scenario: Publicar para a categoria

- **WHEN** o admin publica uma cobrança válida para uma categoria sob sua gestão
- **THEN** cada atleta ativo daquela categoria recebe uma cobrança Em aberto com os dados publicados

#### Scenario: Restringir seleção e gravação parcial

- **WHEN** uma seleção inclui atleta inelegível ou uma gravação do lote falha
- **THEN** o sistema não publica o lote nem gera aviso de nova cobrança

#### Scenario: Publicar para atletas selecionados

- **WHEN** um admin publica uma cobrança válida para alguns atletas ativos da categoria
- **THEN** somente os selecionados recebem a cobrança com o valor exato em centavos e o vencimento informado

### Requirement: Consulta da cobrança e pagamento PIX

A11 SHALL listar as cobranças do atleta autenticado. A12 SHALL destacar o valor e disponibilizar o código único configurado em `ClubSettings.pixCopyPaste` em texto copiável e QR Code. Apenas admin SHALL poder alterar a configuração compartilhada do clube pelo B06.

#### Scenario: Copiar código fixo

- **GIVEN** que o clube tem PIX configurado e o atleta possui cobrança apta a pagamento
- **WHEN** o atleta abre A12 e copia o código com sucesso
- **THEN** o QR Code codifica exatamente o conteúdo copiado
- **AND** a interface exibe toast e anima o ícone da ação para um check

#### Scenario: Editar PIX do clube

- **WHEN** um admin autorizado salva um novo código na configuração do B06
- **THEN** as próximas consultas de A12 recebem o mesmo código atualizado em todas as cobranças aptas a pagamento

#### Scenario: Bloquear edição do PIX por outros papéis

- **WHEN** um atleta ou integrante da equipe técnica tenta alterar o PIX diretamente pela API
- **THEN** a alteração é rejeitada e o código em uso é preservado

#### Scenario: Consultar cobranças próprias

- **WHEN** o atleta abre A11
- **THEN** a lista contém somente cobranças do atleta autenticado no recorte da categoria aprovada

#### Scenario: PIX ainda não configurado

- **WHEN** o atleta abre A12 antes de o admin cadastrar o código do clube
- **THEN** o app informa a indisponibilidade do código e o valor continua visível

### Requirement: Envio de comprovante

O sistema SHALL aceitar PDF, JPEG e PNG de até 10 MB por arquivo para cobranças Em aberto ou Atrasadas do próprio atleta. O arquivo SHALL ser armazenado no bucket S3 privado `comprovantes`. A cobrança SHALL passar para `receipt_under_review` após armazenamento e vínculo bem-sucedidos.

#### Scenario: Enviar arquivo válido

- **WHEN** o atleta envia um comprovante válido para sua cobrança Em aberto ou Atrasada
- **THEN** a interface mostra imediatamente a cobrança em análise após a resposta de sucesso
- **AND** o envio entra na fila B06 da categoria

#### Scenario: Rejeitar envio inválido ou interrompido

- **WHEN** o tipo real é proibido, o limite é excedido, a cobrança está em estado incompatível ou a gravação falha
- **THEN** o envio não gera nova entrada em análise nem muda o estado da cobrança

#### Scenario: Concorrência entre envios

- **WHEN** dois envios concorrem pela mesma cobrança
- **THEN** somente um comprovante se torna o envio em análise

### Requirement: Acesso e guarda de comprovantes

O sistema SHALL autorizar leitura do arquivo ao atleta que o enviou e aos admins com acesso à categoria da cobrança, enquanto o arquivo estiver guardado. A autorização SHALL anteceder a emissão de uma autorização temporária de leitura. A guarda SHALL ser de 90 dias a partir de cada envio, estendida até a decisão administrativa se o comprovante ainda estiver em análise.

#### Scenario: Acesso autorizado ao envio

- **WHEN** o autor do envio ou um admin autorizado para a categoria solicita um arquivo guardado
- **THEN** recebe uma URL de leitura temporária para aquele arquivo

#### Scenario: Acesso fora do escopo

- **WHEN** outro atleta, um admin de outra categoria ou um integrante da equipe sem permissão administrativa pede o arquivo
- **THEN** o sistema não emite URL de leitura

#### Scenario: Expirar o arquivo sem apagar a revisão

- **WHEN** o envio tem pelo menos 90 dias e já foi revisado
- **THEN** o sistema remove o arquivo da guarda operacional
- **AND** preserva o resultado da revisão, seu autor e horário, e o estado da cobrança

#### Scenario: Preservar arquivo que ainda aguarda revisão

- **WHEN** um envio chega a 90 dias ainda em análise
- **THEN** o arquivo segue disponível aos usuários autorizados até a decisão administrativa

### Requirement: Revisão manual de comprovantes

B06 SHALL listar comprovantes em análise no escopo do admin. Após conferência no extrato, B06 SHALL oferecer as ações Confirmar PIX e Recusar. Cada ação SHALL registrar `reviewedBy` e `reviewedAt` no comprovante analisado.

#### Scenario: Confirmar pagamento

- **WHEN** o admin confirma um comprovante em análise
- **THEN** a cobrança passa a Paga e a revisão fica registrada
- **AND** o comprovante sai da fila

#### Scenario: Recusar e reenviar

- **WHEN** o admin recusa um comprovante em análise
- **THEN** a cobrança volta para Em aberto, sai da fila e permite novo envio
- **AND** a revisão anterior permanece registrada se o atleta enviar outro arquivo

#### Scenario: Ações conflitantes

- **WHEN** dois admins tentam revisar o mesmo comprovante em análise com decisões concorrentes
- **THEN** somente a primeira decisão válida altera a cobrança e registra a revisão daquele envio

#### Scenario: Revisão de comprovante substituído

- **WHEN** uma ação de revisão referencia um comprovante recusado e um novo envio da mesma cobrança já está em análise
- **THEN** o sistema rejeita a ação e mantém o novo envio em análise

### Requirement: Atraso, cancelamento e imutabilidade

O sistema SHALL passar cobranças Em aberto para Atrasadas após o fim do dia de vencimento no fuso do clube. O admin autorizado SHALL poder cancelar cobranças Em aberto ou Atrasadas com motivo. Valor e vencimento SHALL permanecer fixos após a criação. O estado SHALL mudar exclusivamente pelas ações de criação, vencimento, envio, confirmação, recusa e cancelamento previstas nesta spec.

#### Scenario: Vencer sem perder a opção de enviar

- **WHEN** passa o dia do vencimento de uma cobrança Em aberto em America/Sao_Paulo e o sistema processa vencimentos
- **THEN** a cobrança passa para Atrasada e continua apta a receber comprovante

#### Scenario: Reclassificar um vencimento após recusa

- **WHEN** o admin recusa um comprovante depois do vencimento e o sistema processa vencimentos novamente
- **THEN** a cobrança reaberta passa para Atrasada e continua apta a receber outro comprovante

#### Scenario: Cancelar uma cobrança

- **WHEN** o admin autorizado cancela com motivo uma cobrança Em aberto ou Atrasada
- **THEN** a cobrança fica Cancelada com motivo, autor e horário registrados
- **AND** permanece consultável no histórico, sai das pendências e deixa de aceitar pagamento pelo fluxo do aplicativo

#### Scenario: Corrigir valor ou vencimento

- **WHEN** o admin precisa corrigir valor ou vencimento de uma cobrança elegível para cancelamento
- **THEN** pode cancelar a original e publicar outra com os valores corrigidos

#### Scenario: Bloquear transição incompatível

- **WHEN** uma operação solicita confirmar ou recusar fora da análise, cancelar durante análise ou após pagamento, ou editar valor ou vencimento
- **THEN** a operação é rejeitada e os dados persistidos são preservados

### Requirement: Fidelidade visual de Cobranças e pagamento PIX em folha (A11 e A12)
A tela Cobranças (`A11`) SHALL exibir escudo no cabeçalho, total em aberto com botão "Pagar tudo" e bloco copiável da chave PIX do clube. Ao pagar uma cobrança (`A12`), o fluxo SHALL abrir em bottom sheet sobre Cobranças (mantendo `/cobrancas/[id]` funcional), com QR code exibindo escudo central, código copiável legível e estado explícito sem código.

#### Scenario: Resumo em aberto e chave PIX em A11
- **WHEN** o atleta abre `/cobrancas` com cobranças em aberto e chave PIX configurada
- **THEN** a tela mostra o escudo no cabeçalho, o total em aberto com ação "Pagar tudo" e o bloco copiável da chave PIX do clube

#### Scenario: Pagamento PIX em bottom sheet com QR e escudo
- **WHEN** o atleta aciona pagar uma cobrança em `/cobrancas`
- **THEN** um bottom sheet (`A12`) abre sobre a lista com QR code exibindo o escudo central, código copia e cola legível e acesso ao envio de comprovante

### Requirement: Fidelidade visual do Financeiro administrativo (B06 e B07)
A gestão financeira (`B06`) SHALL priorizar no topo o resumo mensal da categoria (recebido, em aberto, pendentes de revisão) antes da configuração secundária do PIX. A tela de nova cobrança (`B07`) SHALL manter repetição mensal e prévia do lançamento visíveis conforme o Stitch, com vencimento em formato `dd/mm/aaaa`.

#### Scenario: Resumo mensal no topo de B06
- **WHEN** o administrador abre `/admin/financeiro`
- **THEN** o topo da página apresenta os indicadores de resumo mensal da categoria selecionada antes da configuração da chave PIX

#### Scenario: Repetição e prévia visíveis em B07
- **WHEN** o administrador abre `/admin/financeiro/nova-cobranca`
- **THEN** os controles de repetição e o bloco de prévia do lançamento aparecem visíveis com o layout do Stitch e campo de vencimento em `dd/mm/aaaa`
