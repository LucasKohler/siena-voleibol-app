# Tasks

Convenções deste change:
- **VALIDADOR** de toda tarefa `[opencode]`: `powershell -NoProfile -File scripts/validar.ps1`. Pronto só quando ele passar.
- O worker só mexe nos **ALVOS**. Precisa de pacote novo ou de outro arquivo? Pede ao orquestrador (`ask`) e não edita `package.json` nem `go.mod`.
- Tarefas `[claude]` são do orquestrador: verificação, ou passo que o shell do worker não roda (`npm install`, `go get`, `docker compose`, scripts). Esses passos entram no log com motivo `sem acesso` (design D12).
- Testes de banco usam `dbtest.New(t)` e pulam sem `SIENA_TEST_DATABASE_URL`. O orquestrador confere com o compose de pé.

## 1. Preparação

- [x] 1.1 [claude] (sem acesso) Instalar as dependências de uma vez (design D2, D3, D7 e D9).
  - Go: `go mod init github.com/LucasKohler/siena-voleibol-app/api` em `api/`, depois `go get github.com/jackc/pgx/v5 github.com/pressly/goose/v3`.
  - Web, em `web/`: `npm init -y`, com `"private": true` e sem o script `test` padrão.
  - Dependências: `next react react-dom @fontsource/plus-jakarta-sans material-symbols`.
  - Dependências de desenvolvimento: `typescript @types/node @types/react @types/react-dom tailwindcss @tailwindcss/postcss postcss eslint eslint-config-next vitest jsdom @testing-library/react @testing-library/user-event @testing-library/jest-dom @vitejs/plugin-react sharp`.
  - Verificação: `api/go.mod`, `api/go.sum`, `web/package.json` e `web/package-lock.json` existem; `npm ls --depth=0` sem erro; o VALIDADOR passa.
- [x] 1.2 [opencode] Ambiente de dependências locais.
  - ALVOS: `.gitignore`, `docker-compose.yml`, `.env.example`.
  - REF: design D10.
  - `.gitignore`: acrescentar `node_modules/`, `.next/`, `next-env.d.ts`, `*.tsbuildinfo` e `coverage/`, e a exceção `!.env.example`, porque a regra `.env.*` atual esconderia o exemplo.
  - `docker-compose.yml`: `postgres:17-alpine` com healthcheck `pg_isready` e volume; `chrislusf/seaweedfs` (S3 na 8333) com volume e healthcheck; job `s3-init` com `amazon/aws-cli` que cria o bucket privado `comprovantes` (`head-bucket || s3 mb`). O MinIO saiu: as imagens não são mais distribuídas (design D5/D10). Credenciais por `${VAR:-padrão_dev}`.
  - `.env.example`: `DATABASE_URL`, `API_ADDR`, `API_URL`, `SIENA_TEST_DATABASE_URL`, `POSTGRES_*` (com `POSTGRES_PORT`) e `S3_*`, com valores só de desenvolvimento e um comentário por linha.
  - Verificação: VALIDADOR; o orquestrador roda `docker compose up -d --wait postgres s3` e `docker compose run --rm s3-init`, confere os serviços `healthy` e o bucket `comprovantes` criado, e depois `git check-ignore .env.example` não retorna nada.

## 2. API base (spec `api-plataforma`)

- [x] 2.1 [opencode] Configuração por ambiente.
  - ALVOS: `api/internal/config/config.go`, `api/internal/config/config_test.go`.
  - Esqueleto: `type Config struct { Addr, DatabaseURL string }`; `func Load(getenv func(string) string) (Config, error)`. `Addr` vale `:8080` quando `API_ADDR` está vazia. Erro `"variável obrigatória ausente: DATABASE_URL"` sem o valor.
  - TESTES (table-driven): cenários "Variável obrigatória ausente", "Endereço de escuta padrão" e "Segredo não vaza no erro". O erro e o `String()`/`%v` da Config não contêm a senha da URL: implementar `LogValue()` (slog) mascarando a senha.
  - Verificação: VALIDADOR (`go test ./internal/config/...` verde).
