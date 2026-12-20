# verificacao-ponta-a-ponta Specification

## Purpose

Comprova de forma reproduzível que as jornadas do Siena funcionam com seus serviços integrados e preservam o comportamento e a apresentação aprovados.

## Requirements

### Requirement: Cobertura rastreável de telas e regras

A verificação SHALL mapear cada tela A01–A22 e B01–B08, cada estado significativo e cada cenário vigente do OpenSpec a uma evidência identificável. SHALL incluir as regras transversais sem tela própria. Cada entrada MUST indicar referência, papel, categoria quando aplicável, resultado esperado, forma de verificação e status. Uma entrada obrigatória ausente, pulada ou sem evidência MUST impedir o aceite.

#### Scenario: Inventário conferido para uma revisão
- **WHEN** a cobertura é verificada contra o inventário do planejamento, as 30 exportações e os cenários das specs vigentes com a Agenda integrada
- **THEN** cada tela e cenário tem um vínculo verificável e as 30 telas são alcançadas pelo navegador
- **AND** uma referência a teste inexistente, caso pulado ou evidência vencida é reportada como lacuna

### Requirement: Jornada real entre atleta e administração

As jornadas funcionais SHALL usar o navegador, o web em modo de produção, a API Go, PostgreSQL migrado e armazenamento compatível com S3 para comprovantes. Cada mutação relevante MUST demonstrar o resultado persistido após uma nova consulta. Fluxos compartilhados MUST demonstrar o efeito para cada participante, com sessões independentes.

#### Scenario: Presença refletida em duas sessões
- **WHEN** um admin agenda um treino em B03 e um atleta elegível registra ausência em A14
- **THEN** a ausência permanece após reabrir A13, altera os totais em B03 e a justificativa aparece somente na visão autorizada

#### Scenario: Comprovante real revisado
- **WHEN** um admin publica uma cobrança, o titular envia um arquivo válido e o admin abre e confirma o comprovante
- **THEN** os bytes lidos do armazenamento privado correspondem ao arquivo enviado, a decisão fica registrada e uma nova sessão do titular mostra a cobrança paga

#### Scenario: Atores e dados protegidos
- **WHEN** um visitante, atleta de outra categoria, titular incorreto ou papel sem a permissão tenta acessar um recurso protegido pela interface ou API
- **THEN** o resultado segue a regra do módulo, sem divulgar dados protegidos nem persistir a operação recusada

### Requirement: Massa completa, repetível e isolada

A execução SHALL usar dados sintéticos coerentes para as quatro categorias, papéis, estados, relações e históricos de todos os módulos. A preparação MUST permitir cenários povoados, vazios, inválidos e de limite sem dependência de ordem entre testes. A execução MUST usar banco, objetos e contas de teste e manter a preparação e a limpeza restritas à própria execução.

#### Scenario: Repetição e execução concorrente
- **WHEN** a suíte roda uma segunda vez ou duas execuções ocorrem em paralelo
- **THEN** cada cenário parte de dados equivalentes e nenhuma execução altera dados ou objetos da outra

#### Scenario: Mudança de data civil
- **WHEN** a suíte verifica os instantes antes, no limite e depois de um prazo ou virada de mês em America/Sao_Paulo
- **THEN** navegador, API e jobs observam a mesma referência temporal e as transições são reproduzíveis sem aguardar o relógio de parede

### Requirement: Fidelidade de apresentação e fluxo

Cada tela SHALL ter uma comparação móvel reproduzível com a exportação do Stitch e evidência dos seus estados significativos. A verificação MUST cobrir hierarquia, componentes, navegação, áreas de toque, feedback e acessibilidade do fluxo. Referências visuais MUST ter revisão e vínculo com a tela original, o design system e os desvios aprovados. Diferenças visuais inesperadas MUST falhar na execução.

#### Scenario: Comparação de tela e estados
- **WHEN** A12 é aberto com a mesma situação e conteúdo semântico definidos na referência e o titular copia o PIX
- **THEN** a comparação registra folha, valor, QR e ações, e o teste confirma conteúdo copiado, feedback visível, foco e retorno ao contexto

#### Scenario: Alteração no layout ou no destino
- **WHEN** a barra cobre o último item de uma lista, o toque abre a tela errada ou uma área visual diverge da referência revisada
- **THEN** o relatório identifica o estado e a divergência com evidência, sem promover a captura obtida à referência automaticamente

### Requirement: Evidência de integrações externas

A verificação SHALL identificar os limites de cada cenário automatizado e MUST exigir evidência em homologação para entrega e clique de Web Push no dispositivo real e entrada real com Google. O teste obrigatório de um PR SHALL poder verificar o contrato da aplicação de modo determinístico com serviços de teste nas fronteiras externas. Ele MUST identificar o provedor exercitado.

#### Scenario: Resultado de contrato e resultado real distintos
- **WHEN** o contrato de OAuth ou de Push passa com o serviço de teste mas falta a evidência correspondente do provedor real
- **THEN** o cenário de contrato aparece como aprovado e a homologação externa permanece pendente

### Requirement: Resultado reproduzível e auditável

A suíte SHALL rodar por comando documentado e no CI. O relatório MUST identificar revisão, caso, ambiente, navegador e resultado, e disponibilizar diagnóstico de falha sem material de autenticação ou dados privados. Falha de preparação, cenário obrigatório ausente, regressão funcional ou diferença visual inesperada MUST produzir resultado de falha no gate automatizado.

#### Scenario: Falha com diagnóstico
- **WHEN** a execução encontra indisponibilidade do ambiente, falha de asserção, instabilidade ou regressão visual
- **THEN** o relatório registra a situação, o gate obrigatório falha e o diagnóstico aponta a preparação ou o caso afetado

### Requirement: Entrega documentada de evidências ao solicitante

No encerramento da run de validação, a mensagem final ao solicitante SHALL incluir links diretos para um relatório navegável e um pacote de evidências baixável. O relatório MUST cobrir todos os fluxos, telas e cenários da matriz, com referência, passos, dados de teste, resultado esperado e observado e evidências vinculadas. Casos aprovados MUST conter provas do comportamento. Falhas, casos bloqueados ou não executados MUST aparecer com motivo e evidência disponível.

#### Scenario: Entrega com prova do fluxo aprovado
- **WHEN** a run termina com a jornada de cobrança aprovada
- **THEN** o solicitante recebe, na mensagem final, o relatório e o pacote e consegue localizar as provas da publicação, do envio, da revisão e do resultado persistido para o atleta
- **AND** o índice identifica a revisão testada e permite conferir a cobertura de todas as jornadas e das 30 telas

#### Scenario: Encerramento com cenário sem comprovação
- **WHEN** uma integração externa fica bloqueada ou um caso obrigatório falha ou não roda
- **THEN** o solicitante recebe o pacote disponível com o resultado e a causa daquele caso, e o aceite fica pendente
