# design-system-web Specification

## Purpose

Leva o Siena Design System v1.1 (tokens, tipografia, ícones, motion) para o app web e define os componentes base que todas as telas do atleta e do admin reutilizam.

## Requirements

### Requirement: Fonte única de tokens e motion
O app web SHALL obter cores, raios, espaçamentos, tipografia e tempos de transição do `tailwind.config.js` da raiz do repositório, e as classes `siena-*` do `styles/siena-motion.css` da raiz, sem cópia desses arquivos dentro de `web/`. Os raios de borda MUST refletir as proporções mais retas do Google Stitch, preservando a paleta Siena e todas as classes de motion.

#### Scenario: Token da raiz chega ao CSS gerado
- **WHEN** o app é compilado
- **THEN** o CSS gerado contém a utilidade `bg-carmim-600` com a cor `#B3122E` e os raios alinhados ao protótipo do Stitch (`rounded-md` com `10px`, `rounded-lg` com `14px`, `rounded-xl` com `18px`)

#### Scenario: Classes de motion disponíveis
- **WHEN** o app é compilado
- **THEN** o CSS gerado contém as regras de `.siena-press`, `.siena-sheet-panel` e `.siena-toast`
- **AND** contém o bloco `@media (prefers-reduced-motion: reduce)` do arquivo da raiz

#### Scenario: Nenhuma cópia dos arquivos da raiz
- **WHEN** a árvore de `web/` é inspecionada
- **THEN** não existe outro arquivo de configuração do Tailwind com a paleta Siena nem outra cópia das regras `siena-*`

### Requirement: Tipografia e ícones servidos pelo próprio app
O app SHALL usar Plus Jakarta Sans (pesos 500, 600, 700 e 800) como fonte de todo o texto e Material Symbols Outlined para ícones, ambos servidos pelo próprio domínio do app, sem requisição a servidores de fontes de terceiros em tempo de execução.

#### Scenario: Fonte aplicada no corpo
- **WHEN** qualquer página é renderizada
- **THEN** o `body` usa a família Plus Jakarta Sans

#### Scenario: Sem fonte de terceiros
- **WHEN** o HTML de uma página é inspecionado
- **THEN** não há `<link>` para `fonts.googleapis.com` nem `fonts.gstatic.com`

### Requirement: Botão
O componente de botão SHALL oferecer as variantes `primario` (fundo `carmim-600`, texto branco), `secundario` (fundo `surface-container`, borda `outline`) e `fantasma` (sem fundo), com formato padrão `bloco` (`rounded-md`, alinhado ao Stitch) e formato opcional `pilula` (`rounded-full`) para ações inline, altura mínima de 44px, classe `siena-press` e ícone Material Symbols opcional.

#### Scenario: Variante primária
- **WHEN** o botão é renderizado com a variante `primario` e o rótulo "Eu vou"
- **THEN** existe um `button` acessível com nome "Eu vou" e as classes `bg-carmim-600`, `text-on-primary`, `min-h-[44px]`, `rounded-md` e `siena-press`

#### Scenario: Botão em formato pílula para ação inline
- **WHEN** o botão é renderizado com `formato="pilula"`
- **THEN** o elemento `button` aplica `rounded-full` mantendo altura mínima de 44px e `siena-press`

#### Scenario: Botão desabilitado
- **WHEN** o botão é renderizado com `disabled` e o usuário clica nele
- **THEN** o elemento tem o atributo `disabled`
- **AND** o manipulador de clique não é chamado

#### Scenario: Botão carregando
- **WHEN** o botão é renderizado com `carregando`
- **THEN** ele fica com `aria-busy="true"` e desabilitado
- **AND** o manipulador de clique não é chamado

### Requirement: Card
O componente de card SHALL renderizar uma superfície com as variantes `padrao` (fundo `surface-container`, borda 1px `outline`, raio `lg`, sem sombra) e `destaque` (fundo `noite`, texto `on-secondary`), aceitando qualquer conteúdo como filho.

#### Scenario: Card padrão
- **WHEN** o card é renderizado sem variante com o texto "Próximo treino"
- **THEN** o texto aparece dentro de um elemento com as classes `bg-surface-container`, `border`, `border-outline` e `rounded-lg`
- **AND** esse elemento não tem classe de sombra

#### Scenario: Card de destaque
- **WHEN** o card é renderizado com a variante `destaque`
- **THEN** o elemento tem as classes `bg-noite` e `text-on-secondary`

### Requirement: Bottom sheet
O bottom sheet SHALL abrir um diálogo modal ancorado embaixo, com scrim, título, botão de fechar "Fechar" de 40px e painel com a classe `siena-sheet-panel`. Enquanto aberto, o foco MUST ficar preso no painel; ao fechar, o foco MUST voltar ao elemento que o abriu.

#### Scenario: Abertura acessível
- **WHEN** o sheet é aberto com o título "Pagar com PIX"
- **THEN** existe um elemento `role="dialog"` com `aria-modal="true"` e nome acessível "Pagar com PIX"
- **AND** o foco está dentro desse diálogo

#### Scenario: Fechar pelo botão, pelo scrim e pelo Esc
- **WHEN** o sheet está aberto e o usuário aciona o botão "Fechar", ou clica no scrim, ou pressiona Esc
- **THEN** a função de fechamento é chamada uma vez em cada caso