- [x] 2.2 [opencode] HTTP: erros JSON, roteador, middlewares, `healthz` e `readyz`.
  - ALVOS: `api/internal/httpapi/{erros.go,roteador.go,middleware.go,saude.go}` e os `_test.go` correspondentes.
  - REF: design D2.
  - Esqueleto:
    - `func EscreverErro(w, status int, code, message string)`.
    - `func NovoRoteador(log *slog.Logger, pronto func(context.Context) error) http.Handler`, que registra `GET /api/healthz` e `GET /api/readyz` sobre `http.ServeMux` e envolve 404/405 no erro JSON (`not_found`, `method_not_allowed`).
    - Middlewares request id (`X-Request-Id`), log slog JSON (método, caminho, status, duração, request id) e recover (500 `internal`).
    - `readyz` chama `pronto` com timeout de 2s: `nil` → 200 `{"status":"ok"}`; erro → 503 `not_ready`.
  - TESTES com `httptest` e `pronto` falso:
    - Cenários de "Liveness" ("Processo vivo com banco fora do ar" = `pronto` sempre com erro e `healthz` 200) e de "Readiness" (200 e 503).
    - Todos os de "Formato de erro padronizado". O pânico vem de um handler de teste registrado num mux auxiliar via função exportada para teste.
    - Os de "Identificador de requisição e log estruturado": o log é capturado num `bytes.Buffer`.
  - Verificação: VALIDADOR.
- [x] 2.3 [opencode] Binário da API com desligamento gracioso (sem banco ainda).
  - ALVOS: `api/cmd/api/main.go`, `api/internal/servidor/servidor.go`, `api/internal/servidor/servidor_test.go`.
  - Esqueleto: `func Rodar(ctx context.Context, addr string, h http.Handler, log *slog.Logger) error`. Escuta, e no `ctx.Done()` faz `Shutdown` com prazo de 10s e retorna `nil`.
  - `main.go`: subcomando padrão = servidor. `config.Load(os.Getenv)`; em erro, mensagem em stderr e `os.Exit(1)`. `signal.NotifyContext` com SIGINT/SIGTERM. `pronto` provisório retorna erro `"banco não configurado"` (ligado ao banco em 3.2).
  - TESTES: cenário "Requisição em andamento durante o desligamento", com handler de 1s, cancelamento do ctx durante a requisição, resposta completa e `Rodar` retornando `nil`.
  - Verificação: VALIDADOR; o orquestrador roda `go run ./cmd/api` sem `DATABASE_URL` e confere a saída ≠ 0 citando a variável.

## 3. Banco e migrações (spec `banco-de-dados`; integridade de dados: testes primeiro)

- [x] 3.1 [opencode] Testes de banco a partir dos cenários, com stubs que compilam.
  - ALVOS: `api/internal/dbtest/dbtest.go`, `api/internal/db/db.go` (só stubs), `api/internal/db/db_test.go`, `api/internal/db/migrations/.gitkeep`.
  - REF: design D3.
  - `dbtest.New(t) string`: lê `SIENA_TEST_DATABASE_URL`. Sem ela, `t.Skip`; se `SIENA_EXIGIR_BANCO_TESTE=1`, `t.Fatal`. Cria `siena_test_<aleatório>` e devolve a URL; no `t.Cleanup`, `DROP DATABASE … WITH (FORCE)`.
  - Stubs (retornam `errors.New("não implementado")`):
    - `Abrir(ctx, url string) (*pgxpool.Pool, error)`
    - `MigrarSubir(ctx, *pgxpool.Pool) error`
    - `MigrarDescer(ctx, *pgxpool.Pool) error` (desce uma)
    - `MigrarStatus(ctx, *pgxpool.Pool, io.Writer) error`
    - `Pronto(ctx, *pgxpool.Pool) error`
  - TESTES, um por cenário do spec `banco-de-dados`:
    - Banco vazio recebe todas; toda migração é reversível (compara o dump de `information_schema.columns` e das constraints antes e depois).
    - Segunda execução do up; status lista as migrações.
    - Categorias presentes após migrar (ids, nomes, `gender`, `level` e ordem); id único; `level='juvenil'` rejeitado.
    - `SHOW timezone` = `UTC`.
    - `Pronto` com erro antes de migrar e `nil` depois.
    - "Servidor não migra ao subir" = `Abrir` não cria tabelas.
  - Verificação: VALIDADOR verde (os testes pulam sem banco). O orquestrador confere que cada cenário tem um teste com assert explícito.
