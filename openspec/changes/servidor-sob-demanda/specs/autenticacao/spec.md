# Spec Delta

## ADDED Requirements

### Requirement: Duração da sessão autenticada
A sessão de uma conta autenticada, seja `athlete`, `coach` ou `admin`, SHALL valer por 30 dias a partir da entrada e MUST continuar válida depois de fechar e abrir o navegador. O uso MUST NOT estender o prazo. Sair da conta, trocar a senha, recusar ou reclassificar o cadastro MUST encerrar a sessão antes do prazo.

#### Scenario: Volta dias depois
- **WHEN** um atleta, professor ou admin entra na conta, fecha o navegador e volta 29 dias depois
- **THEN** continua autenticado sem entrar de novo

#### Scenario: Formas de entrada
- **WHEN** a entrada acontece por senha, por Google ou ao concluir o cadastro
- **THEN** o cookie e a sessão no servidor têm validade de 30 dias

#### Scenario: Fim dos 30 dias
- **WHEN** passam 30 dias da entrada, mesmo com uso diário
- **THEN** a sessão deixa de autorizar pedidos e o app pede nova entrada

#### Scenario: Revogação antes do prazo
- **WHEN** o cadastro do atleta é recusado ou reclassificado, ou a senha da conta é trocada, no décimo dia da sessão
- **THEN** o próximo pedido protegido com a sessão antiga recebe 401

### Requirement: Duração da sessão sem conta confirmada
A sessão que ainda não tem conta confirmada, como o rascunho de cadastro local ou por Google, SHALL valer por até 24 horas e MUST terminar ao fechar o navegador.

#### Scenario: Rascunho de cadastro
- **WHEN** um visitante inicia um cadastro, local ou por Google, inclusive em um navegador que já teve uma sessão de 30 dias
- **THEN** o cookie não tem data de validade e o servidor recusa a sessão depois de 24 horas
