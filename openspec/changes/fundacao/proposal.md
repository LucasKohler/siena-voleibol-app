Orquestrador: Claude · Revisor: Gemini

# Proposal

## Why

O repositório tem o planejamento (`PLANEJAMENTO.md`), o design system e as 30 telas de referência, mas ainda não tem código: não existem `web/` nem `api/`, banco, ambiente local nem CI. Os changes 2 a 7 (autenticação, início, treinos, ligas, financeiro e agenda) dependem de uma base comum. Se ela não vier antes, cada change reinventa a estrutura, os tokens visuais e os componentes, e as telas divergem do Siena Design System v1.1.

## What Changes

- **Monorepo:** cria `web/` (Next.js + React + TypeScript, npm) e `api/` (Go) na raiz, ao lado de `PLANEJAMENTO.md`, `screens/`, `docs/`, `tailwind.config.js` e `styles/`.
- **API Go:** servidor HTTP com configuração por variáveis de ambiente, `GET /api/healthz` e `GET /api/readyz`, erro JSON padronizado, log estruturado e desligamento gracioso.
- **Banco:** PostgreSQL com migrações SQL versionadas e embutidas no binário da API, mais a primeira migração: a tabela `categories` com as 4 categorias do clube (`masc_comp`, `masc_base`, `fem_comp`, `fem_base`).
- **Design system no Next:** `web/` consome direto o `tailwind.config.js` e o `styles/siena-motion.css` da raiz (fonte única), carrega Plus Jakarta Sans e Material Symbols hospedadas pelo próprio app e traz 5 componentes base testados: `Botao`, `Card`, `BottomSheet`, `Toast` e `BarraInferior` (variantes atleta e admin), mais uma página de catálogo só em desenvolvimento.
- **Shell PWA:** layout raiz em pt-BR com a coluna mobile de 390px, manifest, ícones gerados a partir do escudo, service worker com página offline e sem cache de `/api/*`.
- **Ambiente local:** `docker compose` sobe só as dependências (PostgreSQL e SeaweedFS, S3 compatível); `api/` e `web/` rodam nativos. `scripts/dev.ps1` sobe tudo, e arquivos `.env.example` documentam as variáveis sem segredos.
- **CI:** um workflow do GitHub Actions roda `scripts/validar.ps1` em todo push e PR, com PostgreSQL de serviço para os testes de banco.
- **Decisões registradas no design para os próximos changes** (sem implementação aqui): sessão em cookie com store no banco (`alexedwards/scs`) para a autenticação, storage S3 compatível (SeaweedFS local) para os comprovantes, e proxy `/api/*` pelo Next para manter uma origem só.

## Capabilities

### New Capabilities
- `api-plataforma`: processo HTTP da API em Go, com configuração, health/readiness, formato de erro, logs e desligamento.
- `banco-de-dados`: conexão PostgreSQL, migrações versionadas e o catálogo fixo das 4 categorias.
- `design-system-web`: tokens, tipografia, ícones, motion e os componentes base (`Botao`, `Card`, `BottomSheet`, `Toast`, `BarraInferior`) do app web.
- `app-shell-pwa`: layout raiz, manifest, ícones, service worker, página offline e proxy `/api/*` do app web.

### Modified Capabilities
- Nenhuma (o projeto ainda não tem specs).

## Referência visual

- Tokens e motion: `docs/DESIGN.md`, `tailwind.config.js` e `styles/siena-motion.css`.
- Barra inferior do atleta: `screens/a07-inicio-competicao/InicioCompeticao.html` (5 itens: Início, Agenda, Treino, Convocações, Cobranças; item ativo em `text-carmim-600` com pílula `bg-carmim-100`; ponto `bg-carmim-600` de pendência; `sticky bottom-0`, `bg-surface-container/95`, `backdrop-blur-md`, `border-t border-outline`).
- Barra inferior do admin: `screens/b01-admin-painel/AdminPainel.html` (Painel, Agenda, Treinos, Convocações, Financeiro).
- Bottom sheet e toast: `screens/a12-cobrancas-pix/CobrancasPix.html` (painel `rounded-t-xl` com `siena-sheet-panel`, botão `×` de 40px, scrim; toast escuro `bg-noite` no topo com `siena-toast`) e `screens/a13-treino-presenca/TreinoPresenca.html` (toast com ação `Alterar`).
- Coluna mobile: todas as telas usam `max-w-[390px] mx-auto bg-surface`.
- Escudo: `assets/images/escudo_ae_siena.png` (150×150).

Este change não entrega nenhuma tela do inventário (`A01`–`A22`, `B01`–`B08`). A página `/` é provisória e o catálogo de componentes só existe em desenvolvimento.

## Fora de escopo

- **Change 2 (`autenticacao-e-onboarding`):** `A01`–`A06`, `A20`, `B02`, login, cadastro, Google OAuth, sessão, tabelas `users` e `sessions`, RBAC em `/admin/*` e bloqueio de `pending_approval`.
- **Change 3 (`inicio-e-clube`):** `A07`, `A08`, `A18`, `A19`, `A21`, `A22`, `B01`, o seletor de categorias com badges e o filtro global por categoria. A `BarraInferior` sai daqui pronta, mas a navegação real entre abas entra no change 3.
- **Change 4 (`treinos-e-presenca`):** `A13`, `A14`, `B03`, Web Push e os jobs de lembrete -24h e -3h. O service worker deste change não trata eventos `push`.
- **Change 5 (`ligas-e-convocacao`):** `A15`–`A17`, `B04` e `B05`.
- **Change 6 (`financeiro-pix`):** `A11`, `A12`, `B06`, `B07`, `ClubSettings.pixCopyPaste`, upload de comprovantes e o cliente S3 na API. Aqui só o SeaweedFS sobe no ambiente local.
- **Change 7 (`agenda`):** `A09`, `A10` e `B08`.
- Hospedagem, domínios, deploy e ambiente de produção.
- Ícones do PWA a partir de escudo em alta resolução ou SVG: o arquivo ainda não existe, então os ícones saem provisórios do PNG de 150px.
- Modo escuro, internacionalização e qualquer compartilhamento de design system com o `siena-landing`.

## Impact

- **Código novo:** `web/`, `api/`, `docker-compose.yml`, `scripts/dev.ps1` e `.github/workflows/validar.yml`.
- **Arquivos existentes:** `tailwind.config.js` e `styles/siena-motion.css` passam a ser importados pelo build do `web/` (sem mudar o conteúdo). `scripts/validar.ps1` não muda: ele já detecta `api/go.mod` e `web/package.json`. `.gitignore` ganha `node_modules/`, `.next/` e afins.
- **Dependências novas:** Go: `pgx/v5` e `goose/v3`. Web: Next.js, React, Tailwind CSS v4, Vitest, Testing Library, ESLint e `material-symbols`.
- **Ferramentas locais:** Docker (Compose) para PostgreSQL e SeaweedFS; Go e Node já estão instalados.
- **Fluxo v10:** o shell dos workers DeepSeek só roda o validador, por isso a instalação de dependências (`npm install`, `go get`, `go mod tidy`) e o `docker compose` ficam com o orquestrador.