- [x] 3.2 [opencode] Implementar banco, migração 0001 e comando `migrate`, sem alterar `db_test.go` nem `dbtest.go`.
  - ALVOS: `api/internal/db/db.go`, `api/internal/db/migrations/0001_categories.sql`, `api/cmd/api/main.go`.
  - REF: design D3 (SQL da migração, `RuntimeParams["timezone"]="UTC"`, goose com `embed.FS` e `stdlib.OpenDBFromPool`, numeração sequencial).
  - `main.go`: `api migrate up|down|status` usando a mesma config; `pronto` passa a ser `db.Pronto(ctx, pool)`. O servidor não migra ao subir.
  - Verificação: VALIDADOR; `git diff --stat` sem alteração nos arquivos de teste.
- [ ] 3.3 [claude] Verificar o banco de verdade.
  - Com o compose de pé, rodar `SIENA_TEST_DATABASE_URL=… SIENA_EXIGIR_BANCO_TESTE=1` + VALIDADOR, e `go test -v ./internal/db/...` sem nenhum `SKIP`.
  - Rodar `go run ./cmd/api migrate up` duas vezes e `migrate status`.
  - Subir a API e conferir `curl localhost:8080/api/readyz` = 200; com o Postgres parado, 503 `not_ready` e `healthz` 200.

## 4. Web base e CI (specs `design-system-web` e `app-shell-pwa`)

- [x] 4.1 [opencode] Ferramentas do `web/` e tokens da raiz.
  - ALVOS: `web/package.json` (só `scripts` e `engines`), `web/tsconfig.json`, `web/next.config.ts`, `web/postcss.config.mjs`, `web/eslint.config.mjs`, `web/vitest.config.mts`, `web/test/setup.ts`, `web/app/globals.css`, `web/lib/cx.ts`, `web/test/tokens.test.ts`, `web/test/fonte-unica.test.ts`.
  - REF: design D7.
  - Scripts: `dev`, `build`, `start`, `lint`=`eslint .`, `typecheck`=`tsc --noEmit`, `test`=`vitest run`, `icones`=`node scripts/gerar-icones.mjs`.
  - `next.config.ts`: `turbopack.root` e `outputFileTracingRoot` na raiz; `rewrites` de `/api/:path*` para `${process.env.API_URL ?? 'http://localhost:8080'}/api/:path*`; header `Cache-Control: no-cache` em `/sw.js`.
  - `globals.css` exatamente como no design D7. TS `strict`, alias `@/*`.
  - TESTES:
    - `tokens.test.ts` processa `app/globals.css` com `postcss([tailwindcss()])` (`from` = caminho real) e checa os cenários "Token da raiz chega ao CSS gerado" (usar `@source inline(...)` só no teste se nenhum componente ainda usar as classes) e "Classes de motion disponíveis".
    - `fonte-unica.test.ts` percorre `web/` (sem `node_modules`/`.next`) e garante o cenário "Nenhuma cópia dos arquivos da raiz".
    - Um teste de `next.config.ts` chama `rewrites()` e confere o destino com e sem `API_URL`.
  - Verificação: VALIDADOR.
