## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Formatação brasileira de data e hora em campos e exibições
Campos editáveis e exibições de data e hora no app web SHALL apresentar datas no formato brasileiro `dd/mm/aaaa` e horários no formato `HHhMM` (ex.: `08h00`), evitando renderização en-US (`MM/DD/YYYY` ou `08:00 AM`) na interface visível ao usuário.

#### Scenario: Campo de data exibe formato brasileiro
- **WHEN** um formulário renderiza um campo de data (nascimento, vencimento ou evento)
- **THEN** a interface exibe e aceita o formato `dd/mm/aaaa` sem expor padrão `MM/DD/YYYY`

#### Scenario: Campo de horário exibe formato 24h brasileiro
- **WHEN** um formulário ou card exibe horário de treino, etapa ou evento
- **THEN** o horário é apresentado no formato `HHhMM` (ex.: `08h00`, `19h30`) sem sufixo `AM`/`PM`
