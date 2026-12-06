# Notas de orquestração: fundacao
Sessão 2 (lote 2 em andamento) | Claude (Opus 5.5) | 2026-12-06 | ADE: Orca run_ebd3769effaa | branch: LucasKohler/feat/foundation
Próxima tarefa: lote 2 = 2.3 (binário da API), 4.1 (ferramentas do web) e 4.3 (CI), em paralelo; depois 3.2

## Decisões (com o porquê)
- Aceitas no lote 1: 1.1 (assumida, sem acesso), 1.2, 2.1, 2.2, 3.1.
- Lote 2: 3.2 aceita (10/10 cenários com banco real; corrigi no db_test o cast c.contype::text, que o PG17 exigia). 4.1 aceita (6 testes vitest). 2.3 aceita (go run sem DATABASE_URL sai 1 citando a variável). 4.3 aceita (eu acrescentei cache-dependency-path: api/go.sum). O CI fica vermelho até a 3.2 (banco exigido) e a 4.1/4.2 (build do web): esperado, conferido na 4.4.
- Todas as tarefas delegáveis estão no Run com deps e um briefing por tarefa (gerado do tasks.md; regenerar na pasta temporária se sumir: objetivo + ALVOS + regras + VALIDADOR + "Não faça commit... envie worker_done"). task_ids: 2.3 10d8a2a4354a, 3.2 21b09b0c14ec, 4.1 371840e75416, 4.2 b12e48ad7eec, 4.3 1869282943e9, 5.1 169005bbcf60, 5.2 fc01df4a234a, 5.3 96865151109d, 5.4 87908d8363ea, 5.5 9073140e0de6, 6.1 1189a378454a, 6.2 d5fd1959dc1d, 6.3 07855e5ffec3, 6.4 4e0d03862bbf, 7.1 99e413ba928b (prefixo task_). A 1.2 que vale é a task_9ad6b7bc9593 (retry).
- O worktree do worker nasce da branch na hora do worker-start: só iniciar a dependente depois de trazer a dependência. worker-start: `--run run_ebd3769effaa --task <id> --agent opencode --worktree new-child --base-branch LucasKohler/feat/foundation --name <n>`.
- Workers não commitam (shell restrito): o orquestrador copia os arquivos do worktree (../<nome>), roda o validador, commita e faz worker-release.
- Retry no mesmo worktree: `--worktree "path:<caminho>"` sem --name/--base-branch, com --spec-file novo (task nova).
- Worktree novo não traz web/node_modules: rodar `npm ci` em <worktree>/web logo após o worker-start de tarefa do web.
- layout.tsx editado em série (4.2 → 5.5 → 6.2 → 6.4).
- httpapi: comErrosJSON só reescreve 404/405 que não sejam JSON (handler de domínio pode devolver 404 próprio).
- go.mod já tem pgx/v5/pgxpool e pgx/v5/stdlib. Não rodar go mod tidy antes da 3.2 importar goose.
- 3.2: db_test.go e dbtest.go são intocáveis (área sensível). Gate 3 lê o diff inteiro.

## Preferências e correções do Lucas
- 2026-12-06: S3 local = SeaweedFS (chrislusf/seaweedfs, porta 8333) + job amazon/aws-cli que cria `comprovantes` (head-bucket || mb). MinIO não baixa mais. Variáveis S3_* no lugar de MINIO_*.

## Ambiente desta máquina
- PostgreSQL nativo ocupa a 5432: usar POSTGRES_PORT=5433 no compose (URL de teste: postgres://siena:siena@localhost:5433/postgres?sslmode=disable). O compose foi deixado de pé.
- A 5433 no loopback (127.0.0.1 e ::1) é do wslrelay (Postgres no WSL), não do Docker: localhost:5433 dá "password authentication failed". Usar o IP da máquina (ex.: 172.31.240.1:5433) ou trocar POSTGRES_PORT. Pergunta aberta ao Lucas antes da 3.3/7.1.
- Git Bash: MSYS_NO_PATHCONV=1 em docker run com caminhos. Hook bloqueia leitura de .env* (inclusive .env.example).

## Tentativas rejeitadas (tarefa: motivo)
- 1.2 t1 (ctx_a45d33463d52): imagens MinIO indisponíveis. t2 aceita.

## Pendências e dúvidas abertas
- 7.1 (dev.ps1): subir com `docker compose up -d --wait postgres s3` + `docker compose run --rm s3-init`; `up --wait` geral falha às vezes com o job já encerrado (exited 0). Já está no design D10 e no tasks 7.1; o briefing t7.1 aponta para lá.
- 3.3 vai rodar os testes de banco de verdade (até lá eles pulam).

## Revisão Gemini lote 1, rodada 1 (commit revisado a9042c6, 14 achados)
- Corrigir (delegado): db_test/dbtest (2 altas confirmadas no PG17: version_id=0 do goose; nomes NOT NULL sintéticos com OID; status, gender, 2º up, cleanup antes do CREATE, url.Parse vaza senha) -> ctx_0244eb1a1ad9; config (senha em ?password= e DSN chave=valor, GoString) -> ctx_4e1e9ba79723; httpapi (recover após resposta iniciada e ErrAbortHandler, Unwrap, Content-Length, teste do prazo 2s literal e timeout real) -> ctx_d3c735559a4d.
- Corrigido por mim: comentário do topo do compose apontava `up --wait` geral (correção pequena).
- Justificado: compose `up --wait` com s3-init (design D10 já define up postgres s3 + run s3-init); readyz com pronto nil (nenhum chamador passa nil; main.go sempre passa uma função).
- Correções aceitas (httpapi 33b0797, config e db 925428b).
- Rodada 2 (a9042c6..925428b, ctx_3e82197680b8): 4 achados, todos corrigidos por mim em 5bc69d9 (correção pequena): máscara de password= na query crua (u.Query descartava `100%segredo`), escape com barra no DSN, FlushError nos registradores, status "aplicado" exige data ou applied. Revisão do lote 1 encerrada (máx. 2 rodadas).

## Workers em andamento (dispatch: tarefa)
- ctx_964ae23f5dfb: 4.2 (worktree t42-layout, npm ci já rodado)
