# Design

## Context

Motivação e escopo estão em `proposal.md`; o comportamento esperado, nos specs `api-plataforma`, `banco-de-dados`, `design-system-web` e `app-shell-pwa`.

### Mapa de contexto (o que já existe)

| Arquivo | Papel neste change | Risco |
| :--- | :--- | :--- |
| `PLANEJAMENTO.md` | Fonte de verdade do produto, do modelo de dados e do checklist. | Nenhum: só leitura. |
| `tailwind.config.js` | Paleta, raios, espaçamentos, tipografia e motion oficiais. Formato v3 (`module.exports`) que também seta `globalThis.tailwind` para o CDN. | O Tailwind v4 lê esse formato via `@config`, sem suporte a `safelist`/`corePlugins` (o arquivo não usa nenhum dos dois). |
| `styles/siena-motion.css` | Classes `siena-*`, keyframes e o bloco `prefers-reduced-motion`. Tem um `@layer utilities` com `.tabular-nums`. | O `@layer` vira camada CSS nativa no v4. Se o build reclamar, a solução muda o import, nunca o arquivo. |
| `assets/images/escudo_ae_siena.png` | Escudo de 150×150 para a interface e origem provisória dos ícones do PWA. | Upscale para 512px fica borrado. |
| `screens/**` | 30 telas HTML do Stitch (algumas com ~800 KB de base64). Referência visual da barra inferior, do sheet e do toast. | A detecção automática de classes do Tailwind não pode varrer essa pasta (lenta e polui o CSS). |
| `docs/DESIGN.md`, `docs/revisao-ux-app.md` | Regras do design system e ajustes de UX (toast de 2,4s, scrim até 55%, barra `sticky`). | Nenhum. |
| `scripts/validar.ps1` | Roda `go vet` e `go test` se houver `api/go.mod`; `npm run lint`, `typecheck` (ou `tsc --noEmit`) e `npm test` se houver `web/package.json`. Fixa `CI=true`. | Não roda `next build` nem sobe banco. |
| `opencode.jsonc` | Workers DeepSeek só podem rodar o validador, `git diff/status` e `orca orchestration` no shell. | Workers não instalam dependências nem sobem containers. |

Ferramentas confirmadas na máquina: Go 1.26, Node 26, npm 11 e Docker 29. Remoto: `github.com/LucasKohler/siena-voleibol-app`.

## Goals / Non-Goals

**Goals:**
- Deixar a estrutura, as convenções e os componentes que os changes 2 a 7 só vão estender, sem rediscutir a base.
- Uma fonte só para tokens, motion e escudo: os arquivos da raiz.
- Validador verde localmente a cada tarefa, e no CI a partir do grupo 4 de tarefas (quando o `web/` já compila).
- Registrar já as decisões que os próximos changes consomem (sessão, storage, proxy) para não reabri-las.

**Non-Goals:**
- Nenhuma regra de negócio, tabela de domínio além de `categories`, nem endpoint além de health e readiness.
- Sem deploy, Dockerfile de produção, HTTPS nem domínio.
- Sem cliente S3, sem sessão e sem Web Push no código deste change.

## Decisions

### D1. Estrutura do monorepo

```text
siena-voleibol-app/
├── api/                              Go (módulo github.com/LucasKohler/siena-voleibol-app/api)
│   ├── cmd/api/main.go               um binário: `api` (servidor) e `api migrate up|down|status`
│   └── internal/
│       ├── config/                   leitura e validação das variáveis de ambiente
│       ├── httpapi/                  roteador, middlewares (request id, log, recover) e erros JSON
│       ├── db/                       pool pgx, readiness e migrações
│       │   └── migrations/           0001_categories.sql, … (embutidas com go:embed)
│       └── dbtest/                   helper de testes: cria e apaga um banco temporário
├── web/                              Next.js (App Router) + TypeScript, npm
│   ├── app/
│   │   ├── layout.tsx                html pt-BR, coluna 390px, fontes, ToastProvider, registro do SW
│   │   ├── globals.css               Tailwind v4 + @config da raiz + @import do motion da raiz
│   │   ├── page.tsx                  página inicial provisória (escudo + nome)
│   │   ├── offline/page.tsx          página offline
│   │   ├── catalogo/page.tsx         catálogo dos componentes (404 em produção)
│   │   └── manifest.ts               web app manifest
│   ├── components/
│   │   ├── ui/                       botao, card, bottom-sheet, toast, barra-inferior, icone
│   │   └── pwa/registrar-sw.tsx
│   ├── lib/cx.ts                     junta classes (sem dependência)
│   ├── public/sw.js                  service worker escrito à mão
│   ├── public/icons/                 icon-180.png, icon-192.png, icon-512.png (gerados)
│   ├── scripts/gerar-icones.mjs      gera os ícones a partir do escudo da raiz
│   └── test/                         setup do Vitest e testes de tokens, SW e ícones
├── docker-compose.yml                PostgreSQL 17 e SeaweedFS (só dependências)
├── .env.example                      variáveis locais documentadas, sem segredo real
├── scripts/dev.ps1                   sobe compose, migra, roda api e web
├── scripts/validar.ps1               (já existe, sem mudança)
├── .github/workflows/validar.yml     CI
├── tailwind.config.js, styles/, assets/, docs/, screens/, PLANEJAMENTO.md   (já existem)
```

