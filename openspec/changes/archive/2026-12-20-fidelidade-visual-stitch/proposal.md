# Proposal

Trilha: Completa
Orquestrador: agy · Revisor: Codex

## Why

A auditoria visual E2E (lote 7.5, revisão `4ee1b89`, 30 telas comparadas lado a lado com o protótipo do Google Stitch) mostrou que a implementação atual está visualmente inferior ao protótipo em raios de controles, hierarquia de telas, densidade de informação, formatação pt-BR de data/hora e uso de folhas (bottom sheets) versus páginas. A branch de testes E2E (`cobertura-e2e-integral`) permanece pausada até que o app atinja fidelidade visual fiel ao protótipo do Stitch, preservando toda a fluidez de animações (`siena-*`) e as decisões de produto já consolidadas.

## What Changes

Alinhar as 30 telas do app (`A01`–`A22` do atleta e `B01`–`B08` da administração), os componentes base do Design System e pequenas consultas da API Go ao protótipo oficial do Google Stitch (projeto Stitch `13847326871401280708`, acessível via MCP `stitch_1mcp_*` pelo orquestrador/revisor, espelhado em `screens/` e documentado no export `Divergencias-visuais-Siena.docx`).

### Decisões de produto preservadas (confirmadas pelo Lucas)
1. **Acesso, cadastro e recuperação (`A02`–`A06`, `A20`)**: manter todas as regras vigentes (identificador e-mail ou telefone, segundo contato opcional, política de senha 9+ caracteres com maiúscula/número/símbolo, posições e camisa em `A04` sem foto/apelido, recuperação assistida pela administração sem WhatsApp) e ajustar apenas o visual ao Stitch (raios, espaçamentos, tipografia, escudo, ícone Google, posição vertical e rodapé legal).
2. **Aniversários (`A10`)**: adotar o visual do Stitch (cartão dourado para aniversariante do dia, destaque visual, categoria/posição quando disponíveis e seção do mês seguinte), mantendo a idade oculta por privacidade.
3. **API, folhas e `B08` (Novo evento)**: permitir pequenos ajustes na API Go para fornecer dados presentes no layout do Stitch (frequência do atleta, total de membros do clube, resumo financeiro mensal, indicadores do painel admin e aniversariantes do mês seguinte); usar bottom sheet em `A12` (Pagar com PIX) e `A19` (Ficha do membro); apresentar `B08` (Novo evento) em página inteira fiel ao Stitch, mantendo os tipos de evento atuais (`Jogo`, `Amistoso`, `Seletiva`, `Confraternização`), seleção explícita de audiência e campo de descrição.
4. **Raios de borda e controles**: alinhar os raios de borda em `tailwind.config.js` e nos componentes base (`Botao`, campos, cartões) ao protótipo do Stitch (controles e botões de bloco mais retos em vez de `rounded-full` generalizado, reservando pílulas para ações inline/chips), além de garantir formatação brasileira (`dd/mm/aaaa` e `08h00`) nos campos e exibições de data/hora.

### Referência visual
- **Protótipo Google Stitch (fonte oficial)**: projeto `13847326871401280708` (`stitch_1mcp_list_screens` / `stitch_1mcp_get_screen`), telas `A01`–`A22` e `B01`–`B08`.
- **Espelho local no repositório**: diretório `screens/a01-boas-vindas/` até `screens/b08-admin-evento/`.
- **Auditoria de divergências**: `Divergencias-visuais-Siena.docx`, galeria HTML `comparacoes-visuais-8.5` e revisões `*--revisao.json` da branch `Testes-E2E`.

### Fora de escopo
- Telas de Landing Page e CMS do projeto Stitch (`LP01`–`LP05`).
- Alteração de regras de negócio de autenticação (Google OAuth real, login só por celular, checkbox "Manter conectado", envio de código por WhatsApp) ou entrega de Web Push real.
- Exposição de idade/ano de nascimento de outros atletas em `A10` ou `A19`.
- Reexecução da suíte completa de baselines E2E da branch `Testes-E2E` (fica para a retomada daquela branch após o merge deste change na `dev`).

