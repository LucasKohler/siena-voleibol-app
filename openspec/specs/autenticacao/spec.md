# autenticacao Specification

## Purpose

Define como contas do Siena entram, recuperam o acesso e têm suas permissões e sessões verificadas pelo servidor.

## Requirements

### Requirement: Credenciais locais e política de senha
O app SHALL aceitar e-mail ou telefone cadastrado com senha em A02. Para criar ou redefinir uma senha, cliente e API MUST exigir pelo menos nove caracteres, uma letra maiúscula, um número e um símbolo. O servidor MUST armazenar somente o hash da senha.

#### Scenario: Entrada por e-mail ou telefone
- **WHEN** uma conta local ativa fornece seu e-mail ou telefone cadastrado e a senha correta
- **THEN** o servidor autentica a mesma conta e inicia uma sessão

#### Scenario: Identificador desconhecido ou senha incorreta
- **WHEN** o identificador é desconhecido ou a senha está incorreta
- **THEN** A02 mostra a mesma mensagem genérica e a API responde 401 sem identificar a causa

#### Scenario: Critério de senha não atendido
- **WHEN** a senha enviada em A03 ou A20 falha em qualquer um dos quatro critérios
- **THEN** a tela aponta o critério e a API rejeita a submissão direta sem gravar a senha

### Requirement: Limite de tentativas com recuperação automática
A API SHALL pausar o login por senha por um minuto ao registrar a décima falha da conta em quinze minutos. Se a primeira tentativa após a pausa falhar, a próxima espera SHALL dobrar até o teto de quinze minutos. A pausa expira sozinha. Uma entrada com senha válida MUST zerar o contador, e tentativas durante a pausa MUST manter o prazo.

#### Scenario: Limite compartilhado entre identificadores da conta
- **WHEN** nove falhas recentes usam o telefone de uma conta e a décima usa o e-mail da mesma conta
- **THEN** a API retorna 429 com `Retry-After` e pausa o login por senha da conta por um minuto

#### Scenario: Nova tentativa depois da pausa
- **WHEN** a primeira tentativa após a pausa de um minuto falha
- **THEN** a API aplica dois minutos de espera, limitada a quinze minutos nas reincidências

#### Scenario: Tentativa durante a pausa
- **WHEN** uma requisição chega antes do fim da pausa
- **THEN** a API retorna 429 com o tempo restante e mantém a data de liberação

#### Scenario: Contador volta a zero
- **WHEN** a pausa expira e a conta entra com a senha válida
- **THEN** uma próxima falha começa uma nova contagem

#### Scenario: Falhas concorrentes e janela de observação
- **WHEN** duas requisições falham em paralelo e a conta tem oito falhas na janela, além de falhas anteriores a ela
- **THEN** as duas falhas recentes são registradas uma vez cada e a pausa começa na décima falha da janela

### Requirement: Entrada com Google
O app SHALL oferecer entrada com Google em A01, A02 e A03. A API MUST validar a resposta do fluxo Google e o ID token antes de autenticar a conta pelo identificador estável do provedor. Um e-mail coincidente MUST ser insuficiente para vincular automaticamente uma conta preexistente.

#### Scenario: Primeiro acesso com Google
- **WHEN** o fluxo Google válido identifica uma conta sem cadastro anterior
- **THEN** o app pré-preenche os dados disponíveis e encaminha o atleta a A04 com um cadastro em andamento

#### Scenario: Conta Google já cadastrada
- **WHEN** o Google autentica uma identidade já vinculada
- **THEN** o app usa o cadastro associado e aplica a regra de acesso do seu status

#### Scenario: Resposta inválida ou identidade em conflito
- **WHEN** a resposta não pertence ao fluxo iniciado, o ID token falha na validação ou o e-mail pertence a outra conta
- **THEN** o app orienta a voltar ao login e não cria sessão autenticada nem altera vínculos

### Requirement: Sessão revogável e proteção de origem
O servidor SHALL emitir uma sessão opaca e revogável no cookie `siena_sessao`, com `HttpOnly`, `SameSite=Lax`, `Path=/` e `Secure` fora de localhost. Operações que alteram estado MUST exigir a origem do app. Páginas autenticadas e respostas da API de autenticação MUST ser tratadas como privadas e ficar fora de cache compartilhado.

#### Scenario: Login e logout pela origem do app
- **WHEN** o navegador autentica e depois executa “Sair da conta” pela mesma origem
- **THEN** o app usa o cookie com os atributos definidos e encerra a sessão atual
- **AND** uma requisição posterior com a sessão encerrada recebe 401 nas rotas protegidas da API

#### Scenario: Origem inválida
- **WHEN** uma requisição de alteração chega sem `Origin` ou com origem diferente da configurada
- **THEN** a API responde 403 sem alterar o estado

#### Scenario: Sessão após mudança de categoria ou recusa
- **WHEN** uma decisão administrativa altera a categoria de um atleta ou recusa sua conta
- **THEN** sessões emitidas para o atleta antes da decisão deixam de autorizar requisições protegidas após a confirmação da mudança

### Requirement: Acesso administrativo por papel
O servidor SHALL distinguir `athlete`, `coach` e `admin`. Apenas um `admin` ativo MUST ter acesso a `/admin/*`, às operações de B02 na API e às ações de recuperação de senha. O papel `coach` SHALL existir sem predefinir permissões de módulos futuros.

#### Scenario: Acesso direto à administração
- **WHEN** um visitante sem sessão, um atleta, um coach ou um admin inativo abre B02 ou chama sua API
- **THEN** a página e a API negam o acesso, com 401 na API para ausência de sessão e 403 para sessão válida sem permissão

#### Scenario: Admin ativo autorizado
- **WHEN** um `admin` ativo acessa B02 ou chama uma de suas operações
- **THEN** a ação pode prosseguir conforme suas regras de negócio

### Requirement: Recuperação de senha assistida em A20
A20 SHALL orientar o contato direto com o `admin`. Só um `admin` ativo pode emitir um acesso temporário de uso único após verificar a identidade do titular. O titular MUST definir a nova senha em A20. O app MUST encerrar as sessões anteriores ao concluir a troca, oferecer retorno a A02 e deixar o envio de mensagens a cargo do atendimento manual do clube.

#### Scenario: Redefinição assistida bem-sucedida
- **WHEN** o titular usa um acesso temporário válido entregue pelo `admin` e salva uma senha que atende aos critérios
- **THEN** a senha anterior e as sessões anteriores deixam de funcionar, e A20 oferece o retorno a A02

#### Scenario: Emissão reservada ao admin
- **WHEN** um atleta ou coach tenta emitir um acesso temporário diretamente pela API
- **THEN** a API nega a emissão e mantém as credenciais existentes

#### Scenario: Acesso vencido, usado ou substituído
- **WHEN** o titular usa um acesso temporário vencido, já consumido ou substituído
- **THEN** A20 orienta a contatar o `admin` e nenhuma credencial é modificada
