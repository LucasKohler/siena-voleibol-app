# api-plataforma Specification

## Purpose

Define o processo HTTP da API do siena-app: como ele é configurado, como informa que está vivo e pronto, como responde erros, como registra requisições e como desliga.

## Requirements

### Requirement: Configuração por variáveis de ambiente
A API SHALL ler a configuração de variáveis de ambiente (endereço de escuta e URL do banco, no mínimo) e MUST recusar a partida, com código de saída diferente de 0 e mensagem que nomeia a variável, quando uma variável obrigatória faltar. A mensagem MUST NOT exibir o valor de variáveis com segredo.

#### Scenario: Variável obrigatória ausente
- **WHEN** a API é iniciada sem `DATABASE_URL`
- **THEN** o processo termina com código diferente de 0
- **AND** a saída de erro cita `DATABASE_URL`

#### Scenario: Endereço de escuta padrão
- **WHEN** a API é iniciada com `DATABASE_URL` definida e sem `API_ADDR`
- **THEN** a configuração carregada usa o endereço `:8080`

#### Scenario: Segredo não vaza no erro
- **WHEN** a `DATABASE_URL` contém usuário e senha e a configuração falha por outro motivo
- **THEN** nenhuma mensagem de erro ou log contém a senha

### Requirement: Liveness
A API SHALL responder `GET /api/healthz` com status 200 e corpo JSON `{"status":"ok"}` enquanto o processo estiver de pé, sem depender do banco.

#### Scenario: Processo vivo com banco fora do ar
- **WHEN** o banco está inacessível e o cliente chama `GET /api/healthz`
- **THEN** a resposta é 200 com `{"status":"ok"}` e `Content-Type: application/json`

### Requirement: Readiness
A API SHALL responder `GET /api/readyz` com 200 e `{"status":"ok"}` quando o banco responde e o esquema está na versão mais recente das migrações, e com 503 e o formato de erro padrão (código `not_ready`) caso contrário.

#### Scenario: Banco disponível e migrado
- **WHEN** o banco responde e todas as migrações foram aplicadas
- **THEN** `GET /api/readyz` retorna 200 com `{"status":"ok"}`

#### Scenario: Banco indisponível
- **WHEN** o banco não responde dentro de 2 segundos
- **THEN** `GET /api/readyz` retorna 503 com `error.code` igual a `not_ready`

#### Scenario: Migrações pendentes
- **WHEN** o banco responde mas há migração não aplicada
- **THEN** `GET /api/readyz` retorna 503 com `error.code` igual a `not_ready`

### Requirement: Formato de erro padronizado
Toda resposta de erro da API SHALL ter corpo JSON `{"error":{"code":"<snake_case>","message":"<texto em pt-BR>"}}` e `Content-Type: application/json`. Erros internos MUST NOT expor detalhes de implementação (stack, SQL, caminhos) no corpo.

#### Scenario: Rota inexistente
- **WHEN** o cliente chama `GET /api/nao-existe`
- **THEN** a resposta é 404 com `error.code` igual a `not_found`

#### Scenario: Método não permitido
- **WHEN** o cliente chama `POST /api/healthz`
- **THEN** a resposta é 405 com `error.code` igual a `method_not_allowed`

#### Scenario: Pânico em handler
- **WHEN** um handler entra em pânico durante a requisição
- **THEN** a resposta é 500 com `error.code` igual a `internal`
- **AND** o corpo não contém a mensagem do pânico
- **AND** o processo continua atendendo as próximas requisições

### Requirement: Identificador de requisição e log estruturado
A API SHALL atribuir um identificador a cada requisição, devolvê-lo no cabeçalho `X-Request-Id` (reaproveitando o valor recebido quando o cliente o envia) e registrar uma linha de log JSON por requisição com método, caminho, status, duração e esse identificador.

#### Scenario: Requisição sem identificador
- **WHEN** o cliente chama `GET /api/healthz` sem `X-Request-Id`
- **THEN** a resposta traz um `X-Request-Id` não vazio

#### Scenario: Requisição com identificador
- **WHEN** o cliente envia `X-Request-Id: abc-123`
- **THEN** a resposta traz `X-Request-Id: abc-123`
- **AND** a linha de log da requisição contém `abc-123`, o método, o caminho e o status

### Requirement: Desligamento gracioso
Ao receber sinal de término, a API SHALL parar de aceitar conexões novas, concluir as requisições em andamento por até 10 segundos e então encerrar com código 0.

#### Scenario: Requisição em andamento durante o desligamento
- **WHEN** o desligamento começa enquanto uma requisição de 1 segundo está em curso
- **THEN** essa requisição recebe a resposta completa
- **AND** o servidor encerra sem erro depois dela