Por quê: `api/` e `web/` são os nomes que o validador já detecta. Cada um tem seu gerenciador (Go modules e npm), sem workspace na raiz, porque não há código compartilhado entre Go e TypeScript.

### D2. API: biblioteca padrão do Go, sem framework
- Roteamento com o `http.ServeMux` do Go (padrões com método, como `GET /api/healthz`). Um `NotFound`/`MethodNotAllowed` próprio garante o erro JSON do spec (o mux padrão responde texto puro, então o roteador envolve o mux e reescreve 404/405).
- Middlewares em cadeia, nesta ordem: request id → log → recover. Log com `log/slog` em JSON no stdout.
- Erros: um helper único escreve `{"error":{"code","message"}}`. Códigos desta base: `not_found`, `method_not_allowed`, `internal`, `not_ready`.
- Configuração: `DATABASE_URL` (obrigatória) e `API_ADDR` (padrão `:8080`). A mensagem de erro cita o nome da variável e nunca o valor.
- Desligamento: `signal.NotifyContext` (SIGINT/SIGTERM) + `http.Server.Shutdown` com prazo de 10s.
- Alternativas: chi ou echo. Rejeitadas porque o mux da biblioteca padrão já cobre método e curinga desde o Go 1.22, e a regra é não adicionar dependência sem necessidade.

### D3. Banco: PostgreSQL 17 com pgx e goose
- Driver `github.com/jackc/pgx/v5` com `pgxpool`. O fuso da sessão vai em `RuntimeParams["timezone"] = "UTC"` na configuração do pool.
- Migrações com `github.com/pressly/goose/v3`, arquivos `.sql` com `-- +goose Up` e `-- +goose Down`, embutidos via `embed.FS` e executados sobre `stdlib.OpenDBFromPool`. Numeração sequencial (`0001_`, `0002_`…), não por timestamp, para evitar colisão entre branches de change.
- O servidor não migra ao subir. Migrar é passo explícito (`api migrate up`) no `dev.ps1`, no CI e, no futuro, no deploy.
- Readiness: `Ping` com timeout de 2s + comparação da versão do banco (`goose.GetDBVersion`) com a maior versão embutida.
- Consultas em SQL escrito à mão com pgx, sem ORM.
- Convenções para os próximos changes: tabelas e colunas em `snake_case` e inglês (como o modelo do PLANEJAMENTO); chaves `uuid` com `gen_random_uuid()`, exceto catálogos com id semântico (como `categories`); `created_at`/`updated_at timestamptz not null default now()`; enums como `text` + `CHECK`, que mudam por migração simples; dinheiro em centavos (`bigint`); exibição em `America/Sao_Paulo`.
- Primeira migração:
  ```sql
  CREATE TABLE categories (
    id         text PRIMARY KEY,
    name       text NOT NULL UNIQUE,
    gender     text NOT NULL CHECK (gender IN ('male','female')),
    level      text NOT NULL CHECK (level IN ('competition','base')),
    sort_order smallint NOT NULL UNIQUE
  );
  INSERT INTO categories VALUES
    ('masc_comp','Masculino Competição','male','competition',1),
    ('masc_base','Masculino Base','male','base',2),
    ('fem_comp','Feminino Competição','female','competition',3),
    ('fem_base','Feminino Base','female','base',4);
  ```
