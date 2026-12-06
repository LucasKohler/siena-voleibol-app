# siena-app

Web App PWA do A.E. Siena Voleibol (atleta + painel admin): front Next.js/React/TypeScript, back Go.

- Validador: `powershell -NoProfile -File scripts/validar.ps1`
- Memória: bank `eng-siena-app` no Hindsight
- Regras globais: ~/eng-home/AGENTS.md (carregadas automaticamente no Claude, Codex e agy)

## Ambiente local

- Suba tudo (PostgreSQL, S3, migrações, API e web) com `powershell -NoProfile -File scripts/dev.ps1`; Ctrl+C encerra a API e o web.
- Portas: web 3000, API 8080, PostgreSQL na porta que o compose publica (5432 por padrão; `POSTGRES_PORT` no `.env` pode mudar), S3 8333.
- Testes de banco: com as dependências de pé, defina `SIENA_TEST_DATABASE_URL=postgres://siena:siena@localhost:5432/postgres?sslmode=disable` (ajuste para a porta publicada por `docker compose port postgres 5432` se `POSTGRES_PORT` no `.env` mudou) antes do validador; sem ela, eles pulam.
