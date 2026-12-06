# Notas de orquestração: fundacao
Sessão 2 (lote 4 em andamento) | Claude (Opus 5.5) | 2026-12-06 | ADE: Orca run_ebd3769effaa | branch: LucasKohler/feat/foundation
Próxima tarefa: lote 4 = 5.5, 6.3, 7.1 (workers) + 3.3 (eu); depois 6.2 (após 5.5) e 6.4 (após 6.2 e 6.3)

## Decisões (com o porquê)
- Aceitas no lote 1: 1.1 (assumida, sem acesso), 1.2, 2.1, 2.2, 3.1.
- Aceitas no lote 2: 2.3, 3.2, 4.1, 4.2, 4.3 (todas de worker, 1ª tentativa). Correções pequenas minhas: 4.3 `cache-dependency-path: api/go.sum` no setup-go; db_test.go `c.contype::text` (o PG17 recusa `text || "char"`).
- Aceitas no lote 3: 5.1, 5.2, 5.3, 5.4, 6.1 (todas de worker, 1ª tentativa) (ícones 180/192/512 gerados e conferidos pelo IHDR e visualmente). 5.3: a A13 não tem toast com "Alterar" (só o CSS `.siena-toast`); o worker usou o `#pix-toast` da A12 com a ação em text-on-primary. Conferido.
- 3.2 conferida com banco real: 10/10 cenários de internal/db passam com SIENA_EXIGIR_BANCO_TESTE=1, sem SKIP.
- 4.2: `/// <reference types="next/image-types/global" />` em page.tsx é proposital: no CI o typecheck roda antes do `next build` gerar o next-env.d.ts (gitignored).
- O CI fica vermelho até haver build do web completo e banco; conferir só na 4.4.
- Todas as tarefas delegáveis estão no Run com deps e um briefing por tarefa. task_ids pendentes: 5.5 9073140e0de6, 6.2 d5fd1959dc1d, 6.3 07855e5ffec3, 6.4 4e0d03862bbf, 7.1 99e413ba928b (prefixo task_).
- worker-start: `--run run_ebd3769effaa --task <id> --agent opencode --worktree new-child --base-branch LucasKohler/feat/foundation --name <n>`. O worktree nasce da branch na hora: só iniciar a dependente depois de trazer a dependência.
- Worktree novo não traz web/node_modules: rodar `npm ci` em <worktree>/web logo após o worker-start de tarefa do web (sem acesso).
- Workers não commitam: o orquestrador copia os arquivos do worktree (../<nome>), roda o validador, commita e faz worker-release.
- Retry no mesmo worktree: `--worktree "path:<caminho>"` sem --name/--base-branch, com --spec-file novo (task nova).
- layout.tsx editado em série (5.5 → 6.2 → 6.4).
- httpapi: comErrosJSON só reescreve 404/405 que não sejam JSON.

## Preferências e correções do Lucas
- 2026-12-06: seguir lote após lote até o fim do change sem pedir permissão de continuidade; revisão Gemini só no fim do change (não por lote).
- 2026-12-06: S3 local = SeaweedFS (chrislusf/seaweedfs, porta 8333) + job amazon/aws-cli que cria `comprovantes`. Variáveis S3_* no lugar de MINIO_*.

## Ambiente desta máquina
- PostgreSQL nativo ocupa a 5432; o compose usa POSTGRES_PORT=5433 e está de pé.
- A 5433 no loopback (127.0.0.1 e ::1) é do wslrelay (Postgres no WSL), não do Docker: localhost:5433 dá "password authentication failed". Testes de banco rodaram por `postgres://siena:siena@172.31.240.1:5433/postgres?sslmode=disable` (IP da máquina).
- Git Bash: MSYS_NO_PATHCONV=1 em docker run com caminhos. Hook bloqueia leitura de .env* (inclusive .env.example).

## Tentativas rejeitadas (tarefa: motivo)
- 1.2 t1 (ctx_a45d33463d52): imagens MinIO indisponíveis. t2 aceita.
- 7.1 t1 (ctx_9e19b7709891): porta do DATABASE_URL vinha de $env:POSTGRES_PORT|5432 (o compose lê o .env, o PS não) -> usar `docker compose port postgres 5432`; Stop-Job não mata o filho do go run -> go build + Start-Process/Stop-Process.

## Pendências e dúvidas abertas
- Pergunta ao Lucas sem resposta (não bloqueia: 3.3 usa o IP da máquina; dev.ps1 não depende disso): porta do Postgres local. (a) outra porta no compose, ex. POSTGRES_PORT=5434; ou (b) parar o Postgres do WSL.
- 7.1 (dev.ps1): `docker compose up -d --wait postgres s3` + `docker compose run --rm s3-init` (design D10).
- Revisão do lote 1 encerrada (2 rodadas; últimas correções em 5bc69d9).

## Workers em andamento (dispatch: tarefa)
- ctx_72361176696f: 7.1 t2 (task_e1e361fb4e18, mesmo worktree t71-dev). Liberar também o ctx_9e19b7709891 (t1) ao fechar.
- ctx_a6be1eb42bae: 6.4 (t64-registrar-sw)
(npm ci já rodado em todos)