- Testes de banco: `dbtest.New(t)` lê `SIENA_TEST_DATABASE_URL` (conexão de superusuário ao banco `postgres`), cria `siena_test_<aleatório>`, devolve a URL e apaga com `DROP DATABASE … WITH (FORCE)` no `t.Cleanup`. Sem a variável, o teste chama `t.Skip`. Com `SIENA_EXIGIR_BANCO_TESTE=1` (só no CI), a falta da variável vira falha. Não dá para usar `CI` para isso, porque o validador fixa `CI=true` também na máquina local.
- Alternativas: golang-migrate (CLI separada, embed menos direto) e Atlas (declarativo, mais pesado). sqlc fica para quando houver consultas de domínio, se fizer falta.

### D4. Autenticação e sessão (decisão para o change 2, sem código aqui)
- `github.com/alexedwards/scs/v2` com store em PostgreSQL (`pgxstore`): sessão opaca no banco, revogável na hora (recusa, reclassificação, logout).
- Cookie `siena_sessao`: `HttpOnly`, `Secure` (fora do localhost), `SameSite=Lax`, `Path=/`. CSRF: `SameSite=Lax` + checagem do cabeçalho `Origin` em métodos não seguros.
- Senha com argon2id (`golang.org/x/crypto/argon2`). Google com `golang.org/x/oauth2` + validação do ID token.
- Alternativa rejeitada: JWT, porque revogar ao recusar ou reclassificar exigiria lista de bloqueio.

### D5. Storage dos comprovantes (decisão para o change 6, sem código aqui)
- API S3 compatível: bucket privado `comprovantes`, upload passando pela API (validação de tipo e tamanho) e leitura por URL assinada de curta duração só para o admin e o dono.
- Local: SeaweedFS (S3 compatível) no compose, com o bucket criado por um job `amazon/aws-cli`. O MinIO foi a 1ª escolha, mas as imagens `minio/minio` e `minio/mc` deixaram de ser distribuídas (Docker Hub e quay.io); decisão do Lucas em 2026-12-06. Produção: provedor S3 compatível escolhido junto com a hospedagem.
- A biblioteca cliente (minio-go ou aws-sdk-go-v2) é escolhida no change 6. Isso não muda nada aqui.

### D6. Uma origem só: o Next encaminha `/api/*`
- `next.config.ts` tem `rewrites` de `/api/:path*` para `${API_URL}/api/:path*` (padrão `http://localhost:8080`). O navegador só fala com a origem do web: cookie de sessão first-party, sem CORS e sem `SameSite=None` (que o Safari do PWA no iOS trata mal).
- A API mantém o prefixo `/api` nas rotas, para funcionar igual atrás de qualquer proxy reverso no futuro.
- Alternativa rejeitada: API em subdomínio com CORS e cookie cross-site.

### D7. Web: Next.js + Tailwind v4 consumindo os arquivos da raiz
- Next.js estável mais recente com App Router, React e TypeScript `strict`, fixados pelo `package-lock.json`. Node 26 LTS no CI, a mesma versão da máquina local (`engines.node >= 24`).
- `next.config.ts` define `turbopack.root` (e `outputFileTracingRoot`) na raiz do repositório, para permitir importar `../tailwind.config.js`, `../styles/siena-motion.css` e `../assets/...`.
- `app/globals.css`:
  ```css
  @import "tailwindcss" source("../");          /* varre só web/, nunca screens/ */
  @config "../../tailwind.config.js";
  @import "../../styles/siena-motion.css";
  ```
