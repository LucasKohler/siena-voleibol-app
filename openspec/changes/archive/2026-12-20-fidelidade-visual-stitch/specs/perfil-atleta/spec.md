## ADDED Requirements

### Requirement: Fidelidade visual e espaçamento inferior de Meu Perfil (A22)
A tela Meu Perfil (`A22`) SHALL alinhar cabeçalho, cartões, campos com data em `dd/mm/aaaa` e preferências ao protótipo do Stitch, garantindo espaçamento inferior suficiente para que a barra de navegação inferior nunca cubra as preferências de notificação nem o botão "Sair da conta".

#### Scenario: Preferências e botão de sair acessíveis acima da barra inferior
- **WHEN** o atleta rola até o fim de `/meu-perfil` em viewport mobile (`390x844`)
- **THEN** todos os controles de preferências e o botão "Sair da conta" ficam completamente visíveis e clicáveis acima da barra de navegação inferior
