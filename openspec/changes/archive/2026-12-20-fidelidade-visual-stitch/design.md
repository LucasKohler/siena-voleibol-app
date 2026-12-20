# Design

## Context

Veja `proposal.md` para a motivação e as 4 decisões de produto confirmadas pelo Lucas.

### Mapa de contexto (arquivos, dependências e riscos)
- **Base de tokens e motion (raiz)**: `tailwind.config.js` (tokens de cor, raio, tipografia, duração) e `styles/siena-motion.css` (classes `siena-*`, intocadas na lógica de motion).
- **Componentes base (`web/components/ui/`)**: `botao.tsx`, `card.tsx`, `bottom-sheet.tsx`, `barra-inferior.tsx`, `toast.tsx`, `icone.tsx`, mais novo utilitário compartilhado `web/components/ui/campo-data-hora.tsx` (ou helpers em `web/lib/formato-data-hora.ts`) para garantir exibição/entrada `dd/mm/aaaa` e `HHhMM` sem depender do locale en-US do Chromium.
- **Telas do atleta (`web/app/` e `web/components/`)**:
  - Acesso/Cadastro/Recuperação (`A01`–`A06`, `A20`): `web/app/page.tsx`, `web/app/login/page.tsx`, `web/app/cadastro/{acesso,dados,categoria,em-analise}/page.tsx`, `web/app/recuperar-senha/page.tsx`.
  - Início (`A07`, `A08`): `web/components/inicio/**`, `web/app/(atleta)/inicio/page.tsx`.
  - Agenda e Aniversários (`A09`, `A10`): `web/components/agenda/**`, `web/app/(atleta)/agenda/**`.
  - Cobranças e PIX (`A11`, `A12`): `web/components/financeiro/{lista-de-cobrancas,pagar-com-pix,detalhe-da-cobranca,enviar-comprovante,cobrancas-do-atleta-api,selo-da-cobranca}.tsx|ts`, `web/app/(atleta)/cobrancas/**`.
  - Treino e Ausência (`A13`, `A14`): `web/components/treinos/**`, `web/app/(atleta)/treino/page.tsx`.
  - Convocações (`A15`, `A16`, `A17`): `web/components/convocacoes/**`, `web/app/(atleta)/convocacoes/page.tsx`.
  - Clube (`A18`, `A19`): `web/components/clube/**`, `web/app/(atleta)/clube/**`.
  - Notificações e Perfil (`A21`, `A22`): `web/components/notificacoes/**`, `web/components/perfil/**`, `web/app/(atleta)/notificacoes/page.tsx`, `web/app/(atleta)/meu-perfil/page.tsx`.
- **Telas administrativas (`web/app/admin/` e `web/components/admin/`)**:
  - Painel e Seletor (`B01`): `web/components/admin/{pagina-admin-painel,seletor-de-categoria,painel-api}.tsx|ts`, `web/app/admin/page.tsx`.
  - Cadastros (`B02`): `web/app/admin/cadastros/page.tsx`.
  - Treinos (`B03`): `web/components/admin/treinos/**`, `web/app/admin/treinos/**`.
  - Etapas e Convocações (`B04`, `B05`): `web/components/admin/etapas/**`, `web/components/admin/convocacoes/**`, `web/app/admin/{etapas,convocacoes}/page.tsx`.
  - Financeiro e Nova cobrança (`B06`, `B07`): `web/components/financeiro/{pagina-do-financeiro,configuracao-do-pix,revisao-de-comprovantes,nova-cobranca,pagina-da-nova-cobranca,cobrancas-api,revisao-api,pix-api}.tsx|ts`, `web/app/admin/financeiro/**`.
  - Novo evento (`B08`): `web/components/admin/agenda/**`, `web/app/admin/agenda/page.tsx` e nova rota `web/app/admin/agenda/novo-evento/page.tsx`.
- **API Go (`api/internal/`)** — apenas extensões aditivas (campos opcionais em JSON existentes, sem quebra de contrato nem migração):
  - Home (`A07`/`A08`): `api/internal/httpapi/inicio.go` (frequência percentual do atleta nos treinos recentes).
  - Agenda/Aniversários (`A10`): `api/internal/agenda/consulta_atleta.go` e `api/internal/httpapi/agenda_atleta.go` (aniversariantes do mês seguinte + categoria/posição de cada aniversariante, sem idade/ano).
  - Clube (`A18`/`A19`): `api/internal/clube/consulta.go` e `api/internal/httpapi/clube.go` (total de membros do clube; frequência, total de convocações e ano de entrada na ficha do membro).
  - Financeiro (`B06`) e Painel (`B01`): `api/internal/financeiro/consultas.go`, `api/internal/httpapi/consultas_financeiras.go`, `api/internal/cadastro/painel.go`, `api/internal/httpapi/painel.go` (resumo mensal financeiro da categoria, presença média e próximos compromissos no painel).