- Fontes com `@fontsource/plus-jakarta-sans` (500/600/700/800) e ícones com o pacote `material-symbols` (Outlined), importados no layout. Por que não `next/font`: ele renomeia a família (`__Plus_Jakarta_Sans_xxx`), e o `tailwind.config.js` da raiz usa o nome literal `"Plus Jakarta Sans"`. Assim as duas coisas batem sem tocar no arquivo da raiz, e as fontes funcionam offline.
- Escudo: importado de `../../assets/images/escudo_ae_siena.png` com `next/image`, sem cópia em `public/`.
- Scripts do `package.json`: `dev`, `build`, `start`, `lint` (`eslint .` com flat config e `eslint-config-next`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`) e `icones` (`node scripts/gerar-icones.mjs`).
- Testes: Vitest + jsdom + Testing Library (`react`, `user-event`, `jest-dom`) e `@vitejs/plugin-react`. Os testes de tokens processam o `app/globals.css` real com `postcss` + `@tailwindcss/postcss` e checam o CSS gerado (cenários do requisito "Fonte única de tokens e motion").

### D8. Componentes base
- Em `web/components/ui/`, com nomes em português como no restante do app: `Botao`, `Card`, `BottomSheet`, `ToastProvider` + `useToast`, `BarraInferior` e `Icone` (span `material-symbols-outlined` com `aria-hidden`).
- Sem biblioteca de componentes nem de diálogo. O `BottomSheet` é um portal com `role="dialog"`, foco preso, `Esc`, scrim e trava de rolagem, feito à mão. O `<dialog>` nativo ficou de fora porque o jsdom não implementa `showModal` e os cenários do spec precisam ser testáveis.
- Toast: um só por vez, num provider montado no layout raiz, com sumiço em 2.400ms (`setTimeout`, testado com fake timers).
- Rotas da `BarraInferior`, válidas para os próximos changes. Atleta: `/inicio`, `/agenda`, `/treino`, `/convocacoes`, `/cobrancas`. Admin: `/admin`, `/admin/agenda`, `/admin/treinos`, `/admin/convocacoes`, `/admin/financeiro`. Um item fica ativo quando a rota é igual ou começa com `<rota>/`, mas `/admin` (Painel) só com a rota exata. Ícones conforme as telas: `home`, `calendar_today`, `assignment`, `campaign`, `account_balance_wallet` (atleta) e `dashboard` no lugar de `home` (admin).
- Classes copiadas das telas do Stitch (A07, B01, A12), sem reinventar o visual.

### D9. PWA sem biblioteca
- Manifest por `app/manifest.ts`. Ícones PNG estáticos em `public/icons/`, gerados por `scripts/gerar-icones.mjs` com `sharp` (dependência de desenvolvimento): escudo centralizado em 60% da tela, sobre fundo `#F7F3EF`, o que atende a zona segura do `maskable`. Quando chegar o escudo em alta resolução, troca-se a origem e o script roda de novo.
- `public/sw.js` escrito à mão, com a constante `VERSAO` no nome do cache:
  - `install`: pré-armazena `/offline` e os ícones.
  - `activate`: apaga caches de outras versões e chama `clients.claim()`.
  - `fetch`: ignora não-GET, outra origem e `/api/*` (vai direto à rede). Navegação: rede, e na falha a cópia de `/offline`. `/_next/static/*` (com hash): cache-first. O resto vai à rede sem gravar.
  - Sem handler de `push` (fica para o change 4).
- `next.config.ts` serve `/sw.js` com `Cache-Control: no-cache`.
- Registro num componente cliente no layout, só se `process.env.NODE_ENV === 'production'` e `'serviceWorker' in navigator`.
- Teste do SW: o Vitest carrega `public/sw.js` num `vm` com `self`, `caches` e `fetch` falsos e dispara os eventos.
- Alternativas: Serwist ou next-pwa. Rejeitadas pela regra de mudança mínima: o SW tem menos de 80 linhas e fica testável.

### D10. Ambiente local: compose só para dependências
- `docker-compose.yml` na raiz:
  - `postgres:17-alpine` na porta 5432, com volume nomeado e healthcheck (`pg_isready`).
  - `chrislusf/seaweedfs` (`server -dir=/data -s3 -s3.port=8333`) na porta 8333 (API S3), com volume e healthcheck em `/healthz`. Credenciais por `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, vindas de `S3_ACCESS_KEY`/`S3_SECRET_KEY`.
  - Job `s3-init` (`amazon/aws-cli`) que cria o bucket `comprovantes` privado e termina: `s3api head-bucket || s3 mb`, porque um segundo `mb` falha com `BucketAlreadyOwnedByYou`.
  - `POSTGRES_PORT` (padrão 5432) permite conviver com um PostgreSQL nativo já na 5432.
  - Credenciais locais vêm de variáveis com padrão de desenvolvimento (`${POSTGRES_PASSWORD:-siena}`), documentadas em `.env.example`. Não são segredo de produção.
- `scripts/dev.ps1`:
  1. `docker compose up -d --wait postgres s3` e depois `docker compose run --rm s3-init`. Um `up --wait` geral falha às vezes por ver o job já encerrado (exited 0).
  2. Define `DATABASE_URL` (se vazia) apontando para o compose.
  3. `go run ./cmd/api migrate up`.
  4. Sobe a API (`go run ./cmd/api`) como job em segundo plano e o `npm run dev` em primeiro plano.
  5. No Ctrl+C, encerra o job da API.
- Portas: web 3000, API 8080, PostgreSQL 5432 (ou `POSTGRES_PORT`), S3 8333.
- Para os testes de banco locais: `SIENA_TEST_DATABASE_URL=postgres://siena:siena@localhost:5432/postgres?sslmode=disable` (documentado no `.env.example`).

### D11. CI: GitHub Actions em Linux
- `.github/workflows/validar.yml` em `push` e `pull_request`, `ubuntu-latest`, com service `postgres:17`.
- Passos:
  1. `actions/setup-go` (versão do `api/go.mod`) e `actions/setup-node` (26, cache npm).
  2. `npm ci` em `web/`.
  3. `pwsh -NoProfile -File scripts/validar.ps1` com `SIENA_TEST_DATABASE_URL` e `SIENA_EXIGIR_BANCO_TESTE=1`.
  4. `npm run build` em `web/`.
- Por que Linux: service containers só funcionam em runner Linux, e o validador roda igual em `pwsh`. O build entra porque o validador não compila o Next, e um import da raiz quebrado só aparece no build.

### D12. Execução no fluxo v10
- O shell dos workers só roda o validador. Por isso o orquestrador faz, com motivo `sem acesso` no log: `go get`/`go mod tidy`, `npm install`, `npm run icones`, `docker compose up` e a conferência com banco (`SIENA_TEST_DATABASE_URL` definida).
- Para destravar os workers, a tarefa 1.1 instala de uma vez todas as dependências listadas em D2, D3, D7 e D9.
- Banco não é área sensível de dinheiro nem de autenticação, mas é integridade de dados. Por isso as migrações seguem o par teste → implementação.

## Risks / Trade-offs

- [Imports fora de `web/` quebram no Turbopack] → `turbopack.root` e `outputFileTracingRoot` na raiz, mais `npm run build` no CI. Se ainda falhar, o plano B é um passo de build que copia os dois arquivos para `web/.siena/` (ignorado no git), mantendo a raiz como fonte única.
- [`@layer utilities` do `siena-motion.css` no Tailwind v4] → o teste de tokens pega a falha. A correção mexe só no import (por exemplo, importar no `layout.tsx` em vez do `globals.css`), nunca no arquivo da raiz.
- [Material Symbols completo pesa ~3 MB] → aceitável para a base. Subconjunto de ícones fica como melhoria futura, sem mudar componente.
- [Ícones borrados a partir do PNG de 150px] → provisórios e registrados como pendência. A troca é só rodar o script com a nova origem.
- [Testes de banco pulados na máquina do worker] → o worker valida a lógica sem banco, o orquestrador confere com o compose de pé e o CI exige banco (`SIENA_EXIGIR_BANCO_TESTE=1`).
- [Workers sem `npm install`] → dependências instaladas de uma vez na tarefa 1.1. Se um worker precisar de pacote novo, ele pede (`ask`) em vez de editar o `package.json`.
- [Service worker servindo versão velha] → `sw.js` com `no-cache`, `VERSAO` no nome do cache e limpeza no `activate`. Nada de HTML nem `/api` em cache.
- [Credenciais de desenvolvimento no compose] → valores só locais, sobrescrevíveis por `.env` (ignorado pelo git). Nenhum segredo de produção no repositório.

## Migration Plan

Projeto novo, sem dados nem usuários: não há migração de produção nem rollback a planejar. Deploy fica para depois (fora de escopo). Para reverter este change, basta reverter o merge.

## Open Questions

- Biblioteca cliente S3 (minio-go ou aws-sdk-go-v2): decidida no change 6.
- Escudo em alta resolução ou SVG para os ícones definitivos: depende do clube enviar o arquivo.
