# gestao-de-cadastros Specification

## Purpose

Define a fila de cadastros do Siena, as decisões administrativas sobre o acesso dos atletas e a criação da primeira conta administrativa.

## Requirements

### Requirement: Fila administrativa B02
B02 SHALL mostrar ao `admin` ativo os cadastros pendentes, os dados necessários à análise e a categoria declarada. A tela MUST oferecer aprovação, alteração de categoria e recusa, com motivo opcional. O `coach` SHALL ficar sem acesso a essas ações.

#### Scenario: Novo cadastro na fila
- **WHEN** um atleta conclui A05 e um `admin` ativo abre B02
- **THEN** a fila inclui o novo cadastro com sua categoria declarada e as ações de revisão

#### Scenario: Tentativa do coach em B02
- **WHEN** um `coach` chama diretamente uma operação de cadastro administrativo
- **THEN** a API responde 403 e mantém a solicitação intacta

### Requirement: Aprovação e reclassificação de cadastro pendente
O `admin` SHALL poder aprovar um cadastro pendente para torná-lo `active`, ou trocar sua categoria por outra válida e mantê-lo `pending_approval`. O sistema MUST aplicar a decisão à categoria e ao estado revisados pelo administrador e rejeitar decisões sobre uma revisão desatualizada.

#### Scenario: Aprovação com a categoria revisada
- **WHEN** o `admin` aprova um cadastro pendente com os dados da revisão atual
- **THEN** o cadastro passa a `active`, mantém a categoria revisada e sai da fila de pendências

#### Scenario: Reclassificação antes da aprovação
- **WHEN** o `admin` troca a categoria de um cadastro pendente pela escolhida no catálogo
- **THEN** o cadastro fica pendente com a nova categoria e as sessões anteriores deixam de autorizar chamadas protegidas

#### Scenario: Decisão desatualizada ou duplicada
- **WHEN** o cadastro muda desde a abertura da ficha ou já recebeu uma decisão incompatível
- **THEN** a API retorna 409 sem sobrescrever a decisão, e B02 pede a atualização da ficha antes de tentar de novo

### Requirement: Recusa e liberação de conta
A recusa SHALL mover o cadastro para `rejected`, retirá-lo da fila de pendências e revogar suas sessões. Uma conta recusada MUST continuar bloqueada até que um `admin` ativo a libere explicitamente. A liberação SHALL aprovar a conta na categoria confirmada pelo `admin`, com acesso em uma nova sessão.

#### Scenario: Recusa mantém a conta bloqueada
- **WHEN** o `admin` recusa um cadastro e o titular tenta entrar novamente com credenciais válidas ou com Google
- **THEN** o app informa a situação e orienta procurar o `admin`, sem iniciar uma sessão autenticada nem liberar um novo cadastro para a mesma identidade

#### Scenario: Liberação pelo admin
- **WHEN** um `admin` ativo confirma a categoria e libera uma conta recusada em B02
- **THEN** a conta fica `active` e o titular pode entrar novamente e seguir a `/inicio`

### Requirement: Seed do primeiro administrador
Uma operação explícita de seed SHALL criar a primeira conta `admin` ativa com credenciais fornecidas ao ambiente de execução e senha armazenada como hash. Reexecutar a operação MUST preservar contas, papéis e senhas existentes, inclusive quando já existir um `admin`.

#### Scenario: Primeira execução após migrar
- **WHEN** o seed recebe dados válidos em um banco migrado sem administrador
- **THEN** cria uma conta `admin` ativa e essa conta pode entrar e acessar B02

#### Scenario: Reexecução ou conflito com conta existente
- **WHEN** o seed roda novamente ou recebe o identificador de uma conta que já existe
- **THEN** o seed não duplica contas, não muda papéis e não redefine senhas existentes

### Requirement: Filtro da fila pendente por categoria
B02 SHALL usar a categoria compartilhada do painel para mostrar a fila pendente ao navegar a partir de B01. A API SHALL aceitar filtro opcional restrito ao catálogo e preservar a consulta de pendentes sem filtro. O recorte da fila pendente MUST preservar as ações e a área de gestão de contas.

#### Scenario: Abertura com filtro e consulta sem filtro
- **WHEN** o admin abre a fila por B01 com uma categoria selecionada e consulta a API também sem filtro
- **THEN** a fila da tela contém apenas os pendentes da categoria e a consulta sem filtro continua devolvendo todos os pendentes

#### Scenario: Filtro inválido ou fila de recusados
- **WHEN** o cliente pede um filtro de categoria desconhecido para os pendentes ou o admin abre a gestão de recusados
- **THEN** o filtro inválido recebe 422 e a gestão continua permitindo localizar contas recusadas e fazer recuperação conforme as permissões existentes