- [x] 4.2 [opencode] Layout raiz e página inicial provisória.
  - ALVOS: `web/app/layout.tsx`, `web/app/page.tsx`, `web/test/layout.test.tsx`, `web/test/pagina-inicial.test.tsx`.
  - REF: design D7; coluna de `screens/a07-inicio-competicao/InicioCompeticao.html` (`w-full max-w-[390px] mx-auto bg-surface`, `min-h-dvh`).
  - Layout: `<html lang="pt-BR">`; importa `@fontsource/plus-jakarta-sans/{500,600,700,800}.css`, `material-symbols/outlined.css` e `./globals.css`; `body` com `bg-surface text-on-surface font-body antialiased`. `export const viewport = { width: 'device-width', initialScale: 1, themeColor: '#F7F3EF' }`; `metadata` com `title` "A.E. Siena Voleibol".
  - Página: escudo via `import escudo from '../../assets/images/escudo_ae_siena.png'` + `next/image` (alt "Escudo do A.E. Siena Voleibol") e o texto "A.E. Siena Voleibol".
  - TESTES:
    - Os exports `viewport` e `metadata` têm os valores do cenário "Atributos do documento".
    - O layout renderizado (`renderToStaticMarkup`) tem `lang="pt-BR"` e o contêiner `max-w-[390px] mx-auto`.
    - Cenário "Página inicial" com Testing Library (mock de `next/image` no setup).
  - Verificação: VALIDADOR.
- [x] 4.3 [opencode] CI no GitHub Actions.
  - ALVOS: `.github/workflows/validar.yml`.
  - REF: design D11. Gatilhos `push` e `pull_request`; `ubuntu-latest`; service `postgres:17` com healthcheck; `actions/setup-go` com `go-version-file: api/go.mod` e cache; `actions/setup-node` 26 com cache npm (`web/package-lock.json`).
  - Passos: `npm ci` em `web/`; `pwsh -NoProfile -File scripts/validar.ps1` com `SIENA_TEST_DATABASE_URL=postgres://siena:siena@localhost:5432/postgres?sslmode=disable` e `SIENA_EXIGIR_BANCO_TESTE=1`; `npm run build` em `web/`.
  - Verificação: VALIDADOR; YAML válido (o orquestrador confere a execução em 4.4).
- [ ] 4.4 [claude] Verificar o build, o proxy e o CI.
  - `npm run build` em `web/` passa.
  - Com a API de pé, `npm run dev` + `curl localhost:3000/api/healthz` = 200 `{"status":"ok"}` (cenário "Health pela origem do app").
  - Push da branch e workflow `validar` verde, com os testes de banco executados (log sem `SKIP` em `internal/db`).

## 5. Componentes base (spec `design-system-web`)

- [x] 5.1 [opencode] `Icone`, `Botao` e `Card`.
  - ALVOS: `web/components/ui/{icone.tsx,botao.tsx,card.tsx}`, `web/components/ui/__tests__/{botao,card}.test.tsx`.
  - REF: classes dos botões `Eu vou`/`Não vou` em `screens/a07-inicio-competicao/InicioCompeticao.html` e dos cards em `screens/a13-treino-presenca/TreinoPresenca.html`; design D8.
  - Props do `Botao`: `variante: 'primario'|'secundario'|'fantasma'`, `icone?`, `carregando?`, mais os atributos nativos de `button`. `Card`: `variante?: 'padrao'|'destaque'`, `as?`.
  - TESTES: todos os cenários de "Botão" e "Card".
  - Verificação: VALIDADOR.
- [x] 5.2 [opencode] `BottomSheet`.
  - ALVOS: `web/components/ui/bottom-sheet.tsx`, `web/components/ui/__tests__/bottom-sheet.test.tsx`.
  - REF: `screens/a12-cobrancas-pix/CobrancasPix.html` (scrim, painel `rounded-t-xl bg-surface-container siena-sheet-panel`, alça, botão `×` 40px com `aria-label="Fechar"`); design D8 (portal próprio, sem `<dialog>`).
  - Props: `aberto`, `titulo`, `aoFechar`, `children`.
  - TESTES: os 4 cenários de "Bottom sheet" (abertura acessível, fechar por botão/scrim/Esc, foco preso e devolvido, rolagem travada) com `user-event`.
  - Verificação: VALIDADOR.