#### Scenario: Foco preso e devolvido
- **WHEN** o sheet está aberto e o usuário pressiona Tab no último elemento focável
- **THEN** o foco vai para o primeiro elemento focável do sheet
- **AND** depois que o sheet fecha, o foco volta ao botão que o abriu

#### Scenario: Rolagem da página travada
- **WHEN** o sheet está aberto
- **THEN** o `body` não rola
- **AND** a rolagem volta ao normal depois que ele fecha

### Requirement: Toast
O app SHALL exibir toasts flutuantes no topo, com fundo `noite`, texto branco, a classe `siena-toast`, região `role="status"` com `aria-live="polite"` e ação opcional (como "Alterar"). Cada toast MUST sumir sozinho depois de 2,4 segundos, a menos que tenha sido fechado antes.

#### Scenario: Toast anunciado
- **WHEN** a aplicação dispara um toast "Código PIX copiado"
- **THEN** o texto aparece dentro de uma região `role="status"` com `aria-live="polite"`

#### Scenario: Sumiço automático
- **WHEN** um toast é exibido e passam 2,4 segundos
- **THEN** o toast não está mais na tela

#### Scenario: Ação do toast
- **WHEN** um toast "Presença confirmada" com a ação "Alterar" é exibido e o usuário toca em "Alterar"
- **THEN** o manipulador da ação é chamado uma vez
- **AND** o toast fecha

#### Scenario: Um toast por vez
- **WHEN** um segundo toast é disparado enquanto o primeiro está na tela
- **THEN** só o segundo fica visível

### Requirement: Barra inferior
A barra inferior SHALL ser um `nav` com nome “Navegação principal”, fixa no fim da coluna (`sticky bottom-0`, fundo translúcido com `backdrop-blur`, borda superior `outline`), com 5 itens de ícone e rótulo, cada um com área de toque de pelo menos 44×44px. A variante `atleta` MUST ter Início, Agenda, Treino, Convocações e Cobranças e a variante `admin`, Painel, Agenda, Treinos, Convocações e Financeiro. Destinos entregues SHALL ter links e itens futuros MUST indicar indisponibilidade.

#### Scenario: Itens do atleta
- **WHEN** a barra é renderizada na variante `atleta`
- **THEN** ela mostra, nesta ordem, Início, Agenda, Treino, Convocações e Cobranças, com links para os destinos entregues

#### Scenario: Itens do admin
- **WHEN** a barra é renderizada na variante `admin`
- **THEN** ela mostra, nesta ordem, Painel, Agenda, Treinos, Convocações e Financeiro, com links para os destinos entregues

#### Scenario: Item ativo
- **WHEN** a rota atual corresponde ao item Agenda e o módulo está disponível
- **THEN** só o link Agenda tem `aria-current="page"` e a cor `text-carmim-600`

#### Scenario: Indicador de pendência
- **WHEN** a barra recebe pendência no item Cobranças com o módulo disponível
- **THEN** o link Cobranças mostra o ponto `bg-carmim-600`
- **AND** o nome acessível do link indica que há pendência

#### Scenario: Navegação disponível na Change 3
- **WHEN** o atleta ou o admin usa a barra na Change 3
- **THEN** Início navega a `/inicio` ou Painel leva a `/admin`, conforme o papel
- **AND** cada item futuro é anunciado como indisponível e não dispara navegação para uma rota ausente
- **AND** o último conteúdo de listas pode ser rolado sem ficar coberto pela barra

#### Scenario: Navegação disponível na Change 4
- **WHEN** o atleta ou o admin usa a barra
- **THEN** Início e Treino navegam respectivamente a `/inicio` e `/treino` na área do atleta, e Painel e Treinos a `/admin` e `/admin/treinos` na área administrativa
- **AND** cada item futuro é anunciado como indisponível e não dispara navegação para uma rota ausente
- **AND** o último conteúdo de listas pode ser rolado sem ficar coberto pela barra

### Requirement: Catálogo de componentes só em desenvolvimento
O app SHALL ter uma página de catálogo que mostra cada componente base em todas as variantes e estados, acessível só em desenvolvimento. Em produção, a rota MUST responder 404.

#### Scenario: Catálogo em produção
- **WHEN** a rota do catálogo é acessada num build de produção
- **THEN** a resposta é 404

### Requirement: Formatação brasileira de data e hora em campos e exibições
Campos editáveis e exibições de data e hora no app web SHALL apresentar datas no formato brasileiro `dd/mm/aaaa` e horários no formato `HHhMM` (ex.: `08h00`), evitando renderização en-US (`MM/DD/YYYY` ou `08:00 AM`) na interface visível ao usuário.

#### Scenario: Campo de data exibe formato brasileiro
- **WHEN** um formulário renderiza um campo de data (nascimento, vencimento ou evento)
- **THEN** a interface exibe e aceita o formato `dd/mm/aaaa` sem expor padrão `MM/DD/YYYY`

#### Scenario: Campo de horário exibe formato 24h brasileiro
- **WHEN** um formulário ou card exibe horário de treino, etapa ou evento
- **THEN** o horário é apresentado no formato `HHhMM` (ex.: `08h00`, `19h30`) sem sufixo `AM`/`PM`
