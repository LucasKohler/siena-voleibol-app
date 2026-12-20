## ADDED Requirements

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