- [x] 5.3 [opencode] `ToastProvider` e `useToast`.
  - ALVOS: `web/components/ui/toast.tsx`, `web/components/ui/__tests__/toast.test.tsx`.
  - REF: `#pix-toast` em `screens/a12-cobrancas-pix/CobrancasPix.html` (`siena-toast fixed top-4 left-1/2 -translate-x-1/2 rounded-full bg-noite text-on-primary shadow-sheet`) e o toast com "Alterar" em `screens/a13-treino-presenca/TreinoPresenca.html`.
  - API: `mostrar({ mensagem, acao?: { rotulo, aoAcionar } })`; duração de 2.400ms.
  - TESTES: os 4 cenários de "Toast", com `vi.useFakeTimers()` para o sumiço automático.
  - Verificação: VALIDADOR.
- [x] 5.4 [opencode] `BarraInferior`.
  - ALVOS: `web/components/ui/barra-inferior.tsx`, `web/components/ui/__tests__/barra-inferior.test.tsx`.
  - REF: `<nav>` de `screens/a07-inicio-competicao/InicioCompeticao.html` (atleta) e `screens/b01-admin-painel/AdminPainel.html` (admin); rotas, ícones e regra de item ativo no design D8. Usar `next/link` e `usePathname`.
  - Props: `variante: 'atleta'|'admin'`, `pendencias?: Partial<Record<string, boolean>>`. O link com pendência ganha o ponto `bg-carmim-600` e `aria-label` "<Rótulo>, com pendência".
  - TESTES: os 4 cenários de "Barra inferior", com `next/navigation` mockado, incluindo `/admin/treinos` ativando só Treinos (e não Painel).
  - Verificação: VALIDADOR.
- [ ] 5.5 [opencode] Catálogo de componentes.
  - ALVOS: `web/app/catalogo/page.tsx`, `web/app/catalogo/catalogo-cliente.tsx`, `web/test/catalogo.test.tsx`; montar `ToastProvider` em `web/app/layout.tsx` (só essa linha e o import).
  - A página chama `notFound()` quando `process.env.NODE_ENV === 'production'`. Senão, mostra cada componente em todas as variantes e estados: botões normal/desabilitado/carregando, cards, um botão que abre o sheet, um que dispara toast com "Alterar", e as duas barras com uma pendência.
  - TESTES: cenário "Catálogo em produção" (espera o erro de `notFound`) e a renderização em desenvolvimento sem erro.
  - Verificação: VALIDADOR; o orquestrador abre `/catalogo` no dev para a revisão visual do Gemini.

## 6. Shell PWA (spec `app-shell-pwa`)

- [x] 6.1 [opencode] Gerador de ícones.
  - ALVOS: `web/scripts/gerar-icones.mjs`.
  - REF: design D9. Com `sharp`, lê `../assets/images/escudo_ae_siena.png` (relativo a `web/`) e grava `public/icons/icon-180.png`, `icon-192.png` e `icon-512.png`: fundo `#F7F3EF`, escudo centralizado com lado de 60% da tela.
  - Verificação: VALIDADOR. O orquestrador (sem acesso) roda `npm run icones` e confere os 3 PNGs com as dimensões certas, depois commita os arquivos gerados.
- [ ] 6.2 [opencode] Manifest e ícone do iOS.
  - ALVOS: `web/app/manifest.ts`, `web/app/layout.tsx` (só `metadata.icons.apple` = `/icons/icon-180.png` e `metadata.manifest`, se preciso), `web/test/manifest.test.ts`.
  - REF: valores exatos no requisito "Manifest do PWA".
  - TESTES:
    - Cenário "Conteúdo do manifest", chamando `manifest()`.
    - Cenário "Ícones servidos no tamanho declarado", lendo largura e altura do cabeçalho IHDR de cada PNG em `public/icons/`.
    - Cenário "Ícone para iOS", pelo `metadata.icons.apple`.
  - Verificação: VALIDADOR.
