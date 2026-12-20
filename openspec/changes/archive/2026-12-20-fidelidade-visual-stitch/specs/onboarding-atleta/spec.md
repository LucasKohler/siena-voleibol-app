## ADDED Requirements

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
