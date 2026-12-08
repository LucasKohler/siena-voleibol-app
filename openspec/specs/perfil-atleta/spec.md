# perfil-atleta Specification

## Purpose

Permite ao atleta aprovado consultar e editar seus dados e preferências e encerrar a sessão do dispositivo em uso.

## Requirements

### Requirement: Leitura e edição dos próprios dados em A22
A22 SHALL permitir ao atleta ativo editar nome, data de nascimento, posições, número de camisa e telefone de contato. A API MUST identificar o titular pela sessão, aplicar as validações do cadastro e persistir os campos válidos de forma atômica. Categoria, papel, estado da conta e credenciais ficam sob os fluxos da Change 2.

#### Scenario: Edição válida
- **WHEN** o atleta salva mudanças válidas e reabre A22
- **THEN** A22 apresenta os dados persistidos e sinaliza o salvamento após a confirmação da API
- **AND** a Home e as fichas visíveis no Clube refletem os campos atualizados no próximo carregamento
- **AND** a edição de contato preserva o identificador de login

#### Scenario: Tentativa de editar outra conta ou campos protegidos
- **WHEN** uma requisição informa outro titular, categoria, status, papel ou chega com origem inválida
- **THEN** a API rejeita a operação sem gravar alterações

#### Scenario: Validação e edição concorrente
- **WHEN** o atleta envia dados inválidos ou salva uma versão anterior à de outra edição já gravada
- **THEN** a API preserva o último estado válido e A22 informa erro de validação ou orienta recarregar em caso de conflito

### Requirement: Preferências de push persistidas
A22 SHALL permitir ao atleta salvar as preferências de lembretes de treino e de alertas de liga e cobranças. As preferências MUST pertencer à conta e ser carregadas em sessões posteriores. A22 MUST informar que os controles salvam escolhas e que a entrega será habilitada em change posterior.

#### Scenario: Preferências iniciais e verificação em outra sessão
- **WHEN** uma conta abre A22 pela primeira vez, ativa apenas lembretes de treino e salva
- **THEN** inicialmente as duas opções aparecem desligadas e, em outra sessão, apenas lembretes de treino está ligado
- **AND** a edição não chama a solicitação de permissão do navegador ou APIs de inscrição em push

### Requirement: Saída em A22
A22 SHALL encerrar a sessão atual pela operação de logout da Change 2 e retornar a A01 após o encerramento.

#### Scenario: Saída pela página de perfil
- **WHEN** o atleta confirma a ação “Sair da conta” e a API encerra a sessão
- **THEN** o app apresenta A01 e o cookie anterior deixa de autorizar as rotas e a API privadas