- **Riscos principais**:
  - Quebra de testes Vitest existentes que afirmam classes específicas (`rounded-full`, texto "Calendário" vs "Competições", badge numérico no sino).
  - Disputa de arquivos entre fatias paralelas em `web/components/ui/` ou `web/components/financeiro/`.
  - Quebra da responsividade em `390x844` ou sobreposição da barra inferior fixa.

## Goals / Non-Goals

**Goals:**
- Aproximar todas as 30 telas do app (`A01`–`A22`, `B01`–`B08`) da fidelidade visual do protótipo do Google Stitch (projeto `13847326871401280708` e `screens/`), preservando todas as classes de motion (`siena-*`).
- Corrigir sistematicamente os dois padrões globais de divergência: raios de borda excessivos (`rounded-full` em botões de bloco / raios super-arredondados) e formatação en-US de inputs/exibições de data e hora.
- Fornecer pela API Go os dados reais necessários aos indicadores do Stitch sem migrações de banco e sem quebrar clientes existentes.
- Permitir execução paralela segura por módulos independentes após uma onda base de Design System + API.

**Non-Goals:**
- Reescrever fluxos de autenticação, autorização, armazenamento de comprovantes ou regras de negócio já consolidadas.
- Introduzir dependências externas (bibliotecas de calendário, datepicker ou UI kit) no `web/package.json`.
- Alterar a suíte de baselines E2E da branch `Testes-E2E` dentro deste change.

## Decisions

1. **Raios de borda no Design System e no componente `Botao`**
   - *Decisão*: Ajustar os tokens de raio em `tailwind.config.js` para corresponderem às proporções mais retas do Stitch (`sm: '8px'`, `DEFAULT: '10px'`, `md: '10px'`, `lg: '14px'`, `xl: '18px'`, `full: '9999px'`), e alterar `Botao` (`web/components/ui/botao.tsx`) para usar `rounded-md` por padrão, adicionando prop opcional `formato?: 'bloco' | 'pilula'` (padrão `'bloco'`).
   - *Alternativa descartada*: Manter `rounded-full` no `Botao` e sobrescrever `className` em 30 telas — causaria inconsistência e regressão em telas novas.

2. **Campos de data (`dd/mm/aaaa`) e hora (`HHhMM`) sem dependência de locale en-US**
   - *Decisão*: Criar um módulo compartilhado leve (`web/components/ui/campo-data-hora.tsx` + `web/lib/formato-data-hora.ts`) com máscara controlada `dd/mm/aaaa` (conversão bidirecional para ISO `YYYY-MM-DD` no payload da API) e máscara/seleção `HHhMM` (conversão bidirecional para `HH:MM`), preservando `inputMode="numeric"`, acessibilidade (`label`, `aria-invalid`, `aria-describedby`) e zero dependências externas.
   - *Alternativa descartada*: Usar `<input type="date">` / `<input type="time">` nativos — no Chromium headless e em sistemas configurados em inglês, renderizam `MM/DD/YYYY` e `08:00 AM`, causando divergência visual permanente.

3. **Bottom sheets em `A12` (PIX) e `A19` (Ficha do membro) com preservação de rotas diretas**
   - *Decisão*: Na lista de cobranças (`A11`) e no diretório do clube (`A18`), o clique abre o conteúdo de `A12` / `A19` dentro do `BottomSheet` já existente (com `siena-sheet-panel`), reutilizando os mesmos componentes de conteúdo das rotas `/cobrancas/[id]` e `/clube/membros/[tipo]/[id]`. As rotas diretas continuam funcionando para deep links e notificações.
   - *Alternativa descartada*: Remover as rotas diretas — quebraria links vindos de notificações e push.

4. **Página inteira dedicada para `B08` (Novo evento)**
   - *Decisão*: Criar rota dedicada `/admin/agenda/novo-evento` (`web/app/admin/agenda/novo-evento/page.tsx`) usando `FormularioDeEvento` em layout de página inteira fiel ao Stitch, mantendo os 4 tipos vigentes (`Jogo`, `Amistoso`, `Seletiva`, `Confraternização`), select de audiência e descrição opcional. O botão "Novo evento" em `/admin` e `/admin/agenda` navega para essa página.
   - *Alternativa descartada*: Manter `B08` como bottom sheet sobre `/admin/agenda` — diverge do Stitch e esconde o botão de publicação abaixo da primeira dobra.

