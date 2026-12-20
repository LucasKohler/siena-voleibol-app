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
A22 SHALL permitir ao atleta salvar as preferências de lembretes de treino e de alertas de liga e cobranças. As preferências MUST pertencer à conta e ser carregadas em sessões posteriores. A22 SHALL distinguir a preferência salva do estado da instalação atual e oferecer ação explícita para ativar ou desativar push nessa instalação. A entrega de lembretes de treino MUST exigir a preferência ativa e uma inscrição elegível.

#### Scenario: Preferências iniciais e verificação em outra sessão
- **WHEN** uma conta abre A22 pela primeira vez, ativa apenas lembretes de treino e salva
- **THEN** inicialmente as duas opções aparecem desligadas e, em outra sessão, apenas lembretes de treino está ligado
- **AND** salvar a edição do formulário não solicita permissão nem inscreve o navegador automaticamente

#### Scenario: Ativação ou desativação na instalação atual
- **WHEN** o atleta ativa explicitamente push em uma instalação compatível e depois desativa push só nessa instalação
- **THEN** A22 reflete a inscrição confirmada e sua posterior desativação sem alterar as preferências da conta nem as inscrições dos outros dispositivos

#### Scenario: Desativar lembretes para a conta
- **WHEN** um atleta inscrito em dois dispositivos salva a preferência de treino como desligada
- **THEN** ambos deixam de receber novos pushes de treino e A22 continua mostrando o estado da inscrição em cada dispositivo

#### Scenario: Preferência de liga e cobranças
- **WHEN** o atleta salva a opção de liga e cobranças
- **THEN** A22 preserva a escolha da conta e informa que esses alertas serão habilitados em seus próprios módulos

### Requirement: Saída em A22
A22 SHALL encerrar a sessão atual pela operação de logout da Change 2 e retornar a A01 após o encerramento.

#### Scenario: Saída pela página de perfil
- **WHEN** o atleta confirma a ação “Sair da conta” e a API encerra a sessão
- **THEN** o app apresenta A01 e o cookie anterior deixa de autorizar as rotas e a API privadas

### Requirement: Fidelidade visual e espaçamento inferior de Meu Perfil (A22)
A tela Meu Perfil (`A22`) SHALL alinhar cabeçalho, cartões, campos com data em `dd/mm/aaaa` e preferências ao protótipo do Stitch, garantindo espaçamento inferior suficiente para que a barra de navegação inferior nunca cubra as preferências de notificação nem o botão "Sair da conta".

#### Scenario: Preferências e botão de sair acessíveis acima da barra inferior
- **WHEN** o atleta rola até o fim de `/meu-perfil` em viewport mobile (`390x844`)
- **THEN** todos os controles de preferências e o botão "Sair da conta" ficam completamente visíveis e clicáveis acima da barra de navegação inferior
