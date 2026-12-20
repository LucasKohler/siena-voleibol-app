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
O app SHALL encaminhar para `/inicio` quando um atleta ativo entra ou quando A06 consulta e confirma a aprovação. O destino é o mesmo para as quatro categorias. A transição confirmada para `active` em B02 SHALL gerar o aviso de boas-vindas e oferecer push às instalações que consentiram em receber a aprovação.

#### Scenario: Aprovação vista pelo atleta
- **WHEN** um atleta aprovado entra ou atualiza A06 com uma sessão ainda válida
- **THEN** o navegador vai para `/inicio`

#### Scenario: Primeira ativação confirmada em B02
- **WHEN** B02 aprova um cadastro ou libera um cadastro recusado e a decisão é gravada com sucesso
- **THEN** o atleta recebe um aviso de boas-vindas em A21 e cada instalação ainda elegível inscrita para aprovação recebe no máximo um push com destino à Home
- **AND** a aprovação e o aviso em A21 independem do consentimento para push e do resultado do envio

#### Scenario: Decisão sem ativação ou repetição
- **WHEN** B02 apenas recusa, reclassifica, confirma uma decisão que falha ou repete a mesma aprovação
- **THEN** não há novos avisos de boas-vindas nem disparos duplicados

### Requirement: Opt-in para aviso de aprovação em A06
A06 SHALL oferecer “Ativar notificações” ao titular autenticado que aguarda aprovação. O consentimento MUST ser vinculado ao dispositivo e ao aviso de aprovação. A inscrição SHALL funcionar durante `pending_approval` sem ampliar o acesso às demais rotas ou ações do atleta ativo.

#### Scenario: Ativação enquanto o cadastro está em análise
- **WHEN** um atleta pendente toca em “Ativar notificações”, concede permissão e a inscrição é gravada
- **THEN** A06 confirma a inscrição para a aprovação e as rotas reservadas a atletas ativos seguem protegidas
- **AND** essa ação não ativa automaticamente a preferência de lembretes de treino da conta

### Requirement: Fidelidade visual de Boas-vindas (A01)
A tela `A01` SHALL exibir o escudo oficial do A.E. Siena com nitidez e proporção fiéis ao protótipo do Stitch, posicionando o bloco de apresentação e as ações principais (`Entrar`, `Criar conta` e `Continuar com Google`) na hierarquia vertical do protótipo, com ícone Google proporcional e botões em formato bloco.

#### Scenario: Composição fiel na primeira dobra de A01
- **WHEN** um visitante sem sessão abre `/` em viewport mobile (`390x844`)
- **THEN** o escudo, o bloco de apresentação e as ações principais aparecem alinhados à hierarquia vertical do Stitch com botões de raio moderado

### Requirement: Fidelidade visual de acesso, cadastro e recuperação (A02–A06, A20)
As telas `A02`–`A06` e `A20` SHALL seguir a hierarquia tipográfica, espaçamentos, raios de controle, rodapé legal e cartões de resumo do Stitch, preservando integralmente as regras vigentes (login por e-mail/telefone, segundo contato opcional, senha 9+ caracteres com símbolo, posições/camisa em `A04` e recuperação assistida em `A20`).

#### Scenario: A02 Login preserva regra vigente com visual do Stitch
- **WHEN** um visitante abre `/login`
- **THEN** o campo de identificador continua aceitando e-mail ou telefone (sem checkbox "Manter conectado")
- **AND** campos, botão principal, link "Esqueci minha senha" e rodapé legal seguem o espaçamento e os raios moderados do Stitch

#### Scenario: A04, A05 e A06 preservam campos vigentes com visual do Stitch
- **WHEN** um atleta percorre `/cadastro/dados`, `/cadastro/categoria` e `/cadastro/em-analise`
- **THEN** os campos de data usam formato `dd/mm/aaaa`, posições e camisa permanecem em `A04` e o resumo de `A06` segue o cartão visual do Stitch com correção de categoria e botão de sair

#### Scenario: A20 preserva recuperação assistida com visual do Stitch
- **WHEN** um visitante abre `/recuperar-senha`
- **THEN** a tela mantém a recuperação assistida pela administração (link temporário de 30 minutos, sem WhatsApp) com cartões, tipografia e raios fiéis ao Stitch
