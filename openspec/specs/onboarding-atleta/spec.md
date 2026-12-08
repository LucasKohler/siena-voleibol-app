# onboarding-atleta Specification

## Purpose

Define a entrada do atleta, as etapas do cadastro e o acesso ao app enquanto o clube analisa a solicitação.

## Requirements

### Requirement: Boas-vindas A01
A rota `/` SHALL exibir A01 para visitantes, com a identidade do A.E. Siena Voleibol e ações para abrir A02, iniciar A03 e continuar com Google. A navegação MUST usar o estado de autenticação para encaminhar atletas já cadastrados.

#### Scenario: Visitante na entrada
- **WHEN** um visitante abre `/` sem sessão
- **THEN** vê o escudo com descrição acessível, a identificação do clube e as ações “Entrar”, “Criar conta” e “Continuar com Google”

#### Scenario: Atleta já autenticado abre a entrada
- **WHEN** um atleta autenticado abre `/`
- **THEN** o app o encaminha a A06 se estiver pendente, ou a `/inicio` se estiver ativo

### Requirement: Cadastro do atleta em quatro etapas
O app SHALL conduzir o cadastro por A03 (acesso), A04 (dados), A05 (categoria) e A06 (em análise). A03 aceita e-mail ou telefone e senha, ou Google. A04 coleta nome, data de nascimento, posições e número da camisa. A05 exige uma das quatro categorias existentes. Só a conclusão válida de A05 MUST criar o atleta com `pending_approval` e torná-lo visível em B02.

#### Scenario: Cadastro local completo
- **WHEN** a pessoa informa credenciais válidas, completa A04 e confirma uma categoria válida em A05
- **THEN** o app mostra A06 com o resumo e registra um único cadastro `pending_approval` para B02

#### Scenario: Cadastro Google completo
- **WHEN** uma identidade Google nova conclui A04 e A05
- **THEN** chega a A06 com `pending_approval` sem precisar criar senha em A03

#### Scenario: Etapa omitida ou categoria inválida
- **WHEN** a pessoa tenta concluir A05 sem os dados obrigatórios anteriores ou com categoria fora do catálogo
- **THEN** a API rejeita a conclusão e o app orienta a corrigir a etapa que falta, sem criar item na fila

#### Scenario: Reenvio e identificador em uso
- **WHEN** a mesma confirmação chega duas vezes ou outro cadastro tenta usar um identificador já registrado
- **THEN** o sistema preserva um único cadastro por identidade e impede que o segundo fluxo substitua a conta existente

### Requirement: Acesso durante a análise e saída de A06
Ao autenticar um atleta `pending_approval` ou receber acesso direto a uma rota funcional do atleta com esse status, o app MUST encaminhá-lo a A06 e a API MUST negar as operações reservadas a ativos. A06 SHALL oferecer “Errei minha categoria · editar” para A05 e “Sair da conta” para A01.

#### Scenario: Acesso à área do atleta durante análise
- **WHEN** um atleta pendente entra ou tenta abrir Início, Agenda, Treino, Convocações ou Cobranças
- **THEN** o app o encaminha a A06 e chamadas diretas à API de atleta ativo recebem 403

#### Scenario: Corrigir a categoria enquanto pendente
- **WHEN** o atleta abre A05 a partir de “Errei minha categoria · editar” e confirma uma categoria válida ainda durante a análise
- **THEN** a mesma solicitação é atualizada na fila, o status continua pendente e A06 mostra a categoria corrigida

#### Scenario: Edição concorrente com decisão do admin
- **WHEN** o atleta tenta salvar uma categoria de A05 após a decisão administrativa que encerrou a análise
- **THEN** a API preserva a decisão e o app encaminha pelo status resultante ou pede nova autenticação se a sessão tiver sido revogada

#### Scenario: Sair de A06
- **WHEN** o atleta aciona “Sair da conta”
- **THEN** a sessão é encerrada, A01 é exibida e o próximo login ainda leva a A06 se o cadastro continuar pendente

### Requirement: Destino após a aprovação
O app SHALL encaminhar para `/inicio` quando um atleta ativo entra ou quando A06 consulta e confirma a aprovação. O destino é o mesmo para as quatro categorias. A aprovação neste change SHALL ficar visível pelo estado das telas, sem emissão automática de mensagens.

#### Scenario: Aprovação vista pelo atleta
- **WHEN** um atleta aprovado entra ou atualiza A06 com uma sessão ainda válida
- **THEN** o navegador vai para `/inicio`
