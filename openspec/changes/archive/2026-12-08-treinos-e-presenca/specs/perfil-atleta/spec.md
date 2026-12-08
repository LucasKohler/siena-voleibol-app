# Spec Delta

## MODIFIED Requirements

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