5. **Extensões aditivas na API Go (sem migrações)**
   - *Decisão*: Todos os novos campos JSON são adicionados às respostas existentes de forma retrocompatível (sem remover ou renomear campos atuais) e calculados via consultas SQL sobre as tabelas já existentes (`training_sessions`, `training_responses`, `athlete_profiles`, `charges`, `callup_athletes`, `club_events`).
   - *Alternativa descartada*: Criar novos endpoints separados para cada card — aumentaria latência na Home e no Painel Admin.

## Paralelismo

### 1. Arquivos que cada módulo toca
- **Base Design System (Onda 1)**: `tailwind.config.js`, `web/components/ui/{botao,card,barra-inferior,campo-data-hora}.tsx`, `web/components/ui/__tests__/*.test.tsx`, `web/lib/formato-data-hora.ts`, `web/components/notificacoes/sino-de-notificacoes.tsx`, `web/app/catalogo/catalogo-cliente.tsx`.
- **Base API Go (Onda 1, em paralelo com Base Design System)**:
  - `api/internal/httpapi/inicio.go` (+ teste)
  - `api/internal/agenda/consulta_atleta.go`, `api/internal/httpapi/agenda_atleta.go` (+ testes)
  - `api/internal/clube/consulta.go`, `api/internal/httpapi/clube.go` (+ testes)
  - `api/internal/financeiro/consultas.go`, `api/internal/httpapi/consultas_financeiras.go` (+ testes)
  - `api/internal/cadastro/painel.go`, `api/internal/httpapi/painel.go` (+ testes)
- **Módulos de telas (Onda 2 e Onda 3 — cada fatia em diretório isolado, sem sobreposição)**:
  - **Fatia Acesso/Cadastro (`A01`–`A06`, `A20`)**: `web/app/page.tsx`, `web/app/login/page.tsx`, `web/app/cadastro/**`, `web/app/recuperar-senha/page.tsx`.
  - **Fatia Início (`A07`, `A08`)**: `web/app/(atleta)/inicio/page.tsx`, `web/components/inicio/**`.
  - **Fatia Agenda Atleta (`A09`, `A10`)**: `web/app/(atleta)/agenda/**`, `web/components/agenda/**`.
  - **Fatia Cobranças Atleta (`A11`, `A12`)**: `web/app/(atleta)/cobrancas/**`, `web/components/financeiro/{lista-de-cobrancas,pagar-com-pix,detalhe-da-cobranca,enviar-comprovante,cobrancas-do-atleta-api,selo-da-cobranca}.*`.
  - **Fatia Treino Atleta (`A13`, `A14`)**: `web/app/(atleta)/treino/page.tsx`, `web/components/treinos/**`.
  - **Fatia Convocações Atleta (`A15`–`A17`)**: `web/app/(atleta)/convocacoes/page.tsx`, `web/components/convocacoes/**`.
  - **Fatia Clube (`A18`, `A19`)**: `web/app/(atleta)/clube/**`, `web/components/clube/**`.
  - **Fatia Notificações e Perfil (`A21`, `A22`)**: `web/app/(atleta)/notificacoes/page.tsx`, `web/app/(atleta)/meu-perfil/page.tsx`, `web/components/notificacoes/{pagina-notificacoes,item-da-notificacao,formato}.*`, `web/components/perfil/**`.
  - **Fatia Admin Painel e Cadastros (`B01`, `B02`)**: `web/app/admin/page.tsx`, `web/app/admin/cadastros/page.tsx`, `web/components/admin/{pagina-admin-painel,seletor-de-categoria,painel-api}.*`.
  - **Fatia Admin Treinos, Etapas e Convocações (`B03`–`B05`)**: `web/app/admin/{treinos,etapas,convocacoes}/**`, `web/components/admin/{treinos,etapas,convocacoes}/**`.
  - **Fatia Admin Financeiro (`B06`, `B07`)**: `web/app/admin/financeiro/**`, `web/components/financeiro/{pagina-do-financeiro,configuracao-do-pix,revisao-de-comprovantes,nova-cobranca,pagina-da-nova-cobranca,cobrancas-api,revisao-api,pix-api}.*`.
  - **Fatia Admin Novo Evento (`B08`)**: `web/app/admin/agenda/**`, `web/components/admin/agenda/**`.