### Dependências novas e Migração
- **Dependências novas**: nenhuma.
- **Migração**: nenhuma (os indicadores e listas adicionais usam tabelas e colunas já existentes no PostgreSQL).

## Capabilities

### New Capabilities
<!-- Nenhuma nova capability: todas as 30 telas já pertencem aos specs existentes. -->

### Modified Capabilities
- `design-system-web`: alinhar raios de borda dos tokens e componentes base (`Botao` bloco vs pílula, campos, cartões), padronizar formatação pt-BR de data/hora (`dd/mm/aaaa`, `08h00`) e preservar animações `siena-*`.
- `onboarding-atleta`: alinhar fidelidade visual de `A01`–`A06` e `A20` (escudo, ícone Google, hierarquia vertical, controles e rodapé legal) mantendo todas as regras vigentes.
- `inicio-atleta`: alinhar `A07`/`A08` ao layout do Stitch (cartão herói com frequência do atleta, faixa colorida de cobrança, resposta direta de presença no card do treino, seção mensal de agenda).
- `agenda`: alinhar `A09` (aba Competições, semana iniciando no domingo, busca, selo Convocação aberta), `A10` (cartão dourado, destaque de hoje, mês seguinte, categoria/posição sem idade) e `B08` (página inteira mantendo tipos vigentes, audiência e descrição).
- `financeiro-pix`: alinhar `A11` (escudo, total em aberto com "Pagar tudo", chave PIX copiável), `A12` (bottom sheet sobre Cobranças, QR com escudo, código legível e estado sem código), `B06` (resumo mensal no topo) e `B07` (repetição e prévia visíveis).
- `treinos-e-presenca`: alinhar `A13`/`A14` (faixa de 7 dias, composição da folha de justificativa com aviso à comissão) e `B03` (faixa horizontal sem corte).
- `ligas-e-convocacao`: alinhar `A15`/`A16`/`A17` (abas Disponibilidade/Convocados, taxa, apresentação, data de publicação e nomes sem truncamento em `A16`, ação "Lembrar quando publicar" em `A17`) e `B04`/`B05` (composição visual alinhada ao Stitch).
- `diretorio-do-clube`: alinhar `A18` (cidade, fundação, total de membros e nomes sem truncamento) e `A19` (bottom sheet sobre o diretório com frequência, convocações e ano de entrada quando disponíveis).
- `central-notificacoes`: alinhar indicador do sino para ponto discreto (mantendo `aria-label` acessível) e agrupamento/rodapé de `A21`.
- `perfil-atleta`: alinhar composição de `A22` e corrigir espaçamento inferior para que a barra de navegação não cubra as preferências.
- `painel-administrativo`: alinhar `B01` (presença média, valor em aberto, grade Lançar, bloco Próximos da categoria e seletor de categoria sem quebra de linha) e `B02` (fidelidade visual mantendo busca de recuperação e abas).

## Impact

- **Frontend (`web/` e raiz)**: `tailwind.config.js`, `styles/siena-motion.css` (preservação), componentes base em `web/components/ui/`, páginas e componentes de atleta (`web/app/(atleta)/`, `web/app/cadastro/`, `web/app/login/`, `web/app/recuperar-senha/`, `web/app/page.tsx`) e administração (`web/app/admin/`, `web/components/admin/`).
- **Backend (`api/`)**: ajustes pontuais e retrocompatíveis (campos adicionais opcionais) em `api/internal/httpapi/inicio.go`, `api/internal/agenda/consulta_atleta.go` + `api/internal/httpapi/agenda_atleta.go`, `api/internal/clube/consulta.go` + `api/internal/httpapi/clube.go`, `api/internal/financeiro/consultas.go` + `api/internal/httpapi/consultas_financeiras.go`, e `api/internal/cadastro/painel.go` + `api/internal/httpapi/painel.go`.
- **Testes**: atualização dos testes unitários Vitest em `web/` e Go `go test` em `api/` para cobrir os novos contratos e componentes, validados por `powershell -NoProfile -File scripts/validar.ps1`.
