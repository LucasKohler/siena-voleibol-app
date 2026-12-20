# diretorio-do-clube Specification

## Purpose

Permite ao atleta consultar o elenco aprovado e a comissão técnica de sua categoria e abrir a ficha de cada membro no Clube.

## Requirements

### Requirement: Diretório por categoria aprovada
A18 SHALL listar atletas ativos da categoria aprovada do visitante e permitir busca por nome e filtro por posição principal ou secundária. A comissão técnica MUST aparecer em seção própria, com nome e função, limitada aos vínculos cadastrados para essa categoria.

#### Scenario: Busca, posição e comissão
- **WHEN** um atleta busca um nome e filtra por uma posição que o membro exerce como secundária
- **THEN** o resultado inclui esse membro se ele pertencer à categoria aprovada e estiver ativo
- **AND** a seção de comissão permanece separada e mostra apenas os profissionais atribuídos à categoria, independentemente do filtro de atletas

#### Scenario: Elenco e comissão vazios
- **WHEN** uma busca não tem correspondências ou a categoria ainda não tem comissão cadastrada
- **THEN** A18 apresenta o estado de ausência correspondente sem usar nomes, totais ou funções do protótipo

### Requirement: Ficha do membro com campos limitados
A19 SHALL apresentar nome, categoria, posições, camisa quando preenchida e aniversário em dia/mês para atletas. A ficha da comissão SHALL apresentar nome, categoria e função. Os indicadores de presença e histórico MUST ficar ocultos até haver dados em seus módulos.

#### Scenario: Consulta a membro da categoria
- **WHEN** o atleta abre o perfil de um membro visível em A18
- **THEN** A19 mostra somente os campos previstos para o tipo do membro e oferece retorno para o diretório
- **AND** a resposta da API e a interface não contêm o ano do nascimento, idade, e-mail ou indicadores sem dados

#### Scenario: Membro fora do recorte
- **WHEN** o atleta pede a ficha de um membro de outra categoria, pendente, recusado ou inexistente
- **THEN** a API responde 404 com a mesma forma de resposta para os quatro casos

### Requirement: Contato por WhatsApp em A19
A19 SHALL apresentar “Mandar mensagem no WhatsApp” para atleta elegível que tenha telefone de contato. A ativação MUST revalidar a categoria e a visibilidade do membro e abrir a conversa correspondente no WhatsApp. A ficha e a listagem MUST manter o telefone fora do texto, dos dados e do link renderizado.

#### Scenario: Contato disponível
- **WHEN** o visitante abre A19 de um atleta da própria categoria com contato cadastrado e ativa o botão
- **THEN** o app abre a conversa no WhatsApp pelo contato atual do membro
- **AND** a conversa só abre após a ação do visitante e o app não envia mensagem

#### Scenario: Contato ausente ou membro inacessível
- **WHEN** o membro não tem contato ou deixa de estar visível antes de o visitante ativar a ação
- **THEN** o botão fica ausente quando a ficha é carregada sem contato, e a abertura direta do destino sem acesso ou sem contato retorna 404

### Requirement: Fidelidade visual do diretório O Clube (A18)
A tela O Clube (`A18`) SHALL apresentar cabeçalho institucional com cidade, ano de fundação e total de membros do clube, seguido por busca, filtro por posição, separação entre comissão e atletas e nomes completos sem truncamento indevido em `390x844`.

#### Scenario: Cabeçalho institucional e nomes legíveis em A18
- **WHEN** o atleta abre `/clube`
- **THEN** o cabeçalho exibe cidade, fundação e total de membros do clube
- **AND** os nomes dos membros na listagem não são truncados de forma a cortar o sobrenome principal em viewport `390x844`

### Requirement: Ficha do membro em bottom sheet (A19)
Ao tocar em um membro em `/clube`, a ficha (`A19`) SHALL abrir como bottom sheet sobre o diretório (mantendo `/clube/membros/[tipo]/[id]` funcional), exibindo categoria, posições, camisa, dia/mês de aniversário (sem ano/idade), atalho de contato e indicadores de frequência, convocações e ano de entrada quando disponíveis.

#### Scenario: Ficha abre como bottom sheet sobre o diretório
- **WHEN** o atleta toca em um card de membro em `/clube`
- **THEN** a ficha (`A19`) abre em bottom sheet com os dados do membro, indicadores esportivos disponíveis e atalho de contato, sem expor ano de nascimento ou idade