- [ ] 6.3 [opencode] Service worker e página offline.
  - ALVOS: `web/public/sw.js`, `web/app/offline/page.tsx`, `web/test/sw.test.ts`, `web/eslint.config.mjs` (só o bloco de globals `serviceworker` para `public/sw.js`).
  - REF: design D9 (`VERSAO`, `install`/`activate`/`fetch`, sem `push`). Página offline: escudo, "Sem conexão", texto curto em pt-BR e `Botao` "Tentar de novo" com `location.reload()`.
  - TESTES: `sw.test.ts` carrega `public/sw.js` com `node:vm` e `self`, `caches` e `fetch` falsos, e cobre:
    - "Navegação sem rede" e "Navegação com rede".
    - "Requisição à API" (nada gravado no cache).
    - "Nova versão limpa caches antigos".
    - A página offline renderiza "Sem conexão" e "Tentar de novo".
  - Verificação: VALIDADOR.
- [ ] 6.4 [opencode] Registro do service worker.
  - ALVOS: `web/components/pwa/registrar-sw.tsx`, `web/components/pwa/__tests__/registrar-sw.test.tsx`, `web/app/layout.tsx` (só montar `<RegistrarSW />` e o import).
  - Componente cliente que, num `useEffect`, registra `/sw.js` com `{ scope: '/' }` só se `process.env.NODE_ENV === 'production'` e `'serviceWorker' in navigator`.
  - TESTES: os 3 cenários de "Service worker registrado em produção", com `vi.stubEnv` e `navigator.serviceWorker` mockado.
  - Verificação: VALIDADOR.

## 7. Ambiente local e fechamento

- [ ] 7.1 [opencode] Script de desenvolvimento e documentação.
  - ALVOS: `scripts/dev.ps1`, `AGENTS.md` (seção curta "Ambiente local").
  - REF: design D10, passos 1 a 5 (passo 1: `up -d --wait postgres s3` + `run --rm s3-init`, não `up --wait` geral).
  - O script usa `$PSScriptRoot` para achar a raiz. Define `DATABASE_URL` só se vazia. Para no primeiro erro, com mensagem em pt-BR. No `finally`, encerra o job da API.
  - `AGENTS.md`: como subir (`powershell -NoProfile -File scripts/dev.ps1`), as portas e como rodar os testes de banco (`SIENA_TEST_DATABASE_URL`).
  - Verificação: VALIDADOR; o orquestrador roda o `dev.ps1` numa máquina limpa de containers e confere 4.4 de novo, por esse caminho.
- [ ] 7.2 [claude] Verificação final do change.
  - VALIDADOR completo com banco (`SIENA_EXIGIR_BANCO_TESTE=1`) e `npm run build`.
  - Pelo `dev.ps1`: `/`, `/manifest.webmanifest`, `/icons/icon-512.png`, `/api/healthz` e `/api/readyz` via porta 3000, e `/catalogo`.
  - Com `npm run build && npm start`: o SW registrado, `/catalogo` 404, e a página offline com a rede desligada no DevTools.
  - Matriz cenário → teste dos 4 specs sem lacuna. CI verde no PR.

## Workflow follow-up

- Revisão cruzada pelo Gemini (agy) seguindo `~/eng-home/REVIEW.md`, com atenção ao visual do `/catalogo` contra `screens/` e ao `sw.js`.
- Antes de arquivar: 1 `retain` no Hindsight (bank `eng-siena-app`) com o resumo da fundação.
- Arquivar o change e conferir que `openspec/specs/` ganhou `api-plataforma`, `banco-de-dados`, `design-system-web` e `app-shell-pwa`.