### 2. Arquivos disputados e resolução
- `tailwind.config.js`, `web/components/ui/botao.tsx`, `web/components/ui/card.tsx`, `web/components/ui/campo-data-hora.tsx`, `web/lib/formato-data-hora.ts` e `web/components/notificacoes/sino-de-notificacoes.tsx`: resolvidos todos na **Onda 1 (Base Design System)** antes de qualquer tela.
- `web/components/financeiro/`: dividido estritamente por arquivo entre **Fatia Cobranças Atleta (`A11`/`A12`)** e **Fatia Admin Financeiro (`B06`/`B07`)**, sem arquivos em comum (o `selo-da-cobranca.tsx` fica só na fatia `A11`/`A12`, ou já consolidado sem disputa).
- `web/components/notificacoes/sino-de-notificacoes.tsx`: alterado apenas na **Onda 1** (pois é usado pela Home, Agenda e Admin); a fatia `A21`/`A22` não toca nele.
- `api/internal/httpapi/roteador.go`: nenhuma nova rota HTTP é necessária — todos os dados novos entram como campos opcionais nos handlers já registrados, eliminando disputa no roteador.

### 3. Contratos fechados entre API e Frontend
- **`GET /api/inicio` (`inicio.go`)**: adicionar campo opcional `frequencia_treinos_percentual` (`int`, `0..100`, omitido ou `null` quando não há treinos encerrados na categoria) no resumo do atleta.
- **`GET /api/agenda/aniversarios` (`agenda_atleta.go`)**: manter lista do mês atual (`aniversariantes`), adicionar `mes_seguinte` (mesma estrutura de itens para o mês seguinte) e em cada item incluir campos opcionais `categoria_nome` (`string`) e `posicao_principal` (`string`), **nunca** retornando ano de nascimento ou idade.
- **`GET /api/clube` e `GET /api/clube/membros/{tipo}/{id}` (`clube.go`)**: adicionar `total_membros_clube` (`int`), `cidade` (`"Porto Alegre"` / constante institucional) e `ano_fundacao` (`int`, opcional) na resposta do diretório; na ficha do membro, adicionar opcionais `frequencia_treinos_percentual` (`*int`), `total_convocacoes` (`int`) e `ano_entrada` (`*int`).
- **`GET /api/admin/painel` (`painel.go`)**: adicionar opcionais `presenca_media_percentual` (`*int`), `valor_em_aberto_centavos` (`int64`) e `proximos_compromissos` (`[]ProximoCompromisso`, até 3 próximos treinos/eventos/etapas da categoria).
- **`GET /api/admin/financeiro/cobrancas` (`consultas_financeiras.go`)**: adicionar objeto opcional `resumo_mensal` (`{ recebido_centavos, em_aberto_centavos, pendentes_revisao_quantidade }`).
- **Componentes UI**:
  - `Botao`: prop `formato?: 'bloco' | 'pilula'` (default `'bloco'`, `rounded-md`; `'pilula'` usa `rounded-full`).
  - `CampoDataBR` / `CampoHoraBR` (`web/components/ui/campo-data-hora.tsx`): recebem `valor` ISO (`YYYY-MM-DD` / `HH:MM`) e `aoMudar(iso: string)`, exibindo/editando `dd/mm/aaaa` e `HHhMM`.

### 4. O que é sequencial e por quê
- **Onda 0** (Base Design System `0.1` + Base API Go `0.2`) roda em paralelo entre si, mas **antes** das ondas de telas, porque as telas consomem os novos raios, `Botao`, `CampoDataBR`/`CampoHoraBR` e os campos opcionais da API.
- **Ondas 1, 2 e 3** (telas do atleta e telas do admin) dependem apenas da Onda 0 (e, em áreas sensíveis, a implementação depende dos testes escritos antes) e podem rodar até 4 fatias em paralelo por vez, pois cada fatia toca arquivos disjuntos.
- **Onda 4 (`4.1`)** é sequencial e única por natureza: só pode rodar depois que todas as fatias de implementação estiverem integradas na `dev`, para executar a validação completa (`scripts/validar.ps1`) e auditar o conjunto das 30 telas contra o Stitch.

## Risks / Trade-offs

- **[Ajuste global de raios pode quebrar asserts de testes unitários antigos]** → Atualizar os testes unitários dos componentes UI na própria fatia 1.1 e validar com `scripts/validar.ps1 -Parte web`.
- **[Mascara manual de data/hora pode aceitar datas inválidas como 31/02]** → Validar no utilitário `formato-data-hora.ts` com verificação real de calendário antes de emitir valor ISO, coberto por testes unitários.
- **[Consultas de indicadores na API (frequência, valor em aberto) em categorias vazias]** → Retornar `0` ou `null` de forma segura (sem divisão por zero) e cobrir com testes Go na fatia 1.2.
- **[Sobreposição visual em `390x844` após ajustar espaçamentos]** → Conferir padding inferior (`pb-24` ou equivalente) em todas as telas com barra inferior fixa, em especial `A22` e `A11`.

## Migration Plan

- Nenhuma migração de banco de dados necessária.
- Rollback: `git revert` dos PRs de cada fatia na branch `dev` reverte isoladamente qualquer tela ou ajuste aditivo de API sem impacto em dados persistidos.
