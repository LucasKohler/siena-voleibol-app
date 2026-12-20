## ADDED Requirements

### Requirement: Fidelidade visual do Painel Administrativo e Seletor (B01)
O seletor de categorias SHALL manter os chips em linha única sem quebra em `390x844`. O Painel (`B01`) SHALL exibir indicadores da categoria (atletas ativos, pendências, presença média e valor em aberto), grade de atalhos "Lançar" (`Novo treino`, `Lançar etapa`, `Nova cobrança`, `Novo evento`) e bloco "Próximos" da categoria.

#### Scenario: Seletor de categoria sem quebra de linha
- **WHEN** o administrador abre `/admin` em viewport `390x844`
- **THEN** as opções de categoria permanecem alinhadas em faixa única sem quebrar rótulos em múltiplas linhas

#### Scenario: Indicadores e grade Lançar em B01
- **WHEN** o administrador visualiza o painel `/admin`
- **THEN** o painel exibe presença média, valor em aberto, contagem de atletas/pendências, os 4 atalhos de "Lançar" e o bloco de próximos compromissos da categoria

### Requirement: Fidelidade visual da fila de Aprovar Cadastros (B02)
A tela `B02` SHALL alinhar tipografia, cartões de candidatos, selos e espaçamentos ao protótipo do Stitch, mantendo de forma compacta a busca de conta para recuperação (`A20`) e as abas `Pendentes` e `Contas recusadas`.

#### Scenario: Fila B02 fiel ao Stitch preservando recuperação e abas
- **WHEN** o administrador abre `/admin/cadastros`
- **THEN** os cartões de aprovação seguem o visual do Stitch mantendo acesso à busca de recuperação e às abas de pendentes/recusadas
